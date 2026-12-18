// PNG 出力は中間の連番を実行専用の一時置き場に作るが、実行の記録（run.json）と
// AKARI_OSR_DUMP_FRAMES の生フレーム（raw/）は成否に関わらず以前と同じ出力先の隣
// （`dirname(out)/run.json`・`dirname(out)/raw/`）に残る。一時置き場は残らない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fsPromises from "node:fs/promises";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { exportWithOsr } from "../src/index.mjs";

const LAUNCHER = { tier: 2, kind: "npm-electron", executable: "/electron" };

async function makeProject(t) {
  const root = await mkdtemp(join(tmpdir(), "akari-osr-run-record-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "edit.json"), `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`);
  const ffprobe = join(root, "ffprobe-fixture.mjs");
  await writeFile(ffprobe, `#!/usr/bin/env node
import { extname } from "node:path";
const codec = ({ ".png": "png", ".mp4": "h264", ".mov": "prores" })[extname(process.argv.at(-1))];
console.log(JSON.stringify({ streams: [{ codec_type: "video", codec_name: codec, width: 1, height: 1,
  nb_read_frames: "1", duration: "1" }], format: {} }));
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

for (const failed of [false, true]) {
  test(`OSR preserves an input linked from the persistent record (verification ${failed ? "fails" : "passes"})`, async (t) => {
    const project = await makeProject(t);
    const original = join(project.root, "edit.json");
    const bytes = await readFile(original, "utf8");
    const destination = join(project.root, ".akari", "osr-run.json");
    await mkdir(dirname(destination));
    await link(original, destination);
    const directory = join(project.root, "exports");
    const out = join(directory, "frames");
    const result = await exportWithOsr(pngOptions(project, out, {
      ...(failed ? { width: 2 } : {}),
      launcherRunner: async (_launcher, options) => {
        await mkdir(options.out, { recursive: true });
        await writeFile(join(options.out, "frame-00001.png"), "frame");
        await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed" }));
      },
    })).then(() => null, error => error);
    assert.equal(await readFile(original, "utf8"), bytes);
    assert.match(result?.message ?? "", failed ? /final ffprobe verification failed/u : /must not replace an input file/u);
    const record = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
    assert.equal(record.finalVerify.matched, !failed);
    await assertNoWorkDirectory(directory);
  });
}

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

const cli = fileURLToPath(new URL("../bin/akari-osr-export.mjs", import.meta.url));

async function makeCliLauncher(project) {
  const path = join(project.root, "launcher-fixture.mjs");
  await writeFile(path, `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
const get = flag => process.argv[process.argv.indexOf(flag) + 1];
const out = get("--out");
const codec = process.argv.includes("--codec") ? get("--codec") : "h264";
const failed = process.env.FIXTURE_RENDER_FAILURE === "1";
if (!failed && codec === "png") {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "frame-00001.png"), "frame");
} else if (!failed) {
  writeFileSync(out, "encoded video");
}
writeFileSync(join(dirname(out), "run.json"), JSON.stringify({
  version: 1, status: failed ? "failed" : "completed", framesRequested: 1,
  gpu: {}, codec, frameHashes: ["frame-hash"], ...(failed ? { error: "fixture failure" } : {}),
}));
process.exitCode = failed ? 1 : 0;
`, { mode: 0o755 });
  return path;
}

for (const [extension, codec] of [["mp4", "h264"], ["mov", "prores422"], ["png", "png"]]) {
  test(`OSR CLI ${extension} は成功・失敗で隣に run.json を残し、専用一時置き場だけを片付ける`, {
    skip: process.platform === "win32",
  }, async (t) => {
    const project = await makeProject(t);
    const launcher = await makeCliLauncher(project);
    const precious = join(project.root, "precious");
    await writeFile(precious, "original");
    for (const failed of [false, true]) await t.test(failed ? "失敗" : "成功", async () => {
      const directory = join(project.root, failed ? "osr-run-2" : "osr-run-1");
      const filename = `composite.${extension}`;
      const out = join(directory, filename);
      const oldIntermediate = `${out}.osr-video.${extension}`;
      await mkdir(directory);
      if (extension !== "png") {
        if (failed) await writeFile(oldIntermediate, "keep");
        else await symlink(precious, oldIntermediate);
      }
      const run = spawnSync(process.execPath, [cli, project.root, "--out", join("..", basename(directory), filename),
        "--codec", codec, "--fps", "1", "--duration", "1", "--width", "1", "--height", "1"], {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...process.env, AKARI_EXPORT_ALLOW_DESKTOP: "1", AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1",
          AKARI_OSR_ELECTRON: launcher, AKARI_FFPROBE_BIN: project.ffprobe, AKARI_FFMPEG_BIN: project.ffmpeg,
          FIXTURE_RENDER_FAILURE: failed ? "1" : "0",
        },
      });
      assert.equal(run.status, failed ? 1 : 0, run.stderr);
      const bytes = await readFile(join(directory, "run.json"), "utf8");
      const record = JSON.parse(bytes);
      assert.equal(record.status, failed ? "failed" : "completed");
      assert.equal(record.codec, codec);
      assert.deepEqual(record.frameHashes, ["frame-hash"]);
      if (!failed) {
        assert.equal(record.finalVerify.matched, true);
        assert.equal(bytes, await readFile(join(project.root, ".akari/osr-run.json"), "utf8"));
      } else {
        assert.equal(record.error, "fixture failure");
      }
      const expected = failed ? ["run.json"] : [filename, "run.json"];
      if (extension !== "png") {
        expected.push(`${filename}.osr-video.${extension}`);
        if (failed) assert.equal(await readFile(oldIntermediate, "utf8"), "keep");
        else assert.equal((await lstat(oldIntermediate)).isSymbolicLink(), true);
      }
      assert.deepEqual((await readdir(directory)).sort(), expected.sort());
      assert.equal(await readFile(precious, "utf8"), "original");
    });
  });
}

test("OSR は専用一時置き場の削除を再試行し、消せなければ元の失敗を維持して片付けの警告を出す", async (t) => {
  const project = await makeProject(t);
  const failure = new Error("renderer failed");
  const warnings = [];
  let workDirectory;
  let cleanupOptions;
  const originalRm = fsPromises.rm;
  t.mock.method(fsPromises, "rm", async (path, options) => {
    if (path !== workDirectory) return originalRm(path, options);
    cleanupOptions = options;
    throw Object.assign(new Error("busy fixture"), { code: "EBUSY" });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(exportWithOsr(pngOptions(project, join(project.root, "exports", "composite.png"), {
      io: { warn: (message) => warnings.push(message) },
      launcherRunner: async (_launcher, options) => {
        workDirectory = dirname(options.out);
        throw failure;
      },
    })), (error) => error === failure);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  assert.ok(cleanupOptions.maxRetries > 0 && cleanupOptions.retryDelay > 0);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(workDirectory));
  assert.match(warnings[0], /busy fixture/u);
});

test("単体 OSR CLI は --codec prores4444 の単独指定を起動前に拒否する", {
  skip: process.platform === "win32",
}, async (t) => {
  const project = await makeProject(t);
  const launcher = await makeCliLauncher(project);
  const directory = join(project.root, "exports");
  const run = spawnSync(process.execPath, [cli, project.root, "--out", join(directory, "composite.mov"),
    "--codec", "prores4444", "--duration", "1"], {
    encoding: "utf8",
    env: {
      ...process.env, AKARI_EXPORT_ALLOW_DESKTOP: "1", AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1",
      AKARI_OSR_ELECTRON: launcher, AKARI_FFPROBE_BIN: project.ffprobe,
    },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /prores4444 requires --bake-overlay/u);
  await assert.rejects(readdir(directory), { code: "ENOENT" });
});
