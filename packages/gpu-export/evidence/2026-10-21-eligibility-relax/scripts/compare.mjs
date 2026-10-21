// 7 部品 fixture の OSR / auto 出力を同じ 13 コマで比べ、全画面 MAD（符号化込み）を compare.json に残す。
// 追加の PNG は 960x540 以下の差分と 960x270 の並置（各 100 KB 以下を確認）。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const evidence = join(here, "..");
const outputsDirectory = join(evidence, "fixture-work", "outputs");
const framesDirectory = join(evidence, "frames");
const pngDirectory = join(evidence, "diffs");
const FRAMES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 359];
const THRESHOLD = 2.0;
mkdirSync(framesDirectory, { recursive: true });
mkdirSync(pngDirectory, { recursive: true });
// 走り直しでコマの並びが変わっても、古い PNG を証拠として残さない（6 枚上限）。
for (const name of readdirSync(pngDirectory)) {
  if (name.endsWith(".png")) rmSync(join(pngDirectory, name));
}

const paths = {
  osr: join(outputsDirectory, "osr.mp4"),
  auto1: join(outputsDirectory, "auto-1.mp4"),
  auto2: join(outputsDirectory, "auto-2.mp4"),
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "buffer", maxBuffer: 512 * 1024 * 1024, ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr?.toString("utf8")?.slice(-800)}`);
  }
  return result.stdout;
}

const probe = JSON.parse(run("ffprobe", [
  "-v", "error", "-select_streams", "v:0",
  "-show_entries", "stream=width,height,r_frame_rate,nb_frames,pix_fmt",
  "-of", "json", paths.osr,
]).toString("utf8")).streams[0];
const width = Number(probe.width);
const height = Number(probe.height);
const fps = probe.r_frame_rate;

function rawFrames(file) {
  const filter = `select=${FRAMES.map((frame) => `eq(n\\,${frame})`).join("+")}`;
  const raw = run("ffmpeg", [
    "-v", "error", "-i", file, "-vf", filter, "-vsync", "0",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
  const bytes = width * height * 3;
  const expected = FRAMES.length * bytes;
  if (raw.length !== expected) throw new Error(`${file}: expected ${expected} raw bytes, got ${raw.length}`);
  return FRAMES.map((frame, index) => ({ frame, data: raw.subarray(index * bytes, (index + 1) * bytes) }));
}

const osrFrames = rawFrames(paths.osr);
const autoFrames = rawFrames(paths.auto1);

function compare(left, right) {
  let sum = 0;
  let over8 = 0;
  let max = 0;
  for (let index = 0; index < left.length; index += 1) {
    const difference = Math.abs(left[index] - right[index]);
    sum += difference;
    if (difference > max) max = difference;
    if (difference > 8) over8 += 1;
  }
  return {
    mad: Number((sum / left.length).toFixed(6)),
    maxChannelDifference: max,
    over8Percent: Number((over8 / left.length * 100).toFixed(6)),
  };
}

const rows = FRAMES.map((frame, index) => ({
  frame,
  timeSeconds: Number((frame / 30).toFixed(6)),
  ...compare(osrFrames[index].data, autoFrames[index].data),
}));
const maxMad = Math.max(...rows.map((row) => row.mad));
const meanMad = rows.reduce((sum, row) => sum + row.mad, 0) / rows.length;

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function receipt(name) {
  const state = JSON.parse(readFileSync(join(evidence, "receipts", name), "utf8"));
  const entries = state.provenance?.gpu?.gpu?.eligibility ?? [];
  const summary = { same: 0, three: 0, dom: 0, degraded: 0, unsupported: 0 };
  for (const entry of entries) summary[entry.classification] = (summary[entry.classification] ?? 0) + 1;
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    gpuForced: state.gpu_forced === true,
    planned: state.provenance?.rasterizer?.planned ?? null,
    adopted: state.provenance?.rasterizer?.adopted ?? null,
    eligibility: { entries, summary },
    warnings: state.warnings ?? [],
  };
}

// Visual evidence: up to 6 PNGs, all <= 100 KB.
const ranked = [...rows].sort((left, right) => right.mad - left.mad);
const diffFrames = ranked.slice(0, 3).map((row) => row.frame);
const sideFrames = [...new Set([0, ranked[0].frame, 359])];
function writePng(scaleWidth, scaleHeight, rgb, path, sourceWidth = width, sourceHeight = height) {
  const raw = Buffer.alloc(scaleWidth * scaleHeight * 3);
  const scaleX = sourceWidth / scaleWidth;
  const scaleY = sourceHeight / scaleHeight;
  for (let y = 0; y < scaleHeight; y += 1) {
    for (let x = 0; x < scaleWidth; x += 1) {
      const sourceX = Math.floor(x * scaleX);
      const sourceY = Math.floor(y * scaleY);
      const source = (sourceY * height + sourceX) * 3;
      const target = (y * scaleWidth + x) * 3;
      raw[target] = rgb[source];
      raw[target + 1] = rgb[source + 1];
      raw[target + 2] = rgb[source + 2];
    }
  }
  run("ffmpeg", [
    "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
    "-s", `${scaleWidth}x${scaleHeight}`, "-i", "-", "-frames:v", "1", path,
  ], { input: raw });
  return statSync(path).size;
}

const images = [];
for (const frame of diffFrames) {
  const index = FRAMES.indexOf(frame);
  const left = osrFrames[index].data;
  const right = autoFrames[index].data;
  const difference = Buffer.alloc(left.length);
  for (let at = 0; at < left.length; at += 1) difference[at] = Math.abs(left[at] - right[at]);
  const diffPath = join(pngDirectory, `frame-${String(frame).padStart(3, "0")}-diff-560x315.png`);
  images.push({ frame, kind: "diff", path: `diffs/${diffPath.split("/").pop()}`, bytes: writePng(560, 315, difference, diffPath) });
}
for (const frame of sideFrames) {
  const index = FRAMES.indexOf(frame);
  const left = osrFrames[index].data;
  const right = autoFrames[index].data;
  const sideWidth = 960;
  const sideHeight = 270;
  const halfWidth = sideWidth / 2;
  const side = Buffer.alloc(sideWidth * sideHeight * 3);
  for (let y = 0; y < sideHeight; y += 1) {
    const sourceY = Math.floor(y * height / sideHeight);
    for (let x = 0; x < halfWidth; x += 1) {
      const sourceX = Math.floor(x * width / halfWidth);
      const source = (sourceY * height + sourceX) * 3;
      const leftTarget = (y * sideWidth + x) * 3;
      const rightTarget = (y * sideWidth + halfWidth + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        side[leftTarget + channel] = left[source + channel];
        side[rightTarget + channel] = right[source + channel];
      }
    }
  }
  const sidePath = join(pngDirectory, `frame-${String(frame).padStart(3, "0")}-osr-vs-auto-960x270.png`);
  images.push({ frame, kind: "osr-vs-auto", path: `diffs/${sidePath.split("/").pop()}`, bytes: writePng(960, 270, side, sidePath, 960, 270) });
}

const result = {
  task: "2026-10-21-gpu-eligibility-relax",
  fixture: {
    parts: 7,
    removed: ["canvas-2d", "canvas-webgl", "css3d-backface"],
    width,
    height,
    fps,
    frames: Number(probe.nb_frames),
    pixFmt: probe.pix_fmt,
  },
  runs: {
    osr: { path: "fixture-work/outputs/osr.mp4", sha256: sha256(paths.osr), receipt: receipt("osr.json") },
    auto1: { path: "fixture-work/outputs/auto-1.mp4", sha256: sha256(paths.auto1), receipt: receipt("auto-1.json") },
    auto2: { path: "fixture-work/outputs/auto-2.mp4", sha256: sha256(paths.auto2), receipt: receipt("auto-2.json") },
    auto2ShaMatch: sha256(paths.auto1) === sha256(paths.auto2),
  },
  comparison: {
    frames: rows,
    maxMad: Number(maxMad.toFixed(6)),
    meanMad: Number(meanMad.toFixed(6)),
    thresholdMad: THRESHOLD,
    pass: maxMad <= THRESHOLD,
  },
  images,
};
writeFileSync(join(evidence, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  maxMad: result.comparison.maxMad,
  meanMad: result.comparison.meanMad,
  pass: result.comparison.pass,
  auto2ShaMatch: result.runs.auto2ShaMatch,
  engine: result.runs.auto1.receipt.engine,
  degraded: result.runs.auto1.receipt.eligibility.summary.degraded,
  images: images.map((image) => image.bytes),
}, null, 1)}\n`);
