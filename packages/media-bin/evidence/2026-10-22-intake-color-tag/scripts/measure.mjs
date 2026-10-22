// 実機の 1 コマを ffmpeg の参照コマと比べる（0-c と同じパッチ中心 16x16 の平均 RGB）。
//
//   node .../scripts/measure.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = resolve(HERE, "..");
const WORK = join(EVIDENCE, "fixture-work");
const OUT = join(EVIDENCE, "out");
const LAYOUT = JSON.parse(readFileSync(join(WORK, "fixtures", "layout.json"), "utf8"));

function rawRgb(file) {
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-i", file,
    "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
  ], { maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`decode failed for ${file}: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

function patchAverage(raw, patch) {
  const channels = [0, 0, 0];
  let count = 0;
  for (let y = patch.sampleY; y < patch.sampleY + 16; y += 1) {
    for (let x = patch.sampleX; x < patch.sampleX + 16; x += 1) {
      const offset = (y * LAYOUT.width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) channels[channel] += raw[offset + channel];
      count += 1;
    }
  }
  return channels.map((value) => value / count);
}

function measure(file) {
  const raw = rawRgb(file);
  return Object.fromEntries(LAYOUT.patches.map((patch) => [patch.id, patchAverage(raw, patch)]));
}

function compare(reference, measured) {
  const perPatch = {};
  let total = 0;
  for (const patch of LAYOUT.patches) {
    const expected = reference[patch.id];
    const actual = measured[patch.id];
    const difference = expected.reduce((sum, value, index) => sum + Math.abs(value - actual[index]), 0) / 3;
    perPatch[patch.id] = {
      expected: expected.map((value) => Number(value.toFixed(2))),
      actual: actual.map((value) => Number(value.toFixed(2))),
      meanAbsDiff: Number(difference.toFixed(3)),
    };
    total += difference;
  }
  return { meanAbsDiff: Number((total / LAYOUT.patches.length).toFixed(3)), perPatch };
}

function ffmpegFrame(file, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", "1", "-i", file, "-frames:v", "1", destination,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`ffmpeg decode failed: ${result.stderr}`);
  return destination;
}

function extractFrame(video, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", "1", "-i", video, "-frames:v", "1", destination,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`frame extraction failed: ${result.stderr}`);
}

mkdirSync(OUT, { recursive: true });
const intakeFile = {
  S3: join(WORK, "project", "S3", ".akari", "cache", "media", "S3.0e29e953e836.tagged.mp4"),
  S5: join(WORK, "project", "S5", ".akari", "cache", "media", "S5.528174e115a6.color-proxy.mp4"),
};
for (const [id, file] of Object.entries(intakeFile)) {
  ffmpegFrame(file, join(OUT, `${id}-intake-ffmpeg.png`));
}
extractFrame(join(OUT, "S3-auto.mp4"), join(OUT, "S3-auto-frame31.png"));
extractFrame(join(OUT, "S5-auto.mp4"), join(OUT, "S5-auto-frame31.png"));

const routes = {
  S3: [
    { id: "osr", file: join(OUT, "S3-osr2", "frame-00031.png") },
    { id: "auto-gpu", file: join(OUT, "S3-auto-frame31.png") },
    { id: "preview", file: join(OUT, "S3-preview-frame31.png") },
  ],
  S5: [
    { id: "auto-gpu", file: join(OUT, "S5-auto-frame31.png") },
    { id: "preview", file: join(OUT, "S5-preview-frame31.png") },
  ],
};

const result = { layout: LAYOUT, assets: {}, notes: {
  metric: "パッチ中心 16x16 の平均 RGB の |ΔR|+|ΔG|+|ΔB| / 3 を 8 パッチで平均（0-c と同じ）",
  origin: "original-untagged = 素材そのものの ffmpeg decode（タグなし S3 は ffmpeg が BT.601 として読む）",
  intake: "intake-ffmpeg = 取り込み後の派生物（タグ付きサイドカー / proxy）の ffmpeg decode",
} };
for (const [id, list] of Object.entries(routes)) {
  const original = measure(join(WORK, "fixtures", `ref-${id}.png`));
  const intake = measure(join(OUT, `${id}-intake-ffmpeg.png`));
  const master = measure(join(WORK, "fixtures", "master.png"));
  const asset = { reference: { original, intake, master }, routes: {} };
  for (const route of list) {
    if (!existsSync(route.file)) {
      asset.routes[route.id] = { missing: true, file: route.file };
      continue;
    }
    const measured = measure(route.file);
    asset.routes[route.id] = {
      file: route.file,
      vsIntake: compare(intake, measured),
      vsOriginal: compare(original, measured),
      vsMaster: compare(master, measured),
    };
    console.log(`${id}/${route.id}: vsIntake=${asset.routes[route.id].vsIntake.meanAbsDiff} vsOriginal=${asset.routes[route.id].vsOriginal.meanAbsDiff}`);
  }
  result.assets[id] = asset;
}
writeFileSync(join(EVIDENCE, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result.assets, null, 2));
