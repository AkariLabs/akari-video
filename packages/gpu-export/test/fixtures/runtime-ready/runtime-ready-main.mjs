// テスト専用の Electron main。製品の表に無い noopAsync をこのプロセスで withRuntimes してから
// runGpuExport を呼ぶ（子は同じモジュール実体を見る）。
//
//   electron runtime-ready-main.mjs --project <dir> --out <run.json> --capture <dir> --mode async|sync
//
// async は表の ready: "async" を読んで 400 ms 待つ。sync は同じ fixture を sync に偽装し、
// 待たないまま 1 コマ目を撮る（= 塗られていない）。
// Electron の ESM main は app ready 前に top-level await で止まると whenReady が来ないため、
// モジュール評価は同期で終え、ready の後に動的 import する。
import electron from "electron";

import { withRuntimes } from "../../../../overlay-runtime/runtimes.mjs";
import { withNoopAsyncRuntime } from "../../../../overlay-runtime/test-harness/fixtures/noop-async-entry.mjs";

function argument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) throw new Error(`${name} is required`);
  return process.argv[index + 1];
}

async function main() {
  const mode = argument("--mode");
  const projectRoot = argument("--project");
  const out = argument("--out");
  const captureOutputDirectory = argument("--capture");
  withRuntimes(withNoopAsyncRuntime({ ready: mode === "sync" ? "sync" : "async" }));
  const { runGpuExport } = await import("../../../src/electron-main.mjs");
  const run = await runGpuExport({
    projectRoot,
    out,
    captureFrames: [0],
    captureOutputDirectory,
    fps: 30,
    width: 320,
    height: 180,
    duration: 1,
    frames: 30,
    preview: "off",
    collectLuma: false,
    soft: process.env.AKARI_GPU_SOFT === "1",
  });
  process.stdout.write(`PROGRESS runtimeReady=${JSON.stringify(run.runtimeReady ?? null)}\n`);
}

electron.app.whenReady().then(main).then(() => {
  process.stdout.write("PROGRESS exit code=0\n");
  electron.app.exit(0);
}, (error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.stdout.write("PROGRESS exit code=1\n");
  electron.app.exit(1);
});