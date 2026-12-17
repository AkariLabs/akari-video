import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  alphaMaskPathFor,
  colorPathFor,
  ensureAlphaIntake,
  prepareAlphaLayers,
} from "../src/alpha-intake.mjs";
import { resolveFfmpeg, resolveFfprobe } from "../src/index.mjs";

const ffmpeg = resolveFfmpeg();
const ffprobe = resolveFfprobe();

function generateAlphaWebm(output) {
  const result = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-f", "lavfi", "-i", "nullsrc=size=96x54:rate=12:duration=1,geq=lum='if(gt(X,2*N),255,0)'",
    "-filter_complex", "[0:v][1:v]alphamerge,format=yuva420p",
    "-an", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-auto-alt-ref", "0",
    "-b:v", "0", "-crf", "10", "-g", "12", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function generateAlphaMov(output) {
  const result = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-f", "lavfi", "-i", "nullsrc=size=96x54:rate=12:duration=1,geq=lum='if(gt(Y,2*N),255,0)'",
    "-filter_complex", "[0:v][1:v]alphamerge,format=yuva444p10le",
    "-an", "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function generateOpaqueMov(output) {
  const result = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function generateOpaqueWebm(output) {
  const result = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-an", "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-b:v", "0", "-crf", "30", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function maskColorRange(file) {
  const result = spawnSync(ffprobe, [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=color_range,color_space,color_transfer,color_primaries,pix_fmt",
    "-of", "json", file,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout).streams?.[0] ?? {};
}

test("alpha intake creates a synchronized color/mask pair, coalesces calls, and skips fresh outputs", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-intake-"));
  try {
    const input = join(directory, "person.webm");
    generateAlphaWebm(input);
    const firstPromise = ensureAlphaIntake(input, { ffmpeg, ffprobe });
    const joinedPromise = ensureAlphaIntake(input, { ffmpeg, ffprobe });
    assert.equal(firstPromise, joinedPromise);
    const first = await firstPromise;
    assert.equal(first.ok, true, first.reason);
    assert.equal(first.alpha, true);
    assert.equal(first.skipped, false);
    assert.equal(first.colorPath, colorPathFor(input));
    assert.equal(first.maskPath, alphaMaskPathFor(input));
    assert.ok((await stat(first.colorPath)).size > 0);
    assert.ok((await stat(first.maskPath)).size > 0);
    assert.equal(first.probe.color.nb_frames, first.probe.mask.nb_frames);
    assert.equal(first.probe.color.r_frame_rate, first.probe.mask.r_frame_rate);

    const second = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
    assert.equal(second.ok, true, second.reason);
    assert.equal(second.skipped, true);

    const prepared = await prepareAlphaLayers({ layers: [{ id: "person", src: "person.webm" }] }, {
      projectRoot: directory,
      ensure: (source) => ensureAlphaIntake(source, { ffmpeg, ffprobe }),
    });
    assert.deepEqual(prepared.warnings, []);
    assert.equal(prepared.edit.layers[0].src, "person.color.mp4");
    assert.equal(prepared.edit.layers[0].mask, "person.mask.mp4");

    const explicit = await prepareAlphaLayers({ layers: [{
      id: "person", src: "person.webm", mask: "declared.mask.mp4",
    }] }, {
      projectRoot: directory,
      ensure: (source) => ensureAlphaIntake(source, { ffmpeg, ffprobe }),
    });
    assert.equal(explicit.edit.layers[0].src, "person.color.mp4");
    assert.equal(explicit.edit.layers[0].mask, "declared.mask.mp4");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("alpha intake returns a non-throwing failure and layer preparation skips only that layer", async () => {
  const missing = join(tmpdir(), `akari-alpha-missing-${process.pid}.webm`);
  const result = await ensureAlphaIntake(missing, { ffmpeg, ffprobe });
  assert.equal(result.ok, false);
  assert.match(result.reason, /ENOENT|no such file/u);

  const prepared = await prepareAlphaLayers({ layers: [
    { id: "broken", src: missing },
    { id: "ordinary", src: "ordinary.mp4" },
  ] }, { projectRoot: "/", ensure: async () => result });
  assert.deepEqual(prepared.edit.layers.map(layer => layer.id), ["ordinary"]);
  assert.equal(prepared.warnings.length, 1);
  assert.match(prepared.warnings[0], /broken/u);
});

test("alpha intake accepts alpha pixel formats in MOV without forcing a VP9 decoder", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-mov-"));
  try {
    const input = join(directory, "person.mov");
    generateAlphaMov(input);
    const result = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
    assert.equal(result.ok, true, result.reason);
    assert.equal(result.alpha, true);
    assert.equal(result.probe.color.codec_name, "h264");
    assert.equal(result.probe.mask.codec_name, "h264");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("alpha intake keeps 4:4:4 color for ProRes 4444 input and leaves 4:2:0 webm alone", { timeout: 180_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-444-"));
  try {
    const mov = join(directory, "part.mov");
    generateAlphaMov(mov);
    const movResult = await ensureAlphaIntake(mov, { ffmpeg, ffprobe });
    assert.equal(movResult.ok, true, movResult.reason);
    assert.equal(movResult.probe.color.pix_fmt, "yuv444p");
    assert.equal(movResult.probe.mask.codec_name, "h264");
    // mask は alpha を luma に持つ full-range H.264。limited に落ちると alpha が
    // 16..235 に縮み、合成が 1 弱暗くなる（実測 MAD 0.9988）。値域を固定する。
    assert.equal(maskColorRange(movResult.maskPath).color_range, "pc");

    const webm = join(directory, "person.webm");
    generateAlphaWebm(webm);
    const webmResult = await ensureAlphaIntake(webm, { ffmpeg, ffprobe });
    assert.equal(webmResult.ok, true, webmResult.reason);
    assert.equal(webmResult.probe.color.pix_fmt, "yuv420p");
    assert.equal(maskColorRange(webmResult.maskPath).color_range, "pc");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("alpha intake re-encodes a stale 4:2:0 color mp4 when the source is 4:4:4", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-stale-"));
  try {
    const mov = join(directory, "part.mov");
    generateAlphaMov(mov);
    const first = await ensureAlphaIntake(mov, { ffmpeg, ffprobe });
    assert.equal(first.probe.color.pix_fmt, "yuv444p");
    // 旧版が書いた 420 の色 mp4 を新しい mtime で置き、4444 入力なら作り直すことを見る。
    const overwritten = spawnSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-y", "-i", mov,
      "-map", "0:v:0", "-an", "-vf", "setpts=PTS-STARTPTS,format=yuv420p",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30",
      "-threads", "1", first.colorPath,
    ], { encoding: "utf8", timeout: 60_000 });
    assert.equal(overwritten.status, 0, overwritten.stderr || overwritten.error?.message);
    const second = await ensureAlphaIntake(mov, { ffmpeg, ffprobe });
    assert.equal(second.ok, true, second.reason);
    assert.equal(second.skipped, false);
    assert.equal(second.probe.color.pix_fmt, "yuv444p");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("prepareAlphaLayers reports baked-layer intake failures separately while ordinary failures still skip", async () => {
  const failure = { ok: false, alpha: null, skipped: false, reason: "disk full", colorPath: "/x.color.mp4", maskPath: "/x.mask.mp4" };
  const prepared = await prepareAlphaLayers({ layers: [
    { id: "bake-o1", kind: "baked", src: "bake.mov" },
    { id: "ordinary", kind: "video", src: "ordinary.webm" },
  ] }, { projectRoot: "/", ensure: async () => failure });
  assert.deepEqual(prepared.bakedFailures, [{ id: "bake-o1", index: 0, reason: "disk full" }]);
  assert.deepEqual(prepared.edit.layers, []);
  assert.equal(prepared.warnings.length, 2);
  assert.match(prepared.warnings[0], /bake-o1/u);
  assert.match(prepared.warnings[1], /ordinary/u);
});

test("B15: 壊れたシンボリックリンクのロックでも alpha 取り込みが止まらず警告して層を外す", {
  timeout: 120_000,
}, async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-alpha-broken-lock-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  const input = join(projectRoot, "footage", "person.webm");
  generateAlphaWebm(input);
  const lockPath = `${colorPathFor(input)}.intake.lock`;
  await symlink(join(projectRoot, "missing-lock-target"), lockPath, "dir");
  const moduleUrl = new URL("../src/alpha-intake.mjs", import.meta.url).href;
  const script = `
    import { colorPathFor, ensureAlphaIntake, prepareAlphaLayers } from ${JSON.stringify(moduleUrl)};
    const projectRoot = ${JSON.stringify(projectRoot)};
    const input = ${JSON.stringify(input)};
    const prepared = await prepareAlphaLayers({
      layers: [{ id: "person", src: "footage/person.webm" }],
    }, { projectRoot });
    const direct = await ensureAlphaIntake(input, {
      projectRoot,
      colorOut: colorPathFor(input),
    });
    console.log(JSON.stringify({
      layers: prepared.edit.layers.length,
      warnings: prepared.warnings,
      ok: direct.ok,
      reason: direct.reason,
    }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: projectRoot,
    encoding: "utf8",
    timeout: 20_000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.error, undefined, `child did not finish in time: ${result.error?.message ?? ""}`);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(parsed.layers, 0);
  assert.equal(parsed.warnings.length, 1);
  assert.match(parsed.warnings[0], /ロック|lock/u);
  assert.match(parsed.warnings[0], /シンボリック|ディレクトリ/u);
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /ロック|lock/u);
  assert.match(parsed.reason, /シンボリック|ディレクトリ/u);
  assert.equal((await lstat(lockPath)).isSymbolicLink(), true);
  await assert.rejects(stat(colorPathFor(input)), { code: "ENOENT" });
});

test("B9: prepareAlphaLayers rejects outside paths and symlinks before probe/convert", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "akari-alpha-rejected-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const outside = join(base, "outside");
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "clip.mov"), "outside-bytes");
  await symlink(join(outside, "clip.mov"), join(projectRoot, "assets", "link.mov"));
  const ensured = [];
  const prepared = await prepareAlphaLayers({ layers: [
    { id: "outside", src: "../outside/clip.mov" },
    { id: "link", src: "assets/link.mov" },
  ] }, {
    projectRoot,
    ensure: async (source) => {
      ensured.push(source);
      return { ok: false, alpha: null, skipped: false, reason: "should not be called", colorPath: "/x.color.mp4", maskPath: "/x.mask.mp4" };
    },
  });
  assert.deepEqual(ensured, [], "rejected alpha inputs must not reach probe/convert");
  assert.equal(prepared.edit.layers.length, 0);
  assert.equal(prepared.warnings.length, 2, JSON.stringify(prepared.warnings));
  for (const warning of prepared.warnings) assert.match(warning, /拒否/u);
  assert.deepEqual((await readdir(outside)).sort(), ["clip.mov"]);
});

test("B9: library alpha source is read from library and derivatives stay inside project cache", { timeout: 180_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "akari-alpha-library-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const libraryRoot = join(base, "library");
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await mkdir(libraryRoot, { recursive: true });
  const libraryFile = join(libraryRoot, "person.mov");
  generateAlphaMov(libraryFile);
  const before = (await readdir(libraryRoot)).sort();
  const prepared = await prepareAlphaLayers({ layers: [
    { id: "person", src: "assets/video/person.mov" },
  ] }, {
    projectRoot,
    resolveInput: () => ({ absolute: libraryFile, scope: "library", libraryRoot }),
  });
  assert.deepEqual(prepared.warnings, [], JSON.stringify(prepared.warnings));
  assert.equal(prepared.edit.layers.length, 1);
  const layer = prepared.edit.layers[0];
  assert.match(layer.src, /^\.akari\/cache\/media\//u);
  assert.match(layer.mask, /^\.akari\/cache\/media\//u);
  assert.ok((await stat(join(projectRoot, layer.src))).isFile());
  assert.ok((await stat(join(projectRoot, layer.mask))).isFile());
  assert.deepEqual((await readdir(libraryRoot)).sort(), before, "library root is read-only");
});

test("B13: アルファ取り込みの派生先キャッシュがプロジェクト外を指すと書き込まない", { timeout: 180_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "akari-alpha-unsafe-cache-"));
  const outside = await mkdtemp(join(tmpdir(), "akari-alpha-outside-cache-"));
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  const projectRoot = join(base, "project");
  const libraryRoot = join(base, "library");
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await mkdir(join(projectRoot, ".akari", "cache"), { recursive: true });
  await symlink(outside, join(projectRoot, ".akari", "cache", "media"));
  await mkdir(libraryRoot, { recursive: true });
  const libraryFile = join(libraryRoot, "person.mov");
  generateAlphaMov(libraryFile);
  const prepared = await prepareAlphaLayers({ layers: [
    { id: "person", src: "assets/video/person.mov" },
  ] }, {
    projectRoot,
    resolveInput: () => ({ absolute: libraryFile, scope: "library", libraryRoot }),
  });
  assert.equal(prepared.edit.layers.length, 0);
  assert.equal(prepared.warnings.length, 1, JSON.stringify(prepared.warnings));
  assert.match(prepared.warnings[0], /キャッシュ保存先/u);
  assert.deepEqual(await readdir(outside), []);

  const direct = await ensureAlphaIntake(libraryFile, {
    projectRoot,
    colorOut: join(projectRoot, ".akari", "cache", "media", "person.color.mp4"),
    maskOut: join(projectRoot, ".akari", "cache", "media", "person.mask.mp4"),
  });
  assert.equal(direct.ok, false);
  assert.match(direct.reason, /キャッシュ保存先/u);
  assert.deepEqual(await readdir(outside), []);
});

test("B14: リンク経由のプロジェクト root でも相対パスの .mov / .webm レイヤーを取り込む（透明・不透明）", { timeout: 240_000 }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "akari-alpha-link-root-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const linkedRoot = join(base, "link");
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  await symlink(projectRoot, linkedRoot, "dir");
  generateAlphaMov(join(projectRoot, "footage", "person-mov.mov"));
  generateAlphaWebm(join(projectRoot, "footage", "person-webm.webm"));
  generateOpaqueMov(join(projectRoot, "footage", "opaque-mov.mov"));
  generateOpaqueWebm(join(projectRoot, "footage", "opaque-webm.webm"));

  const prepared = await prepareAlphaLayers({ layers: [
    { id: "transparent-mov", src: "footage/person-mov.mov" },
    { id: "transparent-webm", src: "footage/person-webm.webm" },
    { id: "opaque-mov", src: "footage/opaque-mov.mov" },
    { id: "opaque-webm", src: "footage/opaque-webm.webm" },
  ] }, { projectRoot: linkedRoot });

  assert.deepEqual(prepared.warnings, [], JSON.stringify(prepared.warnings));
  assert.deepEqual(prepared.bakedFailures, []);
  const byId = new Map(prepared.edit.layers.map(layer => [layer.id, layer]));
  assert.deepEqual([...byId.keys()].sort(), [
    "opaque-mov", "opaque-webm", "transparent-mov", "transparent-webm",
  ]);
  assert.equal(byId.get("transparent-mov").src, "footage/person-mov.color.mp4");
  assert.equal(byId.get("transparent-mov").mask, "footage/person-mov.mask.mp4");
  assert.equal(byId.get("transparent-webm").src, "footage/person-webm.color.mp4");
  assert.equal(byId.get("transparent-webm").mask, "footage/person-webm.mask.mp4");
  assert.equal(byId.get("opaque-mov").src, "footage/opaque-mov.mov");
  assert.equal(byId.get("opaque-mov").mask, undefined);
  assert.equal(byId.get("opaque-webm").src, "footage/opaque-webm.webm");
  assert.ok((await stat(join(projectRoot, "footage", "person-mov.color.mp4"))).isFile());
  assert.ok((await stat(join(projectRoot, "footage", "person-mov.mask.mp4"))).isFile());
});

test("alpha intake: 古い非空ロックは中身ごと消さず、取り込みを見送って警告する", {
  timeout: 120_000,
}, async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-alpha-nonempty-lock-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  const input = join(projectRoot, "footage", "person.webm");
  generateAlphaWebm(input);
  const lockPath = `${colorPathFor(input)}.intake.lock`;
  await mkdir(lockPath, { recursive: true });
  const kept = join(lockPath, "important.txt");
  await writeFile(kept, "do-not-delete");
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await utimes(lockPath, past, past);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "footage/person.webm" }],
  }, { projectRoot });

  assert.equal(prepared.edit.layers.length, 0);
  assert.equal(prepared.warnings.length, 1);
  assert.match(prepared.warnings[0], /ロック|lock/u);
  assert.match(prepared.warnings[0], /ディレクトリ/u);
  assert.equal((await lstat(lockPath)).isDirectory(), true);
  assert.equal(await readFile(kept, "utf8"), "do-not-delete");
  await assert.rejects(stat(colorPathFor(input)), { code: "ENOENT" });
});

test("alpha intake: 古い空ロックは回収して取り込みを続ける", {
  timeout: 120_000,
}, async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-alpha-empty-lock-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  const input = join(projectRoot, "footage", "person.webm");
  generateAlphaWebm(input);
  const lockPath = `${colorPathFor(input)}.intake.lock`;
  await mkdir(lockPath, { recursive: true });
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await utimes(lockPath, past, past);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "footage/person.webm" }],
  }, { projectRoot });

  assert.deepEqual(prepared.warnings, []);
  assert.equal(prepared.edit.layers.length, 1);
  assert.equal(prepared.edit.layers[0].src, "footage/person.color.mp4");
  await assert.rejects(lstat(lockPath), { code: "ENOENT" });
});

test("alpha intake: 別プロセスが保持する正当なロックを待って完了する", {
  timeout: 120_000,
}, async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-alpha-wait-lock-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  const input = join(projectRoot, "footage", "person.webm");
  generateAlphaWebm(input);
  const lockPath = `${colorPathFor(input)}.intake.lock`;
  await mkdir(lockPath, { recursive: true });

  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs");
    setTimeout(() => { try { fs.rmdirSync(${JSON.stringify(lockPath)}); } catch {} }, 400);
  `], { stdio: "ignore" });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "footage/person.webm" }],
  }, { projectRoot });
  const exit = await exited;

  assert.equal(exit.code, 0, `child exit: ${JSON.stringify(exit)}`);
  assert.deepEqual(prepared.warnings, []);
  assert.equal(prepared.edit.layers.length, 1);
  assert.equal(prepared.edit.layers[0].src, "footage/person.color.mp4");
});

test("alpha intake: ロック解放時も中身のあるロックディレクトリを削除しない", {
  timeout: 120_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-release-lock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.webm");
  generateAlphaWebm(input);
  const lockPath = `${colorPathFor(input)}.intake.lock`;
  const inside = join(lockPath, "placed-during-run.txt");

  const result = await ensureAlphaIntake(input, {
    ffmpeg,
    ffprobe,
    ensureMask: (src, opts) => {
      spawnSync(process.execPath, ["-e", `
        const fs = require("node:fs");
        fs.writeFileSync(${JSON.stringify(inside)}, "keep-me");
      `]);
      return { ok: false, path: opts.out, skipped: false, reason: "stop-after-placing-file" };
    },
  });
  assert.equal(result.ok, false);
  assert.equal((await lstat(lockPath)).isDirectory(), true);
  assert.equal(await readFile(inside, "utf8"), "keep-me");
});
