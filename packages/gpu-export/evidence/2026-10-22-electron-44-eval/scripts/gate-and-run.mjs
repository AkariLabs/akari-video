// 任意のコマンドを load gate（1 分 load の整数部 < 24・Electron プロセス 0）の後ろで
// `caffeinate -i` 付き・フォアグラウンドで 1 本だけ走らせる。待ちも実行もこのプロセスが待ち切る。
//
//   node scripts/gate-and-run.mjs --cwd <dir> --log <file> -- <command> [args...]
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { loadavg } from "node:os";
import { dirname, resolve } from "node:path";

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
if (separator < 0) throw new Error("usage: gate-and-run.mjs --cwd <dir> --log <file> -- <command> [args...]");
const options = { cwd: process.cwd(), log: null };
for (let index = 0; index < separator; index += 1) {
  const value = argv[index];
  if (value === "--cwd") options.cwd = resolve(argv[++index]);
  else if (value === "--log") options.log = resolve(argv[++index]);
  else if (value === "--load-max") options.loadMax = Number(argv[++index]);
  else throw new Error(`unknown argument: ${value}`);
}
const command = argv.slice(separator + 1);
const loadMax = options.loadMax ?? 24;
const startedGate = Date.now();
for (;;) {
  const load = Number(loadavg()[0].toFixed(2));
  const running = electronProcesses();
  if (load < loadMax && running.length === 0) {
    process.stdout.write(`[gate] open load=${load} waited=${((Date.now() - startedGate) / 1000).toFixed(1)}s\n`);
    break;
  }
  if (Date.now() - startedGate > 10 * 60_000) {
    process.stdout.write(`[gate] cap reached load=${load} electron=${running.length}; running anyway\n`);
    break;
  }
  process.stdout.write(`[gate] load=${load} electron=${running.length} waiting\n`);
  await new Promise((resolveSleep) => setTimeout(resolveSleep, 30_000));
}
if (options.log) await mkdir(dirname(options.log), { recursive: true });
const stream = options.log ? createWriteStream(options.log, { flags: "w" }) : null;
const env = { ...process.env };
for (const name of ["AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "AKARI_FORCE_GPU", "ELECTRON_OVERRIDE_DIST_PATH", "ELECTRON_RUN_AS_NODE"]) delete env[name];
const started = Date.now();
const code = await new Promise((resolveExit) => {
  const child = spawn("caffeinate", ["-i", ...command], { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const timer = setTimeout(() => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 30_000).unref(); }, 45 * 60_000);
  for (const source of [child.stdout, child.stderr]) {
    source.on("data", (chunk) => {
      if (stream) stream.write(chunk);
      else process.stdout.write(chunk);
    });
  }
  child.on("close", (exitCode) => { clearTimeout(timer); resolveExit(exitCode); });
  child.on("error", (error) => { stream?.write(`[runner] ${error.message}\n`); resolveExit(null); });
});
if (stream) await new Promise((resolveEnd) => stream.end(resolveEnd));
process.stdout.write(`[exit] ${code} in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
process.exitCode = code ?? 1;

function electronProcesses() {
  const outcome = spawnSync("ps", ["-Ao", "pid=,comm="], { encoding: "utf8" });
  return (outcome.stdout ?? "").split("\n").map((line) => line.trim())
    .filter((line) => /^\d+\s+/u.test(line)).map((line) => line.replace(/^\d+\s+/u, ""))
    .filter((path) => /Electron\.app\/Contents\/MacOS\/Electron$/u.test(path) || /\/electron-44\/.*\/Electron$/u.test(path));
}
