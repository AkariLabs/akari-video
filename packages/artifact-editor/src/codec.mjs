/** 動画の読み書きの部品（mediabunny）は大きいので、最初に使うときに読み込む。版は index.html の importmap で固定する。 */
let loading = null;
export function codecs() {
  loading ??= (async () => {
    const library = await import('mediabunny');
    if (globalThis.AudioEncoder === undefined || !(await library.canEncodeAudio('aac'))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }
    return library;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

/** 新しい MP4 の入れ物。 */
export function mp4Output({ Output, Mp4OutputFormat, BufferTarget }) {
  return new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
}

export async function videoCodec({ getFirstEncodableVideoCodec }, width, height) {
  if (globalThis.VideoEncoder === undefined) return null;
  return getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width, height });
}
