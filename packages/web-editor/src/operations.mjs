import {
  attachEditHelpers, extractRange, insertItem, locate, removeItem, resolveTrackRippleMode,
  rippleDeleteItems, sliceTimelineItem, splitAtFrame,
} from '../../edit-store/lib/index.js';
import { t } from '../../i18n/index.mjs';
import { invalidOperation } from './errors.mjs';

export const TITLE_FRAGMENT_PATH = 'overlays/web-editor-title.html';
const TITLE_SLOT = 'title';
const MAX_OPERATIONS = 100;
const MAX_TEXT_LENGTH = 2000;

const clone = value => JSON.parse(JSON.stringify(value));
const endOf = item => item.at + item.duration;
const isFrame = (value, minimum) => Number.isSafeInteger(value) && value >= minimum;

/**
 * 画面と AI が共用する編集操作。入力の edit は変えず、全操作を適用した新しい edit を返す。
 * 1 つでも適用できなければ例外を投げ、部分的な結果は返さない。
 *
 * @param {object} edit edit.json version 2
 * @param {object[]} operations
 * @param {{ slots?: Map<string, string[]>, durations?: Map<string, number | null> }} context
 *   slots = 断片のパス → 文字の枠の名前、durations = 素材 id → 秒数（分からなければ null）
 */
export function applyOperations(edit, operations, { slots = new Map(), durations = new Map() } = {}) {
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_OPERATIONS) {
    throw invalidOperation(t('web-editor.operation.error.list', { max: MAX_OPERATIONS }));
  }
  const context = { slots, durations, createdIds: [], needsTitleFragment: false };
  let current = clone(edit);
  for (const operation of operations) {
    const apply = HANDLERS[operation?.type];
    if (!apply || !Object.hasOwn(HANDLERS, operation.type)) {
      throw invalidOperation(t('web-editor.operation.error.unknownType', { type: String(operation?.type) }));
    }
    try {
      current = apply(current, operation, context);
    } catch (error) {
      if (error?.code === 'invalid_operation') throw error;
      // edit-store の拒否理由（動きの記録を読み込めない等）は、そのまま利用者への理由になる。
      throw invalidOperation(error instanceof Error ? error.message : String(error));
    }
  }
  return {
    edit: current,
    changed: JSON.stringify(current) !== JSON.stringify(edit),
    createdIds: context.createdIds,
    needsTitleFragment: context.needsTitleFragment,
  };
}

const HANDLERS = { trim, move, split, remove, 'set-text': setText, 'add-text': addText };

function requireTopLevel(edit, id) {
  const location = typeof id === 'string' ? locate(edit, id) : undefined;
  if (!location) throw invalidOperation(t('web-editor.operation.error.notFound', { id: String(id) }));
  if (location.parent) throw invalidOperation(t('web-editor.operation.error.nested', { id }));
  return location;
}

const isClip = ({ item, track }) => track.lane === 'visual' && item.source.kind === 'media';

function requireFree(track, item, at, duration) {
  const blocking = track.items.find(other => other.id !== item.id && other.duration > 0
    && at < endOf(other) && at + duration > other.at);
  if (blocking) throw invalidOperation(t('web-editor.operation.error.overlap', { id: blocking.id }));
}

function linkedItems(edit, item) {
  return edit.tracks.flatMap(track => (track.items ?? [])
    .filter(other => other.id !== item.id && (other.link === item.id || item.link === other.id))
    .map(other => ({ item: other, track })));
}

function trim(edit, { id, duration, ripple }, context) {
  const location = requireTopLevel(edit, id);
  const { item, track } = location;
  if (!isFrame(duration, 1)) throw invalidOperation(t('web-editor.operation.error.duration'));
  if (duration === item.duration) return edit;
  const rippling = (ripple ?? isClip(location)) && resolveTrackRippleMode(track) !== 'fixed';
  return duration < item.duration
    ? shorten(edit, location, duration, rippling)
    : lengthen(edit, location, duration, rippling, context);
}

function shorten(edit, { item, track }, duration, rippling) {
  const newEnd = item.at + duration;
  const oldEnd = endOf(item);
  const linked = linkedItems(edit, item);
  const fades = new Map([item, ...linked.map(entry => entry.item)]
    .map(target => [target.id, { fade_out: target.fade_out, fade_out_shape: target.fade_out_shape }]));
  let result = edit;
  if (rippling) {
    // ほかのトラックの中身（ナレーションやテロップ）は消さず、後続の位置だけを合わせる。
    const linkedTracks = new Set(linked.map(entry => entry.track.id));
    const modeOverride = Object.fromEntries(edit.tracks
      .filter(other => other.id !== track.id && !linkedTracks.has(other.id) && resolveTrackRippleMode(other) === 'cut')
      .map(other => [other.id, 'shift']));
    modeOverride[track.id] = 'cut';
    result = extractRange(edit, { start: newEnd, end: oldEnd }, { modeOverride }).edit;
  } else {
    for (const target of [{ item, track }, ...linked]) {
      if (newEnd <= target.item.at || newEnd >= endOf(target.item)) continue;
      const index = target.track.items.indexOf(target.item);
      target.track.items[index] = sliceTimelineItem(target.item, target.item.at, newEnd, edit.output.fps);
    }
  }
  // 範囲の削除は切り口の余韻を落とす。終わりを動かしただけなので、消える演出は新しい終わりに残す。
  for (const [targetId, values] of fades) {
    const target = locate(result, targetId)?.item;
    if (!target) continue;
    for (const [key, value] of Object.entries(values)) if (value !== undefined) target[key] = value;
  }
  return result;
}

function lengthen(edit, { item, track }, duration, rippling, { durations }) {
  const fps = edit.output.fps;
  const oldEnd = endOf(item);
  const delta = duration - item.duration;
  const linked = linkedItems(edit, item).filter(entry => item.duration > 0 && endOf(entry.item) === oldEnd);
  const targets = [{ item, track }, ...linked];
  if (!rippling) for (const target of targets) {
    requireFree(target.track, target.item, target.item.at, target.item.duration + delta);
  }
  for (const target of targets) extendItem(target.item, delta, fps, durations);
  if (!rippling) return edit;
  const extended = new Set(targets.map(target => target.item.id));
  for (const other of edit.tracks) {
    if (!Array.isArray(other.items) || resolveTrackRippleMode(other) === 'fixed') continue;
    for (const candidate of other.items) {
      if (!extended.has(candidate.id) && candidate.at >= oldEnd && !candidate.anchor) candidate.at += delta;
    }
  }
  return edit;
}

function extendItem(item, delta, fps, durations) {
  const duration = item.duration + delta;
  if (item.source.kind === 'media') {
    const sourceIn = item.source.in ?? 0;
    const speed = item.source.speed ?? 1;
    const sourceOut = item.duration > 0
      ? (item.source.out ?? sourceIn + item.duration * speed / fps) + delta * speed / fps
      : sourceIn + duration * speed / fps;
    const available = durations.get(item.source.src) ?? null;
    if (available !== null && sourceOut > available + 0.5 / fps) {
      const longest = Math.floor((available - sourceIn) / speed * fps + 1e-6);
      throw invalidOperation(t('web-editor.operation.error.sourceTooShort', {
        id: item.id, frames: longest, seconds: (longest / fps).toFixed(2),
      }));
    }
    item.source.out = sourceOut;
  }
  item.duration = duration;
}

function move(edit, { id, at }) {
  const { item, track } = requireTopLevel(edit, id);
  if (!isFrame(at, 0)) throw invalidOperation(t('web-editor.operation.error.position'));
  if (at === item.at) return edit;
  if (item.anchor) throw invalidOperation(t('web-editor.operation.error.anchored', { id }));
  const delta = at - item.at;
  for (const target of [{ item, track }, ...linkedItems(edit, item)]) {
    const next = target.item.at + delta;
    if (next < 0) throw invalidOperation(t('web-editor.operation.error.position'));
    requireFree(target.track, target.item, next, target.item.duration);
    target.item.at = next;
  }
  return edit;
}

function split(edit, { id, frame }, { createdIds }) {
  const { track } = requireTopLevel(edit, id);
  if (!isFrame(frame, 0)) throw invalidOperation(t('web-editor.operation.error.position'));
  const before = new Set(track.items.map(item => item.id));
  const result = splitAtFrame(edit, frame, { itemIds: [id] });
  if (!result.changed) throw invalidOperation(result.reason);
  const next = result.edit.tracks.find(candidate => candidate.id === track.id);
  createdIds.push(...next.items.filter(item => !before.has(item.id)).map(item => item.id));
  return result.edit;
}

function remove(edit, { id, ripple }) {
  const location = requireTopLevel(edit, id);
  if ((ripple ?? isClip(location)) && resolveTrackRippleMode(location.track) !== 'fixed') {
    const result = rippleDeleteItems(edit, [id]);
    if (!result.changed) throw invalidOperation(result.reason);
    return result.edit;
  }
  const linked = linkedItems(edit, location.item);
  for (const target of [location.item, ...linked.map(entry => entry.item)]) removeItem(edit, target.id);
  return edit;
}

function requireText(text) {
  if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH) {
    throw invalidOperation(t('web-editor.operation.error.text', { max: MAX_TEXT_LENGTH }));
  }
  return text;
}

function setText(edit, { id, slot, text }, { slots }) {
  const location = typeof id === 'string' ? locate(edit, id) : undefined;
  if (!location) throw invalidOperation(t('web-editor.operation.error.notFound', { id: String(id) }));
  requireText(text);
  const { source } = location.item;
  const available = source.kind === 'html' ? slots.get(source.path) ?? [] : [];
  const name = slot ?? available[0];
  if (!name || !available.includes(name)) throw invalidOperation(t('web-editor.operation.error.noSlot', { id }));
  source.params = { ...source.params, [name]: text };
  return edit;
}

function addText(edit, { at, duration, text }, context) {
  if (!isFrame(at, 0)) throw invalidOperation(t('web-editor.operation.error.position'));
  if (!isFrame(duration, 1)) throw invalidOperation(t('web-editor.operation.error.duration'));
  requireText(text);
  attachEditHelpers(edit);
  let serial = 1;
  while (locate(edit, `title-${serial}`)) serial += 1;
  const item = {
    id: `title-${serial}`, at, duration,
    source: { kind: 'html', path: TITLE_FRAGMENT_PATH, params: { [TITLE_SLOT]: text } },
  };
  const isTitleTrack = track => track.lane === 'visual' && track.items?.length
    && track.items.every(other => other.source.kind === 'html' && other.source.path === TITLE_FRAGMENT_PATH);
  const free = track => track.items.every(other => at >= endOf(other) || at + duration <= other.at);
  let track = edit.tracks.find(candidate => isTitleTrack(candidate) && free(candidate));
  if (!track) {
    let trackSerial = 1;
    while (edit.tracks.some(candidate => candidate.id === `titles-${trackSerial}`)) trackSerial += 1;
    track = { id: `titles-${trackSerial}`, lane: 'visual', items: [] };
    // 字幕は常に手前に残す。
    const captions = edit.tracks.findIndex(candidate => candidate.items?.some(other => other.source.kind === 'captions'));
    edit.tracks.splice(captions < 0 ? edit.tracks.length : captions, 0, track);
  }
  insertItem(edit, track.id, item);
  if (!context.slots.has(TITLE_FRAGMENT_PATH)) context.slots.set(TITLE_FRAGMENT_PATH, [TITLE_SLOT]);
  context.needsTitleFragment = true;
  context.createdIds.push(item.id);
  return edit;
}
