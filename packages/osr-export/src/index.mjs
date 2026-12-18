import { spawn } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import { resolveFfmpeg, resolveFfprobe } from "../../media-bin/src/index.mjs";
import { verifyBakedAlphaVideo, verifyFinalVideo, verifyPngSequence } from "./ffprobe.mjs";
import { buildOsrReceipt, normalizeOsrWarmUp } from "./receipt.mjs";
import { launchElectronExport, resolveElectronLauncher } from "./runner.mjs";
import {
  prepareOutputSafety,
  resolveOutputDestination,
  writePngOutputReceipt,
} from "./output-safety.mjs";

export async function exportWithOsr({
  projectRoot,
  // 焼き器の派生 edit（契約 §14）を子プロセスへ渡す。null は projectRoot/edit.json。
  editPath = null,
  out: requestedOutput,
  audioSourcePath = null,
  fps,
  width,
  height,
  outputWidth = width,
  outputHeight = height,
  duration,
  frames = Math.round(duration * fps),
  quality,
  encoder,
  codec = "h264",
  // 不適格部品のベイク（契約 §14）。{ overlayId, alpha: true } のとき透明ページを
  // ProRes 4444（yuva444p10le）で焼く。既定 null は既存の OSR 出力と 1 バイトも変えない。
  bake = null,
  soft = false,
  verify = "stamp",
  // Windows のアプリ別 GPU 設定の一時上書き方針（auto | off | force）。undefined なら env AKARI_EXPORT_GPU_PREFERENCE → 保存済み許可 → off。
  gpuPreference = undefined,
  ffmpegCommand = null,
  ffprobeCommand = null,
  env = process.env,
  io = console,
  launcherResolver = resolveElectronLauncher,
  launcherRunner = (launcher, options) => launchElectronExport(launcher, options, { env }),
  launcher: suppliedLauncher = null,
  declaredInputs,
} = {}) {
  const baked = bake !== null && bake !== undefined;
  if (codec === "prores4444" && !baked) {
    throw new Error("OSR --codec prores4444 requires --bake-overlay");
  }
  if (baked && (!bake.overlayId || String(bake.overlayId) === "")) {
    throw new Error("OSR bake requires bake.overlayId");
  }
  const out = resolveOutputDestination(requestedOutput);
  const effectiveCodec = baked ? "prores4444" : codec;
  // ベイクも stamp 検証を使う（透明ページでも stamp 行は出力前に落とす）。
  const runtime = resolveOsrRuntimeOptions({ env, soft, verify });
  const effectiveVerify = runtime.verify;
  const pngOutput = effectiveCodec === "png";
  const resolvedEditPath = editPath === null ? resolve(projectRoot, "edit.json") : resolve(editPath);
  const { checkOutput, checkRunArtifacts, writeDiagnostic } = await prepareOutputSafety({
    projectRoot, editPath: resolvedEditPath, declaredInputs, env, out, pngOutput, audioSourcePath,
    rawNames: runtime.dumpFrames.map((frame) => `frame-${frame}.bgra`),
  });
  const launcher = suppliedLauncher ?? await launcherResolver({ env });
  if (launcher.tier === 3) {
    throw new Error(`OSR export unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  }
  const destinationDirectory = dirname(out);
  await mkdir(destinationDirectory, { recursive: true });
  const workDirectory = await mkdtemp(join(destinationDirectory, pngOutput ? ".akari-osr-png-" : ".akari-osr-export-"));
  const videoExtension = effectiveCodec === "prores422" || effectiveCodec === "prores4444" ? "mov" : "mp4";
  const videoOnlyPath = join(workDirectory, pngOutput ? "frames" : `video.${videoExtension}`);
  try {
    const launched = await launcherRunner(launcher, {
      projectRoot, out: videoOnlyPath, fps, width, height, outputWidth, outputHeight, duration, frames, quality, encoder, codec: effectiveCodec,
      soft: runtime.soft,
      verify: effectiveVerify,
      queueDepth: runtime.queueDepth,
      dumpFrames: runtime.dumpFrames,
      gpuPreference,
      // OSR 出口: auto では Windows の GPU 設定を書かない（force のときだけ・契約 §11.7 裁定 1 改訂）
      exit: "osr",
      extraArgs: [
        "--edit", resolvedEditPath,
        "--output-width", String(outputWidth), "--output-height", String(outputHeight),
        ...(effectiveCodec === "h264" ? [] : ["--codec", effectiveCodec]),
        ...(baked ? ["--bake-overlay", String(bake.overlayId)] : []),
      ],
      onStdout: (text) => io.log?.(text.trimEnd()),
      onStderr: (text) => io.error?.(text.trimEnd()),
    });
    const ffprobeCommandResolved = ffprobeCommand ?? resolveFfprobe({ env });
    let sourceHasAudio = false;
    checkOutput();
    if (baked) {
      // ベイク mov は音声を持たない（断片内の音声は捨てる・契約 §14）。
      await copyFile(videoOnlyPath, out);
    } else if (pngOutput) {
      await writePngOutputReceipt(videoOnlyPath);
      await rm(out, { recursive: true, force: true });
      await rename(videoOnlyPath, out);
      sourceHasAudio = await exportPcmAudio({
        ffmpegCommand: ffmpegCommand ?? resolveFfmpeg({ env }),
        ffprobeCommand: ffprobeCommandResolved,
        audioPath: audioSourcePath,
        outputPath: join(out, "audio.wav"),
        frames,
        fps,
      });
    } else if (audioSourcePath) {
      sourceHasAudio = await muxSourceAudio({
        ffmpegCommand: ffmpegCommand ?? resolveFfmpeg({ env }),
        ffprobeCommand: ffprobeCommandResolved,
        videoPath: videoOnlyPath,
        audioPath: audioSourcePath,
        outputPath: out,
        frames,
        fps,
        codec,
      });
    } else {
      await copyFile(videoOnlyPath, out);
    }
    const finalVerify = baked
      ? await verifyBakedAlphaVideo({
          command: ffprobeCommandResolved,
          path: out,
          frames,
          fps,
          width: outputWidth,
          height: outputHeight,
        })
      : codec === "png"
        ? await verifyPngSequence({ command: ffprobeCommandResolved, directory: out, frames, width: outputWidth, height: outputHeight })
        : normalizeCodecVerification(await verifyFinalVideo({
            command: ffprobeCommandResolved,
            path: out,
            frames,
            fps,
            width: outputWidth,
            height: outputHeight,
            codec: codec === "prores422" ? "prores" : codec,
            requireAudio: sourceHasAudio,
          }), codec);
    const runPath = join(workDirectory, "run.json");
    const run = { ...JSON.parse(await readFile(runPath, "utf8")), codec: effectiveCodec, finalVerify };
    const runBytes = `${JSON.stringify(run, null, 2)}\n`;
    const persistentRunPath = join(projectRoot, ".akari", "osr-run.json");
    const verificationFailure = finalVerify.matched ? null
      : new Error(`final ffprobe verification failed: ${JSON.stringify(finalVerify.checks)}`);
    try {
      await writeFile(runPath, runBytes);
      await writeDiagnostic(persistentRunPath, runBytes);
    } catch (error) {
      if (!verificationFailure) throw error;
      warnExport(io, `Could not save OSR run record: ${error.message}`);
    }
    if (verificationFailure) throw verificationFailure;
    const receiptRunPath = relative(projectRoot, persistentRunPath).split("\\").join("/");
    await publishRunArtifacts(workDirectory, destinationDirectory, checkRunArtifacts);
    return {
      launcher,
      run,
      receipt: buildOsrReceipt({
        tier: launcher.tier, verify: effectiveVerify, memory: run?.memory, viewport: run?.viewport ?? null, run: receiptRunPath, finalVerify,
        // 起動直後の空 paint の warm-up 記録（run.json warm_up → receipt warm_up・契約 §11.8 裁定 3）
        warmUp: run?.warm_up ?? null,
        profile: launched?.soft || runtime.soft ? "soft" : "gpu",
        gpuPreference: launched?.gpuPreference ?? null,
        outputScale: outputScaleRecord(width, height, outputWidth, outputHeight),
        codec: effectiveCodec,
      }),
    };
  } catch (error) {
    // 失敗の記録（子の run.json）も以前と同じ出力先の隣に残す。元の失敗を隠さない。
    await publishRunArtifacts(workDirectory, destinationDirectory, checkRunArtifacts).catch((publishError) => {
      warnExport(io, `Could not publish OSR run artifacts: ${publishError.message}`);
    });
    throw error;
  } finally {
    await removeExportWorkDirectory(workDirectory, io);
  }
}

export function warnExport(io, message) {
  try {
    if (io.warn) io.warn(message);
    else io.error?.(message);
  } catch { /* Diagnostics must not replace the export result. */ }
}

export async function removeExportWorkDirectory(directory, io) {
  await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => {
    warnExport(io, `Could not remove export temporary directory ${directory}: ${error.message}`);
  });
}

// 子（electron-main）は実行の記録 run.json と --dump-frames の生フレーム（raw/）を
// `dirname(子に渡した out)` に書く。中間物を実行専用の一時置き場に置くときも、この 2 つは
// 以前と同じ出力先の隣（`<dir>/run.json`・`<dir>/raw/`）に残す成果物なので、置き場を片付ける前に移す。
// rename は宛先のシンボリックリンクを辿らずその名前だけを置き換えるため、リンク先は書き換えない。
// 子が書かなかったものは移さない（出力先の隣にある既存のファイルには触れない）。
export async function publishRunArtifacts(workDirectory, destinationDirectory, checkRunArtifacts) {
  const runSource = join(workDirectory, "run.json");
  const hasRun = await lstat(runSource).then((stats) => stats.isFile(), () => false);
  const rawSource = join(workDirectory, "raw");
  const rawEntries = await readdir(rawSource, { withFileTypes: true }).catch(() => null);
  const rawNames = (rawEntries ?? []).filter((entry) => entry.isFile()).map((entry) => entry.name);
  checkRunArtifacts(rawNames, hasRun);
  if (hasRun) {
    await rename(runSource, join(destinationDirectory, "run.json"));
  }
  if (rawNames.length === 0) return;
  const rawDestination = join(destinationDirectory, "raw");
  await mkdir(rawDestination, { recursive: true });
  for (const name of rawNames) {
    await rename(join(rawSource, name), join(rawDestination, name));
  }
}

export function normalizeCodecVerification(verification, codec = "h264") {
  if (codec === "h264") return verification;
  if (codec === "png") return verification;
  if (codec !== "hevc" && codec !== "prores422") throw new Error(`OSR codec must be h264|hevc|prores422|png, got: ${codec}`);
  const video = verification?.measured?.streams?.find((stream) => stream.codec_type === "video");
  const expectedCodec = codec === "prores422" ? "prores" : "hevc";
  const checks = { ...(verification?.checks ?? {}), codec: video?.codec_name === expectedCodec };
  return { ...verification, checks, matched: Object.values(checks).every(Boolean) };
}

function outputScaleRecord(width, height, outputWidth, outputHeight) {
  const fromPixels = width * height;
  const toPixels = outputWidth * outputHeight;
  return {
    from: [width, height],
    to: [outputWidth, outputHeight],
    mode: toPixels > fromPixels ? "up" : toPixels < fromPixels ? "down" : "none",
  };
}

export async function captureFramesWithOsr({
  projectRoot,
  editPath = null,
  outputDirectory,
  frameNumbers,
  fps,
  width,
  height,
  duration,
  frames = Math.round(duration * fps),
  soft = false,
  gpuPreference = undefined,
  env = process.env,
  io = console,
  launcherResolver = resolveElectronLauncher,
  launcherRunner = (launcher, options) => launchElectronExport(launcher, options, { env }),
  launcher: suppliedLauncher = null,
} = {}) {
  const requestedFrames = normalizeCaptureFrames(frameNumbers, frames);
  if (!projectRoot || !outputDirectory) {
    throw new Error("OSR capture requires projectRoot and outputDirectory");
  }
  const runtime = resolveOsrRuntimeOptions({ env, soft, verify: "stamp" });
  const launcher = suppliedLauncher ?? await launcherResolver({ env });
  if (launcher.tier === 3) {
    throw new Error(`OSR capture unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  }
  await mkdir(outputDirectory, { recursive: true });
  const runPath = join(outputDirectory, "capture-run.json");
  await launcherRunner(launcher, {
    projectRoot,
    out: runPath,
    fps,
    width,
    height,
    duration,
    frames,
    quality: "high",
    encoder: "auto",
    soft: runtime.soft,
    verify: "stamp",
    queueDepth: runtime.queueDepth,
    gpuPreference,
    exit: "osr",
    extraArgs: [
      ...(editPath ? ["--edit", editPath] : []),
      "--capture-frames", requestedFrames.join(","),
      "--capture-output-dir", outputDirectory,
    ],
    onStdout: (text) => io.log?.(text.trimEnd()),
    onStderr: (text) => io.error?.(text.trimEnd()),
  });
  const run = JSON.parse(await readFile(runPath, "utf8"));
  if (run.status !== "completed" || run.operation !== "capture" || run.verify?.matched !== true) {
    throw new Error(`OSR capture failed verification: ${run.status ?? "unknown"}`);
  }
  return {
    launcher,
    run,
    receipt: {
      launcherTier: launcher.tier,
      operation: "capture",
      page: run.page,
      verify: run.verify,
      viewport: run.viewport ?? null,
      // capture の receipt には provenance ブロックが無いので warm_up キーで並べる（契約 §11.8 裁定 3・r1）
      warm_up: normalizeOsrWarmUp(run.warm_up ?? null),
      elapsedMs: run.elapsedMs,
    },
  };
}

// 製品入口。インストール済みデスクトップアプリ（tier 1）はパッケージ配置では既定候補に含める。
// 開発リポジトリ配置では同梱コードの世代違いを避けるため自動で外すが、env / 明示引数で上書きできる。
export function resolveOsrLauncher(options = {}) {
  return resolveElectronLauncher(options);
}

export function resolveOsrRuntimeOptions({ env = process.env, soft = false, verify = "stamp" } = {}) {
  const resolvedVerify = env.AKARI_OSR_VERIFY ?? verify;
  if (!["stamp", "hash", "off"].includes(resolvedVerify)) {
    throw new Error(`AKARI_OSR_VERIFY must be stamp|hash|off, got: ${resolvedVerify}`);
  }
  const queueDepth = env.AKARI_OSR_QUEUE_DEPTH === undefined
    ? 3
    : positiveInteger(env.AKARI_OSR_QUEUE_DEPTH, "AKARI_OSR_QUEUE_DEPTH");
  const dumpFrames = env.AKARI_OSR_DUMP_FRAMES === undefined || env.AKARI_OSR_DUMP_FRAMES === ""
    ? []
    : [...new Set(env.AKARI_OSR_DUMP_FRAMES.split(",").map((entry) => nonNegativeInteger(entry, "AKARI_OSR_DUMP_FRAMES")))].sort((left, right) => left - right);
  return {
    soft: soft || env.AKARI_OSR_SOFT === "1",
    verify: resolvedVerify,
    queueDepth,
    dumpFrames,
  };
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) throw new Error(`${label} must be a positive integer, got: ${value}`);
  return number;
}

function nonNegativeInteger(value, label) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new Error(`${label} must contain non-negative integers, got: ${value}`);
  return number;
}

function normalizeCaptureFrames(frameNumbers, totalFrames) {
  if (!Array.isArray(frameNumbers) || frameNumbers.length === 0) {
    throw new Error("OSR capture requires at least one frame number");
  }
  return [...new Set(frameNumbers.map((frame) => {
    const parsed = Number(frame);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed >= totalFrames) {
      throw new Error(`OSR capture frame ${frame} is outside 0..${totalFrames - 1}`);
    }
    return parsed;
  }))].sort((left, right) => left - right);
}

export async function muxSourceAudio({ ffmpegCommand, ffprobeCommand, videoPath, audioPath, outputPath, frames, fps, codec = "h264", videoTagArgs = [] }) {
  const sourceHasAudio = (await capture(ffprobeCommand, [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", audioPath,
  ])).trim() !== "";
  const duration = frames / fps;
  const pcm = codec === "prores422";
  const args = sourceHasAudio
    ? ["-i", videoPath, "-i", audioPath, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", ...videoTagArgs, ...(pcm ? ["-c:a", "pcm_s16le", "-ar", "48000"] : ["-c:a", "copy"]), "-t", String(duration), outputPath]
    : ["-i", videoPath, "-f", "lavfi", "-t", String(duration), "-i", "anullsrc=r=48000:cl=stereo", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", ...videoTagArgs, "-c:a", pcm ? "pcm_s16le" : "aac", ...(pcm ? ["-ar", "48000"] : []), "-t", String(duration), outputPath];
  await spawnAndWait(ffmpegCommand, ["-hide_banner", "-loglevel", "warning", "-y", ...args]);
  return sourceHasAudio;
}

export async function exportPcmAudio({ ffmpegCommand, ffprobeCommand, audioPath, outputPath, frames, fps }) {
  const sourceHasAudio = audioPath
    ? (await capture(ffprobeCommand, [
        "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index", "-of", "csv=p=0", audioPath,
      ])).trim() !== ""
    : false;
  const duration = frames / fps;
  const args = sourceHasAudio
    ? ["-i", audioPath, "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", "-t", String(duration), outputPath]
    : ["-f", "lavfi", "-t", String(duration), "-i", "anullsrc=r=48000:cl=stereo", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", outputPath];
  await spawnAndWait(ffmpegCommand, ["-hide_banner", "-loglevel", "warning", "-y", ...args]);
  return sourceHasAudio;
}

function spawnAndWait(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", rejectPromise);
    child.once("close", (code) => code === 0 ? resolvePromise() : rejectPromise(new Error(`ffmpeg mux exited ${code}: ${stderr.trim()}`)));
  });
}

function capture(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", rejectPromise);
    child.once("close", (code) => code === 0 ? resolvePromise(stdout) : rejectPromise(new Error(`ffprobe exited ${code}: ${stderr.trim()}`)));
  });
}
