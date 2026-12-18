import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";

import { exportWithOsr } from "../src/index.mjs";

const LAUNCHER = { tier: 2, kind: "npm-electron", executable: "/electron" };

async function makeProject(files = {}) {
  const root = await mkdtemp(join(tmpdir(), "akari-osr-png-safety-"));
  for (const [relative, content] of Object.entries(files)) {
    const path = join(root, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return root;
}

async function writeFixtures(root) {
  const ffprobe = join(root, "ffprobe-fixture.mjs");
  await writeFile(ffprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ codec_type: "video", codec_name: "png", width: 1, height: 1 }], format: {} }));
`);
  await chmod(ffprobe, 0o755);
  const ffmpeg = join(root, "ffmpeg-fixture.mjs");
  await writeFile(ffmpeg, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.argv.at(-1), "wav");
`);
  await chmod(ffmpeg, 0o755);
  return { ffprobe, ffmpeg };
}

function pngExportOptions(root, out, overrides = {}) {
  return {
    projectRoot: root,
    out,
    fps: 1,
    width: 1,
    height: 1,
    duration: 1,
    frames: 1,
    quality: "high",
    encoder: "x264",
    codec: "png",
    launcher: LAUNCHER,
    ...overrides,
  };
}

test("OSR PNG 出力は印の無い既存の非空ディレクトリを拒否し、中身を残す", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "frames");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "notes.txt"), "precious");
  let launched = false;

  await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
    ffmpegCommand: join(root, "missing-ffmpeg"),
    ffprobeCommand: join(root, "missing-ffprobe"),
    launcherRunner: async (_launcher, options) => {
      launched = true;
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "frame");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed" }));
    },
  })), /--out must not replace/u);
  assert.equal(launched, false);
  assert.deepEqual((await readdir(out)).sort(), ["notes.txt"]);
  assert.equal(await readFile(join(out, "notes.txt"), "utf8"), "precious");
});

test("OSR PNG 出力は前回の印がある連番ディレクトリを置き換え、新しい印を付ける", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [], tracks: [] })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const { ffprobe, ffmpeg } = await writeFixtures(root);
  const out = join(root, "exports", "frames");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "frame-00001.png"), "old");
  await writeFile(join(out, "audio.wav"), "old-audio");
  await writeFile(join(out, ".akari-render-receipt.json"),
    `${JSON.stringify({ schema: "akari-render-cut-png-output/v1", format: "png-sequence" })}\n`);

  const result = await exportWithOsr(pngExportOptions(root, out, {
    ffmpegCommand: ffmpeg,
    ffprobeCommand: ffprobe,
    launcherRunner: async (_launcher, options) => {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "new-frame");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", memory: { peakBytes: 1 } }));
    },
  }));
  assert.equal(result.receipt.finalVerify.matched, true);
  const names = (await readdir(out)).sort();
  assert.ok(names.includes("frame-00001.png"));
  assert.ok(names.includes("audio.wav"));
  assert.ok(names.includes(".akari-render-receipt.json"));
  assert.equal(await readFile(join(out, "frame-00001.png"), "utf8"), "new-frame");
});

test("OSR PNG 出力は素材の祖先・プロジェクト root・edit.json のあるディレクトリを拒否する", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({
      version: 1,
      sources: [{ id: "clip", path: "footage/clip.mp4" }],
      cuts: [{ id: "cut-1", src: "clip", in: 0, out: 1 }],
      overlays: [],
      audio: {},
    })}\n`,
    "footage/clip.mp4": "clip-bytes",
    "nested/edit.json": "{}\n",
  });
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const out of [join(root, "footage"), root, join(root, "nested")]) {
    await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
      launcherRunner: async () => { throw new Error("launcher must not run"); },
    })), /--out must not replace/u, out);
  }
  assert.equal(await readFile(join(root, "footage/clip.mp4"), "utf8"), "clip-bytes");
});

test("OSR PNG 出力はシンボリックリンク（リンク切れを含む）を拒否して残す", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "linked");
  await mkdir(dirname(out), { recursive: true });
  await symlink(join(root, "does-not-exist"), out);

  await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /symbolic link/u);
  assert.equal((await lstat(out)).isSymbolicLink(), true);
});

test("OSR PNG 出力は元からある固定名の一時ディレクトリを削除しない", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "frames");
  const preexisting = `${out}.osr-frames`;
  await mkdir(preexisting, { recursive: true });
  await writeFile(join(preexisting, "keep.txt"), "precious");

  await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
    launcherRunner: async () => { throw new Error("stop after launch"); },
  })), /stop after launch/u);
  assert.equal(await readFile(join(preexisting, "keep.txt"), "utf8"), "precious");
});

const EMPTY_EDIT = { version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [], tracks: [] };
const pngReceipt = JSON.stringify({ schema: "akari-render-cut-png-output/v1", format: "png-sequence" });

test("OSR PNG は v2 の HTML 断片から読む画像を含む連番を起動前に拒否する", async (t) => {
  const root = await makeProject({
    "edit.json": JSON.stringify({
      version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [],
      tracks: [{ id: "visual", lane: "visual", items: [
        { id: "logo", at: 0, duration: 30, source: { kind: "html", path: "overlays/logo.html" } },
      ] }],
    }),
    "overlays/logo.html": '<img src="../exports/frames/frame-00001.png">',
    "exports/frames/frame-00001.png": "image",
    "exports/frames/.akari-render-receipt.json": pngReceipt,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports/frames");

  await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /directory containing one/u);
  assert.equal(await readFile(join(out, "frame-00001.png"), "utf8"), "image");
});

for (const [name, files] of [
  ["読めない edit", {}],
  ["読めない HTML 断片", { "edit.json": JSON.stringify({
    ...EMPTY_EDIT,
    tracks: [{ id: "visual", lane: "visual", items: [
      { id: "logo", at: 0, duration: 30, source: { kind: "html", path: "missing.html" } },
    ] }],
  }) }],
]) {
  test(`OSR PNG は ${name} がある場合に既存の連番の置換を拒否し、新規出力は起動する`, async (t) => {
    const root = await makeProject({ ...files, "frames/.akari-render-receipt.json": pngReceipt });
    t.after(() => rm(root, { recursive: true, force: true }));
    const overrides = { launcherRunner: async () => { throw new Error("reached renderer"); } };
    await assert.rejects(exportWithOsr(pngExportOptions(root, join(root, "frames"), overrides)), /could not enumerate/u);
    await assert.rejects(exportWithOsr(pngExportOptions(root, join(root, "new-frames"), overrides)), /reached renderer/u);
  });
}

test("OSR PNG can replace its previous output when only an alternate edit exists", async (t) => {
  const root = await makeProject({ "draft.json": JSON.stringify(EMPTY_EDIT) });
  t.after(() => rm(root, { recursive: true, force: true }));
  const { ffprobe, ffmpeg } = await writeFixtures(root);
  const out = join(root, "exports", "frames");
  const editPath = join(root, "draft.json");
  let renderCount = 0;
  const options = pngExportOptions(root, out, {
    editPath,
    ffmpegCommand: ffmpeg,
    ffprobeCommand: ffprobe,
    launcherRunner: async (_launcher, { out, extraArgs }) => {
      assert.equal(extraArgs[extraArgs.indexOf("--edit") + 1], editPath);
      renderCount += 1;
      await mkdir(out, { recursive: true });
      await writeFile(join(out, "frame-00001.png"), `frame ${renderCount}`);
      await writeFile(join(dirname(out), "run.json"),
        JSON.stringify({ version: 1, status: "completed", framesRequested: 1, gpu: {} }));
    },
  });
  for (const count of [1, 2]) {
    const result = await exportWithOsr(options);
    assert.equal(result.receipt.finalVerify.matched, true);
    assert.equal(await readFile(join(out, "frame-00001.png"), "utf8"), `frame ${count}`);
  }
  assert.equal(await readFile(editPath, "utf8"), JSON.stringify(EMPTY_EDIT));
  await assert.rejects(lstat(join(root, "edit.json")), { code: "ENOENT" });
});

test("OSR PNG の相対 --edit は起動元からの絶対パスを子に渡す", async (t) => {
  const root = await makeProject({
    "edit.json": JSON.stringify(EMPTY_EDIT),
    "other.json": JSON.stringify(EMPTY_EDIT),
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const editPath = join(root, "other.json");
  await assert.rejects(exportWithOsr(pngExportOptions(root, join(root, "frames"), {
    editPath: relative(process.cwd(), editPath),
    launcherRunner: async (_launcher, { extraArgs }) => {
      assert.equal(extraArgs[extraArgs.indexOf("--edit") + 1], editPath);
      throw new Error("reached renderer");
    },
  })), /reached renderer/u);
});

test("OSR PNG の相対 --out はリンクをたどった実体側で衝突を検査する", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = await makeProject({
    "edit.json": JSON.stringify(EMPTY_EDIT),
    "actual/subdir/keep": "subdirectory",
    "actual/frames/keep": "existing file",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(join(root, "actual/subdir"), join(root, "linked"));
  const out = relative(process.cwd(), root) + "/linked/../frames";
  await assert.rejects(exportWithOsr(pngExportOptions(root, out, {
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /non-empty directory/u);
  assert.equal(await readFile(join(root, "actual/frames/keep"), "utf8"), "existing file");
});
