// png 出口の worker プール比較（2026-10-22・Station 7-c）。
//  - ② gpu-png の 270 枚が ⑤ capture の 270 枚とファイル SHA-256 一致
//  - ② gpu-png と ③ gpu-png-2 の 270 枚が SHA-256 一致（2 走決定性）
//  - ② の ms/コマ < ① osr png の ms/コマ
//  - ④ AKARI_PNG_ENCODE_WORKERS=0 の receipt が workers: 0、② が workers > 0 で encodeMs を持つ
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, "..");
const OUTPUTS = join(EVIDENCE, "fixture-work", "outputs");
const CAPTURE = join(EVIDENCE, "fixture-work", "capture");
const RECEIPTS = join(EVIDENCE, "receipts");
const FRAME_COUNT = 270;

const sha256File = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const readReceipt = (name) => JSON.parse(readFileSync(join(RECEIPTS, `${name}.json`), "utf8"));
const sinkOf = (state) => state.provenance?.gpu?.gpu?.sink ?? null;

function sinkFrames(name) {
  const directory = join(OUTPUTS, name, "final");
  const names = readdirSync(directory).filter((entry) => /^frame-\d{5}\.png$/u.test(entry)).sort();
  if (names.length !== FRAME_COUNT) {
    throw new Error(`${name}: expected ${FRAME_COUNT} png frames, got ${names.length}`);
  }
  return names.map((entry) => join(directory, entry));
}

const gpuPngFrames = sinkFrames("gpu-png");
const gpuPng2Frames = sinkFrames("gpu-png-2");
const gpuPngMainFrames = sinkFrames("gpu-png-main");
const captureFrames = Array.from({ length: FRAME_COUNT }, (_, frameNumber) => join(CAPTURE, `frame-${frameNumber}.png`));

function mismatches(left, right) {
  const differing = [];
  for (let index = 0; index < left.length; index += 1) {
    if (sha256File(left[index]) !== sha256File(right[index])) differing.push(index);
  }
  return differing;
}

const gpuVsCapture = mismatches(gpuPngFrames, captureFrames);
const runVsRun = mismatches(gpuPngFrames, gpuPng2Frames);
const mainVsCapture = mismatches(gpuPngMainFrames, captureFrames);

const runs = JSON.parse(readFileSync(join(EVIDENCE, "runs.json"), "utf8")).runs;
const osrPng = runs["osr-png"];
const gpuPng = runs["gpu-png"];
const gpuPng2 = runs["gpu-png-2"];
const gpuPngMain = runs["gpu-png-main"];

const receiptGpu = readReceipt("gpu-png");
const receiptGpu2 = readReceipt("gpu-png-2");
const receiptMain = readReceipt("gpu-png-main");
const receiptOsr = readReceipt("osr-png");
const gpuSink = sinkOf(receiptGpu);
const gpuSink2 = sinkOf(receiptGpu2);
const mainSink = sinkOf(receiptMain);

const compare = {
  task: "2026-10-22-png-encode-workers",
  generatedAt: new Date().toISOString(),
  fixture: { frames: FRAME_COUNT, width: 1920, height: 1080, fps: 30, duration_seconds: 9 },
  performance: {
    osrPngMsPerFrame: osrPng.msPerFrame,
    gpuPngMsPerFrame: gpuPng.msPerFrame,
    gpuPng2MsPerFrame: gpuPng2.msPerFrame,
    gpuPngMainMsPerFrame: gpuPngMain.msPerFrame,
    gpuFasterThanOsr: gpuPng.msPerFrame < osrPng.msPerFrame,
    speedupVsOsr: Number((osrPng.msPerFrame / gpuPng.msPerFrame).toFixed(3)),
    osrSeconds: osrPng.seconds,
    gpuSeconds: gpuPng.seconds,
    gpu2Seconds: gpuPng2.seconds,
    gpuMainSeconds: gpuPngMain.seconds,
  },
  receipt: {
    gpuPng: {
      engine: receiptGpu.provenance?.engine ?? null,
      sink: receiptGpu.provenance?.sink ?? null,
      workers: gpuSink?.workers ?? null,
      encodeMs: gpuSink?.encodeMs ?? null,
      readbackMs: gpuSink?.readbackMs ?? null,
      pipeMs: gpuSink?.pipeMs ?? null,
      backpressureWaits: gpuSink?.backpressureWaits ?? null,
    },
    gpuPng2: {
      workers: gpuSink2?.workers ?? null,
      encodeMs: gpuSink2?.encodeMs ?? null,
      readbackMs: gpuSink2?.readbackMs ?? null,
      pipeMs: gpuSink2?.pipeMs ?? null,
    },
    gpuPngMain: {
      sink: receiptMain.provenance?.sink ?? null,
      workers: mainSink?.workers ?? null,
      encodeMs: mainSink?.encodeMs ?? null,
    },
    osrPng: {
      engine: receiptOsr.provenance?.engine ?? null,
      sink: receiptOsr.provenance?.sink ?? null,
    },
  },
  png: {
    bitMatchWithCapture: {
      frames: FRAME_COUNT,
      matched: FRAME_COUNT - gpuVsCapture.length,
      mismatchedFrames: gpuVsCapture,
      pass: gpuVsCapture.length === 0,
      sampleSha256Frame0: sha256File(gpuPngFrames[0]),
    },
    deterministicTwoRuns: {
      frames: FRAME_COUNT,
      matched: FRAME_COUNT - runVsRun.length,
      mismatchedFrames: runVsRun,
      pass: runVsRun.length === 0,
    },
    mainThreadFallbackAlsoMatchesCapture: {
      matched: FRAME_COUNT - mainVsCapture.length,
      mismatchedFrames: mainVsCapture,
      pass: mainVsCapture.length === 0,
    },
  },
  acceptance: {
    gpuPngFasterThanOsr: gpuPng.msPerFrame < osrPng.msPerFrame,
    png270ByteIdenticalToCapture: gpuVsCapture.length === 0,
    twoRunShaMatch: runVsRun.length === 0,
    gpuReceiptWorkersPositive: Number(gpuSink?.workers) > 0,
    gpuReceiptHasEncodeMs: Number.isFinite(gpuSink?.encodeMs?.p50),
    mainFallbackReceiptWorkersZero: mainSink?.workers === 0,
  },
};
compare.pass = Object.values(compare.acceptance).every(Boolean);
writeFileSync(join(EVIDENCE, "compare.json"), `${JSON.stringify(compare, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(compare, null, 2)}\n`);
