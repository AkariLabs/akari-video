// PNG 出力は中間の連番を実行専用の一時置き場に作るが、実行の記録（run.json）と
// AKARI_OSR_DUMP_FRAMES の生フレーム（raw/）は成否に関わらず以前と同じ出力先の隣
// （`dirname(out)/run.json`・`dirname(out)/raw/`）に残る。一時置き場は残らない。
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { exportWithOsr } from "../src/index.mjs";

const LAUNCHER = { tier: 2, kind: "npm-electron", executable: "/electron" };

async function makeProject(t) {
  const root = await mkdtemp(join(tmpdir(), "akari-osr-run-record-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "edit.json"), `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`);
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
  return { root, ffprobe, ffmpeg };
}

function pngOptions({ root, ffprobe, ffmpeg }, out, overrides = {}) {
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
    ffmpegCommand: ffmpeg,
    ffprobeCommand: ffprobe,
    env: {},
    io: { log() {}, error() {} },
    ...overrides,
  };
}

async function assertNoWorkDirectory(directory) {
  const leftovers = (await readdir(directory)).filter((name) => name.startsWith(".akari-osr-png-"));
  assert.deepEqual(leftovers, [], `一時置き場が残っている: ${leftovers.join(", ")}`);
}

test("OSR PNG 成功時: run.json が連番ディレクトリの隣に最終の記録として残る", async (t) => {
  const project = await makeProject(t);
  const directory = join(project.root, "exports");
  const out = join(directory, "frames");
  const result = await exportWithOsr(pngOptions(project, out, {
    launcherRunner: async (_launcher, options) => {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "frame");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", memory: { peakBytes: 1 } }));
    },
  }));
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "completed");
  assert.equal(run.codec, "png");
  assert.equal(run.finalVerify.matched, true);
  assert.deepEqual(run, result.run);
  assert.equal(await readFile(join(directory, "run.json"), "utf8"), await readFile(join(project.root, ".akari", "osr-run.json"), "utf8"));
  assert.deepEqual((await readdir(directory)).sort(), ["frames", "run.json"]);
  await assertNoWorkDirectory(directory);
});

test("OSR PNG 失敗時: 子が残した失敗の記録が出力先の隣に残り、一時置き場は残らない", async (t) => {
  const project = await makeProject(t);
  const directory = join(project.root, "exports");
  const out = join(directory, "frames");
  await assert.rejects(exportWithOsr(pngOptions(project, out, {
    launcherRunner: async (_launcher, options) => {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "failed", error: "Error: boom" }));
      throw new Error("OSR Electron exited 1");
    },
  })), /OSR Electron exited 1/u);
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "failed");
  assert.deepEqual((await readdir(directory)).sort(), ["run.json"]);
  await assertNoWorkDirectory(directory);
});

test("OSR PNG の AKARI_OSR_DUMP_FRAMES の生フレームは出力先の隣の raw/ に残る", async (t) => {
  const project = await makeProject(t);
  const directory = join(project.root, "exports");
  const out = join(directory, "frames");
  await exportWithOsr(pngOptions(project, out, {
    env: { AKARI_OSR_DUMP_FRAMES: "0" },
    launcherRunner: async (_launcher, options) => {
      assert.deepEqual(options.dumpFrames, [0]);
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "frame");
      // electron-main と同じく `dirname(out)/raw/frame-<n>.bgra` に書く。
      await mkdir(join(dirname(options.out), "raw"), { recursive: true });
      await writeFile(join(dirname(options.out), "raw", "frame-0.bgra"), "bgra-bytes");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed" }));
    },
  }));
  assert.equal(await readFile(join(directory, "raw", "frame-0.bgra"), "utf8"), "bgra-bytes");
  assert.deepEqual((await readdir(directory)).sort(), ["frames", "raw", "run.json"]);
  await assertNoWorkDirectory(directory);
});

test("OSR は --edit で使う出力先隣の run.json を起動前に保護する", async (t) => {
  const project = await makeProject(t);
  const directory = join(project.root, "exports");
  await mkdir(directory);
  const editPath = join(directory, "run.json");
  const edit = JSON.stringify({ version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [], tracks: [] });
  await writeFile(editPath, edit);
  await assert.rejects(exportWithOsr(pngOptions(project, join(directory, "composite.png"), {
    editPath,
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /run\.json.*input file/u);
  assert.equal(await readFile(editPath, "utf8"), edit);
});
