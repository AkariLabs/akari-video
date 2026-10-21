// 実機 4 走（契約 §3）を順番に実行し、runs.json に所要・exit・load・receipt 要点を残す。
//
//   node scripts/run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,R2]
//
// Electron は同時に 1 つ（`pgrep -f Electron.app/Contents/MacOS/Electron` が空になるまで待つ）。
// 各走の前に fixture を作り直し、1 分 load（整数部）< 24 を待ち（上限 10 分・超えたら記録して実行）、
// `caffeinate -i` で包む。待ちはすべてフォアグラウンド。
//
// ① R1 = --engine osr --codec png（比較の基準コマ）
// ② R2 = --engine auto --bake-cache off（1 走目）
// ③ R3 = ② をもう 1 走（mp4 SHA 一致の確認。こちらも --bake-cache off）
// ④ R4 = ② と同じ bake 構成の capture 13 コマ（可逆）
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTURE_FRAMES, DURATION, FPS, HEIGHT, WIDTH } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "fixture-work");
const LOGS = join(ROOT, "logs");
const RECEIPTS = join(ROOT, "receipts");
const RENDER_CUT = join(REPO, "packages/render-cut/bin/render-cut.mjs");
const EDIT_LINT = join(REPO, "packages/edit-lint/bin/edit-lint.mjs");
const ELECTRON_PATTERN = "Electron.app/Contents/MacOS/Electron";

const args = process.argv.slice(2);
let lab = null;
let only = null;
let loadMax = 24;
let loadWaitMinutes = 10;
let electronWaitMinutes = 10;
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index];
  if (argument === "--lab") lab = resolve(args[++index] ?? "");
  else if (argument.startsWith("--only=")) only = new Set(argument.slice("--only=".length).split(",").filter(Boolean));
  else if (argument.startsWith("--load-max=")) loadMax = Number(argument.slice("--load-max=".length));
  else if (argument.startsWith("--load-wait-min=")) loadWaitMinutes = Number(argument.slice("--load-wait-min=".length));
  else throw new Error(`unknown argument: ${argument}`);
}
if (!lab) throw new Error("usage: run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,...]");

// --only で 1 走だけ回すときも、既存 runs.json の他の走を消さない。
let runs = (await readJson(join(ROOT, "runs.json")))?.runs ?? [];
await mkdir(LOGS, { recursive: true });
await mkdir(RECEIPTS, { recursive: true });

const steps = {
  R1: {
    label: "① OSR 可逆コマ（--engine osr --codec png・比較の基準）",
    command: () => [process.execPath, [RENDER_CUT, PROJECT, "--engine", "osr", "--codec", "png", "--out", "exports/osr-frames"]],
    receipt: "render.json",
    outputs: [],
    before: async () => {
      await rm(join(PROJECT, "exports", "osr-frames"), { recursive: true, force: true });
    },
  },
  R2: {
    label: "② --engine auto --bake-cache off（bake → GPU）1 走目",
    command: () => [process.execPath, [RENDER_CUT, PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", "exports/auto-1.mp4"]],
    receipt: "render.json",
    outputs: ["exports/auto-1.mp4"],
  },
  R3: {
    label: "③ ② をもう 1 走（mp4 SHA 一致の確認・--bake-cache off）",
    command: () => [process.execPath, [RENDER_CUT, PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", "exports/auto-2.mp4"]],
    receipt: "render.json",
    outputs: ["exports/auto-2.mp4"],
  },
  R4: {
    label: "④ ② の capture 13 コマ（bake 構成・可逆）",
    command: () => [process.execPath, [join(ROOT, "scripts", "capture-baked-frames.mjs"), "--project", PROJECT,
      "--out", join(ROOT, "gpu-raw", "frames"), "--frames", CAPTURE_FRAMES.join(","), "--duration", String(DURATION)]],
    receipt: null,
    outputs: [],
    before: async () => {
      await rm(join(PROJECT, ".akari", "capture-bake"), { recursive: true, force: true });
      await rm(join(ROOT, "gpu-raw", "frames"), { recursive: true, force: true });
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
  const gate = await waitForLoad(`${id} load gate`);
  const electron = await waitForElectron(`${id} electron gate`);
  let entry;
  try {
    await step.before?.();
    const outcome = await runCommand(id, ...step.command());
    if (step.receipt) {
      const source = join(PROJECT, ".akari", step.receipt);
      if (existsSync(source)) await copyFile(source, join(RECEIPTS, `${id}.json`));
    }
    entry = {
      id, label: step.label, startedAt,
      ...outcome,
      rebuild: rebuilt,
      receipt: step.receipt ? await summarizeReceipt(id) : null,
      outputs: await outputRecords(step.outputs),
      durationSeconds: round((Date.now() - started) / 1000, 1),
      load: { before: gate.load, waitedSeconds: round(gate.waitedSeconds, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
      electronGate: electron,
    };
  } catch (error) {
    entry = {
      id, label: step.label, startedAt,
      error: String(error?.stack ?? error),
      rebuild: rebuilt,
      durationSeconds: round((Date.now() - started) / 1000, 1),
      exitCode: null,
      load: { before: gate.load, waitedSeconds: round(gate.waitedSeconds, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
      electronGate: electron,
    };
  }
  runs = runs.filter((run) => run.id !== id);
  runs.push(entry);
  runs.sort((left, right) => String(left.id).localeCompare(String(right.id), "en"));
  await writeRuns();
  process.stdout.write(`[run] ${id}: exit ${entry.exitCode} / ${entry.durationSeconds}s\n`);
}

async function rebuild() {
  const built = spawnSync(process.execPath, [join(ROOT, "scripts", "build-fixture.mjs"), "--lab", lab], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`build-fixture failed: ${built.stderr}`);
  const lint = spawnSync(process.execPath, [EDIT_LINT, PROJECT], { encoding: "utf8" });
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
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.AKARI_FORCE_GPU;
  delete env.AKARI_OSR_ELECTRON;
  delete env.AKARI_EXPORT_ALLOW_DESKTOP;
  const started = Date.now();
  const exit = await new Promise((resolveExit) => {
    const child = spawn("caffeinate", ["-i", command, ...commandArgs], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      tail.push("[runner] timeout; sending SIGTERM");
      child.kill("SIGTERM");
    }, 30 * 60_000);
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
      source.on("end", () => {
        if (buffered) { tail.push(redact(buffered)); if (tail.length > 80) tail.shift(); }
      });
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
  };
}

async function waitForLoad(label) {
  const started = Date.now();
  for (;;) {
    const current = loadValue();
    if (Math.trunc(current) < loadMax) {
      return { load: current, waitedSeconds: (Date.now() - started) / 1000, satisfied: true, capReached: false };
    }
    if (Date.now() - started > loadWaitMinutes * 60_000) {
      return { load: current, waitedSeconds: (Date.now() - started) / 1000, satisfied: false, capReached: true };
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 30_000));
  }
}

// Electron は他レーンと同時に起こさない。既存の Electron が空になるまで待つ（上限 10 分）。
async function waitForElectron(label) {
  const started = Date.now();
  for (;;) {
    const running = electronPids();
    if (running.length === 0) {
      return { pids: 0, waitedSeconds: round((Date.now() - started) / 1000, 1), satisfied: true, capReached: false };
    }
    if (Date.now() - started > electronWaitMinutes * 60_000) {
      return { pids: running.length, pidsSample: running.slice(0, 5), waitedSeconds: round((Date.now() - started) / 1000, 1), satisfied: false, capReached: true, label };
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 15_000));
  }
}

function electronPids() {
  const result = spawnSync("pgrep", ["-f", ELECTRON_PATTERN], { encoding: "utf8" });
  return result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

function loadValue() {
  return Number(loadavg()[0].toFixed(2));
}

async function summarizeReceipt(id) {
  const state = await readJson(join(RECEIPTS, `${id}.json`));
  if (!state) return null;
  // render.json の inputs は path キーの写し。role と hash は不変 receipt（別ファイル）にある。
  const immutable = state.render_receipt?.path
    ? await readJson(join(PROJECT, state.render_receipt.path))
    : null;
  const gpuWrapper = state.provenance?.gpu ?? null;
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    gpuForced: state.gpu_forced === true,
    verifyVerdict: state.verify?.verdict ?? null,
    bake: (state.provenance?.bake ?? []).map((entry) => ({
      overlayId: entry.overlayId, frames: entry.frames, bytes: entry.bytes, ms: entry.ms, sha256: entry.sha256, src: entry.src,
      cache: entry.cache ?? null,
    })),
    bakeFailures: state.provenance?.bake_failures ?? null,
    degradedAfterBake: gpuWrapper?.gpu?.eligibility?.filter((entry) => entry.classification === "degraded").length ?? null,
    eligibilityBeforeBake: (gpuWrapper?.eligibilityBeforeBake ?? []).filter((entry) => entry.classification !== "same" && entry.classification !== "dom" && entry.classification !== "dom-isolated")
      .map((entry) => ({ id: entry.id, classification: entry.classification, reason: entry.reason })),
    eligibilityBeforeBakeAll: (gpuWrapper?.eligibilityBeforeBake ?? [])
      .map((entry) => ({ id: entry.id, classification: entry.classification, reason: entry.reason, conditions: entry.conditions ?? null })),
    declaredInputs: (immutable?.inputs ?? []).filter((input) => String(input.role ?? "").startsWith("bake:"))
      .map((input) => ({ role: input.role, sha256: input.sha256, path: input.path })),
    planFrames: state.plan?.predicted_frames ?? null,
  };
}

async function outputRecords(paths) {
  const records = [];
  for (const path of paths) {
    const absolute = join(PROJECT, path);
    if (!existsSync(absolute)) { records.push({ path, missing: true }); continue; }
    records.push({ path, bytes: (await readFile(absolute)).length, sha256: sha256File(absolute) });
  }
  return records;
}

async function writeRuns() {
  await writeFile(join(ROOT, "runs.json"), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    environment: {
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      electron: "39.8.7",
      ffmpeg: spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout?.split("\n")[0] ?? null,
      cpus: loadavg().length,
      loadAtStart: loadavg().map((value) => Number(value.toFixed(2))),
      width: WIDTH, height: HEIGHT, fps: FPS, duration: DURATION, frames: DURATION * FPS,
    },
    runs,
  }, null, 2)}\n`);
}

function round(value, digits = 1) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

function rel(path) {
  return relative(ROOT, path).split("\\").join("/");
}

function redact(value) {
  return String(value).split(REPO).join("<public>").split(ROOT).join("<evidence>").split(PROJECT).join("<fixture>");
}

function sha256File(path) {
  return spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0];
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
