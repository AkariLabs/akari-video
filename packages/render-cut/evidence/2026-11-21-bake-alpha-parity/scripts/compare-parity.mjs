// `--engine auto`（既定 = 部品ベイク）と `--engine osr`（正）の可逆 PNG を同じコマで比べる。
//
//   node scripts/compare-parity.mjs --auto exports/auto --osr exports/osr \
//     --out compare.json --label after
//
// 合格の床（タスク 2026-11-21-bake-alpha-parity）:
//   - 半透明パッチ 9 枚（不透明度 0.25 / 0.5 / 0.75 × 白 / #00ff00 / 中間灰）の各チャンネルが
//     OSR と ±3 以内（8bit）。中心画素と矩形全体の両方で見る。
//   - パッチ領域の矩形 MAD ≤ 1.0。
//   - `gated-swatch` も必須（比較から外さない）: ゲート領域の矩形 MAD ≤ 1.0、箱の左端の差 ≤ 1px。
//     ±3 の床は半透明パッチ（上）に適用する。ゲートの半透明部分の内側の最大色差は診断値として
//     残す（H.264 の色 mp4 に由来する圧縮ノイズで、alpha の差ではない）。
// 数値は平均絶対差（0–255）。
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { decodePng, pixelAt, rgbMad } from "./shared/png-mad.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WIDTH = 640;
const HEIGHT = 360;
const FRAMES = [1, 8, 15, 22, 30];

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const AUTO_DIRECTORY = join(ROOT, "project", option("--auto", "exports/auto"));
const OSR_DIRECTORY = join(ROOT, "project", option("--osr", "exports/osr"));
const OUTPUT = join(ROOT, option("--out", "compare.json"));
const LABEL = option("--label", "after");

// パッチの矩形は project/overlays/patch-swatch.fragment と一致させる。
const PATCHES = [];
for (const [row, opacity] of [[0, 0.25], [1, 0.5], [2, 0.75]]) {
  for (const [column, color] of [[0, "white"], [1, "green"], [2, "gray"]]) {
    PATCHES.push({
      name: `${color}@${opacity}`,
      color,
      opacity,
      rect: { x: 16 + 104 * column, y: 20 + 100 * row, width: 80, height: 80 },
      straight: color === "white" ? [255, 255, 255] : color === "green" ? [0, 255, 0] : [128, 128, 128],
    });
  }
}

const REGIONS = {
  // パッチ（x 16..304, y 20..300）だけ。gated-swatch（x 320..）を含めない。
  patch: { x: 0, y: 0, width: 320, height: 320 },
  // 従来のパリティ比較と同じゲート領域。
  gate: { x: 300, y: 24, width: 320, height: 200 },
};

const MAX_CHANNEL_DELTA = 3;
const MAX_REGION_MAD = 1.0;
const MAX_EDGE_DELTA_PX = 1;

const framePath = async (directory, frame) => {
  for (const name of [`frame-${String(frame).padStart(5, "0")}.png`, `frame-${frame}.png`]) {
    const path = join(directory, name);
    try {
      await readFile(path);
      return path;
    } catch {}
  }
  throw new Error(`missing frame ${frame} in ${directory}`);
};

const channelDelta = (left, right) => Math.max(...left.slice(0, 3).map((value, index) => Math.abs(value - right[index])));

function maxChannelDeltaInRegion(left, right, region) {
  let maximum = 0;
  let pixel = null;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const delta = channelDelta(pixelAt(left, x, y, WIDTH), pixelAt(right, x, y, WIDTH));
      if (delta > maximum) {
        maximum = delta;
        pixel = [x, y];
      }
    }
  }
  return { maximum, pixel };
}

// `gated-swatch` の緑の箱（g > 40 かつ g が r / b より 30 以上大きい）の外接矩形。
function greenBox(rgba, region) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  let sumX = 0;
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const [r, g, b] = pixelAt(rgba, x, y, WIDTH);
      if (!(g > 40 && g > r + 30 && g > b + 30)) continue;
      count += 1;
      sumX += x;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return count === 0 ? { pixels: 0, left: null, right: null, top: null, bottom: null, centroidX: null } : {
    pixels: count, left: minX, right: maxX, top: minY, bottom: maxY,
    centroidX: Number((sumX / count).toFixed(2)),
  };
}

const perFrame = [];
const failures = [];
for (const frame of FRAMES) {
  const auto = decodePng(await framePath(AUTO_DIRECTORY, frame), WIDTH, HEIGHT);
  const osr = decodePng(await framePath(OSR_DIRECTORY, frame), WIDTH, HEIGHT);

  const patches = PATCHES.map((patch) => {
    const center = {
      x: patch.rect.x + Math.floor(patch.rect.width / 2),
      y: patch.rect.y + Math.floor(patch.rect.height / 2),
    };
    const autoColor = pixelAt(auto, center.x, center.y, WIDTH);
    const osrColor = pixelAt(osr, center.x, center.y, WIDTH);
    const regionDelta = maxChannelDeltaInRegion(auto, osr, patch.rect);
    const centerDelta = channelDelta(autoColor, osrColor);
    if (centerDelta > MAX_CHANNEL_DELTA) {
      failures.push(`frame ${frame} ${patch.name}: center channel delta ${centerDelta} > ${MAX_CHANNEL_DELTA} (auto ${autoColor.join(",")} / osr ${osrColor.join(",")})`);
    }
    if (regionDelta.maximum > MAX_CHANNEL_DELTA) {
      failures.push(`frame ${frame} ${patch.name}: region channel delta ${regionDelta.maximum} > ${MAX_CHANNEL_DELTA} at ${regionDelta.pixel?.join(",")}`);
    }
    return {
      name: patch.name,
      opacity: patch.opacity,
      expected_straight_rgb: patch.straight,
      center,
      auto: autoColor,
      osr: osrColor,
      centerChannelDelta: centerDelta,
      regionMaxChannelDelta: regionDelta.maximum,
      regionMaxAt: regionDelta.pixel,
    };
  });

  const patchMad = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT, region: REGIONS.patch }).meanAbsoluteDelta;
  const gateMad = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT, region: REGIONS.gate }).meanAbsoluteDelta;
  const fullMad = rgbMad(auto, osr, { width: WIDTH, height: HEIGHT }).meanAbsoluteDelta;
  const gateAuto = greenBox(auto, REGIONS.gate);
  const gateOsr = greenBox(osr, REGIONS.gate);
  const leftDelta = gateAuto.left === null || gateOsr.left === null
    ? null : Math.abs(gateAuto.left - gateOsr.left);
  const centroidDelta = gateAuto.centroidX === null || gateOsr.centroidX === null
    ? null : Number(Math.abs(gateAuto.centroidX - gateOsr.centroidX).toFixed(3));
  // 動く箱の縁（AA）を除いた内側だけで色差を見る。両方の箱の共通部分を 4px 内側へ縮める。
  const interior = gateAuto.left === null || gateOsr.left === null ? null : {
    x: Math.max(gateAuto.left, gateOsr.left) + 4,
    y: Math.max(gateAuto.top, gateOsr.top) + 4,
    width: Math.max(0, Math.min(gateAuto.right, gateOsr.right) - Math.max(gateAuto.left, gateOsr.left) - 8),
    height: Math.max(0, Math.min(gateAuto.bottom, gateOsr.bottom) - Math.max(gateAuto.top, gateOsr.top) - 8),
  };
  const gateInterior = interior && interior.width > 0
    ? maxChannelDeltaInRegion(auto, osr, interior) : null;

  if (patchMad > MAX_REGION_MAD) failures.push(`frame ${frame}: patch region MAD ${patchMad} > ${MAX_REGION_MAD}`);
  if (gateMad > MAX_REGION_MAD) failures.push(`frame ${frame}: gate region MAD ${gateMad} > ${MAX_REGION_MAD}`);
  if (leftDelta !== null && leftDelta > MAX_EDGE_DELTA_PX) failures.push(`frame ${frame}: gate left delta ${leftDelta}px > ${MAX_EDGE_DELTA_PX}px`);


  perFrame.push({
    frame,
    patchRegionMad: patchMad,
    gateRegionMad: gateMad,
    fullScreenMad: fullMad,
    patches,
    gate: {
      auto: gateAuto,
      osr: gateOsr,
      leftDelta,
      centroidDelta,
      interior: interior ? { ...interior, maxChannelDelta: gateInterior.maximum, maxAt: gateInterior.pixel } : null,
    },
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  label: LABEL,
  inputs: { width: WIDTH, height: HEIGHT, frames: FRAMES, auto: AUTO_DIRECTORY.replace(`${ROOT}/`, ""), osr: OSR_DIRECTORY.replace(`${ROOT}/`, "") },
  floors: {
    // ±3 は半透明パッチ（9 枚）の各チャンネル。gated-swatch は矩形 MAD と箱の左端で判定する。
    patchChannelDelta: MAX_CHANNEL_DELTA,
    regionMad: MAX_REGION_MAD,
    gateEdgeDeltaPx: MAX_EDGE_DELTA_PX,
  },
  worst: {
    patchChannelDelta: Math.max(...perFrame.flatMap((entry) => entry.patches.map((patch) => patch.regionMaxChannelDelta))),
    patchRegionMad: Math.max(...perFrame.map((entry) => entry.patchRegionMad)),
    gateRegionMad: Math.max(...perFrame.map((entry) => entry.gateRegionMad)),
    gateInteriorChannelDelta: Math.max(...perFrame.map((entry) => entry.gate.interior?.maxChannelDelta ?? 0)),
    gateLeftDelta: Math.max(...perFrame.map((entry) => entry.gate.leftDelta ?? 0)),
    fullScreenMad: Math.max(...perFrame.map((entry) => entry.fullScreenMad)),
  },
  pass: failures.length === 0,
  failures,
  perFrame,
};
await writeFile(OUTPUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(`${report.pass ? "PASS" : "FAIL"} ${OUTPUT}`);
console.log(JSON.stringify(report.worst, null, 2));
if (failures.length > 0) {
  for (const failure of failures) console.log(`- ${failure}`);
  process.exitCode = 1;
}
