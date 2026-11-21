// I2 / I3 / I4 の実機比較: `--engine auto`（既定 = dom-isolated 無効）と `--engine osr`
// （分岐点 = 正）、およびフラグ有効時（AKARI_GPU_DOM_ISOLATED=1）の auto を可逆 PNG で書き出し、
// receipt を残す。
//
//   node scripts/run-optin.mjs
//
// 既定の auto は 3 つの script 断片を **部品ベイク**（OSR で部品だけ焼く）へ回し、
// script を持たない DOM 層の断片だけを DOM で描く。フラグ有効の auto は script 断片を
// iframe（dom-isolated）へ回す = R1 の従来動作。
// 出力は project-optin/exports/{auto,osr,auto-flag}（gitignore 済み）。
// receipt は絶対パスを含むので fixture-work-optin に置き、sanitize-optin.mjs で置換して
// receipts-optin/ に残す。
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(ROOT, '../../../..');
const PROJECT = join(ROOT, 'project-optin');
const RAW_RECEIPTS = join(ROOT, 'fixture-work-optin', 'receipts');
const RECEIPTS = join(ROOT, 'receipts-optin');

function run(label, args, { env = process.env } = {}) {
  const started = Date.now();
  const result = spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8', env });
  const ms = Date.now() - started;
  process.stdout.write(`\n### ${label} (${(ms / 1000).toFixed(1)}s, exit ${result.status})\n`);
  process.stdout.write((result.stdout ?? '').split('\n')
    .filter((line) => !line.startsWith('PROGRESS')).join('\n'));
  if (result.status !== 0) {
    process.stderr.write(result.stderr ?? '');
    throw new Error(`${label} failed (exit ${result.status})`);
  }
  return { ms, stdout: result.stdout ?? '' };
}

const renderCut = join(REPO, 'packages/render-cut/bin/render-cut.mjs');
const editLint = join(REPO, 'packages/edit-lint/bin/edit-lint.mjs');

// 既定の auto はフラグが無いことを保証する（呼び出し元の env を引き継がない）。
const defaultEnv = { ...process.env };
delete defaultEnv.AKARI_GPU_DOM_ISOLATED;
// フラグ有効の auto。Astra r4 の 3 条件は「フラグ有効時の既知の差」として契約に書く。
const flagEnv = { ...defaultEnv, AKARI_GPU_DOM_ISOLATED: '1' };

await rm(join(PROJECT, 'exports'), { recursive: true, force: true });
await rm(join(PROJECT, '.akari'), { recursive: true, force: true });
await rm(RECEIPTS, { recursive: true, force: true });
await mkdir(RECEIPTS, { recursive: true });
await mkdir(RAW_RECEIPTS, { recursive: true });

const lint = run('edit-lint（既定 = dom-isolated 無効）', [editLint, PROJECT, '--json'], { env: defaultEnv });
const lintJson = JSON.parse(lint.stdout);
const auto = run('R1: --engine auto --codec png（既定）',
  [renderCut, PROJECT, '--engine', 'auto', '--codec', 'png', '--out', 'exports/auto'], { env: defaultEnv });
await copyFile(join(PROJECT, '.akari', 'render.json'), join(RAW_RECEIPTS, 'R1-auto-default-render.json'));
await copyFile(join(PROJECT, '.akari', 'gpu-run.json'), join(RAW_RECEIPTS, 'R1-auto-default-gpu-run.json'));
const osr = run('R2: --engine osr --codec png（分岐点 = 比較の基準）',
  [renderCut, PROJECT, '--engine', 'osr', '--codec', 'png', '--out', 'exports/osr'], { env: defaultEnv });
await copyFile(join(PROJECT, '.akari', 'render.json'), join(RAW_RECEIPTS, 'R2-osr-render.json'));
const flag = run('R3: --engine auto --codec png（AKARI_GPU_DOM_ISOLATED=1）',
  [renderCut, PROJECT, '--engine', 'auto', '--codec', 'png', '--out', 'exports/auto-flag'], { env: flagEnv });
await copyFile(join(PROJECT, '.akari', 'render.json'), join(RAW_RECEIPTS, 'R3-auto-flag-render.json'));
await copyFile(join(PROJECT, '.akari', 'gpu-run.json'), join(RAW_RECEIPTS, 'R3-auto-flag-gpu-run.json'));

const readJson = async (name) => JSON.parse(await readFile(join(RAW_RECEIPTS, name), 'utf8'));
const autoRender = await readJson('R1-auto-default-render.json');
const autoGpu = await readJson('R1-auto-default-gpu-run.json');
const osrRender = await readJson('R2-osr-render.json');
const flagRender = await readJson('R3-auto-flag-render.json');
const flagGpu = await readJson('R3-auto-flag-gpu-run.json');

// receipt から比較に要る面だけを抜く（生の receipt は sanitize 後に残す）。
const pickRun = (render, gpu) => ({
  engine: render?.provenance?.engine ?? null,
  engineRequested: render?.provenance?.engine_requested ?? null,
  sink: render?.provenance?.sink ?? null,
  fallback: render?.provenance?.rasterizer?.attempts ?? null,
  bake: render?.provenance?.bake ?? null,
  bakeSkipped: render?.provenance?.bake_skipped ?? null,
  warnings: (render?.warnings ?? []).filter((line) => /bake|GPU export|OSR/i.test(line)),
  status: gpu?.status ?? null,
  framesCompleted: gpu?.framesCompleted ?? null,
  eligibility: (gpu?.eligibility?.entries ?? []).map((entry) => ({
    id: entry.id, classification: entry.classification, reason: entry.reason, conditions: entry.conditions,
  })),
  eligibilitySummary: gpu?.eligibility?.summary ?? null,
  domLayer: {
    runs: gpu?.domLayer?.runs ?? null,
    overlays: gpu?.domLayer?.overlays ?? null,
    policy: gpu?.domLayer?.policy ?? null,
    isolated: gpu?.domLayer?.isolated ?? null,
  },
});

const summary = {
  generatedAt: new Date().toISOString(),
  electron: autoGpu?.gpu?.electron ?? null,
  chromium: autoGpu?.gpu?.chromium ?? null,
  lint: {
    ms: lint.ms,
    verdict: lintJson.verdict ?? null,
    gate: lintJson.exportGate?.line ?? null,
  },
  runs: {
    R1: { command: '--engine auto --codec png（既定）', ms: auto.ms, ...pickRun(autoRender, autoGpu) },
    R2: {
      command: '--engine osr --codec png',
      ms: osr.ms,
      engine: osrRender?.provenance?.engine ?? null,
      verify: osrRender?.verify?.status ?? null,
    },
    R3: {
      command: '--engine auto --codec png（AKARI_GPU_DOM_ISOLATED=1）',
      ms: flag.ms,
      ...pickRun(flagRender, flagGpu),
    },
  },
};
process.stdout.write(`\n${JSON.stringify(summary, null, 2)}\n`);
await writeFile(join(ROOT, 'runs-optin.json'), `${JSON.stringify(summary, null, 2)}\n`);
