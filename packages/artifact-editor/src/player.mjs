import { drawFrame, TITLE_FONT } from './draw.mjs';
import { mixWindow } from './mix.mjs';
import { locatePart, visibleAt } from './scene.mjs';

const LOOKAHEAD_SECONDS = 1.2;
const WINDOW_SECONDS = 1.5;
const DRIFT_SECONDS = 0.2;
const MAX_IDLE_VIDEOS = 3;

/** 映像は <video>、音は混ぜた波形で鳴らし、音の時計に映像を合わせる。 */
export class Player {
  constructor(canvas, { library, onTime, onState }) {
    Object.assign(this, { canvas, library, onTime, onState });
    this.ctx = canvas.getContext('2d');
    this.time = 0;
    this.playing = false;
    this.videos = new Map();
    this.images = new Map();
    this.shelf = document.createElement('div');
    this.shelf.className = 'shelf';
    this.shelf.setAttribute('aria-hidden', 'true');
    document.body.append(this.shelf);
  }

  setScene(scene) {
    const heard = JSON.stringify(scene.audio) !== JSON.stringify(this.scene?.audio);
    this.scene = scene;
    if (this.canvas.width !== scene.width || this.canvas.height !== scene.height) Object.assign(this.canvas, { width: scene.width, height: scene.height });
    for (const item of scene.visual) if (item.kind === 'title') void this.loadFont(item.text);
    if (this.playing && heard) { this.pause(); void this.play(); }
    if (this.time > scene.duration) this.seek(scene.duration);
    else this.refresh();
  }

  loadFont(text) {
    const missing = [...new Set(text)].filter(letter => !this.letters?.has(letter));
    if (!missing.length) return Promise.resolve();
    this.letters ??= new Set();
    for (const letter of missing) this.letters.add(letter);
    return document.fonts.load(`700 40px ${TITLE_FONT}`, missing.join('')).then(() => this.refresh(), () => {});
  }

  video(item, time) {
    const parts = this.library.parts(item.src);
    if (!parts.length) return null;
    const part = locatePart(parts, item.in + (time - item.start) * item.speed);
    const { url } = parts[part.index];
    const key = `${item.id}#${url}`;
    let element = this.videos.get(key);
    if (!element) {
      element = document.createElement('video');
      Object.assign(element, { muted: true, playsInline: true, preload: 'auto', src: url });
      element.setAttribute('muted', '');
      element.setAttribute('playsinline', '');
      element.wanted = part.time;
      for (const name of ['loadeddata', 'seeked', 'canplay']) element.addEventListener(name, () => {
        if (!this.playing) { this.aim(element); this.refresh(); }
      });
      element.addEventListener('loadedmetadata', () => this.aim(element));
      this.shelf.append(element);
      this.videos.set(key, element);
      // iPhone は一度も再生していない動画のコマを描かないので、無音で始めてすぐ止める。
      element.play().then(() => { if (!this.playing) { element.pause(); this.aim(element); } }, () => {});
    }
    element.used = performance.now();
    element.wanted = part.time;
    element.playbackRate = item.speed;
    return element;
  }

  aim(element) {
    if (element.readyState >= 1 && !element.seeking && Math.abs(element.currentTime - element.wanted) > 0.01) element.currentTime = element.wanted;
  }

  image(item) {
    const url = this.library.parts(item.src)[0]?.url;
    if (!url) return null;
    let image = this.images.get(url);
    if (!image) {
      image = new Image();
      image.onload = () => this.refresh();
      image.src = url;
      this.images.set(url, image);
    }
    return image;
  }

  pictureOf(item, time) {
    if (item.kind === 'image') {
      const image = this.image(item);
      return image?.complete && image.naturalWidth ? { width: image.naturalWidth, height: image.naturalHeight, draw: (ctx, ...box) => ctx.drawImage(image, ...box) } : null;
    }
    if (item.kind !== 'video') return null;
    const video = this.video(item, time);
    return video?.readyState >= 2 ? { width: video.videoWidth, height: video.videoHeight, draw: (ctx, ...box) => ctx.drawImage(video, ...box) } : null;
  }

  /** 今の時刻のコマを描く。まだ読めていない動画があれば、前のコマを残して待つ。 */
  refresh() {
    if (!this.scene) return;
    const items = visibleAt(this.scene, this.frameTime());
    const pictures = new Map(items.map(item => [item, this.pictureOf(item, this.frameTime())]));
    if (!this.playing) for (const item of items) if (item.kind === 'video') { const video = this.video(item, this.frameTime()); if (video) this.aim(video); }
    const waiting = items.some(item => (item.kind === 'video' || item.kind === 'image') && !pictures.get(item) && this.library.parts(item.src).length);
    this.canvas.dataset.waiting = String(waiting);
    if (waiting) return;
    drawFrame(this.ctx, this.scene, this.frameTime(), item => pictures.get(item));
    this.onTime(this.time);
  }

  /** 最後まで来たら、黒ではなく最後のコマを見せる。 */
  frameTime() {
    const { duration, fps } = this.scene;
    return this.time >= duration - 1e-6 ? Math.max(0, duration - 0.5 / fps) : this.time;
  }

  seek(time) {
    const resume = this.playing;
    if (resume) this.pause();
    this.time = Math.max(0, Math.min(time, this.scene?.duration ?? 0));
    this.refresh();
    this.onTime(this.time);
    if (resume) void this.play();
  }

  async play() {
    if (this.playing || !this.scene?.duration) return;
    if (this.time >= this.scene.duration - 0.05) this.time = 0;
    this.context ??= new AudioContext({ sampleRate: 48000 });
    const run = this.run = Symbol('run');
    this.playing = true;
    this.onState(true);
    const { scene } = this;
    const from = this.time;
    const resumed = this.context.resume();
    const first = scene.audio.length ? await mixWindow(scene, this.library, from, Math.min(scene.duration, from + WINDOW_SECONDS)) : null;
    await Promise.race([resumed, new Promise(resolve => setTimeout(resolve, 500))]);
    if (this.run !== run) return;
    const audible = this.context.state === 'running';
    const now = () => (audible ? this.context.currentTime : performance.now() / 1000);
    const origin = now() + 0.05;
    this.nodes = [];
    const schedule = (buffer, at) => {
      const node = this.context.createBufferSource();
      node.buffer = buffer;
      node.connect(this.context.destination);
      const late = this.context.currentTime - (origin + at - from);
      if (late < buffer.duration) node.start(Math.max(this.context.currentTime, origin + at - from), Math.max(0, late));
      this.nodes.push(node);
      node.onended = () => { if (this.nodes) this.nodes = this.nodes.filter(other => other !== node); };
    };
    if (first && audible) {
      schedule(first, from);
      void (async () => {
        for (let at = from + WINDOW_SECONDS; at < scene.duration && this.run === run; at += WINDOW_SECONDS) {
          const buffer = await mixWindow(scene, this.library, at, Math.min(scene.duration, at + WINDOW_SECONDS));
          if (this.run !== run) return;
          schedule(buffer, at);
          while (this.run === run && at - this.time > WINDOW_SECONDS) await new Promise(resolve => setTimeout(resolve, 100));
        }
      })();
    }
    const tick = () => {
      if (this.run !== run) return;
      this.time = Math.min(this.scene.duration, Math.max(from, from + now() - origin));
      if (this.time >= this.scene.duration - 1e-3) { this.time = this.scene.duration; this.pause(); this.onTime(this.time); return; }
      this.syncVideos();
      this.refresh();
      this.onTime(this.time);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  syncVideos() {
    const active = new Set();
    for (const item of visibleAt(this.scene, this.time)) {
      if (item.kind !== 'video') continue;
      const video = this.video(item, this.time);
      if (!video) continue;
      active.add(video);
      if (Math.abs(video.currentTime - video.wanted) > DRIFT_SECONDS && !video.seeking) video.currentTime = video.wanted;
      if (video.paused) video.play().catch(() => {});
    }
    // 次のクリップを先に読んで、つなぎ目で止まらないようにする。
    for (const item of this.scene.visual) {
      const next = Math.max(item.start, this.time + LOOKAHEAD_SECONDS);
      if (item.kind !== 'video' || next >= item.end || item.start > this.time + LOOKAHEAD_SECONDS) continue;
      const parts = this.library.parts(item.src);
      const part = parts.length ? locatePart(parts, item.in + (next - item.start) * item.speed) : null;
      const at = part && item.start > this.time ? item.start : part ? item.start + (part.start - item.in) / item.speed : 0;
      if (!part || at <= this.time) continue;
      const video = this.video(item, Math.max(at, item.start) + 1e-3);
      if (video && !active.has(video)) { if (!video.paused) video.pause(); this.aim(video); active.add(video); }
    }
    for (const video of this.videos.values()) if (!active.has(video) && !video.paused) video.pause();
    this.evict(active);
  }

  evict(active) {
    const idle = [...this.videos].filter(([, video]) => !active.has(video)).sort((a, b) => b[1].used - a[1].used);
    for (const [key, video] of idle.slice(MAX_IDLE_VIDEOS)) {
      video.removeAttribute('src');
      video.load();
      video.remove();
      this.videos.delete(key);
    }
  }

  pause() {
    this.run = null;
    this.playing = false;
    for (const node of this.nodes ?? []) { node.onended = null; node.stop(); }
    this.nodes = null;
    for (const video of this.videos.values()) video.pause();
    this.onState(false);
    this.refresh();
  }

  destroy() {
    this.pause();
    this.evict(new Set());
    this.shelf.remove();
    void this.context?.close();
  }
}
