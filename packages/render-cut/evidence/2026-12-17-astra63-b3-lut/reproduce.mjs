#!/usr/bin/env node
// B3 実機再現: 有効な output.look（LUT）とスクリプト入り HTML タイトルの共存で、
// --engine auto が全体 OSR に退避し、タイトル矩形の色が --engine osr と一致することを測る。
// 作業プロジェクトは gitignore 済みの fixture 配下に作り、終了時に消す（evidence に JSON/PNG を残さない）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { resolveFfmpeg } from "../../../media-bin/src/index.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const RENDER_CUT = join(REPO_ROOT, "packages/render-cut/bin/render-cut.mjs");
const WORK_PARENT = join(REPO_ROOT, "packages/render-cut/test/fixtures/.akari");
const WIDTH = 320;
const HEIGHT = 180;
const RECT = { x: 60, y: 40, w: 200, h: 100 };
const CHECK_FRAMES = [0, 5, 10, 15, 20, 25, 29];

const OVERLAY_HTML = [
  '<div style="position:absolute;inset:0;background:#204060">',
  '<div style="position:absolute;left:60px;top:40px;width:200px;height:100px;background:#e03030;color:#ffffff;font:700 32px sans-serif;text-align:center;line-height:100px">TITLE</div>',
  '<script>document.body.dataset.ready="1"</script>',
  '</div>',
].join("");

function runCli(projectRoot, engine, out) {
  const env = { ...process.env };
  for (const key of ["AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "AKARI_FORCE_GPU", "AKARI_GPU_SOFT", "AKARI_OSR_SOFT"]) delete env[key];
  const result = spawnSync(process.execPath, [RENDER_CUT, projectRoot, "--engine", engine, "--out", out], {
    encoding: "utf8",
    env,
    timeout: 300_000,
  });
  assert.equal(result.status, 0, `${engine} failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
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

function rectStats({ data, frames }, frame) {
  assert.ok(frame < frames, `frame ${frame} out of ${frames}`);
  const offset = frame * WIDTH * HEIGHT * 3;
  const rgb = [0, 0, 0];
  let pixels = 0;
  for (let y = RECT.y; y < RECT.y + RECT.h; y += 1) {
    for (let x = RECT.x; x < RECT.x + RECT.w; x += 1) {
      const at = offset + (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        rgb[channel] += data[at + channel];
      }
      pixels += 1;
    }
  }
  return { rgb: rgb.map((value) => Math.round(value / pixels)) };
}

function rectDiff(decodedA, decodedB, frame) {
  const a = decodedA.data;
  const b = decodedB.data;
  const frameOffset = frame * WIDTH * HEIGHT * 3;
  let sum = 0;
  let count = 0;
  for (let y = RECT.y; y < RECT.y + RECT.h; y += 1) {
    for (let x = RECT.x; x < RECT.x + RECT.w; x += 1) {
      const at = frameOffset + (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        sum += Math.abs(a[at + channel] - b[at + channel]);
        count += 1;
      }
    }
  }
  return sum / count;
}

const workParent = join(WORK_PARENT);
await mkdir(workParent, { recursive: true });
const projectRoot = await mkdtemp(join(workParent, "b3-lut-"));
try {
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(join(projectRoot, "overlays"), { recursive: true });
  await writeFile(join(projectRoot, "overlays", "title.html"), `${OVERLAY_HTML}\n`);
  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify({
    version: 2,
    output: { width: WIDTH, height: HEIGHT, fps: 30, look: { lut: "film-warm", intensity: 1 } },
    sources: [],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [{ id: "title", at: 0, duration: 30, source: { kind: "html", path: "overlays/title.html" } }],
    }],
  }, null, 2)}\n`);
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');

  const auto = runCli(projectRoot, "auto", ".akari/out/auto.mp4");
  const osr = runCli(projectRoot, "osr", ".akari/out/osr.mp4");
  const autoWarnings = auto.stderr.split(/\r?\n/u).filter((line) => line.includes("bake-lut-conflict"));
  assert.ok(autoWarnings.some((line) => line.includes("GPU part bake skipped")), `missing bake-lut-conflict warning:\n${auto.stderr}`);

  const ffmpeg = resolveFfmpeg();
  const autoDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/auto.mp4"));
  const osrDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/osr.mp4"));
  console.log(`frames auto=${autoDecoded.frames} osr=${osrDecoded.frames}`);
  let maxMad = 0;
  for (const frame of CHECK_FRAMES) {
    const mad = rectDiff(autoDecoded, osrDecoded, frame);
    maxMad = Math.max(maxMad, mad);
    const autoColor = rectStats(autoDecoded, frame).rgb;
    const osrColor = rectStats(osrDecoded, frame).rgb;
    console.log(`frame=${frame} title_rect_mad=${mad.toFixed(6)} auto_rgb=${autoColor.join(",")} osr_rgb=${osrColor.join(",")}`);
  }
  console.log(`max_title_rect_mad=${maxMad.toFixed(6)}`);
  console.log(`auto_warning=${JSON.stringify(autoWarnings[0])}`);
  assert.ok(maxMad <= 1.0, `title rect MAD ${maxMad} must be <= 1.0`);
} finally {
  await rm(projectRoot, { recursive: true, force: true });
}
