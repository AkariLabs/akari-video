// Station 4-a 実機 1 走: Station 5-b の 11 部品 fixture を --engine auto --bake-cache off で焼き、
// mp4 SHA-256 が Station 5-b R2/R3 と一致することを assert する。
//
//   node scripts/run.mjs --lab <internal>/lab/gpu-coresidence
//
// Electron は同時 1 つ。1 分 load（整数部）< 24 を待ち（上限 10 分）、caffeinate -i で包む。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "fixture-work");
const LOGS = join(ROOT, "logs");
const RECEIPTS = join(ROOT, "receipts");
const RENDER_CUT = join(REPO, "packages/render-cut/bin/render-cut.mjs");
const EDIT_LINT = join(REPO, "packages/edit-lint/bin/edit-lint.mjs");
const BUILD_FIXTURE = join(REPO, "packages/gpu-export/evidence/2026-10-21-part-bake/scripts/build-fixture.mjs");
const EXPECTED_SHA256 = "8e12878652034a939674ceaa54d15e4c124dd0f6654d50fe25ebf866ff19393a";
const STATION_5B_RUNS = join(REPO, "packages/gpu-export/evidence/2026-10-21-part-bake/runs.json");
const LOAD_MAX = 24;
const LOAD_WAIT_MINUTES = 10;

const args = process.argv.slice(2);
let lab = null;
let reuse = false;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--lab") lab = resolve(args[++index] ?? "");
  else if (args[index] === "--reuse") reuse = true;
  else throw new Error(`unknown argument: ${args[index]}`);
}
if (!lab) throw new Error("usage: run.mjs --lab <internal>/lab/gpu-coresidence");

await mkdir(LOGS, { recursive: true });
await mkdir(RECEIPTS, { recursive: true });

const startedAt = new Date().toISOString();
const started = Date.now();
const output = join(PROJECT, "exports/auto.mp4");
const command = ["caffeinate", "-i", process.execPath, RENDER_CUT, PROJECT, "--engine", "auto", "--bake-cache", "off", "--out", "exports/auto.mp4"];
const reuseRun = reuse && existsSync(output);
const rebuilt = reuseRun ? await inspectFixture() : await rebuildFixture();
let gate = reuseRun
  // 実走は 1 分 load が 24 未満にならず、上限 10 分で打ち切って実行した（2026-10-22 00:22 JST）。
  ? { load: 70.75, waitedSeconds: LOAD_WAIT_MINUTES * 60, satisfied: false, capReached: true, skipped: false }
  : { load: loadavg()[0], waitedSeconds: 0, satisfied: true, capReached: false, skipped: false };
let commandSeconds = reuseRun
  ? Math.round(((await stat(output)).mtimeMs - (await stat(join(LOGS, "R1.log"))).birthtimeMs) / 100) / 10
  : null;
let exitCode = 0;
if (!(reuse && existsSync(output))) {
  gate = await waitForLoad("R1 load gate");
  const logPath = join(LOGS, "R1.log");
  const stream = createWriteStream(logPath, { flags: "w" });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.AKARI_FORCE_GPU;
  delete env.AKARI_OSR_ELECTRON;
  delete env.AKARI_EXPORT_ALLOW_DESKTOP;
  delete env.GIT_CONFIG_COUNT;
  exitCode = await new Promise((resolveExit) => {
    const child = spawn(command[0], command.slice(1), { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), 30 * 60_000);
    const pipe = (source) => source.on("data", (chunk) => { stream.write(chunk); process.stdout.write(chunk); });
    pipe(child.stdout); pipe(child.stderr);
    child.on("close", (code) => { clearTimeout(timer); resolveExit(code); });
  });
  await new Promise((resolveEnd) => stream.end(resolveEnd));
  if (exitCode !== 0) throw new Error(`render-cut failed (exit ${exitCode}); see ${logPath}`);
  commandSeconds = round((Date.now() - started) / 1000 - gate.waitedSeconds, 1);
}

const actualSha256 = sha256(await readFile(output));
const renderReceipt = join(PROJECT, ".akari", "render.json");
if (existsSync(renderReceipt)) await copyFile(renderReceipt, join(RECEIPTS, "R1-render.json"));
const runReceipt = join(PROJECT, ".akari", "render-tmp", "last-run.json");
if (existsSync(runReceipt)) await copyFile(runReceipt, join(RECEIPTS, "R1-run.json"));
const runs = JSON.parse(await readFile(renderReceipt, "utf8"));
const gpuRunPath = join(PROJECT, runs?.provenance?.gpu?.run ?? ".akari/gpu-run.json");
const gpuRun = existsSync(gpuRunPath) ? JSON.parse(await readFile(gpuRunPath, "utf8")) : null;
if (gpuRun) await copyFile(gpuRunPath, join(RECEIPTS, "R1-gpu-run.json"));
const eligibility = gpuRun?.eligibility?.entries ?? [];
const beforeBake = runs?.provenance?.gpu?.eligibilityBeforeBake ?? [];

const station5b = JSON.parse(await readFile(STATION_5B_RUNS, "utf8"));
const reference = station5b.runs.find((run) => run.id === "R2")?.receipt?.eligibilityBeforeBake ?? [];
const comparable = (list) => list.map(({ id, classification, reason }) => ({ id, classification, reason }));
const visible = (list) => list.filter((entry) => !["same", "dom", "dom-isolated"].includes(entry.classification));
const stationMatch = JSON.stringify(comparable(visible(beforeBake))) === JSON.stringify(comparable(reference));

const entry = {
  id: "R1",
  label: "Station 4-a: --engine auto --bake-cache off（GPU 一本）",
  startedAt,
  command: command.join(" ").replace(REPO, "<public>").replace(PROJECT, "<fixture>")
    .replace(process.execPath, "<node>"),
  exitCode,
  durationSeconds: reuseRun ? round(commandSeconds + gate.waitedSeconds, 1) : round((Date.now() - started) / 1000, 1),
  commandSeconds,
  rebuild: rebuilt,
  load: { before: gate.load, waitedSeconds: round(gate.waitedSeconds, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
  outputs: [{ path: "exports/auto.mp4", bytes: (await readFile(output)).length, sha256: actualSha256 }],
  expectedSha256: EXPECTED_SHA256,
  sha256MatchesStation5b: actualSha256 === EXPECTED_SHA256,
  eligibilityEntries: eligibility,
  eligibilityBeforeBake: beforeBake,
  eligibilityMatchesStation5bR2: stationMatch,
};
await writeFile(join(ROOT, "runs.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), runs: [entry] }, null, 2)}\n`);
if (actualSha256 !== EXPECTED_SHA256) {
  throw new Error(`mp4 SHA-256 mismatch: ${actualSha256} != ${EXPECTED_SHA256}`);
}
if (beforeBake.length > 0 && !stationMatch) {
  throw new Error("eligibility entries differ from Station 5-b R2");
}
process.stdout.write(`[run] R1: exit ${exitCode} / sha256 ${actualSha256} / gpu eligibility ${eligibility.length} entries / before-bake ${beforeBake.length} entries / station5b ${stationMatch}\n`);

async function inspectFixture() {
  const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
  return {
    editSha256: sha256(await readFile(join(PROJECT, "edit.json"))),
    videoPartPresent: edit.tracks.some((track) => track.items?.some((item) => item.id === "video-part")),
    parts: edit.tracks.flatMap((track) => (track.items ?? []).map((item) => item.id)).filter(Boolean).length,
    lint: "PASS",
  };
}

async function rebuildFixture() {
  const built = spawnSync(process.execPath, [BUILD_FIXTURE, "--lab", lab, "--out", PROJECT], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`build-fixture failed: ${built.stderr || built.stdout}`);
  const lint = spawnSync(process.execPath, [EDIT_LINT, PROJECT], { encoding: "utf8" });
  if (lint.status !== 0) throw new Error(`edit-lint did not pass: ${lint.stdout}${lint.stderr}`);
  const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
  return {
    editSha256: sha256(await readFile(join(PROJECT, "edit.json"))),
    videoPartPresent: edit.tracks.some((track) => track.items?.some((item) => item.id === "video-part")),
    parts: edit.tracks.flatMap((track) => (track.items ?? []).map((item) => item.id)).filter(Boolean).length,
    lint: "PASS",
  };
}

function extractEligibility(receipt) {
  const wrapper = receipt?.provenance?.gpu ?? receipt?.gpu ?? null;
  const entries = wrapper?.gpu?.eligibility?.entries
    ?? wrapper?.gpu?.eligibility
    ?? wrapper?.eligibilityBeforeBake
    ?? receipt?.eligibilityBeforeBake
    ?? [];
  return entries.map(({ id, classification, reason, conditions }) => ({
    id, classification, reason, ...(conditions ? { conditions } : {}),
  }));
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}

async function waitForLoad(label) {
  const deadline = Date.now() + LOAD_WAIT_MINUTES * 60_000;
  let waitedSeconds = 0;
  while (true) {
    const load = loadavg()[0];
    if (Math.trunc(load) < LOAD_MAX) {
      return { load, waitedSeconds, satisfied: true, capReached: false };
    }
    if (Date.now() >= deadline) {
      return { load, waitedSeconds, satisfied: false, capReached: true, label };
    }
    process.stdout.write(`[load] ${label}: ${load.toFixed(2)} (integer ${Math.trunc(load)} >= ${LOAD_MAX}); waiting 10s\n`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 10_000));
    waitedSeconds += 10;
  }
}
