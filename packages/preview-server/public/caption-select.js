// Web プレビュー用の字幕行（captions.json）選択・直接編集・移動・拡縮・折り返し幅。
// 座標計算はアプリ版 common/caption-edit-geometry.ts / caption-zone-write.ts /
// caption-plate-handles.ts / caption-wrap-position.ts と同じ規則を pure 関数として持つ。

export function captionOrientedFrame(rect, scale, rotate) {
  const rawCenter = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
  const width = Math.max(0, rect.right - rect.left) * scale;
  const height = Math.max(0, rect.bottom - rect.top) * scale;
  const radians = rotate * Math.PI / 180;
  const cosine = Math.cos(radians), sine = Math.sin(radians);
  const pivot = rect.pivot ?? rawCenter;
  const offsetX = rawCenter.x - pivot.x, offsetY = rawCenter.y - pivot.y;
  const center = { x: pivot.x + scale * (offsetX * cosine - offsetY * sine),
    y: pivot.y + scale * (offsetX * sine + offsetY * cosine) };
  const corners = [
    [-width / 2, -height / 2], [width / 2, -height / 2],
    [width / 2, height / 2], [-width / 2, height / 2]
  ].map(([x, y]) => ({ x: center.x + x * cosine - y * sine,
    y: center.y + x * sine + y * cosine }));
  return { center, width, height, corners };
}

export function captionWrapAnchorDelta(startCorners, movedCorners, fixedSide) {
  const fixedCorner = fixedSide === 'w' ? 0 : 1;
  return { x: startCorners[fixedCorner].x - movedCorners[fixedCorner].x,
    y: startCorners[fixedCorner].y - movedCorners[fixedCorner].y };
}

export function captionWrapResize(side, start, delta, rotate, scale, outputWidth) {
  const radians = rotate * Math.PI / 180;
  const localDelta = (delta.x * Math.cos(radians) + delta.y * Math.sin(radians))
    / (Number.isFinite(scale) && scale > 0 ? scale : 1);
  const width = Math.min(outputWidth, Math.max(8,
    start.right - start.left + (side === 'e' ? localDelta : -localDelta)));
  const widthPct = Math.round(width / outputWidth * 10000) / 100;
  const roundedWidth = widthPct / 100 * outputWidth;
  return side === 'e' ? { widthPct, left: start.left, right: start.left + roundedWidth }
    : { widthPct, left: start.right - roundedWidth, right: start.right };
}

export function captionWrapPosition(visualLeft, plateTop, outputWidth, outputHeight) {
  if (![visualLeft, plateTop, outputWidth, outputHeight].every(Number.isFinite)
      || outputWidth <= 0 || outputHeight <= 0) {
    throw new Error('文字の位置または出力の大きさが不正です');
  }
  const x = visualLeft / outputWidth;
  const y = plateTop / outputHeight;
  if (x < -0.2 || x > 1.2 || y < -0.2 || y > 1.2) {
    throw new RangeError('文字の位置が画面の外です');
  }
  return { anchor: 'tl', position: {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000
  } };
}

export function captionWrapWidthDrag(side, start, deltaX, outputWidth) {
  const width = Math.min(outputWidth, Math.max(8,
    start.right - start.left + (side === 'e' ? deltaX : -deltaX)));
  const centerX = side === 'e' ? start.left + width / 2 : start.right - width / 2;
  return { widthPct: Math.round(width / outputWidth * 10000) / 100, centerX };
}

export function captionCornerTransform(kind, layout, baseScale, rotation, pointer, startPointer) {
  const cx = (layout.left + layout.right) / 2;
  const cy = (layout.top + layout.bottom) / 2;
  const hx = (layout.right - layout.left) / 2;
  const hy = (layout.bottom - layout.top) / 2;
  const sx = kind.endsWith('w') ? -1 : 1;
  const sy = kind.startsWith('n') ? -1 : 1;
  const rad = rotation * Math.PI / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const ax = -sx * hx, ay = -sy * hy;
  const anchor = { x: cx + baseScale * (c * ax - s * ay),
    y: cy + baseScale * (s * ax + c * ay) };
  const vx = 2 * baseScale * (c * sx * hx - s * sy * hy);
  const vy = 2 * baseScale * (s * sx * hx + c * sy * hy);
  const px = pointer.x + (startPointer ? anchor.x + vx - startPointer.x : 0);
  const py = pointer.y + (startPointer ? anchor.y + vy - startPointer.y : 0);
  const factor = ((px - anchor.x) * vx + (py - anchor.y) * vy) / (vx * vx + vy * vy);
  const scale = Math.round(Math.min(3, Math.max(0.4,
    baseScale * (Number.isFinite(factor) ? factor : 1))) * 1000) / 1000;
  const nextCx = anchor.x - scale * (c * ax - s * ay);
  const nextCy = anchor.y - scale * (s * ax + c * ay);
  return { scale, left: nextCx - hx, top: nextCy - hy, width: layout.right - layout.left, anchor };
}

export function captionHandleRotateValue(baseRotate, center, start, now) {
  const delta = (Math.atan2(now.y - center.y, now.x - center.x)
    - Math.atan2(start.y - center.y, start.x - center.x)) * 180 / Math.PI;
  const base = Number.isFinite(baseRotate) ? baseRotate : 0;
  const value = base + delta;
  const normalized = ((value + 180) % 360 + 360) % 360 - 180;
  return Math.round(normalized * 100) / 100;
}

export function captionEditorLines(text) {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

export function captionEditorValue(innerText, endsWithBreak = false) {
  const text = endsWithBreak && innerText.endsWith('\n\n') ? innerText.slice(0, -1) : innerText;
  const normalized = text.replace(/\r\n?/g, '\n').normalize('NFC');
  return normalized.trim().length === 0 ? '' : normalized.replace(/^[ \t]+|[ \t]+$/g, '');
}

export function captionEditKeyAction(event, isMac) {
  if (event.isComposing || event.keyCode === 229) return 'none';
  if (event.key === 'Escape') return 'cancel';
  if (event.key !== 'Enter') return 'none';
  return (isMac ? event.metaKey : event.ctrlKey) ? 'commit' : 'line-break';
}

export function captionEditingNavigationKey(editing, key) {
  return editing && (key === 'Home' || key === 'End'
    || key === 'ArrowLeft' || key === 'ArrowRight'
    || key === 'ArrowUp' || key === 'ArrowDown');
}

export function captionLineCountFromMetrics(height, lineHeight, paddingTop, paddingBottom) {
  if (![height, lineHeight, paddingTop, paddingBottom].every(Number.isFinite) || lineHeight <= 0) return 1;
  return Math.max(1, Math.round((height - paddingTop - paddingBottom) / lineHeight));
}

export function captionEditorFitWidth(width, targetLines, measureLines) {
  if (!Number.isFinite(width) || width <= 8 || targetLines <= 1 || measureLines(width) >= targetLines) return width;
  let lower = 8, upper = width, fitted = width;
  for (let index = 0; index < 12; index++) {
    const candidate = (lower + upper) / 2;
    if (measureLines(candidate) >= targetLines) { fitted = candidate; lower = candidate; }
    else upper = candidate;
  }
  return Math.floor(fitted * 10) / 10;
}

export function captionEditorWrapWidth(widths) {
  const valid = widths.filter(width => Number.isFinite(width) && width > 0);
  return valid.length ? Math.max(...valid) : undefined;
}

export function captionPositionFromVisualRect(visual, layout, frame, options) {
  if (!(frame.width > 0) || !(frame.height > 0)) {
    throw new Error('出力フレームの幅と高さは正数である必要があります');
  }
  if ((options.scale ?? 1) === 1 && (options.rotate ?? 0) === 0) {
    if (options.timeDomain === 'output') {
      const width = (visual.right - visual.left) / frame.width;
      const height = (visual.bottom - visual.top) / frame.height;
      let x = (visual.left - frame.x) / frame.width;
      let top = (visual.top - frame.y) / frame.height;
      if (![x, top, width, height].every(Number.isFinite)) {
        throw new Error('字幕位置は有限数である必要があります');
      }
      if (options.clamp) {
        x = Math.min(Math.max(0, 1 - width), Math.max(0, x));
        top = Math.min(Math.max(0, 1 - height), Math.max(0, top));
      }
      const vertical = options.anchor[0];
      const y = top + (vertical === 'b' ? height : vertical === 'm' ? height / 2 : 0);
      return { anchor: options.anchor, position: {
        x: Math.round(x * 10000) / 10000,
        y: Math.round(y * 10000) / 10000
      } };
    }
    const topRatio = (visual.top - frame.y) / frame.height;
    const anchor = options.anchor ?? (topRatio < 1 / 3 ? 'tc' : 'bc');
    let x = (visual.left - frame.x) / frame.width;
    const plateH = visual.bottom - visual.top;
    let y = topRatio + (anchor[0] === 'b' ? plateH / frame.height
      : anchor[0] === 'm' ? plateH / frame.height / 2 : 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('字幕位置は有限数である必要があります');
    }
    if (options.clamp) {
      const plateW = visual.right - visual.left;
      const maxX = 1 - plateW / frame.width;
      if (maxX < 0) x = 0;
      else x = Math.min(maxX, Math.max(0, x));
      if (anchor[0] === 'b') {
        const minY = plateH / frame.height;
        y = minY > 1 ? 1 : Math.min(1, Math.max(minY, y));
      } else if (anchor[0] === 't') {
        const maxY = 1 - plateH / frame.height;
        y = maxY < 0 ? 0 : Math.min(maxY, Math.max(0, y));
      } else {
        const half = plateH / frame.height / 2;
        y = Math.min(1 - half, Math.max(half, y));
      }
    }
    return { anchor, position: {
      x: Math.round(x * 10_000) / 10_000,
      y: Math.round(y * 10_000) / 10_000
    } };
  }
  const width = layout.right - layout.left;
  const height = layout.bottom - layout.top;
  const visualWidth = visual.right - visual.left;
  const visualHeight = visual.bottom - visual.top;
  let left = visual.left;
  let top = visual.top;
  if (![width, height, visualWidth, visualHeight, left, top].every(Number.isFinite)
      || width < 0 || height < 0 || visualWidth < 0 || visualHeight < 0) {
    throw new Error('字幕位置は有限数である必要があります');
  }
  if (options.clamp) {
    left = visualWidth > frame.width ? frame.x
      : Math.min(frame.x + frame.width - visualWidth, Math.max(frame.x, left));
    top = visualHeight > frame.height ? frame.y
      : Math.min(frame.y + frame.height - visualHeight, Math.max(frame.y, top));
  }
  const centerX = left + visualWidth / 2;
  const centerY = top + visualHeight / 2;
  const vertical = options.anchor[0];
  const x = (centerX - width / 2 - frame.x) / frame.width;
  const y = (centerY + (vertical === 'b' ? height / 2 : vertical === 't' ? -height / 2 : 0)
    - frame.y) / frame.height;
  return { anchor: options.anchor, position: {
    x: Math.round(x * 10_000) / 10_000,
    y: Math.round(y * 10_000) / 10_000
  } };
}

export function captionCuePositionFromRects(plate, frame, options) {
  if (!(frame.width > 0) || !(frame.height > 0)) {
    throw new Error('出力フレームの幅と高さは正数である必要があります');
  }
  const topRatio = (plate.top - frame.y) / frame.height;
  const anchor = options.anchor ?? (topRatio < 1 / 3 ? 'tc' : 'bc');
  let x = (plate.left - frame.x) / frame.width;
  const height = (plate.bottom - plate.top) / frame.height;
  let y = topRatio + (anchor[0] === 'b' ? height : anchor[0] === 'm' ? height / 2 : 0);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error('字幕位置は有限数である必要があります');
  }
  if (options.clamp) {
    const plateW = plate.right - plate.left;
    const plateH = plate.bottom - plate.top;
    const maxX = 1 - plateW / frame.width;
    if (maxX < 0) x = 0;
    else x = Math.min(maxX, Math.max(0, x));
    if (anchor[0] === 'b') {
      const minY = plateH / frame.height;
      y = minY > 1 ? 1 : Math.min(1, Math.max(minY, y));
    } else if (anchor[0] === 't') {
      const maxY = 1 - plateH / frame.height;
      y = maxY < 0 ? 0 : Math.min(maxY, Math.max(0, y));
    } else {
      const half = plateH / frame.height / 2;
      y = Math.min(1 - half, Math.max(half, y));
    }
  }
  return { anchor, position: { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 } };
}

export function placedCaptionPositionFromRects(plate, frame, options) {
  if (!(frame.width > 0) || !(frame.height > 0)) {
    throw new Error('出力フレームの幅と高さは正数である必要があります');
  }
  const width = (plate.right - plate.left) / frame.width;
  const height = (plate.bottom - plate.top) / frame.height;
  let x = (plate.left - frame.x) / frame.width;
  let top = (plate.top - frame.y) / frame.height;
  if (![x, top, width, height].every(Number.isFinite)) {
    throw new Error('字幕位置は有限数である必要があります');
  }
  if (options.clamp) {
    x = Math.min(Math.max(0, 1 - width), Math.max(0, x));
    top = Math.min(Math.max(0, 1 - height), Math.max(0, top));
  }
  const vertical = options.anchor[0];
  const y = top + (vertical === 'b' ? height : vertical === 'm' ? height / 2 : 0);
  return { anchor: options.anchor, position: {
    x: Math.round(x * 10000) / 10000,
    y: Math.round(y * 10000) / 10000
  } };
}

export function captionGroupPositionFromRects(plate, frame, anchor = 'bc') {
  return captionPositionFromVisualRect(plate, plate, frame, { anchor, clamp: false });
}

function createTranslator(messages) {
  const catalog = messages?.captionCatalog && typeof messages.captionCatalog === 'object'
    ? messages.captionCatalog : {};
  return (key, params = {}) => {
    const text = typeof catalog[key] === 'string' ? catalog[key] : key;
    return text.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, name) =>
      params[name] === undefined ? match : String(params[name]));
  };
}

function interpolate(t, key, params = {}, fallback = '') {
  const value = t(key, params);
  return value === key ? fallback : value;
}

/**
 * Create the caption selection/edit controller for the Web preview.
 * Every DOM operation is host-provided so tests can mount it with a fake document.
 */
export function createCaptionSelectController(options = {}) {
  const doc = options.document ?? globalThis.document;
  const win = options.window ?? globalThis.window;
  const layer = options.layer;
  const wrapper = options.wrapper;
  const stage = options.stage;
  const t = options.t ?? createTranslator(options.messages ?? win?.__AKARI_PREVIEW_MESSAGES__);
  const getOutputSize = options.getOutputSize ?? (() => ({ width: 1280, height: 720 }));
  const getPlates = options.getPlates ?? (() => []);
  const getCaptionStyle = options.getCaptionStyle ?? (() => ({}));
  const canModify = options.canModify ?? (() => false);
  const isOutputMode = options.isOutputMode ?? (() => false);
  const isDrawingTool = options.isDrawingTool ?? (() => false);
  const onSelect = options.onSelect ?? (() => {});
  const onDeselect = options.onDeselect ?? (() => {});
  const onSelectionChange = options.onSelectionChange ?? (() => {});
  const isForeignControlAt = options.isForeignControlAt ?? (() => false);
  const showHint = options.showHint ?? (() => {});
  const showWriteError = options.showWriteError ?? (() => {});
  const clearWriteError = options.clearWriteError ?? (() => {});
  const fetchImpl = options.fetch ?? (typeof win?.fetch === 'function' ? win.fetch.bind(win) : globalThis.fetch);
  const refreshCaptions = options.refreshCaptions ?? null;
  const pauseForEdit = options.pauseForEdit ?? null;

  let selected = null;
  let activeEdit = null;
  let activeGesture = null;
  let box = null;
  let sourceRoot;
  let sourceRootLoaded = false;
  let sourceRootPromise = null;

  const isMac = () => /Mac|iPhone|iPad|iPod/.test(win?.navigator?.platform ?? '');

  function ensureBox() {
    if (box?.isConnected) return box;
    box = doc.createElement('div');
    box.id = 'caption-select-box';
    box.setAttribute('data-akari-interaction', '1');
    for (const kind of ['nw', 'ne', 'sw', 'se', 'e', 'w', 'rot', 'move']) {
      const handle = doc.createElement('i');
      handle.className = 'akari-caption-handle';
      handle.setAttribute('data-h', kind);
      box.appendChild(handle);
    }
    wrapper.appendChild(box);
    return box;
  }

  function hideBox() {
    if (box) {
      box.classList.remove('is-active');
      box.style.left = '0px';
      box.style.top = '0px';
      box.style.width = '0px';
      box.style.height = '0px';
      box.style.transform = '';
    }
    for (const entry of getPlates()) {
      entry.plate?.removeAttribute?.('data-selected');
    }
  }

  function outputFrame() {
    const os = getOutputSize();
    return { x: 0, y: 0, width: Number(os?.width) || 1280, height: Number(os?.height) || 720 };
  }

  function stageMetrics() {
    const stageRect = stage.getBoundingClientRect();
    const frame = outputFrame();
    return {
      stageRect,
      scaleX: stageRect.width > 0 ? stageRect.width / frame.width : 1,
      scaleY: stageRect.height > 0 ? stageRect.height / frame.height : 1,
    };
  }

  function outputPoint(clientX, clientY) {
    const { stageRect, scaleX, scaleY } = stageMetrics();
    return { x: (clientX - stageRect.left) / scaleX, y: (clientY - stageRect.top) / scaleY };
  }

  function inkElements(plate) {
    const block = plate.querySelector?.('.akari-caption__block');
    const elements = block
      ? [block]
      : [...(plate.querySelectorAll?.('.akari-caption__line') ?? [])];
    if (elements.length === 0) {
      const resolved = plate.querySelector?.('.akari-caption__resolved-line');
      if (resolved) elements.push(resolved);
    }
    if (elements.length === 0) {
      const inner = plate.querySelector?.('.akari-caption__plate');
      if (inner) elements.push(inner);
    }
    return elements.filter(element => element?.isConnected !== false);
  }

  function visualRect(plate = selected?.plate) {
    if (!plate?.isConnected) return null;
    if (layer?.style?.visibility === 'hidden') return null;
    const rects = inkElements(plate)
      .map(element => element.getBoundingClientRect())
      .filter(rect => rect.width >= 1 && rect.height >= 1
        && [rect.left, rect.right, rect.top, rect.bottom].every(Number.isFinite));
    if (!rects.length) return null;
    const clientRect = {
      left: Math.min(...rects.map(rect => rect.left)),
      right: Math.max(...rects.map(rect => rect.right)),
      top: Math.min(...rects.map(rect => rect.top)),
      bottom: Math.max(...rects.map(rect => rect.bottom)),
    };
    const topLeft = outputPoint(clientRect.left, clientRect.top);
    const bottomRight = outputPoint(clientRect.right, clientRect.bottom);
    return { left: topLeft.x, right: bottomRight.x, top: topLeft.y, bottom: bottomRight.y };
  }

  function layoutRect(plate = selected?.plate) {
    if (!plate?.isConnected) return null;
    const layoutElement = plate.querySelector?.('.akari-caption__plate') || plate;
    const previousTransform = layoutElement.style.transform;
    const previousRotate = layoutElement.style.rotate;
    const previousScale = layoutElement.style.scale;
    layoutElement.style.transform = 'none';
    layoutElement.style.rotate = 'none';
    layoutElement.style.scale = 'none';
    try {
      const ink = visualRect(plate);
      if (!ink) return null;
      const bounds = layoutElement.getBoundingClientRect();
      const a = outputPoint(bounds.left, bounds.top);
      const b = outputPoint(bounds.right, bounds.bottom);
      return { ...ink, pivot: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    } finally {
      layoutElement.style.transform = previousTransform;
      layoutElement.style.rotate = previousRotate;
      layoutElement.style.scale = previousScale;
    }
  }

  function transformValues(plate = selected?.plate) {
    if (!plate) return { scale: 1, rotate: 0 };
    const style = win.getComputedStyle(plate);
    const scale = Number.parseFloat(style.getPropertyValue('--caption-scale'));
    const rotate = Number.parseFloat(style.getPropertyValue('--caption-rotate'));
    return {
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
      rotate: Number.isFinite(rotate) ? rotate : 0,
    };
  }

  function currentEntry() {
    if (!selected) return null;
    return getPlates().find(entry => entry.sourceId === selected.sourceId) ?? null;
  }

  function refreshSelectionBox() {
    const element = ensureBox();
    if (!selected || activeEdit) {
      hideBox();
      return;
    }
    const entry = currentEntry();
    if (!entry || !entry.plate?.isConnected) {
      hideBox();
      return;
    }
    selected.plate = entry.plate;
    selected.caption = entry.caption;
    selected.index = entry.index;
    const rect = visualRect(entry.plate);
    const layout = layoutRect(entry.plate);
    if (!rect || !layout) {
      hideBox();
      return;
    }
    const transform = transformValues(entry.plate);
    const oriented = captionOrientedFrame(layout, transform.scale, transform.rotate);
    const { stageRect, scaleX, scaleY } = stageMetrics();
    const wrapperRect = wrapper.getBoundingClientRect();
    const width = oriented.width * scaleX;
    const height = oriented.height * scaleY;
    if (!(width >= 1) || !(height >= 1)) {
      hideBox();
      return;
    }
    element.style.left = `${stageRect.left - wrapperRect.left + (oriented.center.x - oriented.width / 2) * scaleX}px`;
    element.style.top = `${stageRect.top - wrapperRect.top + (oriented.center.y - oriented.height / 2) * scaleY}px`;
    element.style.width = `${width}px`;
    element.style.height = `${height}px`;
    element.style.transform = `rotate(${transform.rotate}deg)`;
    element.dataset.readonly = String(!canModify() || isOutputMode());
    element.classList.add('is-active');
    for (const item of getPlates()) {
      if (item.sourceId === selected.sourceId) item.plate?.setAttribute?.('data-selected', '');
      else item.plate?.removeAttribute?.('data-selected');
    }
  }

  function findSourceCaption(root, sourceId) {
    const list = Array.isArray(root) ? root : root?.captions;
    if (!Array.isArray(list)) return undefined;
    return list.find(caption => caption && typeof caption === 'object' && caption.id === sourceId);
  }

  function checkEditable(root, entry) {
    if (!root) return { editable: false, messageKey: 'preview.captionSelect.error.sourceUnavailable' };
    const source = findSourceCaption(root, entry.sourceId);
    if (!source) return { editable: false, messageKey: 'preview.captionSelect.error.notFound' };
    const runs = Array.isArray(source.runs) && source.runs.length > 0;
    const fragments = Array.isArray(source.display_fragments) && source.display_fragments.length > 1;
    const expected = runs && typeof source.display_text === 'string' ? source.display_text : source.text;
    const activeText = typeof entry.caption?.text === 'string' ? entry.caption.text : '';
    if (typeof entry.caption?.originalSourceText === 'string'
        && entry.caption.originalSourceText !== activeText) {
      return { editable: false, messageKey: 'preview.previewWindow.canvas.partCaptionCutOffFixScript' };
    }
    if (fragments || (Number(entry.caption?.fragmentCount) || 1) > 1) {
      return { editable: false, messageKey: 'preview.captionSelect.hint.split' };
    }
    // 原文（text）と表示用の文字（display_text）が違う行は、表示されている文字を直しても
    // 原文への対応が付かない（表示文字を原文として保存し、display_text と runs が消える）。
    // 選ぶ・動かすはできるが、文字は直接直せない（台本側で直す）。
    if (typeof source.display_text === 'string' && source.display_text !== source.text) {
      return { editable: false, messageKey: 'preview.captionSelect.hint.markup' };
    }
    if (typeof expected === 'string' && activeText !== expected) {
      return {
        editable: false,
        messageKey: runs || typeof source.display_text === 'string'
          ? 'preview.captionSelect.hint.markup' : 'preview.captionSelect.hint.split',
      };
    }
    return { editable: true };
  }

  async function loadSourceRoot() {
    if (sourceRootLoaded) return sourceRoot;
    if (!sourceRootPromise) {
      const request = (async () => {
        try {
          if (typeof fetchImpl !== 'function') return null;
          const response = await fetchImpl('/captions.json', { cache: 'no-store' });
          if (!response?.ok) return null;
          return await response.json();
        } catch {
          return null;
        }
      })().then(root => {
        if (sourceRootPromise !== request) return loadSourceRoot();
        sourceRoot = root;
        sourceRootLoaded = root !== null;
        sourceRootPromise = null;
        return root;
      });
      sourceRootPromise = request;
    }
    return sourceRootPromise;
  }

  function invalidateSourceCache() {
    sourceRoot = undefined;
    sourceRootLoaded = false;
    sourceRootPromise = null;
  }

  async function refreshEditability() {
    if (!selected) return;
    const sourceId = selected.sourceId;
    const entry = currentEntry();
    if (!entry) return;
    const root = await loadSourceRoot();
    if (!selected || selected.sourceId !== sourceId) return;
    const result = checkEditable(root, entry);
    selected.editable = result.editable;
    selected.editBlockMessageKey = result.messageKey ?? null;
    onSelectionChange();
  }

  function select(entry, { silent = false } = {}) {
    if (!entry) {
      deselect();
      return;
    }
    const same = selected?.sourceId === entry.sourceId;
    selected = {
      sourceId: entry.sourceId,
      plate: entry.plate,
      caption: entry.caption,
      index: entry.index,
      editable: same ? selected.editable : null,
      editBlockMessageKey: same ? selected.editBlockMessageKey : null,
    };
    if (!same) {
      onSelect(selected);
      void refreshEditability();
    }
    refreshSelectionBox();
    if (!silent) onSelectionChange();
  }

  function deselect() {
    if (activeGesture) cancelGesture();
    if (activeEdit) cancelEdit();
    const had = !!selected;
    selected = null;
    hideBox();
    if (had) {
      onDeselect();
      onSelectionChange();
    } else {
      refreshSelectionBox();
    }
  }

  function hitCaptionAt(clientX, clientY) {
    if (!layer || layer.style?.visibility === 'hidden') return null;
    const entries = getPlates();
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      const plate = entry.plate;
      if (!plate?.isConnected) continue;
      const computed = win.getComputedStyle?.(plate);
      if (computed && (computed.visibility === 'hidden' || computed.display === 'none')) continue;
      for (const element of inkElements(plate)) {
        const rect = element.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        if (clientX >= rect.left - 4 && clientX <= rect.right + 4
            && clientY >= rect.top - 4 && clientY <= rect.bottom + 4) {
          return entry;
        }
      }
    }
    return null;
  }

  function isFrameFit(caption, style) {
    if (style?.background?.fit === 'frame') return true;
    if (caption?.style_vars?.['--caption-plate-fit'] === 'frame') return true;
    if (caption?.textStyleVars?.['--caption-plate-fit'] === 'frame') return true;
    if (selected?.plate) {
      const value = win.getComputedStyle?.(selected.plate)?.getPropertyValue('--caption-plate-fit');
      if (value === 'frame') return true;
    }
    return false;
  }

  function frameCaptionPosition(caption, value) {
    const style = getCaptionStyle(caption) || {};
    if (!isFrameFit(caption, style)) return value;
    return { ...value, anchor: `${value.anchor[0]}c`, position: { y: value.position.y } };
  }

  function restorePlateStyle(plate, originalStyle) {
    if (!plate) return;
    if (originalStyle === null) plate.removeAttribute('style');
    else plate.setAttribute('style', originalStyle);
  }

  function setPlateVariable(plate, name, value) {
    if (value === undefined || value === null) plate.style.removeProperty(name);
    else plate.style.setProperty(name, String(value));
  }

  async function writeCaption(sourceId, patch) {
    if (isOutputMode() || !canModify()) {
      const error = new Error(interpolate(t, 'preview.captionSelect.error.writeFailed', {}, '字幕の保存に失敗しました'));
      throw error;
    }
    let response;
    try {
      if (typeof fetchImpl !== 'function') throw new Error('fetch unavailable');
      response = await fetchImpl('/api/caption-write', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ captionId: sourceId, patch }),
      });
    } catch (error) {
      const wrapped = error instanceof Error ? error : new Error(String(error));
      showWriteError(wrapped);
      throw wrapped;
    }
    if (!response.ok) {
      let message = '';
      try {
        const body = await response.json();
        const findings = Array.isArray(body?.findings) ? body.findings : [];
        const firstError = findings.find(finding => finding?.severity !== 'warning' && typeof finding?.message === 'string');
        message = firstError?.message || body?.error || '';
      } catch { /* ignore */ }
      const error = new Error(message || interpolate(t, 'preview.captionSelect.error.writeFailed', {}, '字幕の保存に失敗しました'));
      error.status = response.status;
      showWriteError(error);
      throw error;
    }
    let result = { ok: true };
    try { result = await response.json(); } catch { /* ignore */ }
    clearWriteError();
    if (Array.isArray(result?.notices) && result.notices.length > 0) {
      showHint(result.notices.join(' ・ '), 4000);
    }
    return result;
  }

  async function refreshAfterWrite() {
    invalidateSourceCache();
    if (typeof refreshCaptions === 'function') {
      try { await refreshCaptions(); } catch { /* the broadcast reload will retry */ }
    }
    if (selected && !currentEntry()) {
      // Keep selection state if the cue is still present after a seek; hide box otherwise.
      refreshSelectionBox();
    } else {
      refreshSelectionBox();
    }
    onSelectionChange();
  }

  function placeCaretAtEnd(element) {
    const selection = win.getSelection?.();
    if (!selection) return;
    const range = doc.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function insertLineBreak(element) {
    if (typeof doc.execCommand === 'function') {
      try {
        if (doc.execCommand('insertLineBreak')) return;
      } catch { /* fall through */ }
    }
    const selection = win.getSelection?.();
    if (!selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const br = doc.createElement('br');
    range.insertNode(br);
    range.setStartAfter(br);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function restoreEditor(edit) {
    if (!edit?.host) return;
    edit.host.innerHTML = edit.originalHtml;
    edit.plate?.classList?.remove('akari-caption-host--editing');
  }

  async function commitEdit() {
    const edit = activeEdit;
    if (!edit) return;
    const nextText = captionEditorValue(edit.editor.innerText || '', edit.editor.lastChild?.nodeName === 'BR');
    activeEdit = null;
    restoreEditor(edit);
    refreshSelectionBox();
    if (nextText === edit.originalText) {
      onSelectionChange();
      return;
    }
    if (!canModify() || isOutputMode()) {
      onSelectionChange();
      return;
    }
    try {
      await writeCaption(edit.sourceId, { text: nextText });
      if (nextText.trim().length === 0) deselect();
      await refreshAfterWrite();
    } catch {
      // writeCaption already showed the reason in the notification banner.
      refreshSelectionBox();
      onSelectionChange();
    }
  }

  function cancelEdit() {
    const edit = activeEdit;
    if (!edit) return;
    activeEdit = null;
    restoreEditor(edit);
    refreshSelectionBox();
    onSelectionChange();
  }

  async function beginEdit(entry) {
    if (isOutputMode() || !canModify()) {
      select(entry);
      return;
    }
    if (activeEdit) {
      if (activeEdit.sourceId === entry.sourceId) return;
      await commitEdit();
    }
    select(entry, { silent: true });
    const root = await loadSourceRoot();
    const current = currentEntry();
    if (!current || current.sourceId !== entry.sourceId) return;
    const editable = checkEditable(root, current);
    if (!editable.editable) {
      selected.editable = false;
      selected.editBlockMessageKey = editable.messageKey;
      onSelectionChange();
      showHint(t(editable.messageKey), 4000);
      return;
    }
    selected.editable = true;
    selected.editBlockMessageKey = null;
    if (typeof pauseForEdit === 'function') {
      try { pauseForEdit(); } catch { /* ignore */ }
    }
    const plate = current.plate;
    const host = plate.querySelector?.('.akari-caption__plate') || plate;
    const originalHtml = host.innerHTML;
    const editor = doc.createElement('div');
    editor.className = 'akari-caption__line';
    editor.setAttribute('contenteditable', 'true');
    editor.setAttribute('spellcheck', 'false');
    editor.setAttribute('data-akari-caption-editing', 'true');
    editor.style.pointerEvents = 'auto';
    editor.style.userSelect = 'text';
    editor.style.whiteSpace = 'pre-wrap';
    editor.style.overflowWrap = 'anywhere';
    editor.style.width = 'max-content';
    editor.style.maxWidth = 'none';
    editor.style.boxSizing = 'border-box';
    const text = typeof current.caption?.text === 'string' ? current.caption.text : '';
    editor.replaceChildren(...captionEditorLines(text).flatMap((line, index) =>
      index ? (line ? [doc.createElement('br'), doc.createTextNode(line)] : [doc.createElement('br')])
        : [doc.createTextNode(line)]));
    host.replaceChildren(editor);
    plate.classList?.add('akari-caption-host--editing');
    activeEdit = {
      sourceId: entry.sourceId,
      plate,
      host,
      editor,
      originalText: text,
      originalHtml,
      composing: false,
    };
    hideBox();
    const onKeyDown = event => {
      if (activeEdit?.editor !== editor) return;
      const action = captionEditKeyAction(event, isMac());
      if (action === 'line-break') {
        event.preventDefault();
        event.stopPropagation();
        insertLineBreak(editor);
      } else if (action === 'commit') {
        event.preventDefault();
        event.stopPropagation();
        void commitEdit();
      } else if (action === 'cancel') {
        event.preventDefault();
        event.stopPropagation();
        cancelEdit();
      } else if (captionEditingNavigationKey(true, event.key)) {
        event.stopPropagation();
      }
    };
    editor.addEventListener('keydown', onKeyDown);
    editor.addEventListener('compositionstart', () => { if (activeEdit?.editor === editor) activeEdit.composing = true; });
    editor.addEventListener('compositionend', () => {
      if (activeEdit?.editor === editor) activeEdit.composing = false;
    });
    editor.addEventListener('input', () => { if (activeEdit?.editor === editor) onSelectionChange(); });
    editor.addEventListener('blur', () => {
      if (activeEdit?.editor === editor) void commitEdit();
    });
    editor.focus?.({ preventScroll: true });
    placeCaretAtEnd(editor);
    onSelectionChange();
  }

  function beginBodyDrag(event, entry) {
    const plate = entry.plate;
    const startVisual = visualRect(plate);
    const startLayout = layoutRect(plate);
    if (!startVisual || !startLayout) return;
    const output = outputPoint(event.clientX, event.clientY);
    const frame = outputFrame();
    const style = getCaptionStyle(entry.caption) || {};
    const anchor = style.text_anchor || 'bc';
    const timeDomain = entry.caption?.time_domain === 'output' ? 'output' : 'source';
    const transform = transformValues(plate);
    const originalTranslate = plate.style.translate || '';
    const originalStyle = plate.getAttribute('style');
    let moved = false;
    let lastDelta = { x: 0, y: 0 };
    activeGesture = {
      kind: 'move',
      entry,
      plate,
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      originalStyle,
      originalTranslate,
    };
    const cleanup = () => {
      win.removeEventListener('pointermove', onMove, true);
      win.removeEventListener('pointerup', onUp, true);
      win.removeEventListener('pointercancel', onCancel, true);
      win.removeEventListener('keydown', onKey, true);
      activeGesture = null;
      layer?.classList?.remove?.('akari-caption-moving');
    };
    const restore = () => {
      restorePlateStyle(plate, originalStyle);
      plate.style.translate = originalTranslate;
      refreshSelectionBox();
    };
    const onMove = moveEvent => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const now = outputPoint(moveEvent.clientX, moveEvent.clientY);
      let dx = now.x - output.x;
      let dy = now.y - output.y;
      if (!moved && Math.hypot(dx, dy) > 2) moved = true;
      if (!moved) return;
      if (moveEvent.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      lastDelta = { x: dx, y: dy };
      plate.style.translate = `${dx}px ${dy}px`;
      refreshSelectionBox();
    };
    const finish = async cancelled => {
      cleanup();
      layer?.classList?.remove?.('akari-caption-moving');
      if (cancelled || !moved) {
        restore();
        return;
      }
      const movedVisual = {
        left: startVisual.left + lastDelta.x,
        right: startVisual.right + lastDelta.x,
        top: startVisual.top + lastDelta.y,
        bottom: startVisual.bottom + lastDelta.y,
      };
      let value;
      try {
        value = frameCaptionPosition(entry.caption, captionPositionFromVisualRect(
          movedVisual, startLayout, frame, { anchor, clamp: false, timeDomain, ...transform }
        ));
      } catch (error) {
        showWriteError(error);
        restore();
        return;
      }
      try {
        await writeCaption(entry.sourceId, { cuePosition: value });
        plate.style.translate = '';
        await refreshAfterWrite();
      } catch {
        restore();
      }
    };
    const onUp = upEvent => {
      if (upEvent.pointerId !== undefined && upEvent.pointerId !== event.pointerId) return;
      void finish(false);
    };
    const onCancel = cancelEvent => {
      if (cancelEvent.pointerId !== undefined && cancelEvent.pointerId !== event.pointerId) return;
      void finish(true);
    };
    const onKey = keyEvent => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        void finish(true);
      }
    };
    layer?.classList?.add?.('akari-caption-moving');
    win.addEventListener('pointermove', onMove, true);
    win.addEventListener('pointerup', onUp, true);
    win.addEventListener('pointercancel', onCancel, true);
    win.addEventListener('keydown', onKey, true);
  }

  function beginHandleDrag(event, handle, entry) {
    const kind = handle.getAttribute('data-h');
    if (!['nw', 'ne', 'sw', 'se', 'e', 'w', 'rot', 'move'].includes(kind)) return;
    if (kind === 'move') {
      beginBodyDrag(event, entry);
      return;
    }
    const plate = entry.plate;
    const startVisual = visualRect(plate);
    const startLayout = layoutRect(plate);
    if (!startVisual || !startLayout) return;
    const transform = transformValues(plate);
    const baseScale = transform.scale;
    const baseRotate = transform.rotate;
    const startPoint = outputPoint(event.clientX, event.clientY);
    const center = { x: (startVisual.left + startVisual.right) / 2, y: (startVisual.top + startVisual.bottom) / 2 };
    const frame = outputFrame();
    const startCorners = ['e', 'w'].includes(kind)
      ? captionOrientedFrame(startLayout, baseScale, baseRotate).corners : null;
    const fixedSide = kind === 'e' ? 'w' : 'e';
    const originalStyle = plate.getAttribute('style');
    let moved = false;
    let lastPatch = null;
    activeGesture = { kind: 'handle', entry, plate, pointerId: event.pointerId, originalStyle };
    const cleanup = () => {
      win.removeEventListener('pointermove', onMove, true);
      win.removeEventListener('pointerup', onUp, true);
      win.removeEventListener('pointercancel', onCancel, true);
      win.removeEventListener('keydown', onKey, true);
      activeGesture = null;
      layer?.classList?.remove?.('akari-caption-transforming');
    };
    const restore = () => {
      restorePlateStyle(plate, originalStyle);
      refreshSelectionBox();
    };
    const onMove = moveEvent => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const now = outputPoint(moveEvent.clientX, moveEvent.clientY);
      if (!moved && Math.hypot(now.x - startPoint.x, now.y - startPoint.y) > 2) moved = true;
      if (!moved) return;
      try {
        if (kind === 'rot') {
          const angle = captionHandleRotateValue(baseRotate, center, startPoint, now);
          lastPatch = { rotate: angle };
          setPlateVariable(plate, '--caption-rotate', `${angle}deg`);
        } else if (kind === 'e' || kind === 'w') {
          const wrap = captionWrapResize(kind, startLayout,
            { x: now.x - startPoint.x, y: now.y - startPoint.y }, baseRotate, baseScale, frame.width);
          setPlateVariable(plate, '--caption-wrap-width', `${wrap.widthPct}%`);
          setPlateVariable(plate, '--caption-plate-margin', '0');
          setPlateVariable(plate, '--caption-left', `${wrap.left / frame.width * 100}%`);
          setPlateVariable(plate, '--caption-top', `${startLayout.top / frame.height * 100}%`);
          setPlateVariable(plate, '--caption-bottom', 'auto');
          setPlateVariable(plate, '--caption-translate', 'none');
          const movedLayout = layoutRect(plate);
          if (!movedLayout) { restore(); lastPatch = null; return; }
          const movedCorners = captionOrientedFrame(movedLayout, baseScale, baseRotate).corners;
          const anchorDelta = captionWrapAnchorDelta(startCorners, movedCorners, fixedSide);
          const placement = captionWrapPosition(wrap.left + anchorDelta.x,
            startLayout.top + anchorDelta.y, frame.width, frame.height);
          const value = frameCaptionPosition(entry.caption, placement);
          lastPatch = { wrapWidthPct: wrap.widthPct, cuePosition: { captionId: entry.sourceId, value } };
          setPlateVariable(plate, '--caption-left', `${placement.position.x * 100}%`);
          setPlateVariable(plate, '--caption-top', `${placement.position.y * 100}%`);
        } else {
          const next = captionCornerTransform(kind, startLayout, baseScale, baseRotate, now, startPoint);
          const value = frameCaptionPosition(entry.caption, { anchor: 'tl', position: {
            x: next.left / frame.width,
            y: next.top / frame.height,
          } });
          lastPatch = { scale: next.scale, cuePosition: { captionId: entry.sourceId, value } };
          setPlateVariable(plate, '--caption-scale', String(next.scale));
          setPlateVariable(plate, '--caption-left', `${next.left / frame.width * 100}%`);
          setPlateVariable(plate, '--caption-top', `${next.top / frame.height * 100}%`);
          setPlateVariable(plate, '--caption-bottom', 'auto');
          setPlateVariable(plate, '--caption-translate', 'none');
          setPlateVariable(plate, '--caption-width', `${next.width}px`);
          setPlateVariable(plate, '--caption-right', 'auto');
          setPlateVariable(plate, '--caption-align-items', 'flex-start');
          setPlateVariable(plate, '--caption-line-margin', '0');
          setPlateVariable(plate, '--caption-line-max-width', '100%');
        }
      } catch (error) {
        if (!(error instanceof RangeError)) showWriteError(error);
        restore();
        lastPatch = null;
        return;
      }
      refreshSelectionBox();
    };
    const finish = async cancelled => {
      cleanup();
      if (cancelled || !moved || !lastPatch) {
        restore();
        return;
      }
      const patch = lastPatch;
      try {
        await writeCaption(entry.sourceId, {
          plateTransform: { captionIds: [entry.sourceId], ...patch },
        });
        await refreshAfterWrite();
      } catch {
        restore();
      }
    };
    const onUp = upEvent => {
      if (upEvent.pointerId !== undefined && upEvent.pointerId !== event.pointerId) return;
      void finish(false);
    };
    const onCancel = cancelEvent => {
      if (cancelEvent.pointerId !== undefined && cancelEvent.pointerId !== event.pointerId) return;
      void finish(true);
    };
    const onKey = keyEvent => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        void finish(true);
      }
    };
    layer?.classList?.add?.('akari-caption-transforming');
    win.addEventListener('pointermove', onMove, true);
    win.addEventListener('pointerup', onUp, true);
    win.addEventListener('pointercancel', onCancel, true);
    win.addEventListener('keydown', onKey, true);
  }

  function cancelGesture() {
    if (!activeGesture) return;
    const gesture = activeGesture;
    restorePlateStyle(gesture.plate, gesture.originalStyle);
    activeGesture = null;
    layer?.classList?.remove?.('akari-caption-moving');
    layer?.classList?.remove?.('akari-caption-transforming');
    refreshSelectionBox();
  }

  function isForeignControl(event) {
    if (isForeignControlAt(event.clientX, event.clientY)) return true;
    const control = event.target?.closest?.('[data-akari-interaction], button, input, select, textarea, [contenteditable="true"]');
    if (!control) return false;
    return !(box && (control === box || box.contains?.(control)));
  }

  function onWindowPointerDown(event) {
    if (event.button !== 0 && event.button !== undefined) return;
    if (isDrawingTool()) return;
    const handle = event.target?.closest?.('#caption-select-box .akari-caption-handle');
    if (handle) {
      if (!selected || !currentEntry()) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (!canModify() || isOutputMode()) return;
      if (activeEdit) return;
      const entry = currentEntry();
      beginHandleDrag(event, handle, entry);
      return;
    }
    if (activeEdit && (event.target === activeEdit.editor
        || activeEdit.editor.contains?.(event.target))) {
      event.stopPropagation?.();
      return;
    }
    // ほかの操作 UI（追加映像のクロップのハンドル・パースのボタン、部品の選択枠のハンドル、
    // ボタンや入力欄）の上では字幕の当たり判定をしない。字幕は座標だけで判定するので、
    // 重なっていると対象のハンドラへ届く前に字幕が横取りしていた。
    if (isForeignControl(event)) return;
    const entry = hitCaptionAt(event.clientX, event.clientY);
    if (!entry) {
      if (activeEdit) {
        void commitEdit();
        return;
      }
      if (selected && pointInsideStage(event.clientX, event.clientY)) {
        deselect();
      }
      return;
    }
    event.preventDefault?.();
    event.stopPropagation?.();
    if (activeEdit) {
      void commitEdit();
      return;
    }
    if (selected?.sourceId !== entry.sourceId) select(entry);
    else {
      selected.plate = entry.plate;
      selected.caption = entry.caption;
      selected.index = entry.index;
      refreshSelectionBox();
      onSelectionChange();
    }
    if (canModify() && !isOutputMode()) beginBodyDrag(event, entry);
  }

  function onWindowDblClick(event) {
    if (isDrawingTool()) return;
    if (activeEdit && (event.target === activeEdit.editor
        || activeEdit.editor.contains?.(event.target))) {
      event.stopPropagation?.();
      return;
    }
    if (isForeignControl(event)) return;
    const entry = hitCaptionAt(event.clientX, event.clientY);
    if (!entry) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    if (selected?.sourceId !== entry.sourceId) select(entry);
    if (isOutputMode() || !canModify()) {
      onSelectionChange();
      return;
    }
    void beginEdit(entry);
  }

  function pointInsideStage(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    return clientX >= rect.left && clientX <= rect.right
      && clientY >= rect.top && clientY <= rect.bottom;
  }

  function onWindowClick(event) {
    if (isDrawingTool()) return;
    if (event.target?.closest?.('#caption-select-box .akari-caption-handle')) {
      event.preventDefault?.();
      event.stopPropagation?.();
      return;
    }
    if (activeEdit && (event.target === activeEdit.editor
        || activeEdit.editor.contains?.(event.target))) {
      event.stopPropagation?.();
      return;
    }
    if (isForeignControl(event)) return;
    const entry = hitCaptionAt(event.clientX, event.clientY);
    if (entry) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }
  }

  win.addEventListener('pointerdown', onWindowPointerDown, true);
  win.addEventListener('dblclick', onWindowDblClick, true);
  win.addEventListener('click', onWindowClick, true);
  const onResize = () => refreshSelectionBox();
  win.addEventListener('resize', onResize);
  if (typeof win.ResizeObserver === 'function' && wrapper) {
    try { new win.ResizeObserver(onResize).observe(wrapper); } catch { /* ignore */ }
  }

  return {
    select,
    deselect,
    clearSelection: deselect,
    refresh: refreshSelectionBox,
    invalidateSourceCache,
    getSelectionInfo: () => {
      if (!selected) return null;
      const entry = currentEntry();
      if (entry) {
        selected.plate = entry.plate;
        selected.caption = entry.caption;
        selected.index = entry.index;
      }
      return {
        sourceId: selected.sourceId,
        index: selected.index,
        start: selected.caption?.start,
        end: selected.caption?.end,
        text: activeEdit?.editor ? (activeEdit.editor.innerText || '') : (selected.caption?.text ?? ''),
        editing: Boolean(activeEdit),
        editBlocked: selected.editable === false,
        editBlockMessageKey: selected.editBlockMessageKey ?? null,
        canModify: canModify(),
        output: isOutputMode(),
        originalText: activeEdit?.originalText,
      };
    },
    setDrawingToolActive: active => {
      if (active) {
        if (activeEdit) cancelEdit();
        if (selected) deselect();
        else hideBox();
      } else {
        refreshSelectionBox();
      }
    },
    cancelActiveGesture: cancelGesture,
    hitCaptionAt,
  };
}
