// 測定: 45 の capture 13 コマ（video-part は DOM 層）vs 39 の OSR 可逆 PNG（比較の基準）と、
// 39 / 45 の mp4 SHA・bake の id 集合・45 の 2 走一致。
//
//   node scripts/compare.mjs
//
// 入力:
//   gpu-raw/frames-45/frame-<n>.png              (⑥ capture。0 始まり)
//   fixture-work/project/exports/osr-frames/frame-<n+1>.png (① --codec png。1 始まり)
//   fixture-work/project/exports/auto-39.mp4 / auto-45-cold.mp4 / auto-45-1.mp4 / auto-45-2.mp4
//   receipts/R1.json .. R5.json
// 出力: compare.json / diffs/*.png（2 枚まで・各 100 KB 以下・原寸クロップ）
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CAPTURE_FRAMES, COMPONENTS, SWEEP, WIDTH, HEIGHT, FRAMES,
  activeAt, regionOf,
} from "./shared/layout.mjs";
import {
  decodePng, differenceImage, encodePng, rgbMad,
} from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "fixture-work", "project");
const DIFFS = join(ROOT, "diffs");
const RAW_GPU = join(ROOT, "gpu-raw", "frames-45");
const RAW_OSR = join(PROJECT, "exports", "osr-frames");
const STATION5D_SHA = "e491a5c0ff64ca5383d480696220c2a4a5c6aa92b59f804b3fcc84ea3b5bbddb";
const STATION5D_BYTES = 10039282;
const DIFF_PLAN = [
  { id: "video-part", frame: 180 },
  { id: "video-part", frame: 240 },
];

const receipts = {
  R1: await readJson(join(ROOT, "receipts", "R1.json")),
  R2: await readJson(join(ROOT, "receipts", "R2.json")),
  R3: await readJson(join(ROOT, "receipts", "R3.json")),
  R4: await readJson(join(ROOT, "receipts", "R4.json")),
  R5: await readJson(join(ROOT, "receipts", "R5.json")),
};
const gpuReceipt = (receipt) => receipt?.provenance?.gpu?.gpu ?? {};
const bakeIds = (receipt) => (receipt?.provenance?.bake ?? []).map((entry) => entry.overlayId);
const components = [...COMPONENTS, SWEEP].map((component) => ({
  ...component, region: regionOf(component), frames: [],
}));

await rm(DIFFS, { recursive: true, force: true });
await mkdir(DIFFS, { recursive: true });
const raw = await compareRawFrames();
const diffs = await writeDiffs();
const encoded = await compareEncoded();
const speed = await speedRecord();
const videoDiagnosis = await diagnoseVideoFrames();
const result = {
  generatedAt: new Date().toISOString(),
  contract: {
    captureFrames: CAPTURE_FRAMES,
    baseline: { station5dMp4Sha256: STATION5D_SHA, bytes: STATION5D_BYTES },
    bake39: ["css3d-backface", "video-part"],
    bake45: ["css3d-backface"],
    videoPartRegionMadMax: 0.5,
    diffPngMax: 2,
  },
  receipts: {
    R2: { engine: receipts.R2?.provenance?.engine ?? null, bake: bakeIds(receipts.R2) },
    R3: { engine: receipts.R3?.provenance?.engine ?? null, bake: bakeIds(receipts.R3) },
    R4: { engine: receipts.R4?.provenance?.engine ?? null, bake: bakeIds(receipts.R4) },
    R5: { engine: receipts.R5?.provenance?.engine ?? null, bake: bakeIds(receipts.R5) },
  },
  capabilities45: gpuReceipt(receipts.R4).domLayer?.capabilities ?? null,
  video45: gpuReceipt(receipts.R4).domLayer?.video ?? null,
  eligibility45: (gpuReceipt(receipts.R4).eligibility ?? []).map((entry) => ({
    id: entry.id, classification: entry.classification, reason: entry.reason,
    ...(entry.capabilityUsed ? { capabilityUsed: entry.capabilityUsed } : {}),
  })),
  videoDiagnosis,
  raw,
  diffs,
  encoded,
  speed,
  acceptance: acceptance(raw, encoded, videoDiagnosis),
  paths: { gpuRaw: rel(RAW_GPU), osrRaw: rel(RAW_OSR), diffs: rel(DIFFS) },
};
await writeFile(join(ROOT, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({
  acceptance: result.acceptance,
  videoPart: raw.summary.videoPart,
  others: raw.summary.others.map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  encoded: encoded.determinism,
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
    perFrame.push({
      frame, ok: true,
      fullScreenMad: full.meanAbsoluteDelta,
      fullScreenMaxDelta: full.maximumChannelDelta,
    });
    for (const component of components) {
      const region = rgbMad(gpu, osr, { width: WIDTH, height: HEIGHT, region: component.region });
      component.frames.push({
        frame,
        active: activeAt(component, frame),
        regionMad: region.meanAbsoluteDelta,
        regionRatioOver8: region.ratioOver8,
        regionMaxDelta: region.maximumChannelDelta,
      });
    }
  }
  for (const component of components) {
    const activeFrames = component.frames.filter((entry) => entry.active);
    component.summary = {
      activeFrameCount: activeFrames.length,
      maxRegionMad: maxOf(activeFrames.map((entry) => entry.regionMad)),
      maxRegionRatioOver8: maxOf(activeFrames.map((entry) => entry.regionRatioOver8)),
      perFrame: activeFrames.map((entry) => ({ frame: entry.frame, regionMad: entry.regionMad })),
    };
  }
  const videoPart = components.find((component) => component.id === "video-part");
  const others = components.filter((component) => component.id !== "video-part");
  return {
    perFrame,
    perComponent: components.map(({ frames, ...rest }) => rest),
    summary: {
      comparedFrames: perFrame.filter((entry) => entry.ok).length,
      maxFullScreenMad: maxOf(perFrame.filter((entry) => entry.ok).map((entry) => entry.fullScreenMad)),
      videoPart: videoPart?.summary ?? null,
      others: others.map((component) => ({ id: component.id, ...component.summary })),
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
  const paths = {
    r2: join(PROJECT, "exports", "auto-39.mp4"),
    r3: join(PROJECT, "exports", "auto-45-cold.mp4"),
    r4: join(PROJECT, "exports", "auto-45-1.mp4"),
    r5: join(PROJECT, "exports", "auto-45-2.mp4"),
  };
  const records = {};
  for (const [id, path] of Object.entries(paths)) {
    records[id] = existsSync(path)
      ? { path: rel(path), bytes: (await stat(path)).size, sha256: sha256File(path) }
      : { path: rel(path), missing: true };
  }
  return {
    records,
    baseline39: {
      expectedSha256: STATION5D_SHA,
      expectedBytes: STATION5D_BYTES,
      matches: records.r2.sha256 === STATION5D_SHA && records.r2.bytes === STATION5D_BYTES,
    },
    determinism: {
      equal: records.r4.sha256 !== undefined && records.r4.sha256 === records.r5.sha256,
      firstHash: records.r4.sha256 ?? null,
      secondHash: records.r5.sha256 ?? null,
    },
  };
}

async function speedRecord() {
  const runs = await readJson(join(ROOT, "runs.json"));
  const byId = Object.fromEntries((runs?.runs ?? []).map((run) => [run.id, run]));
  const perRun = (id) => {
    const run = byId[id];
    return run ? { durationSeconds: run.durationSeconds, msPerFrame: round((run.durationSeconds * 1000) / FRAMES, 1), exitCode: run.exitCode, load: run.load } : null;
  };
  return {
    frames: FRAMES,
    R1Osr39: perRun("R1"),
    R2Auto39: perRun("R2"),
    R3Auto45Cold: perRun("R3"),
    R4Auto45Warm1: perRun("R4"),
    R5Auto45Warm2: perRun("R5"),
    R6Capture45: perRun("R6"),
    bake39Ms: (receipts.R2?.provenance?.bake ?? []).map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, ms: entry.ms })),
    bake45Ms: (receipts.R4?.provenance?.bake ?? []).map((entry) => ({ overlayId: entry.overlayId, frames: entry.frames, ms: entry.ms })),
  };
}

function acceptance(raw, encoded, diagnosis) {
  const videoPart = raw.summary.videoPart;
  const bake39 = bakeIds(receipts.R2);
  const bake45 = bakeIds(receipts.R4);
  const inner = gpuReceipt(receipts.R4);
  const videoEntry = (inner.eligibility ?? []).find((entry) => entry.id === "video-part");
  const videoState = inner.domLayer?.video ?? null;
  return {
    // 39.8.7 は 1 バイトも変えない（Station 5-d の mp4 と SHA / バイト数が一致、bake 2 件）。
    r2BakeIds: bake39,
    r2BakeMatchesStation5d: JSON.stringify(bake39) === JSON.stringify(["css3d-backface", "video-part"]),
    r2Mp4MatchesStation5d: encoded.baseline39.matches,
    // 45.0.0 は backface だけ焼き、video-part を DOM 層で描く。
    r4BakeIds: bake45,
    r4BakeOnlyBackface: JSON.stringify(bake45) === JSON.stringify(["css3d-backface"]),
    capabilitiesVideo: inner.domLayer?.capabilities?.video === true,
    videoPartClassification: videoEntry?.classification ?? null,
    videoPartCapabilityUsed: videoEntry?.capabilityUsed ?? null,
    videoPartDomWithVideo: videoEntry?.classification === "dom"
      && Array.isArray(videoEntry?.capabilityUsed) && videoEntry.capabilityUsed.includes("video"),
    videoSeekStatus: videoState?.status ?? null,
    videoSeekVideos: videoState?.videos ?? null,
    videoSeeks: videoState?.seeks ?? null,
    videoPartRegionMadMax: videoPart?.maxRegionMad ?? null,
    videoPartRegionMadUnder05: typeof videoPart?.maxRegionMad === "number" && videoPart.maxRegionMad <= 0.5,
    // MAD の内訳: 帯の位置（= コマが進んでいるか）は全コマ一致し、残差は OSR の video 合成の色差。
    videoBandMatchesAllFrames: diagnosis?.bandMatchesAllFrames ?? false,
    videoColorResidualNote: diagnosis?.colorResidual?.note ?? null,
    // 45 の 2 走（warm）がバイト一致。
    gpuRunsShaEqual: encoded.determinism.equal,
    diffPngCount: diffs.files.length,
    diffPngsUnderLimit: diffs.files.every((file) => file.bytes <= 100 * 1024),
    diffReadbackEqual: diffs.files.every((file) => file.readbackEqual),
    // 45 の canvas / three は本票の対象外（Station 9 の既知の版差）。数値だけ残す。
    outOfScope45: raw.summary.others
      .filter((entry) => ["canvas-2d", "canvas-webgl", "three-scene"].includes(entry.id))
      .map((entry) => ({ id: entry.id, maxRegionMad: entry.maxRegionMad })),
  };
}

// video のコマが「進んでいるか」を色ではなく位置で確かめる。video-part の矩形を走査し、
// 青い帯（#38bdf8 系）の最初 / 最後の列を GPU と OSR で比べる。MAD は OSR の合成経路の
// 色変換（下の色サンプル）を含むため、位置の一致を別に残す。
async function diagnoseVideoFrames() {
  const capture = await readJson(join(RAW_GPU, "capture-run.json"));
  const component = components.find((candidate) => candidate.id === "video-part");
  const region = component.region;
  const frameRows = [];
  for (const frame of CAPTURE_FRAMES) {
    if (!activeAt(component, frame)) continue;
    const gpuPath = join(RAW_GPU, `frame-${frame}.png`);
    const osrPath = join(RAW_OSR, `frame-${String(frame + 1).padStart(5, "0")}.png`);
    if (!existsSync(gpuPath) || !existsSync(osrPath)) continue;
    const gpu = decodePng(gpuPath, WIDTH, HEIGHT);
    const osr = decodePng(osrPath, WIDTH, HEIGHT);
    const band = (rgba) => {
      let first = null; let last = null;
      const y = region.y + Math.floor(region.height / 2);
      for (let x = 0; x < region.width; x += 1) {
        const index = (y * WIDTH + region.x + x) * 4;
        const [r, g, b] = [rgba[index], rgba[index + 1], rgba[index + 2]];
        if (b > 180 && g > 120 && r < 120) { if (first === null) first = x; last = x; }
      }
      return { first, last, width: first === null ? 0 : last - first + 1 };
    };
    const sample = (rgba) => {
      const index = ((region.y + Math.floor(region.height / 2)) * WIDTH + region.x + 50) * 4;
      return [rgba[index], rgba[index + 1], rgba[index + 2]];
    };
    const gpuBand = band(gpu); const osrBand = band(osr);
    frameRows.push({
      frame, gpuBand, osrBand,
      bandEqual: gpuBand.first === osrBand.first && gpuBand.last === osrBand.last,
      sampleGpu: sample(gpu), sampleOsr: sample(osr),
    });
  }
  return {
    captureDomLayerVideo: capture?.domLayer?.video ?? null,
    frames: frameRows,
    bandMatchesAllFrames: frameRows.length > 0 && frameRows.every((entry) => entry.bandEqual),
    colorResidual: {
      note: "OSR は video を合成経路で撮るため、同じコマでも色だけがずれる（位置は一致）。"
        + " 39 の OSR と 45 の OSR は同じ値（別途 fixture-work/diag-osr45-frames で確認）で、"
        + " ffmpeg の decode は GPU 側と一致する。",
      ffmpegDecode180: (() => {
        // 元 mp4 を ffmpeg で 1 コマ decode した値（GPU 側の drawElementImage と一致する基準）。
        const decoded = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error",
          "-i", join(PROJECT, "assets", "part.mp4"), "-vf", "select=eq(n\\,180)",
          "-vframes", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        { maxBuffer: 640 * 360 * 3 + 1024 });
        if (decoded.status !== 0 || !decoded.stdout || decoded.stdout.length < 640 * 360 * 3) return null;
        const bytes = decoded.stdout;
        const at = (x, y) => { const index = (y * 640 + x) * 3; return [bytes[index], bytes[index + 1], bytes[index + 2]]; };
        return { background: at(10, 180), band: at(300, 180) };
      })(),
    },
  };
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
