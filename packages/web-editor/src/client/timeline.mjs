const KEY_STEP = 1;

/** タイムラインの表示と、端のドラッグ（長さ）・本体のドラッグ（テロップの位置）。 */
export class Timeline {
  constructor(root, { t, formatTime, onSelect, onSeek, onTrim, onMove }) {
    this.root = root;
    this.handlers = { t, formatTime, onSelect, onSeek, onTrim, onMove };
    this.zoom = 1;
    this.frame = 0;
    this.view = null;
    this.selectedId = null;
    this.dragging = false;
    this.canvas = document.createElement('div');
    this.canvas.className = 'timeline-canvas';
    this.playhead = document.createElement('div');
    this.playhead.className = 'playhead';
    root.append(this.canvas);
    new ResizeObserver(() => this.render()).observe(root);
  }

  setZoom(zoom) { this.zoom = zoom; this.render(); }
  setFrame(frame) {
    this.frame = frame;
    if (this.view) this.playhead.style.left = `${frame * this.scale}px`;
  }

  update(view, selectedId) {
    this.view = view;
    this.selectedId = selectedId;
    this.render();
  }

  render() {
    if (!this.view || this.dragging || !this.root.clientWidth) return;
    const focused = document.activeElement?.closest?.('.item')?.dataset.id;
    const frames = Math.max(this.view.durationFrames, this.view.fps);
    // 末尾の端をつかんで伸ばせるよう、終わりの後ろに余白を残す。
    this.scale = (this.root.clientWidth / (frames * 1.12)) * this.zoom;
    this.canvas.style.width = `${frames * 1.12 * this.scale}px`;
    this.canvas.replaceChildren(this.renderRuler(frames * 1.12), ...this.orderedTracks().map(track => this.renderTrack(track)), this.playhead);
    this.setFrame(this.frame);
    if (focused) this.canvas.querySelector(`.item[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  // 映像は手前のトラックほど上、音声はその下。
  orderedTracks() {
    const visual = this.view.tracks.filter(track => track.lane === 'visual' && track.items.length).reverse();
    return [...visual, ...this.view.tracks.filter(track => track.lane === 'audio' && track.items.length)];
  }

  renderRuler(frames) {
    const ruler = document.createElement('div');
    ruler.className = 'ruler';
    const { fps } = this.view;
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(seconds => seconds * fps * this.scale >= 56) ?? 1200;
    for (let second = 0; second * fps <= frames; second += step) {
      const mark = document.createElement('span');
      mark.style.left = `${second * fps * this.scale}px`;
      mark.textContent = this.handlers.formatTime(second * fps);
      ruler.append(mark);
    }
    const seek = event => {
      const x = event.clientX - ruler.getBoundingClientRect().left;
      const frame = Math.min(Math.max(0, Math.round(x / this.scale)), Math.max(0, this.view.durationFrames - 1));
      this.setFrame(frame);
      this.handlers.onSeek(frame);
    };
    ruler.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      ruler.setPointerCapture(event.pointerId);
      seek(event);
      ruler.onpointermove = seek;
    });
    const stop = () => { ruler.onpointermove = null; };
    ruler.addEventListener('pointerup', stop);
    ruler.addEventListener('pointercancel', stop);
    return ruler;
  }

  renderTrack(track) {
    const row = document.createElement('div');
    row.className = `track track-${track.lane}`;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', track.name || this.handlers.t(track.lane === 'audio' ? 'track.audio' : 'track.visual'));
    row.append(...track.items.map(item => this.renderItem(item)));
    return row;
  }

  renderItem(item) {
    const node = document.createElement('div');
    node.className = `item item-${item.kind}`;
    node.dataset.id = item.id;
    node.tabIndex = 0;
    node.setAttribute('role', 'button');
    node.setAttribute('aria-pressed', String(item.id === this.selectedId));
    node.setAttribute('aria-label', this.handlers.t('timeline.item', {
      label: item.label, start: this.handlers.formatTime(item.at), duration: (item.shownDuration / this.view.fps).toFixed(2),
    }));
    node.style.left = `${item.at * this.scale}px`;
    node.style.width = `${Math.max(4, item.shownDuration * this.scale)}px`;
    const label = document.createElement('span');
    label.className = 'item-label';
    label.textContent = item.label;
    node.append(label);
    node.addEventListener('focus', () => this.handlers.onSelect(item.id));
    node.addEventListener('keydown', event => {
      const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!direction || !event.shiftKey || !item.canEdit || !item.duration) return;
      event.preventDefault();
      this.handlers.onTrim(item, Math.max(1, item.duration + direction * KEY_STEP));
    });
    if (item.canEdit && item.duration) {
      const handle = document.createElement('div');
      handle.className = 'trim';
      node.append(handle);
      this.drag(handle, delta => {
        const limit = item.maxDuration ?? Infinity;
        const next = Math.max(1, Math.min(limit, item.duration + delta));
        node.style.width = `${Math.max(4, next * this.scale)}px`;
        return next;
      }, next => this.handlers.onTrim(item, next), item.duration);
      if (item.canMove && item.kind === 'text') this.drag(node, delta => {
        const next = Math.max(0, item.at + delta);
        node.style.left = `${next * this.scale}px`;
        return next;
      }, next => this.handlers.onMove(item, next), item.at, { mouseOnly: true });
    }
    return node;
  }

  drag(target, preview, commit, initial, { mouseOnly = false } = {}) {
    target.addEventListener('pointerdown', event => {
      // 指での本体のドラッグは、タイムラインのスクロールに譲る。
      if (event.button !== 0 || (mouseOnly && event.pointerType === 'touch')) return;
      event.stopPropagation();
      const startX = event.clientX;
      let value = initial;
      let moved = false;
      // 押した時点で選択が変わる。描き直すとつかんだ要素が消えるので、離すまで待たせる。
      this.dragging = true;
      const move = moveEvent => {
        const delta = Math.round((moveEvent.clientX - startX) / this.scale);
        if (!moved && Math.abs(moveEvent.clientX - startX) < 3) return;
        moved = true;
        value = preview(delta);
      };
      const finish = finishEvent => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', finish);
        target.removeEventListener('pointercancel', finish);
        this.dragging = false;
        if (moved && finishEvent.type === 'pointerup' && value !== initial) commit(value);
        this.render();
      };
      target.setPointerCapture(event.pointerId);
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', finish);
      target.addEventListener('pointercancel', finish);
    });
  }
}
