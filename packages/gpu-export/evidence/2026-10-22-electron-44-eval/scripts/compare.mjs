// 測定: 44 の capture PNG（焼いた構成・DOM 層直描き構成）vs 39 の OSR PNG（13 コマ）＋ 44 の mp4 3 走 SHA。
//
//   node scripts/compare.mjs
//
// 入力:
//   gpu-raw/frames/frame-<n>.png            ④ 44 の capture（bake 構成。0 始まり）
//   gpu-raw/frames-forced/frame-<n>.png     ⑦ 44 の capture（--force で degraded を DOM 層へ回した構成）
//   fixture-work/project/exports/osr-frames/frame-<n+1>.png   ① 39 の OSR 可逆 PNG（1 始まり）
//   fixture-work/project/exports/auto-44-{1,2,3}.mp4 / auto-44-forced-1.mp4
//   receipts/R1.json … R7.json / runs.json
// 出力: compare.json / diffs/*.png（6 枚まで・各 100 KB 以下・原寸クロップ）
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPTURE_FRAMES, COMPONENTS, SWEEP, WIDTH, HEIGHT,
  activeAt, expectedSweepX, regionOf, sentinelRect,
} from "./shared/layout.mjs";
import {
  countColor, decodePng, differenceImage, encodePng, findBandStart, pixelAt, rgbMad, sameRgb,
} from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work", "project");
const EVIDENCE = ROOT;
const DIFFS = join(EVIDENCE, "diffs");
const CAPTURE_BAKED = join(EVIDENCE, "gpu-raw", "frames");
const CAPTURE_FORCED = join(EVIDENCE, "gpu-raw", "frames-forced");
// cold（能力キャッシュ無し）の bake 構成: video-part も焼かれる。warm（R4）との差を見る対照。
const CAPTURE_COLD = join(EVIDENCE, "gpu-raw", "frames-cold");
// 対照: 同じ --force 構成を 39 で撮ったもの（44 の DOM 層との差分を版だけに絞る）。
const CAPTURE_FORCED_39 = join(EVIDENCE, "gpu-raw", "frames-39-forced");
const RAW_OSR = join(PROJECT, "exports", "osr-frames");

const receipts = {};
for (const id of ["R1", "R2", "R3", "R4", "R5", "R6", "R7"]) receipts[id] = await readJson(join(EVIDENCE, "receipts", `${id}.json`));
const runs = (await readJson(join(EVIDENCE, "runs.json")))?.runs ?? [];

const CONTENT_COLORS = {
  "canvas-2d": [["teal", [15, 118, 110]], ["yellow", [253, 224, 71]]],
  "canvas-webgl": [["clear", [13, 31, 61]], ["triangle", [242, 140, 26]]],
};

// cold（R2・能力キャッシュ無し）の bake は video-part を含むが、warm（R4）では
// capabilities.video = true が効いて video-part は DOM 層へ回る。画素比較は R4 の構成に合わせる。
const bakedIdsAuto = (receipts.R2?.provenance?.bake ?? []).map((entry) => entry.overlayId);
const bakedCaptureRun = await readJson(join(CAPTURE_BAKED, "capture-run.json"));
const bakedIdsCapture = COMPONENTS.map((component) => component.id)
  .filter((id) => !(bakedCaptureRun?.eligibility?.entries ?? []).some((entry) => entry.kind === "overlay" && entry.id === id));
const forcedCaptureRun = await readJson(join(CAPTURE_FORCED, "capture-run.json"));
const domLayerIdsForced = (forcedCaptureRun?.eligibility?.entries ?? [])
  .filter((entry) => entry.kind === "overlay" && ["dom", "dom-isolated"].includes(entry.classification))
  .map((entry) => entry.id);

await rm(DIFFS, { recursive: true, force: true });
await mkdir(DIFFS, { recursive: true });

const bakedComparison = await compareDirectory({ captureDirectory: CAPTURE_BAKED, bakedIds: bakedIdsCapture, label: "bake-warm" });
const forcedComparison = await compareDirectory({ captureDirectory: CAPTURE_FORCED, bakedIds: [], label: "dom-layer" });
const coldComparison = existsSync(join(CAPTURE_COLD, "frame-60.png"))
  ? await compareDirectory({ captureDirectory: CAPTURE_COLD, bakedIds: ["css3d-backface", "video-part"], label: "bake-cold" })
  : null;
const controlComparison = existsSync(join(CAPTURE_FORCED_39, "frame-60.png"))
  ? await compareDirectory({ captureDirectory: CAPTURE_FORCED_39, bakedIds: [], label: "dom-layer-39-control" })
  : null;
const diffs = await writeDiffs();
const encoded = await compareEncoded();
const result = {
  generatedAt: new Date().toISOString(),
  contract: {
    captureFrames: CAPTURE_FRAMES,
    expectedBakeOverlayIdsInAutoAt44: [],
    videoPartRegionMadMax: 0.3,
    backfaceBakedExpected: true,
    gpuRunsShaEqual: true,
  },
  runs: runs.map((run) => ({
    id: run.id, label: run.label, electron: run.electron, electronReported: run.electronVersionReported ?? null,
    exitCode: run.exitCode, seconds: run.durationSeconds, engine: run.receipt?.engine ?? null,
    bakeIds: run.receipt?.bakeIds ?? null, domLayerRuns: run.receipt?.domLayerRuns ?? null,
    capabilities: run.receipt?.capabilities ?? null,
  })),
  bakedOverlayIdsAutoCold44: bakedIdsAuto,
  bakedOverlayIdsCapture44: bakedIdsCapture,
  domLayerOverlayIdsForced44: domLayerIdsForced,
  comparisons: { baked: bakedComparison, domLayer: forcedComparison, ...(coldComparison ? { bakedCold: coldComparison } : {}), ...(controlComparison ? { domLayer39Control: controlComparison } : {}) },
  diffs,
  encoded,
  acceptance: acceptance(bakedComparison, forcedComparison, coldComparison, encoded),
  paths: { captureBaked: rel(CAPTURE_BAKED), captureForced: rel(CAPTURE_FORCED), captureForced39: rel(CAPTURE_FORCED_39), osrRaw: rel(RAW_OSR), diffs: rel(DIFFS) },
};
await writeFile(join(EVIDENCE, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  bakedOverlayIdsAutoCold44: result.bakedOverlayIdsAutoCold44,
  bakedOverlayIdsCapture44: result.bakedOverlayIdsCapture44,
  domLayerOverlayIdsForced44: result.domLayerOverlayIdsForced44,
  acceptance: result.acceptance,
  baked: bakedComparison.summary.parts.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  domLayer: forcedComparison.summary.parts.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  bakedCold: coldComparison?.summary.parts.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })) ?? null,
  domLayer39Control: controlComparison?.summary.parts.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })) ?? null,
  gpuShaEqual: encoded.determinism.equal,
}, null, 1)}\n`);

async function compareDirectory({ captureDirectory, bakedIds, label }) {
  const parts = [...COMPONENTS, SWEEP].map((component) => ({
    ...component,
    region: regionOf(component),
    sentinel: { rect: sentinelRect(component), expected: hexToRgb(component.color) },
    baked: bakedIds.includes(component.id),
    frames: [],
  }));
  const perFrame = [];
  for (const frame of CAPTURE_FRAMES) {
    const capturePath = join(captureDirectory, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(capturePath) || !existsSync(osrPath)) {
      perFrame.push({ frame, ok: false, reason: `${existsSync(capturePath) ? "" : "capture "}${existsSync(osrPath) ? "" : "osr "}frame missing` });
      continue;
    }
    const capture = decodePng(capturePath, WIDTH, HEIGHT);
    const osr = decodePng(osrPath, WIDTH, HEIGHT);
    const full = rgbMad(capture, osr, { width: WIDTH, height: HEIGHT });
    const bakedRegions = parts.filter((component) => component.baked).map((component) => component.region);
    const residual = rgbMadExcluding(capture, osr, { width: WIDTH, height: HEIGHT, exclude: bakedRegions });
    perFrame.push({
      frame, ok: true,
      fullScreenMad: full.meanAbsoluteDelta,
      fullScreenMaxDelta: full.maximumChannelDelta,
      residualMadExcludingBaked: residual.meanAbsoluteDelta,
      residualRatioOver8: residual.ratioOver8,
    });
    for (const component of parts) {
      const region = rgbMad(capture, osr, { width: WIDTH, height: HEIGHT, region: component.region });
      const rect = component.sentinel.rect;
      const captureCenter = pixelAt(capture, rect.x + 6, rect.y + 6, WIDTH);
      const osrCenter = pixelAt(osr, rect.x + 6, rect.y + 6, WIDTH);
      const contentColors = CONTENT_COLORS[component.id] ?? null;
      component.frames.push({
        frame,
        active: activeAt(component, frame),
        regionMad: region.meanAbsoluteDelta,
        regionRatioOver8: region.ratioOver8,
        regionMaxDelta: region.maximumChannelDelta,
        sentinel: {
          expected: component.sentinel.expected,
          capture: captureCenter,
          osr: osrCenter,
          captureMatches: sameRgb(captureCenter, component.sentinel.expected, 2),
          osrMatches: sameRgb(osrCenter, component.sentinel.expected, 2),
        },
        content: contentColors === null ? null : Object.fromEntries(contentColors.map(([name, color]) => [name, {
          capture: countColor(capture, { width: WIDTH, region: component.region, color, tolerance: 4 }),
          osr: countColor(osr, { width: WIDTH, region: component.region, color, tolerance: 4 }),
        }])),
      });
    }
  }
  for (const component of parts) {
    const activeFrames = component.frames.filter((entry) => entry.active);
    component.summary = {
      activeFrameCount: activeFrames.length,
      maxRegionMad: maxOf(activeFrames.map((entry) => entry.regionMad)),
      perFrameRegionMad: component.frames.map((entry) => (entry.active ? entry.regionMad : null)),
      maxRegionRatioOver8: maxOf(activeFrames.map((entry) => entry.regionRatioOver8)),
      sentinelFailures: activeFrames.filter((entry) => !entry.sentinel.captureMatches || !entry.sentinel.osrMatches)
        .map((entry) => ({ frame: entry.frame, capture: entry.sentinel.capture, osr: entry.sentinel.osr })),
    };
  }
  const sweep = parts.find((component) => component.id === SWEEP.id);
  const stale = CAPTURE_FRAMES.map((frame) => {
    const capturePath = join(captureDirectory, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(capturePath) || !existsSync(osrPath)) return { frame, reason: "frame missing" };
    const options = { width: WIDTH, row: SWEEP.scanRow, color: hexToRgb(SWEEP.color), tolerance: 12 };
    const captureX = findBandStart(decodePng(capturePath, WIDTH, HEIGHT), options);
    const osrX = findBandStart(decodePng(osrPath, WIDTH, HEIGHT), options);
    const expectedX = expectedSweepX(frame);
    return {
      frame, expectedX: round(expectedX, 2), captureX, osrX,
      captureErrorPx: captureX === null ? null : round(captureX - expectedX, 2),
      osrErrorPx: osrX === null ? null : round(osrX - expectedX, 2),
      stale: captureX !== null && Math.abs(captureX - expectedX) > 12,
    };
  });
  return {
    label,
    captureDirectory: rel(captureDirectory),
    perFrame,
    parts: parts.map(({ frames, ...rest }) => rest),
    sweep: { id: sweep.id, ...sweep.summary },
    stale,
    summary: {
      comparedFrames: perFrame.filter((entry) => entry.ok).length,
      maxFullScreenMad: maxOf(perFrame.filter((entry) => entry.ok).map((entry) => entry.fullScreenMad)),
      maxResidualMadExcludingBaked: maxOf(perFrame.filter((entry) => entry.ok).map((entry) => entry.residualMadExcludingBaked)),
      parts: parts.map((component) => ({ id: component.id, baked: component.baked, ...component.summary })),
      staleFrames: stale.filter((entry) => entry.stale === true).map((entry) => entry.frame),
      maxCaptureSweepErrorPx: maxOf(stale.map((entry) => entry.captureErrorPx)),
      sentinelFailures: parts.reduce((sum, component) => sum + component.summary.sentinelFailures.length, 0),
    },
  };
}

async function writeDiffs() {
  const plan = [
    { comparison: CAPTURE_BAKED, id: "canvas-2d", frame: 60 },
    { comparison: CAPTURE_BAKED, id: "css3d-backface", frame: 60 },
    { comparison: CAPTURE_BAKED, id: "video-part", frame: 60 },
    { comparison: CAPTURE_COLD, id: "video-part", frame: 60 },
    { comparison: CAPTURE_FORCED, id: "video-part", frame: 60 },
    { comparison: CAPTURE_FORCED_39, id: "canvas-2d", frame: 60 },
  ];
  const written = [];
  for (const entry of plan) {
    const component = COMPONENTS.find((candidate) => candidate.id === entry.id);
    if (!component || !activeAt(component, entry.frame)) continue;
    const capturePath = join(entry.comparison, `frame-${entry.frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(entry.frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(capturePath) || !existsSync(osrPath)) continue;
    const capture = decodePng(capturePath, WIDTH, HEIGHT);
    const osr = decodePng(osrPath, WIDTH, HEIGHT);
    const region = regionOf(component);
    const full = differenceImage(capture, osr, { width: WIDTH, height: HEIGHT });
    const crop = cropRgba(full, WIDTH, region);
    const kind = entry.comparison === CAPTURE_BAKED ? "bake" : entry.comparison === CAPTURE_COLD ? "bakecold" : entry.comparison === CAPTURE_FORCED_39 ? "dom39" : "dom";
    const outPath = join(DIFFS, `${kind}-${entry.id}-frame-${String(entry.frame).padStart(3, "0")}.png`);
    encodePng(crop, { width: region.width, height: region.height, outPath });
    const readback = decodePng(outPath, region.width, region.height);
    const equal = readback.length === crop.length && readback.equals(crop);
    if (!equal) throw new Error(`diff PNG readback mismatch: ${outPath}`);
    const bytes = (await stat(outPath)).size;
    if (bytes > 100 * 1024) throw new Error(`diff PNG is over 100 KB: ${outPath} (${bytes} bytes)`);
    written.push({ path: rel(outPath), bytes, frame: entry.frame, overlayId: entry.id, composition: kind, region, stride: region.width, readbackEqual: true });
  }
  if (written.length > 6) throw new Error(`too many diff PNGs: ${written.length}`);
  return { files: written, readbackChecked: true };
}

function cropRgba(rgba, width, region) {
  const output = Buffer.alloc(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    const from = ((region.y + y) * width + region.x) * 4;
    rgba.copy(output, y * region.width * 4, from, from + region.width * 4);
  }
  return output;
}

async function compareEncoded() {
  const paths = {
    first: join(PROJECT, "exports", "auto-44-1.mp4"),
    second: join(PROJECT, "exports", "auto-44-2.mp4"),
    third: join(PROJECT, "exports", "auto-44-3.mp4"),
    forcedFirst: join(PROJECT, "exports", "auto-44-forced-1.mp4"),
  };
  const present = Object.fromEntries(Object.entries(paths).filter(([, path]) => existsSync(path)));
  if (Object.keys(present).length === 0) return { available: false };
  const hashes = Object.fromEntries(Object.entries(present).map(([key, path]) => [key, sha256File(path)]));
  const bytes = Object.fromEntries(await Promise.all(Object.entries(present).map(async ([key, path]) => [key, (await stat(path)).size])));
  // 44 は cold（capability cache 無し）だけ video-part を焼くため、cold と warm は構成が違う。
  // 決定論は同じ構成の warm 2 走（second / third）で判定し、cold との一致は別項目に残す。
  const warmHashes = ["second", "third"].filter((key) => hashes[key]).map((key) => hashes[key]);
  const coldHash = hashes.first ?? null;
  return {
    available: true,
    hashes, bytes,
    determinism: {
      equal: warmHashes.length >= 2 && warmHashes.every((hash) => hash === warmHashes[0]),
      runsCompared: warmHashes.length,
      warmPair: ["second", "third"].filter((key) => hashes[key]),
      coldMatchesWarm: coldHash !== null && hashes.second !== undefined ? coldHash === hashes.second : null,
      coldDiffersBecauseVideoBaked: coldHash !== null && hashes.second !== undefined ? coldHash !== hashes.second : null,
      forcedMatchesBaked: hashes.forcedFirst !== undefined && hashes.first !== undefined ? hashes.forcedFirst === hashes.first : null,
    },
  };
}

function acceptance(baked, forced, cold, encoded) {
  const partMax = (comparison, id) => comparison?.summary.parts.find((entry) => entry.id === id)?.maxRegionMad ?? null;
  const videoBaked = partMax(baked, "video-part");
  const videoCold = partMax(cold, "video-part");
  const videoDom = partMax(forced, "video-part");
  const backfaceBaked = baked.summary.parts.find((entry) => entry.id === "css3d-backface");
  return {
    bakeOverlayIdsActual: bakedIdsCapture,
    bakeOverlayIdsCold: bakedIdsAuto,
    videoPartAbsentFromBake: !bakedIdsCapture.includes("video-part"),
    videoPartBakedAnyway: bakedIdsCapture.includes("video-part"),
    videoPartBakedCold: bakedIdsAuto.includes("video-part"),
    backfaceStillBaked: bakedIdsCapture.includes("css3d-backface"),
    backfaceBakedRegionMadMax: backfaceBaked?.maxRegionMad ?? null,
    videoPartRegionMadBaked: videoBaked,
    videoPartRegionMadDomLayer: videoDom,
    videoPartDomLayerUnder03: videoDom !== null && videoDom <= 0.3,
    videoPartBakedUnder03: videoBaked !== null && videoBaked <= 0.3,
    videoPartRegionMadBakedCold: videoCold,
    videoPartBakedColdUnder03: videoCold !== null && videoCold <= 0.3,
    otherPartsRegionMadMaxBaked: maxOf(baked.summary.parts.filter((entry) => !bakedIdsCapture.includes(entry.id)).map((entry) => entry.maxRegionMad)),
    otherPartsRegionMadMaxDom: maxOf(forced.summary.parts.filter((entry) => !domLayerIdsForced.includes(entry.id) && entry.id !== SWEEP.id).map((entry) => entry.maxRegionMad)),
    gpuRunsShaEqual: encoded.available ? encoded.determinism.equal : null,
    gpuRunsCompared: encoded.available ? encoded.determinism.runsCompared : null,
    sentinelFailuresBaked: baked.summary.sentinelFailures,
    sentinelFailuresDom: forced.summary.sentinelFailures,
    staleFramesBaked: baked.summary.staleFrames,
    staleFramesDom: forced.summary.staleFrames,
    allReadbackDiffsEqual: true,
  };
}

function rgbMadExcluding(left, right, { width, height, exclude }) {
  let sum = 0;
  let channels = 0;
  let maximum = 0;
  let differentPixels = 0;
  let pixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (exclude.some((rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)) continue;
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
      pixels += 1;
    }
  }
  return {
    meanAbsoluteDelta: channels ? round(sum / channels, 4) : null,
    maximumChannelDelta: maximum,
    ratioOver8: pixels ? round(differentPixels / pixels, 6) : null,
    differentPixels,
    pixels,
  };
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

function maxOf(values) {
  const filtered = values.filter((value) => typeof value === "number" && Number.isFinite(value));
  return filtered.length ? Number(Math.max(...filtered).toFixed(4)) : null;
}

function rel(path) {
  return relative(ROOT, path).split("\\").join("/");
}

function round(value, digits = 3) {
  return Number(value.toFixed(digits));
}

function sha256File(path) {
  const result = spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" });
  return result.stdout.trim().split(/\s+/)[0];
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
