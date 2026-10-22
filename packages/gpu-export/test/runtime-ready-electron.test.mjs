// 契約 v0 §3 規律 4 の実機証明（Electron 39.8.7・同時 1）:
// 同じ noop-async fixture を ready: "async" のまま 1 コマ撮ると箱が塗られ、
// ready: "sync" に偽装して待たないと空のコマになる。待ち時間は run.json に残る。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const FIXTURE_ROOT = join(import.meta.dirname, "fixtures", "runtime-ready");
const WORK_ROOT = join(FIXTURE_ROOT, "fixture-work");
const MAIN = join(FIXTURE_ROOT, "runtime-ready-main.mjs");

function electronExecutable() {
  try {
    const executable = require("electron");
    return existsSync(executable) ? executable : null;
  } catch {
    return null;
  }
}

const executable = electronExecutable();
const skip = executable ? false : "Electron is unavailable in this environment";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runningElectrons() {
  const result = spawnSync("pgrep", ["-f", "Electron.app/Contents/MacOS/Electron"], { encoding: "utf8" });
  if (result.status === 1) return 0;
  return String(result.stdout ?? "").trim().split("\n").filter(Boolean).length;
}

const ELECTRON_READY_WAIT_MS = 120_000;
const LOAD_GATE_MAX = 24;
const LOAD_GATE_WAIT_MS = 120_000;

async function waitForExclusiveElectron() {
  const started = Date.now();
  while (runningElectrons() > 0) {
    if (Date.now() - started > ELECTRON_READY_WAIT_MS) throw new Error("Electron did not become exclusive");
    await sleep(1_000);
  }
}

async function waitForLoad() {
  const started = Date.now();
  while (loadavg()[0] >= LOAD_GATE_MAX) {
    if (Date.now() - started > LOAD_GATE_WAIT_MS) return;
    await sleep(2_000);
  }
}

async function buildProject(projectRoot) {
  await rm(projectRoot, { recursive: true, force: true });
  await mkdir(join(projectRoot, "overlays"), { recursive: true });
  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify({
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [{
      id: "v-noop-async",
      lane: "visual",
      items: [{
        id: "noop-async",
        at: 0,
        duration: 30,
        source: { kind: "html", path: "overlays/noop-async.fragment" },
      }],
    }],
  }, null, 2)}\n`);
  await writeFile(join(projectRoot, "overlays", "noop-async.fragment"),
    '<div style="position:absolute;inset:0">'
    + '<script type="application/json" data-akari-noop-async-scene>{}</script></div>\n');
}

function runCapture(mode, projectRoot, out, captureDirectory) {
  const args = [MAIN, "--project", projectRoot, "--out", out, "--capture", captureDirectory, "--mode", mode];
  const command = process.platform === "darwin" ? "/usr/bin/caffeinate" : executable;
  const commandArgs = process.platform === "darwin" ? ["-i", executable, ...args] : args;
  return spawnSync(command, commandArgs, {
    encoding: "utf8",
    timeout: 240_000,
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function pngPixels(path) {
  const raw = spawnSync("ffmpeg", ["-loglevel", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"],
    { maxBuffer: 1 << 28 });
  assert.equal(raw.status, 0, String(raw.stderr ?? ""));
  const data = raw.stdout;
  let opaque = 0;
  let colored = 0;
  let filled = 0;
  for (let index = 0; index + 3 < data.length; index += 4) {
    const [red, green, blue, alpha] = [data[index], data[index + 1], data[index + 2], data[index + 3]];
    if (alpha > 0) opaque += 1;
    if (red + green + blue > 24) colored += 1;
    // noop-async が ready 後に塗る 1 色 #22d3ee。
    if (alpha > 200 && Math.abs(red - 0x22) <= 8 && Math.abs(green - 0xd3) <= 8 && Math.abs(blue - 0xee) <= 8) {
      filled += 1;
    }
  }
  return { pixels: Math.floor(data.length / 4), opaque, colored, filled };
}

test("Electron: ready: async waits for inspect().status and paints; ready: sync does not", { skip, timeout: 600_000 }, async () => {
  await mkdir(WORK_ROOT, { recursive: true });
  const results = {};
  for (const mode of ["async", "sync"]) {
    const projectRoot = join(WORK_ROOT, mode, "project");
    const out = join(WORK_ROOT, mode, "run.json");
    const captureDirectory = join(WORK_ROOT, mode, "frames");
    await buildProject(projectRoot);
    await waitForExclusiveElectron();
    await waitForLoad();
    const started = Date.now();
    const outcome = runCapture(mode, projectRoot, out, captureDirectory);
    results[mode] = { outcome, elapsedSeconds: Math.round((Date.now() - started) / 100) / 10, out, captureDirectory };
    assert.equal(outcome.status, 0,
      `${mode}: Electron exited ${outcome.status}\n${outcome.stdout ?? ""}\n${outcome.stderr ?? ""}`);
    const run = JSON.parse(await readFile(out, "utf8"));
    assert.equal(run.status, "completed", `${mode}: ${run.error ?? "run did not complete"}`);
    const png = join(captureDirectory, "frame-0.png");
    assert.ok(existsSync(png), `${mode}: capture frame is missing`);
    results[mode].run = run;
    results[mode].pixels = pngPixels(png);
  }

  // async: ホストが表の ready を読んで 400 ms 待ち、ready 後の箱が撮れている。
  assert.ok(results.async.run.runtimeReady?.noopAsync >= 350,
    `async: runtimeReady.noopAsync=${JSON.stringify(results.async.run.runtimeReady)}`);
  assert.ok(results.async.pixels.opaque > 0, "async: the first captured frame is empty");
  assert.ok(results.async.pixels.filled > 0, "async: the box was not painted after ready");

  // sync: 同じ fixture でも待たないので、400 ms 前の 1 コマ目は空（黒のまま）。
  assert.equal(results.sync.run.runtimeReady?.noopAsync, undefined,
    `sync: the host waited: ${JSON.stringify(results.sync.run.runtimeReady)}`);
  assert.equal(results.sync.pixels.filled, 0,
    `sync: the box was already painted without waiting (${results.sync.pixels.filled} cyan pixels)`);
  assert.equal(results.sync.pixels.colored, 0,
    `sync: the first captured frame was not empty (${results.sync.pixels.colored} colored pixels)`);

  await rm(WORK_ROOT, { recursive: true, force: true });
});