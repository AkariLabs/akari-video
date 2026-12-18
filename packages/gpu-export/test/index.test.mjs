import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test, { afterEach, beforeEach } from "node:test";
import { setLanguage } from "../../i18n/index.mjs";

beforeEach(() => setLanguage("ja"));
afterEach(() => setLanguage(undefined));

import { attachGpuFailureContext, captureFramesWithGpu, FALLBACK_REASONS, exportWithGpu, gpuRuntimeFallbackReason, resolveGpuRuntimeOptions, verifyFinalVideoWithDecode } from "../src/index.mjs";

function ffprobeSpawnFixture(payload, stderr = "") {
  return (_command, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    child.args = args;
    queueMicrotask(() => {
      child.stdout.end(JSON.stringify(payload));
      child.stderr.end(stderr);
      child.emit("close", 0);
    });
    return child;
  };
}

test("final GPU ffprobe performs one count_frames pass and retains decode stderr", async () => {
  const measured = {
    streams: [
      { codec_type: "video", codec_name: "h264", width: 320, height: 180, nb_read_frames: "30", duration: "1", avg_frame_rate: "30/1" },
      { codec_type: "audio", codec_name: "aac", duration: "1", sample_rate: "48000" },
    ],
    format: { duration: "1" },
  };
  let calls = 0;
  let seenArgs;
  const fixture = ffprobeSpawnFixture(measured);
  const result = await verifyFinalVideoWithDecode({
    command: "ffprobe-test", path: "out.mp4", frames: 30, fps: 30, width: 320, height: 180,
    requireAudio: true,
    spawnImpl: (...args) => { calls += 1; seenArgs = args[1]; return fixture(...args); },
  });
  assert.equal(calls, 1);
  assert.ok(seenArgs.includes("-count_frames"));
  assert.deepEqual(seenArgs.slice(seenArgs.indexOf("-threads"), seenArgs.indexOf("-threads") + 2), ["-threads", "0"]);
  assert.match(seenArgs[seenArgs.indexOf("-show_entries") + 1], /avg_frame_rate/u);
  assert.match(seenArgs[seenArgs.indexOf("-show_entries") + 1], /color_range/u);
  assert.equal(result.matched, true);
  assert.deepEqual(result.decode, { ok: true, stderr: "" });

  const decodeError = await verifyFinalVideoWithDecode({
    command: "ffprobe-test", path: "out.mp4", frames: 30, fps: 30, width: 320, height: 180,
    spawnImpl: ffprobeSpawnFixture(measured, "decode error\n"),
  });
  assert.equal(decodeError.matched, true);
  assert.equal(decodeError.decode.ok, false);
  assert.deepEqual(decodeError.decode, { ok: false, stderr: "decode error\n" });
});

test("GPU runtime fallback reasons are a closed shared set", () => {
  assert.deepEqual(FALLBACK_REASONS, [
    "caption-measure-unstable",
    "hevc-unsupported",
    "h264-encoder-unsupported",
    "memory-hard-stop",
    // DOM 層の属性がどの版でも効かないときは auto を OSR で完走させる（§15）。
    "dom-layer-unavailable",
    // script / canvas / srcdoc は分岐点では全体 OSR。DOM 層の実行時失敗も auto は OSR（E7）。
    "dom-fragment-runtime",
    // ベイク部品のアルファ取り込み失敗。部品が欠けた成功にせず、auto は元の edit の全体 OSR へ。
    "baked-alpha-intake-failed",
  ]);
  assert.equal(Object.isFrozen(FALLBACK_REASONS), true);
});

test("GPU export rejects ineligible projects before launcher resolution", async () => {
  let resolved = false;
  await assert.rejects(exportWithGpu({
    eligibility: { eligible: false, entries: [{ kind: "overlay", id: "x", classification: "degraded", reason: "animation-timing" }] },
    launcherResolver: async () => { resolved = true; return { tier: 2 }; },
  }), /overlay:x:animation-timing/);
  assert.equal(resolved, false);
});

test("GPU export force passes degraded-only eligibility but not unsupported eligibility", async () => {
  let resolved = false;
  await assert.rejects(exportWithGpu({
    force: true,
    eligibility: {
      eligible: false,
      entries: [{ kind: "overlay", id: "x", classification: "dom", reason: "forced-dom:script", forced: true }],
      summary: { degraded: 1, unsupported: 0, forced: 1 },
    },
    launcherResolver: async () => { resolved = true; return { tier: 3, reason: "fixture" }; },
  }), /GPU export unavailable: fixture/u);
  assert.equal(resolved, true);

  resolved = false;
  await assert.rejects(exportWithGpu({
    force: true,
    eligibility: {
      eligible: false,
      entries: [{ kind: "caption", id: "c", classification: "unsupported", reason: "motion" }],
      summary: { degraded: 0, unsupported: 1, forced: 0 },
    },
    launcherResolver: async () => { resolved = true; return { tier: 2 }; },
  }), /caption:c:motion/u);
  assert.equal(resolved, false);
});

test("GPU export forwards force to the launcher runner", async () => {
  const root = await mkdtemp(join(tmpdir(), "gpu-index-force-export-"));
  const out = join(root, "render", "composite.mp4");
  await mkdir(join(root, "render"), { recursive: true });
  try {
    let launchOptions;
    await assert.rejects(exportWithGpu({
      projectRoot: root,
      out,
      fps: 30,
      width: 320,
      height: 180,
      duration: 1,
      force: true,
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, executable: "/electron" },
      launcherRunner: async (_launcher, options) => {
        launchOptions = options;
        throw new Error("stop after observing launcher options");
      },
    }), /stop after observing launcher options/u);
    assert.equal(launchOptions.force, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("GPU capture forwards force to the launcher runner", async () => {
  const root = await mkdtemp(join(tmpdir(), "gpu-index-force-capture-"));
  try {
    let launchOptions;
    await assert.rejects(captureFramesWithGpu({
      projectRoot: root,
      outputDirectory: join(root, "frames"),
      frameNumbers: [0],
      fps: 30,
      width: 320,
      height: 180,
      duration: 1,
      force: true,
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, executable: "/electron" },
      launcherRunner: async (_launcher, options) => {
        launchOptions = options;
        throw new Error("stop after observing launcher options");
      },
    }), /stop after observing launcher options/u);
    assert.equal(launchOptions.force, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("GPU export rejects tier 3", async () => {
  await assert.rejects(exportWithGpu({
    eligibility: { eligible: true, entries: [] },
    launcherResolver: async () => ({ tier: 3, reason: "missing" }),
  }), /unavailable/);
});

test("GPU environment options normalize and keep trap/verify exclusive", () => {
  assert.deepEqual(resolveGpuRuntimeOptions({ env: { AKARI_GPU_SOFT: "1", AKARI_GPU_QUEUE_DEPTH: "6", AKARI_GPU_BITRATE: "9000" } }), {
    soft: true, queueDepth: 6, quality: "high", bitrate: 9000, quantizer: null, trapReadback: false, verifyFrames: false,
  });
  assert.throws(() => resolveGpuRuntimeOptions({ trapReadback: true, verifyFrames: true }), /mutually exclusive/);
  assert.equal(resolveGpuRuntimeOptions({ bitrate: 7000, env: { AKARI_GPU_BITRATE: "9000" } }).bitrate, 7000);
  assert.equal(resolveGpuRuntimeOptions({ env: {} }).quantizer, 18);
});

test("GPU export refuses master without bitrate before resolving a launcher", async () => {
  let resolved = false;
  await assert.rejects(exportWithGpu({
    quality: "master",
    eligibility: { eligible: true, entries: [] },
    launcherResolver: async () => { resolved = true; return { tier: 2 }; },
  }), /master は GPU 出口では --bitrate の明示が必要/);
  assert.equal(resolved, false);
});

test("GPU export muxes audio by stream copy contract and removes the video-only intermediate", async () => {
  const projectRoot = await mkdtemp(join(await realpath(tmpdir()), "gpu-index-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  await mkdir(renderDirectory, { recursive: true });
  let muxOptions;
  let launchOptions;
  let finalVerifyOptions;
  const result = await exportWithGpu({
    projectRoot,
    out,
    audioSourcePath: join(projectRoot, "cut.mp4"),
    fps: 30,
    width: 320,
    height: 180,
    duration: 1,
    frames: 30,
    dumpFrames: [0, 29],
    eligibility: { eligible: true, entries: [] },
    launcher: { tier: 2, kind: "npm-electron", executable: "/electron" },
    launcherRunner: async (_launcher, options) => {
      launchOptions = options;
      await writeFile(options.out, "encoded-video");
      await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({
        status: "completed", gpu: { uploadPath: "direct", quality: options.quality, bitrate: options.bitrate, queueDepth: 4 }, memory: { peakBytes: 10 },
        luma: { ymin: [16], ymax: [235] }, timing: { electron_ready: 12 },
      }));
    },
    audioMuxer: async (options) => {
      muxOptions = options;
      await writeFile(options.outputPath, "final-with-audio");
      return true;
    },
    finalVerifier: async (options) => {
      finalVerifyOptions = options;
      return {
        matched: true,
        checks: { frames: true },
        measured: { streams: [{ codec_type: "video", duration: "1" }, { codec_type: "audio", duration: "1" }] },
      };
    },
  });
  assert.equal(muxOptions.videoPath, launchOptions.out);
  assert.equal(muxOptions.audioPath, join(projectRoot, "cut.mp4"));
  assert.equal(muxOptions.outputPath, out);
  assert.equal(finalVerifyOptions.requireAudio, true);
  assert.equal(launchOptions.quality, "high");
  assert.equal(launchOptions.bitrate, 12_000_000);
  assert.equal(launchOptions.quantizer, 18);
  assert.deepEqual(launchOptions.dumpFrames, [0, 29]);
  assert.equal(launchOptions.collectLuma, true);
  assert.equal(result.receipt.gpu.quality, "high");
  assert.equal(result.receipt.gpu.bitrate, 12_000_000);
  assert.equal(result.receipt.provenance.video_reencode, false);
  assert.deepEqual(result.run.audio, { mode: "copy", source: "cut.mp4", source_has_audio: true });
  assert.deepEqual(result.run.luma, { ymin: [16], ymax: [235] });
  assert.equal(result.run.timing.electron_ready, 12);
  assert.equal(Number.isInteger(result.run.timing.final_ffprobe), true);
  assert.deepEqual(result.receipt.audio, { mode: "copy", source: "cut.mp4", source_has_audio: true });
  assert.equal(await readFile(out, "utf8"), "final-with-audio");
  await assert.rejects(access(launchOptions.out));
  // 実行の記録は以前と同じく出力先の隣（render/run.json）に残り、中間物の一時置き場と一緒に消えない。
  const keptRun = JSON.parse(await readFile(join(renderDirectory, "run.json"), "utf8"));
  assert.equal(keptRun.status, "completed");
  assert.deepEqual(keptRun.audio, result.run.audio);
  assert.equal(keptRun.persistentPath, ".akari/gpu-run.json");
  await rm(projectRoot, { recursive: true, force: true });
});

test("GPU export without an audio source tags the video-only result and records audio mode none", async () => {
  const projectRoot = await mkdtemp(join(await realpath(tmpdir()), "gpu-index-video-only-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  await mkdir(renderDirectory, { recursive: true });
  try {
    const { COLOR_ARGS, H264_COLOR_TAG_BSF } = await import("../../render-cut/src/encode-preset.mjs");
    let muxCalls = 0;
    let tagCalls = 0;
    let tagOptions;
    let finalVerifyOptions;
    let launchOptions;
    const result = await exportWithGpu({
      projectRoot, out, fps: 30, width: 320, height: 180, duration: 1, frames: 30,
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, kind: "npm-electron", executable: "/electron" },
      launcherRunner: async (_launcher, options) => {
        launchOptions = options;
        await writeFile(options.out, "encoded-video");
        await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", gpu: {}, memory: {} }));
      },
      videoTagger: async (options) => {
        tagCalls += 1;
        tagOptions = options;
        await writeFile(options.outputPath, "tagged-video");
      },
      audioMuxer: async () => { muxCalls += 1; },
      finalVerifier: async (options) => {
        finalVerifyOptions = options;
        return {
          matched: true,
          checks: { frames: true, audioPresence: true },
          measured: { streams: [{ codec_type: "video", duration: "1" }] },
        };
      },
    });
    const expectedAudio = { mode: "none", source: null, source_has_audio: null };
    assert.equal(muxCalls, 0);
    assert.equal(finalVerifyOptions.requireAudio, false);
    assert.equal(tagCalls, 1);
    assert.equal(tagOptions.videoPath, launchOptions.out);
    assert.equal(tagOptions.outputPath, out);
    assert.deepEqual(tagOptions.videoTagArgs, [...H264_COLOR_TAG_BSF, ...COLOR_ARGS]);
    assert.equal(await readFile(out, "utf8"), "tagged-video");
    assert.deepEqual(result.run.audio, expectedAudio);
    assert.deepEqual(result.receipt.audio, expectedAudio);
    assert.deepEqual(result.run.finalVerify.avTermination, { matched: true, skipped: "no-audio" });
    assert.equal(result.run.finalVerify.checks.avTermination, true);
    const persistentRun = JSON.parse(await readFile(join(projectRoot, ".akari", "gpu-run.json"), "utf8"));
    assert.deepEqual(persistentRun.audio, expectedAudio);
    assert.deepEqual(persistentRun.finalVerify.avTermination, { matched: true, skipped: "no-audio" });
    await assert.rejects(access(launchOptions.out));
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU export records and reports a silent carrier when an explicit source has no audio stream", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-silent-carrier-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  const audioSourcePath = join(projectRoot, "mute.mp4");
  const errors = [];
  await mkdir(renderDirectory, { recursive: true });
  try {
    let finalVerifyOptions;
    const result = await exportWithGpu({
      projectRoot, out, audioSourcePath, fps: 30, width: 320, height: 180, duration: 1, frames: 30,
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, kind: "npm-electron", executable: "/electron" },
      launcherRunner: async (_launcher, options) => {
        await writeFile(options.out, "encoded-video");
        await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", gpu: {}, memory: {} }));
      },
      audioMuxer: async (options) => { await writeFile(options.outputPath, "final-with-silence"); return false; },
      finalVerifier: async (options) => {
        finalVerifyOptions = options;
        return {
          matched: true,
          checks: { frames: true, audioPresence: true },
          measured: { streams: [{ codec_type: "video", duration: "1" }, { codec_type: "audio", duration: "1" }] },
        };
      },
      io: { log() {}, error(message) { errors.push(message); } },
    });
    const expectedAudio = { mode: "silent-carrier", source: "mute.mp4", source_has_audio: false };
    assert.equal(finalVerifyOptions.requireAudio, true);
    assert.deepEqual(result.run.audio, expectedAudio);
    assert.deepEqual(result.receipt.audio, expectedAudio);
    assert.deepEqual(errors, [
      "gpu-export: 音声ソースに音声ストリームが無いため無音トラック（契約 §5 の carrier）を付けました: mute.mp4",
    ]);
    const persistentRun = JSON.parse(await readFile(join(projectRoot, ".akari", "gpu-run.json"), "utf8"));
    assert.deepEqual(persistentRun.audio, expectedAudio);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU export preserves a failed run and attaches its closed reason to the error", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-failure-"));
  const out = join(projectRoot, "render", "composite.mp4");
  await mkdir(join(projectRoot, "render"), { recursive: true });
  try {
    let caught;
    try {
      await exportWithGpu({
        projectRoot, out, fps: 30, width: 16, height: 16, duration: 1, frames: 30,
        eligibility: { eligible: true, entries: [] },
        launcher: { tier: 2, executable: "/electron" },
        launcherRunner: async (_launcher, options) => {
          await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({
            status: "failed", reasonCode: "caption-measure-unstable",
            gpu: { captionMeasureDiffs: { totalCount: 1, shownCount: 1, truncated: false, entries: [] } },
          }));
          throw new Error(`Electron exited 1: caption-measure-unstable (${options.out})`);
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.equal(caught.reasonCode, "caption-measure-unstable");
    assert.equal(caught.gpuFailureRunPath, ".akari/gpu-run-failed.json");
    const persisted = JSON.parse(await readFile(join(projectRoot, caught.gpuFailureRunPath), "utf8"));
    assert.equal(persisted.status, "failed");
    // 失敗の記録も以前と同じく出力先の隣（render/run.json）に残る。
    const keptRun = JSON.parse(await readFile(join(projectRoot, "render", "run.json"), "utf8"));
    assert.equal(keptRun.status, "failed");
    assert.equal(keptRun.reasonCode, "caption-measure-unstable");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU runtime options scale the preset bitrate by output size when width/height are known", () => {
  assert.equal(resolveGpuRuntimeOptions({ width: 3840, height: 2160 }).bitrate, 48_000_000);
  assert.equal(resolveGpuRuntimeOptions({ width: 1920, height: 1080 }).bitrate, 12_000_000);
  assert.equal(resolveGpuRuntimeOptions({ width: 3840, height: 2160, env: { AKARI_GPU_BITRATE: "9000" } }).bitrate, 9000);
});

const HYBRID_IGPU_DEVICES = [
  { vendor_id: 32902, device_id: 42920, device_string: "Intel(R) UHD Graphics", active: true, gpu_preference: 2 },
  { vendor_id: 4318, device_id: 11545, device_string: "NVIDIA GeForce RTX 5060 Laptop GPU", active: false, gpu_preference: 3 },
  { vendor_id: 5140, device_id: 140, device_string: "Microsoft Basic Render Driver", active: false, gpu_preference: 0 },
];
const UNSUPPORTED_ERROR = "Error: WebCodecs H.264 config is unsupported: prefer-hardware (avc1.640028 1280x720@30fps 6000000bps) renderer=ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)\n    at __akariGpuRun";

test("GPU export forwards gpuPreference to the launcher and records its return value as provenance.gpu_preference", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-pref-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  await mkdir(renderDirectory, { recursive: true });
  try {
    let launchOptions;
    const result = await exportWithGpu({
      projectRoot, out, fps: 30, width: 320, height: 180, duration: 1, frames: 30,
      gpuPreference: "force",
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, kind: "npm-electron", executable: "/electron" },
      launcherRunner: async (launcher, options) => {
        launchOptions = options;
        await writeFile(options.out, "encoded-video");
        await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "completed", gpu: { uploadPath: "direct" }, memory: { peakBytes: 10 } }));
        return { launcher, gpuPreference: {
          platform: "win32", policy: "force", exit: "gpu", executable: "C:\\x\\electron.exe", applied: true, previous: "GpuPreference=1;", restored: true, reason: "forced", recovered_stale: false,
        } };
      },
      videoTagger: async (options) => { await writeFile(options.outputPath, "tagged-video"); },
      audioMuxer: async (options) => { await writeFile(options.outputPath, "final"); return true; },
      finalVerifier: async () => ({ matched: true, checks: {}, measured: { streams: [{ codec_type: "video", duration: "1" }, { codec_type: "audio", duration: "1" }] } }),
    });
    assert.equal(launchOptions.gpuPreference, "force");
    assert.deepEqual(result.receipt.provenance.gpu_preference, {
      policy: "force", exit: "gpu", applied: true, previous: "GpuPreference=1;", restored: true, reason: "forced", recovered_stale: false,
    });
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU export replaces the hardware-encoder failure message with the Japanese one-liner and keeps the original", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-unsupported-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  await mkdir(renderDirectory, { recursive: true });
  try {
    let caught;
    try {
      await exportWithGpu({
        projectRoot, out, fps: 30, width: 1280, height: 720, duration: 1, frames: 30,
        eligibility: { eligible: true, entries: [] },
        launcher: { tier: 2, executable: "/electron" },
        launcherRunner: async (_launcher, options) => {
          await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({
            status: "failed", error: UNSUPPORTED_ERROR,
            gpu: {
              platform: "win32", chromium: "142.0.0.0",
              renderer: { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)" },
              encoder_support: { "prefer-hardware": false, "prefer-software": true },
              devices: HYBRID_IGPU_DEVICES,
            },
          }));
          const error = new Error("OSR Electron exited 1 (no signal)");
          error.gpuPreference = { platform: "win32", policy: "off", executable: "C:\\x\\electron.exe", applied: false, previous: null, restored: null, reason: "policy-off", recovered_stale: false };
          throw error;
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.equal(caught.originalMessage, "OSR Electron exited 1 (no signal)");
    assert.equal(caught.message, "ハードウェア H.264 エンコーダが使えません。書き出しプロセスは内蔵 GPU（Intel(R) UHD Graphics）で動作しています。高パフォーマンス GPU（NVIDIA GeForce RTX 5060 Laptop GPU）への自動切り替えが off です。AKARI_EXPORT_GPU_PREFERENCE=auto で再実行してください（原因: WebCodecs H.264 config is unsupported: prefer-hardware (avc1.640028 1280x720@30fps 6000000bps) renderer=ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)）");
    assert.doesNotMatch(caught.message, /[\r\n]/u);
    assert.equal(caught.reasonCode, null);
    assert.equal(gpuRuntimeFallbackReason(caught), null);
    assert.equal(caught.gpuFailureRunPath, ".akari/gpu-run-failed.json");
    const persisted = JSON.parse(await readFile(join(projectRoot, caught.gpuFailureRunPath), "utf8"));
    assert.equal(persisted.gpu.renderer.renderer, "ANGLE (Intel, Intel(R) UHD Graphics Direct3D11)");
    assert.equal(persisted.gpu.devices.length, 3);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU export leaves other failure messages untouched", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-other-failure-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  await mkdir(renderDirectory, { recursive: true });
  try {
    await assert.rejects(exportWithGpu({
      projectRoot, out, fps: 30, width: 16, height: 16, duration: 1, frames: 30,
      eligibility: { eligible: true, entries: [] },
      launcher: { tier: 2, executable: "/electron" },
      launcherRunner: async (_launcher, options) => {
        await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({ status: "failed", error: "Error: GPU renderer process gone: crashed", gpu: { devices: HYBRID_IGPU_DEVICES } }));
        throw new Error("OSR Electron exited 1 (no signal)");
      },
    }), (error) => {
      assert.equal(error.message, "OSR Electron exited 1 (no signal)");
      assert.equal(Object.hasOwn(error, "originalMessage"), false);
      return true;
    });
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("GPU export surfaces a failed run's threeError in the error and gpu-run-failed.json", async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-three-error-"));
  const renderDirectory = join(projectRoot, "render");
  const out = join(renderDirectory, "composite.mp4");
  const threeError = {
    overlayId: "t1",
    name: "Error",
    message: "3D overlay fragment は単一ルートである必要があります",
  };
  await mkdir(renderDirectory, { recursive: true });
  try {
    let caught;
    try {
      await exportWithGpu({
        projectRoot, out, fps: 30, width: 16, height: 16, duration: 1, frames: 30,
        eligibility: { eligible: true, entries: [] },
        launcher: { tier: 2, executable: "/electron" },
        launcherRunner: async (_launcher, options) => {
          await writeFile(join(dirname(options.out), "run.json"), JSON.stringify({
            status: "failed",
            error: "Error: 3D overlay t1 failed to initialize: threeRuntime status=error: 3D overlay fragment は単一ルートである必要があります",
            threeError,
          }));
          throw new Error("GPU Electron が終了しました（終了コード: 1）");
        },
      });
    } catch (error) {
      caught = error;
    }
    assert.deepEqual(caught.threeError, threeError);
    assert.match(caught.message, /単一ルートである必要があります/u);
    const persisted = JSON.parse(await readFile(join(projectRoot, caught.gpuFailureRunPath), "utf8"));
    assert.deepEqual(persisted.threeError, threeError);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("baked-alpha-intake-failed run errors become a retryable reason code", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "gpu-index-baked-alpha-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const runPath = join(projectRoot, "render", "run.json");
  await mkdir(join(projectRoot, "render"), { recursive: true });
  await writeFile(runPath, JSON.stringify({
    status: "failed",
    error: "baked-alpha-intake-failed: baked part alpha intake failed (layer bake-o1: EACCES)",
  }));
  const error = new Error("GPU export failed");
  await attachGpuFailureContext(error, runPath, projectRoot);
  assert.equal(error.reasonCode, "baked-alpha-intake-failed");
  assert.equal(gpuRuntimeFallbackReason(error), "baked-alpha-intake-failed");
  assert.equal(error.gpuFailureRunPath, ".akari/gpu-run-failed.json");
  assert.ok(await readFile(join(projectRoot, ".akari", "gpu-run-failed.json"), "utf8").then((text) => JSON.parse(text).status === "failed"));
  assert.equal(gpuRuntimeFallbackReason({ reasonCode: "baked-alpha-intake-failed" }), "baked-alpha-intake-failed");
});
