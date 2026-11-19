// R1 の画素比較: `--engine auto`（GPU の dom-isolated）と `--engine osr`（分岐点 = 正）の
// 可逆 PNG を同じコマで比べる。
//
//   node scripts/compare.mjs
//
// 見るもの:
//   1. ツマミ（`source.vars` の --accent / --size）: スウォッチの色と一辺の画素数。
//      既定値へ落ちると色が赤・一辺 80px になるので、色と寸法の両方で判定できる。
//   2. 断片の `[data-akari-active] .x, [data-no-timeline] .x` ゲート: 動く箱の左端と不透明度。
//      iframe にゲートが無いと 0% の姿勢（不透明 0.2・左端 320）で止まる。
//   3. 画面全体と矩形の MAD（平均絶対差・0–255）。
// 出力: compare.json（数値）と diffs/*.png（差分の可視化・2 枚まで）。
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodePng, pixelAt, rgbMad } from './shared/png-mad.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'project');
const AUTO = join(PROJECT, 'exports', 'auto');
const OSR = join(PROJECT, 'exports', 'osr');
const DIFFS = join(ROOT, 'diffs');
// `--gpu <dir>`（project からの相対）と `--out <file>` で、修正前の 1 走
// （exports/auto-before）も同じ物差しで測れる。
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const GPU_DIRECTORY = join(PROJECT, option('--gpu', 'exports/auto'));
const OUTPUT = join(ROOT, option('--out', 'compare.json'));
const LABEL = option('--label', null);
const WIDTH = 640;
const HEIGHT = 360;
// 30 コマ（1 秒）。ゲートの箱が動く途中と終端を含める。
const FRAMES = [1, 8, 15, 22, 30];
const SWATCH_REGION = { x: 24, y: 24, width: 240, height: 240 };
const GATE_REGION = { x: 300, y: 24, width: 280, height: 200 };
// 契約 §4（パリティ）と同じ床。矩形 MAD は 0.5 以下、色はチャンネル差 2 以下、寸法は 1px 以下。
const MAX_REGION_MAD = 0.5;
const MAX_CHANNEL_DELTA = 2;
const MAX_EDGE_DELTA_PX = 1;

await rm(DIFFS, { recursive: true, force: true });
await mkdir(DIFFS, { recursive: true });

const framePath = (directory, frame) => {
  for (const name of [`frame-${String(frame).padStart(5, '0')}.png`, `frame-${frame}.png`]) {
    const candidate = join(directory, name);
    if (spawnSync('test', ['-f', candidate]).status === 0) return candidate;
  }
  throw new Error(`missing frame ${frame} in ${directory}`);
};

// 領域内の「背景でない画素」の外接矩形。スウォッチはアクセント色（既定では赤）で塗られる。
function nonBackgroundBox(rgba, region, threshold = 30) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const [r, g, b] = pixelAt(rgba, x, y, WIDTH);
      if (r + g + b <= threshold) continue;
      count += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return count === 0 ? null : {
    left: minX, top: minY, right: maxX, bottom: maxY,
    width: maxX - minX + 1, height: maxY - minY + 1, pixels: count,
  };
}

// 緑の箱（#00ff00）の左端。不透明度が低いコマでも G が R/B より十分大きい。
function greenBox(rgba, region) {
  let minX = Infinity;
  let maxX = -1;
  let greenPixels = 0;
  let sumG = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const [r, g, b] = pixelAt(rgba, x, y, WIDTH);
      if (g > 40 && g > r + 30 && g > b + 30) {
        greenPixels += 1;
        sumG += g;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return greenPixels === 0
    ? { pixels: 0, left: null, meanGreen: null }
    : { pixels: greenPixels, left: minX, right: maxX, meanGreen: Math.round(sumG / greenPixels) };
}

const perFrame = [];
for (const frame of FRAMES) {
  const auto = decodePng(framePath(GPU_DIRECTORY, frame), WIDTH, HEIGHT);
  const osr = decodePng(framePath(OSR, frame), WIDTH, HEIGHT);
  const full = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT });
  const swatchRegion = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT, region: SWATCH_REGION });
  const gateRegion = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT, region: GATE_REGION });
  const autoSwatch = nonBackgroundBox(auto, SWATCH_REGION);
  const osrSwatch = nonBackgroundBox(osr, SWATCH_REGION);
  // (150,150) は「--size が効いていれば塗られる」点、(80,80) は既定の 80px でも塗られる点。
  // 前者が背景のままなら寸法が既定へ落ちており、後者の色が赤なら --accent が届いていない。
  const autoColor = pixelAt(auto, 150, 150, WIDTH);
  const osrColor = pixelAt(osr, 150, 150, WIDTH);
  const autoNearColor = pixelAt(auto, 80, 80, WIDTH);
  const osrNearColor = pixelAt(osr, 80, 80, WIDTH);
  const autoGate = greenBox(auto, GATE_REGION);
  const osrGate = greenBox(osr, GATE_REGION);
  perFrame.push({
    frame,
    fullScreenMad: full.meanAbsoluteDelta,
    swatchRegionMad: swatchRegion.meanAbsoluteDelta,
    gateRegionMad: gateRegion.meanAbsoluteDelta,
    swatch: {
      auto: { box: autoSwatch, color: autoColor },
      osr: { box: osrSwatch, color: osrColor },
      colorDelta: Math.max(...autoColor.map((value, index) => Math.abs(value - osrColor[index]))),
      nearColor: { auto: autoNearColor, osr: osrNearColor },
      nearColorDelta: Math.max(...autoNearColor.map((value, index) => Math.abs(value - osrNearColor[index]))),
      widthDelta: autoSwatch && osrSwatch ? Math.abs(autoSwatch.width - osrSwatch.width) : null,
      heightDelta: autoSwatch && osrSwatch ? Math.abs(autoSwatch.height - osrSwatch.height) : null,
    },
    gate: { auto: autoGate, osr: osrGate, leftDelta: autoGate.left !== null && osrGate.left !== null
      ? Math.abs(autoGate.left - osrGate.left) : null },
  });
}

// 差分画像（最初のコマと最後のコマだけ・原寸）。
async function writeDiff(frame) {
  const auto = decodePng(framePath(GPU_DIRECTORY, frame), WIDTH, HEIGHT);
  const osr = decodePng(framePath(OSR, frame), WIDTH, HEIGHT);
  const out = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let index = 0; index < WIDTH * HEIGHT; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      out[index * 4 + channel] = Math.min(255, Math.abs(auto[index * 4 + channel] - osr[index * 4 + channel]) * 8);
    }
    out[index * 4 + 3] = 255;
  }
  const raw = join(DIFFS, `.frame-${frame}.rgba`);
  await writeFile(raw, out);
  const png = join(DIFFS, `diff-frame-${String(frame).padStart(5, '0')}.png`);
  const encoded = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${WIDTH}x${HEIGHT}`, '-i', raw, '-frames:v', '1', png]);
  await rm(raw, { force: true });
  if (encoded.status !== 0) throw new Error(`diff encode failed: ${encoded.stderr}`);
  return `diffs/${png.slice(DIFFS.length + 1)}`;
}
const diffs = [await writeDiff(FRAMES[0]), await writeDiff(FRAMES.at(-1))];

const worst = (key) => Math.max(...perFrame.map((entry) => entry[key]));
const acceptance = {
  colorDelta: Math.max(...perFrame.map((entry) => entry.swatch.colorDelta)),
  widthDelta: Math.max(...perFrame.map((entry) => entry.swatch.widthDelta ?? Infinity)),
  gateLeftDelta: Math.max(...perFrame.map((entry) => entry.gate.leftDelta ?? Infinity)),
  swatchRegionMad: worst('swatchRegionMad'),
  gateRegionMad: worst('gateRegionMad'),
  fullScreenMad: worst('fullScreenMad'),
};
acceptance.pass = acceptance.colorDelta <= MAX_CHANNEL_DELTA
  && acceptance.widthDelta <= MAX_EDGE_DELTA_PX
  && acceptance.gateLeftDelta <= MAX_EDGE_DELTA_PX
  && acceptance.swatchRegionMad <= MAX_REGION_MAD
  && acceptance.gateRegionMad <= MAX_REGION_MAD;

const runs = JSON.parse(await readFile(join(ROOT, 'runs.json'), 'utf8'));
const result = {
  generatedAt: new Date().toISOString(),
  ...(LABEL ? { label: LABEL } : {}),
  inputs: {
    project: 'project',
    gpu: option('--gpu', 'exports/auto'),
    frames: FRAMES,
    width: WIDTH,
    height: HEIGHT,
    auto: runs.runs.R1.engine,
    osr: runs.runs.R2.engine,
    electron: runs.electron ?? null,
  },
  thresholds: {
    regionMad: MAX_REGION_MAD,
    channelDelta: MAX_CHANNEL_DELTA,
    edgeDeltaPx: MAX_EDGE_DELTA_PX,
  },
  eligibility: runs.eligibility,
  isolated: runs.domLayer?.isolated ?? null,
  perFrame,
  acceptance,
  diffs,
};
await writeFile(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ acceptance, perFrame }, null, 1)}\n`);
if (!acceptance.pass) process.exitCode = 1;
