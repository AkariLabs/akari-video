// PNG ↔ raw RGBA の最小ユーティリティ（lab/gpu-coresidence/scripts/lib/png-mad.mjs の流用）。
// ffmpeg だけで完結させ、Node 側に画像ライブラリを足さない。
import { spawnSync } from "node:child_process";

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";

export function decodePng(file, width, height) {
  const result = spawnSync(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-i", file,
    "-f", "rawvideo", "-pix_fmt", "rgba", "-frames:v", "1", "pipe:1",
  ], { encoding: null, timeout: 120_000, maxBuffer: 96 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`PNG decode failed for ${file}: ${result.error?.message ?? result.stderr?.toString()}`);
  }
  const expected = width * height * 4;
  if (result.stdout.length !== expected) {
    throw new Error(`decoded PNG bytes ${result.stdout.length}, expected ${expected}: ${file}`);
  }
  return result.stdout;
}

// RGB 3 チャンネルの平均絶対差（0–255）。alpha は比較しない。
export function rgbMad(left, right, { width, height, region }) {
  const bounds = region ?? { x: 0, y: 0, width, height };
  let sum = 0;
  let channels = 0;
  let maximum = 0;
  let differentPixels = 0;
  for (let y = bounds.y; y < bounds.y + bounds.height; y += 1) {
    for (let x = bounds.x; x < bounds.x + bounds.width; x += 1) {
      const offset = (y * width + x) * 4;
      let pixelMax = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        const delta = Math.abs(left[offset + channel] - right[offset + channel]);
        sum += delta;
        channels += 1;
        if (delta > pixelMax) pixelMax = delta;
        if (delta > maximum) maximum = delta;
      }
      if (pixelMax > 8) differentPixels += 1;
    }
  }
  const pixels = bounds.width * bounds.height;
  return {
    region: bounds,
    meanAbsoluteDelta: channels ? round(sum / channels, 4) : null,
    maximumChannelDelta: maximum,
    ratioOver8: pixels ? round(differentPixels / pixels, 6) : null,
    differentPixels,
  };
}

export function cropRegion(rgba, width, region) {
  const output = Buffer.alloc(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    const sourceStart = ((region.y + y) * width + region.x) * 4;
    rgba.copy(output, y * region.width * 4, sourceStart, sourceStart + region.width * 4);
  }
  return output;
}

export function pixelAt(rgba, x, y, width) {
  const offset = (y * width + x) * 4;
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2]];
}

export function sameRgb(actual, expected, tolerance = 2) {
  return actual.length >= 3 && expected.length >= 3
    && Math.abs(actual[0] - expected[0]) <= tolerance
    && Math.abs(actual[1] - expected[1]) <= tolerance
    && Math.abs(actual[2] - expected[2]) <= tolerance;
}

export function findBandStart(rgba, { width, row, color, tolerance = 12, fromX = 0, toX = width }) {
  for (let x = fromX; x < toX; x += 1) {
    if (sameRgb(pixelAt(rgba, x, row, width), color, tolerance)) return x;
  }
  return null;
}

export function countColor(rgba, { width, region, color, tolerance = 20 }) {
  let count = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      if (sameRgb(pixelAt(rgba, x, y, width), color, tolerance)) count += 1;
    }
  }
  return count;
}

export function encodePng(rgba, { width, height, outPath }) {
  const result = spawnSync(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-i", "pipe:0",
    outPath,
  ], { input: rgba, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`PNG encode failed for ${outPath}: ${result.error?.message ?? result.stderr?.toString()}`);
  }
}

export function differenceImage(left, right, { width, height, gain = 4 }) {
  const output = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < output.length; offset += 4) {
    output[offset] = Math.min(255, Math.abs(left[offset] - right[offset]) * gain);
    output[offset + 1] = Math.min(255, Math.abs(left[offset + 1] - right[offset + 1]) * gain);
    output[offset + 2] = Math.min(255, Math.abs(left[offset + 2] - right[offset + 2]) * gain);
    output[offset + 3] = 255;
  }
  return output;
}

export function round(value, digits = 3) {
  return Number(value.toFixed(digits));
}
