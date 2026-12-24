import { readInternalEdit, timelineDurationSeconds } from '../../edit-store/lib/index.js';
import { fragmentSlots } from './fragment-slots.mjs';

const STILL_IMAGE = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/iu;

/** 編集操作と表示に要る、edit.json の外の事実（断片の枠・素材の長さ）を集める。 */
export async function readEditFacts(edit, storage) {
  const paths = new Set();
  const visit = item => {
    if (item.source?.kind === 'html' && typeof item.source.path === 'string') paths.add(item.source.path);
    (item.items ?? []).forEach(visit);
  };
  for (const track of edit.tracks ?? []) (track.items ?? []).forEach(visit);
  const slots = new Map(await Promise.all([...paths].map(async file =>
    [file, fragmentSlots(await storage.readText(file).catch(() => null))])));
  const durations = new Map(await Promise.all((edit.sources ?? []).map(async source =>
    [source.id, STILL_IMAGE.test(source.path ?? '') ? null : await storage.mediaDuration(source.path)])));
  return { slots, durations };
}

/** 画面用の表示データ。応答のたびに計算し、保存しない。 */
export function buildView(edit, { slots, durations }) {
  const { fps, width, height } = edit.output;
  const sources = new Map((edit.sources ?? []).map(source => [source.id, source]));
  const tracks = (edit.tracks ?? []).map(track => ({
    id: track.id,
    name: track.name ?? null,
    lane: track.lane,
    items: (track.items ?? []).map(item => viewItem(item, track, { fps, slots, durations, sources })),
  }));
  const seconds = timelineDurationSeconds(readInternalEdit(edit)).seconds;
  return { fps, width, height, durationFrames: Math.round(seconds * fps), tracks };
}

function viewItem(item, track, { fps, slots, durations, sources }) {
  const { source } = item;
  const isMedia = source.kind === 'media';
  const available = isMedia ? durations.get(source.src) ?? null : null;
  const texts = source.kind === 'html'
    ? (slots.get(source.path) ?? []).map(({ slot, fallback }) => ({ slot, value: source.params?.[slot] ?? fallback }))
    : [];
  const maxDuration = available === null ? null
    : Math.floor((available - (source.in ?? 0)) / (source.speed ?? 1) * fps + 1e-6);
  const kind = track.lane === 'audio' ? 'audio' : isMedia ? 'clip' : texts.length ? 'text' : 'part';
  const file = isMedia ? sources.get(source.src)?.path : source.path;
  return {
    id: item.id,
    kind,
    role: item.role ?? null,
    label: item.name || texts[0]?.value || (typeof file === 'string' ? file.split('/').pop() : '') || item.id,
    at: item.at,
    duration: item.duration,
    // 長さ 0 の音声は「素材の終わりまで」。表示だけ実際の長さにする。
    shownDuration: item.duration || maxDuration || 0,
    maxDuration,
    texts,
    canMove: !item.anchor,
    canEdit: source.kind !== 'captions',
  };
}
