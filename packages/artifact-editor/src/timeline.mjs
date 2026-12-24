import { isTitle, mainTrack } from './operations.mjs';

const SNAP_PX = 7;
const GUTTER = 12;
const TAP_PX = 4;

/** タイムラインの描画とドラッグ。編集はせず、結果を onEdit へ渡す。 */
export class Timeline {
  constructor(root, { onSelect, onSeek, onEdit, labelOf }) {
    Object.assign(this, { root, onSelect, onSeek, onEdit, labelOf });
    this.pxPerSecond = 60;
    this.inner = document.createElement('div');
    this.inner.className = 'tl-inner';
    this.ruler = document.createElement('div');
    this.ruler.className = 'tl-ruler';
    this.rows = document.createElement('div');
    this.head = document.createElement('div');
    this.head.className = 'tl-head';
    this.inner.append(this.ruler, this.rows, this.head);
    root.append(this.inner);
    this.ruler.addEventListener('pointerdown', event => this.scrub(event));
    this.rows.addEventListener('pointerdown', event => this.grab(event));
  }

  get pxPerFrame() { return this.pxPerSecond / this.edit.output.fps; }
  frameAt(clientX) { return Math.max(0, Math.round((clientX - this.inner.getBoundingClientRect().left - GUTTER) / this.pxPerFrame)); }

  render(edit, media, selectedId, duration) {
    Object.assign(this, { edit, media, selectedId });
    const { fps } = edit.output;
    const seconds = Math.max(duration, 5);
    this.inner.style.width = `${GUTTER * 2 + seconds * this.pxPerSecond + 160}px`;
    const step = [0.5, 1, 2, 5, 10, 30, 60, 300].find(value => value * this.pxPerSecond >= 56) ?? 600;
    this.ruler.replaceChildren(...Array.from({ length: Math.floor(seconds / step) + 1 }, (_, index) => {
      const mark = document.createElement('span');
      const time = index * step;
      mark.style.left = `${GUTTER + time * this.pxPerSecond}px`;
      mark.textContent = `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`;
      return mark;
    }));
    const main = mainTrack(edit);
    const visual = edit.tracks.filter(track => track.lane === 'visual' && track.items).reverse();
    const audio = edit.tracks.filter(track => track.lane === 'audio' && track.items);
    this.rows.replaceChildren(...[...visual, ...audio].map(track => {
      const row = document.createElement('div');
      row.className = 'tl-row';
      row.dataset.kind = track === main ? 'main' : track.lane === 'audio' ? 'audio' : track.items.every(isTitle) ? 'title' : 'above';
      row.append(...track.items.map(item => this.block(item, track, fps)));
      return row;
    }));
  }

  block(item, track, fps) {
    const info = this.media[item.source.src];
    const frames = item.duration || Math.floor((info?.duration ?? 0) * fps);
    const block = document.createElement('button');
    block.type = 'button';
    block.className = 'tl-item';
    block.dataset.id = item.id;
    block.dataset.kind = track.lane === 'audio' ? 'audio' : isTitle(item) ? 'title' : item.source.kind === 'media' ? 'clip' : 'part';
    block.setAttribute('aria-pressed', String(item.id === this.selectedId));
    block.setAttribute('aria-label', this.labelOf(item));
    this.place(block, item.at, frames);
    if (block.dataset.kind === 'clip' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/u.test(info?.thumb ?? '')) block.style.backgroundImage = `linear-gradient(rgb(20 40 60 / 35%), rgb(20 40 60 / 35%)), url("${info.thumb}")`;
    const label = document.createElement('span');
    label.textContent = item.source.params?.title ?? item.name ?? info?.name ?? item.id;
    block.append(label);
    for (const side of ['start', 'end']) {
      const handle = document.createElement('i');
      handle.dataset.side = side;
      block.append(handle);
    }
    return block;
  }

  place(block, at, frames) {
    block.style.left = `${GUTTER + at * this.pxPerFrame}px`;
    block.style.width = `${Math.max(6, frames * this.pxPerFrame - 1)}px`;
  }

  setTime(time, follow) {
    this.time = time;
    const x = GUTTER + time * this.pxPerSecond;
    this.head.style.transform = `translateX(${x}px)`;
    if (!follow) return;
    const { scrollLeft, clientWidth } = this.root;
    if (x < scrollLeft || x > scrollLeft + clientWidth - 40) this.root.scrollLeft = x - 60;
  }

  zoom(factor) {
    this.pxPerSecond = Math.min(400, Math.max(4, this.pxPerSecond * factor));
    this.root.scrollLeft = Math.max(0, GUTTER + (this.time ?? 0) * this.pxPerSecond - this.root.clientWidth / 2);
  }

  fit(duration) { this.pxPerSecond = Math.min(200, Math.max(4, (this.root.clientWidth - GUTTER * 2 - 24) / Math.max(1, duration))); this.root.scrollLeft = 0; }

  scrub(event) {
    this.ruler.setPointerCapture(event.pointerId);
    const move = pointer => this.onSeek(this.frameAt(pointer.clientX) / this.edit.output.fps);
    move(event);
    this.ruler.addEventListener('pointermove', move);
    const end = () => { this.ruler.removeEventListener('pointermove', move); };
    this.ruler.addEventListener('pointerup', end, { once: true });
    this.ruler.addEventListener('pointercancel', end, { once: true });
  }

  /** ほかの端と再生位置に吸い付ける。 */
  snap(frame, ignoreId) {
    const marks = [0, Math.round((this.time ?? 0) * this.edit.output.fps)];
    for (const track of this.edit.tracks) for (const item of track.items ?? []) if (item.id !== ignoreId) marks.push(item.at, item.at + item.duration);
    const near = marks.reduce((best, mark) => (Math.abs(mark - frame) < Math.abs(best - frame) ? mark : best), Infinity);
    return Math.abs(near - frame) * this.pxPerFrame <= SNAP_PX ? near : frame;
  }

  grab(event) {
    const block = event.target.closest('.tl-item');
    if (!block) { this.onSelect(null); this.onSeek(this.frameAt(event.clientX) / this.edit.output.fps); return; }
    const { id } = block.dataset;
    const wasSelected = id === this.selectedId;
    const touch = event.pointerType !== 'mouse';
    const track = this.edit.tracks.find(candidate => candidate.items?.some(item => item.id === id));
    const item = track.items.find(candidate => candidate.id === id);
    const side = event.target.dataset.side;
    const isMain = track === mainTrack(this.edit);
    let result = null;
    const finish = cancelled => {
      block.removeEventListener('pointermove', move);
      block.classList.remove('dragging');
      if (result && !cancelled) this.onEdit(result);
      else if (!cancelled) this.onSelect(id, this.frameAt(event.clientX) / this.edit.output.fps);
      if (result) this.render(this.edit, this.media, this.selectedId, this.lastDuration ?? 0);
    };
    const move = pointer => {
      const delta = pointer.clientX - event.clientX;
      if (!result && Math.abs(delta) < TAP_PX) return;
      const frames = Math.round(delta / this.pxPerFrame);
      block.classList.add('dragging');
      if (side === 'end') {
        const end = this.snap(item.at + item.duration + frames, id);
        const duration = Math.max(1, end - item.at);
        this.place(block, item.at, duration);
        result = { type: 'trim', id, duration };
      } else if (side === 'start') {
        const at = Math.min(item.at + item.duration - 1, this.snap(item.at + frames, id));
        this.place(block, at, item.at + item.duration - at);
        result = { type: 'trim-start', id, delta: at - item.at };
      } else if (isMain) {
        this.place(block, item.at + frames, item.duration);
        const centre = item.at + frames + item.duration / 2;
        const index = track.items.filter(other => other !== item && other.at + other.duration / 2 < centre).length;
        result = { type: 'reorder', id, index };
      } else {
        let at = Math.max(0, item.at + frames);
        const head = this.snap(at, id);
        const tail = this.snap(at + item.duration, id) - item.duration;
        at = Math.max(0, head !== at ? head : tail);
        this.place(block, at, item.duration);
        result = { type: 'move', id, at };
      }
    };
    // 指では、選んでいない項目の上をなぞるとスクロールになる。選んでから動かす。
    if (touch && !wasSelected) {
      block.addEventListener('click', () => this.onSelect(id, this.frameAt(event.clientX) / this.edit.output.fps), { once: true });
      return;
    }
    block.setPointerCapture(event.pointerId);
    block.addEventListener('pointermove', move);
    block.addEventListener('pointerup', () => finish(false), { once: true });
    block.addEventListener('pointercancel', () => finish(true), { once: true });
  }
}
