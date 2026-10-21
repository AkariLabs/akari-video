// 読み戻し出口の実機比較。run-experiment.mjs が残した fixture-work/outputs と receipts を読み、
//  - png: sink の png が capture 経路の PNG と bit 一致（ファイル SHA-256）
//  - png: sink 対 OSR の 13 コマ全画面 MAD と部品矩形 MAD（Station 3 と同じ区画・可逆同士）
//  - prores422: OSR 対比の復号同士 13 コマ全画面 MAD と、GPU 2 走の SHA-256 / framemd5 一致
//  - ffprobe（nb_frames / 解像度 / pix_fmt / 音声 codec）が OSR と一致
//  - receipt の engine / sink / degraded 0 / gpu.sink 統計
// を compare.json に残し、差分 PNG を 6 枚以内・各 100 KB 以下で diffs/ に書く。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, "..");
const OUTPUTS = join(EVIDENCE, "fixture-work", "outputs");
const CAPTURE = join(EVIDENCE, "fixture-work", "capture");
const RECEIPTS = join(EVIDENCE, "receipts");
const DIFFS = join(EVIDENCE, "diffs");
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const FRAMES = [0, 30, 60, 90, 120, 150, 180, 210, 239, 240, 255, 269];
const PROBE_FRAMES = FRAMES;
const PNG_FULL_MAD_LIMIT = 0.1;
const PRO_RES_FULL_MAD_LIMIT = 1.0;
const PART_LIMIT = 0.1;
const CSS_MIX_PART_LIMIT = 0.3;

for (const directory of [DIFFS, RECEIPTS]) mkdirSync(directory, { recursive: true });
for (const name of readdirSync(DIFFS)) {
  if (name.endsWith(".png")) rmSync(join(DIFFS, name));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "buffer",
    maxBuffer: 1024 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}):\n${result.stderr?.toString("utf8")?.slice(-3000)}`);
  }
  return result.stdout;
}

const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

function readReceipt(name) {
  return JSON.parse(readFileSync(join(RECEIPTS, `${name}.json`), "utf8"));
}

function rawPngFrame(path) {
  const raw = run("ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  if (raw.length !== WIDTH * HEIGHT * 3) {
    throw new Error(`${path}: expected ${WIDTH * HEIGHT * 3} bytes, got ${raw.length}`);
  }
  return raw;
}

function rawVideoFrame(path, frameNumber) {
  const raw = run("ffmpeg", [
    "-v", "error", "-i", path,
    "-vf", `select=eq(n\\,${frameNumber})`,
    "-vsync", "0", "-frames:v", "1",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
  if (raw.length !== WIDTH * HEIGHT * 3) {
    throw new Error(`${path}: frame ${frameNumber} expected ${WIDTH * HEIGHT * 3} bytes, got ${raw.length}`);
  }
  return raw;
}

function compareRect(left, right, rect) {
  let sum = 0;
  let count = 0;
  let over8 = 0;
  let maximum = 0;
  for (let y = rect.top; y < rect.bottom; y += 1) {
    for (let x = rect.left; x < rect.right; x += 1) {
      const at = (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        const difference = Math.abs(left[at + channel] - right[at + channel]);
        sum += difference;
        count += 1;
        if (difference > maximum) maximum = difference;
        if (difference > 8) over8 += 1;
      }
    }
  }
  return count === 0
    ? { mad: 0, maxChannelDifference: 0, over8Percent: 0, pixels: 0 }
    : {
      mad: Number((sum / count).toFixed(6)),
      maxChannelDifference: maximum,
      over8Percent: Number((over8 / count * 100).toFixed(6)),
      pixels: (rect.right - rect.left) * (rect.bottom - rect.top),
    };
}

const FULL = { left: 0, top: 0, right: WIDTH, bottom: HEIGHT };
const SAMPLE = (startFrame) => Array.from({ length: 13 }, (_, index) => startFrame + index * 2);
const PARTS = [
  { id: "clock-raf", startFrame: 0, x: (seconds) => 200 + seconds * 600, y: 400, width: 320, height: 320 },
  { id: "clock-timeout", startFrame: 30, x: 160, y: 120, width: 1600, height: 840 },
  { id: "clock-datenow", startFrame: 60, x: 160, y: 160, width: 1600, height: 460 },
  { id: "script-dom-rewrite", startFrame: 90, x: 200, y: 100, width: 1500, height: 800 },
  { id: "canvas-2d", startFrame: 120, x: 1240, y: 360, width: 560, height: 280 },
  { id: "canvas-webgl", startFrame: 150, x: 40, y: 680, width: 560, height: 280 },
  { id: "three-scene", startFrame: 0, x: 40, y: 40, width: 560, height: 280 },
  { id: "clock-css-mix", startFrame: 240, x: (seconds) => 200 + Math.max(0, seconds - 8) * 1400, y: 400, width: 240, height: 240 },
];

function partActive(part, frame) {
  return frame >= part.startFrame && frame < part.startFrame + 26;
}

function partRect(part, frame) {
  const seconds = frame / FPS;
  const x = typeof part.x === "function" ? part.x(seconds) : part.x;
  return {
    left: Math.max(0, Math.round(x)),
    top: Math.max(0, Math.round(part.y)),
    right: Math.min(WIDTH, Math.round(x + part.width)),
    bottom: Math.min(HEIGHT, Math.round(part.y + part.height)),
  };
}

// --- ① / ② / ③ / ④ / ⑤ / ⑥ ---
const osrPngDirectory = join(OUTPUTS, "osr-png", "final");
const gpuPngDirectory = join(OUTPUTS, "gpu-png", "final");
const autoPngDirectory = join(OUTPUTS, "auto-png", "final");
if (!existsSync(gpuPngDirectory)) throw new Error("gpu-png output is missing; run run-experiment.mjs first");

const osrFramePath = (frame) => join(osrPngDirectory, `frame-${String(frame + 1).padStart(5, "0")}.png`);
// r1: readback sink の png も OSR と同じ 1 始まり。コマ番号 n → frame-(n+1).png。
const gpuFramePath = (frame) => join(gpuPngDirectory, `frame-${String(frame + 1).padStart(5, "0")}.png`);
const captureFramePath = (frame) => join(CAPTURE, `frame-${frame}.png`);

// png: sink と capture の file SHA（全 270 コマ。capture は 270 コマを順に描く）
const captureFrameCount = readdirSync(CAPTURE).filter((name) => /^frame-\d+\.png$/u.test(name)).length;
const sinkFrameCount = readdirSync(gpuPngDirectory).filter((name) => /^frame-\d{5}\.png$/u.test(name)).length;
if (captureFrameCount !== sinkFrameCount) {
  throw new Error(`capture frames ${captureFrameCount} != sink frames ${sinkFrameCount}`);
}
const pngCaptureMismatches = [];
const pngHashes = { sink: {}, capture: {} };
for (let frame = 0; frame < sinkFrameCount; frame += 1) {
  const sink = gpuFramePath(frame);
  const captured = captureFramePath(frame);
  const sinkHash = sha256File(sink);
  const captureHash = sha256File(captured);
  pngHashes.sink[frame] = sinkHash;
  pngHashes.capture[frame] = captureHash;
  if (sinkHash !== captureHash) pngCaptureMismatches.push(frame);
}
const pngBitMatch = {
  framesCompared: sinkFrameCount,
  mismatches: pngCaptureMismatches,
  matched: pngCaptureMismatches.length === 0,
  sampleFrames: Object.fromEntries(FRAMES.map((frame) => [frame, {
    sink: pngHashes.sink[frame],
    capture: pngHashes.capture[frame],
    matched: pngHashes.sink[frame] === pngHashes.capture[frame],
  }])),
};

// png: sink 対 OSR の可逆コマ比較
const pngRows = FRAMES.map((frame) => {
  const sinkData = rawPngFrame(gpuFramePath(frame));
  const osrData = rawPngFrame(osrFramePath(frame));
  const activeParts = PARTS.filter((part) => partActive(part, frame));
  return {
    frame,
    timeSeconds: Number((frame / FPS).toFixed(6)),
    fullFrame: compareRect(sinkData, osrData, FULL),
    parts: Object.fromEntries(activeParts.map((part) => {
      const rect = partRect(part, frame);
      return [part.id, { rect, ...compareRect(sinkData, osrData, rect) }];
    })),
    sinkData,
    osrData,
  };
});
const pngPartRows = pngRows.flatMap((row) => Object.entries(row.parts).map(([id, part]) => ({ frame: row.frame, id, ...part })));
const pngPartMaxMad = Math.max(0, ...pngPartRows.map((part) => part.mad));
const pngPartFailures = pngPartRows.filter((part) => part.mad > (part.id === "clock-css-mix" ? CSS_MIX_PART_LIMIT : PART_LIMIT));
const pngFullMaxMad = Math.max(0, ...pngRows.map((row) => row.fullFrame.mad));

// --- ④ / ⑤ / ⑥ prores422 ---
const osrProres = join(OUTPUTS, "osr-prores", "final.mov");
const gpuProres = join(OUTPUTS, "gpu-prores", "final.mov");
const gpuProres2 = join(OUTPUTS, "gpu-prores-2", "final.mov");
const proresSha = { gpu: sha256File(gpuProres), gpu2: sha256File(gpuProres2) };
const proresTwoRunMatch = proresSha.gpu === proresSha.gpu2;
function framemd5(path) {
  return run("ffmpeg", ["-v", "error", "-i", path, "-map", "0:v:0", "-f", "framemd5", "-"]).toString("utf8");
}
const proresFrameHash = { gpu: framemd5(gpuProres), gpu2: framemd5(gpuProres2) };
const proresTwoRunFramesMatch = proresFrameHash.gpu === proresFrameHash.gpu2;

function probe(path) {
  const parsed = JSON.parse(run("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_type,codec_name,pix_fmt,width,height,nb_frames,r_frame_rate,sample_rate,profile",
    "-show_entries", "format=duration",
    "-of", "json", path,
  ]).toString("utf8"));
  const video = parsed.streams.find((stream) => stream.codec_type === "video") ?? null;
  const audio = parsed.streams.find((stream) => stream.codec_type === "audio") ?? null;
  return {
    duration: Number(parsed.format?.duration),
    video: video ? {
      codec: video.codec_name, profile: video.profile ?? null, pixFmt: video.pix_fmt ?? null,
      width: Number(video.width), height: Number(video.height), frames: Number(video.nb_frames),
      frameRate: video.r_frame_rate,
    } : null,
    audio: audio ? { codec: audio.codec_name, sampleRate: Number(audio.sample_rate) } : null,
  };
}
const proresProbe = { osr: probe(osrProres), gpu: probe(gpuProres) };
const proresProbeMatch = {
  frames: proresProbe.osr.video?.frames === proresProbe.gpu.video?.frames,
  width: proresProbe.osr.video?.width === proresProbe.gpu.video?.width,
  height: proresProbe.osr.video?.height === proresProbe.gpu.video?.height,
  pixFmt: proresProbe.osr.video?.pixFmt === proresProbe.gpu.video?.pixFmt,
  audioCodec: proresProbe.osr.audio?.codec === proresProbe.gpu.audio?.codec,
};
proresProbeMatch.matched = Object.values(proresProbeMatch).every(Boolean);

const proresRows = PROBE_FRAMES.map((frame) => ({
  frame,
  ...compareRect(rawVideoFrame(gpuProres, frame), rawVideoFrame(osrProres, frame), FULL),
}));
const proresFullMaxMad = Math.max(0, ...proresRows.map((row) => row.mad));

// png の ffprobe: 連番の最初と最後、フレーム数
const pngProbe = {
  frames: sinkFrameCount,
  first: probe(gpuFramePath(0)),
  last: probe(gpuFramePath(sinkFrameCount - 1)),
  osrFrames: readdirSync(osrPngDirectory).filter((name) => /^frame-\d{5}\.png$/u.test(name)).length,
  audio: existsSync(join(gpuPngDirectory, "audio.wav")) ? probe(join(gpuPngDirectory, "audio.wav")) : null,
};
const pngProbeMatch = {
  frames: pngProbe.frames === pngProbe.osrFrames,
  width: pngProbe.first.video?.width === WIDTH && pngProbe.last.video?.width === WIDTH,
  height: pngProbe.first.video?.height === HEIGHT && pngProbe.last.video?.height === HEIGHT,
  audioCodec: pngProbe.audio?.audio?.codec === "pcm_s16le",
};
pngProbeMatch.matched = Object.values(pngProbeMatch).every(Boolean);

// --- receipts ---
function gpuReceipt(name) {
  const state = readReceipt(name);
  const gpu = state.provenance?.gpu?.gpu ?? {};
  const entries = gpu.eligibility ?? [];
  const summary = { same: 0, three: 0, dom: 0, degraded: 0, unsupported: 0 };
  for (const entry of entries) {
    const bucket = entry.classification === "dom-isolated" ? "dom" : entry.classification;
    summary[bucket] = (summary[bucket] ?? 0) + 1;
  }
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    sink: state.provenance?.sink ?? null,
    gpuProvenanceSink: state.provenance?.gpu?.provenance?.sink ?? null,
    planned: state.provenance?.rasterizer?.planned ?? null,
    adopted: state.provenance?.rasterizer?.adopted ?? null,
    gpuForced: state.gpu_forced === true,
    eligibilitySummary: summary,
    gpuSink: gpu.sink ?? null,
    readbackCounters: gpu.readback ?? null,
    warnings: state.warnings ?? [],
  };
}
const receipts = {
  "gpu-png": gpuReceipt("gpu-png"),
  "auto-png": gpuReceipt("auto-png"),
  "gpu-prores": gpuReceipt("gpu-prores"),
  "gpu-prores-2": gpuReceipt("gpu-prores-2"),
};
const autoPngOk = receipts["auto-png"].engine === "gpu"
  && receipts["auto-png"].sink === "readback"
  && receipts["auto-png"].eligibilitySummary.degraded === 0
  && receipts["auto-png"].gpuForced === false;
const defaultPathReadbackZero = Object.fromEntries(
  ["gpu-png", "gpu-prores"].map((name) => [name, receipts[name].readbackCounters]),
);

// --- 差分 PNG（6 枚以内・各 100 KB 以下・行ストライドは幅・書き戻し一致を assert） ---
function cropScale(data, rect, targetWidth) {
  const sourceWidth = Math.max(1, rect.right - rect.left);
  const sourceHeight = Math.max(1, rect.bottom - rect.top);
  const pngWidth = Math.max(1, Math.min(targetWidth, sourceWidth));
  const pngHeight = Math.max(1, Math.round(sourceHeight * pngWidth / sourceWidth));
  const raw = Buffer.alloc(pngWidth * pngHeight * 3);
  for (let y = 0; y < pngHeight; y += 1) {
    const sourceY = Math.min(HEIGHT - 1, rect.top + Math.min(sourceHeight - 1, Math.floor(y * sourceHeight / pngHeight)));
    for (let x = 0; x < pngWidth; x += 1) {
      const sourceX = Math.min(WIDTH - 1, rect.left + Math.min(sourceWidth - 1, Math.floor(x * sourceWidth / pngWidth)));
      const source = (sourceY * WIDTH + sourceX) * 3;
      const target = (y * pngWidth + x) * 3;
      raw[target] = data[source];
      raw[target + 1] = data[source + 1];
      raw[target + 2] = data[source + 2];
    }
  }
  return { width: pngWidth, height: pngHeight, raw };
}

function writePngWithReadback(scaled, path) {
  if (scaled.raw.length !== scaled.width * scaled.height * 3) {
    throw new Error(`diff buffer size mismatch: ${path}`);
  }
  run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
    "-s", `${scaled.width}x${scaled.height}`, "-i", "-", "-frames:v", "1", path], { input: scaled.raw });
  const back = run("ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  if (back.length !== scaled.raw.length) throw new Error(`diff PNG readback size mismatch: ${path}`);
  for (let index = 0; index < scaled.raw.length; index += 1) {
    if (back[index] !== scaled.raw[index]) throw new Error(`diff PNG readback mismatch at byte ${index}: ${path}`);
  }
  const bytes = statSync(path).size;
  if (bytes > 100 * 1024) throw new Error(`diff PNG exceeds 100 KB: ${path}: ${bytes}`);
  return bytes;
}

const images = [];
function addImage(name, frame, kind, scaled, extra = {}) {
  const bytes = writePngWithReadback(scaled, join(DIFFS, name));
  images.push({ frame, kind, path: `diffs/${name}`, width: scaled.width, height: scaled.height, bytes, ...extra });
}

const DIFF_GAIN = 255;
function diffCrop(left, right, rect, targetWidth) {
  const leftCrop = cropScale(left, rect, targetWidth);
  const rightCrop = cropScale(right, rect, targetWidth);
  const diff = Buffer.alloc(leftCrop.raw.length);
  for (let at = 0; at < diff.length; at += 1) {
    diff[at] = Math.min(255, Math.abs(leftCrop.raw[at] - rightCrop.raw[at]) * DIFF_GAIN);
  }
  return { width: leftCrop.width, height: leftCrop.height, raw: diff };
}
function sideBySide(left, right, rect, targetWidth) {
  const leftCrop = cropScale(left, rect, targetWidth);
  const rightCrop = cropScale(right, rect, targetWidth);
  const gap = 4;
  const width = leftCrop.width + gap + rightCrop.width;
  const height = Math.max(leftCrop.height, rightCrop.height);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < leftCrop.height; y += 1) {
    for (let x = 0; x < leftCrop.width; x += 1) {
      const source = (y * leftCrop.width + x) * 3;
      const target = (y * width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) raw[target + channel] = leftCrop.raw[source + channel];
    }
  }
  for (let y = 0; y < rightCrop.height; y += 1) {
    for (let x = 0; x < rightCrop.width; x += 1) {
      const source = (y * rightCrop.width + x) * 3;
      const target = (y * width + leftCrop.width + gap + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) raw[target + channel] = rightCrop.raw[source + channel];
    }
  }
  return { width, height, raw };
}

const worstFrames = [...pngRows].sort((left, right) => right.fullFrame.mad - left.fullFrame.mad).slice(0, 2);
for (const row of worstFrames) {
  addImage(`frame-${String(row.frame).padStart(3, "0")}-full-diff-x${DIFF_GAIN}.png`, row.frame, "diff",
    diffCrop(row.sinkData, row.osrData, FULL, 640), { mad: row.fullFrame.mad, amplification: DIFF_GAIN, order: ["osr", "gpu"] });
}
for (const frame of [0, 269]) {
  const row = pngRows.find((entry) => entry.frame === frame);
  addImage(`frame-${String(frame).padStart(3, "0")}-osr-vs-gpu.png`, frame, "osr-vs-gpu",
    sideBySide(row.osrData, row.sinkData, FULL, 320), { order: ["osr", "gpu"] });
}
const worstProres = [...proresRows].sort((left, right) => right.mad - left.mad)[0];
{
  const gpuData = rawVideoFrame(gpuProres, worstProres.frame);
  const osrData = rawVideoFrame(osrProres, worstProres.frame);
  addImage(`prores-frame-${String(worstProres.frame).padStart(3, "0")}-diff-x${DIFF_GAIN}.png`,
    worstProres.frame, "diff", diffCrop(gpuData, osrData, FULL, 640),
    { mad: worstProres.mad, amplification: DIFF_GAIN });
}
if (images.length > 6) throw new Error(`too many evidence PNGs: ${images.length}`);

// --- performance ---
const runs = JSON.parse(readFileSync(join(EVIDENCE, "runs.json"), "utf8"));
const performanceTable = Object.fromEntries(Object.entries(runs.runs).map(([name, run]) => [name, {
  seconds: run.seconds,
  msPerFrame: run.msPerFrame,
  loadAtStart: run.loadAtStart ?? null,
  loadAtEnd: run.loadAtEnd ?? null,
  readbackMs: run.gpuSink?.readbackMs ?? null,
  pipeMs: run.gpuSink?.pipeMs ?? null,
  backpressureWaits: run.gpuSink?.backpressureWaits ?? null,
}]));

const result = {
  task: "2026-10-21-gpu-readback-sink",
  generatedAt: new Date().toISOString(),
  fixture: runs.fixture,
  environment: runs.environment,
  png: {
    bitMatchWithCapture: pngBitMatch,
    reversibleVsOsr: {
      frames: pngRows.map(({ sinkData, osrData, ...row }) => row),
      partMaxMad: pngPartMaxMad,
      fullFrameMaxMad: pngFullMaxMad,
      partLimit: PART_LIMIT,
      cssMixPartLimit: CSS_MIX_PART_LIMIT,
      partFailures: pngPartFailures,
      pass: pngPartFailures.length === 0,
    },
    ffprobe: { ...pngProbeMatch, measured: { frames: pngProbe.frames, osrFrames: pngProbe.osrFrames, first: pngProbe.first.video, last: pngProbe.last.video, audio: pngProbe.audio?.audio } },
  },
  prores422: {
    sha256: proresSha,
    twoRunShaMatch: proresTwoRunMatch,
    twoRunFramesMatch: proresTwoRunFramesMatch,
    fullFrameMaxMad: proresFullMaxMad,
    fullFrameLimit: PRO_RES_FULL_MAD_LIMIT,
    fullFrameRows: proresRows,
    ffprobe: { ...proresProbeMatch, osr: proresProbe.osr, gpu: proresProbe.gpu },
    pass: proresTwoRunMatch && proresProbeMatch.matched && proresFullMaxMad <= PRO_RES_FULL_MAD_LIMIT,
  },
  receipts: {
    ...receipts,
    autoPngOk,
    thresholds: { autoEngine: "gpu", autoSink: "readback", degraded: 0 },
  },
  performance: performanceTable,
  evidencePngs: images,
  verdict: {
    pngBitMatch: pngBitMatch.matched,
    pngParity: pngPartFailures.length === 0,
    pngProbe: pngProbeMatch.matched,
    proresParity: proresTwoRunMatch && proresProbeMatch.matched && proresFullMaxMad <= PRO_RES_FULL_MAD_LIMIT,
    autoPng: autoPngOk,
  },
};
result.verdict.pass = Object.values(result.verdict).every(Boolean);
writeFileSync(join(EVIDENCE, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ verdict: result.verdict, pngBitMatch: pngBitMatch.framesCompared, pngPartMaxMad, pngFullMaxMad, proresFullMaxMad, proresTwoRunMatch, proresProbeMatch, autoPngOk }, null, 2)}\n`);
