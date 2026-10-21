// 測定: ② の capture PNG（baked 構成）vs ① の OSR PNG（13 コマ）と、GPU 2 走の mp4 SHA。
//
//   node scripts/compare.mjs
//
// 入力:
//   gpu-raw/frames/frame-<n>.png            (④ capture。0 始まり)
//   fixture-work/exports/osr-frames/frame-<n+1>.png (① --codec png。1 始まり)
//   fixture-work/exports/auto-1.mp4 / auto-2.mp4
//   receipts/R1.json / R2.json / R3.json
// 出力: compare.json / diffs/*.png（2 枚まで・各 100 KB 以下・原寸クロップ）
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPTURE_FRAMES, COMPONENTS, SWEEP, WIDTH, HEIGHT, FRAMES,
  activeAt, expectedSweepX, regionOf, sentinelRect,
} from "./shared/layout.mjs";
import {
  countColor, decodePng, differenceImage, encodePng, findBandStart, pixelAt, rgbMad, sameRgb,
} from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work");
const EVIDENCE = ROOT;
const DIFFS = join(EVIDENCE, "diffs");
const RAW_GPU = join(EVIDENCE, "gpu-raw", "frames");
const RAW_OSR = join(PROJECT, "exports", "osr-frames");
// 差分局所は 2 枚まで（契約 §3）。この票で描き方が変わった 2 部品（station 5 では焼いていた
// css3d-static / css3d-nested）の 1 コマずつを残し、DOM 層でほぼ一致することを目で確かめられるようにする。
const DIFF_PLAN = [
  { id: "css3d-static", frame: 60 },
  { id: "css3d-nested", frame: 60 },
];

const CONTENT_COLORS = {
  "canvas-2d": [["teal", [15, 118, 110]], ["yellow", [253, 224, 71]]],
  "canvas-webgl": [["clear", [13, 31, 61]], ["triangle", [242, 140, 26]]],
};

const receipts = {
  R1: await readJson(join(EVIDENCE, "receipts", "R1.json")),
  R2: await readJson(join(EVIDENCE, "receipts", "R2.json")),
  R3: await readJson(join(EVIDENCE, "receipts", "R3.json")),
};
const bakedIds = (receipts.R2?.provenance?.bake ?? []).map((entry) => entry.overlayId);
// 契約が名指しする 2 件（backface と video-part）。実測がこれと違うときは compare.json に理由を残す。
const CONTRACT_BAKED_IDS = ["css3d-backface", "video-part"];
// この票で描き方が変わった 2 部品（Station 5 では焼いていた）。DOM 層で ≤0.3 を要求する。
const CHANGED_PARTS = ["css3d-static", "css3d-nested"];
const components = [...COMPONENTS, SWEEP].map((component) => ({
  ...component,
  region: regionOf(component),
  sentinel: { rect: sentinelRect(component), expected: hexToRgb(component.color) },
  baked: bakedIds.includes(component.id),
  frames: [],
}));

await rm(DIFFS, { recursive: true, force: true });
await mkdir(DIFFS, { recursive: true });
const raw = await compareRawFrames();
const diffs = await writeDiffs();
const encoded = await compareEncoded();
const speed = await speedRecord();
const result = {
  generatedAt: new Date().toISOString(),
  contract: {
    captureFrames: CAPTURE_FRAMES,
    expectedBakeOverlayIds: CONTRACT_BAKED_IDS,
    bakedRegionMadMax: 1.0,
    otherRegionMadMax: 0.3,
    changedPartsRegionMadMax: 0.3,
    gpuRunsShaEqual: true,
    diffPngMax: 2,
  },
  bakedOverlayIds: bakedIds,
  raw,
  diffs,
  encoded,
  speed,
  acceptance: acceptance(raw, encoded),
  paths: {
    gpuRaw: rel(RAW_GPU),
    osrRaw: rel(RAW_OSR),
    diffs: rel(DIFFS),
  },
};
await writeFile(join(EVIDENCE, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  bakedOverlayIds: result.bakedOverlayIds,
  acceptance: result.acceptance,
  baked: raw.summary.baked.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  others: raw.summary.others.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  gpuShaEqual: encoded.determinism.equal,
}, null, 1)}\n`);

async function compareRawFrames() {
  const perFrame = [];
  for (const frame of CAPTURE_FRAMES) {
    const gpuPath = join(RAW_GPU, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(gpuPath) || !existsSync(osrPath)) {
      perFrame.push({ frame, ok: false, reason: `${existsSync(gpuPath) ? "" : "gpu "}${existsSync(osrPath) ? "" : "osr"} frame missing` });
      continue;
    }
    const gpu = decodePng(gpuPath, WIDTH, HEIGHT);
    const osr = decodePng(osrPath, WIDTH, HEIGHT);
    const full = rgbMad(gpu, osr, { width: WIDTH, height: HEIGHT });
    const bakedRegions = components.filter((component) => component.baked).map((component) => component.region);
    const residual = rgbMadExcluding(gpu, osr, { width: WIDTH, height: HEIGHT, exclude: bakedRegions });
    perFrame.push({
      frame, ok: true,
      fullScreenMad: full.meanAbsoluteDelta,
      fullScreenMaxDelta: full.maximumChannelDelta,
      residualMadExcludingBaked: residual.meanAbsoluteDelta,
      residualRatioOver8: residual.ratioOver8,
    });
    for (const component of components) {
      const region = rgbMad(gpu, osr, { width: WIDTH, height: HEIGHT, region: component.region });
      const rect = component.sentinel.rect;
      const gpuCenter = pixelAt(gpu, rect.x + 6, rect.y + 6, WIDTH);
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
          gpu: gpuCenter,
          osr: osrCenter,
          gpuMatches: sameRgb(gpuCenter, component.sentinel.expected, 2),
          osrMatches: sameRgb(osrCenter, component.sentinel.expected, 2),
        },
        content: contentColors === null ? null : Object.fromEntries(contentColors.map(([name, color]) => [name, {
          gpu: countColor(gpu, { width: WIDTH, region: component.region, color, tolerance: 4 }),
          osr: countColor(osr, { width: WIDTH, region: component.region, color, tolerance: 4 }),
        }])),
      });
    }
  }
  for (const component of components) {
    const activeFrames = component.frames.filter((entry) => entry.active);
    component.summary = {
      activeFrameCount: activeFrames.length,
      maxRegionMad: maxOf(activeFrames.map((entry) => entry.regionMad)),
      maxRegionRatioOver8: maxOf(activeFrames.map((entry) => entry.regionRatioOver8)),
      sentinelFailures: activeFrames.filter((entry) => !entry.sentinel.gpuMatches || !entry.sentinel.osrMatches)
        .map((entry) => ({ frame: entry.frame, gpu: entry.sentinel.gpu, osr: entry.sentinel.osr })),
    };
  }
  const baked = components.filter((component) => component.baked);
  const others = components.filter((component) => !component.baked);
  const stale = CAPTURE_FRAMES.map((frame) => {
    const gpuPath = join(RAW_GPU, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(gpuPath) || !existsSync(osrPath)) return { frame, reason: "frame missing" };
    const options = { width: WIDTH, row: SWEEP.scanRow, color: hexToRgb(SWEEP.color), tolerance: 12 };
    const gpuX = findBandStart(decodePng(gpuPath, WIDTH, HEIGHT), options);
    const osrX = findBandStart(decodePng(osrPath, WIDTH, HEIGHT), options);
    const expectedX = expectedSweepX(frame);
    return {
      frame, expectedX: round(expectedX, 2), gpuX, osrX,
      gpuErrorPx: gpuX === null ? null : round(gpuX - expectedX, 2),
      osrErrorPx: osrX === null ? null : round(osrX - expectedX, 2),
      stale: gpuX !== null && Math.abs(gpuX - expectedX) > 12,
    };
  });
  return {
    perFrame,
    perComponent: components.map(({ frames, ...rest }) => rest),
    stale,
    summary: {
      comparedFrames: perFrame.filter((entry) => entry.ok).length,
      maxFullScreenMad: maxOf(perFrame.filter((entry) => entry.ok).map((entry) => entry.fullScreenMad)),
      maxResidualMadExcludingBaked: maxOf(perFrame.filter((entry) => entry.ok).map((entry) => entry.residualMadExcludingBaked)),
      baked: baked.map((component) => ({ id: component.id, ...component.summary })),
      others: others.map((component) => ({ id: component.id, ...component.summary })),
      staleFrames: stale.filter((entry) => entry.stale).map((entry) => entry.frame),
      maxGpuSweepErrorPx: maxOf(stale.map((entry) => entry.gpuErrorPx)),
    },
  };
}

async function writeDiffs() {
  const written = [];
  for (const entry of DIFF_PLAN) {
    const component = components.find((candidate) => candidate.id === entry.id);
    if (!component || !activeAt(component, entry.frame)) continue;
    const frame = entry.frame;
    const gpuPath = join(RAW_GPU, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(gpuPath) || !existsSync(osrPath)) continue;
    const gpu = decodePng(gpuPath, WIDTH, HEIGHT);
    const osr = decodePng(osrPath, WIDTH, HEIGHT);
    const full = differenceImage(gpu, osr, { width: WIDTH, height: HEIGHT });
    const crop = cropRgba(full, WIDTH, component.region);
    const outPath = join(DIFFS, `${entry.id}-frame-${String(frame).padStart(3, "0")}.png`);
    encodePng(crop, { width: component.region.width, height: component.region.height, outPath });
    // 行ストライド = 幅・読み戻し一致（PNG は可逆）。decodePng は実バイト数 = w*h*4 を assert する。
    const readback = decodePng(outPath, component.region.width, component.region.height);
    const equal = readback.length === crop.length && readback.equals(crop);
    if (!equal) throw new Error(`diff PNG readback mismatch: ${outPath}`);
    const bytes = (await stat(outPath)).size;
    if (bytes > 100 * 1024) throw new Error(`diff PNG is over 100 KB: ${outPath} (${bytes} bytes)`);
    written.push({ path: rel(outPath), bytes, frame, overlayId: entry.id, region: component.region, stride: component.region.width, readbackEqual: true });
  }
  if (written.length > 2) throw new Error(`too many diff PNGs: ${written.length}`);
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
  const first = join(PROJECT, "exports", "auto-1.mp4");
  const second = join(PROJECT, "exports", "auto-2.mp4");
  if (!existsSync(first) || !existsSync(second)) return { available: false };
  const firstHash = sha256File(first);
  const secondHash = sha256File(second);
  return {
    available: true,
    paths: { first: rel(first), second: rel(second) },
    bytes: { first: (await stat(first)).size, second: (await stat(second)).size },
    determinism: { equal: firstHash === secondHash, firstHash, secondHash },
  };
}

async function speedRecord() {
  const runs = await readJson(join(EVIDENCE, "runs.json"));
  const byId = Object.fromEntries((runs?.runs ?? []).map((run) => [run.id, run]));
  const perRun = (id) => {
    const run = byId[id];
    return run ? { durationSeconds: run.durationSeconds, msPerFrame: round((run.durationSeconds * 1000) / FRAMES, 1), load: run.load } : null;
  };
  return {
    frames: FRAMES,
    R1Osr: perRun("R1"),
    R2Auto: perRun("R2"),
    R3Auto: perRun("R3"),
    R4Capture: perRun("R4"),
    bakeMs: (receipts.R2?.provenance?.bake ?? []).map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, ms: entry.ms })),
    bakeMsTotal: (receipts.R2?.provenance?.bake ?? []).reduce((sum, entry) => sum + (entry.ms ?? 0), 0),
    // 契約 §3「所要（bake 段の ms）を Station 5-b R1 と並べる」。
    station5bR1: await station5bBaseline(),
  };
}

// Station 5-b（2026-10-21-part-bake-cache）の ① は bake 4 件（static / nested / backface / video）。
// この票の ② は同じ構成で bake 2 件なので、bake 段の ms を重ねて比べる（契約 §3）。
async function station5bBaseline() {
  const path = join(EVIDENCE, "..", "2026-10-21-part-bake-cache", "runs.json");
  const runs = await readJson(path);
  const run = (runs?.runs ?? []).find((entry) => entry.id === "R1");
  const bakes = run?.receipt?.bake ?? [];
  return {
    source: rel(path),
    label: run?.label ?? null,
    durationSeconds: run?.durationSeconds ?? null,
    bakeMs: bakes.map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, ms: entry.ms })),
    bakeMsTotal: bakes.reduce((sum, entry) => sum + (entry.ms ?? 0), 0),
  };
}

function acceptance(raw, encoded) {
  const bakedMax = maxOf(raw.summary.baked.flatMap((entry) => entry.maxRegionMad === null ? [] : [entry.maxRegionMad]));
  const othersMax = maxOf(raw.summary.others.flatMap((entry) => entry.maxRegionMad === null ? [] : [entry.maxRegionMad]));
  const actualIds = [...bakedIds].sort();
  const expectedIds = [...CONTRACT_BAKED_IDS].sort();
  const engine = receipts.R2?.provenance?.engine ?? null;
  return {
    engineIsGpu: engine === "gpu",
    noGpuForced: receipts.R2?.gpu_forced !== true,
    degradedAfterBake: receipts.R2?.provenance?.gpu?.gpu?.eligibility?.filter((entry) => entry.classification === "degraded").length ?? null,
    bakedRegionMadMax: bakedMax,
    bakedRegionMadUnder1: bakedMax !== null && bakedMax <= 1.0,
    otherRegionMadMax: othersMax,
    otherRegionMadUnder03: othersMax !== null && othersMax <= 0.3,
    changedPartsRegionMadMax: maxOf(raw.summary.others
      .filter((entry) => CHANGED_PARTS.includes(entry.id))
      .flatMap((entry) => entry.maxRegionMad === null ? [] : [entry.maxRegionMad])),
    changedPartsUnder03: raw.summary.others
      .filter((entry) => CHANGED_PARTS.includes(entry.id))
      .every((entry) => typeof entry.maxRegionMad === "number" && entry.maxRegionMad <= 0.3),
    gpuRunsShaEqual: encoded.available ? encoded.determinism.equal : null,
    bakeOverlayIdsActual: actualIds,
    bakeOverlayIdsContract: expectedIds,
    bakeOverlayCountMatchesContract: JSON.stringify(actualIds) === JSON.stringify(expectedIds),
    sentinelFailures: raw.summary.baked.concat(raw.summary.others).reduce((sum, entry) => sum + entry.sentinelFailures.length, 0),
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
  return filtered.length ? round(Math.max(...filtered), 4) : null;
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
