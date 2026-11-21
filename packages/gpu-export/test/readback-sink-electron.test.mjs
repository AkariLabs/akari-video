import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";

import { captureFramesWithGpu, exportWithGpu } from "../src/index.mjs";
import { loadAndBuildGpuPage } from "../src/page-builder.mjs";

const require = createRequire(import.meta.url);
const FIXTURE = join(import.meta.dirname, "fixtures", "virtual-clock");
const PROJECT_ROOT = join(FIXTURE, "project");
const WORK_ROOT = join(FIXTURE, "fixture-work", "readback-sink");
const MAKE_PROJECT = join(FIXTURE, "scripts", "make-project.mjs");
const DURATION = 2;
const FPS = 30;
const FRAMES = DURATION * FPS;

function electronAvailable() {
  if (process.platform === "linux" && !process.env.DISPLAY) return false;
  try {
    return existsSync(require("electron"));
  } catch {
    return false;
  }
}

const skip = electronAvailable() ? false : "Electron is unavailable in this environment";
// CI の SwiftShader 検収（AKARI_GPU_SOFT=1）では子プロセスにも soft 起動を渡す。テストは
// require("electron") の実行ファイルを直接 spawn するので、環境変数だけでは子に届かない。
// soft でも 2 走の png SHA と capture 経路との画素一致は同じ契約として検査する。
const SOFT = process.env.AKARI_GPU_SOFT === "1";

// この fixture はインライン script / 素の canvas の断片で、既定では dom-isolated に分類しない
// （= 部品ベイクが要る）。このテストが見るのは GPU の readback sink の同一性なので、
// 従来の iframe 経路（R1）をフラグで有効にして fixture を描く。
const previousDomIsolated = process.env.AKARI_GPU_DOM_ISOLATED;
process.env.AKARI_GPU_DOM_ISOLATED = "1";

// exportWithGpu は .akari/gpu-run.json を残す。他の fixture 走査テスト（force-eligibility は
// test/fixtures 配下の *.html を列挙する）を汚さないよう、このファイルのテスト後に消す。
after(async () => {
  if (previousDomIsolated === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
  else process.env.AKARI_GPU_DOM_ISOLATED = previousDomIsolated;
  await rm(join(PROJECT_ROOT, ".akari"), { recursive: true, force: true });
  await rm(join(PROJECT_ROOT, "exports"), { recursive: true, force: true });
});

const sha256 = async (path) => createHash("sha256").update(await readFile(path)).digest("hex");

test("readback sink png is byte-identical to the capture path and deterministic", { skip, timeout: 300_000 }, async () => {
  // render-cut は書き出し後に edit.json の sources[] へ出力を追記する。毎回作り直して入力 hash を揃える。
  execFileSync(process.execPath, [MAKE_PROJECT], { stdio: "pipe" });
  const built = await loadAndBuildGpuPage({ projectRoot: PROJECT_ROOT, duration: DURATION });
  assert.equal(built.eligibility.eligible, true);
  assert.equal(built.eligibility.summary.degraded, 0);

  const sinkRun = async (name) => {
    const root = join(WORK_ROOT, name);
    await rm(root, { recursive: true, force: true });
    const out = join(root, "frames");
    const result = await exportWithGpu({
      projectRoot: PROJECT_ROOT,
      out,
      fps: FPS,
      width: 1920,
      height: 1080,
      duration: DURATION,
      frames: FRAMES,
      codec: "png",
      sink: "readback",
      eligibility: built.eligibility,
      soft: SOFT,
    });
    return { out, result };
  };

  const first = await sinkRun("sink-1");
  const second = await sinkRun("sink-2");
  assert.equal(first.result.receipt.provenance.sink, "readback");
  assert.equal(first.result.receipt.gpu.sink.frames, FRAMES);
  assert.ok(first.result.receipt.gpu.sink.bytes > 0);
  assert.ok(first.result.receipt.gpu.sink.readbackMs.p50 >= 0);
  assert.ok(first.result.receipt.gpu.sink.pipeMs.p50 >= 0);
  assert.equal(first.result.receipt.audio.mode, "none");

  const frameNames = (await readdir(first.out))
    .filter((name) => /^frame-\d{5}\.png$/u.test(name))
    .sort();
  assert.equal(frameNames.length, FRAMES);
  // OSR の ffmpeg image2 と同じく 1 始まり（capture 経路の frame-<n>.png は 0 始まり）。
  assert.equal(frameNames[0], "frame-00001.png");
  assert.equal(frameNames.at(-1), `frame-${String(FRAMES).padStart(5, "0")}.png`);
  assert.ok(existsSync(join(first.out, "audio.wav")));
  const sinkFrameNumber = (name) => Number(name.replace(/^frame-/u, "").replace(/\.png$/u, "")) - 1;

  // 2 プロセス（exportWithGpu 2 回 = Electron 2 回）の png 連番が各ファイル SHA 一致。
  assert.deepEqual(
    await Promise.all(frameNames.map((name) => sha256(join(first.out, name)))),
    await Promise.all(frameNames.map((name) => sha256(join(second.out, name)))),
  );

  // 同じコマを capture 経路（captureFramesWithGpu）で出し、sink の png と file 単位で bit 一致。
  // どのコマも「0 から順に進めて描く」ので、sink と capture は同じコマを同じ順序で通る。
  // 対応付けは名前ではなくコマ番号で取る（sink は 1 始まり、capture は 0 始まり）。
  const captureDirectory = join(WORK_ROOT, "capture");
  await rm(captureDirectory, { recursive: true, force: true });
  const capture = await captureFramesWithGpu({
    projectRoot: PROJECT_ROOT,
    outputDirectory: captureDirectory,
    frameNumbers: Array.from({ length: FRAMES }, (_, index) => index),
    fps: FPS,
    width: 1920,
    height: 1080,
    duration: DURATION,
    frames: FRAMES,
    eligibility: built.eligibility,
    soft: SOFT,
  });
  assert.equal(capture.run.status, "completed");
  assert.equal(capture.run.verify.matched, true);

  const sinkHashes = new Map(await Promise.all(frameNames.map(async (name) =>
    [sinkFrameNumber(name), await sha256(join(first.out, name))])));
  let mismatch = -1;
  for (let frameNumber = 0; frameNumber < FRAMES; frameNumber += 1) {
    const captureHash = await sha256(join(captureDirectory, `frame-${frameNumber}.png`));
    if (sinkHashes.get(frameNumber) !== captureHash) {
      mismatch = frameNumber;
      break;
    }
  }
  assert.equal(mismatch, -1, `sink png differs from capture png at frame ${mismatch}`);
});
