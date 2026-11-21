/**
 * 焼いた部品（ProRes 4444）のアルファを「乗算前」に戻す。
 *
 * Electron の capture bitmap（`NativeImage.toBitmap()`）は Chromium の N32 premul、
 * つまり **乗算済み**（色に alpha が既に掛かっている）。一方 ProRes 4444 の alpha は
 * **乗算前**（unassociated）で、GPU 側の合成シェーダは
 * `alpha = mask * opacity` を色へ 1 回だけ掛ける
 * （packages/frame-engine/src/compositor/webgl2.ts の layer fragment）。
 * 乗算済みのまま焼くと alpha が二重に掛かり、半透明の画素が OSR より暗くなる
 * （実測: 不透明度 0.75 の #00ff00 が OSR 191 / 焼いた部品 143。2026-11-21-bake-alpha-parity）。
 *
 * ここは 8bit の BGRA を受けて、同じバッファを書き換える（`toBitmap()` は新しい
 * バッファを返すので呼び出し側の bitmap 以外へは影響しない）。復元誤差は
 * 8bit の量子化に由来し、`round(v * 255 / a)` で alpha に反比例する範囲（255 / 2a）に収まる。
 * alpha 255 の画素は 1 バイトも変えない（不透明な焼き対象のバイト列を動かさない）。
 */

const STRAIGHT_BY_ALPHA_AND_VALUE = (() => {
  const table = new Uint8Array(256 * 256);
  for (let alpha = 1; alpha <= 255; alpha += 1) {
    const base = alpha << 8;
    for (let value = 0; value <= 255; value += 1) {
      table[base | value] = Math.min(255, Math.round((value * 255) / alpha));
    }
  }
  return table;
})();

/**
 * 乗算済み BGRA を乗算前 BGRA へ、その場で変換する。
 * @param {Uint8Array} frame 幅 × 高さ × 4 の BGRA
 * @returns {Uint8Array} 同じバッファ
 */
export function unpremultiplyBgraInPlace(frame) {
  if (!(frame instanceof Uint8Array)) throw new TypeError("BGRA frame must be a Buffer or Uint8Array");
  if (frame.length % 4 !== 0) throw new RangeError("BGRA frame length must be a multiple of 4");
  for (let offset = 0; offset < frame.length; offset += 4) {
    const alpha = frame[offset + 3];
    if (alpha === 255) continue;
    if (alpha === 0) {
      frame[offset] = 0;
      frame[offset + 1] = 0;
      frame[offset + 2] = 0;
      continue;
    }
    const base = alpha << 8;
    frame[offset] = STRAIGHT_BY_ALPHA_AND_VALUE[base | frame[offset]];
    frame[offset + 1] = STRAIGHT_BY_ALPHA_AND_VALUE[base | frame[offset + 1]];
    frame[offset + 2] = STRAIGHT_BY_ALPHA_AND_VALUE[base | frame[offset + 2]];
  }
  return frame;
}
