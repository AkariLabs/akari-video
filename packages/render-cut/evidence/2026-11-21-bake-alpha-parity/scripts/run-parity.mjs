// 実機の A 対 B: `--engine auto`（= 部品ベイク）と `--engine osr`（正）を可逆 PNG で書き出し、
// 画素を比べる。receipt は絶対パスを落として `receipts/` に残す。
//
//   node scripts/run-parity.mjs
//
// `--bake-cache off` でキャッシュを読まず・書かない（同じ入力の焼き直しを必ず行う）。
// 出力は project/exports/{auto,osr}（gitignore 済み）。数値は compare.json。
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(ROOT, "../../../..");
const PROJECT = join(ROOT, "project");
const RAW_RECEIPTS = join(ROOT, "receipts-raw");
const RECEIPTS = join(ROOT, "receipts");
const HOME = process.env.HOME ?? "";

function run(label, args, { env = process.env } = {}) {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: REPO, encoding: "utf8", env });
  const ms = Date.now() - started;
  process.stdout.write(`\n### ${label} (${(ms / 1000).toFixed(1)}s, exit ${result.status})\n`);
  process.stdout.write((result.stdout ?? "").split("\n").filter((line) => !line.startsWith("PROGRESS frame=")).join("\n"));
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? "");
    throw new Error(`${label} failed (exit ${result.status})`);
  }
  return { ms, stdout: result.stdout ?? "" };
}

// 呼び出し元の env を引き継がない（AKARI_GPU_DOM_ISOLATED などを立てない）。
const env = { ...process.env };
delete env.AKARI_GPU_DOM_ISOLATED;
delete env.AKARI_OSR_ELECTRON;
delete env.AKARI_EXPORT_ALLOW_DESKTOP;
delete env.AKARI_FORCE_GPU;

await rm(join(PROJECT, "exports"), { recursive: true, force: true });
await rm(join(PROJECT, ".akari", "render-tmp"), { recursive: true, force: true });
await rm(RAW_RECEIPTS, { recursive: true, force: true });
await rm(RECEIPTS, { recursive: true, force: true });
await mkdir(RAW_RECEIPTS, { recursive: true });
await mkdir(RECEIPTS, { recursive: true });

const renderCut = join(REPO, "packages/render-cut/bin/render-cut.mjs");
const editLint = join(REPO, "packages/edit-lint/bin/edit-lint.mjs");

const lint = run("edit-lint", [editLint, PROJECT, "--json"], { env });
const lintJson = JSON.parse(lint.stdout);
const auto = run("--engine auto --codec png --bake-cache off",
  [renderCut, PROJECT, "--engine", "auto", "--codec", "png", "--out", "exports/auto", "--bake-cache", "off"], { env });
await copyFile(join(PROJECT, ".akari", "render.json"), join(RAW_RECEIPTS, "auto-render.json"));
await copyFile(join(PROJECT, ".akari", "gpu-run.json"), join(RAW_RECEIPTS, "auto-gpu-run.json"));
const osr = run("--engine osr --codec png",
  [renderCut, PROJECT, "--engine", "osr", "--codec", "png", "--out", "exports/osr"], { env });
await copyFile(join(PROJECT, ".akari", "render.json"), join(RAW_RECEIPTS, "osr-render.json"));
await copyFile(join(PROJECT, ".akari", "osr-run.json"), join(RAW_RECEIPTS, "osr-run.json"));

// 絶対パスを落とす。環境依存のユーザー名・作業場所を公開リポへ残さない。
const rules = [[PROJECT, "<project>"], [REPO, "<repo>"], [HOME, "<home>"]];
for (const name of ["auto-render.json", "auto-gpu-run.json", "osr-render.json", "osr-run.json"]) {
  let text = await readFile(join(RAW_RECEIPTS, name), "utf8");
  for (const [from, to] of rules) if (from) text = text.replaceAll(from, to);
  const leaked = text.match(/\/Users\/[^"\s]+/gu);
  if (leaked) throw new Error(`${name} still contains absolute paths: ${leaked.slice(0, 3).join(", ")}`);
  await writeFile(join(RECEIPTS, name), text.endsWith("\n") ? text : `${text}\n`);
}

const compare = run("compare-parity", [join(ROOT, "scripts/compare-parity.mjs"),
  "--auto", "exports/auto", "--osr", "exports/osr", "--out", "compare.json", "--label", "after"], { env });

const autoRender = JSON.parse(await readFile(join(RAW_RECEIPTS, "auto-render.json"), "utf8"));
const autoGpu = JSON.parse(await readFile(join(RAW_RECEIPTS, "auto-gpu-run.json"), "utf8"));
const osrRender = JSON.parse(await readFile(join(RAW_RECEIPTS, "osr-render.json"), "utf8"));
const summary = {
  generatedAt: new Date().toISOString(),
  electron: autoGpu?.gpu?.electron ?? null,
  chromium: autoGpu?.gpu?.chromium ?? null,
  lint: { verdict: lintJson.verdict ?? null },
  runs: {
    auto: {
      ms: auto.ms,
      engine: autoRender?.provenance?.engine ?? null,
      engineRequested: autoRender?.provenance?.engine_requested ?? null,
      bake: (autoRender?.provenance?.bake ?? []).map((entry) => ({
        overlayId: entry.overlayId, reason: entry.reason, conditions: entry.conditions,
        frames: entry.frames, cache: entry.cache, cacheKey: entry.cacheKey,
        osrLauncherTier: entry.osrLauncherTier,
      })),
      bakeSkipped: autoRender?.provenance?.bake_skipped ?? null,
      warnings: autoRender?.warnings ?? [],
    },
    osr: { ms: osr.ms, engine: osrRender?.provenance?.engine ?? null, verify: osrRender?.verify?.verdict ?? null },
  },
  compare: JSON.parse(await readFile(join(ROOT, "compare.json"), "utf8")).worst,
  pass: JSON.parse(await readFile(join(ROOT, "compare.json"), "utf8")).pass,
};
await writeFile(join(ROOT, "runs.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
if (!summary.pass) process.exitCode = 1;
