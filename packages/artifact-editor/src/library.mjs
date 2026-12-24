import { t } from '../../i18n/index.mjs';
import { codecs, mp4Output, videoCodec } from './codec.mjs';

const MAX_PART_BYTES = 30 * 1024 * 1024;
const VIDEO_PART_SECONDS = 24;
const AUDIO_PART_SECONDS = 600;
const VIDEO_BITRATE = 6_000_000;
const MAX_LONG_SIDE = 1920;
const MAX_STILL_SIDE = 2560;
const DIRECT_CODECS = new Set(['avc', 'vp8', 'vp9', 'av1']);
const DIRECT_IMAGES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const RETRYABLE = new Set(['store_unavailable', 'rate_limited', 'upstream_error']);

const fail = (key, values) => { throw new Error(t(`artifact-editor.core.media.${key}`, values)); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 素材の置き場。追加した素材はすぐ手元のファイルで編集でき、裏で保存先へ送る。
 * 保存先は 1 ファイル 32 MB までなので、長い動画は時間で区切り、それぞれを単体で再生できる MP4 にする。
 */
export class Library {
  constructor({ db, assets, projectId, onChange }) {
    Object.assign(this, { db, assets, projectId, onChange });
    this.media = {};
    this.local = new Map();
    this.progress = new Map();
    this.opened = new Map();
    this.blobs = new Map();
    this.failed = new Set();
  }

  start(onReady) {
    if (!this.db) { onReady(); return; }
    this.unsubscribe = this.db.collection(`projects/${this.projectId}/media`).onSnapshot(snapshot => {
      for (const change of snapshot.docChanges()) {
        const { id } = change.doc;
        if (change.type === 'removed') delete this.media[id];
        else if (!this.progress.has(id)) this.media[id] = structuredClone(change.doc.data());
      }
      if (!snapshot.metadata?.fromCache) onReady();
      this.onChange();
    }, onReady);
  }

  stop() {
    this.unsubscribe?.();
    for (const parts of this.local.values()) for (const part of parts) URL.revokeObjectURL(part.url);
    for (const input of this.opened.values()) void input.then(({ input: opened }) => opened.dispose(), () => {});
  }

  parts(id) {
    if (this.local.has(id)) return this.local.get(id);
    const info = this.media[id];
    return info?.status === 'ready' ? info.parts.map(part => ({ url: `/_blob/${part.asset}`, duration: part.duration })) : [];
  }

  /** まだ保存先に無く、この端末にも無い素材（送信の途中で閉じた）。 */
  isMissing(id) { return !this.parts(id).length; }

  blob(id, index) {
    const part = this.parts(id)[index];
    if (!part) return Promise.reject(new Error(t('artifact-editor.core.media.missing', { name: this.media[id]?.name ?? id })));
    if (part.blob) return Promise.resolve(part.blob);
    if (!this.blobs.has(part.url)) {
      const loading = fetch(part.url).then(response => (response.ok ? response.blob() : fail('missing', { name: this.media[id]?.name ?? id })));
      loading.catch(() => this.blobs.delete(part.url));
      this.blobs.set(part.url, loading);
    }
    return this.blobs.get(part.url);
  }

  /** 区切り 1 つを、コマと音を取り出せる形で開く。 */
  open(id, index) {
    const key = this.parts(id)[index]?.url;
    if (!this.opened.has(key)) {
      const opening = (async () => {
        const { Input, BlobSource, ALL_FORMATS } = await codecs();
        const blob = await this.blob(id, index);
        const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
        return { input, blob, video: await input.getPrimaryVideoTrack(), audio: await input.getPrimaryAudioTrack() };
      })();
      opening.catch(() => this.opened.delete(key));
      this.opened.set(key, opening);
    }
    return this.opened.get(key);
  }

  report(id, value) {
    if (value === null) this.progress.delete(id);
    else this.progress.set(id, value);
    this.onChange();
  }

  /** ファイルを読み、素材として登録する。戻り値の id はすぐタイムラインに置ける。 */
  async add(file, { id = `m-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}` } = {}) {
    const image = file.type.startsWith('image/') || /\.(?:png|jpe?g|webp|gif|heic|avif)$/iu.test(file.name);
    const { info, prepare, preview } = image ? await readImage(file) : await readVideoOrAudio(file);
    const path = `media/${id}.${info.extension}`;
    const { extension: _extension, ...rest } = info;
    const record = { ...rest, name: file.name.slice(0, 200), path, parts: [], status: 'uploading', createdAt: Date.now() };
    this.media[id] = record;
    // 元のファイルをこのブラウザが再生できないときは、変換が終わるまで待つ。
    let ready = null;
    if (preview) this.setLocal(id, [{ blob: preview, duration: info.duration }]);
    else {
      this.report(id, { stage: 'convert', value: 0 });
      ready = await this.convert(id, prepare);
      this.setLocal(id, ready);
    }
    this.report(id, { stage: 'upload', value: 0 });
    return { id, done: this.store(id, record, ready, prepare) };
  }

  setLocal(id, parts) {
    this.local.set(id, parts.map(part => ({ ...part, url: URL.createObjectURL(part.blob) })));
    this.onChange();
  }

  async convert(id, prepare) {
    try { return await prepare(value => this.report(id, { stage: 'convert', value })); }
    catch (error) { this.report(id, null); throw error; }
  }

  async store(id, record, ready, prepare) {
    if (!this.db || !this.assets) { this.report(id, null); return; }
    const reference = this.db.doc(`projects/${this.projectId}/media/${id}`);
    this.failed.delete(id);
    try {
      await reference.set(record);
      const parts = ready ?? await this.convert(id, prepare);
      const total = parts.reduce((sum, part) => sum + part.blob.size, 0);
      const { usage } = await this.assets.list();
      if (usage.bytes + total > usage.maxBytes) fail('quota', { size: Math.ceil(total / 1e6), free: Math.floor((usage.maxBytes - usage.bytes) / 1e6) });
      const stored = [];
      let sent = 0;
      for (const part of parts) {
        this.report(id, { stage: 'upload', value: sent / total });
        const { id: asset } = await this.upload(part.blob);
        stored.push({ asset, duration: part.duration, size: part.blob.size });
        sent += part.blob.size;
      }
      const done = { ...record, parts: stored, size: total, status: 'ready' };
      await reference.set(done);
      this.media[id] = done;
      this.report(id, null);
    } catch (error) {
      this.failed.add(id);
      this.report(id, null);
      throw error;
    }
  }

  async upload(blob) {
    for (let attempt = 0; ; attempt += 1) {
      try { return await this.assets.upload(blob, { type: blob.type }); }
      catch (error) {
        if (attempt >= 2 || !RETRYABLE.has(error.code)) throw error;
        await wait(2000 * (attempt + 1));
      }
    }
  }

  async remove(id) {
    const parts = this.media[id]?.parts ?? [];
    delete this.media[id];
    this.local.delete(id);
    if (this.db) await this.db.doc(`projects/${this.projectId}/media/${id}`).delete();
    if (this.assets) for (const part of parts) await this.assets.delete(part.asset);
    this.onChange();
  }
}

function thumbnail(source, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 90;
  const ctx = canvas.getContext('2d');
  const fit = Math.max(160 / width, 90 / height);
  ctx.drawImage(source, (160 - width * fit) / 2, (90 - height * fit) / 2, width * fit, height * fit);
  return canvas.toDataURL('image/jpeg', 0.7);
}

async function readImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => fail('unreadable', { name: file.name }));
  const { width, height } = bitmap;
  const thumb = thumbnail(bitmap, width, height);
  let blob = file;
  if (!DIRECT_IMAGES[file.type] || file.size > MAX_PART_BYTES || Math.max(width, height) > 2 * MAX_STILL_SIDE) {
    const fit = Math.min(1, MAX_STILL_SIDE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * fit);
    canvas.height = Math.round(height * fit);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (blob.size > MAX_PART_BYTES / 4) blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  }
  return {
    info: { kind: 'image', width, height, duration: 0, hasAudio: false, thumb, extension: DIRECT_IMAGES[blob.type] },
    preview: blob,
    prepare: async () => [{ blob, duration: 0 }],
  };
}

/** このブラウザの再生機能で開けるかと、縮小画像に使う 1 コマ。 */
async function tryPlay(blob, at) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(blob);
  try {
    const drawable = new Promise((resolve, reject) => {
      video.onerror = () => reject(video.error);
      video.onseeked = () => resolve();
      video.onloadedmetadata = () => { video.currentTime = at; };
      setTimeout(() => reject(new Error('timeout')), 8000);
    });
    video.src = url;
    await drawable;
    return { ok: video.videoWidth > 0, thumb: video.videoWidth ? thumbnail(video, video.videoWidth, video.videoHeight) : '' };
  } catch { return { ok: false, thumb: '' }; }
  finally { video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); }
}

async function readVideoOrAudio(file) {
  const library = await codecs().catch(() => fail('codecs'));
  const { Input, BlobSource, ALL_FORMATS } = library;
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  if (!(await input.canRead())) fail('unreadable', { name: file.name });
  const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
  if (!video && !audio) fail('unreadable', { name: file.name });
  const duration = await input.computeDuration();
  const info = { kind: video ? 'video' : 'audio', width: 0, height: 0, duration, hasAudio: Boolean(audio), thumb: '', extension: video ? 'mp4' : 'm4a' };
  if (!video) return { info, preview: file, prepare: progress => convertParts(library, file, { duration, audio, progress }) };
  info.width = await video.getDisplayWidth();
  info.height = await video.getDisplayHeight();
  const { ok, thumb } = await tryPlay(file, Math.min(0.5, duration / 2));
  info.thumb = thumb;
  const webm = file.type === 'video/webm';
  const direct = ok && (webm || file.type === 'video/mp4') && file.size <= MAX_PART_BYTES && DIRECT_CODECS.has(await video.getCodec());
  if (direct && webm) info.extension = 'webm';
  return {
    info,
    preview: ok ? file : null,
    prepare: direct ? async () => [{ blob: file, duration }] : progress => convertParts(library, file, { duration, video, audio, info, progress }),
  };
}

async function convertParts(library, file, { duration, video, audio, info, progress }) {
  const { Input, BlobSource, ALL_FORMATS, Conversion } = library;
  const length = video ? VIDEO_PART_SECONDS : AUDIO_PART_SECONDS;
  const count = Math.max(1, Math.ceil(duration / length - 0.05));
  const fit = video ? Math.min(1, MAX_LONG_SIDE / Math.max(info.width, info.height)) : 1;
  const even = value => 2 * Math.round(value * fit / 2);
  const codec = video ? await videoCodec(library, even(info.width), even(info.height)) : null;
  if (video && (!codec || !(await video.canDecode()))) fail('cannotConvert', { name: file.name });
  const compressed = audio && /^(?:aac|mp3|opus)$/u.test(await audio.getCodec());
  const parts = [];
  // 動きの激しい場面で上限を超えたら、画質は下げず、その区切りを半分の長さに分けてやり直す。
  const add = async (start, end) => {
    const output = mp4Output(library);
    const conversion = await Conversion.init({
      input: new Input({ source: new BlobSource(file), formats: ALL_FORMATS }), output, tracks: 'primary', trim: { start, end }, showWarnings: false,
      video: video ? { codec, width: even(info.width), height: even(info.height), fit: 'fill', bitrate: VIDEO_BITRATE, keyFrameInterval: 1, forceTranscode: true, allowTransformationMetadata: false } : { discard: true },
      audio: video || !compressed ? { codec: 'aac', bitrate: 160_000 } : {},
    });
    if (!conversion.isValid) fail('cannotConvert', { name: file.name });
    conversion.onProgress = value => progress((start + value * (end - start)) / duration);
    await conversion.execute();
    const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
    if (blob.size <= MAX_PART_BYTES) { parts.push({ blob, duration: end - start }); return; }
    const middle = start + Math.round((end - start) / 2);
    if (middle <= start || middle >= end) fail('cannotConvert', { name: file.name });
    await add(start, middle);
    await add(middle, end);
  };
  for (let index = 0; index < count; index += 1) await add(index * length, index === count - 1 ? duration : (index + 1) * length);
  return parts;
}
