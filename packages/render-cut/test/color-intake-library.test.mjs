// ライブラリ参照の素材にも取り込み時の色の揃え方を通す（Station 10-c / render-cut 側）。
//
// 順序は「実体の解決（project 内 → ライブラリ fallback）→ 分類 → 派生物（project の
// `.akari/cache/media/`）→ 解決パスの差し替え → receipt」。ライブラリ root には書かない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { applyColorIntakeToEdit } from "../../media-bin/src/color-intake.mjs";
import { resolveOsrLauncher } from "../../osr-export/src/index.mjs";
import { renderProject } from "../src/render-cut.mjs";
import {
  applyColorIntakeDeclaredInputs,
  createDeclaredMediaResolver,
  enumerateDeclaredRenderInputs,
  hashDeclaredRenderInputs,
} from "../src/render-inputs.mjs";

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

const DECLARED_PATH = "assets/video/intro/S3.mp4";

// 素材ライブラリ root（`<home>/assets`）にタグなし H.264 を 1 本置き、それを宣言する project を作る。
async function makeLibraryProject({ untagged = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "akari-render-color-library-"));
  const projectRoot = join(root, "project");
  const home = join(root, "home");
  const libraryFile = join(home, "assets", "video", "intro", "S3.mp4");
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(dirname(libraryFile), { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    ...(untagged ? ["-x264-params", "colorprim=bt709"] : [
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    ]),
    libraryFile,
  ]);
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id: "main", path: DECLARED_PATH, proxy: null }],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [{ id: "cut-1", at: 0, duration: 30, source: { kind: "media", src: "main", in: 0, out: 1 } }],
    }],
  };
  const editText = `${JSON.stringify(edit, null, 2)}\n`;
  await writeFile(join(projectRoot, "edit.json"), editText, "utf8");
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"verdict":"pass"}\n', "utf8");
  await writeFile(
    join(projectRoot, ".akari", "asset-references.json"),
    '{"version":0,"references":[{"category":"video","id":"intro"}]}\n',
    "utf8",
  );
  const env = { ...process.env, AKARI_HOME: home };
  return { root, projectRoot, home, env, edit, editText, libraryFile, libraryRoot: join(home, "assets") };
}

test("prepare: ライブラリ参照は実体解決後に intake し、宣言済み入力は scope library で元実体を指す", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const fixture = await makeLibraryProject();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const before = await listTree(fixture.libraryRoot);
  const beforeHash = await sha256File(fixture.libraryFile);
  const projectText = await readFile(join(fixture.projectRoot, "edit.json"), "utf8");

  const intake = await applyColorIntakeToEdit(fixture.edit, {
    projectRoot: fixture.projectRoot,
    resolveInput: createDeclaredMediaResolver(fixture.projectRoot, { env: fixture.env }),
  });
  assert.equal(intake.warnings.length, 0, JSON.stringify(intake.warnings));
  assert.equal(intake.results[0].action, "tagged");
  assert.equal(intake.results[0].scope, "library");
  assert.equal(intake.results[0].libraryRoot, await realpath(fixture.libraryRoot));
  const substituted = intake.edit.sources[0].path;
  assert.match(substituted, /^\.akari\/cache\/media\/S3\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.equal(await readFile(join(fixture.projectRoot, "edit.json"), "utf8"), projectText);
  assert.deepEqual(await listTree(fixture.libraryRoot), before, "ライブラリ root にファイルを増やさない");
  assert.equal(await sha256File(fixture.libraryFile), beforeHash, "ライブラリ実体を書き換えない");

  const declaredInputs = await enumerateDeclaredRenderInputs({
    projectRoot: fixture.projectRoot,
    // renderProject が渡すのは cut へ射影した互換ビューなので、テストも同じ形にする。
    edit: { ...intake.edit, cuts: [{ id: "cut-1", src: "main", in: 0, out: 1 }] },
    editText: fixture.editText,
    env: fixture.env,
  });
  assert.deepEqual(declaredInputs.map(input => input.role), ["edit", "source:main"]);
  applyColorIntakeDeclaredInputs(declaredInputs, intake, { projectRoot: fixture.projectRoot, env: fixture.env });
  assert.deepEqual(declaredInputs.map(input => input.role), ["edit", "media-tagged:main", "source:main"]);
  const derived = declaredInputs.find(input => input.role === "media-tagged:main");
  const original = declaredInputs.find(input => input.role === "source:main");
  assert.equal(derived.path, substituted);
  assert.equal(derived.scope, "project");
  assert.equal(original.path, DECLARED_PATH);
  assert.equal(original.scope, "library");
  assert.equal(original.library_root, await realpath(fixture.libraryRoot));
  assert.equal(original.absolute_path, await realpath(fixture.libraryFile));

  const hashed = await hashDeclaredRenderInputs(declaredInputs, { useConsumedText: true });
  const hashedOriginal = hashed.find(input => input.role === "source:main");
  assert.equal(hashedOriginal.scope, "library");
  assert.equal(hashedOriginal.sha256, beforeHash);
});

test("prepare: 実体を解決できないライブラリ参照は intake せず、宣言パスを残す", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const fixture = await makeLibraryProject();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  // 参照台帳から外す = 解決できない（既存の参照切れ検査の担当）。
  await writeFile(join(fixture.projectRoot, ".akari", "asset-references.json"), '{"version":0,"references":[]}\n', "utf8");
  const intake = await applyColorIntakeToEdit(fixture.edit, {
    projectRoot: fixture.projectRoot,
    resolveInput: createDeclaredMediaResolver(fixture.projectRoot, { env: fixture.env }),
  });
  assert.equal(intake.results[0].action, "none");
  assert.equal(intake.results[0].reason, "missing-input");
  assert.equal(intake.edit.sources[0].path, DECLARED_PATH);
  assert.equal(intake.warnings.length, 0);
  assert.equal(intake.results[0].scope, undefined);
});

test("render: ライブラリ参照の receipt が scope library と library_root を持ち、ライブラリは不変", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 300_000,
}, async t => {
  if ((await resolveOsrLauncher()).tier === 3) return t.skip("Electron cannot launch here");
  const fixture = await makeLibraryProject();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const before = await listTree(fixture.libraryRoot);
  const beforeHash = await sha256File(fixture.libraryFile);

  const state = await renderProject(fixture.projectRoot, {
    engine: "osr",
    codec: "h264",
    out: "out/library.mp4",
    writeState: false,
    settle: false,
    verifyBlank: false,
    env: fixture.env,
  }, { log: () => {}, error: () => {} });

  const record = (state.provenance.color_intake ?? [])[0];
  assert.ok(record, JSON.stringify(state.provenance));
  assert.equal(record.id, "main");
  assert.equal(record.action, "tagged");
  assert.equal(record.role, "media-tagged:main");
  assert.equal(record.scope, "library");
  assert.equal(record.library_root, await realpath(fixture.libraryRoot));

  // 派生物は project 側、元ファイル（ライブラリ実体）は receipt に scope library で残る。
  const derivedKey = Object.keys(state.inputs).find(key => key.endsWith(".tagged.mp4"));
  assert.ok(derivedKey?.startsWith(".akari/cache/media/"), JSON.stringify(state.inputs));
  assert.equal(state.inputs[derivedKey].scope, undefined);
  assert.equal(state.inputs[DECLARED_PATH]?.scope, "library");
  assert.equal(state.inputs[DECLARED_PATH]?.sha256, beforeHash);
  assert.ok(state.verify.verdict === "pass" || state.verify.verdict === "warning", JSON.stringify(state.verify));
  assert.deepEqual(await listTree(fixture.libraryRoot), before, "ライブラリ root にファイルを増やさない");
  assert.equal(await sha256File(fixture.libraryFile), beforeHash);
});

test("prepare: プロジェクト外を指す source と外へ出るシンボリックリンクは probe せず派生物も作らない", {
  timeout: 120_000,
}, async t => {
  const base = await mkdtemp(join(tmpdir(), "akari-render-color-rejected-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const outsideDirectory = join(base, "outside");
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await mkdir(outsideDirectory, { recursive: true });
  const outsideFile = join(outsideDirectory, "clip.mp4");
  await writeFile(outsideFile, "outside-bytes");
  await symlink(outsideFile, join(projectRoot, "assets", "link.mp4"));

  const ensured = [];
  const ensureSpy = async (inputPath) => {
    ensured.push(inputPath);
    return {
      ok: true, action: "none", applied: false, skipped: true, input: inputPath,
      originalPath: null, outputPath: inputPath, inputSha256: null, reason: "spy",
      classification: null, elapsedMs: 0,
    };
  };
  const editFor = (id, sourcePath) => ({
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [{ id, path: sourcePath }],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [{
        id: `cut-${id}`, at: 0, duration: 30,
        source: { kind: "media", src: id, in: 0, out: 1 },
      }],
    }],
  });

  for (const [id, sourcePath] of [["outside", "../outside/clip.mp4"], ["symlink", "assets/link.mp4"]]) {
    const intake = await applyColorIntakeToEdit(editFor(id, sourcePath), {
      projectRoot,
      resolveInput: createDeclaredMediaResolver(projectRoot),
      ensure: ensureSpy,
    });
    assert.deepEqual(ensured, [], `rejected source ${id} must not reach probe/intake`);
    assert.equal(intake.edit.sources[0].path, sourcePath);
    assert.equal(intake.results[0].reason, "rejected-input");
    assert.equal(intake.results[0].action, "none");
    assert.equal(intake.warnings.length, 1, JSON.stringify(intake.warnings));
    assert.match(intake.warnings[0], new RegExp(`source ${id}.*拒否`, "u"));
  }
  await assert.rejects(stat(join(projectRoot, ".akari", "cache")), { code: "ENOENT" });
});
