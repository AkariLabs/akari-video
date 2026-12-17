import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import electron from "electron";
import { appendExportDisabledFeatures, LINUX_FRAME_START } from "../../osr-export/src/runner.mjs";

import { collectGpuDevices } from "../../osr-export/src/gpu-adapters.mjs";
import { createMemorySampler, memoryHardStopError, MEMORY_HARD_STOP_MARKER, MEMORY_HARD_STOP_REASON, resolveMemoryBudget } from "../../osr-export/src/memory.mjs";
import { installParentPipeGuard } from "../../osr-export/src/parent-pipe-guard.mjs";
import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import { startStaticServer } from "../../osr-export/src/static-server.mjs";
import { loadAndBuildGpuPage } from "./page-builder.mjs";
import { createIncrementalMp4Writer } from "./mp4-mux.mjs";
import { resolveGpuEncoding } from "./bitrate.mjs";
import { isReadbackSinkCodec, startReadbackSink } from "./readback-sink.mjs";
import { CAPTION_MEASURE_UNSTABLE_REASON, DOM_FRAGMENT_RUNTIME_REASON } from "./eligibility.mjs";
import { describeError, extractGpuDiagnostics, H264_ENCODER_UNSUPPORTED_REASON, isH264HardwareEncoderUnsupported, stripGpuDiagnosticsMarker } from "./gpu-diagnostics.mjs";
import { resolveDecoderOptions } from "./decoder-options.mjs";
import { DOM_LAYER_UNAVAILABLE_REASON, runDomCapabilityProbe } from "./dom-capability-probe.js";
import { readCapabilityCache } from "./capability-cache.mjs";
import { setProcessGpuCapabilities } from "./eligibility.mjs";
import { deviceEmulationParameters, measurePageViewport, VIEWPORT_SETTLE_TIMEOUT_MS, viewportMatches } from "../../osr-export/src/viewport.mjs";
export { deviceEmulationParameters, viewportMatches } from "../../osr-export/src/viewport.mjs";

const { app, BrowserWindow, ipcMain } = electron;

installParentPipeGuard(app, { label: "GPU Electron" });

const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const VERIFY_READBACK_PATH = join(SOURCE_DIRECTORY, "verify-readback.js");
const CAPTION_MEASURE_DIFF_MARKER = "AKARI_CAPTION_MEASURE_DIFFS:";
const THREE_ERROR_MARKER = "AKARI_THREE_ERROR:";
const HEVC_UNSUPPORTED_REASON = "hevc-unsupported";
const PREVIEW_BASE_PIXELS = 1920 * 1080;
export const PREVIEW_WIDTH = 320;
const DOM_LAYER_SWITCHES = Object.freeze([
  ["enable-features", "CanvasDrawElement"],
  ["disable-gpu-vsync", null],
  ["disable-frame-rate-limit", null],
]);

/** 1 秒に 1 枚を上限に、出力画素数に比例して間引く（内部固定・ユーザーに開放しない）。 */
export function resolvePreviewEvery({ fps, width, height }) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const pixels = Math.max(1, Math.round(width) * Math.round(height));
  return Math.max(Math.ceil(safeFps), Math.ceil(safeFps * (pixels / PREVIEW_BASE_PIXELS)));
}

export async function runGpuExport(options) {
  const {
    projectRoot,
    editPath = null,
    out,
    fps = 30,
    width = 1920,
    height = 1080,
    outputWidth = width,
    outputHeight = height,
    duration,
    frames = Math.round(duration * fps),
    queueDepth = 4,
    quality = "high",
    bitrate = undefined,
    quantizer = undefined,
    encoder = "auto",
    codec = "h264",
    // 出口。webcodecs（既定・mp4 の WebCodecs 経路）| readback（prores422 / png 専用）
    sink = "webcodecs",
    // 読み戻し出口（sink: readback）だけが ffmpeg を使う。既定の mp4 経路はここを通らない。
    readbackFfmpegCommand = undefined,
    soft = false,
    forceEligibility = false,
    trapReadback = false,
    verifyFrames = false,
    dumpFrames = [],
    captureFrames = null,
    captureOutputDirectory = null,
    preview = "auto",
    previewOutputDirectory = null,
    collectLuma = true,
    progressTiming = false,
    spawnStartMs = null,
    processTimeoutMs = Math.max(300_000, frames * 1_000),
  } = options;
  const timing = {};
  const recordTiming = (name, started, explicitMs = null) => {
    const ms = Math.max(0, Math.round(explicitMs ?? (performance.now() - started)));
    timing[name] = ms;
    if (progressTiming) process.stdout.write(`PROGRESS timing name=${name} ms=${ms}\n`);
    return ms;
  };
  const recordRendererTimings = (value) => {
    for (const [name, ms] of Object.entries(value ?? {})) {
      if (!Object.hasOwn(timing, name) && Number.isFinite(ms)) recordTiming(name, 0, ms);
    }
  };
  const captureMode = captureFrames !== null;
  if (!["webcodecs", "readback"].includes(sink)) throw new Error(`GPU sink must be webcodecs|readback, got: ${sink}`);
  const sinkMode = sink === "readback";
  if (sinkMode && !isReadbackSinkCodec(codec)) {
    throw new Error(`readback sink supports prores422|png only, got: ${codec}`);
  }
  if (sinkMode && trapReadback) throw new Error("--trap-readback cannot be combined with the readback sink");
  if (sinkMode && captureMode) throw new Error("readback sink and frame capture are mutually exclusive");
  const previewMode = preview === "off" ? "off" : "auto";
  const resolvedPreviewDirectory = previewOutputDirectory ?? join(dirname(out), "previews");
  let previewDisabledReason = null;
  if (previewMode === "off") previewDisabledReason = "requested-off";
  else if (trapReadback) previewDisabledReason = "trap-readback";
  else if (captureMode) previewDisabledReason = "capture";
  else if (sinkMode) previewDisabledReason = "readback-sink";
  const previewEvery = previewDisabledReason === null
    ? resolvePreviewEvery({ fps, width: outputWidth, height: outputHeight })
    : 0;
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isInteger(frames) || frames <= 0) {
    throw new Error("GPU duration and frame count must be positive");
  }
  const requestedCaptureFrames = captureMode ? normalizeCaptureFrames(captureFrames, frames) : null;
  const requestedDumpFrames = normalizeOptionalFrameList(dumpFrames, frames, "GPU dump");
  if (captureMode && !captureOutputDirectory) {
    throw new Error("GPU capture requires captureOutputDirectory");
  }
  if (trapReadback && (verifyFrames || requestedDumpFrames.length > 0)) {
    throw new Error("--trap-readback cannot be combined with --verify-frames or --dump-frames");
  }
  // readback sink の prores422 / png はビットレート制御を持たない（品質は ffmpeg の qscale が担う）。
  const encoding = sinkMode
    ? { quality, bitrate: null, quantizer: null, rateControl: null, bitrateSource: null }
    : resolveGpuEncoding({ quality, bitrate, width: outputWidth, height: outputHeight, codec, quantizer });
  if (!sinkMode && !["h264", "hevc"].includes(codec)) {
    throw new Error(`GPU codec must be h264|hevc for the webcodecs sink, got: ${codec}`);
  }
  const outputScale = {
    from: [width, height],
    to: [outputWidth, outputHeight],
    mode: outputWidth * outputHeight > width * height
      ? "up"
      : outputWidth * outputHeight < width * height ? "down" : "none",
  };
  if (soft && !app.isReady()) app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("force-color-profile", "srgb");
  app.commandLine.appendSwitch("force-device-scale-factor", "1");
  const domLayerFlags = DOM_LAYER_SWITCHES.map(([name, value]) => {
    if (value === null) app.commandLine.appendSwitch(name);
    else app.commandLine.appendSwitch(name, value);
    return `--${name}${value === null ? "" : `=${value}`}`;
  });
  app.commandLine.appendSwitch("disable-background-timer-throttling");
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  appendExportDisabledFeatures(app.commandLine);
  app.on("window-all-closed", () => {});
  const readyStarted = performance.now();
  const readyPromise = app.isReady() ? Promise.resolve() : app.whenReady();
  const pageBuildStarted = performance.now();
  // 親（render-cut）と同じ project 内キャッシュを子も読む。backface を能力で緩和した版では、
  // 子の page build も同じ判定で DOM ランを組まないと eligibility 不一致で止まる。
  // キャッシュが無ければ null（従来どおり）。プローブのために Electron は起動しない。
  setProcessGpuCapabilities(await readCapabilityCache({
    projectRoot,
    launcher: { tier: 2, executable: process.execPath },
  }).catch(() => null));
  const builtPromise = loadAndBuildGpuPage({
    projectRoot,
    editPath: editPath ?? join(projectRoot, "edit.json"),
    fps,
    width,
    height,
    duration,
    forceDegraded: forceEligibility,
  });
  await readyPromise;
  recordTiming(
    "electron_ready",
    readyStarted,
    Number.isFinite(spawnStartMs) ? Date.now() - spawnStartMs : null,
  );
  // GPU 情報は page build / server / loadURL のクリティカルパスから外す。最終 run を組む時点までにだけ必要。
  const gpuInfoStarted = performance.now();
  let gpuDevices = null;
  const gpuDevicesPromise = collectGpuDevices(app).then((value) => {
    gpuDevices = value;
    recordTiming("gpu_info", gpuInfoStarted);
    return value;
  });
  // ページ構築（と eligibility）の失敗は、run.json を書く本体の catch より前に起きる。
  // 親（render-cut）が退避理由と原因を読めるよう、失敗をここで掴んで最小の run.json を残す。
  // フィールド名は本体の catch（status / error / eligibility）と揃える。
  const runPath = captureMode ? out : join(dirname(out), "run.json");
  let built = null;
  try {
    built = await builtPromise;
  } catch (error) {
    await mkdir(dirname(runPath), { recursive: true }).catch(() => {});
    await writeFile(runPath, `${JSON.stringify({
      status: "failed",
      error: describeError(error),
      eligibility: null,
      output_scale: outputScale,
    }, null, 2)}\n`).catch(() => {});
    throw error;
  }
  recordTiming("page_build", pageBuildStarted);
  if (!built.eligibility.eligible && !(forceEligibility && built.eligibility.summary?.unsupported === 0)) {
    throw new Error(`GPU eligibility failed: ${formatEligibilityFailures(built.eligibility)}`);
  }
  const serverStarted = performance.now();
  let server = null;
  const serverPromise = startStaticServer({
    pageHtml: built.html,
    overlaySheetHtml: built.overlaySheetHtml,
    projectRoot,
    captionFontPath: findCaptionFontPath(),
  }).then((value) => {
    server = value;
    recordTiming("server_start", serverStarted);
    return value;
  });
  const memoryBudget = resolveMemoryBudget({ soft, env: process.env, width, height });
  let fatalMemoryError = null;
  let lastDecoderSessions = null;
  let lastDecoder = null;
  let lastWarnings = [];
  const memoryWarnings = [];
  const memorySampler = createMemorySampler({
    budget: memoryBudget,
    sample: () => {
      const total = app.getAppMetrics().reduce((sum, metric) => sum + Number(metric.memory?.workingSetSize ?? 0) * 1024, 0);
      return total > 0 ? total : process.memoryUsage().rss;
    },
    onWarning: (bytes) => memoryWarnings.push(`RSS warning: ${bytes} bytes`),
    onHardStop: (bytes) => { fatalMemoryError = memoryHardStopError(bytes); },
  });
  const runtimeConfig = {
    reportFrameStart: process.platform === "linux",
    decoder: resolveDecoderOptions(process.env),
    frames,
    queueDepth,
    quality: encoding.quality,
    bitrate: encoding.bitrate,
    quantizer: encoding.quantizer,
    rateControl: encoding.rateControl,
    bitrateSource: encoding.bitrateSource,
    // 検証用フック（前票の AKARI_EXPORT_FORCE_FIXED_BITRATE と同じ流儀）。quantizer を強制的に使えなくする。
    ...(process.env.AKARI_GPU_FORCE_FIXED_BITRATE === "1" ? { forceFixedBitrate: true } : {}),
    codec,
    sink,
    outputWidth,
    outputHeight,
    soft,
    trapReadback,
    verifyFrames,
    dumpFrames: requestedDumpFrames,
    captureFrames: requestedCaptureFrames,
    previewEvery,
    previewWidth: PREVIEW_WIDTH,
    collectLuma: Boolean(collectLuma),
    domLayerFlags,
    ...(process.env.AKARI_GPU_CAPTION_MEASURE_FAULT
      ? { captionMeasureFault: process.env.AKARI_GPU_CAPTION_MEASURE_FAULT }
      : {}),
    ...(verifyFrames || captureMode || sinkMode || requestedDumpFrames.length > 0
      ? { verifyReadbackModule: await readFile(VERIFY_READBACK_PATH, "utf8") }
      : {}),
  };
  let windowRef = null;
  let chunkState = null;
  let readbackSink = null;
  let sinkFinished = null;
  let rendererFailure = null;
  let viewport = null;
  let previewFramesWritten = 0;
  const channels = [
    "gpu:config", "gpu:frame-start", "gpu:log", "gpu:checkpoint", "gpu:chunks-start", "gpu:chunk", "gpu:chunks-finish",
    "gpu:capture-frame",
    "gpu:dump-frame",
    "gpu:preview-frame",
    "gpu:sink-frame",
    "gpu:sink-finish",
  ];

  const register = (channel, handler) => ipcMain.handle(channel, handler);
  register("gpu:config", () => runtimeConfig);
  register("gpu:frame-start", async (event) => {
    if (runtimeConfig.reportFrameStart && event.senderFrame === windowRef?.webContents.mainFrame) {
      await new Promise((resolve) => process.stdout.write(`${LINUX_FRAME_START}\n`, resolve));
    }
  });
  register("gpu:log", (_event, message) => { (String(message).startsWith("WARN ") ? process.stderr : process.stdout).write(`[gpu-renderer] ${message}\n`); return true; });
  register("gpu:checkpoint", async (_event, value) => {
    if (fatalMemoryError) throw fatalMemoryError;
    const { decoderSessions, ...checkpoint } = value ?? {};
    if (decoderSessions) lastDecoderSessions = decoderSessions;
    if (value?.decoder) lastDecoder = value.decoder;
    if (Array.isArray(value?.warnings)) lastWarnings = value.warnings.slice(-50);
    recordRendererTimings(value?.timing);
    const running = {
      ...checkpoint,
      gpu: {
        ...value?.gpu,
        platform: process.platform,
        chromium: process.versions.chrome,
        devices: gpuDevices,
      },
      // RSS はデコーダセッション数に比例して伸びる（issue #28 / #52）。ランプの原因を後から
      // 突き合わせられるよう、memory と同じブロックに生存セッション数を残す
      memory: { ...memorySampler.snapshot(), decoderSessions: lastDecoderSessions },
      eligibility: built.eligibility,
      viewport,
      output_scale: outputScale,
    };
    // 最初のコマより前に失敗すると出力先の親ディレクトリがまだ無い。checkpoint 自体を
    // 落とさないよう、書く前に作る（成功経路の mux が作る場所と同じ）。
    await mkdir(dirname(runPath), { recursive: true });
    await writeFile(runPath, `${JSON.stringify(running, null, 2)}\n`);
    if (Number.isInteger(value?.framesCompleted)) {
      const total = captureMode ? requestedCaptureFrames.length : frames;
      process.stdout.write(`PROGRESS frame=${value.framesCompleted} total=${total}\n`);
    }
    return true;
  });
  register("gpu:chunks-start", async (_event, value) => {
    if (chunkState) throw new Error("chunk sink is already running");
    if ((value?.codec ?? "h264") !== codec) throw new Error(`renderer codec ${value?.codec} does not match main codec ${codec}`);
    await mkdir(dirname(out), { recursive: true });
    const writer = await createIncrementalMp4Writer({
      outputPath: out, width: outputWidth, height: outputHeight, fps, frames, codec,
    });
    chunkState = { writer };
    return true;
  });
  register("gpu:chunk", async (_event, value) => {
    if (!chunkState) throw new Error("chunk sink is not running");
    if (value?.description?.length > 0) chunkState.writer.setDecoderConfig(value.description, codec);
    return chunkState.writer.write(value);
  });
  register("gpu:chunks-finish", async (_event, value) => {
    if (!chunkState) throw new Error("chunk sink is not running");
    const state = chunkState;
    recordRendererTimings(value?.timing);
    const muxStarted = performance.now();
    const mux = await state.writer.finish({ encoderFrames: value?.encoderFinish?.frames });
    recordTiming("mux_finish", muxStarted);
    if (mux.samples !== frames || !(mux.bytes > 0)) {
      throw new Error(`GPU mux accounting failed: samples=${mux.samples} bytes=${mux.bytes}`);
    }
    chunkState = null;
    return mux;
  });
  register("gpu:capture-frame", async (_event, value) => {
    if (!captureMode) throw new Error("GPU capture frame received during export");
    const frameNumber = Number(value?.frameNumber);
    if (!requestedCaptureFrames.includes(frameNumber)) {
      throw new Error(`unexpected GPU capture frame: ${value?.frameNumber}`);
    }
    const rgba = Buffer.from(value.rgba);
    const outputPath = join(captureOutputDirectory, `frame-${frameNumber}.png`);
    await mkdir(captureOutputDirectory, { recursive: true });
    await writeFile(outputPath, encodeRgbaPng(rgba, width, height));
    return { frameNumber, path: outputPath, bytes: rgba.length };
  });
  const writePreviewFrame = async (value) => {
    const frameNumber = Number(value?.frameNumber);
    if (!Number.isInteger(frameNumber) || frameNumber < 0 || frameNumber >= frames) {
      throw new Error(`unexpected GPU preview frame: ${value?.frameNumber}`);
    }
    const jpeg = Buffer.from(value?.jpeg?.buffer ?? value?.jpeg ?? []);
    const outputPath = join(resolvedPreviewDirectory, `${frameNumber}.jpg`);
    await mkdir(resolvedPreviewDirectory, { recursive: true });
    await writeFile(outputPath, jpeg);
    previewFramesWritten += 1;
    process.stdout.write(`PROGRESS preview=${frameNumber} path=${outputPath}\n`);
    return { frameNumber, path: outputPath, bytes: jpeg.length };
  };
  register("gpu:preview-frame", async (_event, value) => writePreviewFrame(value));
  register("gpu:dump-frame", async (_event, value) => {
    if (value?.kind === "preview") return writePreviewFrame(value);
    const frameNumber = Number(value?.frameNumber);
    if (!requestedDumpFrames.includes(frameNumber)) {
      throw new Error(`unexpected GPU dump frame: ${value?.frameNumber}`);
    }
    const rgba = Buffer.from(value.rgba);
    const outputPath = gpuRawFramePath(out, frameNumber);
    await mkdir(dirname(outputPath), { recursive: true });
    // Raw bytes are top-to-bottom rows, with RGBA channel order and 8 bits per channel.
    await writeFile(outputPath, rgba);
    return { frameNumber, path: outputPath, bytes: rgba.length };
  });
  // 読み戻し出口: page-runtime が verify-readback.js の readbackCanvasFrame で取った
  // RGBA8（top-down）を 1 コマずつ受ける。戻るまでが backpressure。
  register("gpu:sink-frame", async (_event, value) => {
    if (!sinkMode) throw new Error("readback sink is not configured for this export");
    if (!readbackSink) throw new Error("readback sink is not running");
    const frameNumber = Number(value?.frameNumber);
    if (!Number.isInteger(frameNumber) || frameNumber < 0 || frameNumber >= frames) {
      throw new Error(`unexpected readback sink frame: ${value?.frameNumber}`);
    }
    return readbackSink.write(Buffer.from(value.rgba), frameNumber);
  });
  register("gpu:sink-finish", async (_event, value) => {
    if (!sinkMode) throw new Error("readback sink is not configured for this export");
    if (!readbackSink) throw new Error("readback sink is not running");
    recordRendererTimings(value?.timing);
    const finishStarted = performance.now();
    sinkFinished = await readbackSink.finish({ readbackMs: Array.isArray(value?.readbackMs) ? value.readbackMs : [] });
    readbackSink = null;
    recordTiming("sink_finish", finishStarted);
    return sinkFinished;
  });

  try {
    const windowStarted = performance.now();
    windowRef = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      webPreferences: {
        backgroundThrottling: false,
        preload: join(SOURCE_DIRECTORY, "preload.mjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    windowRef.webContents.on("render-process-gone", (_event, details) => {
      rendererFailure = new Error(`GPU renderer process gone: ${details.reason}`);
    });
    recordTiming("window_create", windowStarted);
    await serverPromise;
    // DOM 層を使うページだけ、同じ BrowserWindow で 512x512 の能力プローブを 1 回描く。
    // 既定の mp4 経路（DOM 層なし）では走らせず、時間もバイト列も変えない。
    let domProbe = null;
    if (Number(built.manifest?.domRunCount ?? 0) > 0) {
      const capabilityStarted = performance.now();
      try {
        const probed = await runDomCapabilityProbe({ window: windowRef });
        runtimeConfig.domCapabilities = probed.capabilities;
        // receipt には capabilities だけを出し、画素の実測値（coverage / face）は run.json に残す。
        domProbe = probed.measurements;
      } catch (error) {
        // プローブ自体が失敗したら「属性は未知 = 使えない」に倒す（auto は OSR へ）。
        runtimeConfig.domCapabilities = {
          drawElementImage: false,
          layoutAttribute: null,
          backfaceHidden: false,
          video: false,
          requestPaint: false,
          settlePolicy: "sync-layout",
          chromium: process.versions.chrome,
          electron: process.versions.electron,
          probeMs: 0,
          error: String(error?.message ?? error).split("\n")[0].slice(0, 300),
        };
      }
      recordTiming("dom_capability_probe", capabilityStarted);
    }
    const loadUrlStarted = performance.now();
    await windowRef.loadURL(server.url);
    recordTiming("load_url", loadUrlStarted);
    if (rendererFailure) throw rendererFailure;
    // Windows clamps a BrowserWindow to the physical display, so an output larger than the screen
    // (issue #40 §1: 3840x2160 on a 1920x1080 display) resolves vw / vh against the clamped
    // window. Measure the page viewport, pin it to the output size with device emulation when it
    // differs, and fail closed when the page still disagrees with the requested output.
    const viewportStarted = performance.now();
    viewport = await settleWindowViewport(windowRef.webContents, { width, height });
    recordTiming("viewport_settle", viewportStarted);
    if (rendererFailure) throw rendererFailure;
    if (sinkMode) {
      const sinkStarted = performance.now();
      readbackSink = await startReadbackSink({
        codec,
        command: readbackFfmpegCommand ?? process.env.FFMPEG ?? process.env.AKARI_FFMPEG_BIN ?? "ffmpeg",
        outputPath: out,
        width,
        height,
        outputWidth,
        outputHeight,
        fps,
        quality: encoding.quality,
        encoder,
        queueDepth,
      });
      recordTiming("sink_start", sinkStarted);
    }
    const result = await executeWithTimeout(
      windowRef.webContents.executeJavaScript("window.__akariGpuRun()"),
      processTimeoutMs,
      `GPU renderer exceeded ${processTimeoutMs}ms`,
    );
    recordRendererTimings(result?.timing);
    if (rendererFailure) throw rendererFailure;
    // 通常は page が gpu:sink-finish を呼んでいる。呼ばれていなければここで閉じる。
    if (sinkMode && readbackSink) {
      sinkFinished = await readbackSink.finish({ readbackMs: Array.isArray(result?.sink?.readbackMs) ? result.sink.readbackMs : [] });
      readbackSink = null;
    }
    const destroyStarted = performance.now();
    await destroyWindow(windowRef);
    recordTiming("window_destroy", destroyStarted);
    const afterWindowDestroy = performance.now();
    windowRef = null;
    await gpuDevicesPromise;
    const memory = memorySampler.stop("afterDestroy");
    const run = {
      version: 1,
      ...result,
      mode: soft ? "soft" : "gpu",
      width,
      height,
      output_scale: outputScale,
      codec,
      ...(sinkMode ? { sink: sinkFinished ?? result?.sink ?? null } : {}),
      fps,
      duration,
      gpu: {
        ...result?.gpu,
        platform: process.platform,
        chromium: process.versions.chrome,
        electron: process.versions.electron,
        ...(domProbe ? { domProbe } : {}),
        devices: gpuDevices,
      },
      preview: {
        mode: previewMode,
        frames: previewFramesWritten,
        ...(previewDisabledReason || result?.gpu?.previewDisabledReason
          ? { disabledReason: previewDisabledReason ?? result.gpu.previewDisabledReason }
          : {}),
      },
      memory: { ...memory, warnings: memoryWarnings, decoderSessions: lastDecoderSessions },
      decoder: result?.decoder ?? lastDecoder ?? { stallMs: runtimeConfig.decoder.stallMs, recoveryAttempts: runtimeConfig.decoder.recoveryAttempts, tickTimeoutMs: runtimeConfig.decoder.tickTimeoutMs, recoveries: 0, recoveryFailures: 0 },
      eligibility: built.eligibility,
      viewport,
      ffprobe: null,
      luma: result?.luma ?? null,
      timing: { ...timing },
    };
    const runJsonStarted = performance.now();
    await writeFile(runPath, `${JSON.stringify(run, null, 2)}\n`);
    recordTiming("child_run_json", runJsonStarted);
    recordTiming("window_destroy_to_exit", afterWindowDestroy);
    run.timing = { ...timing };
    await writeFile(runPath, `${JSON.stringify(run, null, 2)}\n`);
    return run;
  } catch (error) {
    gpuDevices = await gpuDevicesPromise.catch(() => null);
    const reasonCode = gpuFailureReasonCode(error, { eligibility: built?.eligibility ?? null });
    const captionMeasureDiffs = extractCaptionMeasureDiffs(error);
    // page-runtime の waitForThreeReady が添えた 3D 初期化エラー本文を、失敗の run.json の
    // 追加フィールド threeError に残し、記録と再 throw する error からは marker を外す。
    const threeError = extractThreeError(error);
    // page-runtime の unsupported throw が添えた renderer / encoder_support（プロパティ、または message 末尾の marker）を
    // 失敗の run.json に残し、記録と再 throw する error からは marker を外す。
    const gpuDiagnostics = extractGpuDiagnostics(error);
    if (error instanceof Error) {
      error.message = stripThreeErrorMarker(stripGpuDiagnosticsMarker(error.message));
      if (typeof error.stack === "string") {
        error.stack = stripThreeErrorMarker(stripGpuDiagnosticsMarker(error.stack));
      }
    }
    const failed = {
      version: 1,
      status: "failed",
      error: stripThreeErrorMarker(stripGpuDiagnosticsMarker(describeError(error))),
      codec,
      ...(reasonCode ? { reasonCode, warnings: [`${reasonCode}: GPU export failed closed`] } : {}),
      ...(threeError ? { threeError } : {}),
      decoder: lastDecoder ?? { stallMs: runtimeConfig.decoder.stallMs, recoveryAttempts: runtimeConfig.decoder.recoveryAttempts, tickTimeoutMs: runtimeConfig.decoder.tickTimeoutMs, recoveries: 0, recoveryFailures: 0 },
      framesRequested: frames,
      gpu: {
        platform: process.platform,
        chromium: process.versions.chrome,
        electron: process.versions.electron,
        renderer: gpuDiagnostics?.renderer ?? null,
        encoder_support: gpuDiagnostics?.encoder_support ?? null,
        devices: gpuDevices,
        ...(captionMeasureDiffs ? { captionMeasureDiffs } : {}),
      },
      preview: {
        mode: previewMode,
        frames: previewFramesWritten,
        ...(previewDisabledReason ? { disabledReason: previewDisabledReason } : {}),
      },
      memory: { ...memorySampler.stop("failed"), decoderSessions: lastDecoderSessions },
      eligibility: built?.eligibility ?? null,
      viewport: viewport ?? error?.viewport ?? null,
      output_scale: outputScale,
    };
    failed.warnings = [...mergeRecentWarnings(lastWarnings, recentWarningsFromError(error)),
      ...(failed.warnings ?? [])].slice(-50);
    await writeFile(runPath, `${JSON.stringify(failed, null, 2)}\n`).catch(() => {});
    throw error;
  } finally {
    for (const channel of channels) ipcMain.removeHandler(channel);
    if (chunkState) {
      await chunkState.writer.abort().catch(() => {});
      chunkState = null;
    }
    if (readbackSink) {
      await readbackSink.abort(new Error("GPU export finished before the readback sink closed")).catch(() => {});
      readbackSink = null;
    }
    if (windowRef && !windowRef.isDestroyed()) await destroyWindow(windowRef);
    await server?.close().catch(() => {});
  }
}

export function gpuFailureReasonCode(error, { eligibility = null, platform = process.platform } = {}) {
  const message = describeError(error);
  if (message.includes(HEVC_UNSUPPORTED_REASON)) return HEVC_UNSUPPORTED_REASON;
  if (platform === "linux" && isH264HardwareEncoderUnsupported(message)) return H264_ENCODER_UNSUPPORTED_REASON;
  // RSS hard stop は「この機械では GPU 経路が通らない」であって編集の不備ではないので、
  // auto なら OSR で完走させる（issue #52）
  if (message.includes(MEMORY_HARD_STOP_MARKER)) return MEMORY_HARD_STOP_REASON;
  // DOM 層の属性がどちらも効かない版。auto は OSR で完走させる（fail-closed）。
  if (message.includes(DOM_LAYER_UNAVAILABLE_REASON)) return DOM_LAYER_UNAVAILABLE_REASON;
  if (message.includes(CAPTION_MEASURE_UNSTABLE_REASON)) return CAPTION_MEASURE_UNSTABLE_REASON;
  // script / canvas / srcdoc は分岐点では全体 OSR だった。DOM 層（dom / dom-isolated）で
  // 実行時に落ちたときも auto は OSR で完走させる（E7。明示 --engine gpu は失敗のまま）。
  const runtimeDom = (eligibility?.entries ?? []).some((entry) =>
    entry?.classification === "dom" || entry?.classification === "dom-isolated");
  return runtimeDom ? DOM_FRAGMENT_RUNTIME_REASON : null;
}

function recentWarningsFromError(error) {
  const block = String(error?.message ?? "").split("\nrecent warnings:\n")[1];
  return block ? block.split("\n- ").map((line) => line.replace(/^- /u, "")).slice(-50) : [];
}

function mergeRecentWarnings(previous, recent) {
  let overlap = Math.min(previous.length, recent.length);
  while (overlap > 0 && !previous.slice(-overlap).every((value, index) => value === recent[index])) overlap -= 1;
  return [...previous, ...recent.slice(overlap)].slice(-50);
}

export function normalizeCodecVerification(verification, codec = "h264") {
  if (codec === "h264" || codec === "png") return verification;
  if (codec !== "hevc" && codec !== "prores422") {
    throw new Error(`GPU codec must be h264|hevc|prores422|png, got: ${codec}`);
  }
  const video = verification?.measured?.streams?.find((stream) => stream.codec_type === "video");
  const expectedCodec = codec === "prores422" ? "prores" : "hevc";
  const checks = { ...(verification?.checks ?? {}), codec: video?.codec_name === expectedCodec };
  return { ...verification, checks, matched: Object.values(checks).every(Boolean) };
}

export function extractCaptionMeasureDiffs(error) {
  if (error?.captionMeasureDiffs && typeof error.captionMeasureDiffs === "object") {
    return error.captionMeasureDiffs;
  }
  const message = describeError(error);
  const start = message.indexOf(CAPTION_MEASURE_DIFF_MARKER);
  if (start < 0) return null;
  const encoded = message.slice(start + CAPTION_MEASURE_DIFF_MARKER.length).split(/\s/u, 1)[0];
  try { return JSON.parse(decodeURIComponent(encoded)); }
  catch { return null; }
}

// page-runtime の THREE_ERROR_MARKER 行から 3D 初期化エラー（overlayId / name / message）を復元する。
export function extractThreeError(error) {
  if (error?.threeError && typeof error.threeError === "object") return error.threeError;
  const message = describeError(error);
  const start = message.indexOf(THREE_ERROR_MARKER);
  if (start < 0) return null;
  const encoded = message.slice(start + THREE_ERROR_MARKER.length).split(/\s/u, 1)[0];
  try {
    const parsed = JSON.parse(decodeURIComponent(encoded));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch { return null; }
}

// 失敗の run.json / 再 throw する error から内部 marker を落とす（本文は threeError に残る）。
export function stripThreeErrorMarker(text) {
  const source = String(text);
  const start = source.indexOf(THREE_ERROR_MARKER);
  if (start < 0) return text;
  const lineStart = start > 0 && source[start - 1] === "\n" ? start - 1 : start;
  const lineEnd = source.indexOf("\n", start);
  const before = source.slice(0, lineStart);
  if (lineEnd < 0) return before;
  const after = source.slice(lineEnd + 1);
  return before && after ? `${before}\n${after}` : `${before}${after}`;
}

/**
 * Viewport pinning for outputs larger than the physical display (issue #40 §1).
 *
 * The pure helpers below take plain numbers so they can be unit-tested without Electron:
 * - `viewportMatches` compares the measured page viewport with the requested output.
 * - `deviceEmulationParameters` builds the `webContents.enableDeviceEmulation` argument.
 * - `planViewport` decides whether emulation is needed.
 * - `verifyViewport` builds the run.json / receipt `viewport` record and throws (fail closed)
 *   when the page still does not match the requested output.
 */
export function planViewport({ requested, measured }) {
  return viewportMatches(requested, measured)
    ? { emulate: false, parameters: null }
    : { emulate: true, parameters: deviceEmulationParameters(requested) };
}

export function viewportRecord({ requested, measured, emulated, display }) {
  return {
    requested: { width: Number(requested?.width), height: Number(requested?.height) },
    measured: { width: Number(measured?.width), height: Number(measured?.height) },
    emulated: Boolean(emulated),
    display: { width: Number(display?.width), height: Number(display?.height) },
  };
}

export function verifyViewport({ requested, measured, emulated = false, display = {} }) {
  const record = viewportRecord({ requested, measured, emulated, display });
  if (viewportMatches(requested, measured)) return record;
  const error = new Error(
    `GPU viewport mismatch${emulated ? " after device emulation" : ""}: `
    + `requested ${record.requested.width}x${record.requested.height} (devicePixelRatio 1), `
    + `measured ${record.measured.width}x${record.measured.height} `
    + `(devicePixelRatio ${Number(measured?.devicePixelRatio ?? 1)}), `
    + `primary display ${record.display.width}x${record.display.height}; `
    + "vw / vh in the DOM layer would resolve against the wrong size, so the export fails closed",
  );
  error.viewport = record;
  throw error;
}

async function settleWindowViewport(webContents, requested) {
  const display = electron.screen.getPrimaryDisplay().size;
  let measured = await measurePageViewport(webContents);
  const plan = planViewport({ requested, measured });
  if (plan.emulate) {
    webContents.enableDeviceEmulation(plan.parameters);
    measured = await measurePageViewport(webContents, { expected: requested, timeoutMs: VIEWPORT_SETTLE_TIMEOUT_MS });
  }
  return verifyViewport({ requested, measured, emulated: plan.emulate, display });
}

export function gpuRawFramePath(out, frameNumber) {
  return join(dirname(out), "raw", `frame-${frameNumber}.rgba`);
}

export function parseElectronArguments(argv) {
  const options = {
    projectRoot: null,
    editPath: null,
    out: null,
    fps: 30,
    width: 1920,
    height: 1080,
    outputWidth: null,
    outputHeight: null,
    duration: null,
    frames: null,
    queueDepth: 4,
    quality: "high",
    bitrate: undefined,
    quantizer: undefined,
    encoder: "auto",
    codec: "h264",
    sink: "webcodecs",
    readbackFfmpegCommand: null,
    soft: false,
    forceEligibility: false,
    trapReadback: false,
    verifyFrames: false,
    dumpFrames: [],
    captureFrames: null,
    captureOutputDirectory: null,
    preview: "auto",
    previewOutputDirectory: null,
    collectLuma: true,
    progressTiming: false,
    spawnStartMs: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--render") options.projectRoot = required(argv, ++index, "--render");
    else if (argument === "--edit") options.editPath = required(argv, ++index, "--edit");
    else if (argument === "--out") options.out = required(argv, ++index, "--out");
    else if (argument === "--fps") options.fps = positiveNumber(required(argv, ++index, "--fps"), "--fps");
    else if (argument === "--width") options.width = positiveInteger(required(argv, ++index, "--width"), "--width");
    else if (argument === "--height") options.height = positiveInteger(required(argv, ++index, "--height"), "--height");
    else if (argument === "--output-width") options.outputWidth = positiveInteger(required(argv, ++index, "--output-width"), "--output-width");
    else if (argument === "--output-height") options.outputHeight = positiveInteger(required(argv, ++index, "--output-height"), "--output-height");
    else if (argument === "--duration") options.duration = positiveNumber(required(argv, ++index, "--duration"), "--duration");
    else if (argument === "--frames") options.frames = positiveInteger(required(argv, ++index, "--frames"), "--frames");
    else if (argument === "--queue-depth") options.queueDepth = positiveInteger(required(argv, ++index, "--queue-depth"), "--queue-depth");
    else if (argument === "--quality") options.quality = required(argv, ++index, "--quality");
    else if (argument === "--bitrate") options.bitrate = positiveInteger(required(argv, ++index, "--bitrate"), "--bitrate");
    else if (argument === "--quantizer") options.quantizer = quantizerInteger(required(argv, ++index, "--quantizer"), "--quantizer");
    else if (argument === "--encoder") options.encoder = required(argv, ++index, "--encoder");
    else if (argument === "--codec") options.codec = codecValue(required(argv, ++index, "--codec"));
    else if (argument === "--sink") {
      const value = required(argv, ++index, "--sink");
      if (value !== "webcodecs" && value !== "readback") throw new Error('--sink must be webcodecs|readback');
      options.sink = value;
    }
    else if (argument === "--ffmpeg") options.readbackFfmpegCommand = required(argv, ++index, "--ffmpeg");
    else if (argument === "--soft") options.soft = true;
    else if (argument === "--force-eligibility") options.forceEligibility = true;
    else if (argument === "--trap-readback") options.trapReadback = true;
    else if (argument === "--verify-frames") options.verifyFrames = true;
    else if (argument === "--dump-frames") options.dumpFrames = parseFrameList(required(argv, ++index, "--dump-frames"), "--dump-frames");
    else if (argument === "--capture-frames") options.captureFrames = parseFrameList(required(argv, ++index, "--capture-frames"));
    else if (argument === "--capture-output-dir") options.captureOutputDirectory = required(argv, ++index, "--capture-output-dir");
    else if (argument === "--preview") {
      const value = required(argv, ++index, "--preview");
      if (value !== "auto" && value !== "off") throw new Error('--preview must be auto|off');
      options.preview = value;
    }
    else if (argument === "--preview-dir") options.previewOutputDirectory = required(argv, ++index, "--preview-dir");
    else if (argument === "--no-luma") options.collectLuma = false;
    else if (argument === "--progress-timing") options.progressTiming = true;
    else if (argument === "--spawn-start-ms") options.spawnStartMs = positiveNumber(required(argv, ++index, "--spawn-start-ms"), "--spawn-start-ms");
  }
  if (!options.projectRoot || !options.out) throw new Error("--render and --out are required");
  options.outputWidth ??= options.width;
  options.outputHeight ??= options.height;
  if (options.duration === null && options.frames !== null) options.duration = options.frames / options.fps;
  if (options.frames === null && options.duration !== null) options.frames = Math.round(options.duration * options.fps);
  if (options.trapReadback && (options.verifyFrames || options.dumpFrames.length > 0)) {
    throw new Error("--trap-readback cannot be combined with --verify-frames or --dump-frames");
  }
  if (options.captureFrames !== null && (options.captureFrames.length === 0 || !options.captureOutputDirectory)) {
    throw new Error("--capture-frames requires at least one frame and --capture-output-dir");
  }
  if (options.sink === "readback") {
    if (!isReadbackSinkCodec(options.codec)) {
      throw new Error(`--sink readback supports --codec prores422|png, got: ${options.codec}`);
    }
    if (options.trapReadback) throw new Error("--trap-readback cannot be combined with --sink readback");
    if (options.captureFrames !== null) throw new Error("--sink readback cannot be combined with --capture-frames");
  } else if (!["h264", "hevc"].includes(options.codec)) {
    throw new Error(`--codec ${options.codec} requires --sink readback`);
  }
  return options;
}

function formatEligibilityFailures(eligibility) {
  return eligibility.entries.filter((entry) => ["degraded", "unsupported"].includes(entry.classification))
    .map((entry) => `${entry.kind}:${entry.id}:${entry.reason}`).join("; ");
}

function findCaptionFontPath() {
  return [
    resolve(process.resourcesPath ?? "", "assets", "font", "noto-sans-jp", "NotoSansJP-Variable.ttf"),
    resolve(SOURCE_DIRECTORY, "../../../assets/font/noto-sans-jp/NotoSansJP-Variable.ttf"),
  ].find(existsSync) ?? null;
}

async function destroyWindow(windowRef) {
  if (!windowRef || windowRef.isDestroyed()) return;
  windowRef.webContents.destroy();
  windowRef.destroy();
  await new Promise((resolvePromise) => setTimeout(resolvePromise, 0));
}

function executeWithTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function required(argv, index, option) {
  if (index >= argv.length) throw new Error(`${option} requires a value`);
  return argv[index];
}
function positiveNumber(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} requires a positive number`);
  return number;
}
function positiveInteger(value, label) {
  const number = positiveNumber(value, label);
  if (!Number.isInteger(number)) throw new Error(`${label} requires an integer`);
  return number;
}
function quantizerInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 51) {
    throw new Error(`${label} must be an integer between 0 and 51`);
  }
  return number;
}
function codecValue(value) {
  if (!["h264", "hevc", "prores422", "png"].includes(value)) {
    throw new Error(`--codec must be h264|hevc|prores422|png, got: ${value}`);
  }
  return value;
}

function parseFrameList(value, label = "--capture-frames") {
  if (value === "") return [];
  return [...new Set(value.split(",").map((entry) => {
    const frame = Number(entry);
    if (!Number.isInteger(frame) || frame < 0) {
      throw new Error(`${label} requires non-negative integers, got: ${entry}`);
    }
    return frame;
  }))].sort((left, right) => left - right);
}

function normalizeOptionalFrameList(frameNumbers, totalFrames, label) {
  if (!Array.isArray(frameNumbers) || frameNumbers.length === 0) return [];
  return [...new Set(frameNumbers.map((frame) => {
    if (!Number.isInteger(frame) || frame < 0 || frame >= totalFrames) {
      throw new Error(`${label} frame ${frame} is outside 0..${totalFrames - 1}`);
    }
    return frame;
  }))].sort((left, right) => left - right);
}

function normalizeCaptureFrames(frameNumbers, totalFrames) {
  if (!Array.isArray(frameNumbers) || frameNumbers.length === 0) {
    throw new Error("GPU capture requires at least one frame number");
  }
  return [...new Set(frameNumbers.map((frame) => {
    if (!Number.isInteger(frame) || frame < 0 || frame >= totalFrames) {
      throw new Error(`GPU capture frame ${frame} is outside 0..${totalFrames - 1}`);
    }
    return frame;
  }))].sort((left, right) => left - right);
}

async function runCli() {
  let code = 0;
  try { await runGpuExport(parseElectronArguments(process.argv.slice(2))); }
  catch (error) { code = 1; process.stderr.write(`${describeError(error)}\n`); }
  finally {
    // app.exit() に入ったあと Chromium の終了処理が待ち続けることがある。
    // 親が書き出し結果を確定できるよう、その前に code を報告する。
    // 親はこの行を受け取ってから終了の猶予を数える。
    process.stdout.write(`PROGRESS exit code=${code}\n`);
    app.exit(code);
  }
}

const modulePath = realpathSync(fileURLToPath(import.meta.url));
const invoked = process.argv.slice(1).some((argument) => {
  try { return realpathSync(argument) === modulePath; }
  catch { return false; }
});
if (invoked) void runCli();
else if (process.argv.slice(1).some((argument) => argument.endsWith("electron-main.mjs"))) {
  process.stderr.write("GPU Electron main の直接起動を判定できませんでした\n");
  app.exit(2);
}
