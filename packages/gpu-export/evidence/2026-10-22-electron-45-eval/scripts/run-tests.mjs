// テスト一式を 1 つの worktree で順に回し、スイートごとの pass / fail と落ちたテスト名を残す。
//
//   node scripts/run-tests.mjs --worktree <repo root> --label 39|45 [--only=gpu-export,...]
//
// 39 の基準線は主 worktree（node_modules/electron = 39.8.7）、45 は fixture-work/wt-45
// （node_modules/electron だけ 45.0.0 に差し替え）で同じコマンドを回す。
// Electron は同時に 1 つ。各スイートの前に pgrep と 1 分 load（整数部）< 24 を待ち（上限 10 分）、
// `caffeinate -i` で包む。待ちはすべてフォアグラウンド（このプロセスが待ち切る）。
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOGS = join(ROOT, "logs");
const MAX_LOAD = 24;
const GATE_WAIT_MS = 10 * 60_000;
const SUITE_TIMEOUT_MS = 45 * 60_000;

const SUITES = {
  "gpu-export": {
    cwd: "packages/gpu-export",
    args: ["npm", "test"],
    note: "Electron 3 本を含む全体（npm test）",
  },
  "gpu-export-zero-readback": {
    cwd: "packages/gpu-export",
    args: ["npm", "run", "assert-zero-readback"],
    note: "src に読み戻し API が無いことの検査",
  },
  "osr-export": {
    cwd: "packages/osr-export",
    args: ["npm", "test"],
    note: "OSR ランタイム全体",
  },
  "render-cut-part-bake": {
    cwd: "packages/render-cut",
    args: ["node", "--test", "--test-concurrency=1", "test/part-bake.test.mjs", "test/part-bake-cache.test.mjs", "test/export-gate.test.mjs"],
    note: "part-bake / part-bake-cache / export-gate の 3 ファイル",
  },
  "frame-engine": {
    cwd: "packages/frame-engine",
    args: ["npm", "test"],
    note: "build + test:unit + test:seek + test:golden",
  },
  "preview-server": {
    cwd: "packages/preview-server",
    args: ["npm", "test"],
    note: "browser 系を含む npm test",
  },
};

const options = parseArgs(process.argv.slice(2));
if (options.worktree === null || options.label === null) {
  process.stderr.write("usage: run-tests.mjs --worktree <repo root> --label 39|45 [--only=a,b]\n");
  process.exit(2);
}
await mkdir(LOGS, { recursive: true });

const electronVersion = readElectronVersion(options.worktree);
const suites = [];
for (const [name, suite] of Object.entries(SUITES)) {
  if (options.only !== null && !options.only.has(name)) continue;
  suites.push({ name, ...suite });
}
const resultsPath = join(LOGS, `test-results-${options.label}.json`);
const previous = await readJson(resultsPath);
const results = (previous?.suites ?? []).filter((entry) => !suites.some((suite) => suite.name === entry.name));
for (const suite of suites) results.push(await runSuite(suite));
await writeFile(resultsPath, `${JSON.stringify({
  generatedAt: new Date().toISOString(),
  label: options.label,
  worktree: options.worktree,
  electron: electronVersion,
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  suites: results.sort((left, right) => left.name.localeCompare(right.name, "en")),
}, null, 2)}\n`);
process.stdout.write(`\nwrote ${resultsPath}\n`);

async function runSuite(suite) {
  const startedAt = new Date().toISOString();
  const gate = await waitForGate(`${suite.name} gate`);
  const logPath = join(LOGS, `${options.label}-${suite.name}.log`);
  const command = [suite.args[0] === "npm" ? npmExecutable() : process.execPath, ...suite.args.slice(1)];
  const started = Date.now();
  process.stdout.write(`\n== [${options.label}] ${suite.name}: ${command.join(" ")} (load ${gate.load})\n`);
  const env = { ...process.env };
  for (const name of ["AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "AKARI_FORCE_GPU", "ELECTRON_OVERRIDE_DIST_PATH", "ELECTRON_RUN_AS_NODE"]) delete env[name];
  const outcome = await run(suite, command, env, logPath);
  const text = await readFile(logPath, "utf8").catch(() => "");
  const summary = parseSummary(text) ?? {};
  process.stdout.write(`   exit ${outcome.code} / ${((Date.now() - started) / 1000).toFixed(1)}s / tests ${summary.tests ?? "?"} pass ${summary.pass ?? "?"} fail ${summary.fail ?? "?"} skip ${summary.skipped ?? "?"}\n`);
  return {
    name: suite.name,
    note: suite.note,
    cwd: suite.cwd,
    command: command.map((value) => value.split(options.worktree).join("<wt>")).join(" "),
    startedAt,
    exitCode: outcome.code,
    signal: outcome.signal,
    timedOut: outcome.timedOut,
    seconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    electron: electronVersion,
    gate: { load: gate.load, waitedSeconds: Number(gate.waited.toFixed(1)), satisfied: gate.satisfied },
    summary: Object.keys(summary).length === 0 ? null : summary,
    failures: parseFailures(text),
    log: `logs/${options.label}-${suite.name}.log`,
  };
}

function npmExecutable() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

async function run(suite, command, env, logPath) {
  const stream = createWriteStream(logPath, { flags: "w" });
  let timedOut = false;
  const exit = await new Promise((resolveExit) => {
    const child = spawn("caffeinate", ["-i", ...command], { cwd: join(options.worktree, suite.cwd), env, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 30_000).unref(); }, SUITE_TIMEOUT_MS);
    const pipe = (source) => {
      source.on("data", (chunk) => { stream.write(chunk); });
      source.resume();
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on("close", (code, signal) => { clearTimeout(timer); resolveExit({ code, signal }); });
    child.on("error", (error) => { clearTimeout(timer); stream.write(`\n[runner] spawn error: ${error.message}\n`); resolveExit({ code: null, signal: null }); });
  });
  await new Promise((resolveEnd) => stream.end(resolveEnd));
  return { ...exit, timedOut };
}

async function waitForGate(label) {
  const started = Date.now();
  for (;;) {
    const current = Number(loadavg()[0].toFixed(2));
    const running = electronProcesses();
    if (current < MAX_LOAD && running.length === 0) {
      return { load: current, waited: (Date.now() - started) / 1000, satisfied: true };
    }
    if (Date.now() - started > GATE_WAIT_MS) {
      return { load: current, waited: (Date.now() - started) / 1000, satisfied: false };
    }
    process.stdout.write(`[gate] ${label}: load ${current} electron ${running.length}; waiting\n`);
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 30_000));
  }
}

export function electronProcesses() {
  // 実行ファイルのパス（ps の comm）が Electron 本体であるものだけを数える。`pgrep -f` だと
  // 待ちループやこの worktree のパス（2026-10-22-electron-45-eval）を自分で拾ってしまう。
  const outcome = spawnSync("ps", ["-Ao", "pid=,comm="], { encoding: "utf8" });
  return (outcome.stdout ?? "").split("\n")
    .map((line) => line.trim())
    .filter((line) => /^(\d+)\s+(.*)$/u.test(line))
    .map((line) => line.replace(/^(\d+)\s+/u, ""))
    .filter((command) => /Electron\.app\/Contents\/MacOS\/Electron$/u.test(command) || /\/electron-45\/.*\/Electron$/u.test(command));
}

export function parseSummary(text) {
  const summary = {};
  for (const match of text.matchAll(/^[^\n]*?ℹ\s+(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+(\d+(?:\.\d+)?)/gmu)) {
    summary[match[1]] = Number(match[2]);
  }
  return Object.keys(summary).length === 0 ? null : summary;
}

export function parseFailures(text) {
  const failures = [];
  for (const line of text.split("\n")) {
    // node --test の spec reporter: "✖ name (12.3ms)" / "  ✖ name"
    const match = /^\s*✖\s+(.*?)(?:\s+\(\d+(?:\.\d+)?m?s\))?$/u.exec(line);
    if (match) failures.push(match[1].trim());
  }
  return [...new Set(failures)];
}

function readElectronVersion(worktree) {
  for (const path of [join(worktree, "node_modules/electron/package.json"), join(worktree, "packages/gpu-export/node_modules/electron/package.json")]) {
    if (!existsSync(path)) continue;
    try { return JSON.parse(readFileSync(path, "utf8")).version ?? null; } catch { return null; }
  }
  return null;
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}

function parseArgs(argv) {
  const result = { worktree: null, label: null, only: null };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--worktree") result.worktree = resolve(argv[++index] ?? "");
    else if (value === "--label") result.label = argv[++index] ?? null;
    else if (value.startsWith("--only=")) result.only = new Set(value.slice("--only=".length).split(",").filter(Boolean));
    else throw new Error(`unknown argument: ${value}`);
  }
  return result;
}
