// ページ構築の失敗（Electron の子が `loadAndBuildGpuPage` で落ちる）でも、親が読める失敗
// run.json を残すことを実機で固定する。以前は `await builtPromise` が本体の try より前で
// 投げていたため、catch に入らず run.json が 1 枚も残らなかった（親は退避理由も原因も読めない）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { loadavg } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const PACKAGE_ROOT = join(import.meta.dirname, "..");
const MAIN = join(PACKAGE_ROOT, "src", "electron-main.mjs");
const WORK_ROOT = join(PACKAGE_ROOT, "test", "fixtures", "page-build-failure", "fixture-work");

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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function runningElectrons() {
  const result = spawnSync("pgrep", ["-f", "Electron.app/Contents/MacOS/Electron"], { encoding: "utf8" });
  if (result.status === 1) return 0;
  return String(result.stdout ?? "").trim().split("\n").filter(Boolean).length;
}

async function waitForExclusiveElectron() {
  const started = Date.now();
  while (runningElectrons() > 0) {
    if (Date.now() - started > 120_000) throw new Error("Electron did not become exclusive");
    await sleep(1_000);
  }
}

async function waitForLoad() {
  const started = Date.now();
  while (loadavg()[0] >= 24) {
    if (Date.now() - started > 120_000) return;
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
      id: "v-missing",
      lane: "visual",
      items: [{
        id: "missing",
        at: 0,
        duration: 30,
        // 実在しない断片。page builder が最初に落ちる（run.json を書く try の前）。
        source: { kind: "html", path: "overlays/missing.fragment" },
      }],
    }],
  }, null, 2)}\n`);
}

test("Electron: a page-build failure still writes a failed run.json", { skip, timeout: 300_000 }, async () => {
  const projectRoot = join(WORK_ROOT, "project");
  const runPath = join(WORK_ROOT, "render", "run.json");
  await buildProject(projectRoot);
  await rm(join(WORK_ROOT, "render"), { recursive: true, force: true });
  await waitForExclusiveElectron();
  await waitForLoad();

  const args = [MAIN, "--render", projectRoot, "--out", join(WORK_ROOT, "render", "out.mp4"),
    "--duration", "1", "--fps", "30", "--width", "320", "--height", "180", "--preview", "off"];
  const command = process.platform === "darwin" ? "/usr/bin/caffeinate" : executable;
  const commandArgs = process.platform === "darwin" ? ["-i", executable, ...args] : args;
  const outcome = spawnSync(command, commandArgs, {
    encoding: "utf8", timeout: 240_000, env: process.env, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(outcome.status, 1, `Electron exited ${outcome.status}\n${outcome.stdout ?? ""}\n${outcome.stderr ?? ""}`);
  assert.ok(existsSync(runPath), "a failed run.json is written for the parent");
  const run = JSON.parse(await readFile(runPath, "utf8"));
  assert.equal(run.status, "failed");
  assert.equal(run.eligibility, null);
  assert.match(run.error, /could not be resolved/u);
});
