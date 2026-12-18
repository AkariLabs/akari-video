// Web UI の保存される注釈（review.json）の純粋ロジック。
// アプリ版 chat-review-attachments.ts / annotation-agent-packet.ts / pen-stroke-description.ts /
// batch-annotation-handoff.ts と同じ写像・組み立てを保つ（サーバー経由で同じ review.json を読み書きする）。

export const PREVIEW_POINT_REGION_SIZE = 0.02;

function clamp(value, min = 0, max = 1) {
  return Math.max(min, Math.min(max, value));
}

export function normalizeReviewPoint(clientX, clientY, rect) {
  return {
    x: clamp((clientX - rect.left) / rect.width),
    y: clamp((clientY - rect.top) / rect.height),
  };
}

export function previewPointRegion(point) {
  const size = PREVIEW_POINT_REGION_SIZE;
  return {
    box: [
      Math.min(1 - size, Math.max(0, point[0] - size / 2)),
      Math.min(1 - size, Math.max(0, point[1] - size / 2)),
      size,
      size,
    ],
  };
}

export function reviewBoxFromPoints(points) {
  if (!Array.isArray(points) || !points.length) return undefined;
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function penShapeFromPoints(points) {
  const shape = reviewBoxFromPoints(points);
  if (!shape) return undefined;
  if (points.length === 1) {
    shape.x = Math.max(0, shape.x - 0.035);
    shape.y = Math.max(0, shape.y - 0.035);
    shape.w = 0.07;
    shape.h = 0.07;
  }
  return shape;
}

export function normalizePenPoints(points, limit = 100) {
  if (!Array.isArray(points)) return [];
  const result = points
    .filter(point => Array.isArray(point) && point.length === 2)
    .map(point => [clamp(Number(point[0])), clamp(Number(point[1]))]);
  if (result.length === 1) {
    result.push([Math.min(1, result[0][0] + 0.001), result[0][1]]);
  }
  if (result.length > limit && limit > 1) {
    const original = result.slice();
    result.length = 0;
    for (let index = 0; index < limit; index += 1) {
      result.push(original[Math.round(index * (original.length - 1) / (limit - 1))]);
    }
  }
  return result;
}

export function buildAnnotationRequest(mark) {
  if (!mark || typeof mark !== 'object') throw new Error('Invalid annotation mark');
  const sourceT = Number.isFinite(mark.sourceT) ? mark.sourceT : mark.time;
  if (!Number.isFinite(sourceT)) throw new Error('Invalid annotation time');
  const request = {
    ...(mark.src ? { src: mark.src } : {}),
    ...(mark.target ? { target: mark.target } : {}),
    sourceT,
  };
  if (mark.tool === 'range') {
    let sourceRange = Array.isArray(mark.sourceRange) ? mark.sourceRange : null;
    if (!sourceRange && Number.isFinite(mark.timeEnd)) {
      sourceRange = [Math.min(mark.time, mark.timeEnd), Math.max(mark.time, mark.timeEnd)];
    }
    if (sourceRange) request.sourceRange = [sourceRange[0], sourceRange[1]];
  }
  if (mark.tool === 'pin' && mark.shape
    && Number.isFinite(mark.shape.x) && Number.isFinite(mark.shape.y)) {
    request.point = [clamp(mark.shape.x), clamp(mark.shape.y)];
  }
  if (mark.tool === 'pen' && Array.isArray(mark.points) && mark.points.length) {
    request.strokes = [{
      tool: 'pen',
      space: 'content-rect',
      frame: { sourceT, cutIndex: mark.cutIndex ?? null },
      points: mark.points.map(point => [point[0], point[1]]),
    }];
  }
  request.text = typeof mark.text === 'string' ? mark.text : '';
  return request;
}

export function toAnnotationSegments(segments) {
  if (!Array.isArray(segments)) return [];
  const result = [];
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object') continue;
    const outStart = Number(segment.outStart);
    const outEnd = Number(segment.outEnd);
    if (!Number.isFinite(outStart) || !Number.isFinite(outEnd) || outEnd < outStart) continue;
    if (segment.kind === 'gap' || segment.isGap) {
      result.push({ kind: 'gap', outStart, outEnd, cutIndex: null, in: null, out: null, speed: 1 });
      continue;
    }
    const sourceIn = Number(segment.in ?? segment.inSec);
    const sourceOut = Number(segment.out ?? segment.outSec);
    if (!Number.isFinite(sourceIn) || !Number.isFinite(sourceOut)) continue;
    const speed = Number(segment.speed) > 0 ? Number(segment.speed) : 1;
    const cutIndex = Number.isInteger(segment.cutIndex) ? segment.cutIndex
      : Number.isInteger(segment.index) && segment.index >= 0 ? segment.index : null;
    result.push({
      kind: 'src',
      outStart,
      outEnd,
      cutIndex,
      src: typeof segment.src === 'string' && segment.src ? segment.src : undefined,
      in: sourceIn,
      out: sourceOut,
      speed,
    });
  }
  return result;
}

/**
 * 出力時刻 → 素材時刻。アプリ版 preview-script-bootstrap.ts の timelineToSource と同じ順
 * （境界で次のセグメントを選び、各セグメントの in から speed 倍で進める）。
 */
export function annotationFrameAt(segments, outputTime) {
  const list = toAnnotationSegments(segments);
  // 素材の区間が無い動画（HTML だけ・カット無し）は、アプリ版と同じく出力秒をそのまま素材秒とする
  if (!list.some(segment => segment.kind === 'src')) {
    return { timelineT: outputTime, sourceT: outputTime, cutIndex: null };
  }
  let chosen = list[list.length - 1];
  for (let index = 0; index < list.length; index += 1) {
    if (outputTime < list[index].outEnd || index === list.length - 1) {
      chosen = list[index];
      break;
    }
  }
  if (chosen.kind === 'gap') {
    return { timelineT: outputTime, sourceT: null, cutIndex: null };
  }
  const speed = chosen.speed > 0 ? chosen.speed : 1;
  const clamped = Math.max(chosen.outStart, Math.min(outputTime, chosen.outEnd));
  return {
    timelineT: outputTime,
    sourceT: chosen.in + (clamped - chosen.outStart) * speed,
    cutIndex: chosen.cutIndex,
    ...(chosen.src ? { src: chosen.src } : {}),
  };
}

function annotationSourceStart(annotation) {
  if (Number.isFinite(annotation?.sourceT)) return annotation.sourceT;
  if (Array.isArray(annotation?.sourceRange) && Number.isFinite(annotation.sourceRange[0])) {
    return annotation.sourceRange[0];
  }
  if (Array.isArray(annotation?.strokes) && annotation.strokes.length) {
    const sourceT = annotation.strokes[0]?.frame?.sourceT;
    if (Number.isFinite(sourceT)) return sourceT;
  }
  return null;
}

/** 素材時刻 → 出力時刻。複数ソースは src が一致する区間を優先し、無ければ全体から探す。 */
export function annotationOutputTime(segments, annotation) {
  const list = toAnnotationSegments(segments)
    .filter(segment => segment.kind === 'src' && Number.isFinite(segment.in) && Number.isFinite(segment.out));
  const sourceT = annotationSourceStart(annotation);
  if (!Number.isFinite(sourceT)) return null;
  // 素材の区間が無い動画は、作成時と同じく素材秒＝出力秒（逆変換も恒等）
  if (!list.length) return Math.max(0, sourceT);
  const src = typeof annotation?.src === 'string' && annotation.src ? annotation.src : null;
  let candidates = src ? list.filter(segment => segment.src === src) : list;
  if (!candidates.length) candidates = list;
  for (const segment of candidates) {
    if (segment.in <= sourceT && sourceT < segment.out) {
      return segment.outStart + (sourceT - segment.in) / segment.speed;
    }
  }
  const next = candidates.find(segment => segment.in > sourceT);
  if (next) return next.outStart;
  const last = candidates[candidates.length - 1];
  const clamped = Math.max(last.in, Math.min(sourceT, last.out));
  return last.outStart + (clamped - last.in) / last.speed;
}

function segmentAtOutput(list, outputTime) {
  for (let index = 0; index < list.length; index += 1) {
    if (outputTime < list[index].outEnd || index === list.length - 1) return list[index];
  }
  return null;
}

/**
 * 範囲の注釈の素材区間。始点と終点が同じ素材なら [小さい方, 大きい方]（アプリ版と同じ）。
 * 別の素材（またはつなぎ目の隙間）をまたぐときは、素材秒の範囲が別の素材を指してしまうので、
 * 開始側（出力時刻の早い方）の素材の区間の終わりで切る（clipped: true）。開始側が隙間なら作れない（null）。
 */
export function annotationSourceRange(segments, startFrame, endFrame) {
  if (!startFrame || !endFrame || !Number.isFinite(startFrame.sourceT) || !Number.isFinite(endFrame.sourceT)) return null;
  const list = toAnnotationSegments(segments);
  const [first, last] = Number(startFrame.timelineT) <= Number(endFrame.timelineT)
    ? [startFrame, endFrame] : [endFrame, startFrame];
  if (!list.some(segment => segment.kind === 'src')) {
    if (first.sourceT === last.sourceT) return null;
    return { sourceRange: [Math.min(first.sourceT, last.sourceT), Math.max(first.sourceT, last.sourceT)], clipped: false };
  }
  const firstSegment = segmentAtOutput(list, Number(first.timelineT));
  const lastSegment = segmentAtOutput(list, Number(last.timelineT));
  if (!firstSegment || firstSegment.kind !== 'src') return null;
  const sameSource = lastSegment?.kind === 'src' && (firstSegment.src ?? null) === (lastSegment.src ?? null);
  if (sameSource) {
    if (first.sourceT === last.sourceT) return null;
    return { sourceRange: [Math.min(first.sourceT, last.sourceT), Math.max(first.sourceT, last.sourceT)], clipped: false };
  }
  const end = firstSegment.out;
  if (!(end > first.sourceT)) return null;
  return { sourceRange: [first.sourceT, end], clipped: true, frame: first, outputEnd: firstSegment.outEnd };
}

export function annotationOutputRange(segments, annotation) {
  const sourceT = annotationSourceStart(annotation);
  if (!Number.isFinite(sourceT)) return null;
  const start = annotationOutputTime(segments, annotation);
  if (start === null) return null;
  if (!Array.isArray(annotation?.sourceRange) || annotation.sourceRange.length !== 2) {
    return { start, end: start };
  }
  const [rangeStart, rangeEnd] = annotation.sourceRange;
  if (!Number.isFinite(rangeEnd) || rangeEnd <= rangeStart) return { start, end: start };
  const end = annotationOutputTime(segments, { ...annotation, sourceT: Math.max(rangeStart, rangeEnd - 1e-6) });
  return { start, end: end === null ? start : Math.max(start, end) };
}

export function markFromAnnotation(annotation) {
  if (!annotation || typeof annotation !== 'object') return null;
  const box = annotation.region?.box;
  const validBox = Array.isArray(box) && box.length === 4 && box.every(Number.isFinite)
    ? { x: box[0], y: box[1], w: box[2], h: box[3] } : null;
  const range = Array.isArray(annotation.sourceRange) && annotation.sourceRange.length === 2
    && annotation.sourceRange.every(Number.isFinite)
    ? { start: annotation.sourceRange[0], end: annotation.sourceRange[1] } : null;
  const stroke = Array.isArray(annotation.strokes)
    ? annotation.strokes.find(candidate => candidate && candidate.tool === 'pen'
      && candidate.space === 'content-rect' && Array.isArray(candidate.points) && candidate.points.length >= 2)
    : null;
  const base = {
    id: annotation.id,
    sourceT: annotation.sourceT,
    cutIndex: stroke?.frame?.cutIndex ?? null,
    src: typeof annotation.src === 'string' ? annotation.src : undefined,
    text: typeof annotation.text === 'string' ? annotation.text : '',
    status: annotation.status,
    annotation,
  };
  if (stroke) {
    const points = stroke.points.map(point => [Number(point[0]), Number(point[1])]);
    return {
      ...base,
      tool: 'pen',
      sourceT: Number.isFinite(annotation.sourceT) ? annotation.sourceT : stroke.frame?.sourceT,
      points,
      shape: reviewBoxFromPoints(points.map(([x, y]) => ({ x, y }))),
      ...(range ? { sourceRange: [range.start, range.end] } : {}),
    };
  }
  if (range) {
    return {
      ...base,
      tool: 'range',
      sourceT: range.start,
      time: range.start,
      timeEnd: range.end,
      sourceRange: [range.start, range.end],
    };
  }
  if (validBox) {
    return {
      ...base,
      tool: 'pin',
      shape: { x: validBox.x + validBox.w / 2, y: validBox.y + validBox.h / 2 },
      box: validBox,
    };
  }
  return { ...base, tool: 'instant' };
}

function renderItemFromMark({ id, mark, outputStart, outputEnd, active, selected, draft, text, status }) {
  return {
    id,
    tool: mark.tool,
    points: mark.points,
    shape: mark.shape,
    box: mark.box,
    sourceRange: mark.sourceRange,
    sourceT: mark.sourceT,
    outputStart,
    outputEnd,
    active,
    selected,
    draft,
    text: text ?? mark.text ?? '',
    status: status ?? mark.status ?? 'open',
  };
}

export function annotationRenderItems({ annotations = [], draft = null, segments = [], outputTime = 0, selectedId = null } = {}) {
  const items = [];
  for (const annotation of annotations) {
    const mark = markFromAnnotation(annotation);
    if (!mark) continue;
    const output = mark.tool === 'range'
      ? annotationOutputRange(segments, annotation)
      : { start: annotationOutputTime(segments, annotation), end: annotationOutputTime(segments, annotation) };
    if (!output || output.start === null) continue;
    const selected = annotation.id === selectedId;
    const windowStart = mark.tool === 'range' ? output.start - 1.5 : output.start - 1.5;
    const windowEnd = mark.tool === 'range' ? output.end + 1.5 : output.start + 1.5;
    const active = selected || (outputTime >= windowStart && outputTime <= windowEnd);
    items.push(renderItemFromMark({
      id: annotation.id,
      mark,
      outputStart: output.start,
      outputEnd: output.end,
      active,
      selected,
      draft: false,
      text: annotation.text,
      status: annotation.status,
    }));
  }
  if (draft) {
    const output = draft.tool === 'range'
      ? annotationOutputRange(segments, { sourceRange: draft.sourceRange, sourceT: draft.sourceT })
      : { start: annotationOutputTime(segments, { sourceT: draft.sourceT, src: draft.src }), end: null };
    const outputStart = output?.start ?? (Number.isFinite(draft.time) ? draft.time : outputTime);
    const outputEnd = output?.end ?? outputStart;
    items.push(renderItemFromMark({
      id: '__draft__',
      mark: draft,
      outputStart,
      outputEnd,
      active: true,
      selected: false,
      draft: true,
      text: draft.text,
      status: 'open',
    }));
  }
  return items;
}

export function annotationStatusAction(status) {
  if (status === 'open') return 'addressed';
  if (status === 'addressed') return 'resolved';
  return null;
}

export function formatAnnotationClock(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.floor(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function formatAnnotationPacketSeconds(seconds) {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function describeAnnotationPosition(region, t) {
  if (!region || !Array.isArray(region.box)) return undefined;
  const [x, y, width, height] = region.box;
  return t('annotationscommon.annotationPosition.text.center', {
    x: Math.round((x + width / 2) * 100),
    y: Math.round((y + height / 2) * 100),
  });
}

export function describePenStrokes(strokes, t) {
  if (!Array.isArray(strokes) || !strokes.length) return undefined;
  const first = strokes[0];
  const points = first?.points;
  if (first?.tool !== 'pen' || first?.space !== 'content-rect' || !Array.isArray(points)
    || points.length < 2 || points.some(point => !Array.isArray(point) || point.length !== 2
      || point.some(value => !Number.isFinite(value)))) {
    return t('annotationscommon.penStrokes.text.present');
  }
  const [startX, startY] = points[0];
  const [endX, endY] = points[points.length - 1];
  const distance = Math.hypot(endX - startX, endY - startY);
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index][0] - points[index - 1][0], points[index][1] - points[index - 1][1]);
  }
  if (length === 0) return t('annotationscommon.penStrokes.text.present');
  let description;
  if (distance < length * 0.15) {
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    description = t('annotationscommon.penStrokes.text.enclosure', {
      x: Math.round((Math.min(...xs) + Math.max(...xs)) * 50),
      y: Math.round((Math.min(...ys) + Math.max(...ys)) * 50),
    });
  } else {
    const directions = ['right', 'upRight', 'up', 'upLeft', 'left', 'downLeft', 'down', 'downRight'];
    const octant = ((Math.round(Math.atan2(startY - endY, endX - startX) / (Math.PI / 4)) % 8) + 8) % 8;
    description = t('annotationscommon.penStrokes.text.open', {
      startX: Math.round(startX * 100),
      startY: Math.round(startY * 100),
      endX: Math.round(endX * 100),
      endY: Math.round(endY * 100),
      direction: t(`annotationscommon.penStrokes.text.direction.${directions[octant]}`),
    });
  }
  return strokes.length > 1
    ? `${description}${t('annotationscommon.penStrokes.text.more', { count: strokes.length - 1, n: strokes.length - 1 })}`
    : description;
}

export function composeAnnotationAgentPacket(input, t) {
  const timeLabel = input.sourceRange
    ? `${formatAnnotationPacketSeconds(input.sourceRange[0])}〜${formatAnnotationPacketSeconds(input.sourceRange[1])}`
    : input.sourceT !== null
      ? formatAnnotationPacketSeconds(input.sourceT)
      : t('annotationscommon.annotationPacket.text.documentImage');
  const details = [];
  if (input.target) {
    details.push(t('annotationscommon.annotationPacket.text.target', {
      target: input.target,
      label: input.targetLabel ? `（${input.targetLabel}）` : '',
    }));
  }
  const stroke = describePenStrokes(input.strokes, t);
  if (stroke || input.hasStrokes) {
    details.push(stroke ?? t('annotationscommon.penStrokes.text.present'));
  } else {
    const position = describeAnnotationPosition(input.region, t);
    if (position) details.push(position);
  }
  const suffix = details.length > 0 ? `・${details.join('・')}` : '';
  const body = input.text.trim() ? input.text.trim() : t('annotationscommon.annotationPacket.text.noBody');
  return t('annotationscommon.annotationPacket.text.prompt', {
    id: input.id,
    time: timeLabel,
    details: suffix,
    body,
  });
}

function resolveUiTargetLabel(target, uiTargetLabels = {}) {
  if (typeof target !== 'string') return null;
  const match = /^ui:(.+)$/.exec(target);
  if (!match) return null;
  const uiTargetId = match[1];
  const indexed = uiTargetLabels?.[uiTargetId];
  if (typeof indexed === 'string' && indexed.trim()) return indexed.trim();
  const cut = /^timeline:cut:(\d+)$/.exec(uiTargetId);
  if (cut) return `C${Number(cut[1]) + 1}`;
  return uiTargetId;
}

export function composeSingleAnnotationHandoff(annotation, t, uiTargetLabels = {}) {
  return composeAnnotationAgentPacket({
    id: annotation.id,
    sourceT: annotation.sourceT,
    sourceRange: annotation.sourceRange ?? null,
    target: annotation.target ?? null,
    targetLabel: resolveUiTargetLabel(annotation.target, uiTargetLabels),
    text: annotation.text ?? '',
    strokes: annotation.strokes ?? null,
    region: annotation.region ?? null,
  }, t);
}

export function composeBatchAnnotationHandoff(annotations, t) {
  const lines = [t('annotationscommon.batchHandoff.text.heading', { count: annotations.length, n: annotations.length })];
  for (const annotation of annotations) {
    const seconds = annotation.sourceT;
    const rounded = seconds === null || seconds === undefined ? null : Math.max(0, Math.round(seconds));
    const time = rounded === null ? '' : `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
    const stroke = describePenStrokes(annotation.strokes ?? [], t);
    const location = stroke || annotation.strokes?.length ? undefined : describeAnnotationPosition(annotation.region, t);
    const parts = [annotation.id, time, annotation.target ?? '',
      String(annotation.text ?? '').replace(/\s*\r?\n\s*/g, ' ').trim()].filter(Boolean);
    lines.push(`・${parts.join(' ')}${stroke || location ? `（${stroke ?? location}）` : ''}`);
  }
  return lines.join('\n');
}

export function composePreviewAnnotationPacket(annotations, t) {
  if (!Array.isArray(annotations) || !annotations.length) return '';
  return annotations.length === 1
    ? composeSingleAnnotationHandoff(annotations[0], t)
    : composeBatchAnnotationHandoff(annotations, t);
}

export function createAnnotationTranslator(catalog, language = 'ja') {
  const entries = catalog && typeof catalog === 'object' ? catalog : {};
  return function translate(key, params = {}) {
    const count = Number(params.n);
    const suffix = Number.isFinite(count) ? new Intl.PluralRules(language).select(count) : null;
    const requested = suffix && Object.prototype.hasOwnProperty.call(entries, `${key}_${suffix}`)
      ? `${key}_${suffix}` : key;
    const fallback = requested.endsWith('_one') ? `${key}_other` : requested;
    const value = entries[requested] ?? entries[fallback] ?? key;
    return String(value).replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g,
      (match, name) => params[name] === undefined ? match : String(params[name]));
  };
}
