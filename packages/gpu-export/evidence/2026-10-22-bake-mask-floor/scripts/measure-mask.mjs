// mask の量子化 / 値域の内訳測定（Electron 不要・符号化済み variant を復号して合成）。
//
//   B   = ProRes 4444 をそのまま復号して OSR の O に合成（基準）
//   C444 = 色 yuv444p CRF6 + mask yuvj420p(pc) CRF6（現行）
//   C'   = 色 yuv444p CRF6 + mask yuv420p CRF0 (tv)   … 可逆・limited
//   C''  = 色 yuv444p CRF6 + mask gray CRF6 (pc)      … full range
//   C''' = 色 yuv444p CRF6 + mask yuvj420p CRF0 (pc)  … 可逆 + full range
//   C''''= 色 yuv444p CRF0 + mask yuvj420p CRF0 (pc)  … 両方可逆
//
// mask は「シェーダーが読む生の luma」で合成する（frame-engine の maskY.r と同じ）。
// そのため limited の mask は 16..235 のまま alpha に使い、ffmpeg の RGB 変換で
// 自動的に full へ伸ばさない。色は RGBA に復号する。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTURE_FRAMES, COMPONENTS, HEIGHT, WIDTH, regionOf } from "./shared/layout.mjs";
import { round } from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BAKE = join(ROOT, "measure-work", "bake-baseline");
const VARIANTS = join(ROOT, "measure-work", "variants");
const OSR = join(ROOT, "fixture-work", "exports", "osr-frames");
const PARTS = ["css3d-backface", "css3d-nested", "css3d-static", "video-part"];
const FRAMES = CAPTURE_FRAMES;

const SETS = {
  C444: { color: "color444-crf6", mask: "mask-pc-crf6" },
  "C'": { color: "color444-crf6", mask: "mask-tv-crf0" },
  "C''": { color: "color444-crf6", mask: "mask-gray-crf6" },
  "C'''": { color: "color444-crf6", mask: "mask-pc-crf0" },
  "C''''": { color: "color444-crf0", mask: "mask-pc-crf0" },
  C420: { color: "color420-crf6", mask: "mask-pc-crf6" },
  C444lossless: { color: "color444-crf0", mask: "mask-pc-crf6" },
};

const result = { generatedAt: new Date().toISOString(), frames: FRAMES, parts: {} };

for (const id of PARTS) {
  const component = COMPONENTS.find((entry) => entry.id === id);
  const region = regionOf(component);
  const mov = join(BAKE, `${id}.mov`);
  if (!existsSync(mov)) throw new Error(`bake mov missing: ${mov}`);
  const osr = readFrames(join(OSR, "frame-%05d.png"), { kind: "png", totalFrames: 360, startNumber: 1 });
  const baked = readFrames(mov, { kind: "rgba", totalFrames: probeFrameCount(mov) });
  const masks = {};
  const colors = {};
  for (const set of Object.values(SETS)) {
    masks[set.mask] ??= readFrames(join(VARIANTS, `${id}.${set.mask}.mp4`), { kind: "gray", totalFrames: probeFrameCount(join(VARIANTS, `${id}.${set.mask}.mp4`)) });
    colors[set.color] ??= readFrames(join(VARIANTS, `${id}.${set.color}.mp4`), { kind: "rgba", totalFrames: probeFrameCount(join(VARIANTS, `${id}.${set.color}.mp4`)) });
  }
  const bakedComposite = FRAMES.map((frame, index) => composite(colorsOf(baked[index]), alphaOf(baked[index]), osr[index]));
  const rows = [];
  for (let index = 0; index < FRAMES.length; index += 1) {
    const frame = FRAMES[index];
    const row = { frame };
    row.BvsO = regionMad(bakedComposite[index], osr[index], region);
    row.alphaVsB = maskMad(masks["mask-pc-crf6"][index], alphaOf(baked[index]), region);
    for (const [name, set] of Object.entries(SETS)) {
      const compositeC = composite(colorsOf(colors[set.color][index]), masks[set.mask][index], osr[index]);
      row[`${name}vsB`] = regionMad(compositeC, bakedComposite[index], region);
      row[`${name}vsO`] = regionMad(compositeC, osr[index], region);
      if (name !== "C420") row[`${name}Alpha`] = maskMad(masks[set.mask][index], alphaOf(baked[index]), region);
    }
    rows.push(row);
  }
  const max = {};
  for (const key of Object.keys(rows[0]).filter((key) => key !== "frame")) {
    max[key] = round(Math.max(...rows.map((row) => (typeof row[key] === "number" ? row[key] : 0))), 4);
  }
  result.parts[id] = { region, perFrame: rows, max };
  process.stdout.write(`[measure-mask] ${id}: ${JSON.stringify(max)}\n`);
}

await mkdir(join(ROOT, "measure-work"), { recursive: true });
await writeFile(join(ROOT, "mask-measure.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(Object.fromEntries(PARTS.map((id) => [id, result.parts[id].max])), null, 2)}\n`);

function readFrames(input, { kind, totalFrames, startNumber = null }) {
  const selection = FRAMES.map((frame) => `eq(n\\,${frame})`).join("+");
  const pixelFormat = kind === "gray" ? "gray" : "rgba";
  const channels = kind === "gray" ? 1 : 4;
  const size = WIDTH * HEIGHT * channels;
  const existingFrames = FRAMES.filter((frame) => frame < totalFrames);
  const args = kind === "png"
    ? ["-hide_banner", "-loglevel", "error", "-start_number", String(startNumber ?? 1), "-i", input,
      "-vf", `select='${selection}'`, "-vsync", "0", "-f", "rawvideo", "-pix_fmt", pixelFormat, "pipe:1"]
    : ["-hide_banner", "-loglevel", "error", "-i", input,
      "-vf", `select='${selection}'`, "-vsync", "0", "-f", "rawvideo", "-pix_fmt", pixelFormat, "pipe:1"];
  const decoded = spawnSync("ffmpeg", args, { encoding: null, maxBuffer: size * existingFrames.length + 1024 * 1024, timeout: 1_800_000 });
  if (decoded.error || decoded.status !== 0) {
    throw new Error(`decode failed ${input}: ${decoded.error?.message ?? decoded.stderr?.toString()?.slice(0, 800)}`);
  }
  if (decoded.stdout.length !== size * existingFrames.length) {
    throw new Error(`decoded ${decoded.stdout.length} bytes, expected ${size * existingFrames.length} for ${existingFrames.length} frames: ${input}`);
  }
  const transparent = Buffer.alloc(size);
  return FRAMES.map((frame) => {
    const index = existingFrames.indexOf(frame);
    return index < 0 ? transparent : decoded.stdout.subarray(index * size, (index + 1) * size);
  });
}

function probeFrameCount(input) {
  const result = spawnSync("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-count_frames",
    "-show_entries", "stream=nb_read_frames", "-of", "json", input,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return Number(JSON.parse(result.stdout).streams?.[0]?.nb_read_frames ?? 0);
}

function composite(colorRgba, alphaGray, backdropRgba) {
  const output = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let offset = 0; offset < output.length; offset += 4) {
    const alpha = alphaGray[offset / 4] / 255;
    const inverse = 1 - alpha;
    output[offset] = Math.round(colorRgba[offset] * alpha + backdropRgba[offset] * inverse);
    output[offset + 1] = Math.round(colorRgba[offset + 1] * alpha + backdropRgba[offset + 1] * inverse);
    output[offset + 2] = Math.round(colorRgba[offset + 2] * alpha + backdropRgba[offset + 2] * inverse);
    output[offset + 3] = 255;
  }
  return output;
}

function colorsOf(rgba) {
  return rgba;
}

function alphaOf(rgba) {
  const output = Buffer.alloc(WIDTH * HEIGHT);
  for (let index = 0; index < output.length; index += 1) output[index] = rgba[index * 4 + 3];
  return output;
}

function regionMad(left, right, region) {
  let sum = 0;
  let channels = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const offset = (y * WIDTH + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        sum += Math.abs(left[offset + channel] - right[offset + channel]);
        channels += 1;
      }
    }
  }
  return channels ? round(sum / channels, 4) : null;
}

function maskMad(maskGray, referenceGray, region) {
  let sum = 0;
  let count = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const offset = y * WIDTH + x;
      sum += Math.abs(maskGray[offset] - referenceGray[offset]);
      count += 1;
    }
  }
  return count ? round(sum / count, 4) : null;
}