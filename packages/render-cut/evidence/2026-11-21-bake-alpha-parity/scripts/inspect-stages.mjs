// 部品ベイクの半透明がどこで「乗算済み」になっているかを 1 コマずつ実測する。
//
//   node scripts/inspect-stages.mjs --out stages-after.json
//
// 段:
//   1. OSR の capture bitmap（--dump-frames の raw BGRA。ベイクの書き込み元そのもの）
//   2. ProRes 4444（ベイクの出力 .mov。ffmpeg で rgba に戻して読む）
//   3. alpha-intake の色 mp4 / mask mp4（.color.mp4 / .mask.mp4）
//   4. 合成の式（GPU は color * mask を 1 回。OSR の PNG は compare-parity.mjs が見る）
// 各段の画素をパッチ中心で読み、乗算済みか乗算前かを表にする。
//
// 修正前の値は `stages-before.json`（同じスクリプトを 7b2c11e2a で実行）、修正後は
// `stages-after.json`。
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureAlphaIntake } from "../../../../media-bin/src/alpha-intake.mjs";
import { exportWithOsr } from "../../../../osr-export/src/index.mjs";
import { buildBakeDerivedEdit } from "../../../src/part-bake.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PROJECT = join(ROOT, "project");
const SCRATCH = join(ROOT, "stages");
const FRAME = 22;
const WIDTH = 640;
const HEIGHT = 360;
const FPS = 30;
const FRAMES = 30;
const FFMPEG = process.env.FFMPEG ?? "ffmpeg";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const OUTPUT = join(ROOT, option("--out", "stages-after.json"));

const WHITE = [255, 255, 255];
const GREEN = [0, 255, 0];
const GRAY = [128, 128, 128];

const BAKE_TARGETS = [
  {
    // 不透明度 0.25 / 0.5 / 0.75 × 白 / #00ff00 / 中間灰。透明なページへ直接置く。
    id: "patch-swatch",
    samples: [],
  },
  {
    // 前の票の evidence の断片。22 コマ目の緑の箱は 404..563 に動き、暗い箱（320..480）の
    // 外へ出た部分（x >= 480）が半透明になる。x=520 はその中の代表点。
    id: "gated-swatch",
    samples: [
      { name: "gate semi-transparent (x=520)", x: 520, y: 120, color: "green" },
      { name: "gate opaque (x=420)", x: 420, y: 120, color: null },
    ],
  },
];
for (const [row, opacity] of [[0, 0.25], [1, 0.5], [2, 0.75]]) {
  for (const [column, color] of [[0, "white"], [1, "green"], [2, "gray"]]) {
    BAKE_TARGETS[0].samples.push({
      name: `${color}@${opacity}`,
      color,
      opacity,
      x: 16 + 104 * column + 40,
      y: 20 + 100 * row + 40,
    });
  }
}

const STRAIGHT = { white: WHITE, green: GREEN, gray: GRAY };

function decodeFrame(file, frame = FRAME) {
  const result = spawnSync(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-i", file,
    "-vf", `select=eq(n\\,${frame})`, "-vsync", "0", "-frames:v", "1",
    "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1",
  ], { maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`decode failed for ${file}: ${result.error?.message ?? result.stderr?.toString()}`);
  }
  if (result.stdout.length !== WIDTH * HEIGHT * 4) {
    throw new Error(`decoded ${result.stdout.length} bytes (expected ${WIDTH * HEIGHT * 4}) from ${file}`);
  }
  return result.stdout;
}

function rgbaAt(buffer, x, y) {
  const offset = (y * WIDTH + x) * 4;
  return [buffer[offset], buffer[offset + 1], buffer[offset + 2], buffer[offset + 3]];
}

function bgraAt(buffer, x, y) {
  const offset = (y * WIDTH + x) * 4;
  return { b: buffer[offset], g: buffer[offset + 1], r: buffer[offset + 2], a: buffer[offset + 3] };
}

// 8bit の乗算済み → 乗算前（round(v * 255 / a)）。実装（osr-export/src/premultiplied.mjs）と同じ式。
function unpremultiply([r, g, b], a) {
  if (a === 0) return [0, 0, 0];
  const scale = 255 / a;
  return [r, g, b].map((value) => Math.min(255, Math.round(value * scale)));
}

await mkdir(SCRATCH, { recursive: true });
const edit = JSON.parse(await readFile(join(PROJECT, "edit.json"), "utf8"));
const results = [];
for (const target of BAKE_TARGETS) {
  const derived = buildBakeDerivedEdit({
    edit,
    overlay: { id: target.id, start: 0, duration: FRAMES / FPS, z: 0 },
    fps: FPS,
    frames: FRAMES,
    startFrames: 0,
  });
  const derivedPath = join(SCRATCH, `${target.id}-edit.json`);
  await writeFile(derivedPath, `${JSON.stringify(derived)}\n`, "utf8");

  const movPath = join(SCRATCH, `${target.id}.mov`);
  const bakeStarted = performance.now();
  await exportWithOsr({
    projectRoot: PROJECT,
    editPath: derivedPath,
    out: movPath,
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    outputWidth: WIDTH,
    outputHeight: HEIGHT,
    duration: FRAMES / FPS,
    frames: FRAMES,
    codec: "prores4444",
    bake: { overlayId: target.id, alpha: true },
    verify: "stamp",
    // 1 コマだけ raw BGRA を残す（OSR の capture bitmap そのもの）。
    env: { ...process.env, AKARI_OSR_DUMP_FRAMES: String(FRAME) },
    io: { log: () => {}, error: () => {} },
  });
  const bakeMs = Math.round(performance.now() - bakeStarted);

  const raw = await readFile(join(SCRATCH, "raw", `frame-${FRAME}.bgra`));
  const intake = await ensureAlphaIntake(movPath, {
    colorOut: join(SCRATCH, `${target.id}.color.mp4`),
    maskOut: join(SCRATCH, `${target.id}.mask.mp4`),
    force: true,
  });
  if (!intake.ok || !intake.alpha) throw new Error(`alpha intake failed for ${target.id}: ${intake.reason}`);

  const prores = decodeFrame(movPath);
  const color = decodeFrame(intake.colorPath);
  const mask = decodeFrame(intake.maskPath);

  const rows = target.samples.map((sample) => {
    const capture = bgraAt(raw, sample.x, sample.y);
    const proresPixel = rgbaAt(prores, sample.x, sample.y);
    const colorPixel = rgbaAt(color, sample.x, sample.y);
    const maskPixel = rgbaAt(mask, sample.x, sample.y);
    const straight = sample.color === "white" ? WHITE : sample.color === "green" ? GREEN
      : sample.color === "gray" ? GRAY : null;
    const premultipliedExpected = straight === null ? null
      : straight.map((value) => Math.round((value * capture.a) / 255));
    const captureValues = [capture.r, capture.g, capture.b];
    return {
      name: sample.name,
      opacity: sample.opacity ?? null,
      expected_straight_rgb: straight,
      capture_bitmap_rgba: [capture.r, capture.g, capture.b, capture.a],
      capture_premultiplied_expected: premultipliedExpected,
      capture_is_premultiplied: premultipliedExpected === null ? null
        : captureValues.every((value, index) => Math.abs(value - premultipliedExpected[index]) <= 1),
      prores_rgba: proresPixel,
      color_mp4_rgb: colorPixel.slice(0, 3),
      mask_mp4_gray: maskPixel[0],
      prores_is_straight: straight === null ? null
        : Math.abs(proresPixel[0] - straight[0]) <= 3 && Math.abs(proresPixel[1] - straight[1]) <= 3
          && Math.abs(proresPixel[2] - straight[2]) <= 3,
      unpremultiplied_prediction: unpremultiply(proresPixel.slice(0, 3), proresPixel[3]),
    };
  });

  results.push({
    overlayId: target.id,
    bakeMs,
    mov: { path: `stages/${target.id}.mov`, sha256: createHash("sha256").update(await readFile(movPath)).digest("hex") },
    intake: {
      color: { path: `stages/${target.id}.color.mp4`, pix_fmt: intake.probe?.color?.pix_fmt },
      mask: { path: `stages/${target.id}.mask.mp4`, pix_fmt: intake.probe?.mask?.pix_fmt, format: intake.maskFormat },
    },
    rows,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  frame: FRAME,
  width: WIDTH,
  height: HEIGHT,
  fps: FPS,
  note: "capture bitmap は Chromium の乗算済み BGRA。ProRes 4444 の alpha は乗算前。",
  targets: results,
};
await writeFile(OUTPUT, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
