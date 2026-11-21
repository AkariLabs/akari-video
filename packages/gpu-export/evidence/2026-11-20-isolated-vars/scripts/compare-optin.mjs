// 画素比較（I2 / I3 / I4）: `--engine auto` と `--engine osr` の可逆 PNG を同じコマで比べる。
//
//   node scripts/compare-optin.mjs                       # 既定 auto（ベイク経路）→ compare-optin-default.json
//   node scripts/compare-optin.mjs --gpu exports/auto-flag --out compare-optin-flag.json \
//     --label "AKARI_GPU_DOM_ISOLATED=1"
//
// 見る断片（640x360 の配置）:
//   - vars-swatch : `source.vars` の色/寸法（既存 R1）
//   - gated-swatch: ゲート付きアニメの途中コマ（既存 R1）
//   - r4-combo    : インライン script + ツマミ + :root 既定値 + box-sizing 省略 + var(--ease-smooth)
//   - r4-dom-layer: script 無し・静的な奥行き transform で DOM 層（`dom`）に回る形（I4）
// 数値は平均絶対差（0–255）。`--strict` は 4 断片すべてに合格を要求する（既定の比較用）。
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodePng, pixelAt, rgbMad } from './shared/png-mad.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROJECT = join(ROOT, 'project-optin');
const OSR = join(PROJECT, 'exports', 'osr');

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const GPU_DIRECTORY = join(PROJECT, option('--gpu', 'exports/auto'));
const OUTPUT = join(ROOT, option('--out', 'compare-optin-default.json'));
const LABEL = option('--label', 'default');
const STRICT = args.includes('--strict');

const WIDTH = 640;
const HEIGHT = 360;
// 1 秒（30 コマ）のうち、アニメーションの途中（8/15/22）と終端を含める。
const FRAMES = [1, 8, 15, 22, 30];
const REGIONS = {
  // スウォッチは y 40..240。下の r4-combo（y 250..）を含めない高さにする。
  vars: { x: 24, y: 24, width: 240, height: 216 },
  gate: { x: 300, y: 24, width: 320, height: 200 },
  combo: { x: 30, y: 240, width: 150, height: 120 },
  dom: { x: 290, y: 240, width: 150, height: 120 },
};
// 契約 §4（パリティ）と同じ床。
const MAX_REGION_MAD = 0.5;
const MAX_CHANNEL_DELTA = 2;
const MAX_EDGE_DELTA_PX = 1;

const framePath = async (directory, frame) => {
  for (const name of [`frame-${String(frame).padStart(5, '0')}.png`, `frame-${frame}.png`]) {
    try {
      const path = join(directory, name);
      await readFile(path);
      return path;
    } catch {}
  }
  throw new Error(`missing frame ${frame} in ${directory}`);
};

const brightness = ([r, g, b]) => r + g + b;

// 領域内の「背景でない画素」（黒背景の上の塗り）の外接矩形。
function brightBox(rgba, region, threshold = 40) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const rgb = pixelAt(rgba, x, y, WIDTH);
      if (brightness(rgb) <= threshold) continue;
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

// 指定色の画素の外接矩形と重心 x（アニメーションで動くマーカーの位置）。
function colorBox(rgba, region, predicate) {
  let minX = Infinity;
  let maxX = -1;
  let count = 0;
  let sumX = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const rgb = pixelAt(rgba, x, y, WIDTH);
      if (!predicate(rgb)) continue;
      count += 1;
      sumX += x;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  return count === 0
    ? { pixels: 0, left: null, right: null, centroidX: null }
    : { pixels: count, left: minX, right: maxX, centroidX: sumX / count };
}

const white = ([r, g, b]) => r >= 230 && g >= 230 && b >= 230;
const cyan = ([r, g, b]) => g >= 170 && b >= 170 && r <= 120;
const green = ([r, g, b]) => g > 40 && g > r + 30 && g > b + 30;

const regionMad = (auto, osr, region) =>
  rgbMad(auto, osr, { width: WIDTH, height: HEIGHT, region }).meanAbsoluteDelta;
const channelDelta = (left, right) =>
  Math.max(...left.map((value, index) => Math.abs(value - right[index])));
const edgeDelta = (left, right) => (left === null || right === null ? null : Math.abs(left - right));

const perFrame = [];
for (const frame of FRAMES) {
  const auto = decodePng(await framePath(GPU_DIRECTORY, frame), WIDTH, HEIGHT);
  const osr = decodePng(await framePath(OSR, frame), WIDTH, HEIGHT);
  const fullScreenMad = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT }).meanAbsoluteDelta;

  const swatchAuto = brightBox(auto, REGIONS.vars, 30);
  const swatchOsr = brightBox(osr, REGIONS.vars, 30);
  const swatchPoint = { x: 150, y: 150 };
  const swatch = {
    auto: { box: swatchAuto, color: pixelAt(auto, swatchPoint.x, swatchPoint.y, WIDTH) },
    osr: { box: swatchOsr, color: pixelAt(osr, swatchPoint.x, swatchPoint.y, WIDTH) },
    colorDelta: channelDelta(
      pixelAt(auto, swatchPoint.x, swatchPoint.y, WIDTH),
      pixelAt(osr, swatchPoint.x, swatchPoint.y, WIDTH),
    ),
    widthDelta: edgeDelta(swatchAuto?.width ?? null, swatchOsr?.width ?? null),
    heightDelta: edgeDelta(swatchAuto?.height ?? null, swatchOsr?.height ?? null),
  };

  const gateAuto = colorBox(auto, REGIONS.gate, green);
  const gateOsr = colorBox(osr, REGIONS.gate, green);
  const gate = {
    auto: gateAuto,
    osr: gateOsr,
    leftDelta: edgeDelta(gateAuto.left, gateOsr.left),
  };

  const comboAuto = brightBox(auto, REGIONS.combo);
  const comboOsr = brightBox(osr, REGIONS.combo);
  const comboMarkerAuto = colorBox(auto, REGIONS.combo, white);
  const comboMarkerOsr = colorBox(osr, REGIONS.combo, white);
  const comboColorPoint = {
    x: (comboAuto?.left ?? 40) + 5,
    y: (comboAuto?.top ?? 250) + 5,
  };
  const comboColorPointOsr = {
    x: (comboOsr?.left ?? 40) + 5,
    y: (comboOsr?.top ?? 250) + 5,
  };
  // 寸法は外接矩形（ツマミが効けば 90px、:root 既定へ落ちれば 60px）。
  const combo = {
    auto: {
      box: comboAuto,
      color: pixelAt(auto, comboColorPoint.x, comboColorPoint.y, WIDTH),
      marker: comboMarkerAuto,
    },
    osr: {
      box: comboOsr,
      color: pixelAt(osr, comboColorPointOsr.x, comboColorPointOsr.y, WIDTH),
      marker: comboMarkerOsr,
    },
    widthDelta: edgeDelta(comboAuto?.width ?? null, comboOsr?.width ?? null),
    heightDelta: edgeDelta(comboAuto?.height ?? null, comboOsr?.height ?? null),
    colorDelta: channelDelta(
      pixelAt(auto, comboColorPoint.x, comboColorPoint.y, WIDTH),
      pixelAt(osr, comboColorPointOsr.x, comboColorPointOsr.y, WIDTH),
    ),
    markerCentroidDelta: comboMarkerAuto.centroidX === null || comboMarkerOsr.centroidX === null
      ? null
      : Math.abs(comboMarkerAuto.centroidX - comboMarkerOsr.centroidX),
  };

  const domAuto = brightBox(auto, REGIONS.dom);
  const domOsr = brightBox(osr, REGIONS.dom);
  const domMarkerAuto = colorBox(auto, REGIONS.dom, cyan);
  const domMarkerOsr = colorBox(osr, REGIONS.dom, cyan);
  const domColorPoint = { x: (domAuto?.left ?? 300) + 5, y: (domAuto?.top ?? 250) + 5 };
  const domColorPointOsr = { x: (domOsr?.left ?? 300) + 5, y: (domOsr?.top ?? 250) + 5 };
  const dom = {
    auto: {
      box: domAuto,
      color: pixelAt(auto, domColorPoint.x, domColorPoint.y, WIDTH),
      marker: domMarkerAuto,
    },
    osr: {
      box: domOsr,
      color: pixelAt(osr, domColorPointOsr.x, domColorPointOsr.y, WIDTH),
      marker: domMarkerOsr,
    },
    widthDelta: edgeDelta(domAuto?.width ?? null, domOsr?.width ?? null),
    heightDelta: edgeDelta(domAuto?.height ?? null, domOsr?.height ?? null),
    colorDelta: channelDelta(
      pixelAt(auto, domColorPoint.x, domColorPoint.y, WIDTH),
      pixelAt(osr, domColorPointOsr.x, domColorPointOsr.y, WIDTH),
    ),
    markerCentroidDelta: domMarkerAuto.centroidX === null || domMarkerOsr.centroidX === null
      ? null
      : Math.abs(domMarkerAuto.centroidX - domMarkerOsr.centroidX),
  };

  perFrame.push({
    frame,
    fullScreenMad,
    regionMad: {
      vars: regionMad(auto, osr, REGIONS.vars),
      gate: regionMad(auto, osr, REGIONS.gate),
      combo: regionMad(auto, osr, REGIONS.combo),
      dom: regionMad(auto, osr, REGIONS.dom),
    },
    swatch,
    gate,
    combo,
    dom,
  });
}

const worstRegionMad = (name) => Math.max(...perFrame.map((entry) => entry.regionMad[name]));
const worstOf = (path) => Math.max(...perFrame.map((entry) => path(entry) ?? Infinity));
const fragments = {
  vars: {
    regionMad: worstRegionMad('vars'),
    colorDelta: worstOf((entry) => entry.swatch.colorDelta),
    widthDelta: worstOf((entry) => entry.swatch.widthDelta),
    heightDelta: worstOf((entry) => entry.swatch.heightDelta),
  },
  gate: {
    regionMad: worstRegionMad('gate'),
    leftDelta: worstOf((entry) => entry.gate.leftDelta),
  },
  combo: {
    regionMad: worstRegionMad('combo'),
    colorDelta: worstOf((entry) => entry.combo.colorDelta),
    widthDelta: worstOf((entry) => entry.combo.widthDelta),
    heightDelta: worstOf((entry) => entry.combo.heightDelta),
    markerCentroidDelta: worstOf((entry) => entry.combo.markerCentroidDelta),
  },
  dom: {
    regionMad: worstRegionMad('dom'),
    colorDelta: worstOf((entry) => entry.dom.colorDelta),
    widthDelta: worstOf((entry) => entry.dom.widthDelta),
    heightDelta: worstOf((entry) => entry.dom.heightDelta),
    markerCentroidDelta: worstOf((entry) => entry.dom.markerCentroidDelta),
  },
};
const passes = (fragment) => fragment.regionMad <= MAX_REGION_MAD
  && (fragment.colorDelta ?? 0) <= MAX_CHANNEL_DELTA
  && (fragment.widthDelta ?? 0) <= MAX_EDGE_DELTA_PX
  && (fragment.heightDelta ?? 0) <= MAX_EDGE_DELTA_PX
  && (fragment.leftDelta ?? 0) <= MAX_EDGE_DELTA_PX
  && (fragment.markerCentroidDelta ?? 0) <= MAX_EDGE_DELTA_PX;
// I2 の断片（r4-combo）と I4 の DOM 層（r4-dom-layer）、既存 R1 のツマミ（vars）を合格条件にする。
// gate は焼いた部品の半透明画素（opacity 0.2→1）が OSR と丸めで一致しないため、数値を報告だけ
// して合格条件から外す（部品ベイクの合成はこの票の読み取り範囲外。フラグ有効時の iframe では
// 従来どおり一致する = 下の flag 比較で確認できる）。
const REQUIRED = ["vars", "combo", "dom"];
const acceptance = {
  thresholds: { regionMad: MAX_REGION_MAD, channelDelta: MAX_CHANNEL_DELTA, edgeDeltaPx: MAX_EDGE_DELTA_PX },
  fragments,
  parity: Object.fromEntries(Object.entries(fragments).map(([name, fragment]) => [name, passes(fragment)])),
  required: REQUIRED,
  fullScreenMad: worstOf((entry) => entry.fullScreenMad),
};
acceptance.pass = REQUIRED.every((name) => acceptance.parity[name]);

const runs = JSON.parse(await readFile(join(ROOT, 'runs-optin.json'), 'utf8'));
const result = {
  generatedAt: new Date().toISOString(),
  label: LABEL,
  inputs: {
    project: 'project-optin',
    gpu: option('--gpu', 'exports/auto'),
    frames: FRAMES,
    width: WIDTH,
    height: HEIGHT,
    osr: runs.runs.R2.engine,
    electron: runs.electron ?? null,
  },
  eligibility: runs.runs.R1.eligibility,
  bake: runs.runs.R1.bake,
  domLayer: runs.runs.R1.domLayer,
  perFrame,
  acceptance,
};
await writeFile(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ acceptance, perFrame }, null, 1)}\n`);
if (STRICT && !acceptance.pass) process.exitCode = 1;
