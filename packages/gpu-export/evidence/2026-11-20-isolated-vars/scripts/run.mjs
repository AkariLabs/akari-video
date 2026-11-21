// R1 の実機比較（Electron 同時 1 本）: 同じ project を `--engine auto`（GPU）と
// `--engine osr`（分岐点 = 正）で可逆 PNG に書き出し、receipt を残す。
//
//   node scripts/run.mjs
//
// 前提: repo 直下の node_modules/electron が 39.8.7。`--engine auto` が GPU に解決されること
// （dom-isolated 2 件）を gpu-run.json で確かめる。出力は `project/exports/{auto,osr}`（gitignore 済み）。
// 比較は compare.mjs。receipt は絶対パスを含むので、コミット前に sanitize する（FINDINGS 参照）。
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(ROOT, '../../../..');
const PROJECT = join(ROOT, 'project');
// 生の receipt は絶対パスを含むので fixture-work（gitignore 済み）へ置き、sanitize.mjs が
// 置換したものだけを receipts/ に残す。
const RAW_RECEIPTS = join(ROOT, 'fixture-work', 'receipts');
const RECEIPTS = join(ROOT, 'receipts');

const step = (label, args) => {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8' });
  const ms = Date.now() - started;
  process.stdout.write(`\n### ${label} (${(ms / 1000).toFixed(1)}s, exit ${result.status})\n`);
  process.stdout.write((result.stdout ?? '').split('\n')
    .filter((line) => !line.startsWith('PROGRESS')).join('\n'));
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? '');
    throw new Error(`${label} failed (exit ${result.status})`);
  }
  return { ms };
};

const renderCut = join(REPO, 'packages/render-cut/bin/render-cut.mjs');
const editLint = join(REPO, 'packages/edit-lint/bin/edit-lint.mjs');

// 修正前の 1 走（exports/auto-before）は消さない。
await rm(join(PROJECT, 'exports', 'auto'), { recursive: true, force: true });
await rm(join(PROJECT, 'exports', 'osr'), { recursive: true, force: true });
await rm(join(PROJECT, '.akari'), { recursive: true, force: true });
await rm(RECEIPTS, { recursive: true, force: true });
await mkdir(RECEIPTS, { recursive: true });
await mkdir(RAW_RECEIPTS, { recursive: true });

const lint = step('edit-lint PASS（書き出し前の必須条件）', [editLint, PROJECT]);
const auto = step('R1: --engine auto --codec png（GPU の dom-isolated 経路）',
  [renderCut, PROJECT, '--engine', 'auto', '--codec', 'png', '--out', 'exports/auto']);
await copyFile(join(PROJECT, '.akari', 'render.json'), join(RAW_RECEIPTS, 'R1-auto-render.json'));
await copyFile(join(PROJECT, '.akari', 'gpu-run.json'), join(RAW_RECEIPTS, 'R1-auto-gpu-run.json'));
const osr = step('R2: --engine osr --codec png（分岐点 = 比較の基準）',
  [renderCut, PROJECT, '--engine', 'osr', '--codec', 'png', '--out', 'exports/osr']);
await copyFile(join(PROJECT, '.akari', 'render.json'), join(RAW_RECEIPTS, 'R2-osr-render.json'));

const autoRender = JSON.parse(await readFile(join(RAW_RECEIPTS, 'R1-auto-render.json'), 'utf8'));
const autoGpu = JSON.parse(await readFile(join(RAW_RECEIPTS, 'R1-auto-gpu-run.json'), 'utf8'));
const osrRender = JSON.parse(await readFile(join(RAW_RECEIPTS, 'R2-osr-render.json'), 'utf8'));
const summary = {
  generatedAt: new Date().toISOString(),
  electron: autoGpu?.gpu?.electron ?? null,
  chromium: autoGpu?.gpu?.chromium ?? null,
  lint: { ms: lint.ms },
  runs: {
    R1: {
      command: '--engine auto --codec png',
      engine: autoRender?.provenance?.engine ?? null,
      engineRequested: autoRender?.provenance?.engine_requested ?? null,
      sink: autoRender?.provenance?.sink ?? null,
      fallback: autoRender?.provenance?.engine_fallback ?? null,
      ms: auto.ms,
      status: autoGpu?.status ?? null,
      framesCompleted: autoGpu?.framesCompleted ?? null,
    },
    R2: {
      command: '--engine osr --codec png',
      engine: osrRender?.provenance?.engine ?? null,
      ms: osr.ms,
      status: osrRender?.verify?.status ?? null,
    },
  },
  eligibility: (autoGpu?.eligibility?.entries ?? []).map((entry) => ({
    id: entry.id, classification: entry.classification, reason: entry.reason, conditions: entry.conditions,
  })),
  domLayer: {
    runs: autoGpu?.domLayer?.runs ?? null,
    overlays: autoGpu?.domLayer?.overlays ?? null,
    policy: autoGpu?.domLayer?.policy ?? null,
    isolated: autoGpu?.domLayer?.isolated ?? null,
  },
};
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
await writeFile(join(ROOT, 'runs.json'), `${JSON.stringify(summary, null, 2)}\n`);
