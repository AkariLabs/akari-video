import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { legacyRenderArgs } from "./helpers/render-engine.mjs";
import { ensureOutputDoesNotReplaceInput, renderProject } from "../src/render-cut.mjs";
import { enumerateDeclaredRenderInputs } from "../src/render-inputs.mjs";
import { resolveOsrLauncher } from "../../osr-export/src/index.mjs";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(packageRoot, "bin", "render-cut.mjs");

async function makeProject(files) {
  const root = await mkdtemp(join(tmpdir(), "akari-output-collision-"));
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return root;
}

function compatibilityEdit({ layers = [], sources = [], cuts = [] }) {
  return { version: 1, cuts, sources, overlays: [], layers, audio: {} };
}

test("B16: item.mask だけで参照する素材は宣言済み入力と衝突検査に入り、--out に指定できない", async (t) => {
  const edit = compatibilityEdit({
    sources: [
      { id: "main", path: "assets/main.mp4" },
      { id: "mask", path: "assets/mask.mp4" },
    ],
    layers: [{ id: "layer-1", src: "assets/main.mp4", mask: "assets/mask.mp4" }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "assets/main.mp4": "main-bytes",
    "assets/mask.mp4": "mask-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const before = await readFile(join(root, "assets/mask.mp4"), "utf8");

  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });
  const maskPath = await realpath(join(root, "assets/mask.mp4"));
  assert.ok(
    declaredInputs.some((input) => input.absolute_path === maskPath),
    JSON.stringify(declaredInputs.map((input) => [input.role, input.path])),
  );
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, join(root, "assets/mask.mp4"), declaredInputs),
    /--out must not replace an input file/u,
  );
  assert.equal(await readFile(join(root, "assets/mask.mp4"), "utf8"), before);
});

test("B16: regions[].maskRef だけで参照する素材も宣言済み入力と衝突検査に入り、--out に指定できない", async (t) => {
  const edit = compatibilityEdit({
    sources: [
      { id: "main", path: "assets/main.mp4" },
      { id: "region-mask", path: "assets/region-mask.mp4" },
    ],
    layers: [{
      id: "layer-1",
      src: "assets/main.mp4",
      regions: [{ id: "r1", maskRef: "assets/region-mask.mp4" }],
    }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "assets/main.mp4": "main-bytes",
    "assets/region-mask.mp4": "region-mask-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const before = await readFile(join(root, "assets/region-mask.mp4"), "utf8");

  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });
  const maskPath = await realpath(join(root, "assets/region-mask.mp4"));
  assert.ok(
    declaredInputs.some((input) => input.absolute_path === maskPath),
    JSON.stringify(declaredInputs.map((input) => [input.role, input.path])),
  );
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, join(root, "assets/region-mask.mp4"), declaredInputs),
    /--out must not replace an input file/u,
  );
  assert.equal(await readFile(join(root, "assets/region-mask.mp4"), "utf8"), before);
});

test("B16: マスクの resolver は既存入力と同じくプロジェクト外を拒否する", async (t) => {
  const edit = compatibilityEdit({
    sources: [{ id: "main", path: "assets/main.mp4" }],
    layers: [{ id: "layer-1", src: "assets/main.mp4", mask: "../outside.mp4" }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "assets/main.mp4": "main-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    enumerateDeclaredRenderInputs({ projectRoot: root, edit }),
    /escapes the project root/u,
  );
});

test("B17: ディレクトリ出力は宣言済み入力の祖先・同一・プロジェクト root・その祖先を拒否する", async (t) => {
  const edit = compatibilityEdit({
    sources: [{ id: "clip", path: "footage/clip.mp4" }],
    cuts: [{ id: "cut-1", src: "clip", in: 0, out: 1 }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "footage/clip.mp4": "clip-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });

  for (const outputPath of [
    join(root, "footage"),
    join(root, "footage", "clip.mp4"),
    root,
    dirname(root),
  ]) {
    assert.throws(
      () => ensureOutputDoesNotReplaceInput(root, edit, outputPath, declaredInputs, { directory: true }),
      /--out must not replace/u,
      outputPath,
    );
  }
  assert.equal(await readFile(join(root, "footage/clip.mp4"), "utf8"), "clip-bytes");
});

test("B17: 大文字小文字を区別しない FS では大文字違いの出力先も入力を含む祖先として拒否する", async (t) => {
  const edit = compatibilityEdit({
    sources: [{ id: "clip", path: "footage/clip.mp4" }],
    cuts: [{ id: "cut-1", src: "clip", in: 0, out: 1 }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "footage/clip.mp4": "clip-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });
  if (!existsSync(join(root, "FOOTAGE"))) {
    return t.skip("case-sensitive filesystem");
  }
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, join(root, "FOOTAGE"), declaredInputs, { directory: true }),
    /--out must not replace an input file or a directory containing one/u,
  );
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, join(root, "FootAge", "Clip.mp4"), declaredInputs, { directory: true }),
    /--out must not replace an input file or a directory containing one/u,
  );
});

test("B17: 既存の非空ディレクトリは前回の書き出しと確かめられなければ拒否して残す", async (t) => {
  const edit = compatibilityEdit({});
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "assets/main.mp4": "main-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });

  const unsafe = join(root, "exports", "frames");
  await mkdir(unsafe, { recursive: true });
  await writeFile(join(unsafe, "frame-00001.png"), "frame");
  await writeFile(join(unsafe, "notes.txt"), "precious");
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, unsafe, declaredInputs, { directory: true }),
    /--out must not replace/u,
  );
  assert.deepEqual((await readdir(unsafe)).sort(), ["frame-00001.png", "notes.txt"]);

  // 印の無い連番 PNG ディレクトリは、利用者の素材と区別できないため拒否する。
  const legacy = join(root, "exports", "legacy");
  await mkdir(legacy, { recursive: true });
  await writeFile(join(legacy, "frame-00001.png"), "frame");
  await writeFile(join(legacy, "audio.wav"), "audio");
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, legacy, declaredInputs, { directory: true }),
    /--out must not replace/u,
  );
  assert.deepEqual((await readdir(legacy)).sort(), ["audio.wav", "frame-00001.png"]);
});


test("B17: PNG 出力先がリンク切れのシンボリックリンクなら拒否してリンクを残す", async (t) => {
  const edit = compatibilityEdit({});
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });
  const out = join(root, "exports", "frames-link");
  await mkdir(dirname(out), { recursive: true });
  await symlink(join(root, "missing-target"), out);

  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, edit, out, declaredInputs, { directory: true }),
    /--out must not replace a symbolic link for PNG sequence output/u,
  );
  assert.equal((await lstat(out)).isSymbolicLink(), true);
});

test("render-cut の実行専用の一時出力先は PNG 連番でも動画でも拒否されない", async (t) => {
  const edit = compatibilityEdit({
    sources: [{ id: "clip", path: "footage/clip.mp4" }],
    cuts: [{ id: "cut-1", src: "clip", in: 0, out: 1 }],
  });
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "footage/clip.mp4": "clip-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });
  const compositeDirectory = join(root, ".akari", "render-tmp", "run-1", "composite");
  const compositeFile = join(root, ".akari", "render-tmp", "run-1", "composite.mp4");

  assert.doesNotThrow(() => ensureOutputDoesNotReplaceInput(
    root, edit, compositeDirectory, declaredInputs, { directory: true },
  ));
  assert.doesNotThrow(() => ensureOutputDoesNotReplaceInput(
    root, edit, compositeFile, declaredInputs,
  ));
});

test("B17: 空のディレクトリと前回の書き出し（印つき）は置き換えられる", async (t) => {
  const edit = compatibilityEdit({});
  const root = await makeProject({
    "edit.json": `${JSON.stringify(edit)}\n`,
    "assets/main.mp4": "main-bytes",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit });

  const empty = join(root, "exports", "empty");
  await mkdir(empty, { recursive: true });
  assert.doesNotThrow(
    () => ensureOutputDoesNotReplaceInput(root, edit, empty, declaredInputs, { directory: true }),
  );

  const previous = join(root, "exports", "frames");
  await mkdir(previous, { recursive: true });
  await writeFile(join(previous, "frame-00001.png"), "frame");
  await writeFile(join(previous, "audio.wav"), "audio");
  await writeFile(join(previous, ".akari-render-receipt.json"),
    `${JSON.stringify({ schema: "akari-render-cut-png-output/v1", format: "png-sequence" })}\n`);
  assert.doesNotThrow(
    () => ensureOutputDoesNotReplaceInput(root, edit, previous, declaredInputs, { directory: true }),
  );
});

test("B17: 実書き出しは新しい PNG 連番ディレクトリを出し、同じ出力先への書き出し直しでも置き換わる", {
  timeout: 300_000,
}, async (t) => {
  if (spawnSync("ffmpeg", ["-version"]).status !== 0
    || spawnSync("ffprobe", ["-version"]).status !== 0
    || (await resolveOsrLauncher()).tier === 3) {
    return t.skip("ffmpeg, ffprobe, or Electron cannot launch here");
  }
  const root = await makeProject({
    "overlays/only.html": "<div style='position:absolute;inset:0;background:#123456'></div>\n",
    "edit.json": `${JSON.stringify({
      version: 2,
      output: { width: 160, height: 90, fps: 10 },
      sources: [],
      tracks: [{ id: "visual", lane: "visual", items: [
        { id: "only", at: 0, duration: 10, source: { kind: "html", path: "overlays/only.html" } },
      ] }],
    })}\n`,
    ".akari/lint.json": '{"version":1,"verdict":"pass"}\n',
  });
  t.after(() => rm(root, { recursive: true, force: true }));

  const run = () => spawnSync(process.execPath, [
    cliPath, root, ...legacyRenderArgs(["--codec", "png", "--out", "exports/frames"]),
  ], { encoding: "utf8" });
  const first = run();
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const names = (await readdir(join(root, "exports", "frames"))).sort();
  assert.equal(names.filter((name) => /^frame-\d{5}\.png$/u.test(name)).length, 10);
  assert.ok(names.includes("audio.wav"));
  assert.ok(names.includes(".akari-render-receipt.json"));

  const second = run();
  assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
  const after = (await readdir(join(root, "exports", "frames"))).sort();
  assert.equal(after.filter((name) => /^frame-\d{5}\.png$/u.test(name)).length, 10);
  assert.ok(after.includes("audio.wav"));
});

test("render-cut はリンクを含む絶対・相対 --out の実体側を検査する", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = await makeProject({
    "overlay.html": "<div>overlay</div>",
    "edit.json": JSON.stringify({
      version: 2, output: { width: 160, height: 90, fps: 10 }, sources: [],
      tracks: [{ id: "visual", lane: "visual", items: [
        { id: "title", at: 0, duration: 10, source: { kind: "html", path: "overlay.html" } },
      ] }],
    }),
    "actual/subdir/keep": "subdirectory",
    "actual/frames/keep": "existing file",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(join(root, "actual/subdir"), join(root, "linked"));
  const render = (projectRoot, out) => renderProject(projectRoot, {
    engine: "osr", codec: "png", planOnly: true, writeState: false, force: true, out,
  }, { log() {}, error() {} });

  for (const out of ["linked/../frames", root + "/linked/../frames"]) {
    await assert.rejects(render(root, out), /non-empty directory/u);
  }
  assert.equal(await readFile(join(root, "actual/frames/keep"), "utf8"), "existing file");
  await symlink(root, join(root, "root-alias"));
  const state = await render(join(root, "root-alias"), "linked/../new-frames");
  assert.equal(state.plan.output, "actual/new-frames");
});

test("render-cut protects the selected edit and rejects an external link at the default edit path", {
  skip: process.platform === "win32",
}, async t => {
  const root = await makeProject({
    "project/overlay.html": "<div>overlay</div>",
    "alternate.json": JSON.stringify({
      version: 2, output: { width: 160, height: 90, fps: 10 }, sources: [],
      tracks: [{ id: "visual", lane: "visual", items: [
        { id: "title", at: 0, duration: 10, source: { kind: "html", path: "overlay.html" } },
      ] }],
    }),
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectRoot = join(root, "project");
  const editPath = join(root, "alternate.json");
  const options = { engine: "osr", planOnly: true, writeState: false, force: true };
  const io = { log() {}, error() {} };

  await assert.rejects(renderProject(projectRoot, { ...options, editPath, out: editPath }, io),
    /--out must not replace an input file/u);
  await symlink(editPath, join(projectRoot, "edit.json"));
  await assert.rejects(renderProject(projectRoot, options, io), /edit is not a regular project file/u);
});
