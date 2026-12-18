import { after } from 'node:test';
import { setLanguage } from '../../i18n/index.mjs';

setLanguage('ja');
after(() => setLanguage(undefined));
import assert from "node:assert/strict";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { attachGpuFailureContext, captureFramesWithGpu, exportWithGpu, FALLBACK_REASONS } from "../../gpu-export/src/index.mjs";
import { launchGpuExport } from "../../gpu-export/src/runner.mjs";
import { resolveFfmpeg } from "../../media-bin/src/index.mjs";
import { captureFramesWithOsr, exportWithOsr } from "../../osr-export/src/index.mjs";
import { parseElectronArguments } from "../../osr-export/src/electron-main.mjs";
import { resolveMemoryBudget } from "../../osr-export/src/memory.mjs";
import { launchElectronExport, SOFT_CHROMIUM_SWITCHES } from "../../osr-export/src/runner.mjs";

import {
  assertGpuEligibility,
  readForceGpu,
  RefusalError,
  renderProject,
  runGpuWithRuntimeFallback,
} from "../src/render-cut.mjs";

test("auto falls back from a recognized GPU runtime failure to OSR", async () => {
  const error = new Error("GPU unavailable");
  error.reasonCode = FALLBACK_REASONS[0];
  const result = await runGpuWithRuntimeFallback({
    engineRequested: "auto",
    runGpu: async () => { throw error; },
    runOsr: async () => ({ receipt: { engine: "osr" } }),
  });
  assert.equal(result.engine, "osr");
  assert.deepEqual(result.result.receipt, { engine: "osr" });
  assert.equal(result.fallback.from, "gpu");
  assert.equal(result.fallback.reason, FALLBACK_REASONS[0]);
  assert.equal(result.fallback.message, "GPU unavailable");
});

// N4: 退避の理由コードだけでは実際の原因が分からない。元の GPU 失敗メッセージを
// 短く切って receipt の engine_fallback に残す（退避の条件は変えない）。
test("auto fallback records the original GPU failure message, shortened", async () => {
  const error = new Error(`page runtime failed: ${"detail ".repeat(80)}end`);
  error.reasonCode = FALLBACK_REASONS[0];
  const result = await runGpuWithRuntimeFallback({
    engineRequested: "auto",
    runGpu: async () => { throw error; },
    runOsr: async () => ({ receipt: { engine: "osr" } }),
  });
  assert.equal(result.fallback.reason, FALLBACK_REASONS[0]);
  assert.equal(result.fallback.from, "gpu");
  assert.match(result.fallback.message, /^page runtime failed: detail/u);
  assert.ok(result.fallback.message.length <= 200, `message was ${result.fallback.message.length} chars`);
  assert.match(result.fallback.message, /\.\.\.$/u);
});

test("auto falls back to OSR with the original edit when a baked part's alpha intake fails", async () => {
  const error = new Error("baked-alpha-intake-failed: layer bake-o1: EACCES");
  error.reasonCode = "baked-alpha-intake-failed";
  let osrReason = null;
  const result = await runGpuWithRuntimeFallback({
    engineRequested: "auto",
    runGpu: async () => { throw error; },
    runOsr: async (reason) => {
      osrReason = reason;
      return { receipt: { engine: "osr" } };
    },
  });
  assert.equal(result.engine, "osr");
  assert.equal(result.fallback.from, "gpu");
  assert.equal(result.fallback.reason, "baked-alpha-intake-failed");
  assert.equal(osrReason, "baked-alpha-intake-failed");
  assert.match(result.fallback.message, /baked-alpha-intake-failed/u);
});

test("explicit gpu remains fail-closed", async () => {
  const error = new Error("GPU unavailable");
  error.code = "GPU_DEVICE_UNAVAILABLE";
  await assert.rejects(
    runGpuWithRuntimeFallback({
      engineRequested: "gpu",
      runGpu: async () => { throw error; },
      runOsr: async () => assert.fail("must not run"),
    }),
    error,
  );
});

test("headless Linux CLI plans OSR and never spawns GPU in auto mode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "render-linux-headless-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".akari"));
  await mkdir(join(root, "overlays"));
  await writeFile(join(root, "overlays", "only.html"), '<div style="position:absolute;inset:0;background:#123456"></div>');
  const edit = JSON.stringify({
    version: 2, output: { width: 320, height: 180, fps: 30 },
    tracks: [{ id: "visual", lane: "visual", items: [
      { id: "only", at: 0, duration: 90, source: { kind: "html", path: "overlays/only.html" } },
    ] }],
  });
  await writeFile(join(root, "edit.json"), edit);
  await writeFile(join(root, ".akari", "lint.json"), JSON.stringify({
    verdict: "pass", inputs: { edit_json_sha256: createHash("sha256").update(edit).digest("hex") },
  }));
  const electron = join(root, "fake-electron");
  const callsPath = join(root, "electron.jsonl");
  await writeFile(electron, "");
  await writeFile(callsPath, "");
  const env = {
    ...process.env, AKARI_HOME: root, AKARI_OSR_ELECTRON: electron, AKARI_EXPORT_ALLOW_DESKTOP: "1",
    AKARI_TEST_ELECTRON_CALLS: callsPath, FFMPEG: resolveFfmpeg(),
  };
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "AKARI_EXPORT_LINUX_DISPLAY", "AKARI_OSR_SOFT"]) delete env[key];
  const run = (...args) => spawnSync(process.execPath, [
    "--import", new URL("./fixtures/linux-export-electron.mjs", import.meta.url).href,
    join(import.meta.dirname, "..", "bin", "render-cut.mjs"), root, "--progress", ...args,
  ], { encoding: "utf8", env, timeout: 30_000 });
  const readState = async () => JSON.parse(await readFile(join(root, ".akari", "render.json"), "utf8"));
  const readCalls = async () => (await readFile(callsPath, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);

  const plan = run("--plan-only");
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /^ENGINE osr reasons=.*"linux-headless"/mu);
  const planned = (await readState()).provenance;
  assert.equal(planned.engine, "osr");
  assert.equal(planned.engine_reason, "linux-headless");
  assert.deepEqual(await readCalls(), []);

  const automatic = run();
  assert.equal(automatic.status, 0, automatic.stderr);
  assert.match(automatic.stdout, /^ENGINE osr reasons=.*"linux-headless"/mu);
  const { provenance } = await readState();
  assert.equal(provenance.engine_requested, "auto");
  assert.equal(provenance.engine, "osr");
  assert.equal(provenance.engine_reason, "linux-headless");
  assert.equal(provenance.engine_fallback, undefined);
  assert.equal(provenance.osr.memory.profile, "soft");
  const calls = await readCalls();
  assert.deepEqual(calls.map(({ gpu }) => gpu), [false]);
  for (const flag of ["--ozone-platform=headless", ...SOFT_CHROMIUM_SWITCHES, "--soft"]) {
    assert.equal(calls[0].args.filter((arg) => arg === flag).length, 1, flag);
  }

  const explicit = run("--engine", "gpu");
  assert.equal(explicit.status, 2, explicit.stderr);
  assert.match(explicit.stderr, /SIGSEGV/u);
  assert.match(explicit.stderr, /On headless Linux, retry with --engine osr or --engine auto/u);
  assert.deepEqual((await readCalls()).map(({ gpu }) => gpu), [false, true]);
});

test("OSR and GPU export and capture APIs pass env to their default Electron runner", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "export-launch-env-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  t.after(() => Object.defineProperty(process, "platform", originalPlatform));
  const originalSpawn = childProcess.spawn;
  const launches = [];
  t.mock.method(childProcess, "spawn", (command, args, options) => {
    if (command !== "/electron") return originalSpawn(command, args, options);
    launches.push({ args, env: options.env });
    throw new Error("stop at Electron launch");
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });

  for (const { parentDisplay, mode, headless } of [
    { parentDisplay: { DISPLAY: ":1" }, mode: "headless", headless: true },
    { parentDisplay: {}, mode: "none", headless: false },
  ]) {
    process.env = { ...originalEnv, AKARI_HOME: projectRoot };
    for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "AKARI_EXPORT_LINUX_DISPLAY"]) delete process.env[key];
    Object.assign(process.env, parentDisplay);
    const env = { ...process.env, AKARI_EXPORT_LINUX_DISPLAY: mode };
    for (const [api, invoke] of [
      ["OSR export", exportWithOsr], ["GPU export", exportWithGpu],
      ["OSR capture", captureFramesWithOsr], ["GPU capture", captureFramesWithGpu],
    ]) {
      await t.test(`${api}: API display mode ${mode}`, async () => {
        launches.length = 0;
        await assert.rejects(invoke({
          projectRoot, out: join(projectRoot, "out.mp4"), width: 64, height: 64, fps: 1, duration: 1,
          outputDirectory: join(projectRoot, "capture"), frameNumbers: [0],
          launcher: { tier: 2, executable: "/electron" }, eligibility: { eligible: true }, env, io: {},
        }), /stop at Electron launch/u);
        assert.equal(launches.length, 1);
        assert.equal(launches[0].args.includes("--ozone-platform=headless"), headless);
        assert.equal(launches[0].env.AKARI_EXPORT_LINUX_DISPLAY, mode);
      });
    }
  }
});

const H264_CAUSE = "WebCodecs H.264 config is unsupported: prefer-hardware (avc1.640028) renderer=SwiftShader";
const H264_REASON = "h264-encoder-unsupported";
const DOM_REASON = "dom-fragment-runtime";

const ANGLE_STARTUP_FAILURE = "[124:1218/065148.301731:ERROR:ui/gl/angle_platform_impl.cc:42] Display.cpp:1093 (initialize): ANGLE Display::initialize error 12289: Could not open the default X display.";
const GPU_PROCESS_STARTUP_FAILURE = "[124:ERROR:content/browser/gpu/gpu_process_host.cc:999] GPU process launch failed: error_code=1002";

for (const {
  name, platform = "linux", env = {}, engineRequested = "auto", stderr = ANGLE_STARTUP_FAILURE,
  stdout = [], signal = "SIGSEGV", headless = true, fallback = null, hint = false,
} of [
  { name: "auto falls back after the ANGLE SIGSEGV", fallback: "linux-headless-gpu-startup-failed" },
  { name: "forced headless falls back after GPU process launch failure", env: { DISPLAY: ":1", AKARI_EXPORT_LINUX_DISPLAY: "headless" }, stderr: GPU_PROCESS_STARTUP_FAILURE, fallback: "linux-headless-gpu-startup-failed" },
  { name: "explicit gpu stays failed with guidance after a silent SIGSEGV", engineRequested: "gpu", stderr: "", hint: true },
  { name: "no fallback once a frame starts", stdout: ["PROGRESS frame-", "start\n"] },
  { name: "X11 falls back after a silent SIGSEGV", env: { DISPLAY: ":1" }, headless: false, stderr: "", fallback: "linux-gpu-startup-signal" },
  { name: "Wayland falls back after SIGABRT before rendering", env: { WAYLAND_DISPLAY: "wayland-0" }, headless: false, stderr: "renderer crashed", signal: "SIGABRT", fallback: "linux-gpu-startup-signal" },
  { name: "X11 falls back after WebGL initialization fails before rendering", env: { DISPLAY: ":1" }, headless: false, stderr: "Error: WebGL2 is unavailable", signal: null, fallback: "linux-gpu-startup-failed" },
  { name: "X11 does not fall back after the first frame starts", env: { DISPLAY: ":1" }, headless: false, stderr: "", stdout: ["PROGRESS frame-start\n"] },
  { name: "X11 does not fall back after an older runtime has processed a frame", env: { DISPLAY: ":1" }, headless: false, stderr: "", stdout: ["PROGRESS frame=1 total=2\n"] },
  { name: "X11 does not fall back after an ordinary exit code", env: { DISPLAY: ":1" }, headless: false, stderr: "render failed", signal: null },
  { name: "macOS keeps its behavior", platform: "darwin", headless: false },
  { name: "Windows keeps its behavior", platform: "win32", headless: false },
]) {
  test(`Linux GPU startup: ${name}`, async (t) => {
    const projectRoot = await mkdtemp(join(tmpdir(), "render-gpu-startup-"));
    t.after(() => rm(projectRoot, { recursive: true, force: true }));
    const launcher = { tier: 2, executable: "/electron" };
    const out = join(projectRoot, "out.mp4");
    const options = { launcher, projectRoot, out, width: 64, height: 64, fps: 1, duration: 1, io: {} };
    const calls = [];
    const spawnImpl = (_command, args) => {
      const gpu = /gpu-export/u.test(args[0]);
      calls.push({ gpu, args });
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      setImmediate(async () => {
        try {
          if (gpu) {
            for (const chunk of stdout) child.stdout.write(chunk);
            child.stderr.end(`${stderr}\n`);
            child.emit("close", signal ? null : 1, signal);
          } else {
            const videoPath = args[args.indexOf("--out") + 1];
            execFileSync(resolveFfmpeg(), ["-v", "error", "-f", "lavfi", "-i", "color=s=64x64:r=1", "-frames:v", "1", "-c:v", "libx264", videoPath]);
            const { soft, width, height } = parseElectronArguments(args);
            const memory = resolveMemoryBudget({ soft, width, height, env: {} });
            await writeFile(join(dirname(videoPath), "run.json"), JSON.stringify({ status: "completed", memory }));
            child.stdout.end("PROGRESS frame=1 total=1\n");
            child.emit("close", 0, null);
          }
        } catch (error) { child.emit("error", error); }
      });
      return child;
    };
    const noRegistryAccess = () => assert.fail("unexpected GPU registry access");
    const noSidecarWrite = () => assert.fail("unexpected GPU sidecar write");
    const dependencies = {
      spawnImpl, platform, env: { ...env, AKARI_HOME: projectRoot },
      registry: { read: noRegistryAccess, write: noRegistryAccess, remove: noRegistryAccess },
      sidecar: { read: async () => null, write: noSidecarWrite, remove: noSidecarWrite },
      getEffectiveUid: () => 1000, findXvfbRun: async () => null, guiSession: { probe: () => "Aqua" },
    };
    const execution = runGpuWithRuntimeFallback({
      engineRequested,
      runGpu: () => exportWithGpu({ ...options, eligibility: { eligible: true }, launcherRunner: (candidate, args) => launchGpuExport(candidate, args, dependencies) }),
      runOsr: () => exportWithOsr({ ...options, launcherRunner: (candidate, args) => launchElectronExport(candidate, args, dependencies) }),
    });
    if (fallback) {
      const result = await execution;
      assert.equal(result.engine, "osr");
      assert.equal(result.fallback.reason, fallback);
      assert.equal(result.result.receipt.memory.profile, headless ? "soft" : "gpu");
      assert.equal(result.result.receipt.finalVerify.matched, true);
      assert.equal(calls[1].args.includes("--soft"), headless);
    } else {
      await assert.rejects(execution, (error) => {
        assert.equal(error.electronExit.signal, signal);
        assert.equal(/--engine osr.*--engine auto/u.test(error.message), hint);
        return true;
      });
    }
    assert.deepEqual(calls.map(({ gpu }) => gpu), fallback ? [true, false] : [true]);
    for (const { args } of calls) {
      for (const flag of ["--ozone-platform=headless", ...SOFT_CHROMIUM_SWITCHES]) {
        assert.equal(args.filter((arg) => arg === flag).length, Number(headless), flag);
        if (headless) assert.ok(args.indexOf(flag) < args.indexOf("--render"), flag);
      }
      assert.ok(!args.includes("--no-sandbox"));
    }
  });
}

for (const { platform, recordedPlatform, reasonCode, hasDom = false, expectedReason } of [
  { platform: "linux", recordedPlatform: "linux", reasonCode: H264_REASON, expectedReason: H264_REASON },
  { platform: "linux", recordedPlatform: "linux", reasonCode: DOM_REASON, hasDom: true, expectedReason: H264_REASON },
  { platform: "linux", expectedReason: H264_REASON },
  { platform: "linux", recordedPlatform: "win32", expectedReason: null },
  { platform: "darwin", recordedPlatform: "linux", expectedReason: null },
  { platform: "darwin", expectedReason: null },
  { platform: "darwin", recordedPlatform: "darwin", reasonCode: DOM_REASON, hasDom: true, expectedReason: DOM_REASON },
  { platform: "win32", recordedPlatform: "win32", expectedReason: null },
  { platform: "win32", recordedPlatform: "win32", reasonCode: DOM_REASON, hasDom: true, expectedReason: DOM_REASON },
]) {
  test(`H.264 hardware encoding failure on ${platform} (recorded platform=${recordedPlatform}, reason=${reasonCode})`, async (t) => {
    const projectRoot = await mkdtemp(join(tmpdir(), "render-gpu-h264-"));
    t.after(() => rm(projectRoot, { recursive: true, force: true }));
    const runPath = join(projectRoot, "run.json");
    const entries = hasDom ? [{ classification: "dom" }] : [];
    await writeFile(runPath, JSON.stringify({
      status: "failed", error: H264_CAUSE, reasonCode, eligibility: { entries },
      gpu: { platform: recordedPlatform },
    }));
    const error = new Error("GPU Electron exited 1");
    await attachGpuFailureContext(error, runPath, projectRoot, { platform });
    assert.equal(error.reasonCode, expectedReason);
    assert.match(error.message, /--engine osr/u);
    assert.doesNotMatch(error.message, /[\r\n]/u);
    assert.equal(error.originalMessage, "GPU Electron exited 1");

    const runGpu = async () => { throw error; };
    const runOsr = async (reason) => {
      assert.equal(reason, expectedReason);
      return { receipt: { engine: "osr" } };
    };
    const automatic = runGpuWithRuntimeFallback({ engineRequested: "auto", runGpu, runOsr });
    if (expectedReason) {
      const result = await automatic;
      assert.equal(result.engine, "osr");
      assert.equal(result.fallback.reason, expectedReason);
      assert.equal(result.gpuFailureRunPath, ".akari/gpu-run-failed.json");
    } else {
      await assert.rejects(automatic, (failure) => failure === error);
    }
    await assert.rejects(runGpuWithRuntimeFallback({
      engineRequested: "gpu", runGpu, runOsr: async () => assert.fail("explicit GPU must not fall back"),
    }), (failure) => failure === error);
  });
}

test("explicit gpu rejects an ineligible project", () => {
  assert.throws(
    () => assertGpuEligibility("gpu", {
      eligible: false,
      entries: [{ classification: "unsupported", kind: "overlay", id: "o1", reason: "script" }],
    }),
    RefusalError,
  );
});

test("GPU eligibility refusal keeps the legacy message byte-for-byte without force", () => {
  assert.throws(
    () => assertGpuEligibility("gpu", {
      eligible: false,
      entries: [{ classification: "degraded", kind: "overlay", id: "o1", reason: "script" }],
      summary: { degraded: 1, unsupported: 0 },
    }),
    (error) => error instanceof RefusalError
      && error.message === "GPU export is ineligible: overlay:o1:script",
  );
});

test("explicit gpu accepts degraded-only eligibility when force is enabled", () => {
  assert.doesNotThrow(() => assertGpuEligibility("gpu", {
    eligible: false,
    entries: [{ classification: "dom", kind: "overlay", id: "o1", reason: "forced-dom:script", forced: true }],
    summary: { degraded: 1, unsupported: 0, forced: 1 },
  }, { force: true }));
});

test("explicit gpu still rejects unsupported entries when force is enabled", () => {
  assert.throws(
    () => assertGpuEligibility("gpu", {
      eligible: false,
      entries: [{ classification: "unsupported", kind: "caption", id: "c1", reason: "motion" }],
      summary: { degraded: 0, unsupported: 1, forced: 0 },
    }, { force: true }),
    (error) => error instanceof RefusalError
      && error.message === "GPU export is ineligible: caption:c1:motion（AKARI_FORCE_GPU は degraded のみ対象）",
  );
});

test("readForceGpu accepts only the exact string 1", () => {
  assert.equal(readForceGpu({ AKARI_FORCE_GPU: "1" }), true);
  assert.equal(readForceGpu({}), false);
  assert.equal(readForceGpu({ AKARI_FORCE_GPU: "0" }), false);
  assert.equal(readForceGpu({ AKARI_FORCE_GPU: "true" }), false);
});

test("renderProject stamps only an explicit GPU eligibility bypass and leaves auto on OSR", async () => {
  const root = await mkdtemp(join(tmpdir(), "render-cut-force-gpu-"));
  try {
    await mkdir(join(root, ".akari"));
    await writeFile(join(root, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');
    await writeFile(join(root, "overlay.html"), "<iframe></iframe>");
    await writeFile(join(root, "source.mp4"), "fixture");
    await writeFile(join(root, "edit.json"), JSON.stringify({
      version: 2,
      output: { width: 320, height: 180, fps: 30 },
      sources: [{ id: "unused", path: "source.mp4" }],
      tracks: [{
        id: "overlay-track",
        lane: "visual",
        items: [{ id: "forced-overlay", at: 0, duration: 30, source: { kind: "html", path: "overlay.html" } }],
      }],
    }));
    const errors = [];
    const env = { ...process.env, AKARI_FORCE_GPU: "1", AKARI_EXPORT_LINUX_DISPLAY: "none" };
    const forced = await renderProject(root, {
      planOnly: true,
      engine: "gpu",
      env,
      probeMediaImpl: () => ({
        streams: [{ codec_type: "video", width: 320, height: 180, avg_frame_rate: "30/1", pix_fmt: "yuv420p" }],
        format: { duration: "1" },
      }),
    }, { error: (line) => errors.push(line) });
    assert.equal(forced.gpu_forced, true);
    assert.equal(forced.provenance.engine, "gpu");
    assert.deepEqual(errors, [
      "[force-gpu] 適格性を迂回しました（検証用・納品不可）: overlay:forced-overlay:forced-dom:embedded-context",
    ]);
    const recorded = JSON.parse(await readFile(join(root, ".akari", "render.json"), "utf8"));
    assert.equal(recorded.gpu_forced, true);
    assert.match(await readFile(join(root, ".akari", "reports", "render-report.html"), "utf8"), /検証用（GPU 強制）/u);

    errors.length = 0;
    const automatic = await renderProject(root, {
      planOnly: true,
      writeState: false,
      engine: "auto",
      env,
      probeMediaImpl: () => ({
        streams: [{ codec_type: "video", width: 320, height: 180, avg_frame_rate: "30/1", pix_fmt: "yuv420p" }],
        format: { duration: "1" },
      }),
    }, { error: (line) => errors.push(line) });
    assert.equal(Object.hasOwn(automatic, "gpu_forced"), false);
    assert.equal(automatic.provenance.engine, "osr");
    assert.deepEqual(errors, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
