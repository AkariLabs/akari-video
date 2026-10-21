// 測定: ④ capture PNG（② と同じ構成）vs ① OSR PNG（13 コマ）と、② / ③ の mp4 SHA。
// A は焼き（② receipt の provenance.bake）、B / C は DOM 層で描かれたことを receipts と
// 画素（矩形 MAD・裏漏れ）で確かめる。
//
//   node scripts/compare.mjs
//
// 入力: gpu-raw/frames/frame-<n>.png（0 起点）/ fixture-work/exports/osr-frames/frame-<n+1>.png /
//       fixture-work/exports/auto-1.mp4 / auto-2.mp4 / receipts/R2.json / R3.json
// 出力: compare.json / diffs/*.png（B / C の最大コマ・各 100 KB 以下）
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BAND, CAPTURE_FRAMES, CARDS, COLORS, FPS, FRAMES, HEIGHT, ROTATION_FRAMES, WIDTH,
  angleAtFrame, cardRegion, expectedMarkerX, phaseOfFrame,
} from "./shared/layout.mjs";
import {
  countColor, cropRegion, decodePng, differenceImage, encodePng, findBandStart, rgbMad, round,
} from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work");
const OSR = join(PROJECT, "exports", "osr-frames");
const BAKE_RAW = join(ROOT, "bake-raw", "frames");
const GPU = join(ROOT, "gpu-raw", "frames");
const DIFFS = join(ROOT, "diffs");
const THRESHOLD = 0.3;
const CARD_AREA = 480 * 300;

const receipts = {
  R2: await readJson(join(ROOT, "receipts", "R2.json")),
  R3: await readJson(join(ROOT, "receipts", "R3.json")),
};
const bakeIds = (receipts.R2?.provenance?.bake ?? []).map((entry) => entry.overlayId);
const cache = new Map();
const outputs = {
  auto1: await fileRecord(join(PROJECT, "exports", "auto-1.mp4")),
  auto2: await fileRecord(join(PROJECT, "exports", "auto-2.mp4")),
};

await rm(DIFFS, { recursive: true, force: true });
await mkdir(DIFFS, { recursive: true });
await decodeBake();

const result = {
  generatedAt: new Date().toISOString(),
  contract: {
    captureFrames: CAPTURE_FRAMES,
    expectedBakeOverlayIds: ["a"],
    domOverlayIds: ["b", "c"],
    flippedRegionMadMax: THRESHOLD,
    backLeakMaxFrames: 0,
    gpuRunsShaEqual: true,
  },
  environment: {
    width: WIDTH, height: HEIGHT, fps: FPS, frames: FRAMES,
    rotationFrames: ROTATION_FRAMES, rotationSeconds: ROTATION_FRAMES / FPS,
  },
  receipts: {
    R2: receiptSummary(receipts.R2),
    R3: receiptSummary(receipts.R3),
  },
  bakedOverlayIds: bakeIds,
  direct: await compareDirect(),
  bake: await compareBake(),
  stale: await measureStale(),
  runs: { auto1: outputs.auto1, auto2: outputs.auto2, shaEqual: outputs.auto1.sha256 === outputs.auto2.sha256 },
  diffs: [],
  verdicts: null,
};
result.diffs = await writeDiffs(result);
result.verdicts = buildVerdicts(result);
await writeFile(join(ROOT, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
printSummary(result);

async function decodeBake() {
  await rm(BAKE_RAW, { recursive: true, force: true });
  await mkdir(BAKE_RAW, { recursive: true });
  const decoded = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-i", join(PROJECT, "exports", "auto-1.mp4"),
    "-vsync", "0", join(BAKE_RAW, "frame-%05d.png"),
  ], { encoding: "utf8", timeout: 120_000 });
  if (decoded.status !== 0) throw new Error(`decode auto-1.mp4 failed: ${decoded.stderr}`);
}

function framePath(method, frame) {
  if (method === "osr") return join(OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
  if (method === "bake") return join(BAKE_RAW, `frame-${String(frame + 1).padStart(5, "0")}.png`);
  return join(GPU, `frame-${frame}.png`);
}

function decode(method, frame) {
  const key = `${method}:${frame}`;
  if (!cache.has(key)) cache.set(key, decodePng(framePath(method, frame), WIDTH, HEIGHT));
  return cache.get(key);
}

function faceOf(rgba, region) {
  const frontPixels = countColor(rgba, { width: WIDTH, region, color: COLORS.front, tolerance: 24 });
  const backPixels = countColor(rgba, { width: WIDTH, region, color: COLORS.back, tolerance: 24 });
  let face = "neither";
  if (frontPixels > CARD_AREA * 0.2 && backPixels > CARD_AREA * 0.2) face = "both";
  else if (frontPixels > CARD_AREA * 0.2) face = "front";
  else if (backPixels > CARD_AREA * 0.2) face = "back";
  return { face, frontPixels, backPixels, totalPixels: CARD_AREA };
}

async function compareDirect() {
  const perCard = {};
  for (const card of CARDS) {
    const region = cardRegion(card.id);
    const rows = [];
    for (const frame of CAPTURE_FRAMES) {
      const osr = decode("osr", frame);
      const gpu = decode("gpu", frame);
      const mad = rgbMad(gpu, osr, { width: WIDTH, height: HEIGHT, region });
      const gpuFace = faceOf(gpu, region);
      const osrFace = faceOf(osr, region);
      const phase = phaseOfFrame(frame);
      rows.push({
        frame,
        angle: round(angleAtFrame(frame), 2),
        phase,
        mad: mad.meanAbsoluteDelta,
        maximumChannelDelta: mad.maximumChannelDelta,
        gpuFace: gpuFace.face,
        osrFace: osrFace.face,
        gpuPixels: gpuFace,
        osrPixels: osrFace,
        backLeak: phase === "front" && gpuFace.backPixels > CARD_AREA * 0.005,
        frontLeak: phase === "back" && gpuFace.frontPixels > CARD_AREA * 0.005,
      });
    }
    perCard[card.id] = {
      region,
      frames: rows,
      maxMad: maxOf(rows.map((row) => row.mad)),
      meanMad: round(mean(rows.map((row) => row.mad)), 4),
      maxAtFrame: rows.reduce((best, row) => (row.mad > best.mad ? row : best), rows[0]),
      backLeakFrames: rows.filter((row) => row.backLeak).map((row) => row.frame),
      frontLeakFrames: rows.filter((row) => row.frontLeak).map((row) => row.frame),
      faceMismatchFrames: rows.filter((row) => row.gpuFace !== row.osrFace)
        .map((row) => ({ frame: row.frame, gpu: row.gpuFace, osr: row.osrFace })),
    };
  }
  return perCard;
}

async function compareBake() {
  const region = cardRegion("a");
  const rows = [];
  for (const frame of CAPTURE_FRAMES) {
    const osr = decode("osr", frame);
    const bake = decode("bake", frame);
    const mad = rgbMad(bake, osr, { width: WIDTH, height: HEIGHT, region });
    rows.push({
      frame,
      angle: round(angleAtFrame(frame), 2),
      mad: mad.meanAbsoluteDelta,
      maximumChannelDelta: mad.maximumChannelDelta,
      face: faceOf(bake, region).face,
      osrFace: faceOf(osr, region).face,
    });
  }
  return {
    region,
    frames: rows,
    maxMad: maxOf(rows.map((row) => row.mad)),
    meanMad: round(mean(rows.map((row) => row.mad)), 4),
    maxAtFrame: rows.reduce((best, row) => (row.mad > best.mad ? row : best), rows[0]),
  };
}

async function measureStale() {
  const rows = [];
  for (const frame of CAPTURE_FRAMES) {
    const expected = expectedMarkerX(frame);
    const entry = { frame, expected: round(expected, 2) };
    for (const method of ["osr", "gpu", "bake"]) {
      const rgba = decode(method, frame);
      const start = findBandStart(rgba, { width: WIDTH, row: BAND.row, color: COLORS.marker, tolerance: 12 });
      entry[method] = start;
      entry[`${method}ErrorPx`] = start === null ? null : round(start - expected, 2);
    }
    entry.stale = ["osr", "gpu", "bake"].some((method) => entry[method] !== null && Math.abs(entry[`${method}ErrorPx`]) > 16);
    rows.push(entry);
  }
  return {
    scanRow: BAND.row,
    markerColor: COLORS.marker,
    maxErrorPx: {
      osr: maxOf(rows.map((row) => Math.abs(row.osrErrorPx ?? 0))),
      gpu: maxOf(rows.map((row) => Math.abs(row.gpuErrorPx ?? 0))),
      bake: maxOf(rows.map((row) => Math.abs(row.bakeErrorPx ?? 0))),
    },
    staleFrames: rows.filter((row) => row.stale).map((row) => row.frame),
    frames: rows,
  };
}

async function writeDiffs(result) {
  const files = [];
  for (const [id, cardId] of [["b", "b"], ["c", "c"]]) {
    const entry = result.direct[cardId];
    const frame = entry.maxAtFrame.frame;
    const region = cardRegion(cardId);
    const gpu = cropRegion(decode("gpu", frame), WIDTH, region);
    const osr = cropRegion(decode("osr", frame), WIDTH, region);
    const diff = differenceImage(gpu, osr, { width: region.width, height: region.height, gain: 4 });
    const outPath = join(DIFFS, `${id}-frame-${String(frame).padStart(3, "0")}.png`);
    encodePng(diff, { width: region.width, height: region.height, outPath });
    const info = await stat(outPath);
    if (info.size > 100 * 1024) throw new Error(`diff PNG exceeds 100 KB: ${outPath} (${info.size} B)`);
    files.push({
      file: `diffs/${id}-frame-${String(frame).padStart(3, "0")}.png`,
      card: cardId, frame, bytes: info.size, gain: 4,
      mad: entry.frames.find((row) => row.frame === frame)?.mad ?? null,
    });
  }
  return files;
}

function buildVerdicts(result) {
  const b = result.direct.b;
  const c = result.direct.c;
  const before = new Map((receipts.R2?.provenance?.gpu?.eligibilityBeforeBake ?? [])
    .map((entry) => [entry.id, entry]));
  const verdicts = {
    bakeOnlyA: JSON.stringify(result.bakedOverlayIds) === JSON.stringify(["a"]),
    bDom: before.get("b")?.classification === "dom" && before.get("b")?.flipCard?.cards === 1,
    cDom: before.get("c")?.classification === "dom",
    bMad: b.maxMad <= THRESHOLD,
    cMad: c.maxMad <= THRESHOLD,
    bBackLeakZero: b.backLeakFrames.length === 0,
    cBackLeakZero: c.backLeakFrames.length === 0,
    aBakeMad: result.bake.maxMad,
    gpuRunsShaEqual: result.runs.shaEqual,
    staleZero: result.stale.staleFrames.length === 0,
  };
  verdicts.pass = verdicts.bakeOnlyA && verdicts.bDom && verdicts.cDom
    && verdicts.bMad && verdicts.cMad && verdicts.bBackLeakZero && verdicts.cBackLeakZero
    && verdicts.gpuRunsShaEqual && verdicts.staleZero;
  return verdicts;
}

function receiptSummary(state) {
  if (!state) return null;
  const gpu = state.provenance?.gpu ?? null;
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    verify: state.verify?.verdict ?? null,
    bake: (state.provenance?.bake ?? []).map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, bytes: entry.bytes, sha256: entry.sha256 })),
    eligibilityBeforeBake: (gpu?.eligibilityBeforeBake ?? []).map((entry) => ({
      id: entry.id, classification: entry.classification, reason: entry.reason,
      conditions: entry.conditions ?? null, flipCard: entry.flipCard ?? null,
    })),
    eligibilityAfterBake: (gpu?.gpu?.eligibility ?? []).map((entry) => ({ id: entry.id, classification: entry.classification, reason: entry.reason })),
  };
}

function printSummary(result) {
  const v = result.verdicts;
  process.stdout.write(`${JSON.stringify({
    bake: result.bakedOverlayIds,
    bMaxMad: result.direct.b.maxMad,
    cMaxMad: result.direct.c.maxMad,
    bBackLeak: result.direct.b.backLeakFrames.length,
    cBackLeak: result.direct.c.backLeakFrames.length,
    aBakeMaxMad: result.bake.maxMad,
    shaEqual: v.gpuRunsShaEqual,
    stale: result.stale.staleFrames.length,
    diffPngs: result.diffs.length,
  }, null, 2)}\n`);
}

async function fileRecord(path) {
  const label = rel(path);
  if (!existsSync(path)) return { path: label, missing: true };
  const info = await stat(path);
  return { path: label, bytes: info.size, sha256: spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0] };
}

function rel(path) {
  return path.startsWith(`${ROOT}/`) ? path.slice(ROOT.length + 1) : path;
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}

function maxOf(values) {
  return values.length === 0 ? null : round(Math.max(...values), 4);
}

function mean(values) {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}
