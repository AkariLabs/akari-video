// 実機 6 走（39 の OSR 可逆基準・39 の auto 不変・45 の cold/warm 2 走・45 の capture 13 コマ）。
//
//   node scripts/run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,...]
//
// 39 は主 worktree（node_modules/electron = 39.8.7）、45 は fixture-work/wt-45
// （node_modules/electron だけ 45.0.0 に差し替えた別 worktree）の render-cut / gpu-export を
// そのまま使う（launcher はその worktree の require("electron") が解決する）。
// Electron は同時に 1 つ。各走の前に 1 分 load（整数部）< 24 と Electron プロセスの不在を待ち
// （上限 10 分・超えたら記録して実行）、`caffeinate -i` で包む。待ちはすべてフォアグラウンド。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTURE_FRAMES, DURATION, FPS, HEIGHT, WIDTH } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "fixture-work", "project");
const WT45 = join(ROOT, "fixture-work", "wt-45");
const LOGS = join(ROOT, "logs");
const RECEIPTS = join(ROOT, "receipts");

const args = process.argv.slice(2);
let lab = null;
let only = null;
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index];
  if (argument === "--lab") lab = resolve(args[++index] ?? "");
  else if (argument.startsWith("--only=")) only = new Set(argument.slice("--only=".length).split(",").filter(Boolean));
  else throw new Error(`unknown argument: ${argument}`);
}
if (!lab) throw new Error("usage: run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,...]");

let runs = (await readJson(join(ROOT, "runs.json")))?.runs ?? [];
await mkdir(LOGS, { recursive: true });
await mkdir(RECEIPTS, { recursive: true });

const renderCut = (repo) => join(repo, "packages/render-cut/bin/render-cut.mjs");
const clearCapabilities = () => rm(join(PROJECT, ".akari", "cache", "gpu-capabilities"), { recursive: true, force: true });
const steps = {
  R1: {
    label: "① 39.8.7 の OSR 可逆コマ（--engine osr --codec png・比較の基準）",
    electron: "39.8.7",
    repo: REPO,
    command: () => [process.execPath, [renderCut(REPO), PROJECT, "--engine", "osr", "--codec", "png",
      "--out", join(PROJECT, "exports", "osr-frames")]],
    receipt: "render.json",
    before: async () => { await rm(join(PROJECT, "exports", "osr-frames"), { recursive: true, force: true }); },
  },
  R2: {
    label: "② 39.8.7 の --engine auto --bake-cache off（不変の証明・bake 2 件）",
    electron: "39.8.7",
    repo: REPO,
    command: () => [process.execPath, [renderCut(REPO), PROJECT, "--engine", "auto", "--bake-cache", "off",
      "--out", join(PROJECT, "exports", "auto-39.mp4")]],
    receipt: "render.json",
    before: async () => { await clearCapabilities(); },
  },
  R3: {
    label: "③ 45.0.0 の --engine auto --bake-cache off（能力キャッシュ cold・1 走目）",
    electron: "45.0.0",
    repo: WT45,
    command: () => [process.execPath, [renderCut(WT45), PROJECT, "--engine", "auto", "--bake-cache", "off",
      "--out", join(PROJECT, "exports", "auto-45-cold.mp4")]],
    receipt: "render.json",
    before: async () => { await clearCapabilities(); },
  },
  R4: {
    label: "④ 45.0.0 の --engine auto --bake-cache off（能力キャッシュ warm・bake は backface だけ）",
    electron: "45.0.0",
    repo: WT45,
    command: () => [process.execPath, [renderCut(WT45), PROJECT, "--engine", "auto", "--bake-cache", "off",
      "--out", join(PROJECT, "exports", "auto-45-1.mp4")]],
    receipt: "render.json",
  },
  R5: {
    label: "⑤ ④ をもう 1 走（45 の 2 走 mp4 SHA 一致）",
    electron: "45.0.0",
    repo: WT45,
    command: () => [process.execPath, [renderCut(WT45), PROJECT, "--engine", "auto", "--bake-cache", "off",
      "--out", join(PROJECT, "exports", "auto-45-2.mp4")]],
    receipt: "render.json",
  },
  R6: {
    label: "⑥ 45.0.0 の capture 13 コマ（warm・video-part は DOM 層・backface だけ焼く）",
    electron: "45.0.0",
    repo: WT45,
    command: () => [process.execPath, [join(ROOT, "scripts", "capture-frames.mjs"),
      "--repo", WT45, "--project", PROJECT, "--out", join(ROOT, "gpu-raw", "frames-45"),
      "--frames", CAPTURE_FRAMES.join(","), "--duration", String(DURATION), "--capabilities-cache"]],
    receipt: null,
    before: async () => {
      await rm(join(PROJECT, ".akari", "capture-bake"), { recursive: true, force: true });
      await rm(join(ROOT, "gpu-raw", "frames-45"), { recursive: true, force: true });
    },
  },
};

for (const [id, step] of Object.entries(steps)) {
  if (only !== null && !only.has(id)) continue;
  await record(id, step);
}
await writeRuns();

async function record(id, step) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const rebuilt = await rebuild();
  const gate = await waitForGate(`${id} gate`);
  let entry;
  try {
    await step.before?.();
    const outcome = await runCommand(id, ...step.command());
    if (step.receipt) {
      const source = join(PROJECT, ".akari", step.receipt);
      if (existsSync(source)) await copyFile(source, join(RECEIPTS, `${id}.json`));
    }
    entry = {
      id, label: step.label, electron: step.electron, repo: step.repo === REPO ? "<public>" : "<wt-45>",
      startedAt, ...outcome,
      rebuild: rebuilt,
      receipt: step.receipt ? await summarizeReceipt(id) : null,
      durationSeconds: round((Date.now() - started) / 1000, 1),
      load: { before: gate.load, waitedSeconds: round(gate.waited, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
    };
  } catch (error) {
    entry = {
      id, label: step.label, electron: step.electron, startedAt,
      error: String(error?.stack ?? error),
      rebuild: rebuilt,
      durationSeconds: round((Date.now() - started) / 1000, 1), exitCode: null,
      load: { before: gate.load, waitedSeconds: round(gate.waited, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
    };
  }
  runs = runs.filter((run) => run.id !== id);
  runs.push(entry);
  runs.sort((left, right) => String(left.id).localeCompare(String(right.id), "en"));
  await writeRuns();
  process.stdout.write(`[run] ${id}: exit ${entry.exitCode} / ${entry.durationSeconds}s\n`);
}

async function rebuild() {
  const built = spawnSync(process.execPath, [join(ROOT, "scripts", "build-fixture.mjs"), "--lab", lab, "--out", PROJECT], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`build-fixture failed: ${built.stderr}`);
  const lint = spawnSync(process.execPath, [join(REPO, "packages/edit-lint/bin/edit-lint.mjs"), PROJECT], { encoding: "utf8" });
  if (lint.status !== 0) throw new Error(`edit-lint did not pass: ${lint.stdout}${lint.stderr}`);
  const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
  return {
    editSha256: sha256File(join(PROJECT, "edit.json")),
    videoPartPresent: edit.tracks.some((track) => track.items?.some((item) => item.id === "video-part")),
    lint: "PASS",
  };
}

async function runCommand(id, command, commandArgs) {
  const logPath = join(LOGS, `${id}.log`);
  const stream = createWriteStream(logPath, { flags: "w" });
  const tail = [];
  const env = Object.assign({}, process.env);
  for (const name of ["ELECTRON_RUN_AS_NODE", "AKARI_FORCE_GPU", "AKARI_OSR_ELECTRON",
    "AKARI_EXPORT_ALLOW_DESKTOP", "ELECTRON_OVERRIDE_DIST_PATH"]) delete env[name];
  const started = Date.now();
  const exit = await new Promise((resolveExit) => {
    const child = spawn("caffeinate", ["-i", command, ...commandArgs], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => { tail.push("[runner] timeout; sending SIGTERM"); child.kill("SIGTERM"); }, 30 * 60_000);
    const pipe = (source) => {
      let buffered = "";
      source.on("data", (chunk) => {
        stream.write(chunk);
        buffered += chunk.toString();
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) {
          tail.push(redact(line));
          if (tail.length > 80) tail.shift();
        }
      });
      source.on("end", () => { if (buffered) { tail.push(redact(buffered)); if (tail.length > 80) tail.shift(); } });
      source.resume();
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on("close", (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
    child.on("error", (error) => { tail.push(`[runner] spawn error: ${error.message}`); resolveExit({ code: null, signal: null }); });
  });
  await new Promise((resolveEnd) => stream.end(resolveEnd));
  return {
    command: ["caffeinate", "-i", command, ...commandArgs].map(redact).join(" "),
    commandSeconds: round((Date.now() - started) / 1000, 1),
    exitCode: exit.code,
    signal: exit.signal,
    log: rel(logPath),
    stdoutTail: tail.filter((line) => line.startsWith("PROGRESS frame=") === false).slice(-15),
    capture: parseCapture(tail),
  };
}

function parseCapture(tail) {
  const line = [...tail].reverse().find((entry) => entry.startsWith('{"operation"'));
  if (!line) return null;
  try { return JSON.parse(line); } catch { return null; }
}

async function summarizeReceipt(id) {
  const receipt = await readJson(join(RECEIPTS, `${id}.json`));
  if (!receipt) return null;
  const provenance = receipt.provenance ?? {};
  const inner = provenance.gpu?.gpu ?? {};
  const domLayer = inner.domLayer ?? null;
  return {
    engine: provenance.engine ?? null,
    engineRequested: provenance.engine_requested ?? provenance.engineRequested ?? null,
    bake: (provenance.bake ?? []).map((entry) => ({
      overlayId: entry.overlayId, frames: entry.frames, sha256: entry.sha256?.slice(0, 12) ?? null,
    })),
    degradedAfterBake: provenance.gpu?.eligibilityBeforeBake?.filter?.((entry) => entry.classification === "degraded") ?? null,
    eligibilityBeforeBake: provenance.gpu?.eligibilityBeforeBake ?? null,
    domLayer: domLayer ? {
      capabilities: domLayer.capabilities ?? null,
      video: domLayer.video ?? null,
      policy: domLayer.policy ?? null,
      api: domLayer.api ?? null,
    } : null,
    eligibility: (inner.eligibility ?? []).map((entry) => ({
      id: entry.id, classification: entry.classification, reason: entry.reason,
      ...(entry.capabilityUsed ? { capabilityUsed: entry.capabilityUsed } : {}),
    })),
  };
}

async function waitForGate(label) {
  const started = Date.now();
  const capMs = 10 * 60_000;
  const capReached = () => Date.now() - started >= capMs;
  let load = loadValue();
  while ((load >= 24 || electronRunning()) && !capReached()) {
    await delay(5000);
    load = loadValue();
  }
  return { load, waited: (Date.now() - started) / 1000, satisfied: load < 24 && !electronRunning(), capReached: capReached() };
}

function loadValue() {
  return Math.floor(loadavg()[0]);
}

function electronRunning() {
  const result = spawnSync("pgrep", ["-f", "Electron.app/Contents/MacOS/Electron"], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() !== "";
}

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

async function writeRuns() {
  await writeFile(join(ROOT, "runs.json"), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    fixture: { width: WIDTH, height: HEIGHT, fps: FPS, duration: DURATION, frames: DURATION * FPS, parts: 11 },
    baseline: {
      station5d: {
        path: "packages/gpu-export/evidence/2026-10-22-bake-mask-floor/runs.json",
        mp4Sha256: "e491a5c0ff64ca5383d480696220c2a4a5c6aa92b59f804b3fcc84ea3b5bbddb",
        bytes: 10039282,
        bakeOverlayIds: ["css3d-backface", "video-part"],
      },
    },
    runs,
  }, null, 2)}\n`);
}

function redact(value) {
  return String(value).split(WT45).join("<wt-45>").split(REPO).join("<public>")
    .split(ROOT).join("<evidence>").split(PROJECT).join("<fixture>");
}

function rel(path) {
  return relative(ROOT, path).split("\\").join("/");
}

function round(value, digits = 1) {
  return Number(value.toFixed(digits));
}

function sha256File(path) {
  const result = spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" });
  return result.stdout.trim().split(/\s+/)[0];
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
