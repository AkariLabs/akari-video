import assert from "node:assert/strict";
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { launchGpuExport } from "../../gpu-export/src/runner.mjs";
import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import { launchElectronExport } from "../../osr-export/src/runner.mjs";
import { generateCaptureFixture } from "../../render-cut/test/fixtures/capture-parity/generate.mjs";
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
