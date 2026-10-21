// 部品ベイクキャッシュの実機 4 走（契約 §3）。fixture は 1 回だけ作り、キャッシュを残したまま
// ① auto（miss）→ ② auto（hit）→ ③ backface の HTML を 1 語変更して auto → ④ --bake-cache off
// を順に走らせる。Electron は同時 1 つ・各走の前に 1 分 load（整数部）< 24 を待つ（上限 10 分）。
//
//   node scripts/run.mjs --lab <internal>/lab/gpu-coresidence
//
// `fixture-work/` は gitignore。要点だけ runs.json / receipts / FINDINGS に残す。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { loadavg, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "fixture-work");
const LOGS = join(ROOT, "logs");
const RECEIPTS = join(ROOT, "receipts");
const STATION5 = join(ROOT, "..", "2026-10-21-part-bake");
const BUILD_FIXTURE = join(STATION5, "scripts", "build-fixture.mjs");
const RENDER_CUT = join(REPO, "packages/render-cut/bin/render-cut.mjs");
const EDIT_LINT = join(REPO, "packages/edit-lint/bin/edit-lint.mjs");

const args = process.argv.slice(2);
let lab = null;
let only = null;
let loadMax = 24;
let loadWaitMinutes = 10;
let rebuild = false;
for (let index = 0; index < args.length; index += 1) {
  const argument = args[index];
  if (argument === "--lab") lab = resolve(args[++index] ?? "");
  else if (argument.startsWith("--only=")) only = new Set(argument.slice("--only=".length).split(",").filter(Boolean));
  else if (argument.startsWith("--load-max=")) loadMax = Number(argument.slice("--load-max=".length));
  else if (argument.startsWith("--load-wait-min=")) loadWaitMinutes = Number(argument.slice("--load-wait-min=".length));
  else if (argument === "--rebuild") rebuild = true;
  else throw new Error(`unknown argument: ${argument}`);
}
if (!lab) throw new Error("usage: run.mjs --lab <internal>/lab/gpu-coresidence [--only=R1,...] [--rebuild]");

await mkdir(LOGS, { recursive: true });
await mkdir(RECEIPTS, { recursive: true });
const fixture = await ensureFixture();

let runs = (await readJson(join(ROOT, "runs.json")))?.runs ?? [];

const steps = {
  R1: {
    label: "① --engine auto（1 走目・期待: bake 4 件すべて miss）",
    command: () => [RENDER_CUT, PROJECT, "--engine", "auto", "--progress", "--out", "exports/cache-1.mp4"],
    output: "exports/cache-1.mp4",
    before: null,
  },
  R2: {
    label: "② --engine auto（2 走目・期待: 4 件すべて hit・bake 段 < 1 秒）",
    command: () => [RENDER_CUT, PROJECT, "--engine", "auto", "--progress", "--out", "exports/cache-2.mp4"],
    output: "exports/cache-2.mp4",
    before: null,
  },
  R3: {
    label: "③ css3d-backface.html の文字を 1 語変更して --engine auto（期待: backface だけ miss）",
    command: () => [RENDER_CUT, PROJECT, "--engine", "auto", "--progress", "--out", "exports/cache-3.mp4"],
    output: "exports/cache-3.mp4",
    before: async () => {
      const path = join(PROJECT, "overlays", "css3d-backface.html");
      const html = await readFile(path, "utf8");
      if (html.includes("FRONTIER")) return { changed: false, note: "already changed" };
      const changed = html.replace(/\bFRONT\b/u, "FRONTIER");
      if (changed === html) throw new Error("FRONT not found in css3d-backface.html");
      await writeFile(path, changed);
      return { changed: true, from: "FRONT", to: "FRONTIER" };
    },
  },
  R4: {
    label: "④ --bake-cache off（期待: 4 件 off・所要は ① 並み）",
    command: () => [RENDER_CUT, PROJECT, "--engine", "auto", "--progress", "--bake-cache", "off", "--out", "exports/cache-4.mp4"],
    output: "exports/cache-4.mp4",
    before: async () => {
      // ③ の 1 語変更を元へ戻し、① と同じ入力で「off は焼く」を測る（キャッシュは残したまま）。
      const path = join(PROJECT, "overlays", "css3d-backface.html");
      const html = await readFile(path, "utf8");
      if (!html.includes("FRONTIER")) return { reverted: false, note: "already original" };
      await writeFile(path, html.replace(/\bFRONTIER\b/u, "FRONT"));
      return { reverted: true, from: "FRONTIER", to: "FRONT" };
    },
  },
};

for (const [id, step] of Object.entries(steps)) {
  if (only !== null && !only.has(id)) continue;
  const entry = await record(id, step);
  runs = runs.filter((run) => run.id !== id);
  runs.push(entry);
  runs.sort((left, right) => String(left.id).localeCompare(String(right.id), "en"));
  await writeRuns(runs, fixture);
}

const finalRuns = (await readJson(join(ROOT, "runs.json")))?.runs ?? runs;
await writeRuns(finalRuns, fixture, { compare: await compare(finalRuns) });
await sanitize();
process.stdout.write("[run] done\n");

async function ensureFixture() {
  const present = existsSync(join(PROJECT, "edit.json"));
  if (!present || rebuild) {
    // キャッシュを残すため、fixture の作り直しは最初の 1 回だけ（--rebuild で明示）。
    await rm(join(PROJECT, ".akari", "cache", "part-bake"), { recursive: true, force: true });
    await rm(join(PROJECT, "exports"), { recursive: true, force: true });
    const built = spawnSync(process.execPath, [BUILD_FIXTURE, "--lab", lab, "--out", PROJECT], { encoding: "utf8", stdio: "inherit" });
    if (built.status !== 0) throw new Error(`build-fixture failed (exit ${built.status})`);
  }
  const lint = spawnSync(process.execPath, [EDIT_LINT, PROJECT], { encoding: "utf8" });
  if (lint.status !== 0) throw new Error(`edit-lint did not pass: ${lint.stdout}${lint.stderr}`);
  const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
  return {
    path: "<fixture>",
    built: !present || rebuild,
    editSha256: sha256File(join(PROJECT, "edit.json")),
    parts: edit.tracks.flatMap((track) => (track.items ?? []).map((item) => item.id)),
    lint: "PASS",
  };
}

async function record(id, step) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const gate = await waitForLoad(`${id} load gate`);
  let entry;
  try {
    const before = await step.before?.() ?? null;
    const outcome = await runCommand(id, step.command());
    if (existsSync(join(PROJECT, ".akari", "render.json"))) {
      await copyFile(join(PROJECT, ".akari", "render.json"), join(RECEIPTS, `${id}.json`));
    }
    entry = {
      id,
      label: step.label,
      startedAt,
      ...outcome,
      before,
      receipt: await summarizeReceipt(id),
      output: await outputRecord(step.output),
      durationSeconds: round((Date.now() - started) / 1000, 1),
      load: { before: gate.load, waitedSeconds: round(gate.waitedSeconds, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
    };
  } catch (error) {
    entry = {
      id,
      label: step.label,
      startedAt,
      error: String(error?.stack ?? error),
      exitCode: null,
      durationSeconds: round((Date.now() - started) / 1000, 1),
      load: { before: gate.load, waitedSeconds: round(gate.waitedSeconds, 1), gateSatisfied: gate.satisfied, capReached: gate.capReached },
    };
  }
  process.stdout.write(`[run] ${id}: exit ${entry.exitCode} / ${entry.durationSeconds}s / bake ${entry.bakeStageMs ?? "-"}ms\n`);
  return entry;
}

async function runCommand(id, commandArgs) {
  const logPath = join(LOGS, `${id}.log`);
  const stream = createWriteStream(logPath, { flags: "w" });
  const tail = [];
  const events = [];
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.AKARI_FORCE_GPU;
  delete env.AKARI_OSR_ELECTRON;
  delete env.AKARI_EXPORT_ALLOW_DESKTOP;
  const started = Date.now();
  let bakeStartAt = null;
  let bakeEndAt = null;
  const cacheHits = [];
  const bakeStarts = [];
  const bakeEnds = [];
  const exit = await new Promise((resolveExit) => {
    const child = spawn("caffeinate", ["-i", process.execPath, ...commandArgs], { cwd: REPO, env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      tail.push("[runner] timeout; sending SIGTERM");
      child.kill("SIGTERM");
    }, 30 * 60_000);
    const onLine = (rawLine) => {
      const line = rawLine.replace(/\r$/u, "");
      tail.push(redact(line));
      if (tail.length > 100) tail.shift();
      if (line.includes("PROGRESS stage=bake")) events.push({ at: Date.now() - started, line: redact(line) });
      if (line === "PROGRESS stage=bake status=start") bakeStartAt = Date.now();
      else if (line === "PROGRESS stage=bake status=end") bakeEndAt = Date.now();
      else if (/status=cache-hit/u.test(line)) cacheHits.push(overlayOf(line));
      else if (/PROGRESS stage=bake overlay=.*status=start/u.test(line)) bakeStarts.push(overlayOf(line));
      else if (/PROGRESS stage=bake overlay=.*status=end/u.test(line)) bakeEnds.push(overlayOf(line));
    };
    const pipe = (source) => {
      let buffered = "";
      source.on("data", (chunk) => {
        stream.write(chunk);
        buffered += chunk.toString();
        const lines = buffered.split("\n");
        buffered = lines.pop() ?? "";
        for (const line of lines) onLine(line);
      });
      source.on("end", () => {
        if (buffered) onLine(buffered);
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
    command: ["caffeinate", "-i", process.execPath, ...commandArgs].map(redact).join(" "),
    commandSeconds: round((Date.now() - started) / 1000, 1),
    exitCode: exit.code,
    signal: exit.signal,
    log: rel(logPath),
    bakeStageMs: bakeStartAt === null || bakeEndAt === null ? null : bakeEndAt - bakeStartAt,
    cacheHits,
    bakedOverlays: bakeStarts,
    bakeEnds,
    bakeEvents: events,
    stdoutTail: tail.filter((line) => line.startsWith("PROGRESS frame=") === false).slice(-20),
  };
}

function overlayOf(line) {
  return /overlay=([^\s]+)/u.exec(line)?.[1] ?? null;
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
    process.stdout.write(`[run] ${label}: load ${current} >= ${loadMax}; waiting 30s\n`);
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 30_000));
  }
}

function loadValue() {
  return Number(loadavg()[0].toFixed(2));
}

async function summarizeReceipt(id) {
  const state = await readJson(join(RECEIPTS, `${id}.json`));
  if (!state) return null;
  const immutable = state.render_receipt?.path ? await readJson(join(PROJECT, state.render_receipt.path)) : null;
  const gpuWrapper = state.provenance?.gpu ?? null;
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    verifyVerdict: state.verify?.verdict ?? null,
    bake: (state.provenance?.bake ?? []).map((entry) => ({
      overlayId: entry.overlayId,
      cache: entry.cache ?? null,
      cacheKey: entry.cacheKey ?? null,
      frames: entry.frames,
      ms: entry.ms,
      bytes: entry.bytes,
      sha256: entry.sha256,
      src: entry.src,
    })),
    bakeTotalMs: (state.provenance?.bake ?? []).reduce((sum, entry) => sum + (Number(entry.ms) || 0), 0),
    bakeFailures: state.provenance?.bake_failures ?? null,
    degradedAfterBake: gpuWrapper?.gpu?.eligibility?.filter((entry) => entry.classification === "degraded").length ?? null,
    declaredBakeInputs: (immutable?.inputs ?? []).filter((input) => String(input.role ?? "").startsWith("bake:"))
      .map((input) => ({ role: input.role, sha256: input.sha256, path: input.path })),
    planFrames: state.plan?.predicted_frames ?? null,
  };
}

async function outputRecord(path) {
  const absolute = join(PROJECT, path);
  if (!existsSync(absolute)) return { path, missing: true };
  return { path, bytes: (await readFile(absolute)).length, sha256: sha256File(absolute) };
}

async function compare(runs) {
  const byId = new Map(runs.map((run) => [run.id, run]));
  const sha = (id) => byId.get(id)?.output?.sha256 ?? null;
  const cacheOf = (id) => (byId.get(id)?.receipt?.bake ?? []).map((entry) => `${entry.overlayId}:${entry.cache}`);
  const bakeMs = (id) => byId.get(id)?.bakeStageMs ?? null;
  const checks = [
    { name: "① の bake は 4 件すべて miss", pass: cacheOf("R1").length === 4 && cacheOf("R1").every((value) => value.endsWith(":miss")), actual: cacheOf("R1") },
    { name: "② の bake は 4 件すべて hit", pass: cacheOf("R2").length === 4 && cacheOf("R2").every((value) => value.endsWith(":hit")), actual: cacheOf("R2") },
    { name: "② の bake 段 < 1,000 ms", pass: Number.isFinite(bakeMs("R2")) && bakeMs("R2") < 1000, actual: `${bakeMs("R2")} ms` },
    { name: "① と ② の mp4 が SHA-256 一致", pass: sha("R1") !== null && sha("R1") === sha("R2"), actual: { R1: sha("R1"), R2: sha("R2") } },
    { name: "③ は backface だけ miss・他 3 件 hit", pass: cacheOf("R3").includes("css3d-backface:miss") && cacheOf("R3").filter((value) => value.endsWith(":hit")).length === 3, actual: cacheOf("R3") },
    { name: "④ の bake は 4 件すべて off", pass: cacheOf("R4").length === 4 && cacheOf("R4").every((value) => value.endsWith(":off")), actual: cacheOf("R4") },
    { name: "① と ④ の mp4 が SHA-256 一致", pass: sha("R1") !== null && sha("R1") === sha("R4"), actual: { R1: sha("R1"), R4: sha("R4") } },
    { name: "③ の mp4 は ① と異なる（backface の文字を変えた）", pass: sha("R3") !== null && sha("R1") !== sha("R3"), actual: { R1: sha("R1"), R3: sha("R3") } },
  ];
  return {
    checks,
    passed: checks.every((check) => check.pass),
    bakeStageMs: { R1: bakeMs("R1"), R2: bakeMs("R2"), R3: bakeMs("R3"), R4: bakeMs("R4") },
    totalSeconds: Object.fromEntries(["R1", "R2", "R3", "R4"].map((id) => [id, byId.get(id)?.durationSeconds ?? null])),
  };
}

async function writeRuns(runs, fixtureInfo, extra = {}) {
  await writeFile(join(ROOT, "runs.json"), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    environment: {
      platform: `${process.platform} ${process.arch}`,
      node: process.version,
      electron: readFileSync(join(REPO, "node_modules", "electron", "dist", "version"), "utf8").trim(),
      ffmpeg: spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout?.split("\n")[0] ?? null,
      cpus: loadavg().length,
      loadAtStart: loadavg().map((value) => Number(value.toFixed(2))),
      width: 1920, height: 1080, fps: 30, durationSeconds: 12,
    },
    fixture: fixtureInfo,
    runs,
    ...extra,
  }, null, 2)}\n`);
}

// receipts の絶対パスを <public> / <evidence> / <fixture> / <home> / <lab> に置換する。
async function sanitize() {
  // 長い（深い）パスから先に置換する。ROOT を先に置換すると PROJECT が
  // `<evidence>/fixture-work` になってしまう。
  const replacements = [
    ["<evidence>/fixture-work", "<fixture>"],
    [PROJECT, "<fixture>"],
    [ROOT, "<evidence>"],
    [REPO, "<public>"],
    [lab, "<lab>"],
    [homedir(), "<home>"],
  ].filter(([from]) => typeof from === "string" && from !== "");
  for (const name of await readdir(RECEIPTS)) {
    if (!name.endsWith(".json")) continue;
    const path = join(RECEIPTS, name);
    let text = await readFile(path, "utf8");
    const before = text;
    for (const [from, to] of replacements) text = text.split(from).join(to);
    if (text !== before) await writeFile(path, text);
  }
}

function round(value, digits = 1) {
  return value === null || value === undefined ? null : Number(value.toFixed(digits));
}

function rel(path) {
  return path.slice(REPO.length + 1).split("\\").join("/");
}

function redact(value) {
  return String(value).split(REPO).join("<public>").split(ROOT).join("<evidence>").split(PROJECT).join("<fixture>").split(lab).join("<lab>");
}

function sha256File(path) {
  return spawnSync("shasum", ["-a", "256", path], { encoding: "utf8" }).stdout.trim().split(/\s+/)[0];
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
