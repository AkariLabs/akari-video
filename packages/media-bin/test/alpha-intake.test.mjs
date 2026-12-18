import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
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

test("alpha intake reuses a fresh pair in a read-only cache", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-alpha-read-only-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "person.mov");
  const cache = join(root, ".akari", "cache", "media");
  generateAlphaMov(input);
  const options = {
    projectRoot: root, ffmpeg, ffprobe,
    colorOut: join(cache, "person.color.mp4"),
    maskOut: join(cache, "person.mask.mp4"),
  };
  const first = await ensureAlphaIntake(input, options);
  assert.equal(first.ok, true, first.reason);
  assert.equal(first.skipped, false);
  const mkdirSync = fs.mkdirSync;
  t.mock.method(fs, "mkdirSync", (directory, ...args) => {
    if (directory.endsWith(".intake.lock")) {
      throw Object.assign(new Error("read-only cache"), { code: "EROFS" });
    }
    return mkdirSync(directory, ...args);
  });
  const cached = await ensureAlphaIntake(input, options);
  assert.equal(cached.ok, true, cached.reason);
  assert.equal(cached.skipped, true);
  assert.equal(cached.colorPath, first.colorPath);
  assert.equal(cached.maskPath, first.maskPath);
  const forced = await ensureAlphaIntake(input, { ...options, force: true });
  assert.equal(forced.ok, false);
  assert.match(forced.reason, /read-only cache/u);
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

test("alpha intake: 明示マスクがある層では自動マスクを作らず、宣言済みマスクを上書きしない", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-explicit-mask-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const real = join(directory, "person.mov");
  generateAlphaMov(real);
  await symlink(real, join(directory, "alias.mov"));
  const explicitMask = join(directory, "person.mask.mp4");
  const explicitBytes = Buffer.from("user-authored-explicit-mask");
  await writeFile(explicitMask, explicitBytes);
  const past = new Date(Date.now() - 60_000);
  await utimes(explicitMask, past, past);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "alias.mov", mask: "person.mask.mp4" }],
  }, { projectRoot: directory });

  assert.deepEqual(prepared.warnings, []);
  const layer = prepared.edit.layers[0];
  assert.equal(layer.mask, "person.mask.mp4");
  assert.equal(layer.src, "person.color.mp4");
  assert.deepEqual(await readFile(explicitMask), explicitBytes, "宣言済みマスクを書き換えない");
  assert.ok((await stat(join(directory, layer.src))).isFile());
});

test("alpha intake: 別レイヤーが宣言するマスクと同じ実体には書かず、専用キャッシュの別名へ作る", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-declared-mask-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const real = join(directory, "person.mov");
  generateAlphaMov(real);
  await symlink(real, join(directory, "alias.mov"));
  generateOpaqueMov(join(directory, "other.mov"));
  const explicitMask = join(directory, "person.mask.mp4");
  const explicitBytes = Buffer.from("mask-used-by-another-layer");
  await writeFile(explicitMask, explicitBytes);
  const past = new Date(Date.now() - 60_000);
  await utimes(explicitMask, past, past);

  const prepared = await prepareAlphaLayers({
    layers: [
      { id: "person", src: "alias.mov" },
      { id: "other", src: "other.mov", mask: "person.mask.mp4" },
    ],
  }, { projectRoot: directory });

  assert.deepEqual(prepared.warnings, []);
  const byId = new Map(prepared.edit.layers.map((layer) => [layer.id, layer]));
  assert.equal(byId.get("other").mask, "person.mask.mp4");
  assert.match(byId.get("person").mask, /^\.akari\/cache\/media\/person\.[0-9a-f]{12}\.mask\.mp4$/u);
  assert.ok((await stat(join(directory, byId.get("person").mask))).isFile());
  assert.deepEqual(await readFile(explicitMask), explicitBytes, "宣言済みマスクを書き換えない");
});

test("alpha intake: 目印のない既存の派生物は新しければ作り直さずそのまま使う", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-legacy-fresh-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.webm");
  generateAlphaWebm(input);
  const first = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(first.ok, true, first.reason);
  // 旧版が書いた派生物（メタデータなし）を作る。
  await rm(`${first.colorPath}.json`, { force: true });
  await rm(`${first.maskPath}.json`, { force: true });
  const colorBefore = await stat(first.colorPath);
  const maskBefore = await stat(first.maskPath);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "person.webm" }],
  }, { projectRoot: directory });
  assert.deepEqual(prepared.warnings, []);
  assert.equal(prepared.edit.layers[0].src, "person.color.mp4");
  assert.equal(prepared.edit.layers[0].mask, "person.mask.mp4");
  assert.equal((await stat(first.colorPath)).mtimeMs, colorBefore.mtimeMs);
  assert.equal((await stat(first.maskPath)).mtimeMs, maskBefore.mtimeMs);
});

test("alpha intake: 目印のない古い派生物は書き換えず専用キャッシュへ作る", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-legacy-stale-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.mov");
  generateAlphaMov(input);
  const legacyColor = colorPathFor(input);
  const legacyMask = alphaMaskPathFor(input);
  const colorBytes = Buffer.from("legacy-unconfirmed-color");
  const maskBytes = Buffer.from("legacy-unconfirmed-mask");
  await writeFile(legacyColor, colorBytes);
  await writeFile(legacyMask, maskBytes);
  const past = new Date(Date.now() - 60_000);
  await utimes(legacyColor, past, past);
  await utimes(legacyMask, past, past);

  const first = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(first.ok, true, first.reason);
  assert.match(first.colorPath, /^.*\.akari[\\/]cache[\\/]media[\\/]person\.[0-9a-f]{12}\.color\.mp4$/u);
  assert.match(first.maskPath, /^.*\.akari[\\/]cache[\\/]media[\\/]person\.[0-9a-f]{12}\.mask\.mp4$/u);
  assert.equal(first.probe.color.pix_fmt, "yuv444p");
  assert.deepEqual(await readFile(legacyColor), colorBytes, "目印のない古い色 mp4 を書き換えない");
  assert.deepEqual(await readFile(legacyMask), maskBytes, "目印のない古いマスクを書き換えない");

  const second = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.skipped, true);
  assert.equal(second.colorPath, first.colorPath);
  assert.equal(second.maskPath, first.maskPath);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "person.mov" }],
  }, { projectRoot: directory });
  assert.deepEqual(prepared.warnings, []);
  assert.match(prepared.edit.layers[0].src, /^\.akari\/cache\/media\//u);
  assert.match(prepared.edit.layers[0].mask, /^\.akari\/cache\/media\//u);
});

test("alpha intake: 4:4:4 入力で更新日の新しい目印なし 4:2:0 色 mp4 も置き換えずキャッシュへ作る", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-legacy-420-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.mov");
  generateAlphaMov(input);
  const first = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(first.ok, true, first.reason);
  const colorPath = first.colorPath;
  const maskPath = first.maskPath;
  // 旧版の目印なし状態にして、色だけを更新日の新しい 4:2:0 に差し替える。
  await rm(`${colorPath}.json`, { force: true });
  await rm(`${maskPath}.json`, { force: true });
  const converted = spawnSync(ffmpeg, [
    "-hide_banner", "-loglevel", "error", "-y", "-i", input,
    "-map", "0:v:0", "-an", "-vf", "setpts=PTS-STARTPTS,format=yuv420p",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30",
    "-threads", "1", colorPath,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(converted.status, 0, converted.stderr || converted.error?.message);
  const legacyColorBytes = await readFile(colorPath);
  const maskBefore = await stat(maskPath);

  const second = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(second.ok, true, second.reason);
  assert.equal(second.probe.color.pix_fmt, "yuv444p");
  assert.match(second.colorPath, /^.*\.akari[\\/]cache[\\/]media[\\/]person\.[0-9a-f]{12}\.color\.mp4$/u);
  assert.equal(second.maskPath, maskPath, "新しさの条件を満たす目印なしマスクはそのまま使う");
  assert.deepEqual(await readFile(colorPath), legacyColorBytes, "目印のない 4:2:0 色 mp4 を書き換えない");
  assert.equal((await stat(maskPath)).mtimeMs, maskBefore.mtimeMs);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "person.mov" }],
  }, { projectRoot: directory });
  assert.deepEqual(prepared.warnings, []);
  assert.match(prepared.edit.layers[0].src, /^\.akari\/cache\/media\//u);
  assert.equal(prepared.edit.layers[0].mask, "person.mask.mp4");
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

test("alpha intake: 目印のない新鮮な通常ファイルでも派生物と確認できなければ書き換えずキャッシュへ作る", {
  timeout: 120_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-unconfirmed-fresh-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.webm");
  generateAlphaWebm(input);
  const colorPath = colorPathFor(input);
  const maskPath = alphaMaskPathFor(input);
  const colorBytes = Buffer.from("not-a-color-derivative");
  const maskBytes = Buffer.from("not-a-mask-derivative");
  await writeFile(colorPath, colorBytes);
  await writeFile(maskPath, maskBytes);

  const prepared = await prepareAlphaLayers({
    layers: [{ id: "person", src: "person.webm" }],
  }, { projectRoot: directory });

  assert.deepEqual(prepared.warnings, []);
  const layer = prepared.edit.layers[0];
  assert.match(layer.src, /^\.akari\/cache\/media\/person\.[0-9a-f]{12}\.color\.mp4$/u);
  assert.match(layer.mask, /^\.akari\/cache\/media\/person\.[0-9a-f]{12}\.mask\.mp4$/u);
  assert.ok((await stat(join(directory, layer.src))).isFile());
  assert.ok((await stat(join(directory, layer.mask))).isFile());
  assert.deepEqual(await readFile(colorPath), colorBytes);
  assert.deepEqual(await readFile(maskPath), maskBytes);
});

test("alpha intake: 宣言済み入力と衝突する色の派生先にも書かず、キャッシュの別名へ作る", {
  timeout: 120_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-color-conflict-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const real = join(directory, "person.mov");
  generateAlphaMov(real);
  await symlink(real, join(directory, "alias.mov"));
  const declaredColor = join(directory, "person.color.mp4");
  const declaredBytes = Buffer.from("declared-color-material");
  await writeFile(declaredColor, declaredBytes);

  const prepared = await prepareAlphaLayers({
    layers: [
      { id: "person", src: "alias.mov" },
      { id: "declared", src: "person.color.mp4" },
    ],
  }, { projectRoot: directory });

  assert.deepEqual(prepared.warnings, []);
  const byId = new Map(prepared.edit.layers.map((layer) => [layer.id, layer]));
  assert.match(byId.get("person").src, /^\.akari\/cache\/media\/person\.[0-9a-f]{12}\.color\.mp4$/u);
  assert.equal(byId.get("person").mask, "person.mask.mp4");
  assert.equal(byId.get("declared").src, "person.color.mp4");
  assert.deepEqual(await readFile(declaredColor), declaredBytes);
});

test("alpha intake: 同じアルファ素材を明示マスクあり層となし層が同時に使うときも両方のマスクが揃う", {
  timeout: 180_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-shared-source-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "person.webm");
  generateAlphaWebm(input);
  const customMask = join(directory, "custom.mask.mp4");
  const customBytes = Buffer.from("custom-mask-bytes");
  await writeFile(customMask, customBytes);

  const prepared = await prepareAlphaLayers({
    layers: [
      { id: "with-explicit", src: "person.webm", mask: "custom.mask.mp4" },
      { id: "with-auto", src: "person.webm" },
    ],
  }, { projectRoot: directory });

  assert.deepEqual(prepared.warnings, []);
  const byId = new Map(prepared.edit.layers.map((layer) => [layer.id, layer]));
  assert.equal(byId.get("with-explicit").src, "person.color.mp4");
  assert.equal(byId.get("with-explicit").mask, "custom.mask.mp4");
  assert.equal(byId.get("with-auto").src, "person.color.mp4");
  assert.equal(byId.get("with-auto").mask, "person.mask.mp4");
  assert.ok((await stat(join(directory, "person.mask.mp4"))).isFile());
  assert.deepEqual(await readFile(customMask), customBytes);
});

test("alpha intake: 派生物やメタデータが FIFO・シンボリックリンクのときは読まずに見送り警告する", {
  timeout: 120_000,
}, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "akari-alpha-terminal-safety-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputA = join(directory, "fifo-meta.webm");
  const inputB = join(directory, "symlink-out.webm");
  generateAlphaWebm(inputA);
  generateAlphaWebm(inputB);

  const outside = join(directory, "outside-target.mp4");
  await writeFile(outside, "keep-outside");
  await symlink(outside, colorPathFor(inputB));
  const symlinkPrepared = await prepareAlphaLayers({
    layers: [{ id: "sym", src: "symlink-out.webm" }],
  }, { projectRoot: directory });
  assert.equal(symlinkPrepared.edit.layers.length, 0);
  assert.equal(symlinkPrepared.warnings.length, 1);
  assert.match(symlinkPrepared.warnings[0], /シンボリック|末端/u);
  assert.equal(await readFile(outside, "utf8"), "keep-outside");
  assert.equal((await lstat(colorPathFor(inputB))).isSymbolicLink(), true);

  await writeFile(colorPathFor(inputA), "existing-color");
  const metaFifo = `${colorPathFor(inputA)}.json`;
  const mkfifo = spawnSync("mkfifo", [metaFifo], { encoding: "utf8" });
  if (mkfifo.error || mkfifo.status !== 0) {
    t.skip(`mkfifo が使えない環境です: ${mkfifo.error?.message ?? mkfifo.stderr}`);
    return;
  }
  const moduleUrl = new URL("../src/alpha-intake.mjs", import.meta.url).href;
  const script = `
    import { ensureAlphaIntake, prepareAlphaLayers } from ${JSON.stringify(moduleUrl)};
    const projectRoot = ${JSON.stringify(directory)};
    const input = ${JSON.stringify(inputA)};
    const direct = await ensureAlphaIntake(input, { projectRoot });
    const prepared = await prepareAlphaLayers({
      layers: [{ id: "fifo", src: "fifo-meta.webm" }],
    }, { projectRoot });
    console.log(JSON.stringify({
      ok: direct.ok,
      reason: direct.reason,
      layers: prepared.edit.layers.length,
      warnings: prepared.warnings,
    }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: directory,
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
  });
  assert.equal(result.error, undefined, `child did not finish in time: ${result.error?.message ?? ""}`);
  assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1));
  assert.equal(parsed.ok, false);
  assert.match(parsed.reason, /通常ファイル|シンボリック|メタデータ/u);
  assert.equal(parsed.layers, 0);
  assert.equal(parsed.warnings.length, 1);
  assert.equal((await lstat(metaFifo)).isFIFO(), true);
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

for (const declaration of ["keyframes", "undeclared", "missing-keyframes"]) {
  test(`alpha intake preserves a ${declaration} JSON at the color sidecar path`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "akari-alpha-sidecar-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "motion"));
    generateAlphaMov(join(root, "motion/person.mov"));
    const sidecar = "motion/person.color.mp4.json";
    const original = '{"keyframes":[]}\n';
    if (declaration !== "missing-keyframes") await writeFile(join(root, sidecar), original);
    const result = await prepareAlphaLayers({
      layers: [{ id: "person", src: "motion/person.mov" }],
      tracks: declaration === "undeclared" ? [] : [{ items: [{ keyframes: { path: sidecar } }] }],
    }, { projectRoot: root });
    assert.deepEqual(result.warnings, []);
    if (declaration === "missing-keyframes") {
      await assert.rejects(stat(join(root, sidecar)), { code: "ENOENT" });
    } else {
      assert.equal(await readFile(join(root, sidecar), "utf8"), original);
    }
    assert.match(result.edit.layers[0].src, /^\.akari\/cache\/media\/person\.[^.]+\.color\.mp4$/u);
    await assert.rejects(stat(join(root, "motion/person.color.mp4")), { code: "ENOENT" });
  });
}

test("alpha intake never pairs a linked WebM with another input's mask", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-alpha-pair-origin-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mov = join(root, "person.mov");
  const webm = join(root, "person.webm");
  generateAlphaMov(mov);
  generateAlphaWebm(webm);
  await symlink("person.webm", join(root, "alias.webm"));
  // Produce a reference from WebM alone and leave the default slots to MOV.
  const reference = await ensureAlphaIntake(webm, {
    ffmpeg, ffprobe, colorOut: join(root, "reference.color.mp4"), maskOut: join(root, "reference.mask.mp4"),
  });
  const first = await ensureAlphaIntake(mov, { ffmpeg, ffprobe });
  assert.equal(reference.ok, true, reference.reason);
  assert.equal(first.ok, true, first.reason);
  const movMask = await readFile(first.maskPath);
  const webmMask = await readFile(reference.maskPath);
  assert.notDeepEqual(movMask, webmMask);

  const edit = { layers: [{ id: "person", src: "alias.webm" }] };
  const prepared = await prepareAlphaLayers(edit, { projectRoot: root });
  assert.deepEqual(prepared.warnings, []);
  const actual = prepared.layerResults[0].intake;
  assert.notEqual(actual.maskPath, first.maskPath);
  assert.deepEqual(await readFile(actual.maskPath), webmMask);
  assert.deepEqual(await readFile(first.maskPath), movMask);
  for (const output of [actual.colorPath, actual.maskPath]) {
    assert.equal(JSON.parse(await readFile(`${output}.json`, "utf8")).input, await realpath(webm));
  }
  const again = await prepareAlphaLayers(edit, { projectRoot: root });
  assert.deepEqual(again.edit, prepared.edit);
  assert.equal(again.layerResults[0].intake.skipped, true);
});

test("alpha intake reuses a legacy verification across processes until a file changes", {
  skip: process.platform === "win32" && "the test wraps ffprobe with an executable script",
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "akari-alpha-legacy-verification-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "person.webm");
  generateAlphaWebm(input);
  const first = await ensureAlphaIntake(input, { ffmpeg, ffprobe });
  assert.equal(first.ok, true, first.reason);
  const original = await Promise.all([first.colorPath, first.maskPath].map(file => readFile(file)));
  for (const output of [first.colorPath, first.maskPath]) await rm(`${output}.json`);

  const probeLog = join(root, "frame-count.log");
  const wrapper = join(root, "ffprobe.mjs");
  await writeFile(wrapper, `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args.includes("-count_frames")) appendFileSync(${JSON.stringify(probeLog)}, args.at(-1) + "\\n");
const result = spawnSync(${JSON.stringify(ffprobe)}, args, { stdio: "inherit" });
process.exitCode = result.status ?? 1;
`, { mode: 0o700 });

  const moduleUrl = new URL("../src/alpha-intake.mjs", import.meta.url).href;
  const reload = () => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { ensureAlphaIntake } from ${JSON.stringify(moduleUrl)};
      const result = await ensureAlphaIntake(${JSON.stringify(input)}, ${JSON.stringify({ ffmpeg, ffprobe: wrapper })});
      console.log(JSON.stringify(result));
    `], { encoding: "utf8", timeout: 30_000 });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return JSON.parse(result.stdout);
  };
  const firstReuse = reload();
  assert.equal(firstReuse.ok, true, firstReuse.reason);
  assert.equal(firstReuse.skipped, true);
  assert.ok((await readFile(probeLog, "utf8")).includes(first.maskPath));
  await writeFile(probeLog, "");
  const secondReuse = reload();
  assert.equal(secondReuse.ok, true, secondReuse.reason);
  assert.equal(secondReuse.skipped, true);
  assert.equal(await readFile(probeLog, "utf8"), "", "repeat intake must avoid frame counting");
  for (const [index, output] of [first.colorPath, first.maskPath].entries()) {
    assert.deepEqual(await readFile(output), original[index]);
    await assert.rejects(stat(`${output}.json`), { code: "ENOENT" });
  }

  await writeFile(first.maskPath, "no longer a valid mask");
  const changed = reload();
  assert.equal(changed.ok, true, changed.reason);
  assert.notEqual(changed.maskPath, first.maskPath);
  assert.equal(changed.colorPath, first.colorPath);
  assert.equal(await readFile(first.maskPath, "utf8"), "no longer a valid mask");
  assert.ok((await readFile(probeLog, "utf8")).includes(first.maskPath));
});

test("a foreign alpha marker leaves its unmarked companion in place", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "akari-alpha-legacy-origin-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mov = join(root, "person.mov");
  const webm = join(root, "person.webm");
  generateAlphaMov(mov);
  generateAlphaWebm(webm);
  const previous = await ensureAlphaIntake(mov, { ffmpeg, ffprobe });
  assert.equal(previous.ok, true, previous.reason);
  const foreignMask = await readFile(previous.maskPath);
  await rm(mov);
  await rm(`${previous.maskPath}.json`);

  const next = await ensureAlphaIntake(webm, { ffmpeg, ffprobe });
  assert.equal(next.ok, true, next.reason);
  assert.notEqual(next.maskPath, previous.maskPath);
  assert.deepEqual(await readFile(previous.maskPath), foreignMask);
  assert.equal(JSON.parse(await readFile(`${next.maskPath}.json`, "utf8")).input, webm);
});

test("alpha intake retains unmarked derivatives next to a declared legacy alias", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "akari-alpha-legacy-alias-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "person.webm");
  const alias = join(root, "alias.webm");
  generateAlphaWebm(input);
  await symlink(input, alias);
  const old = await ensureAlphaIntake(input, {
    ffmpeg, ffprobe, colorOut: colorPathFor(alias), maskOut: alphaMaskPathFor(alias),
  });
  assert.equal(old.ok, true, old.reason);
  for (const file of [old.colorPath, old.maskPath]) await rm(`${file}.json`);
  const before = await Promise.all([old.colorPath, old.maskPath].map(file => readFile(file)));

  const edit = { layers: [{ id: "person", src: "alias.webm" }] };
  const result = await prepareAlphaLayers(edit, { projectRoot: root });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.edit.layers, [{ id: "person", src: "alias.color.mp4", mask: "alias.mask.mp4" }]);
  assert.equal(result.layerResults[0].intake.skipped, true);
  for (const [index, file] of [old.colorPath, old.maskPath].entries()) {
    assert.deepEqual(await readFile(file), before[index]);
    await assert.rejects(stat(`${file}.json`), { code: "ENOENT" });
  }
  await assert.rejects(stat(colorPathFor(input)), { code: "ENOENT" });
  await assert.rejects(stat(alphaMaskPathFor(input)), { code: "ENOENT" });
});
