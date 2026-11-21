import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";

import { resolveFfmpeg, resolveFfprobe } from "../../media-bin/src/index.mjs";
import { startRawVideoEncoder } from "../src/encode.mjs";
import { parseElectronArguments } from "../src/electron-main.mjs";
import { resolveOsrLauncher, exportWithOsr } from "../src/index.mjs";
import { buildOsrPage } from "../src/page-builder.mjs";

const require = createRequire(import.meta.url);
// 焼き器の fixture は render-cut 側の所有（契約の置き場は packages/render-cut/test/fixtures/part-bake/）。
const PROJECT_ROOT = join(import.meta.dirname, "..", "..", "render-cut", "test", "fixtures", "part-bake", "project");
const SOURCE_DIRECTORY = join(import.meta.dirname, "..", "src");

function spawnRecorder() {
  const { EventEmitter } = require("node:events");
  let invocation;
  const spawnImpl = (command, args) => {
    const child = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = () => true;
    child.stdin.end = () => {};
    child.stdin.destroy = () => {};
    child.stderr = new EventEmitter();
    child.kill = () => {};
    invocation = { command, args };
    return child;
  };
  return { spawnImpl, invocation: () => invocation };
}

function electronAvailable() {
  if (process.platform === "linux" && !process.env.DISPLAY) return false;
  try {
    return existsSync(require("electron"));
  } catch {
    return false;
  }
}

test("bake encoder uses ProRes 4444 with alpha and no H.264 pixel format", () => {
  const recorder = spawnRecorder();
  const session = startRawVideoEncoder({
    ffmpegCommand: "ffmpeg", outputPath: "bake.mov", width: 320, height: 180,
    outputWidth: 320, outputHeight: 180, fps: 30, quality: "high", encoder: "x264",
    codec: "prores4444", spawnImpl: recorder.spawnImpl,
  });
  const args = session.args;
  for (const [option, value] of [
    ["-c:v", "prores_ks"],
    ["-profile:v", "4"],
    ["-pix_fmt", "yuva444p10le"],
    ["-vendor", "apl0"],
    ["-colorspace", "bt709"],
  ]) {
    const index = args.indexOf(option);
    assert.notEqual(index, -1, option);
    assert.equal(args[index + 1], value, option);
  }
  assert.equal(args.includes("yuv420p"), false);
  assert.equal(args.includes("yuv422p10le"), false);
  assert.equal(args.at(-1), "bake.mov");
});

test("bake page is transparent, keeps the stamp row for freshness, and keeps a single overlay", () => {
  const edit = {
    version: 1,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    cuts: [],
    overlays: [],
    layers: [],
  };
  const overlays = [
    { id: "o1", start: 0, duration: 1, z: 0, html: "<div>one</div>" },
    { id: "o2", start: 0, duration: 1, z: 1, html: "<div>two</div>" },
  ];
  const normal = buildOsrPage({ edit, overlays, projectRoot: "/unused", duration: 1, frameEngineBundle: "", pageRuntime: "" });
  assert.match(normal.html, /background: #000/u);
  assert.ok(normal.html.includes("id=\"akari-stamp\""));
  assert.equal(normal.manifest.transparent, false);

  const baked = buildOsrPage({
    edit, overlays, projectRoot: "/unused", duration: 1,
    frameEngineBundle: "", pageRuntime: "", bakeOverlay: "o1", transparent: true, stampRow: true,
  });
  assert.match(baked.html, /background: transparent/u);
  // 透明ページでも stamp 行は残す（コマの取り違えを防ぐ）。出力前に stripStampRow で落とす。
  assert.equal(baked.html.includes("id=\"akari-stamp\""), true);
  assert.ok(baked.overlaySheetHtml.includes('data-overlay-id="o1"'));
  assert.equal(baked.overlaySheetHtml.includes('data-overlay-id="o2"'), false);
  assert.equal(baked.manifest.stampRow, true);
  assert.equal(baked.manifest.transparent, true);
  assert.equal(baked.manifest.bakeOverlay, "o1");
});

test("Electron arguments understand --bake-overlay and prores4444", () => {
  const options = parseElectronArguments([
    "--render", "/project", "--out", "bake.mov", "--duration", "1",
    "--codec", "prores4444", "--bake-overlay", "o1",
  ]);
  assert.equal(options.bakeOverlay, "o1");
  assert.equal(options.codec, "prores4444");
});

test("bake BrowserWindow options are added only in bake mode", async () => {
  const source = await readFile(join(SOURCE_DIRECTORY, "electron-main.mjs"), "utf8");
  assert.match(source, /\.\.\.\(bakeMode \? \{ transparent: true, backgroundColor: "#00000000" \} : \{\}\),/u);
  // 透明ページでも stamp 行は残す（開始コマの取り違えを防ぐ）。verify も切らない。
  assert.match(source, /stampRow: true/u);
  assert.match(source, /const effectiveVerify = verify;/u);
  assert.match(source, /bakeOverlay: bakeMode \? bakeOverlay : null/u);
});

test("baking a backface card twice yields identical alpha ProRes 4444", { skip: electronAvailable() ? false : "Electron is unavailable in this environment", timeout: 240_000 }, async () => {
  const outDirectory = join(PROJECT_ROOT, ".akari", "bake-test");
  await rm(outDirectory, { recursive: true, force: true });
  await mkdir(outDirectory, { recursive: true });
  const edit = JSON.parse(await readFile(join(PROJECT_ROOT, "edit.json"), "utf8"));
  const derived = JSON.parse(JSON.stringify(edit));
  derived.tracks = [{
    id: "bake-backface", lane: "visual",
    items: [{ ...derived.tracks[0].items[0], at: 0, duration: 30 }],
  }];
  const editPath = join(outDirectory, "bake-backface-edit.json");
  await writeFile(editPath, `${JSON.stringify(derived)}\n`);
  const launcher = await resolveOsrLauncher();
  const ffmpeg = resolveFfmpeg();
  const ffprobe = resolveFfprobe();

  const bake = async (name) => {
    const out = join(outDirectory, `${name}.mov`);
    await exportWithOsr({
      projectRoot: PROJECT_ROOT, editPath, out, fps: 30, width: 320, height: 180,
      duration: 1, frames: 30, bake: { overlayId: "backface", alpha: true },
      // CI の SwiftShader 検収（AKARI_GPU_SOFT=1）では soft 起動を子へ渡す。alpha ProRes の
      // 2 走 byte 一致は soft でも同じ契約として検査する（焼き器は readback を使わない）。
      soft: process.env.AKARI_GPU_SOFT === "1", launcher, ffmpegCommand: ffmpeg, ffprobeCommand: ffprobe,
    });
    const probe = JSON.parse(execFileSync(ffprobe, [
      "-v", "error", "-select_streams", "v:0", "-count_frames",
      "-show_entries", "stream=codec_name,profile,pix_fmt,width,height,nb_read_frames",
      "-of", "json", out,
    ], { encoding: "utf8" })).streams[0];
    assert.equal(probe.codec_name, "prores");
    // ProRes 4444 の pix_fmt は ffmpeg の版で 10le / 12le が変わる（4444 は仕様上 12-bit）。
    assert.match(probe.pix_fmt, /^yuva444p(?:10|12)le$/u);
    assert.equal(Number(probe.width), 320);
    assert.equal(Number(probe.height), 180);
    assert.equal(Number(probe.nb_read_frames), 30);
    const alpha = execFileSync(ffmpeg, [
      "-v", "error", "-i", out, "-vf", "alphaextract", "-frames:v", "1",
      "-f", "rawvideo", "-pix_fmt", "gray", "-",
    ], { maxBuffer: 16 * 1024 * 1024 });
    assert.ok(alpha.length > 0);
    assert.ok(alpha.some((value) => value < 255), "expected transparent pixels");
    return { path: out, sha256: createHash("sha256").update(await readFile(out)).digest("hex") };
  };

  try {
    const first = await bake("first");
    const second = await bake("second");
    assert.equal(first.sha256, second.sha256, "two bakes must be byte identical");
  } finally {
    await rm(outDirectory, { recursive: true, force: true });
  }
});

test("baking a semi-transparent part keeps straight (unassociated) colour in ProRes 4444", { skip: electronAvailable() ? false : "Electron is unavailable in this environment", timeout: 240_000 }, async () => {
  // 半透明の部品を焼くと、GPU 側は「色 = 乗算前、alpha = mask」として 1 回だけ掛ける
  // （packages/frame-engine/src/compositor/webgl2.ts の layer fragment）。焼いた mov が
  // 乗算済みのままだと alpha が二重に掛かり、OSR より暗くなる（2026-11-21-bake-alpha-parity）。
  // Electron の capture bitmap（NativeImage.toBitmap）は乗算済みなので、焼く前に戻す。
  const outDirectory = join(PROJECT_ROOT, ".akari", "bake-semi-transparent-test");
  await rm(outDirectory, { recursive: true, force: true });
  await mkdir(outDirectory, { recursive: true });
  const edit = JSON.parse(await readFile(join(PROJECT_ROOT, "edit.json"), "utf8"));
  const derived = JSON.parse(JSON.stringify(edit));
  derived.tracks = [{
    id: "bake-semi-transparent", lane: "visual",
    items: [{
      id: "semi-transparent", at: 0, duration: 30,
      source: { kind: "html", path: "overlays/semi-transparent.html" },
    }],
  }];
  const editPath = join(outDirectory, "bake-semi-transparent-edit.json");
  await writeFile(editPath, `${JSON.stringify(derived)}\n`);
  const launcher = await resolveOsrLauncher();
  const ffmpeg = resolveFfmpeg();
  const ffprobe = resolveFfprobe();
  const out = join(outDirectory, "semi-transparent.mov");
  try {
    await exportWithOsr({
      projectRoot: PROJECT_ROOT, editPath, out, fps: 30, width: 320, height: 180,
      duration: 1, frames: 30, bake: { overlayId: "semi-transparent", alpha: true },
      soft: process.env.AKARI_GPU_SOFT === "1", launcher, ffmpegCommand: ffmpeg, ffprobeCommand: ffprobe,
      io: { log: () => {}, error: () => {} },
    });
    const pixels = execFileSync(ffmpeg, [
      "-v", "error", "-i", out, "-vf", "select=eq(n\\,0)", "-vsync", "0", "-frames:v", "1",
      "-f", "rawvideo", "-pix_fmt", "rgba", "-",
    ], { maxBuffer: 16 * 1024 * 1024 });
    const pixelAt = (x, y) => {
      const offset = (y * 320 + x) * 4;
      return [pixels[offset], pixels[offset + 1], pixels[offset + 2], pixels[offset + 3]];
    };
    for (const [label, point, straight] of [
      ["green @0.5", [80, 80], [0, 255, 0]],
      ["white @0.75", [180, 80], [255, 255, 255]],
      ["gray @0.25", [280, 80], [128, 128, 128]],
    ]) {
      const pixel = pixelAt(...point);
      const alpha = pixel[3];
      assert.ok(alpha > 0 && alpha < 255, `${label}: expected a semi-transparent pixel, got alpha ${alpha}`);
      for (const [index, name] of ["R", "G", "B"].entries()) {
        assert.ok(Math.abs(pixel[index] - straight[index]) <= 3,
          `${label}: ${name}=${pixel[index]}, expected straight ${straight[index]} (alpha ${alpha})`);
      }
    }
  } finally {
    await rm(outDirectory, { recursive: true, force: true });
  }
});
