import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { launchGpuExport } from "../../gpu-export/src/runner.mjs";
import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import { launchElectronExport } from "../../osr-export/src/runner.mjs";
import { readRenderEdit } from "../../render-cut/src/internal-render.mjs";
import { generateCaptureFixture, generateFrozenCutFixture } from "../../render-cut/test/fixtures/capture-parity/generate.mjs";
import { assertCaptureEngineParity, runCapture, runCaptureV2WithRuntimeFallback } from "../src/capture/run.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const fixtureRoot = join(repoRoot, "packages", "render-cut", "test", "fixtures", "capture-parity");

test("capture auto retries an allowlisted GPU runtime failure with OSR and explicit gpu does not", async () => {
  const calls = [];
  const engine = { requested: "auto", resolved: "gpu", launcher: { tier: 2 } };
  const result = await runCaptureV2WithRuntimeFallback({
    requested: "auto",
    engine,
    runGpu: async () => { calls.push("gpu"); throw Object.assign(new Error("unstable"), { reasonCode: "caption-measure-unstable" }); },
    runOsr: async () => { calls.push("osr"); return { captured: { receipt: {} }, launcher: { tier: 2 } }; },
  });
  assert.deepEqual(calls, ["gpu", "osr"]);
  assert.deepEqual(result.engine.fallback, { from: "gpu", reason: "caption-measure-unstable" });
  assert.equal(result.engine.resolved, "osr");

  let osrCalls = 0;
  await assert.rejects(runCaptureV2WithRuntimeFallback({
    requested: "gpu",
    engine: { requested: "gpu", resolved: "gpu", launcher: { tier: 2 } },
    runGpu: async () => { throw Object.assign(new Error("unstable"), { reasonCode: "caption-measure-unstable" }); },
    runOsr: async () => { osrCalls += 1; },
  }), /unstable/u);
  assert.equal(osrCalls, 0);
});

test("capture engine parity accepts a render-cut run that fell back from the resolved engine", () => {
  assertCaptureEngineParity("gpu", { engine: "gpu" });
  assertCaptureEngineParity("gpu", {
    engine: "osr",
    engine_fallback: { from: "gpu", reason: "caption-measure-unstable" },
  });
  assert.throws(
    () => assertCaptureEngineParity("gpu", { engine: "osr" }),
    /drifted from render-cut: gpu != osr/u,
  );
  assert.throws(
    () => assertCaptureEngineParity("gpu", { engine: "osr", engine_fallback: { from: "legacy" } }),
    /drifted from render-cut/u,
  );
});

test("capture follows the render-cut plan for GPU-eligible HTML on Linux", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "capture-linux-display-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await cp(new URL("../../gpu-export/test/fixtures/dom-capability/static-dom/", import.meta.url), project, {
    recursive: true,
  });
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "linux" });
  t.after(() => Object.defineProperty(process, "platform", originalPlatform));
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  const env = { ...originalEnv, AKARI_HOME: project };
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "AKARI_EXPORT_LINUX_DISPLAY", "AKARI_OSR_SOFT"]) delete env[key];

  for (const { name, display = {}, engine, expected, headless = false } of [
    { name: "no display, default auto", expected: "osr", headless: true },
    { name: "forced headless, default auto", display: { DISPLAY: ":1", AKARI_EXPORT_LINUX_DISPLAY: "headless" }, expected: "osr", headless: true },
    { name: "X11, default auto", display: { DISPLAY: ":1" }, expected: "gpu" },
    { name: "Wayland, default auto", display: { WAYLAND_DISPLAY: "wayland-0" }, expected: "gpu" },
    { name: "no display, explicit gpu", engine: "gpu", expected: "gpu", headless: true },
    { name: "no display, explicit osr", engine: "osr", expected: "osr", headless: true },
  ]) {
    await t.test(name, async () => {
      process.env = { ...env, ...display };
      const resolutions = [];
      const launches = [];
      const resolveLauncher = (exit) => async () => {
        resolutions.push(exit);
        return { tier: 2, executable: "/electron" };
      };
      const runner = (launch) => (launcher, options) => launch(launcher, options, {
        getEffectiveUid: () => 1000,
        spawnImpl: (_command, args) => {
          launches.push({ exit: options.exit ?? "gpu", args });
          throw new Error("stop at Electron launch");
        },
      });
      await assert.rejects(runCapture([
        "-p", project, "-t", "0", "--full", ...(engine ? ["--engine", engine] : []),
      ], {
        resolveGpuLauncher: resolveLauncher("gpu"),
        resolveOsrLauncher: resolveLauncher("osr"),
        gpuLauncherRunner: runner(launchGpuExport),
        osrLauncherRunner: runner(launchElectronExport),
      }), /stop at Electron launch/u);
      assert.deepEqual(resolutions, [expected]);
      assert.deepEqual(launches.map(({ exit }) => exit), [expected]);
      assert.equal(launches[0].args.includes("--ozone-platform=headless"), headless);
      assert.equal(launches[0].args.includes("--soft"), headless && expected === "osr");
    });
  }
});

test("capture v2 manifest records the resolved OSR renderer and one multi-frame receipt", async () => {
  const project = await mkdtemp(join(tmpdir(), "capture-v2-manifest-"));
  try {
    await copyFile(join(fixtureRoot, "edit.json"), join(project, "edit.json"));
    await copyFile(join(fixtureRoot, "captions.json"), join(project, "captions.json"));
    await copyFile(join(fixtureRoot, "overlay.html"), join(project, "overlay.html"));
    await generateCaptureFixture(project, { ffmpeg: "ffmpeg" });
    let launches = 0;
    const stderrWarnings = [];
    const out = join(project, "capture-out");
    const result = await runCapture([
      "-p", project, "-t", "0", "3", "6", "--engine", "osr", "--full", "--out", out,
    ], {
      warn: (line) => stderrWarnings.push(line),
      resolveOsrLauncher: async () => ({ tier: 2, executable: "/electron" }),
      osrLauncherRunner: async (_launcher, options) => {
        launches += 1;
        const frames = options.extraArgs[options.extraArgs.indexOf("--capture-frames") + 1]
          .split(",").map(Number);
        const outputDirectory = options.extraArgs[options.extraArgs.indexOf("--capture-output-dir") + 1];
        const pixels = new Uint8Array(options.width * options.height * 4);
        for (let offset = 0; offset < pixels.length; offset += 4) pixels[offset + 3] = 255;
        const outputs = [];
        for (const frameNumber of frames) {
          const path = join(outputDirectory, `frame-${frameNumber}.png`);
          await writeFile(path, encodeRgbaPng(pixels, options.width, options.height));
          outputs.push({ frameNumber, path });
        }
        await writeFile(options.out, JSON.stringify({
          status: "completed",
          operation: "capture",
          outputs,
          verify: {
            mode: "stamp",
            matched: true,
            frames: frames.map((frameNumber) => ({ frameNumber, matched: true })),
          },
          page: { layers: ["engine-canvas", "dom-captions", "html-overlays", "three-canvas"] },
          // 3D の警告は重複して返ることがある（run.json の重複除去だけに頼らない）。
          warnings: [
            "[akari-three] terrain がカメラの視野に入っていません。camera の position / lookAt を確認してください",
            "[akari-three] terrain がカメラの視野に入っていません。camera の position / lookAt を確認してください",
            "caption animator: existing warning",
          ],
          elapsedMs: 10,
        }));
      },
    });
    assert.equal(launches, 1);
    assert.equal(result.records.length, 3);
    const manifest = JSON.parse(await readFile(result.manifestPath, "utf8"));
    assert.deepEqual(manifest.engine, { requested: "osr", resolved: "osr" });
    assert.match(manifest.renderer, /^osr-export@/u);
    assert.equal(manifest.verify.mode, "stamp");
    assert.equal(manifest.verify.frames.length, 3);
    // 3D の警告だけを 1 回ずつ stderr と capture.json へ写す（3D 以外は変えない）。
    const expectedWarning = "[akari-three] terrain がカメラの視野に入っていません。camera の position / lookAt を確認してください";
    assert.deepEqual(stderrWarnings, [expectedWarning]);
    assert.deepEqual(manifest.warnings, [expectedWarning]);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("Linux capture keeps the default edit inside the project and accepts an explicitly selected external edit", async t => {
  const root = await mkdtemp(join(tmpdir(), "capture-linux-edit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const externalEdit = join(root, "selected.json");
  await mkdir(project);
  await writeFile(join(project, "title.html"), "<div>Title</div>");
  await writeFile(externalEdit, JSON.stringify({
    version: 2, output: { width: 96, height: 64, fps: 10 }, sources: [],
    tracks: [{ id: "v", lane: "visual", items: [
      { id: "title", at: 0, duration: 10, source: { kind: "html", path: "title.html" } },
    ] }],
  }));
  await symlink(externalEdit, join(project, "edit.json"));
  const args = ["-p", project, "-t", "0", "--engine", "osr"];
  const stopped = new Error("stop at capture launch");
  const options = {
    platform: "linux",
    env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto" },
    resolveOsrLauncher: async () => ({ tier: 2 }),
    osrLauncherRunner: async () => { throw stopped; },
  };
  await assert.rejects(runCapture(args, options), /edit is not a regular project file/u);
  await assert.rejects(runCapture([...args, "--edit", externalEdit], options), error => error === stopped);
  await assert.rejects(runCapture([...args, "--edit", "edit.json"], options), error => error === stopped);
});

test("Linux capture launches with the same HEVC intermediate as render-cut", async t => {
  const probe = spawnSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 10_000 });
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 10_000 });
  if (probe.status !== 0 || encoders.status !== 0) return t.skip("ffmpeg/ffprobe are required");
  if (!/\blibx265\b/u.test(encoders.stdout ?? "")) return t.skip("ffmpeg has no libx265 HEVC encoder");
  const project = await mkdtemp(join(tmpdir(), "capture-linux-hevc-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  const source = join(project, "source.mp4");
  const encoded = spawnSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=96x64:r=10:d=1",
    "-c:v", "libx265", "-x265-params", "log-level=error:pools=1:frame-threads=1",
    "-tag:v", "hvc1", source,
  ], { encoding: "utf8" });
  assert.equal(encoded.status, 0, encoded.stderr);
  const edit = {
    version: 2, output: { width: 96, height: 64, fps: 10 },
    sources: [{ id: "clip", path: "source.mp4" }],
    tracks: [{ id: "v", lane: "visual", items: [
      { id: "cut", at: 0, duration: 10, source: { kind: "media", src: "clip", in: 0, out: 1 } },
    ] }],
  };
  const original = JSON.stringify(edit);
  await writeFile(join(project, "edit.json"), original);
  const env = { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto" };
  const { prepareRenderColorIntake } = await import("../../render-cut/src/render-cut.mjs");
  const options = {
    projectRoot: project, platform: "linux", env,
  };
  const exported = await prepareRenderColorIntake(edit, options);
  assert.equal(exported.results[0].ok, true, exported.results[0].reason);
  const intermediate = exported.edit.sources[0].path;
  assert.match(intermediate, /\.export-intermediate\.mp4$/u);

  let launches = 0;
  const warnings = [];
  const result = await runCapture(["-p", project, "-t", "0", "--engine", "osr", "--full"], {
    platform: "linux", env, warn: warning => warnings.push(warning),
    resolveOsrLauncher: async () => ({ tier: 2, executable: "/electron" }),
    osrLauncherRunner: async (_launcher, options) => {
      launches += 1;
      const args = options.extraArgs;
      const runtimeEdit = JSON.parse(await readFile(args[args.indexOf("--edit") + 1], "utf8"));
      assert.equal(runtimeEdit.sources[0].path, intermediate);
      const probed = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,pix_fmt", "-of", "csv=p=0", join(project, intermediate)],
      { encoding: "utf8" });
      assert.equal(probed.status, 0, probed.stderr);
      assert.equal(probed.stdout.trim(), "h264,yuv420p");
      const directory = args[args.indexOf("--capture-output-dir") + 1];
      const path = join(directory, "frame-0.png");
      await writeFile(path, encodeRgbaPng(new Uint8Array(96 * 64 * 4), 96, 64));
      await writeFile(options.out, JSON.stringify({
        status: "completed", operation: "capture", outputs: [{ frameNumber: 0, path }],
        verify: { mode: "stamp", matched: true, frames: [{ frameNumber: 0, matched: true }] },
      }));
    },
  });
  assert.equal(launches, 1);
  assert.equal(result.records.length, 1);
  assert.ok(warnings.some(warning => warning.includes("source.mp4")));
  assert.ok(result.manifest.materials.some(item => normalize(item.path) === normalize(intermediate)));
  assert.equal(await readFile(join(project, "edit.json"), "utf8"), original);
});

test("Linux capture in auto keeps the partially tagged H.264 MOV above a frozen cut", async t => {
  const probe = spawnSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 10_000 });
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 10_000 });
  if (probe.status !== 0 || encoders.status !== 0) return t.skip("ffmpeg/ffprobe are required");
  if (!["libx264", "aac"].every(name => encoders.stdout.includes(` ${name} `))) {
    return t.skip("ffmpeg needs libx264 and aac");
  }
  const project = await mkdtemp(join(tmpdir(), "capture-linux-frozen-cut-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await generateFrozenCutFixture(project, { partialColorTags: true });
  const stopAtLaunch = new Error("stop at Electron launch");
  await assert.rejects(runCapture(["-p", project, "-t", "1.2", "--engine", "osr", "--full"], {
    platform: "linux", env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto" },
    resolveOsrLauncher: async () => ({ tier: 2, executable: "/electron" }),
    osrLauncherRunner: async (_launcher, { extraArgs }) => {
      const editPath = extraArgs[extraArgs.indexOf("--edit") + 1];
      assert.equal(editPath, join(project, "edit.json"));
      const { edit } = readRenderEdit(await readFile(editPath, "utf8"), join(project, ".akari", "render-tmp"));
      assert.deepEqual(edit.cuts.map(cut => cut.id), ["base-cut"]);
      assert.deepEqual(edit.layers.map(layer => layer.id), ["top-layer"]);
      assert.equal(edit.layers[0].src, "assets/top.mov");
      assert.equal(extraArgs[extraArgs.indexOf("--capture-frames") + 1], "36");
      throw stopAtLaunch;
    },
  }), error => error === stopAtLaunch);
});
