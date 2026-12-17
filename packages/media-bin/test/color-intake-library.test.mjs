// ライブラリ参照の素材にも取り込み時の色の揃え方を通す（Station 10-c）。
//
// 実体は project の外（素材ライブラリ）にあり、**ライブラリ root は読むだけ**。
// 派生物は常に project の `.akari/cache/media/` に置き、キーはライブラリ実体の sha256 + mtime。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { applyColorIntakeToEdit } from "../src/color-intake.mjs";

function commandExists(command) {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");

function runFfmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

async function sha256File(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function listTree(root) {
  const entries = [];
  const walk = async (directory, prefix) => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      entries.push(relative);
      if (entry.isDirectory()) await walk(join(directory, entry.name), relative);
    }
  };
  await walk(root, "");
  return entries;
}

// ライブラリ root を読み取り専用にする（root に書こうとすれば EACCES になる環境で検査する）。
async function chmodTree(root, mode) {
  await chmod(root, mode);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) await chmodTree(join(root, entry.name), mode);
  }
}

async function makeLibrary(file, name) {
  const libraryRoot = await mkdtemp(join(tmpdir(), "akari-color-library-root-"));
  await mkdir(join(libraryRoot, "video", "intro"), { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", ...name,
    join(libraryRoot, "video", "intro", file),
  ]);
  return libraryRoot;
}

function untaggedArgs() {
  // color_range だけ tv で matrix / transfer / primaries が無い H.264（サイドカー対象）。
  return ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-x264-params", "colorprim=bt709"];
}

function proresArgs() {
  return [
    "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
  ];
}

function libraryEdit(declaredPath, id = "main") {
  return {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id, path: declaredPath }],
    tracks: [{
      id: "v1",
      lane: "visual",
      items: [{ id: `cut-${id}`, at: 0, duration: 30, source: { kind: "media", src: id, in: 0, out: 1 } }],
    }],
  };
}

function libraryResolver(absolute, libraryRoot) {
  return () => ({ absolute, scope: "library", libraryRoot });
}

test("ライブラリのタグなし H.264: 実体解決後にタグ付けし、派生物は project 側に置く", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-color-library-project-"));
  const libraryRoot = await makeLibrary("S3.mp4", untaggedArgs());
  t.after(async () => {
    await chmodTree(libraryRoot, 0o755);
    await rm(projectRoot, { recursive: true, force: true });
    await rm(libraryRoot, { recursive: true, force: true });
  });
  const declaredPath = "assets/video/intro/S3.mp4";
  const absolute = join(libraryRoot, "video", "intro", "S3.mp4");

  const before = await listTree(libraryRoot);
  const beforeHash = await sha256File(absolute);
  // 読み取り専用でも完走すること（ライブラリ root に書かない）。
  await chmodTree(libraryRoot, 0o555);

  const intake = await applyColorIntakeToEdit(libraryEdit(declaredPath), {
    projectRoot,
    resolveInput: libraryResolver(absolute, libraryRoot),
  });

  assert.equal(intake.warnings.length, 0, JSON.stringify(intake.warnings));
  assert.equal(intake.results[0].action, "tagged");
  assert.equal(intake.results[0].role, "media-tagged:main");
  assert.equal(intake.results[0].scope, "library");
  assert.equal(intake.results[0].libraryRoot, libraryRoot);
  assert.equal(intake.results[0].originalPath, declaredPath);
  assert.equal(intake.results[0].input, absolute);
  // 差し替え先は project 内のキャッシュで、ライブラリを指さない。
  const substituted = intake.edit.sources[0].path;
  assert.match(substituted, /^\.akari\/cache\/media\/S3\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.ok(intake.results[0].outputPath.startsWith(projectRoot));
  const derived = await stat(join(projectRoot, substituted));
  assert.ok(derived.isFile() && derived.size > 0);

  // ライブラリは読むだけ: ファイル一覧も実体の sha256 も変わらない。
  assert.deepEqual(await listTree(libraryRoot), before);
  assert.equal(await sha256File(absolute), beforeHash);

  // 2 回目はキャッシュ（mtime + sha256）へ当たる。
  const cached = await applyColorIntakeToEdit(libraryEdit(declaredPath), {
    projectRoot,
    resolveInput: libraryResolver(absolute, libraryRoot),
  });
  assert.equal(cached.results[0].reason, "cached");
  assert.equal(cached.results[0].action, "tagged");
  assert.equal(cached.edit.sources[0].path, substituted);
});

test("ライブラリの ProRes: proxy を作り、派生物は project 側に置く", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-color-library-proxy-project-"));
  const libraryRoot = await makeLibrary("S5.mov", proresArgs());
  t.after(async () => {
    await chmodTree(libraryRoot, 0o755);
    await rm(projectRoot, { recursive: true, force: true });
    await rm(libraryRoot, { recursive: true, force: true });
  });
  const declaredPath = "assets/video/intro/S5.mov";
  const absolute = join(libraryRoot, "video", "intro", "S5.mov");
  const before = await listTree(libraryRoot);
  const beforeHash = await sha256File(absolute);
  await chmodTree(libraryRoot, 0o555);

  const intake = await applyColorIntakeToEdit(libraryEdit(declaredPath), {
    projectRoot,
    resolveInput: libraryResolver(absolute, libraryRoot),
  });
  assert.equal(intake.warnings.length, 0, JSON.stringify(intake.warnings));
  assert.equal(intake.results[0].action, "proxy");
  assert.match(intake.edit.sources[0].path, /^\.akari\/cache\/media\/S5\.[0-9a-f]{12}\.color-proxy\.mp4$/u);
  assert.equal(intake.results[0].scope, "library");
  assert.deepEqual(await listTree(libraryRoot), before);
  assert.equal(await sha256File(absolute), beforeHash);
});

test("resolveInput が解決できなければ従来どおり missing-input の no-op", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-color-library-missing-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const edit = libraryEdit("assets/video/intro/gone.mp4");
  const intake = await applyColorIntakeToEdit(edit, { projectRoot, resolveInput: () => null });
  assert.equal(intake.results[0].action, "none");
  assert.equal(intake.results[0].reason, "missing-input");
  assert.equal(intake.edit.sources[0].path, "assets/video/intro/gone.mp4");
  assert.equal(intake.warnings.length, 0);
  assert.equal(intake.results[0].scope, undefined);
});

test("ライブラリ実体の中身が変わればキャッシュを作り直す", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-color-library-refresh-"));
  const libraryRoot = await makeLibrary("S3.mp4", untaggedArgs());
  t.after(() => rm(libraryRoot, { recursive: true, force: true }).then(() => rm(projectRoot, { recursive: true, force: true })));
  const absolute = join(libraryRoot, "video", "intro", "S3.mp4");
  const resolveInput = libraryResolver(absolute, libraryRoot);
  const first = await applyColorIntakeToEdit(libraryEdit("assets/video/intro/S3.mp4"), { projectRoot, resolveInput });
  assert.equal(first.results[0].action, "tagged");

  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc=s=160x90:r=30:d=2",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-x264-params", "colorprim=bt709",
    absolute,
  ]);
  const second = await applyColorIntakeToEdit(libraryEdit("assets/video/intro/S3.mp4"), { projectRoot, resolveInput });
  assert.equal(second.results[0].action, "tagged");
  assert.equal(second.results[0].skipped, false, "mtime + sha256 が変われば作り直す");
  assert.equal(second.edit.sources[0].path, first.edit.sources[0].path, "同じ実体なら同じキャッシュ鍵");
});

test("project 内の素材は resolveInput を渡しても結果が変わらない（byte 不変）", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), "akari-color-library-project-local-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", ...untaggedArgs(),
    join(projectRoot, "assets", "untagged.mp4"),
  ]);
  const edit = libraryEdit("assets/untagged.mp4", "u");
  const legacy = await applyColorIntakeToEdit(edit, { projectRoot });
  const resolved = await applyColorIntakeToEdit(edit, {
    projectRoot,
    resolveInput: (_id, source) => ({
      absolute: join(projectRoot, source.path),
      scope: "project",
      libraryRoot: null,
    }),
  });
  const pick = results => results.map(result => ({
    action: result.action,
    role: result.role,
    originalPath: result.originalPath,
    outputPath: result.outputPath,
    scope: result.scope,
    libraryRoot: result.libraryRoot,
  }));
  assert.deepEqual(pick(resolved.results), pick(legacy.results));
  assert.deepEqual(resolved.edit, legacy.edit);
});
