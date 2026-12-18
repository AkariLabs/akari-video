import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { exportWithGpu } from "../src/index.mjs";

const ELIGIBILITY = { eligible: true, entries: [] };
const LAUNCHER = { tier: 2, kind: "npm-electron", executable: "/electron" };

async function makeProject(files = {}) {
  const root = await mkdtemp(join(tmpdir(), "akari-gpu-output-safety-"));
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

function baseOptions(root, out, overrides = {}) {
  return {
    projectRoot: root,
    out,
    fps: 1,
    width: 1,
    height: 1,
    duration: 1,
    frames: 1,
    eligibility: ELIGIBILITY,
    launcher: LAUNCHER,
    ...overrides,
  };
}

test("GPU PNG 出力は印の無い既存の非空ディレクトリを拒否し、中身を残す", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "frames");
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "notes.txt"), "precious");
  let launched = false;

  await assert.rejects(exportWithGpu(baseOptions(root, out, {
    codec: "png",
    sink: "readback",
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

test("GPU PNG 出力は前回の印がある連番ディレクトリを置き換え、新しい印を付ける", async (t) => {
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

  const result = await exportWithGpu(baseOptions(root, out, {
    codec: "png",
    sink: "readback",
    ffmpegCommand: ffmpeg,
    ffprobeCommand: ffprobe,
    launcherRunner: async (_launcher, options) => {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "new-frame");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", gpu: {}, memory: {} }));
    },
    videoTagger: async () => {},
    audioMuxer: async () => false,
  }));
  assert.equal(result.receipt.provenance.codec, "png");
  const names = (await readdir(out)).sort();
  assert.ok(names.includes("frame-00001.png"));
  assert.ok(names.includes("audio.wav"));
  assert.ok(names.includes(".akari-render-receipt.json"));
  assert.equal(await readFile(join(out, "frame-00001.png"), "utf8"), "new-frame");
});

test("GPU PNG 出力はシンボリックリンク（リンク切れを含む）を拒否して残す", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "linked");
  await mkdir(dirname(out), { recursive: true });
  await symlink(join(root, "does-not-exist"), out);

  await assert.rejects(exportWithGpu(baseOptions(root, out, {
    codec: "png",
    sink: "readback",
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /symbolic link/u);
  assert.equal((await lstat(out)).isSymbolicLink(), true);
});

test("GPU 動画出力は失敗時も既存の固定名ディレクトリを削除しない", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "movie.mp4");
  const preexisting = `${out}.gpu-video.mp4`;
  await mkdir(preexisting, { recursive: true });
  await writeFile(join(preexisting, "keep.txt"), "precious");

  await assert.rejects(exportWithGpu(baseOptions(root, out, {
    launcherRunner: async () => { throw new Error("stop after failure"); },
  })), /stop after failure/u);
  assert.equal(await readFile(join(preexisting, "keep.txt"), "utf8"), "precious");
});

test("GPU 動画出力は成功時も既存の固定名ディレクトリを残し、専用の一時置き場を片付ける", async (t) => {
  const root = await makeProject({
    "edit.json": `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`,
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const out = join(root, "exports", "movie.mp4");
  const preexisting = `${out}.gpu-video.mp4`;
  await mkdir(preexisting, { recursive: true });
  await writeFile(join(preexisting, "keep.txt"), "precious");

  let videoOnlyPath;
  const result = await exportWithGpu(baseOptions(root, out, {
    launcherRunner: async (_launcher, options) => {
      videoOnlyPath = options.out;
      await writeFile(options.out, "video");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", gpu: {}, memory: {} }));
    },
    videoTagger: async ({ outputPath }) => { await writeFile(outputPath, "tagged"); },
    audioMuxer: async () => false,
    finalVerifier: async () => ({
      matched: true,
      checks: {},
      measured: { streams: [{ codec_type: "video", duration: "1" }] },
    }),
  }));
  assert.equal(result.receipt.provenance.engine, "gpu");
  assert.notEqual(videoOnlyPath, preexisting);
  assert.equal(await readFile(join(preexisting, "keep.txt"), "utf8"), "precious");
  await assert.rejects(readFile(videoOnlyPath), { code: "ENOENT" });
});

test("GPU PNG はマスクとしてだけ参照される連番内の素材を起動前に保護する", async (t) => {
  const root = await makeProject({
    "edit.json": JSON.stringify({
      version: 2, output: { width: 64, height: 36, fps: 30 },
      sources: [
        { id: "main", path: "main.mp4" },
        { id: "mask", path: "frames/frame-00001.png" },
        { id: "region", path: "regions/frame-00001.png" },
      ],
      tracks: [{ id: "visual", lane: "visual", items: [
        { id: "clip", at: 0, duration: 30, source: { kind: "media", src: "main", in: 0, out: 30 },
          mask: "mask", regions: [{ id: "region-1", maskRef: "region" }] },
      ] }],
    }),
    "main.mp4": "video",
    ...Object.fromEntries(["frames", "regions"].flatMap((folder) => [
      [folder + "/frame-00001.png", "mask"],
      [folder + "/.akari-render-receipt.json", JSON.stringify({
        schema: "akari-render-cut-png-output/v1", format: "png-sequence",
      })],
    ])),
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const folder of ["frames", "regions"]) {
    const out = join(root, folder);
    await assert.rejects(exportWithGpu(baseOptions(root, out, {
      codec: "png", sink: "readback",
      launcherRunner: async () => { throw new Error("launcher must not run"); },
    })), /directory containing one/u, folder);
    assert.equal(await readFile(join(out, "frame-00001.png"), "utf8"), "mask");
  }
});

test("GPU PNG は --out のリンクをたどった実体側で衝突を検査する", {
  skip: process.platform === "win32",
}, async (t) => {
  const root = await makeProject({
    "edit.json": JSON.stringify({ version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [], tracks: [] }),
    "actual/subdir/keep": "subdirectory",
    "actual/frames/keep": "existing file",
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  await symlink(join(root, "actual/subdir"), join(root, "linked"));
  await assert.rejects(exportWithGpu(baseOptions(root, root + "/linked/../frames", {
    codec: "png", sink: "readback",
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /non-empty directory/u);
  assert.equal(await readFile(join(root, "actual/frames/keep"), "utf8"), "existing file");
});
