// 実行の記録（run.json）と --dump-frames の生フレームは、書き出しの成否に関わらず
// 出力先の隣（`dirname(out)/run.json`・`dirname(out)/raw/`）に残る成果物。
// CI（engine-v2 の gpu-export-soft など）は `--out <dir>/composite.mp4` のあと `<dir>/run.json` を読む。
// 中間物（映像のみのファイル・連番）は実行専用の一時置き場に置き、その置き場だけを片付ける。
import assert from "node:assert/strict";
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { runCli } from "../bin/akari-gpu-export.mjs";
import { exportWithGpu } from "../src/index.mjs";

const ELIGIBILITY = { eligible: true, entries: [] };
const LAUNCHER = { tier: 2, kind: "npm-electron", executable: "/electron" };
const FRAME_HASHES = ["a", "b", "c"];

async function makeProject(t) {
  const root = await mkdtemp(join(tmpdir(), "akari-gpu-run-record-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "edit.json"), `${JSON.stringify({ version: 1, cuts: [], sources: [], overlays: [], audio: {} })}\n`);
  return root;
}

function baseOptions(root, out, overrides = {}) {
  return {
    projectRoot: root,
    out,
    fps: 30,
    width: 16,
    height: 16,
    duration: 0.1,
    frames: 3,
    eligibility: ELIGIBILITY,
    launcher: LAUNCHER,
    io: { log() {}, error() {} },
    videoTagger: async ({ outputPath }) => { await writeFile(outputPath, "tagged-video"); },
    finalVerifier: async () => ({ matched: true, checks: {}, measured: { streams: [{ codec_type: "video", duration: "0.1" }] } }),
    ...overrides,
  };
}

// 子（electron-main）と同じく、run.json を `dirname(options.out)` に書く。
async function writeChildRun(options, run) {
  await writeFile(join(dirname(options.out), "run.json"), `${JSON.stringify(run, null, 2)}\n`);
}

async function assertNoWorkDirectory(directory) {
  const leftovers = (await readdir(directory)).filter((name) => name.startsWith(".akari-gpu-export-"));
  assert.deepEqual(leftovers, [], `一時置き場が残っている: ${leftovers.join(", ")}`);
}

test("成功時: --out <dir>/composite.mp4 で <dir>/run.json が最終の記録として残り、一時置き場は残らない", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "gpu-run-a");
  const out = join(directory, "composite.mp4");
  const result = await exportWithGpu(baseOptions(root, out, {
    verifyFrames: true,
    launcherRunner: async (_launcher, options) => {
      await writeFile(options.out, "encoded-video");
      await writeChildRun(options, { status: "completed", gpu: {}, memory: {}, frameHashes: FRAME_HASHES });
    },
  }));
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "completed");
  assert.deepEqual(run.frameHashes, FRAME_HASHES);
  // 以前と同じ中身: 子の記録に親の audio / finalVerify / timing を足した最終形（.akari/gpu-run.json と同一）。
  assert.deepEqual(run.audio, { mode: "none", source: null, source_has_audio: null });
  assert.equal(run.finalVerify.matched, true);
  // timing は記録を書いた後の段（run_json / parent_receipt）も返り値にだけ足されるので比べない。
  assert.deepEqual({ ...run, timing: null }, { ...result.run, timing: null });
  assert.equal(run.persistentPath, ".akari/gpu-run.json");
  assert.equal(await readFile(join(directory, "run.json"), "utf8"), await readFile(join(root, ".akari", "gpu-run.json"), "utf8"));
  assert.deepEqual((await readdir(directory)).sort(), ["composite.mp4", "run.json"]);
  await assertNoWorkDirectory(directory);
});

test("encoder 非対応（unsupported + --verify-frames）でも <dir>/run.json の frameHashes が残る", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "gpu-run-a");
  const out = join(directory, "composite.mp4");
  const result = await exportWithGpu(baseOptions(root, out, {
    verifyFrames: true,
    launcherRunner: async (_launcher, options) => {
      await writeChildRun(options, { status: "unsupported", gpu: {}, memory: {}, frameHashes: FRAME_HASHES });
    },
  }));
  assert.equal(result.run.status, "unsupported");
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "unsupported");
  assert.deepEqual(run.frameHashes, FRAME_HASHES);
  assert.deepEqual((await readdir(directory)).sort(), ["run.json"]);
  await assertNoWorkDirectory(directory);
});

test("失敗時: 子が残した失敗の記録が <dir>/run.json に残り、一時置き場は残らない", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "gpu-run-a");
  const out = join(directory, "composite.mp4");
  let caught;
  await exportWithGpu(baseOptions(root, out, {
    launcherRunner: async (_launcher, options) => {
      await writeFile(options.out, "partial-video");
      await writeChildRun(options, { status: "failed", reasonCode: "caption-measure-unstable", error: "Error: boom" });
      throw new Error("Electron exited 1");
    },
  })).catch((error) => { caught = error; });
  assert.ok(caught instanceof Error);
  assert.equal(caught.reasonCode, "caption-measure-unstable");
  assert.equal(caught.gpuFailureRunPath, ".akari/gpu-run-failed.json");
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "failed");
  assert.equal(run.reasonCode, "caption-measure-unstable");
  assert.deepEqual((await readdir(directory)).sort(), ["run.json"]);
  await assertNoWorkDirectory(directory);
});

test("後段の失敗（skippedLayers）でも completed の記録が <dir>/run.json に残る", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "gpu-run-a");
  const out = join(directory, "composite.mp4");
  await assert.rejects(exportWithGpu(baseOptions(root, out, {
    launcherRunner: async (_launcher, options) => {
      await writeFile(options.out, "encoded-video");
      await writeChildRun(options, { status: "completed", gpu: {}, memory: {}, frameEngineMetrics: { skippedLayers: 2 } });
    },
  })), /skipped 2 layer draw\(s\)/u);
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "completed");
  assert.deepEqual(run.frameEngineMetrics, { skippedLayers: 2 });
  await assertNoWorkDirectory(directory);
});

test("--dump-frames の生フレームは <dir>/raw/ に残る", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "exports");
  const out = join(directory, "run.mp4");
  await exportWithGpu(baseOptions(root, out, {
    verifyFrames: true,
    dumpFrames: [0],
    launcherRunner: async (_launcher, options) => {
      assert.deepEqual(options.dumpFrames, [0]);
      await writeFile(options.out, "encoded-video");
      // electron-main の gpuRawFramePath(out, n) と同じ置き場。
      await mkdir(join(dirname(options.out), "raw"), { recursive: true });
      await writeFile(join(dirname(options.out), "raw", "frame-0.rgba"), "rgba-bytes");
      await writeChildRun(options, { status: "completed", gpu: {}, memory: {} });
    },
  }));
  assert.equal(await readFile(join(directory, "raw", "frame-0.rgba"), "utf8"), "rgba-bytes");
  assert.equal(JSON.parse(await readFile(join(directory, "run.json"), "utf8")).status, "completed");
  await assertNoWorkDirectory(directory);
});

test("readback の PNG 出力でも run.json は連番ディレクトリの隣に残る", async (t) => {
  const root = await makeProject(t);
  const ffprobe = join(root, "ffprobe-fixture.mjs");
  await writeFile(ffprobe, `#!/usr/bin/env node
console.log(JSON.stringify({ streams: [{ codec_type: "video", codec_name: "png", width: 16, height: 16 }], format: {} }));
`);
  await chmod(ffprobe, 0o755);
  const ffmpeg = join(root, "ffmpeg-fixture.mjs");
  await writeFile(ffmpeg, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(process.argv.at(-1), "wav");
`);
  await chmod(ffmpeg, 0o755);
  const directory = join(root, "exports");
  const out = join(directory, "frames");
  await exportWithGpu(baseOptions(root, out, {
    codec: "png",
    sink: "readback",
    frames: 1,
    ffmpegCommand: ffmpeg,
    ffprobeCommand: ffprobe,
    launcherRunner: async (_launcher, options) => {
      await mkdir(options.out, { recursive: true });
      await writeFile(join(options.out, "frame-00001.png"), "frame");
      await writeChildRun(options, { status: "completed", gpu: {}, memory: {} });
    },
  }));
  const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
  assert.equal(run.status, "completed");
  assert.equal(run.finalVerify.matched, true);
  assert.deepEqual((await readdir(directory)).sort(), ["frames", "run.json"]);
});

test("<dir>/run.json が別の場所へのシンボリックリンクでも、リンク先を書き換えずに記録を置く", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "gpu-run-a");
  const out = join(directory, "composite.mp4");
  const outside = join(root, "precious.json");
  await writeFile(outside, "precious");
  await mkdir(directory, { recursive: true });
  await symlink(outside, join(directory, "run.json"));
  await exportWithGpu(baseOptions(root, out, {
    launcherRunner: async (_launcher, options) => {
      await writeFile(options.out, "encoded-video");
      await writeChildRun(options, { status: "completed", gpu: {}, memory: {} });
    },
  }));
  assert.equal(await readFile(outside, "utf8"), "precious");
  assert.equal((await lstat(join(directory, "run.json"))).isFile(), true);
  assert.equal(JSON.parse(await readFile(join(directory, "run.json"), "utf8")).status, "completed");
});

test("GPU CLI は CI と同じ --out <dir>/composite.mp4 指定で成功・失敗の記録を残す", async (t) => {
  const root = await makeProject(t);
  for (const failed of [false, true]) await t.test(failed ? "失敗" : "成功", async () => {
    const directory = join(root, failed ? "gpu-run-b" : "gpu-run-a");
    const out = join(directory, "composite.mp4");
    const code = await runCli([root, "--out", out, "--duration", "0.1", "--frames", "3", "--fps", "30",
      "--width", "16", "--height", "16", "--soft", "--verify-frames"], {
      io: { log() {}, error() {} },
      loadAndBuildGpuPage: async () => ({ eligibility: ELIGIBILITY }),
      enumerateProjectRenderInputs: async () => [],
      withRenderMediaReferences: async (_root, _inputs, callback) => callback(),
      exportWithGpu: (options) => exportWithGpu({
        ...options,
        launcher: LAUNCHER,
        io: { log() {}, error() {} },
        launcherRunner: async (_launcher, launchOptions) => {
          assert.equal(launchOptions.verifyFrames, true);
          if (failed) {
            await writeChildRun(launchOptions, { status: "failed", error: "fixture GPU failure" });
            throw new Error("GPU launcher failed");
          }
          await writeFile(launchOptions.out, "encoded-video");
          await writeChildRun(launchOptions, { status: "completed", gpu: {}, memory: {}, frameHashes: FRAME_HASHES });
        },
        finalVerifier: async () => ({ matched: true, checks: {}, measured: { streams: [{ codec_type: "video", duration: "0.1" }] } }),
      }),
    });
    assert.equal(code, failed ? 1 : 0);
    const run = JSON.parse(await readFile(join(directory, "run.json"), "utf8"));
    assert.equal(run.status, failed ? "failed" : "completed");
    if (failed) assert.equal(run.error, "fixture GPU failure");
    else assert.deepEqual(run.frameHashes, FRAME_HASHES);
    assert.deepEqual((await readdir(directory)).sort(), failed ? ["run.json"] : ["composite.mp4", "run.json"]);
  });
});

const PREVIOUS_RUN = { version: 1, status: "completed", framesRequested: 3, framesCompleted: 3, gpu: {} };

for (const [name, bytes, mode, expected] of [
  ["実行記録以外", JSON.stringify({ status: "completed", notes: "keep" }), 0o644, /previous export run record/u],
  ["読み取り専用の実行記録", JSON.stringify(PREVIOUS_RUN), 0o444, /not writable/u],
]) {
  test(`GPU は出力先の隣の ${name}を起動前に保護する`, async (t) => {
    const root = await makeProject(t);
    const directory = join(root, "exports");
    const runPath = join(directory, "run.json");
    await mkdir(directory);
    await writeFile(runPath, bytes, { mode });
    await assert.rejects(exportWithGpu(baseOptions(root, join(directory, "composite.mp4"), {
      launcherRunner: async () => { throw new Error("launcher must not run"); },
    })), expected);
    assert.equal(await readFile(runPath, "utf8"), bytes);
  });
}

test("GPU は通常の再実行で出力先の隣の書き込み可能な実行記録を更新する", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "exports");
  const runPath = join(directory, "run.json");
  await mkdir(directory);
  await writeFile(runPath, JSON.stringify(PREVIOUS_RUN));
  await exportWithGpu(baseOptions(root, join(directory, "composite.mp4"), {
    launcherRunner: async (_launcher, options) => {
      await writeFile(options.out, "encoded-video");
      await writeChildRun(options, { ...PREVIOUS_RUN, frameHashes: FRAME_HASHES });
    },
  }));
  assert.deepEqual(JSON.parse(await readFile(runPath, "utf8")).frameHashes, FRAME_HASHES);
  await assertNoWorkDirectory(directory);
});

test("GPU はキーフレームから参照する motion/run.json を起動前に保護する", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "motion");
  const runPath = join(directory, "run.json");
  const edit = {
    version: 2, output: { width: 64, height: 36, fps: 30 }, sources: [],
    tracks: [{ id: "visual", lane: "visual", items: [
      { id: "title", at: 0, duration: 30, source: { kind: "html", path: "title.html" },
        keyframes: { path: "motion/run.json", count: 2 } },
    ] }],
  };
  await mkdir(directory);
  await writeFile(join(root, "title.html"), "<div>title</div>");
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));
  const bytes = JSON.stringify({ ...PREVIOUS_RUN, items: { title: [{ t: 0, opacity: 0 }, { t: 10, opacity: 1 }] } });
  await writeFile(runPath, bytes);

  await assert.rejects(exportWithGpu(baseOptions(root, join(directory, "composite.mp4"), {
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /run\.json.*input file/u);
  assert.equal(await readFile(runPath, "utf8"), bytes);
});

test("GPU は指定された raw フレームと宣言済み入力の衝突を起動前に拒否する", async (t) => {
  const root = await makeProject(t);
  const directory = join(root, "exports");
  const rawPath = join(directory, "raw", "frame-0.rgba");
  await mkdir(dirname(rawPath), { recursive: true });
  await writeFile(rawPath, "declared material");
  await assert.rejects(exportWithGpu(baseOptions(root, join(directory, "composite.mp4"), {
    dumpFrames: [0],
    declaredInputs: [{ absolute_path: rawPath }],
    launcherRunner: async () => { throw new Error("launcher must not run"); },
  })), /frame-0\.rgba.*input file/u);
  assert.equal(await readFile(rawPath, "utf8"), "declared material");
});

test("GPU は .akari に失敗記録を保存できなくても、元の失敗と出力先の隣の記録を残す", async (t) => {
  const root = await makeProject(t);
  const out = join(root, "exports", "composite.mp4");
  const failure = new Error("renderer failed");
  const run = { status: "failed", error: "fixture failure", reasonCode: "caption-measure-unstable" };
  await writeFile(join(root, ".akari"), "occupies directory");
  await assert.rejects(exportWithGpu(baseOptions(root, out, {
    launcherRunner: async (_launcher, options) => {
      await writeChildRun(options, run);
      throw failure;
    },
  })), (error) => error === failure && error.reasonCode === run.reasonCode);
  assert.deepEqual(JSON.parse(await readFile(join(dirname(out), "run.json"), "utf8")), run);
  assert.deepEqual(await readdir(dirname(out)), ["run.json"]);
});

for (const status of ["completed", "unsupported", "failed"]) {
  test(`GPU preserves an input linked from the persistent ${status} record`, async (t) => {
    const root = await makeProject(t);
    const original = join(root, "edit.json");
    const bytes = await readFile(original, "utf8");
    const out = join(root, "exports", "composite.mp4");
    const failed = status === "failed";
    const destination = join(root, ".akari", failed ? "gpu-run-failed.json" : "gpu-run.json");
    await mkdir(dirname(destination));
    if (status === "unsupported") await symlink(original, destination);
    else await link(original, destination);
    const failure = new Error("renderer failed");
    const run = { status, error: "fixture failure", gpu: {}, memory: {} };
    const result = await exportWithGpu(baseOptions(root, out, {
      verifyFrames: true,
      launcherRunner: async (_launcher, options) => {
        if (status === "completed") await writeFile(options.out, "encoded-video");
        await writeChildRun(options, run);
        if (failed) throw failure;
      },
    })).then(() => null, error => error);
    assert.equal(await readFile(original, "utf8"), bytes);
    if (failed) {
      assert.equal(result, failure);
      assert.equal(result.gpuFailureRunPath, undefined);
    } else {
      assert.match(result?.message ?? "", /must not replace an input file|must be a regular file/u);
    }
    assert.equal(JSON.parse(await readFile(join(dirname(out), "run.json"), "utf8")).status, status);
    assert.deepEqual(await readdir(dirname(destination)), [status === "failed" ? "gpu-run-failed.json" : "gpu-run.json"]);
  });
}
