// 計測用の色 / mask 符号化 variant を作る（すべて bake mov から。符号化込みで比べない）。
// 現行 mask は `alphaextract,format=gray` + `-pix_fmt yuv420p -color_range pc` で、
// ffprobe 上は yuvj420p / pc（= 既に full range）。C″（full range）は現行と同一なので、
// 実際の比較軸は mask の可逆化と色の可逆化になる。
//
//   node scripts/make-variants.mjs
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { FPS } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BAKE = join(ROOT, "measure-work", "bake-baseline");
const OUT = join(ROOT, "measure-work", "variants");
await mkdir(OUT, { recursive: true });

const PARTS = ["css3d-backface", "css3d-nested", "css3d-static", "video-part"];
const record = { generatedAt: new Date().toISOString(), variants: {} };

const VARIANTS = [
  {
    name: "color420-crf6",
    args: [
      "-map", "0:v:0", "-an",
      "-vf", "setpts=PTS-STARTPTS,format=yuv420p",
      "-c:v", "libx264", "-pix_fmt", "yuv420p",
      "-preset", "medium", "-crf", "6", "-threads", "1",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0", "-bf", "0",
      "-movflags", "+faststart",
    ],
  },
  {
    name: "color444-crf6",
    args: [
      "-map", "0:v:0", "-an",
      "-vf", "setpts=PTS-STARTPTS,format=yuv444p",
      "-c:v", "libx264", "-pix_fmt", "yuv444p", "-profile:v", "high444",
      "-preset", "medium", "-crf", "6", "-threads", "1",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0", "-bf", "0",
      "-movflags", "+faststart",
    ],
  },
  {
    name: "color444-crf0",
    args: [
      "-map", "0:v:0", "-an",
      "-vf", "setpts=PTS-STARTPTS,format=yuv444p",
      "-c:v", "libx264", "-pix_fmt", "yuv444p", "-profile:v", "high444",
      "-preset", "medium", "-crf", "0", "-threads", "1",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0", "-bf", "0",
      "-movflags", "+faststart",
    ],
  },
  {
    name: "mask-pc-crf6",
    args: [
      "-an", "-vf", "alphaextract,format=gray",
      "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-color_range", "pc", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0",
      "-crf", "6", "-preset", "medium", "-bf", "0", "-movflags", "+faststart",
    ],
  },
  {
    name: "mask-pc-crf0",
    args: [
      "-an", "-vf", "alphaextract,format=gray",
      "-c:v", "libx264", "-profile:v", "high444", "-pix_fmt", "yuv420p",
      "-color_range", "pc", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0",
      "-crf", "0", "-preset", "medium", "-bf", "0", "-movflags", "+faststart",
    ],
  },
  {
    name: "mask-tv-crf0",
    args: [
      "-an", "-vf", "alphaextract,format=gray",
      "-c:v", "libx264", "-profile:v", "high444", "-pix_fmt", "yuv420p",
      "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0",
      "-crf", "0", "-preset", "medium", "-bf", "0", "-movflags", "+faststart",
    ],
  },
  {
    name: "mask-gray-crf6",
    args: [
      "-an", "-vf", "alphaextract,format=gray",
      "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "gray",
      "-crf", "6", "-preset", "medium", "-bf", "0", "-movflags", "+faststart",
    ],
  },
  {
    name: "mask-tv-crf6",
    args: [
      "-an", "-vf", "alphaextract,format=gray",
      "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p",
      "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
      "-g", String(FPS), "-keyint_min", String(FPS), "-sc_threshold", "0",
      "-crf", "6", "-preset", "medium", "-bf", "0", "-movflags", "+faststart",
    ],
  },
];

function probe(file) {
  const result = spawnSync("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=pix_fmt,color_range,codec_name,profile,nb_frames",
    "-of", "json", file,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  const stream = JSON.parse(result.stdout).streams?.[0] ?? {};
  return {
    pixFmt: stream.pix_fmt ?? null,
    colorRange: stream.color_range ?? null,
    codec: stream.codec_name ?? null,
    profile: stream.profile ?? null,
    frames: Number(stream.nb_frames ?? 0),
  };
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}

for (const id of PARTS) {
  const mov = join(BAKE, `${id}.mov`);
  if (!existsSync(mov)) throw new Error(`bake mov missing: ${mov}`);
  record.variants[id] = {};
  for (const variant of VARIANTS) {
    const output = join(OUT, `${id}.${variant.name}.mp4`);
    if (!existsSync(output)) {
      const started = Date.now();
      const encoded = spawnSync("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-y", "-i", mov,
        ...variant.args, output,
      ], { encoding: "utf8", timeout: 1_800_000 });
      if (encoded.status !== 0) throw new Error(`encode failed ${output}: ${encoded.stderr}`);
      record.variants[id][variant.name] = {
        bytes: (await stat(output)).size,
        encodeSeconds: round((Date.now() - started) / 1000, 1),
        ...probe(output),
      };
    } else if (!record.variants[id][variant.name]) {
      record.variants[id][variant.name] = {
        bytes: (await stat(output)).size,
        encodeSeconds: null,
        ...probe(output),
      };
    }
  }
  process.stdout.write(`[variants] ${id}\n`);
}
await writeFile(join(ROOT, "variants.json"), `${JSON.stringify(record, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
