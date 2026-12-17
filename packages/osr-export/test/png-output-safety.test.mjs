import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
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
