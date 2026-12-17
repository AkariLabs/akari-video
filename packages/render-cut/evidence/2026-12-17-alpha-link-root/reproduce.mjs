#!/usr/bin/env node
// B14 実機再現: プロジェクト root をシンボリックリンクで渡しても、相対パスの不透明 .mov レイヤーが
// alpha 取り込みで除外されず、実体 root の書き出しと同じ絵（該当矩形 MAD ≤ 1.0）になることを測る。
// 作業プロジェクトは gitignore 済みの fixture 配下に作り、終了時に消す（evidence に MP4 / JSON / PNG を残さない）。
//
// 実行: node packages/render-cut/evidence/2026-12-17-alpha-link-root/reproduce.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { resolveFfmpeg } from "../../../media-bin/src/index.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const RENDER_CUT = join(REPO_ROOT, "packages/render-cut/bin/render-cut.mjs");
const WORK_PARENT = join(REPO_ROOT, "packages/render-cut/test/fixtures/.akari");
const WIDTH = 320;
const HEIGHT = 180;
const FPS = 30;
const FRAMES = 30;
const LAYER_RECT = { x: 80, y: 45, w: 160, h: 90 };

function cleanEnv() {
  const env = { ...process.env };
  for (const key of [
    "AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "AKARI_FORCE_GPU",
    "AKARI_GPU_SOFT", "AKARI_OSR_SOFT", "AKARI_GPU_DOM_ISOLATED", "AKARI_GPU_PART_BAKE",
  ]) delete env[key];
  return env;
}

function runRender(projectRoot, out) {
  const result = spawnSync(process.execPath, [RENDER_CUT, projectRoot, "--engine", "auto", "--out", out], {
    encoding: "utf8",
    env: cleanEnv(),
    timeout: 300_000,
  });
  assert.equal(result.status, 0, `render failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  return result;
}

function decodeRgb(ffmpeg, file) {
  const result = spawnSync(ffmpeg, ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
    maxBuffer: 128 * 1024 * 1024,
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr?.toString());
  const frameBytes = WIDTH * HEIGHT * 3;
  assert.equal(result.stdout.length % frameBytes, 0);
  return { data: result.stdout, frames: result.stdout.length / frameBytes };
}

function rectStats(decoded, frame, rect) {
  const offset = frame * WIDTH * HEIGHT * 3;
  const rgb = [0, 0, 0];
  let pixels = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const at = offset + (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) rgb[channel] += decoded.data[at + channel];
      pixels += 1;
    }
  }
  return rgb.map(value => Math.round(value / pixels));
}

function rectDiff(a, b, frame, rect) {
  const frameOffset = frame * WIDTH * HEIGHT * 3;
  let sum = 0;
  let count = 0;
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      const at = frameOffset + (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        sum += Math.abs(a.data[at + channel] - b.data[at + channel]);
        count += 1;
      }
    }
  }
  return sum / count;
}

await mkdir(WORK_PARENT, { recursive: true });
const base = await mkdtemp(join(WORK_PARENT, "alpha-link-root-"));
const projectRoot = join(base, "project");
const linkedRoot = join(base, "link");
try {
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  await symlink(projectRoot, linkedRoot, "dir");

  const ffmpeg = resolveFfmpeg();
  let encoded = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=0x102040:s=${WIDTH}x${HEIGHT}:r=${FPS}:d=${FRAMES / FPS}`,
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    join(projectRoot, "footage", "bg.mp4"),
  ], { encoding: "utf8", timeout: 120_000 });
  assert.equal(encoded.status, 0, encoded.stderr);

  encoded = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=0x20d040:s=${LAYER_RECT.w}x${LAYER_RECT.h}:r=${FPS}:d=${FRAMES / FPS}`,
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    join(projectRoot, "footage", "overlay.mov"),
  ], { encoding: "utf8", timeout: 120_000 });
  assert.equal(encoded.status, 0, encoded.stderr);

  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify({
    version: 2,
    output: { width: WIDTH, height: HEIGHT, fps: FPS },
    sources: [
      { id: "bg", path: "footage/bg.mp4" },
      { id: "overlay", path: "footage/overlay.mov" },
    ],
    tracks: [
      {
        id: "v-base",
        lane: "visual",
        items: [{ id: "cut-bg", at: 0, duration: FRAMES, source: { kind: "media", src: "bg", in: 0, out: FRAMES / FPS } }],
      },
      {
        id: "v-layer",
        lane: "visual",
        items: [{ id: "opaque-layer", at: 0, duration: FRAMES, source: { kind: "media", src: "overlay", in: 0, out: FRAMES / FPS } }],
      },
    ],
  }, null, 2)}\n`);
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');

  const linkRun = runRender(linkedRoot, ".akari/out/link.mp4");
  const linkState = JSON.parse(await readFile(join(projectRoot, ".akari", "render.json"), "utf8"));
  const realRun = runRender(projectRoot, ".akari/out/real.mp4");
  const realState = JSON.parse(await readFile(join(projectRoot, ".akari", "render.json"), "utf8"));

  for (const [label, run] of [["link", linkRun], ["real", realRun]]) {
    const stderr = run.stderr;
    assert.doesNotMatch(stderr, /alpha 取り込みに失敗|キャッシュ保存先が安全ではありません/u,
      `${label} run must not report alpha intake failures:\n${stderr}`);
  }
  assert.equal(linkState.provenance.engine, realState.provenance.engine);

  const linkDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/link.mp4"));
  const realDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/real.mp4"));
  console.log(`frames link=${linkDecoded.frames} real=${realDecoded.frames}`);
  assert.equal(linkDecoded.frames, FRAMES);
  assert.equal(realDecoded.frames, FRAMES);

  let maxMad = 0;
  for (let frame = 0; frame < FRAMES; frame += 1) {
    const mad = rectDiff(linkDecoded, realDecoded, frame, LAYER_RECT);
    maxMad = Math.max(maxMad, mad);
  }
  const linkColor = rectStats(linkDecoded, 0, LAYER_RECT);
  const realColor = rectStats(realDecoded, 0, LAYER_RECT);
  const bgColor = rectStats(linkDecoded, 0, { x: 0, y: 0, w: 40, h: 40 });
  console.log(`layer_rect link_rgb=${linkColor.join(",")} real_rgb=${realColor.join(",")} background_rgb=${bgColor.join(",")}`);
  console.log(`max_layer_rect_mad=${maxMad.toFixed(6)}`);
  console.log(`link_engine=${linkState.provenance.engine} real_engine=${realState.provenance.engine}`);
  assert.equal(linkColor[1] > 150 && linkColor[0] < 100, true,
    `layer rectangle must not remain background: ${linkColor.join(",")}`);
  assert.ok(maxMad <= 1.0, `layer rect MAD ${maxMad} must be <= 1.0`);
} finally {
  await rm(base, { recursive: true, force: true });
}
