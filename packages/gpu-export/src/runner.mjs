import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildElectronArguments,
  launchElectronExport,
  resolveElectronLauncher,
} from "../../osr-export/src/runner.mjs";
import { resolveGpuEncoding } from "./bitrate.mjs";

export { resolveLinuxDisplayMode } from "../../osr-export/src/runner.mjs";

const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
export const GPU_ELECTRON_MAIN = resolve(SOURCE_DIRECTORY, "electron-main.mjs");

export function gpuDesktopRuntimePath(executable, platform) {
  if (platform === "darwin") return resolve(dirname(executable), "../Resources/packages/gpu-export/src/electron-main.mjs");
  return resolve(dirname(executable), "resources/packages/gpu-export/src/electron-main.mjs");
}

// デスクトップ tier（tier 1 = インストール済み AKARI Video）も候補にする。shell の electron-entry.js が --render を
// Theia より前に捕捉し、buildElectronArguments が tier 1 に --akari-main <packages/gpu-export/src/electron-main.mjs> を
// 渡すので GPU ランタイムがそのまま走る（2026-08-29 osr-headless-entry 合流・v0.1.28〜）。v0.1.26〜v0.1.27 の間は
// 未配線のため allowDesktop 既定 false で fail-closed にしていた。allowDesktop: false は今も明示指定で使える。
export async function resolveGpuLauncher(options = {}) {
  return resolveElectronLauncher({ ...options, runtimePathResolver: options.runtimePathResolver ?? gpuDesktopRuntimePath });
}

export function buildGpuElectronArguments(launcher, options) {
  const sink = options.sink === "readback" ? "readback" : "webcodecs";
  // readback sink（prores422 / png）はビットレート制御を持たない。resolveGpuEncoding は
  // h264|hevc 専用なので通さない。
  const encoding = sink === "readback"
    ? { quality: options.quality ?? "high", bitrate: null, quantizer: null }
    : resolveGpuEncoding({
        quality: options.quality ?? "high",
        bitrate: options.bitrate,
        width: options.width,
        height: options.height,
        // codec 未指定だと hevc でも h264 のプリセットで解決してしまう既存の取りこぼし（前票 §4-1）。
        codec: options.codec ?? "h264",
        quantizer: options.quantizer,
      });
  const extraArgs = [
    ...(sink === "readback"
      ? ["--sink", "readback", "--encoder", options.encoder ?? "auto"]
      : ["--bitrate", String(encoding.bitrate)]),
    // quality プリセット由来のときだけ QP を同伴させる。--bitrate 明示なら null なので付かない。
    ...(sink === "readback" || encoding.quantizer === null ? [] : ["--quantizer", String(encoding.quantizer)]),
    ...(options.editPath ? ["--edit", options.editPath] : []),
    ...(options.force ? ["--force-eligibility"] : []),
    ...(options.trapReadback ? ["--trap-readback"] : []),
    ...(options.verifyFrames ? ["--verify-frames"] : []),
    ...(options.dumpFrames?.length > 0 ? ["--dump-frames", options.dumpFrames.join(",")] : []),
    ...(options.captureFrames?.length > 0 ? ["--capture-frames", options.captureFrames.join(",")] : []),
    ...(options.captureOutputDirectory ? ["--capture-output-dir", options.captureOutputDirectory] : []),
  ];
  return buildElectronArguments(launcher, {
    ...options,
    quality: encoding.quality,
    mainScript: GPU_ELECTRON_MAIN,
    extraArgs,
  });
}

// exportWithGpu（通常経路）と render-cut の overlay-only 経路が共有する子引数の後半。
// --codec は子の既定（h264）以外だけを渡す。既定の引数列を変えないため h264 は付けない。
// includeFfmpeg: false は overlay-only の従来の引数列（--ffmpeg を渡さない）を保つためのもの。
export function buildGpuOutputArguments(options, { includeFfmpeg = true } = {}) {
  return [
    "--output-width", String(options.outputWidth ?? options.width),
    "--output-height", String(options.outputHeight ?? options.height),
    ...((["hevc", "prores422", "png"].includes(options.codec ?? "h264"))
      ? ["--codec", options.codec] : []),
    ...(includeFfmpeg && options.ffmpegCommand ? ["--ffmpeg", options.ffmpegCommand] : []),
    ...(options.preview === "off" ? ["--preview", "off"] : []),
    ...(options.previewOutputDirectory
      ? ["--preview-dir", options.previewOutputDirectory] : []),
    ...(options.collectLuma === false ? ["--no-luma"] : []),
    ...(options.progress ? ["--progress-timing"] : []),
    "--spawn-start-ms", String(Date.now()),
  ];
}

export async function launchGpuExport(launcher, options, dependencies = {}) {
  if (launcher?.tier === 3) throw new Error(`GPU export unavailable: ${launcher.reason ?? "Electron unavailable"}`);
  // exit: "gpu" — Windows のアプリ別 GPU 設定の一時上書き（auto）は GPU 出口だけに適用する（osr 契約 §11.7 裁定 1 改訂）。
  return launchElectronExport(launcher, { ...options, exit: "gpu" }, {
    ...dependencies,
    argumentBuilder: dependencies.argumentBuilder ?? buildGpuElectronArguments,
  });
}

// WebGPU failures must retain their cause instead of selecting the unverified OSR path.
export function isVgpuFailure(error) {
  return /VGPU-/.test(String(error?.message ?? error));
}
