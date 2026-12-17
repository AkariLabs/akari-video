#!/usr/bin/env node
// K2 実機再現: 部品ベイクが既定で無効のとき、ベイク対象の形（<video> 部品・CSS backface・
// スクリプト入り断片・glass）を含む edit の --engine auto が全体 OSR になり、beta.5
// （9404c4c15）単体の --engine auto と同じ絵（矩形 MAD ≤ 1.0）になることを測る。
//
// 作業プロジェクトは gitignore 済みの fixture 配下に作り、終了時に消す
// （evidence に MP4 / JSON / PNG を残さない）。
//
// 実行: node packages/render-cut/evidence/2026-12-17-bake-optin/reproduce.mjs --baseline <beta.5 の worktree>
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { resolveFfmpeg } from "../../../media-bin/src/index.mjs";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
const RENDER_CUT = join(REPO_ROOT, "packages/render-cut/bin/render-cut.mjs");
const EDIT_LINT = join(REPO_ROOT, "packages/edit-lint/bin/edit-lint.mjs");
const WORK_PARENT = join(REPO_ROOT, "packages/render-cut/test/fixtures/.akari");
const WIDTH = 320;
const HEIGHT = 180;
const FPS = 30;
const FRAMES = 30;

const REGIONS = [
  { id: "whole", x: 0, y: 0, w: WIDTH, h: HEIGHT },
  { id: "video", x: 10, y: 10, w: 140, h: 70 },
  { id: "backface", x: 170, y: 10, w: 140, h: 70 },
  { id: "scripted", x: 10, y: 100, w: 140, h: 70 },
  { id: "glass", x: 170, y: 100, w: 140, h: 70 },
];

const VIDEO_HTML = `<div style="position:absolute;inset:0">
  <div style="position:absolute;left:10px;top:10px;width:140px;height:70px;overflow:hidden">
    <video src="../assets/part.mp4" autoplay muted loop playsinline style="display:block;width:100%;height:100%;object-fit:cover"></video>
  </div>
</div>`;

const BACKFACE_HTML = `<div style="position:absolute;inset:0">
  <div style="position:absolute;left:170px;top:10px;width:140px;height:70px;perspective:600px">
    <div style="position:absolute;inset:0;transform-style:preserve-3d;transform:rotateY(32deg)">
      <div style="position:absolute;inset:0;background:#dc2626;color:#ffffff;display:grid;place-items:center;font:900 22px system-ui;backface-visibility:hidden">FRONT</div>
      <div style="position:absolute;inset:0;background:#16a34a;color:#ffffff;display:grid;place-items:center;font:900 22px system-ui;transform:rotateY(180deg);backface-visibility:hidden">BACK</div>
    </div>
  </div>
</div>`;

const SCRIPTED_HTML = `<div style="position:absolute;inset:0">
  <style>@keyframes pop{from{opacity:0;transform:translateX(0)}to{opacity:1;transform:translateX(12px)}}</style>
  <div style="position:absolute;left:10px;top:100px;width:140px;height:70px;background:#1d4ed8;color:#ffffff;display:grid;place-items:center;font:700 20px system-ui;animation:pop 0.6s linear both">SCRIPT</div>
  <script>document.body.dataset.ready="1";</script>
</div>`;

const GLASS_HTML = `<div style="position:absolute;inset:0">
  <div data-akari-glass style="position:absolute;left:170px;top:100px;width:140px;height:70px;border-radius:24px"></div>
  <script type="application/json" data-akari-glass-scene>{"backdrop":"bg.png"}</script>
</div>`;

function runCli(cli, projectRoot, args, env) {
  return spawnSync(process.execPath, [cli, projectRoot, ...args], {
    encoding: "utf8",
    env,
    timeout: 300_000,
  });
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of [
    "AKARI_OSR_ELECTRON", "AKARI_EXPORT_ALLOW_DESKTOP", "AKARI_FORCE_GPU",
    "AKARI_GPU_SOFT", "AKARI_OSR_SOFT", "AKARI_GPU_DOM_ISOLATED", "AKARI_GPU_PART_BAKE",
  ]) delete env[key];
  return env;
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

function regionDiff(a, b, frame, region) {
  const frameOffset = frame * WIDTH * HEIGHT * 3;
  let sum = 0;
  let count = 0;
  for (let y = region.y; y < region.y + region.h; y += 1) {
    for (let x = region.x; x < region.x + region.w; x += 1) {
      const at = frameOffset + (y * WIDTH + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        sum += Math.abs(a.data[at + channel] - b.data[at + channel]);
        count += 1;
      }
    }
  }
  return sum / count;
}

const args = process.argv.slice(2);
let baselineRoot = null;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--baseline") baselineRoot = resolve(args[++index] ?? "");
  else throw new Error(`unknown argument: ${args[index]}`);
}
if (!baselineRoot) throw new Error("usage: reproduce.mjs --baseline <9404c4c15 の worktree>");
const BASELINE_RENDER_CUT = join(baselineRoot, "packages/render-cut/bin/render-cut.mjs");

await mkdir(WORK_PARENT, { recursive: true });
const projectRoot = await mkdtemp(join(WORK_PARENT, "bake-optin-"));
try {
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(join(projectRoot, "overlays"), { recursive: true });
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await writeFile(join(projectRoot, "overlays", "video.html"), `${VIDEO_HTML}\n`);
  await writeFile(join(projectRoot, "overlays", "backface.html"), `${BACKFACE_HTML}\n`);
  await writeFile(join(projectRoot, "overlays", "scripted.html"), `${SCRIPTED_HTML}\n`);
  await writeFile(join(projectRoot, "overlays", "glass.html"), `${GLASS_HTML}\n`);

  const ffmpeg = resolveFfmpeg();
  let encoded = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=0x0f172a:s=140x70:r=${FPS}:d=${FRAMES / FPS}`,
    "-f", "lavfi", "-i", `color=c=0x38bdf8:s=20x70:r=${FPS}:d=${FRAMES / FPS}`,
    "-filter_complex", "[1:v]format=rgba[bar];[0:v][bar]overlay=x='mod(t*60\\,180)-20':y=0:shortest=1",
    "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-g", "30", "-bf", "0",
    join(projectRoot, "assets", "part.mp4"),
  ], { encoding: "utf8", timeout: 120_000 });
  assert.equal(encoded.status, 0, encoded.stderr);

  encoded = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=0xf59e0b:s=140x70:d=0.1",
    "-frames:v", "1",
    join(projectRoot, "overlays", "bg.png"),
  ], { encoding: "utf8", timeout: 120_000 });
  assert.equal(encoded.status, 0, encoded.stderr);

  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify({
    version: 2,
    output: { width: WIDTH, height: HEIGHT, fps: FPS },
    sources: [],
    tracks: [
      { id: "v-video", lane: "visual", items: [
        { id: "video-part", at: 0, duration: FRAMES, source: { kind: "html", path: "overlays/video.html" } },
      ] },
      { id: "v-backface", lane: "visual", items: [
        { id: "backface", at: 0, duration: FRAMES, source: { kind: "html", path: "overlays/backface.html" } },
      ] },
      { id: "v-scripted", lane: "visual", items: [
        { id: "scripted", at: 0, duration: FRAMES, source: { kind: "html", path: "overlays/scripted.html" } },
      ] },
      { id: "v-glass", lane: "visual", items: [
        { id: "glass", at: 0, duration: FRAMES, source: { kind: "html", path: "overlays/glass.html" } },
      ] },
    ],
  }, null, 2)}\n`);
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');

  const env = cleanEnv();

  // 1) 書き出し前の予告（edit-lint）がフラグ無しで全体 OSR と予告する。
  const lint = runCli(EDIT_LINT, projectRoot, ["--json"], env);
  assert.equal(lint.status, 0, `edit-lint failed (${lint.status}):\n${lint.stdout}\n${lint.stderr}`);
  const lintResult = JSON.parse(lint.stdout);
  assert.equal(lintResult.exportGate.engine, "osr");
  assert.deepEqual(lintResult.exportGate.bake.candidates, []);
  assert.match(lintResult.exportGate.line, /part-bake-disabled/u);
  console.log(`edit_lint_engine=${lintResult.exportGate.engine} line=${JSON.stringify(lintResult.exportGate.line)}`);
  console.log(`edit_lint_blocked=${JSON.stringify(lintResult.exportGate.bake.blocked.map((entry) => `${entry.id}:${entry.reason}`))}`);

  // 1b) 参考: 同じ edit に AKARI_GPU_PART_BAKE=1 を付けると 4 件ともベイク候補になる
  // （この fixture が実際にベイク対象の形を含むことの確認。比較の判定には使わない）。
  const lintEnabled = runCli(EDIT_LINT, projectRoot, ["--json"], { ...env, AKARI_GPU_PART_BAKE: "1" });
  assert.equal(lintEnabled.status, 0, `edit-lint (flag=1) failed (${lintEnabled.status}):\n${lintEnabled.stdout}\n${lintEnabled.stderr}`);
  const lintEnabledResult = JSON.parse(lintEnabled.stdout);
  assert.equal(lintEnabledResult.exportGate.engine, "gpu");
  assert.deepEqual([...lintEnabledResult.exportGate.bake.candidates].sort(), ["backface", "glass", "scripted", "video-part"]);
  console.log(`flag_on_bake_candidates=${JSON.stringify(lintEnabledResult.exportGate.bake.candidates)}`);

  // 2) 現在のワークツリー: フラグ無しの --engine auto。全体 OSR で、ベイクは 1 件も起きない。
  const current = runCli(RENDER_CUT, projectRoot, ["--engine", "auto", "--out", ".akari/out/current-auto.mp4"], env);
  assert.equal(current.status, 0, `current auto failed (${current.status}):\n${current.stdout}\n${current.stderr}`);
  const currentState = JSON.parse(await readFile(join(projectRoot, ".akari", "render.json"), "utf8"));
  assert.equal(currentState.provenance.engine, "osr");
  assert.equal(currentState.provenance.bake, undefined);
  assert.equal(currentState.provenance.bake_failures, undefined);
  const skipped = (currentState.provenance.bake_skipped ?? []).map((entry) => `${entry.overlayId}:${entry.reason}`);
  assert.deepEqual(skipped.sort(), [
    "backface:part-bake-disabled",
    "glass:part-bake-disabled",
    "scripted:part-bake-disabled",
    "video-part:part-bake-disabled",
  ]);
  const currentWarnings = current.stderr.split(/\r?\n/u).filter((line) => line.includes("part-bake-disabled"));
  assert.ok(currentWarnings.length > 0, `missing part-bake-disabled warning:\n${current.stderr}`);
  console.log(`current_auto_engine=${currentState.provenance.engine} bake_skipped=${JSON.stringify(skipped)}`);

  // 3) beta.5（9404c4c15）単体の --engine auto。基準線。
  const baseline = runCli(BASELINE_RENDER_CUT, projectRoot, ["--engine", "auto", "--out", ".akari/out/baseline-auto.mp4"], env);
  assert.equal(baseline.status, 0, `baseline auto failed (${baseline.status}):\n${baseline.stdout}\n${baseline.stderr}`);
  const baselineState = JSON.parse(await readFile(join(projectRoot, ".akari", "render.json"), "utf8"));
  console.log(`baseline_auto_engine=${baselineState.provenance.engine}`);

  const currentDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/current-auto.mp4"));
  const baselineDecoded = decodeRgb(ffmpeg, join(projectRoot, ".akari/out/baseline-auto.mp4"));
  console.log(`frames current=${currentDecoded.frames} baseline=${baselineDecoded.frames}`);
  assert.equal(currentDecoded.frames, FRAMES);
  assert.equal(baselineDecoded.frames, FRAMES);

  const maxima = Object.fromEntries(REGIONS.map((region) => [region.id, 0]));
  for (let frame = 0; frame < FRAMES; frame += 1) {
    for (const region of REGIONS) {
      const mad = regionDiff(currentDecoded, baselineDecoded, frame, region);
      maxima[region.id] = Math.max(maxima[region.id], mad);
    }
  }
  for (const region of REGIONS) {
    console.log(`max_${region.id}_mad=${maxima[region.id].toFixed(6)}`);
    assert.ok(maxima[region.id] <= 1.0, `${region.id} MAD ${maxima[region.id]} must be <= 1.0`);
  }
} finally {
  await rm(projectRoot, { recursive: true, force: true });
}
