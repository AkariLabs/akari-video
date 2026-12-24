import { t } from '../../i18n/index.mjs';
import { codecs, mp4Output, videoCodec } from './codec.mjs';
import { drawFrame, TITLE_FONT } from './draw.mjs';
import { mixWindow } from './mix.mjs';
import { locatePart, visibleAt } from './scene.mjs';

const AUDIO_WINDOW_SECONDS = 5;
const BITS_PER_PIXEL = { high: 0.2, standard: 0.1, light: 0.05 };

/** 動画クリップ 1 つを、書き出すコマの順に取り出す。 */
async function* clipSamples(library, item, scene, firstFrame, lastFrame) {
  const { VideoSampleSink } = await codecs();
  const parts = library.parts(item.src);
  const runs = [];
  for (let frame = firstFrame; frame <= lastFrame; frame += 1) {
    const place = locatePart(parts, item.in + (frame / scene.fps - item.start) * item.speed);
    if (runs.at(-1)?.index !== place.index) runs.push({ index: place.index, times: [] });
    // 1/30 秒などの丸めで 1 つ前のコマに落ちないよう、わずかに進める。
    runs.at(-1).times.push(place.time + 1e-4);
  }
  for (const { index, times } of runs) {
    const { video } = await library.open(item.src, index);
    const first = await video.getFirstTimestamp();
    yield* new VideoSampleSink(video).samplesAtTimestamps(times.map(time => Math.max(first, time)));
  }
}

/**
 * ブラウザの中だけで MP4 を作る。プレビューと同じ drawFrame / mixWindow を使う。
 * @returns {Promise<{ blob: Blob, codec: string, frames: number, seconds: number }>}
 */
export async function exportMp4({ scene, library, quality = 'standard', signal, onProgress }) {
  const modules = await codecs();
  const { CanvasSource, AudioBufferSource } = modules;
  const { width, height, fps } = scene;
  const codec = await videoCodec(modules, width, height);
  if (!codec || globalThis.VideoDecoder === undefined) throw new Error(t('artifact-editor.core.export.unsupported'));
  const frames = Math.round(scene.duration * fps);
  for (const item of scene.visual) if (item.kind === 'title') await document.fonts.load(`700 40px ${TITLE_FONT}`, item.text).catch(() => {});

  const canvas = document.createElement('canvas');
  Object.assign(canvas, { width, height });
  const ctx = canvas.getContext('2d', { alpha: false });
  const output = mp4Output(modules);
  const video = new CanvasSource(canvas, { codec, bitrate: Math.round(width * height * fps * BITS_PER_PIXEL[quality]), keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps });
  const audio = scene.audio.length ? new AudioBufferSource({ codec: 'aac', bitrate: 192_000 }) : null;
  if (audio) output.addAudioTrack(audio);

  const images = new Map();
  const readers = new Map();
  const frameItems = frame => visibleAt(scene, frame / fps);
  try {
    await output.start();
    let mixed = 0;
    for (let frame = 0; frame < frames; frame += 1) {
      signal?.throwIfAborted();
      const time = frame / fps;
      if (audio && time >= mixed) {
        const until = Math.min(scene.duration, mixed + AUDIO_WINDOW_SECONDS);
        await audio.add(await mixWindow(scene, library, mixed, until));
        mixed = until;
      }
      const items = frameItems(frame);
      const pictures = new Map();
      const samples = [];
      for (const item of items) {
        if (item.kind === 'image') {
          if (!images.has(item.src)) images.set(item.src, await createImageBitmap(await library.blob(item.src, 0)));
          const image = images.get(item.src);
          pictures.set(item, { width: image.width, height: image.height, draw: (target, ...box) => target.drawImage(image, ...box) });
        } else if (item.kind === 'video' || item.kind === 'missing') {
          if (!readers.has(item.id)) {
            if (library.isMissing(item.src)) throw new Error(t('artifact-editor.core.media.missing', { name: library.media[item.src]?.name ?? item.src }));
            const last = Math.min(frames - 1, Math.ceil(item.end * fps - 1e-6) - 1);
            readers.set(item.id, clipSamples(library, item, scene, frame, last));
          }
          const { value: sample } = await readers.get(item.id).next();
          if (sample) {
            samples.push(sample);
            pictures.set(item, { width: sample.displayWidth, height: sample.displayHeight, draw: (target, ...box) => sample.draw(target, ...box) });
          }
        }
      }
      drawFrame(ctx, scene, time, item => pictures.get(item) ?? null);
      for (const sample of samples) sample.close();
      await video.add(time, 1 / fps);
      for (const [id, reader] of readers) if (!items.some(item => item.id === id)) { await reader.return(); readers.delete(id); }
      if (frame % 5 === 0) {
        onProgress?.(frame / frames);
        await new Promise(resolve => setTimeout(resolve));
      }
    }
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    for (const reader of readers.values()) void reader.return();
    for (const image of images.values()) image.close();
  }
  onProgress?.(1);
  return { blob: new Blob([output.target.buffer], { type: 'video/mp4' }), codec, frames, seconds: frames / fps };
}

/** 区切って保存した素材を、1 本の MP4 へつなぎ直す（画質は変えない）。 */
export async function joinParts(library, id) {
  const count = library.parts(id).length;
  if (count === 1) return library.blob(id, 0);
  const modules = await codecs();
  const { EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } = modules;
  const output = mp4Output(modules);
  const first = await library.open(id, 0);
  const tracks = [];
  if (first.video) {
    const source = new EncodedVideoPacketSource(await first.video.getCodec());
    output.addVideoTrack(source);
    tracks.push({ kind: 'video', source });
  }
  if (first.audio) {
    const source = new EncodedAudioPacketSource(await first.audio.getCodec());
    output.addAudioTrack(source);
    tracks.push({ kind: 'audio', source });
  }
  await output.start();
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const part = await library.open(id, index);
    const { duration } = library.parts(id)[index];
    await Promise.all(tracks.map(async ({ kind, source }) => {
      const track = part[kind];
      if (!track) return;
      const decoderConfig = await track.getDecoderConfig();
      for await (const packet of new EncodedPacketSink(track).packets()) {
        // 音の先頭の助走は、2 つ目以降の区切りでは前の音と重なるので捨てる。
        if (packet.timestamp < 0 && index > 0) continue;
        if (packet.timestamp >= duration - 1e-4) continue;
        await source.add(packet.clone({ timestamp: packet.timestamp + offset }), { decoderConfig });
      }
    }));
    offset += duration;
  }
  await output.finalize();
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}
