import { spawn } from "node:child_process";
import { t } from "../../i18n/index.mjs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

import { BAKED_ALPHA_INTAKE_REASON } from "../../media-bin/src/alpha-intake.mjs";
import { resolveFfmpeg, resolveFfprobe } from "../../media-bin/src/index.mjs";
import { summarizeGpuAdapters } from "../../osr-export/src/gpu-adapters.mjs";
import { normalizeGpuPreferenceRecord } from "../../osr-export/src/gpu-preference.mjs";
import { MEMORY_HARD_STOP_REASON } from "../../osr-export/src/memory.mjs";
import { exportPcmAudio, muxSourceAudio, publishRunArtifacts, removeExportWorkDirectory, warnExport } from "../../osr-export/src/index.mjs";
import { verifyPngSequence } from "../../osr-export/src/ffprobe.mjs";
import { COLOR_ARGS, H264_COLOR_TAG_BSF, HEVC_COLOR_TAG_BSF } from "../../render-cut/src/encode-preset.mjs";
import { resolveGpuEncoding } from "./bitrate.mjs";
import { CAPTION_MEASURE_UNSTABLE_REASON, DOM_FRAGMENT_RUNTIME_REASON } from "./eligibility.mjs";
import { describeHardwareEncoderFailure, firstLine, H264_ENCODER_UNSUPPORTED_REASON, HARDWARE_ENCODER_UNSUPPORTED_MARKER, isH264HardwareEncoderUnsupported } from "./gpu-diagnostics.mjs";
import { isReadbackSinkCodec } from "./readback-sink.mjs";
import { buildGpuReceipt } from "./receipt.mjs";
import { buildGpuElectronArguments, buildGpuOutputArguments, launchGpuExport, resolveGpuLauncher } from "./runner.mjs";
import { writeCapabilityCache } from "./capability-cache.mjs";
import { DOM_LAYER_UNAVAILABLE_REASON } from "./dom-capability-probe.js";
import {
  prepareOutputSafety,
  resolveOutputDestination,
  writePngOutputReceipt,
  writeProjectDiagnostic,
} from "../../osr-export/src/output-safety.mjs";

export const HEVC_UNSUPPORTED_REASON = "hevc-unsupported";
// auto のとき OSR へ切り替えて完走させる失敗理由。memory-hard-stop は「この機械では
// GPU 経路の RSS が予算を超える」であって編集の不備ではない（issue #52）
export const FALLBACK_REASONS = Object.freeze([
  CAPTION_MEASURE_UNSTABLE_REASON,
  HEVC_UNSUPPORTED_REASON,
  H264_ENCODER_UNSUPPORTED_REASON,
  MEMORY_HARD_STOP_REASON,
  // 能力プローブで DOM 層の属性が効かないと分かった版（fail-closed）。
  DOM_LAYER_UNAVAILABLE_REASON,
  // 分岐点では全体 OSR だった断片（script / canvas / srcdoc）の実行時失敗（E7）。
  DOM_FRAGMENT_RUNTIME_REASON,
  // ベイク部品のアルファ取り込み失敗。部品が欠けた成功にせず、auto は元の edit の全体 OSR へ。
  BAKED_ALPHA_INTAKE_REASON,
]);

export function gpuRuntimeFallbackReason(error, fallbackReasons = FALLBACK_REASONS) {
  const reasonCode = typeof error?.reasonCode === "string" ? error.reasonCode : null;
  if (reasonCode && fallbackReasons.includes(reasonCode)) return reasonCode;
  const message = typeof error?.message === "string" ? error.message : "";
  if (message.includes(BAKED_ALPHA_INTAKE_REASON) && fallbackReasons.includes(BAKED_ALPHA_INTAKE_REASON)) {
    return BAKED_ALPHA_INTAKE_REASON;
  }
  return null;
}

// 書き出し・capture で層を抜いてよい場合は無い（抜いてよいのはプレビューだけ）。子の page-runtime は
// 層の準備失敗をその場で失敗にするが、run.json に skippedLayers が残っていれば（ランタイムの取りこぼし）
// completed でも成果物として受け取らない。層を抜いた MP4 が「成功」になるのを親でも塞ぐ二重の門。
export function assertNoSkippedLayers(run) {
  const skipped = Number(run?.frameEngineMetrics?.skippedLayers ?? 0);
  if (skipped > 0 || !Number.isFinite(skipped)) {
    throw new Error(t("render.gpu.error.skippedLayers", { count: run.frameEngineMetrics.skippedLayers }));
  }
}

export async function exportWithGpu({
  projectRoot,
  out: requestedOutput,
  audioSourcePath = null,
  fps,
  width,
  height,
  outputWidth = width,
  outputHeight = height,
  duration,
  frames = Math.round(duration * fps),
  soft = false,
  queueDepth = 4,
  quality = "high",
  bitrate = undefined,
  quantizer = undefined,
  codec = "h264",
  // 出口。webcodecs（既定・mp4 の WebCodecs 経路）| readback（prores422 / png 専用）
  sink = "webcodecs",
  // readback sink の ffmpeg 引数（prores422）に使う。OSR と同じ解決規則。
  encoder = "auto",
  trapReadback = false,
  verifyFrames = false,
  dumpFrames = [],
  preview = "auto",
  previewOutputDirectory = null,
  collectLuma = true,
  progress = false,
  // Windows のアプリ別 GPU 設定の一時上書き方針（auto | off | force）。undefined なら env AKARI_EXPORT_GPU_PREFERENCE → 保存済み許可 → off。
  gpuPreference = undefined,
  eligibility,
  // 相対 `<script src>` の取り込み実績（render-cut の collectRenderInputs が数える）。
  // page-runtime は触らず、receipt の gpu.domLayer.isolated にだけ足す。
  inlinedScripts = null,
  force = false,
  ffmpegCommand = null,
  ffprobeCommand = null,
  env = process.env,
  io = console,
  launcher: suppliedLauncher = null,
  launcherResolver = resolveGpuLauncher,
  launcherRunner = (launcher, options) => launchGpuExportWithOutputSize(launcher, options, { env }),
  audioMuxer = muxSourceAudio,
  videoTagger = tagVideoOnly,
  finalVerifier = verifyFinalVideoWithDecode,
  declaredInputs,
} = {}) {
  if (eligibility?.eligible !== true && !(force && eligibility?.summary?.unsupported === 0)) {
    throw new Error(`GPU eligibility failed: ${formatEligibilityFailures(eligibility)}`);
  }
  if (sink !== "webcodecs" && sink !== "readback") {
    throw new Error(`GPU sink must be webcodecs|readback, got: ${sink}`);
  }
  const sinkMode = sink === "readback";
  // 既定経路（webcodecs）に読み戻しを混ぜない。readback sink は prores422 / png だけを受ける。
  if (sinkMode && !isReadbackSinkCodec(codec)) {
    throw new Error(`readback sink supports prores422|png only, got: ${codec}`);
  }
  if (!sinkMode && !["h264", "hevc"].includes(codec)) {
    throw new Error(`GPU codec must be h264|hevc for the webcodecs sink, got: ${codec}`);
  }
  if (sinkMode && trapReadback) throw new Error("--trap-readback cannot be combined with the readback sink");
  const encoding = sinkMode
    ? { quality, bitrate: null, quantizer: null }
    : resolveGpuEncoding({
        quality,
        bitrate: bitrate ?? env.AKARI_GPU_BITRATE,
        width: outputWidth,
        height: outputHeight,
        codec,
        quantizer,
      });
  const launcher = suppliedLauncher ?? await launcherResolver({ env });
  if (launcher?.tier === 3) throw new Error(`GPU export unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  const out = resolveOutputDestination(requestedOutput);
  const { checkOutput, checkRunArtifacts, writeDiagnostic } = await prepareOutputSafety({
    projectRoot, declaredInputs, env, out, pngOutput: codec === "png", audioSourcePath,
    rawNames: (dumpFrames ?? []).filter((frame) => Number.isInteger(frame) && frame >= 0 && frame < frames)
      .map((frame) => `frame-${frame}.rgba`),
  });
  await mkdir(dirname(out), { recursive: true });
  const workDirectory = await mkdtemp(join(dirname(out), ".akari-gpu-export-"));
  const videoOnlyPath = sinkMode
    ? codec === "png" ? join(workDirectory, "frames") : join(workDirectory, "video.mov")
    : join(workDirectory, "video.mp4");
  // 子は run.json（と --dump-frames の raw/）を `dirname(videoOnlyPath)` = 一時置き場に書く。
  // 親はそこで読み書きし、成否に関わらず片付けの前に以前と同じ出力先の隣（`dirname(out)/run.json`・
  // `dirname(out)/raw/`）へ移す（CI と利用者が `--out <dir>/composite.mp4` のあと `<dir>/run.json` を読む）。
  const runPath = join(workDirectory, "run.json");
  try {
    const launched = await launcherRunner(launcher, {
      projectRoot,
      out: videoOnlyPath,
      fps,
      width,
      height,
      outputWidth,
      outputHeight,
      duration,
      frames,
      soft,
      queueDepth,
      quality: encoding.quality,
      // readback sink はビットレート制御を持たない（ffmpeg の qscale / PNG が品質を担う）。
      ...(sinkMode ? { sink: "readback", encoder } : { bitrate: encoding.bitrate, quantizer: encoding.quantizer }),
      ...(ffmpegCommand ? { ffmpegCommand } : {}),
      codec,
      trapReadback,
      verifyFrames,
      dumpFrames,
      preview,
      previewOutputDirectory: previewOutputDirectory ?? join(dirname(out), "previews"),
      collectLuma,
      progress,
      gpuPreference,
      force,
      onStdout: (text) => io.log?.(text.trimEnd()),
      onStderr: (text) => io.error?.(text.trimEnd()),
    });
    const gpuPreferenceRecord = launched?.gpuPreference ?? null;
    const runBytes = await readFile(runPath);
    const run = JSON.parse(runBytes.toString("utf8"));
    if (run.status === "unsupported" && verifyFrames) {
      const persistentRunPath = join(projectRoot, ".akari", "gpu-run.json");
      await writeDiagnostic(persistentRunPath, runBytes);
      run.persistentPath = relative(projectRoot, persistentRunPath).split("\\").join("/");
      const receipt = buildGpuReceipt({ tier: launcher.tier, launcher, run, eligibility, forced: force ? eligibility : null, finalVerify: null, profile: soft ? "soft" : "gpu", gpuPreference: gpuPreferenceRecord, codec, inlinedScripts });
      await persistCapabilities({ projectRoot, launcher, receipt, io }).catch(() => {});
      await publishRunArtifacts(workDirectory, dirname(out), checkRunArtifacts);
      return { launcher, run, receipt };
    }
    if (run.status !== "completed") throw new Error(`GPU encoder unavailable: ${run.status}`);
    assertNoSkippedLayers(run);
    const resolvedFfprobe = ffprobeCommand ?? resolveFfprobe({ env });
    const timing = { ...(run.timing ?? {}) };
    const recordTiming = (name, started) => {
      const ms = Math.max(0, Math.round(performance.now() - started));
      timing[name] = ms;
      if (progress) io.log?.(`PROGRESS timing name=${name} ms=${ms}`);
      return ms;
    };
    const audioMuxStarted = performance.now();
    let audio;
    let finalVerify;
    if (sinkMode) {
      // 読み戻し出口: 子が作った video-only（.mov / 連番ディレクトリ）に OSR と同じ後処理をする。
      const finalizeStarted = performance.now();
      ({ audio, finalVerify } = await finalizeReadbackSink({
        codec,
        out,
        videoOnlyPath,
        checkOutput,
        audioSourcePath,
        ffmpegCommand: ffmpegCommand ?? resolveFfmpeg({ env }),
        ffprobeCommand: resolvedFfprobe,
        frames,
        fps,
        outputWidth,
        outputHeight,
        audioMuxer,
        finalVerifier,
        io,
      }));
      recordTiming("readback_finalize", finalizeStarted);
      finalVerify.avTermination = { matched: true, skipped: "readback-sink" };
    } else {
      // ハードウェア経路は BT.709 limited で符号化するが、VUI とコンテナに色タグを記録しない。
      // 読み手の推測で OSR と違う色にならないよう、映像は -c:v copy のまま、bitstream filter で VUI、COLOR_ARGS でコンテナに BT.709 limited を明示する。
      // soft は BT.601 limited で符号化し VUI も自分で書くため、BT.709 で上書きしない。
      const videoTagArgs = soft ? [] : [
        ...(codec === "hevc" ? HEVC_COLOR_TAG_BSF : H264_COLOR_TAG_BSF),
        ...COLOR_ARGS,
      ];
      if (audioSourcePath === null || audioSourcePath === undefined) {
        if (soft) {
          await copyFile(videoOnlyPath, out);
        } else {
          await videoTagger({
            ffmpegCommand: ffmpegCommand ?? resolveFfmpeg({ env }),
            videoPath: videoOnlyPath,
            outputPath: out,
            videoTagArgs,
          });
        }
        audio = { mode: "none", source: null, source_has_audio: null };
      } else {
        const sourceHasAudio = await audioMuxer({
          ffmpegCommand: ffmpegCommand ?? resolveFfmpeg({ env }),
          ffprobeCommand: resolvedFfprobe,
          videoPath: videoOnlyPath,
          audioPath: audioSourcePath,
          outputPath: out,
          frames,
          fps,
          ...(!soft ? { videoTagArgs } : {}),
        });
        audio = {
          mode: sourceHasAudio ? "copy" : "silent-carrier",
          source: basename(audioSourcePath),
          source_has_audio: Boolean(sourceHasAudio),
        };
        if (!sourceHasAudio) {
          io.error?.(t("render.gpu.warning.silentCarrier", { source: audio.source }));
        }
      }
      recordTiming("audio_mux", audioMuxStarted);
      const ffprobeStarted = performance.now();
      finalVerify = normalizeCodecVerification(await finalVerifier({
        command: resolvedFfprobe,
        path: out,
        frames,
        fps,
        width: outputWidth,
        height: outputHeight,
        requireAudio: audio.mode !== "none",
        codec,
      }), codec);
      recordTiming("final_ffprobe", ffprobeStarted);
      finalVerify.avTermination = measureAvTermination(finalVerify, fps);
      finalVerify.checks = { ...finalVerify.checks, avTermination: finalVerify.avTermination.matched };
    }
    if (!finalVerify.matched) throw new Error(`final ffprobe verification failed: ${JSON.stringify(finalVerify.checks)}`);
    if (finalVerify.avTermination?.matched === false) {
      throw new Error(`final A/V termination differs by ${finalVerify.avTermination.deltaSeconds}s (limit ${finalVerify.avTermination.toleranceSeconds}s)`);
    }
    const persistentRunPath = join(projectRoot, ".akari", "gpu-run.json");
    const persistentRun = { ...run, audio, finalVerify, timing };
    persistentRun.persistentPath = relative(projectRoot, persistentRunPath).split("\\").join("/");
    const runJsonStarted = performance.now();
    const persistentRunBytes = `${JSON.stringify(persistentRun, null, 2)}\n`;
    await writeFile(runPath, persistentRunBytes);
    await writeDiagnostic(persistentRunPath, persistentRunBytes);
    recordTiming("run_json", runJsonStarted);
    const receiptStarted = performance.now();
    const receipt = buildGpuReceipt({
      tier: launcher.tier,
      launcher,
      run: persistentRun,
      eligibility,
      forced: force ? eligibility : null,
      finalVerify,
      audio,
      profile: soft ? "soft" : "gpu",
      gpuPreference: gpuPreferenceRecord,
      codec,
      sink: sinkMode ? "readback" : "webcodecs",
      inlinedScripts,
    });
    recordTiming("parent_receipt", receiptStarted);
    // 1 回目の書き出しで測った能力を版ごとに保存し、2 回目以降の eligibility が読む。
    await persistCapabilities({ projectRoot, launcher, receipt, io });
    await publishRunArtifacts(workDirectory, dirname(out), checkRunArtifacts);
    return {
      launcher,
      run: persistentRun,
      receipt,
    };
  } catch (error) {
    await attachGpuFailureContext(error, runPath, projectRoot, { io, writeDiagnostic });
    // 失敗の記録も出力先の隣に残す。移せなくても元の失敗を隠さない。
    await publishRunArtifacts(workDirectory, dirname(out), checkRunArtifacts).catch((publishError) => {
      warnExport(io, `Could not publish GPU run artifacts: ${publishError.message}`);
    });
    throw error;
  } finally {
    await removeExportWorkDirectory(workDirectory, io);
  }
}

// 能力キャッシュの保存は書き出しの成否を変えない（読めない・書けない project でも
// 従来どおり動く）。未知（capabilities 無し）は何も書かない。
async function persistCapabilities({ projectRoot, launcher, receipt, io }) {
  const capabilities = receipt?.gpu?.domLayer?.capabilities ?? null;
  if (capabilities === null) return null;
  try {
    return await writeCapabilityCache({ projectRoot, launcher, capabilities });
  } catch (error) {
    io?.error?.(`GPU capability cache write failed: ${error?.message ?? error}`);
    return null;
  }
}

// 読み戻し出口の後処理。OSR の exportWithOsr と同じ順序・同じ ffmpeg 作法:
// png はディレクトリを out に rename して audio.wav を書き verifyPngSequence、
// prores422 は PCM 音声を mux して復号付き ffprobe。
async function finalizeReadbackSink({
  codec,
  out,
  videoOnlyPath,
  checkOutput,
  audioSourcePath,
  ffmpegCommand,
  ffprobeCommand,
  frames,
  fps,
  outputWidth,
  outputHeight,
  audioMuxer,
  finalVerifier,
  io,
}) {
  if (codec === "png") {
    checkOutput();
    await writePngOutputReceipt(videoOnlyPath);
    await rm(out, { recursive: true, force: true });
    await rename(videoOnlyPath, out);
    const sourceHasAudio = await exportPcmAudio({
      ffmpegCommand,
      ffprobeCommand,
      audioPath: audioSourcePath,
      outputPath: join(out, "audio.wav"),
      frames,
      fps,
    });
    const finalVerify = await verifyPngSequence({
      command: ffprobeCommand,
      directory: out,
      frames,
      width: outputWidth,
      height: outputHeight,
    });
    return {
      audio: {
        mode: "none",
        source: audioSourcePath ? basename(audioSourcePath) : null,
        source_has_audio: Boolean(sourceHasAudio),
      },
      finalVerify,
    };
  }
  let audio;
  if (audioSourcePath) {
    const sourceHasAudio = await audioMuxer({
      ffmpegCommand,
      ffprobeCommand,
      videoPath: videoOnlyPath,
      audioPath: audioSourcePath,
      outputPath: out,
      frames,
      fps,
      codec,
    });
    audio = {
      mode: sourceHasAudio ? "copy" : "silent-carrier",
      source: basename(audioSourcePath),
      source_has_audio: Boolean(sourceHasAudio),
    };
    if (!sourceHasAudio) io.error?.(t("render.gpu.warning.silentCarrier", { source: audio.source }));
  } else {
    await copyFile(videoOnlyPath, out);
    audio = { mode: "none", source: null, source_has_audio: null };
  }
  const finalVerify = normalizeCodecVerification(await finalVerifier({
    command: ffprobeCommand,
    path: out,
    frames,
    fps,
    width: outputWidth,
    height: outputHeight,
    requireAudio: audio.mode !== "none",
    codec,
  }), codec);
  return { audio, finalVerify };
}

function tagVideoOnly({ ffmpegCommand, videoPath, outputPath, videoTagArgs }) {
  const args = [
    "-hide_banner", "-loglevel", "warning", "-y",
    "-i", videoPath, "-map", "0:v:0", "-c:v", "copy", ...videoTagArgs, outputPath,
  ];
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(ffmpegCommand, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", rejectPromise);
    child.once("close", (code) => code === 0
      ? resolvePromise()
      : rejectPromise(new Error(`ffmpeg video tagging exited ${code}: ${stderr.trim()}`)));
  });
}

export function launchGpuExportWithOutputSize(launcher, options, dependencies = {}) {
  return launchGpuExport(launcher, options, {
    ...dependencies,
    argumentBuilder: (resolvedLauncher, resolvedOptions) => [
      ...buildGpuElectronArguments(resolvedLauncher, resolvedOptions),
      ...buildGpuOutputArguments(resolvedOptions),
    ],
  });
}

export async function captureFramesWithGpu({
  projectRoot,
  editPath = null,
  outputDirectory,
  frameNumbers,
  fps,
  width,
  height,
  duration,
  frames = Math.round(duration * fps),
  eligibility,
  force = false,
  soft = false,
  gpuPreference = undefined,
  env = process.env,
  io = console,
  launcher: suppliedLauncher = null,
  launcherResolver = resolveGpuLauncher,
  launcherRunner = (launcher, options) => launchGpuExport(launcher, options, { env }),
} = {}) {
  if (eligibility?.eligible !== true && !(force && eligibility?.summary?.unsupported === 0)) {
    throw new Error(`GPU eligibility failed: ${formatEligibilityFailures(eligibility)}`);
  }
  const requestedFrames = normalizeCaptureFrames(frameNumbers, frames);
  if (!projectRoot || !outputDirectory) {
    throw new Error("GPU capture requires projectRoot and outputDirectory");
  }
  const launcher = suppliedLauncher ?? await launcherResolver({ env });
  if (launcher?.tier === 3) {
    throw new Error(`GPU capture unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  }
  await mkdir(outputDirectory, { recursive: true });
  const runPath = join(outputDirectory, "capture-run.json");
  let launched;
  try {
    launched = await launcherRunner(launcher, {
      projectRoot,
      editPath,
      out: runPath,
      fps,
      width,
      height,
      duration,
      frames,
      soft,
      quality: "high",
      captureFrames: requestedFrames,
      captureOutputDirectory: outputDirectory,
      gpuPreference,
      force,
      onStdout: (text) => io.log?.(text.trimEnd()),
      onStderr: (text) => io.error?.(text.trimEnd()),
    });
  } catch (error) {
    await attachGpuFailureContext(error, runPath, projectRoot, { io, editPath: editPath ?? undefined, env });
    throw error;
  }
  const run = JSON.parse(await readFile(runPath, "utf8"));
  if (run.status !== "completed" || run.operation !== "capture" || run.verify?.matched !== true) {
    throw new Error(`GPU capture failed verification: ${run.status ?? "unknown"}`);
  }
  assertNoSkippedLayers(run);
  return {
    launcher,
    run,
    receipt: {
      launcherTier: launcher.tier,
      operation: "capture",
      verify: run.verify,
      gpu: run.gpu,
      viewport: run.viewport ?? null,
      eligibility: run.eligibility,
      elapsedMs: run.elapsedMs,
      gpu_preference: normalizeGpuPreferenceRecord(launched?.gpuPreference),
    },
  };
}

export function resolveGpuRuntimeOptions({ env = process.env, soft = false, queueDepth = 4, quality = "high", bitrate = undefined, width = undefined, height = undefined, codec = "h264", trapReadback = false, verifyFrames = false } = {}) {
  const encoding = resolveGpuEncoding({
    quality,
    bitrate: bitrate ?? env.AKARI_GPU_BITRATE,
    width,
    height,
    codec,
  });
  const resolved = {
    soft: soft || env.AKARI_GPU_SOFT === "1",
    queueDepth: env.AKARI_GPU_QUEUE_DEPTH === undefined ? positiveInteger(queueDepth, "queueDepth") : positiveInteger(env.AKARI_GPU_QUEUE_DEPTH, "AKARI_GPU_QUEUE_DEPTH"),
    quality: encoding.quality,
    bitrate: encoding.bitrate,
    quantizer: encoding.quantizer,
    trapReadback: trapReadback || env.AKARI_GPU_TRAP_READBACK === "1",
    verifyFrames: verifyFrames || env.AKARI_GPU_VERIFY_FRAMES === "1",
  };
  if (resolved.trapReadback && resolved.verifyFrames) throw new Error("GPU readback trap and frame verification are mutually exclusive");
  return resolved;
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

function formatEligibilityFailures(eligibility) {
  if (!eligibility?.entries) return "eligibility result is missing";
  return eligibility.entries.filter((entry) => ["degraded", "unsupported"].includes(entry.classification))
    .map((entry) => `${entry.kind}:${entry.id}:${entry.reason}`).join("; ") || "unknown reason";
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`${label} must be a positive integer`);
  return number;
}

function normalizeCaptureFrames(frameNumbers, totalFrames) {
  if (!Array.isArray(frameNumbers) || frameNumbers.length === 0) {
    throw new Error("GPU capture requires at least one frame number");
  }
  return [...new Set(frameNumbers.map((frame) => {
    const parsed = Number(frame);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed >= totalFrames) {
      throw new Error(`GPU capture frame ${frame} is outside 0..${totalFrames - 1}`);
    }
    return parsed;
  }))].sort((left, right) => left - right);
}

function measureAvTermination(finalVerify, fps) {
  const streams = finalVerify?.measured?.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (!audio) return { matched: true, skipped: "no-audio" };
  const videoDuration = Number(video?.duration ?? finalVerify?.measured?.format?.duration);
  const audioDuration = Number(audio?.duration);
  const deltaSeconds = Number.isFinite(videoDuration) && Number.isFinite(audioDuration)
    ? Math.abs(videoDuration - audioDuration)
    : Number.POSITIVE_INFINITY;
  const toleranceSeconds = 1 / fps;
  return { matched: deltaSeconds <= toleranceSeconds, deltaSeconds, toleranceSeconds, videoDuration, audioDuration };
}

export async function verifyFinalVideoWithDecode({
  command,
  path,
  frames,
  fps,
  width,
  height,
  codec = "h264",
  requireAudio = false,
  spawnImpl = spawn,
}) {
  const { stdout, stderr } = await runFfprobeWithStderr(command, [
    "-v", "error",
    "-threads", "0",
    "-count_frames",
    "-show_entries",
    "format=duration:stream=codec_type,codec_name,profile,width,height,pix_fmt,color_range,r_frame_rate,avg_frame_rate,nb_read_frames,duration,sample_rate",
    "-of", "json",
    path,
  ], Math.max(120_000, Number(frames) * 100), spawnImpl);
  const measured = JSON.parse(stdout);
  const video = measured.streams?.find((entry) => entry.codec_type === "video") ?? {};
  const audio = measured.streams?.find((entry) => entry.codec_type === "audio") ?? null;
  const expectedDuration = frames / fps;
  const videoDuration = Number(video.duration ?? measured.format?.duration);
  const audioDuration = Number(audio?.duration);
  const tolerance = 1 / fps;
  const audioFrameSize = audio?.codec_name === "aac" ? 1024 : null;
  const probedSampleRate = Number(audio?.sample_rate);
  const audioSampleRate = Number.isFinite(probedSampleRate) && probedSampleRate > 0 ? probedSampleRate : 48_000;
  const audioPacketSeconds = (audioFrameSize ?? 1024) / audioSampleRate;
  const audioMaxDuration = expectedDuration + Math.max(tolerance, audioPacketSeconds) + 0.002;
  const expectedCodec = codec === "prores422" ? "prores" : codec;
  const checks = {
    frames: Number(video.nb_read_frames) === frames,
    duration: Number.isFinite(videoDuration) && Math.abs(videoDuration - expectedDuration) <= tolerance,
    dimensions: video.width === width && video.height === height,
    codec: video.codec_name === expectedCodec,
    audioPresence: !requireAudio || audio !== null,
    audioDuration: audio === null
      ? !requireAudio
      : Number.isFinite(audioDuration) && audioDuration <= audioMaxDuration,
  };
  const decode = { ok: stderr.trim() === "", stderr };
  return {
    matched: Object.values(checks).every(Boolean),
    checks,
    expected: {
      frames,
      fps,
      width,
      height,
      duration: expectedDuration,
      requireAudio,
      audioPacketSeconds,
      audioMaxDuration,
    },
    measured,
    decode,
  };
}

function runFfprobeWithStderr(command, args, timeoutMs, spawnImpl) {
  return new Promise((resolvePromise, reject) => {
    const child = spawnImpl(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(() => reject(new Error(`ffprobe timed out after ${timeoutMs}ms`)));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", (error) => finish(() => reject(error)));
    child.once("close", (code) => finish(() => {
      if (code === 0) resolvePromise({ stdout, stderr });
      else reject(new Error(`ffprobe exited ${code}: ${stderr.trim()}`));
    }));
  });
}

export async function attachGpuFailureContext(error, runPath, projectRoot, {
  platform = process.platform, io = console, editPath, env,
  writeDiagnostic = (path, contents) => writeProjectDiagnostic(projectRoot, path, contents, { editPath, env }),
} = {}) {
  const contents = await readFile(runPath).catch(() => null);
  let run;
  try {
    run = contents === null ? null : JSON.parse(contents.toString("utf8"));
  } catch {
    return;
  }
  if (run?.status !== "failed") return;
  const persistentRunPath = join(projectRoot, ".akari", "gpu-run-failed.json");
  let persisted = false;
  try {
    await writeDiagnostic(persistentRunPath, contents);
    persisted = true;
  } catch (persistError) {
    warnExport(io, `Could not save GPU failure record ${persistentRunPath}: ${persistError.message}`);
  }
  if (!(error instanceof Error)) return;
  const runFallback = typeof run.error === "string"
    ? gpuRuntimeFallbackReason({ message: run.error }, FALLBACK_REASONS)
    : null;
  // 古いデスクトップでは固有の理由コードがなく、platform が欠けていれば親の OS を使う。
  const linux = platform === "linux" && (run.gpu?.platform ?? platform) === "linux";
  error.reasonCode = linux && isH264HardwareEncoderUnsupported(run.error)
    ? H264_ENCODER_UNSUPPORTED_REASON
    : run.reasonCode ?? runFallback ?? gpuRuntimeFallbackReason(error);
  if (!linux && error.reasonCode === H264_ENCODER_UNSUPPORTED_REASON) error.reasonCode = null;
  if (persisted) error.gpuFailureRunPath = relative(projectRoot, persistentRunPath).split("\\").join("/");
  error.gpuFailureRun = run;
  // 3D 初期化エラーの本文は run.json の追加フィールド threeError に残る。CLI の最終エラーにも
  // 同じ本文を出し、run.json を開かなくても原因が読めるようにする。
  if (run.threeError && typeof run.threeError === "object") {
    error.threeError = run.threeError;
    const detail = typeof run.threeError.message === "string" ? run.threeError.message : null;
    if (detail && !String(error.message).includes(detail)) {
      error.message = `${error.message}\n3D overlay ${run.threeError.overlayId ?? "unknown"} failed to initialize: ${detail}`;
    }
  }
  // ハードウェア H.264 エンコーダが使えなかったときだけ、message を「どの GPU に載ったか・なぜ切り替えなかったか・次に何をするか」の
  // 日本語 1 行に置き換える（元の message は originalMessage に保持）。render-cut はこれを stderr の最終行に出す。
  if (typeof run.error === "string" && run.error.includes(HARDWARE_ENCODER_UNSUPPORTED_MARKER)) {
    error.originalMessage = error.message;
    error.message = describeHardwareEncoderFailure({
      adapters: summarizeGpuAdapters(run.gpu?.devices ?? null),
      renderer: run.gpu?.renderer ?? null,
      gpuPreference: error.gpuPreference ?? null,
      cause: firstLine(run.error),
    });
  }
}
