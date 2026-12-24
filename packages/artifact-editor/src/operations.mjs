import { TITLE_FRAGMENT_PATH, applyOperations } from '../../web-editor/src/operations.mjs';
import { invalidOperation } from '../../web-editor/src/errors.mjs';
import { t } from '../../i18n/index.mjs';

export { TITLE_FRAGMENT_PATH };

const IMAGE_SECONDS = 3;
const TITLE_FONT_RATIO = 0.064;
const MAX_OPERATIONS = 100;
const clone = value => JSON.parse(JSON.stringify(value));
const endOf = item => item.at + item.duration;
const fail = (key, values) => { throw invalidOperation(t(`artifact-editor.core.operation.${key}`, values)); };

export function emptyEdit(width = 1280, height = 720, fps = 30) {
  return { version: 2, output: { width, height, fps }, sources: [], tracks: [] };
}

export function findItem(edit, id) {
  for (const track of edit.tracks) {
    const index = (track.items ?? []).findIndex(item => item.id === id);
    if (index >= 0) return { track, item: track.items[index], index };
  }
  return null;
}

export const isTitle = item => item.source.kind === 'html' && item.source.path === TITLE_FRAGMENT_PATH;
/** 本編 = 一番下の、動画か画像が入っている映像トラック。クリップを隙間なく並べる。 */
export const mainTrack = edit => edit.tracks.find(track => track.lane === 'visual' && track.items?.some(item => item.source.kind === 'media')) ?? null;
export const durationFrames = edit => Math.max(0, ...edit.tracks.flatMap(track => (track.items ?? []).map(endOf)));

function nextId(edit, prefix) {
  const used = new Set(edit.tracks.flatMap(track => [track.id, ...(track.items ?? []).map(item => item.id)]));
  let serial = 1;
  while (used.has(`${prefix}-${serial}`)) serial += 1;
  return `${prefix}-${serial}`;
}

const HANDLERS = {
  /** 素材を置く。place: main = 本編の最後 / above = 映像に重ねる / audio = 音声トラック */
  'add-media'(edit, { src, place, at = 0, role = 'bgm' }, { media, createdIds }) {
    const info = media[src];
    if (!info) fail('noMedia', { id: String(src) });
    const target = place ?? (info.kind === 'audio' ? 'audio' : 'main');
    if ((info.kind === 'audio') !== (target === 'audio')) fail('wrongPlace', { name: info.name });
    if (!Number.isSafeInteger(at) || at < 0) fail('position');
    if (!edit.sources.some(source => source.id === src)) edit.sources.push({ id: src, path: info.path, proxy: null });
    const { fps } = edit.output;
    const available = info.kind === 'image' ? IMAGE_SECONDS : info.duration;
    const duration = Math.max(1, Math.floor(available * fps + 1e-6));
    const item = {
      id: nextId(edit, target === 'audio' ? 'audio' : 'cut'), name: info.name, at, duration,
      source: { kind: 'media', src, in: 0, out: duration / fps },
    };
    if (target === 'main') {
      let track = mainTrack(edit);
      if (!track) edit.tracks.unshift(track = { id: nextId(edit, 'main'), lane: 'visual', items: [] });
      item.at = Math.max(0, ...track.items.map(endOf));
      track.items.push(item);
    } else {
      const lane = target === 'audio' ? 'audio' : 'visual';
      const main = mainTrack(edit);
      if (target === 'audio') {
        item.role = role;
        // 長い曲で本編のあとに黒い画面が続かないよう、置くときに本編の終わりへそろえる。
        const mainEnd = Math.max(0, ...(main?.items ?? []).map(endOf));
        if (mainEnd > at) item.duration = Math.min(duration, mainEnd - at);
        item.source.out = item.duration / fps;
      }
      const free = track => track.lane === lane && track !== main && track.items?.length
        && track.items.every(other => other.source.kind === 'media' && (at >= endOf(other) || endOf(item) <= other.at));
      let track = edit.tracks.find(free);
      if (!track) {
        track = { id: nextId(edit, lane === 'audio' ? 'sound' : 'layer'), lane, items: [] };
        // 重ねる映像は本編のすぐ上、テロップの下に置く。
        if (lane === 'audio') edit.tracks.push(track);
        else edit.tracks.splice(main ? edit.tracks.indexOf(main) + 1 : 0, 0, track);
      }
      track.items.push(item);
      track.items.sort((a, b) => a.at - b.at);
    }
    createdIds.push(item.id);
    return edit;
  },

  /** 始まりを動かす（正 = 先頭を切る）。本編は頭の位置を保って後ろを詰め、ほかは終わりの位置を保つ。 */
  'trim-start'(edit, { id, delta }) {
    const { track, item } = findItem(edit, id) ?? fail('noItem', { id: String(id) });
    if (!Number.isSafeInteger(delta) || delta >= item.duration) fail('position');
    const media = item.source.kind === 'media';
    const speed = item.source.speed ?? 1;
    const nextIn = (item.source.in ?? 0) + delta * speed / edit.output.fps;
    const isStill = media && edit.sources.find(source => source.id === item.source.src)?.path.match(/\.(?:png|jpe?g|webp|gif)$/iu);
    if (media && !isStill && nextIn < -1e-6) fail('sourceStart');
    const oldEnd = endOf(item);
    if (track === mainTrack(edit)) {
      for (const other of edit.tracks) for (const later of other.items ?? []) {
        if (later !== item && later.at >= oldEnd && track.lane === 'visual' && !(other.lane === 'audio' && later.role === 'bgm')) later.at -= delta;
      }
    } else {
      const at = item.at + delta;
      if (at < 0 || track.items.some(other => other !== item && at < endOf(other) && oldEnd > other.at)) fail('overlap');
      item.at = at;
    }
    item.duration -= delta;
    if (media && isStill) item.source.out = item.source.in + item.duration / edit.output.fps;
    else if (media) item.source.in = Math.max(0, nextIn);
    return edit;
  },

  /** 本編のクリップの順番を入れ替え、隙間なく並べ直す。 */
  reorder(edit, { id, index }) {
    const { track, item, index: from } = findItem(edit, id) ?? fail('noItem', { id: String(id) });
    if (track !== mainTrack(edit) || !Number.isSafeInteger(index)) fail('position');
    track.items.splice(from, 1);
    track.items.splice(Math.max(0, Math.min(index, track.items.length)), 0, item);
    let at = 0;
    for (const entry of track.items) { entry.at = at; at += entry.duration; }
    return edit;
  },

  /** 見た目と音の設定。値に null を渡すと既定へ戻す。 */
  set(edit, { id, transform, opacity, gain_db: gain, mute, fade_in: fadeIn, fade_out: fadeOut, vars, name }) {
    const { track, item } = findItem(edit, id) ?? fail('noItem', { id: String(id) });
    const audio = track.lane === 'audio';
    const number = (value, low, high) => (typeof value === 'number' && value >= low && value <= high ? value : fail('value'));
    const put = (target, key, value) => { if (value === null) delete target[key]; else target[key] = value; };
    if (transform !== undefined && !audio) {
      if (transform === null) delete item.transform;
      else {
        const next = { ...item.transform };
        for (const key of ['x', 'y', 'rotate']) if (transform[key] !== undefined) next[key] = number(transform[key], -20000, 20000);
        if (transform.scale !== undefined) next.scale = number(transform.scale, 0.01, 20);
        item.transform = next;
      }
    }
    if (opacity !== undefined && !audio) put(item, 'opacity', opacity === null ? null : number(opacity, 0, 1));
    const sound = audio ? item : item.source.kind === 'media' ? item.source : null;
    if (sound && gain !== undefined) put(sound, 'gain_db', gain === null ? null : number(gain, -60, 12));
    if (sound && mute !== undefined) put(sound, 'mute', mute === null ? null : Boolean(mute));
    if (audio && fadeIn !== undefined) put(item, 'fade_in', fadeIn === null ? null : number(fadeIn, 0, 60));
    if (audio && fadeOut !== undefined) put(item, 'fade_out', fadeOut === null ? null : number(fadeOut, 0, 60));
    if (vars !== undefined && item.source.kind === 'html') {
      const next = { ...item.source.vars };
      for (const [key, value] of Object.entries(vars ?? {})) {
        if (!['--color', '--background', '--font-size'].includes(key) || typeof value !== 'string' || value.length > 60) fail('value');
        next[key] = value;
      }
      item.source.vars = next;
    }
    if (typeof name === 'string') item.name = name.slice(0, 200);
    return edit;
  },

  'set-output'(edit, { width, height }) {
    const valid = value => Number.isSafeInteger(value) && value >= 240 && value <= 3840 && value % 2 === 0;
    if (!valid(width) || !valid(height)) fail('value');
    Object.assign(edit.output, { width, height });
    return edit;
  },

  'remove-source'(edit, { src }) {
    for (const track of edit.tracks) if (track.items) track.items = track.items.filter(item => item.source.src !== src);
    edit.sources = edit.sources.filter(source => source.id !== src);
    return edit;
  },

  replace(_edit, { edit }) { return clone(edit); },
};

/** テロップの文字の大きさは画面の短い辺から決め、縦長の動画でもはみ出さないようにする。 */
function addText(edit, operation, context) {
  const result = applyOperations(edit, [operation], context.shared);
  context.createdIds.push(...result.createdIds);
  const { item } = findItem(result.edit, result.createdIds[0]);
  const { width, height } = edit.output;
  item.source.vars = { '--font-size': `${Math.round(Math.min(width, height) * TITLE_FONT_RATIO)}px` };
  return result.edit;
}

/**
 * 画面と AI が共用する編集操作。入力は変えず、全部を適用した新しい edit を返す。
 * 長さ・位置・分割・削除・文字は web-editor と同じ処理を使う。1 つでも適用できなければ例外を投げる。
 *
 * @param {object} edit edit.json version 2
 * @param {object[]} operations
 * @param {Record<string, { name: string, path: string, kind: 'video'|'image'|'audio', duration: number }>} media
 */
export function apply(edit, operations, media) {
  if (!Array.isArray(operations) || operations.length > MAX_OPERATIONS) fail('value');
  const shared = {
    slots: new Map([[TITLE_FRAGMENT_PATH, ['title']]]),
    durations: new Map(Object.entries(media).map(([id, info]) => [id, info.kind === 'image' ? null : info.duration])),
  };
  const context = { media, shared, createdIds: [] };
  let current = clone(edit);
  for (const operation of operations) {
    const type = operation?.type;
    if (Object.hasOwn(HANDLERS, type)) current = HANDLERS[type](current, operation, context);
    else if (type === 'add-text') current = addText(current, operation, context);
    else {
      const result = applyOperations(current, [operation], shared);
      current = result.edit;
      context.createdIds.push(...result.createdIds);
    }
  }
  // 空になったトラックは残さない。
  current.tracks = current.tracks.filter(track => !track.items || track.items.length);
  return { edit: current, createdIds: context.createdIds };
}
