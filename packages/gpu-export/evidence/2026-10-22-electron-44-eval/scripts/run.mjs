// 実機 6 走（39 の OSR 可逆基準・44 の auto 2 走・44 の capture 13 コマ・39 の対照 capture）を順番に実行し、
// runs.json に所要・exit・load・receipt 要点・capabilities・bake の id 集合を残す。
//
//   node scripts/run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,R2]
//
// 39 は主 worktree（node_modules/electron = 39.8.7）、44 は fixture-work/wt-44
// （node_modules/electron だけ 44.4.5 に差し替えた別 worktree）の render-cut / gpu-export を
// そのまま使う。製品コードは変えない（版は worktree の node_modules で選ぶ）。
// Electron は同時に 1 つ。各走の前に 1 分 load（整数部）< 24 と Electron プロセスの不在を待ち
// （上限 10 分）、`caffeinate -i` で包む。待ちはすべてフォアグラウンド。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTURE_FRAMES, DURATION, FPS, HEIGHT, WIDTH } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "fixture-work", "project");
const WT44 = join(ROOT, "fixture-work", "wt-44");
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
const steps = {
  R1: {
    label: "① 39 の OSR 可逆コマ（--engine osr --codec png・比較の基準）",
    electron: "39.8.7",
    repo: REPO,
    command: () => [process.execPath, [renderCut(REPO), PROJECT, "--engine", "osr", "--codec", "png", "--out", join(PROJECT, "exports", "osr-frames")]],
    receipt: "render.json",
    before: async () => { await rm(join(PROJECT, "exports", "osr-frames"), { recursive: true, force: true }); },
  },
  R2: {
    label: "② 44 の --engine auto --bake-cache off（能力キャッシュ cold・1 走目）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [renderCut(WT44), PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", join(PROJECT, "exports", "auto-44-1.mp4")]],
    receipt: "render.json",
    before: async () => { await rm(join(PROJECT, ".akari", "cache", "gpu-capabilities"), { recursive: true, force: true }); },
  },
  R3: {
    label: "③ 44 の --engine auto --bake-cache off（能力キャッシュ warm・2 走目）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [renderCut(WT44), PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", join(PROJECT, "exports", "auto-44-2.mp4")]],
    receipt: "render.json",
  },
  R5: {
    label: "⑤ 44 の --engine auto --bake-cache off（warm・3 走目 = ③ との mp4 SHA 一致の確認）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [renderCut(WT44), PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", join(PROJECT, "exports", "auto-44-3.mp4")]],
    receipt: "render.json",
  },
  R6: {
    label: "⑥ 44 の --engine auto --force --bake-cache off（CLI の --force が degraded を DOM 層へ回すかの確認）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [renderCut(WT44), PROJECT, "--engine", "auto", "--force", "--bake-cache", "off", "--out", join(PROJECT, "exports", "auto-44-forced-1.mp4")]],
    receipt: "render.json",
  },
  R7: {
    label: "⑦ 44 の capture 13 コマ（--force で degraded を DOM 層へ回した構成・capture API の force）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [join(ROOT, "scripts", "capture-baked-frames.mjs"),
      "--repo", WT44, "--project", PROJECT, "--out", join(ROOT, "gpu-raw", "frames-forced"),
      "--frames", CAPTURE_FRAMES.join(","), "--duration", String(DURATION), "--capabilities-cache", "--force"]],
    receipt: null,
    before: async () => {
      await rm(join(PROJECT, ".akari", "capture-bake"), { recursive: true, force: true });
      await rm(join(ROOT, "gpu-raw", "frames-forced"), { recursive: true, force: true });
    },
  },
  R4: {
    label: "④ 44 の capture 13 コマ（③ と同じ判定で焼く/capture する）",
    electron: "44.4.5",
    repo: WT44,
    command: () => [process.execPath, [join(ROOT, "scripts", "capture-baked-frames.mjs"),
      "--repo", WT44, "--project", PROJECT, "--out", join(ROOT, "gpu-raw", "frames"),
      "--frames", CAPTURE_FRAMES.join(","), "--duration", String(DURATION), "--capabilities-cache"]],
    receipt: null,
    before: async () => {
      await rm(join(PROJECT, ".akari", "capture-bake"), { recursive: true, force: true });
      await rm(join(ROOT, "gpu-raw", "frames"), { recursive: true, force: true });
    },
  },
  R8: {
    label: "⑧ 39 の capture 13 コマ（--force・44 の DOM 層との対照）",
    electron: "39.8.7",
    repo: REPO,
    command: () => [process.execPath, [join(ROOT, "scripts", "capture-baked-frames.mjs"),
      "--repo", REPO, "--project", PROJECT, "--out", join(ROOT, "gpu-raw", "frames-39-forced"),
      "--frames", CAPTURE_FRAMES.join(","), "--duration", String(DURATION), "--force"]],
    receipt: null,
    before: async () => {
      await rm(join(PROJECT, ".akari", "capture-bake"), { recursive: true, force: true });
      await rm(join(ROOT, "gpu-raw", "frames-39-forced"), { recursive: true, force: true });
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
      id, label: step.label, electron: step.electron, repo: step.repo === REPO ? "<public>" : "<wt-44>",
      startedAt, ...outcome,
      receipt: step.receipt ? await summarizeReceipt(id) : null,
      electronVersionReported: await reportedElectron(id),
      durationSeconds: round((Date.now() - started) / 1000, 1),
      load: { before: gate.load, waitedSeconds: round(gate.waited, 1), gateSatisfied: gate.satisfied },
    };
  } catch (error) {
    entry = {
      id, label: step.label, electron: step.electron, startedAt,
      error: String(error?.stack ?? error),
      durationSeconds: round((Date.now() - started) / 1000, 1), exitCode: null,
      load: { before: gate.load, waitedSeconds: round(gate.waited, 1), gateSatisfied: gate.satisfied },
    };
  }
  runs = runs.filter((run) => run.id !== id);
  runs.push(entry);
  runs.sort((left, right) => String(left.id).localeCompare(String(right.id), "en"));
  await writeRuns();
  process.stdout.write(`[run] ${id}: exit ${entry.exitCode} / ${entry.durationSeconds}s\n`);
}

async function runCommand(id, command, commandArgs) {
  const logPath = join(LOGS, `${id}.log`);
  const stream = createWriteStream(logPath, { flags: "w" });
  const tail = [];
  const env = Object.assign({}, process.env);
  for (const name of ["ELECTRON_RUN_AS_NODE", "AKARI_FORCE_GPU", "AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "ELECTRON_OVERRIDE_DIST_PATH"]) delete env[name];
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
    child.on("error", (error) => { clearTimeout(timer); tail.push(`[runner] spawn error: ${error.message}`); resolveExit({ code: null, signal: null }); });
  });
  await new Promise((resolveEnd) => stream.end(resolveEnd));
  return {
    command: ["caffeinate", "-i", command, ...commandArgs].map(redact).join(" "),
    commandSeconds: round((Date.now() - started) / 1000, 1),
    exitCode: exit.code,
    signal: exit.signal,
    log: rel(logPath),
    stdoutTail: tail.filter((line) => line.startsWith("PROGRESS frame=") === false && line.startsWith("PROGRESS preview=") === false).slice(-15),
  };
}

async function waitForGate(label) {
  const started = Date.now();
  for (;;) {
    const current = Number(loadavg()[0].toFixed(2));
    const running = electronProcesses();
    if (Math.trunc(current) < 24 && running.length === 0) {
      return { load: current, waited: (Date.now() - started) / 1000, satisfied: true };
    }
    if (Date.now() - started > 10 * 60_000) {
      return { load: current, waited: (Date.now() - started) / 1000, satisfied: false };
    }
    process.stdout.write(`[gate] ${label}: load ${current} electron ${running.length}; waiting\n`);
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 30_000));
  }
}

function electronProcesses() {
  const outcome = spawnSync("ps", ["-Ao", "pid=,comm="], { encoding: "utf8" });
  return (outcome.stdout ?? "").split("\n").map((line) => line.trim())
    .filter((line) => /^\d+\s+/u.test(line)).map((line) => line.replace(/^\d+\s+/u, ""))
    .filter((path) => /Electron\.app\/Contents\/MacOS\/Electron$/u.test(path) || /\/electron-44\/.*\/Electron$/u.test(path));
}

async function reportedElectron(id) {
  const state = await readJson(join(RECEIPTS, `${id}.json`));
  return state?.provenance?.gpu?.gpu?.electron ?? state?.provenance?.gpu?.electron ?? null;
}

async function summarizeReceipt(id) {
  const state = await readJson(join(RECEIPTS, `${id}.json`));
  if (!state) return null;
  const immutable = state.render_receipt?.path ? await readJson(join(PROJECT, state.render_receipt.path)) : null;
  const gpuWrapper = state.provenance?.gpu ?? null;
  const capabilities = gpuWrapper?.gpu?.domLayer?.capabilities ?? null;
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    gpuForced: state.gpu_forced === true,
    verifyVerdict: state.verify?.verdict ?? null,
    bake: (state.provenance?.bake ?? []).map((entry) => ({
      overlayId: entry.overlayId, frames: entry.frames, bytes: entry.bytes, ms: entry.ms, sha256: entry.sha256, src: entry.src,
    })),
    bakeIds: (state.provenance?.bake ?? []).map((entry) => entry.overlayId).sort(),
    bakeFailures: state.provenance?.bake_failures ?? null,
    capabilities,
    domLayerRuns: gpuWrapper?.gpu?.domLayer?.runs ?? null,
    sentinel: gpuWrapper?.gpu?.domLayer?.sentinel ?? null,
    degradedAfterBake: gpuWrapper?.gpu?.eligibility?.filter((entry) => entry.classification === "degraded").length ?? null,
    eligibilityBeforeBake: (gpuWrapper?.eligibilityBeforeBake ?? [])
      .filter((entry) => !["same", "dom", "dom-isolated"].includes(entry.classification))
      .map((entry) => ({ id: entry.id, classification: entry.classification, reason: entry.reason })),
    declaredInputs: (immutable?.inputs ?? []).filter((input) => String(input.role ?? "").startsWith("bake:"))
      .map((input) => ({ role: input.role, sha256: input.sha256, path: input.path })),
    planFrames: state.plan?.predicted_frames ?? null,
  };
}

async function writeRuns() {
  await writeFile(join(ROOT, "runs.json"), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    environment: {
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      electronMain: "39.8.7",
      electronWt44: readElectronVersion(WT44),
      ffmpeg: spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout?.split("\n")[0] ?? null,
      cpus: loadavg().length,
      loadAtStart: loadavg().map((value) => Number(value.toFixed(2))),
      width: WIDTH, height: HEIGHT, fps: FPS, duration: DURATION, frames: DURATION * FPS,
      fixtureEditSha256: existsSync(join(PROJECT, "edit.json")) ? sha256File(join(PROJECT, "edit.json")) : null,
    },
    runs,
  }, null, 2)}\n`);
}

function readElectronVersion(repo) {
  try { return JSON.parse(readFileSync(join(repo, "node_modules/electron/package.json"), "utf8")).version ?? null; } catch { return null; }
}

function round(value, digits = 1) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

function rel(path) {
  return relative(ROOT, path).split("\\").join("/");
}

function redact(value) {
  return String(value).split(WT44).join("<wt-44>").split(REPO).join("<public>").split(ROOT).join("<evidence>").split(PROJECT).join("<fixture>");
}

function sha256File(path) {
  return spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0];
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}
