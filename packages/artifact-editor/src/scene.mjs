import { isTitle } from './operations.mjs';

/**
 * edit.json を、プレビューと書き出しが共用する「描くもの・鳴らすもの」へ展開する。保存しない。
 * 時刻はすべて秒。visual は奥から手前の順。
 */
export function buildScene(edit, media) {
  const { fps, width, height } = edit.output;
  const scene = { fps, width, height, duration: 0, visual: [], audio: [], unsupported: [] };
  for (const track of edit.tracks) {
    for (const item of track.items ?? []) {
      if (item.hidden) continue;
      const info = item.source.kind === 'media' ? media[item.source.src] : null;
      const sourceIn = item.source.in ?? 0;
      const speed = item.source.speed ?? 1;
      const start = item.at / fps;
      // 音声の長さ 0 は「素材の終わりまで」。
      const length = item.duration > 0 ? item.duration / fps : Math.max(0, ((info?.duration ?? 0) - sourceIn) / speed);
      const base = { id: item.id, start, end: start + length, transform: item.transform ?? {}, opacity: item.opacity ?? 1 };
      scene.duration = Math.max(scene.duration, base.end);
      if (track.lane === 'visual' && item.source.kind === 'media') {
        scene.visual.push({ ...base, kind: info?.kind ?? 'missing', src: item.source.src, in: sourceIn, speed });
      } else if (track.lane === 'visual' && isTitle(item)) {
        scene.visual.push({ ...base, kind: 'title', text: item.source.params?.title ?? '', vars: item.source.vars ?? {} });
      } else if (track.lane === 'visual') scene.unsupported.push(item.id);
      const sound = track.lane === 'audio' ? item : item.source;
      if (info?.hasAudio && !track.muted && !sound.mute) {
        scene.audio.push({
          id: item.id, src: item.source.src, start, end: base.end, in: sourceIn, speed,
          gain: 10 ** ((sound.gain_db ?? 0) / 20), fadeIn: item.fade_in ?? 0, fadeOut: item.fade_out ?? 0,
        });
      }
    }
  }
  return scene;
}

export const visibleAt = (scene, time) => scene.visual.filter(item => time >= item.start - 1e-6 && time < item.end - 1e-6);

/** 分割して保存した素材で、素材の時刻がどの区切りの何秒目かを返す。 */
export function locatePart(parts, time) {
  let start = 0;
  for (let index = 0; index < parts.length; index += 1) {
    const end = start + parts[index].duration;
    if (time < end - 1e-6 || index === parts.length - 1) return { index, time: Math.max(0, time - start), start, end };
    start = end;
  }
  return null;
}

/** 音の大きさ（時刻 time、フェード込み）。 */
export function gainAt(sound, time) {
  const rise = sound.fadeIn > 0 ? Math.min(1, Math.max(0, (time - sound.start) / sound.fadeIn)) : 1;
  const fall = sound.fadeOut > 0 ? Math.min(1, Math.max(0, (sound.end - time) / sound.fadeOut)) : 1;
  return sound.gain * Math.min(rise, fall);
}
