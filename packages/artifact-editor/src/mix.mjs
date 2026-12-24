import { codecs } from './codec.mjs';
import { gainAt, locatePart } from './scene.mjs';

export const SAMPLE_RATE = 48000;
const decodedWhole = new WeakMap();

function join(chunks) {
  const [first] = chunks;
  const { sampleRate, numberOfChannels } = first.buffer;
  const length = chunks.reduce((sum, chunk) => sum + chunk.buffer.length, 0);
  const buffer = new AudioBuffer({ length, sampleRate, numberOfChannels });
  let offset = 0;
  for (const chunk of chunks) {
    for (let channel = 0; channel < numberOfChannels; channel += 1) {
      buffer.copyToChannel(chunk.buffer.getChannelData(Math.min(channel, chunk.buffer.numberOfChannels - 1)), channel, offset);
    }
    offset += chunk.buffer.length;
  }
  return { buffer, timestamp: first.timestamp };
}

/** 区切り 1 つの start〜end 秒の音。 */
async function readSound(library, id, index, start, end) {
  const { blob, audio } = await library.open(id, index);
  if (!audio) return null;
  if (globalThis.AudioDecoder !== undefined && await audio.canDecode()) {
    const { AudioBufferSink } = await codecs();
    const chunks = [];
    for await (const chunk of new AudioBufferSink(audio).buffers(start, end)) chunks.push(chunk);
    return chunks.length ? join(chunks) : null;
  }
  // 区間ごとの復号ができないブラウザでは、区切り全体を一度に復号する。
  if (!decodedWhole.has(blob)) {
    const decoding = blob.arrayBuffer().then(data => new OfflineAudioContext(2, 1, SAMPLE_RATE).decodeAudioData(data)).catch(() => null);
    decodedWhole.set(blob, decoding);
  }
  const buffer = await decodedWhole.get(blob);
  return buffer && { buffer, timestamp: 0 };
}

/** from〜to 秒の音を混ぜる。プレビューと書き出しの両方がこれを使う。 */
export async function mixWindow(scene, library, from, to) {
  const context = new OfflineAudioContext(2, Math.max(1, Math.round((to - from) * SAMPLE_RATE)), SAMPLE_RATE);
  await Promise.all(scene.audio.filter(sound => sound.start < to && sound.end > from).map(async sound => {
    const start = Math.max(sound.start, from);
    const end = Math.min(sound.end, to);
    const volume = context.createGain();
    volume.connect(context.destination);
    volume.gain.setValueAtTime(gainAt(sound, start), start - from);
    for (const point of [sound.start + sound.fadeIn, sound.end - sound.fadeOut, end].sort((a, b) => a - b)) {
      if (point > start && point <= end) volume.gain.linearRampToValueAtTime(gainAt(sound, point), point - from);
    }
    const parts = library.parts(sound.src);
    const sourceEnd = sound.in + (end - sound.start) * sound.speed;
    let time = sound.in + (start - sound.start) * sound.speed;
    while (parts.length && time < sourceEnd - 1e-4) {
      const part = locatePart(parts, time);
      const last = part.index === parts.length - 1;
      const stop = last ? sourceEnd : Math.min(sourceEnd, part.end);
      const heard = await readSound(library, sound.src, part.index, part.time, stop - part.start).catch(() => null);
      if (heard) {
        const node = context.createBufferSource();
        node.buffer = heard.buffer;
        node.playbackRate.value = sound.speed;
        node.connect(volume);
        const skip = Math.max(0, part.time - heard.timestamp);
        const late = Math.max(0, heard.timestamp - part.time);
        const length = stop - time - late;
        if (length > 0) node.start(sound.start + (time + late - sound.in) / sound.speed - from, skip, length);
      }
      if (last) break;
      time = part.end;
    }
  }));
  return context.startRendering();
}
