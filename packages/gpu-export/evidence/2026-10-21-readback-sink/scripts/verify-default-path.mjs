// 既定経路（webcodecs）の非退行: h264 の通常走と --trap-readback 走で
// provenance.sink が webcodecs のまま・gpu.sink が null・gpu.readback が全 0 であることを確認する。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, "..");
const ROOT = join(EVIDENCE, "..", "..", "..", "..");
const MAKE_PROJECT = join(ROOT, "packages", "gpu-export", "test", "fixtures", "virtual-clock", "scripts", "make-project.mjs");
const WORK = join(EVIDENCE, "fixture-work", "default-path");
const PROJECT = join(WORK, "project");
const DURATION = 2;
const FPS = 30;
const FRAMES = DURATION * FPS;

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
execFileSync(process.execPath, [MAKE_PROJECT, "--out", PROJECT], { stdio: "pipe" });

const { loadAndBuildGpuPage } = await import(join(ROOT, "packages", "gpu-export", "src", "page-builder.mjs"));
const { exportWithGpu } = await import(join(ROOT, "packages", "gpu-export", "src", "index.mjs"));
const built = await loadAndBuildGpuPage({ projectRoot: PROJECT, duration: DURATION });
if (!built.eligibility.eligible) throw new Error(`GPU eligibility failed: ${JSON.stringify(built.eligibility.summary)}`);

async function run(name, extra) {
  const out = join(WORK, `${name}.mp4`);
  rmSync(out, { force: true });
  const result = await exportWithGpu({
    projectRoot: PROJECT,
    out,
    fps: FPS,
    width: 1920,
    height: 1080,
    duration: DURATION,
    frames: FRAMES,
    codec: "h264",
    eligibility: built.eligibility,
    ...extra,
  });
  const zeroReadback = Object.values(result.receipt.gpu.readback ?? {}).every((value) => value === 0);
  return {
    name,
    sink: result.receipt.provenance.sink,
    gpuSink: result.receipt.gpu.sink,
    zeroReadback,
    readback: result.receipt.gpu.readback,
    finalVerifyMatched: result.receipt.finalVerify?.matched === true,
    audio: result.receipt.audio,
  };
}

const normal = await run("h264", {});
const trapped = await run("h264-trap", { trapReadback: true });
const result = {
  task: "2026-10-21-gpu-readback-sink",
  generatedAt: new Date().toISOString(),
  fixture: { width: 1920, height: 1080, fps: FPS, durationSeconds: DURATION, frames: FRAMES },
  normal,
  trapped,
  verdict: {
    normalSinkWebcodecs: normal.sink === "webcodecs",
    normalGpuSinkNull: normal.gpuSink === null,
    normalZeroReadback: normal.zeroReadback,
    normalFinalVerify: normal.finalVerifyMatched,
    trapCompleted: trapped.finalVerifyMatched,
    trapSinkWebcodecs: trapped.sink === "webcodecs",
    trapZeroReadback: trapped.zeroReadback,
  },
};
result.verdict.pass = Object.values(result.verdict).every(Boolean);
writeFileSync(join(EVIDENCE, "default-path.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
