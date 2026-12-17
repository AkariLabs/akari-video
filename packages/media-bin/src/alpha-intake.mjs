import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createDeclaredMediaResolver } from "../../render-cut/src/render-inputs.mjs";

import { ensureMask, probeAlphaSource } from "../../../skills/analyze-footage/bin/person-matte/mask-from-alpha.mjs";
import { MASK_CRF, MASK_FORMAT } from "../../../skills/analyze-footage/bin/person-matte/mask-format.mjs";
import { resolveFfmpeg, resolveFfprobe } from "./index.mjs";
import { inspectColorIntakeCacheDirectory } from "./color-intake.mjs";

// ベイク部品（telop.baked など、ベイク由来のレイヤー）のアルファ取り込み失敗の理由コード。
// 通常の透明素材は従来どおり警告してその層だけ外すが、ベイク部品の欠落は書き出しの失敗にする（B5）。
export const BAKED_ALPHA_INTAKE_REASON = "baked-alpha-intake-failed";

export function isBakedLayer(layer) {
  if (!layer || typeof layer !== "object") return false;
  return layer.kind === "baked"
    || layer.baked === true
    || (layer.kind === "telop" && layer.baked !== undefined);
}

const inFlight = new Map();
const ALPHA_CONTAINER_PATTERN = /\.(?:webm|mov)$/iu;
const LOCK_STALE_MS = 30 * 60 * 1000;
const LOCK_WAIT_MS = 10 * 60 * 1000;

function summarize(value, fallback) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text ? text.slice(0, 1000) : fallback;
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function frameCount(stream) {
  for (const value of [stream?.nb_frames, stream?.nb_read_frames]) {
    const count = Number(value);
    if (Number.isFinite(count) && count >= 0) return count;
  }
  return null;
}

function outputPathFor(input, suffix) {
  const parsed = path.parse(path.resolve(input));
  return path.join(parsed.dir, `${parsed.name}.${suffix}.mp4`);
}

export function colorPathFor(input) {
  return outputPathFor(input, "color");
}

export function alphaMaskPathFor(input) {
  return outputPathFor(input, "mask");
}

// 4:4:4 + alpha（ProRes 4444 等）は色差サブサンプリングを持たない。色 mp4 も 444 で持てば
// 縁の色差が落ちない（Electron 39 の WebCodecs は avc1.f4xx をソフトウェア復号できる）。
// 入力が 4:2:0 の alpha webm 等は従来どおり yuv420p のままにする（出力バイト不変）。
function colorPixelFormatFor(source) {
  return /^yuva444p/u.test(String(source?.pix_fmt ?? "")) ? "yuv444p" : "yuv420p";
}

function inputDecoderArguments(source) {
  if (!source.alpha_mode) return [];
  if (source.codec_name === "vp9") return ["-c:v", "libvpx-vp9"];
  if (source.codec_name === "vp8") return ["-c:v", "libvpx"];
  return [];
}

function probeVideo(filePath, ffprobe) {
  const status = inspectTerminalFile(filePath);
  if (status.state !== "file") {
    throw new Error(`映像ファイルが通常ファイルではありません: ${filePath}${status.reason ? ` (${status.reason})` : ""}`);
  }
  const result = run(ffprobe, [
    "-v", "error", "-select_streams", "v:0", "-count_frames",
    "-show_entries", "stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_frames,nb_read_frames,start_pts,duration",
    "-of", "json", filePath,
  ]);
  if (result.error || result.status !== 0) {
    throw new Error(summarize(result.stderr || result.error?.message, `ffprobe に失敗しました: ${filePath}`));
  }
  const stream = JSON.parse(result.stdout)?.streams?.[0];
  if (!stream) throw new Error(`映像ストリームが見つかりません: ${filePath}`);
  return {
    codec_name: String(stream.codec_name ?? ""),
    pix_fmt: String(stream.pix_fmt ?? ""),
    width: Number(stream.width),
    height: Number(stream.height),
    r_frame_rate: String(stream.r_frame_rate ?? ""),
    nb_frames: frameCount(stream),
    start_pts: Number(stream.start_pts ?? 0),
    duration: Number(stream.duration),
  };
}

function verifyPair(source, colorPath, maskPath, ffprobe) {
  const color = probeVideo(colorPath, ffprobe);
  const mask = probeVideo(maskPath, ffprobe);
  const failures = [];
  const expectedColorFormat = colorPixelFormatFor(source);
  if (color.codec_name !== "h264") failures.push(`color codec=${color.codec_name}`);
  if (color.pix_fmt !== expectedColorFormat) {
    failures.push(`color pix_fmt=${color.pix_fmt} (expected ${expectedColorFormat})`);
  }
  if (mask.codec_name !== "h264") failures.push(`mask codec=${mask.codec_name}`);
  for (const [label, probe] of [["color", color], ["mask", mask]]) {
    if (probe.width !== source.width || probe.height !== source.height) failures.push(`${label} size mismatch`);
    if (probe.r_frame_rate !== source.r_frame_rate) failures.push(`${label} fps mismatch`);
    if (probe.nb_frames !== source.nb_frames) failures.push(`${label} frame count mismatch`);
    if (probe.start_pts !== 0) failures.push(`${label} start_pts=${probe.start_pts}`);
    if (Number.isFinite(source.duration) && Number.isFinite(probe.duration)
      && Math.abs(probe.duration - source.duration) > 1 / source.fps + 1e-9) {
      failures.push(`${label} duration mismatch`);
    }
  }
  if (color.nb_frames !== mask.nb_frames || color.r_frame_rate !== mask.r_frame_rate) {
    failures.push("color/mask timeline mismatch");
  }
  if (failures.length > 0) throw new Error(`alpha 取り込み結果の検証に失敗しました: ${failures.join(", ")}`);
  return { color, mask };
}

// 派生物・メタデータの末端を lstat で見る。シンボリックリンクや通常ファイル以外
// （FIFO・ディレクトリ・デバイス等）は開かず、待たずに拒否する。
function inspectTerminalFile(filePath) {
  try {
    const info = fs.lstatSync(filePath);
    if (info.isSymbolicLink()) {
      return { state: "unsafe", info, reason: `シンボリックリンクです: ${filePath}` };
    }
    if (!info.isFile()) {
      return { state: "unsafe", info, reason: `通常ファイルではありません: ${filePath}` };
    }
    return { state: "file", info, reason: null };
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      return { state: "missing", info: null, reason: null };
    }
    return { state: "unsafe", info: null, reason: `末端を確認できません: ${filePath}: ${error?.message ?? error}` };
  }
}

function acquireFileLock(lockPath) {
  const startedAt = Date.now();
  const waitArray = new Int32Array(new SharedArrayBuffer(4));
  let waited = false;
  const timeout = () => new Error(`alpha 取り込み lock の待機がタイムアウトしました: ${lockPath}`);
  const timedOut = () => Date.now() - startedAt >= LOCK_WAIT_MS;
  const nonEmpty = () => new Error(`alpha 取り込み lock が空のディレクトリではありません（拒否しました）: ${lockPath}`);
  while (true) {
    if (timedOut()) throw timeout();
    try {
      fs.mkdirSync(lockPath);
      return waited;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      waited = true;
    }
    // 壊れたシンボリックリンクは statSync が ENOENT になる。lstat で実体を見て、
    // 通常のディレクトリ以外（リンク・ファイル等）は待たずに拒否する（B15）。
    let info;
    try {
      info = fs.lstatSync(lockPath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        if (timedOut()) throw timeout();
        continue;
      }
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw new Error(`alpha 取り込み lock がシンボリックリンクです（拒否しました）: ${lockPath}`);
    }
    if (!info.isDirectory()) {
      throw new Error(`alpha 取り込み lock が通常のディレクトリではありません（拒否しました）: ${lockPath}`);
    }
    let entries;
    try {
      entries = fs.readdirSync(lockPath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        if (timedOut()) throw timeout();
        continue;
      }
      throw error;
    }
    if (entries.length > 0) throw nonEmpty();
    if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
      try {
        fs.rmdirSync(lockPath);
      } catch (error) {
        if (error?.code === "ENOENT") {
          if (timedOut()) throw timeout();
          continue;
        }
        if (error?.code === "ENOTEMPTY" || error?.code === "EEXIST") throw nonEmpty();
        throw error;
      }
      waited = false;
      if (timedOut()) throw timeout();
      continue;
    }
    if (timedOut()) throw timeout();
    Atomics.wait(waitArray, 0, 0, 100);
  }
}

function releaseFileLock(lockPath) {
  try {
    fs.rmdirSync(lockPath);
  } catch (error) {
    // 既に消えている・中身がある（誰かが置いた）場合は消さずに残す。
    if (["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(error?.code)) return;
    throw error;
  }
}

function ensureColor(input, source, { output, ffmpeg, ffprobe, force }) {
  const inputStat = fs.statSync(input);
  const pixelFormat = colorPixelFormatFor(source);
  let outputInfo = null;
  try {
    outputInfo = fs.lstatSync(output);
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") throw error;
  }
  if (outputInfo && (outputInfo.isSymbolicLink() || !outputInfo.isFile())) {
    throw new Error(`色 mp4 の出力先が通常ファイルではありません: ${output}`);
  }
  if (output === input || (outputInfo && fs.realpathSync(output) === fs.realpathSync(input))) {
    throw new Error(`色 mp4 の出力先が入力と同じ実体です: ${output}`);
  }
  if (!force && outputInfo) {
    const fresh = outputInfo.mtimeMs >= inputStat.mtimeMs;
    // 以前の版が書いた yuv420p の色 mp4 を 4444 入力で掴み直さない（品質の後退を防ぐ）。
    if (fresh && (pixelFormat === "yuv420p" || probeVideo(output, ffprobe).pix_fmt === pixelFormat)) {
      return { skipped: true };
    }
  }
  const gop = Math.max(1, Math.floor(source.fps));
  const temporary = path.join(path.dirname(output), `.${path.basename(output)}.${process.pid}.${Date.now()}.tmp.mp4`);
  try {
    const converted = run(ffmpeg, [
      "-hide_banner", "-nostdin", "-loglevel", "error",
      ...inputDecoderArguments(source), "-i", input,
      "-map", "0:v:0", "-an", "-vf", `setpts=PTS-STARTPTS,format=${pixelFormat}`,
      "-c:v", "libx264", "-pix_fmt", pixelFormat,
      ...(pixelFormat === "yuv444p" ? ["-profile:v", "high444"] : []),
      "-preset", "medium", "-crf", String(MASK_CRF),
      "-threads", "1",
      "-g", String(gop), "-keyint_min", String(gop), "-sc_threshold", "0", "-bf", "0",
      "-movflags", "+faststart", "-y", temporary,
    ]);
    if (converted.error || converted.status !== 0) {
      throw new Error(summarize(converted.stderr || converted.error?.message, "色動画の ffmpeg 変換に失敗しました"));
    }
    fs.renameSync(temporary, output);
    return { skipped: false };
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function inferProjectRootFromPath(target) {
  let current = path.resolve(target);
  for (;;) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    if (path.basename(parent) === ".akari") return path.dirname(parent);
    current = parent;
  }
}

function inspectAlphaCacheDestination(input, colorPath, maskPath, options) {
  const projectRoot = typeof options.projectRoot === "string" && options.projectRoot !== ""
    ? path.resolve(options.projectRoot)
    : (inferProjectRootFromPath(colorPath) ?? inferProjectRootFromPath(maskPath));
  if (projectRoot === null) return { safe: true, reason: null };
  const colorInspection = inspectColorIntakeCacheDirectory(projectRoot, path.dirname(colorPath));
  if (!colorInspection.safe) return colorInspection;
  if (path.dirname(maskPath) !== path.dirname(colorPath)) {
    const maskInspection = inspectColorIntakeCacheDirectory(projectRoot, path.dirname(maskPath));
    if (!maskInspection.safe) return maskInspection;
  }
  return colorInspection;
}

function ensureAlphaIntakeSync(inputPath, options) {
  const startedAt = performance.now();
  const input = path.resolve(inputPath);
  const colorPath = path.resolve(options.colorOut ?? colorPathFor(input));
  const maskPath = path.resolve(options.maskOut ?? alphaMaskPathFor(input));
  const cacheInspection = inspectAlphaCacheDestination(input, colorPath, maskPath, options);
  if (!cacheInspection.safe) {
    return {
      ok: false,
      alpha: null,
      skipped: false,
      input,
      colorPath,
      maskPath,
      reason: `alpha 取り込みのキャッシュ保存先が安全ではありません: ${cacheInspection.reason ?? "unsafe-cache-directory"}`,
      elapsedMs: performance.now() - startedAt,
    };
  }
  try {
    const stat = fs.statSync(input);
    if (!stat.isFile()) throw new Error(`入力が通常ファイルではありません: ${input}`);
    fs.mkdirSync(path.dirname(colorPath), { recursive: true });
    const lockPath = `${colorPath}.intake.lock`;
    const joinedAnotherProcess = acquireFileLock(lockPath);
    try {
      const outputsFresh = [colorPath, maskPath].every((output) => {
        try { return fs.statSync(output).mtimeMs >= stat.mtimeMs; } catch { return false; }
      });
      if (!options.force && outputsFresh) {
        // MOV は 4444 かもしれない。以前の 420 色 mp4 を掴まないよう、4444 のときだけ pix_fmt を見る。
        const requiresFormatCheck = /\.mov$/iu.test(input);
        if (!requiresFormatCheck) {
          return {
            ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
            maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
          };
        }
        const fastFfprobe = options.ffprobe ?? resolveFfprobe();
        let fastSource = null;
        try {
          fastSource = (options.probe ?? probeAlphaSource)(input, { ffprobe: fastFfprobe });
        } catch {
          fastSource = null;
        }
        if (!fastSource || colorPixelFormatFor(fastSource) !== "yuv444p") {
          return {
            ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
            maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
          };
        }
        let existingFormat = null;
        try { existingFormat = probeVideo(colorPath, fastFfprobe).pix_fmt; } catch { existingFormat = null; }
        if (existingFormat === "yuv444p") {
          return {
            ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
            maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
          };
        }
      }
      const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
      const ffprobe = options.ffprobe ?? resolveFfprobe();
      const source = (options.probe ?? probeAlphaSource)(input, { ffprobe });
      if (!source.has_alpha) {
        return { ok: true, alpha: false, skipped: true, input, colorPath: input, maskPath: null, reason: null, elapsedMs: performance.now() - startedAt };
      }
      const force = options.force === true && !joinedAnotherProcess;
      const mask = (options.ensureMask ?? ensureMask)(input, {
        out: maskPath, force, ffmpeg, ffprobe,
      });
      if (!mask.ok) throw new Error(mask.reason);
      const color = ensureColor(input, source, {
        output: colorPath, ffmpeg, ffprobe, force,
      });
      const probe = verifyPair(source, colorPath, maskPath, ffprobe);
      return {
        ok: true,
        alpha: true,
        skipped: Boolean(mask.skipped && color.skipped),
        input,
        colorPath,
        maskPath,
        maskFormat: MASK_FORMAT,
        reason: null,
        elapsedMs: performance.now() - startedAt,
        probe,
      };
    } finally {
      releaseFileLock(lockPath);
    }
  } catch (error) {
    return {
      ok: false,
      alpha: null,
      skipped: false,
      input,
      colorPath,
      maskPath,
      reason: summarize(error?.message, "alpha 素材の取り込みに失敗しました"),
      elapsedMs: performance.now() - startedAt,
    };
  }
}

export function ensureAlphaIntake(inputPath, options = {}) {
  const key = `${path.resolve(inputPath)}\0force=${options.force === true}`;
  if (inFlight.has(key)) return inFlight.get(key);
  const pending = Promise.resolve().then(() => ensureAlphaIntakeSync(inputPath, options));
  inFlight.set(key, pending);
  void pending.finally(() => inFlight.delete(key));
  return pending;
}

function resolveLayerPath(projectRoot, value) {
  if (typeof value !== "string" || value.length === 0) return null;
  return path.isAbsolute(value) ? value : path.resolve(projectRoot, value);
}

function projectPath(projectRoot, value) {
  const resolvedValue = path.resolve(value);
  const roots = [path.resolve(projectRoot)];
  // 字句 root だけでなく実体 root（realpathSync(projectRoot)）基準でも相対化する。
  // リンク経由のプロジェクト root では、resolver が返す実体パスの派生物が実体 root 配下に
  // なるため、字句 root だけで判定すると「プロジェクト外」と誤判定する。
  try {
    const realRoot = fs.realpathSync(projectRoot);
    if (realRoot !== roots[0]) roots.push(realRoot);
  } catch {
    // 実体を解決できないときは字句 root だけで判定する。
  }
  for (const root of roots) {
    const relative = path.relative(root, resolvedValue);
    if (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      return relative.split(path.sep).join("/");
    }
  }
  return value;
}

function alphaCacheOutputPaths(input, cacheDir) {
  const base = path.basename(input, path.extname(input));
  const hash = createHash("sha256").update(path.resolve(input)).digest("hex").slice(0, 12);
  return {
    colorOut: path.join(cacheDir, `${base}.${hash}.color.mp4`),
    maskOut: path.join(cacheDir, `${base}.${hash}.mask.mp4`),
  };
}

export async function prepareAlphaLayers(edit, {
  projectRoot,
  ensure = ensureAlphaIntake,
  resolveInput = null,
  env = process.env,
} = {}) {
  const layers = Array.isArray(edit?.layers) ? edit.layers : [];
  const resolver = typeof resolveInput === "function"
    ? resolveInput
    : createDeclaredMediaResolver(projectRoot, { env });
  const layerResults = await Promise.all(layers.map(async (layer, index) => {
    if (!layer || typeof layer.src !== "string" || !ALPHA_CONTAINER_PATTERN.test(layer.src)) {
      return { index, layer, candidate: false, ok: true };
    }
    const sourcePath = resolveLayerPath(projectRoot, layer.src);
    let resolved = null;
    try {
      resolved = resolver(layer.id ?? index, { ...layer, path: layer.src });
    } catch (error) {
      resolved = { rejected: true, reason: error?.message ?? String(error) };
    }
    if (resolved?.rejected === true) {
      const reason = `rejected-input: ${resolved.reason ?? "unsafe-input"}`;
      const warning = `layer ${layer.id ?? index}: alpha 取り込みを拒否しました（プロジェクトの許可範囲外または安全でないパスです）: ${resolved.reason ?? "unsafe-input"}`;
      return {
        index, layer, candidate: true, ok: false, warning,
        intake: { ok: false, alpha: null, skipped: false, input: sourcePath, colorPath: null, maskPath: null, reason },
      };
    }
    const resolvedAbsolute = typeof resolved?.absolute === "string" && resolved.absolute !== ""
      ? path.resolve(resolved.absolute)
      : null;
    const input = resolvedAbsolute ?? sourcePath;
    const ensureOptions = { projectRoot };
    if (resolved?.scope === "library" && resolvedAbsolute !== null) {
      const cacheDir = path.join(path.resolve(projectRoot), ".akari", "cache", "media");
      const cacheInspection = inspectColorIntakeCacheDirectory(projectRoot, cacheDir);
      if (!cacheInspection.safe) {
        const reason = `安全でないキャッシュ保存先: ${cacheInspection.reason ?? "unsafe-cache-directory"}`;
        const warning = `layer ${layer.id ?? index}: alpha 取り込みのキャッシュ保存先が安全ではありません: ${cacheInspection.reason ?? "unsafe-cache-directory"}`;
        return {
          index, layer, candidate: true, ok: false, warning,
          intake: { ok: false, alpha: null, skipped: false, input: resolvedAbsolute, colorPath: null, maskPath: null, reason },
        };
      }
      Object.assign(ensureOptions, alphaCacheOutputPaths(resolvedAbsolute, cacheDir));
    }
    const intake = await ensure(input, ensureOptions);
    if (!intake.ok) {
      const warning = `layer ${layer.id ?? index}: alpha 取り込みに失敗したためスキップしました: ${intake.reason}`;
      return { index, layer, candidate: true, ok: false, warning, intake };
    }
    if (!intake.alpha) return { index, layer, candidate: true, ok: true, intake };
    const prepared = {
      ...layer,
      src: projectPath(projectRoot, intake.colorPath),
      mask: layer.mask ?? projectPath(projectRoot, intake.maskPath),
    };
    return { index, layer: prepared, originalLayer: layer, candidate: true, ok: true, intake };
  }));
  const warnings = layerResults.flatMap(result => result.warning ? [result.warning] : []);
  const bakedFailures = layerResults
    .filter(result => !result.ok && isBakedLayer(result.layer))
    .map(result => ({
      id: result.layer?.id ?? null,
      index: result.index,
      reason: result.intake?.reason ?? "alpha intake failed",
    }));
  return {
    edit: { ...edit, layers: layerResults.filter(result => result.ok).map(result => result.layer) },
    warnings,
    layerResults,
    bakedFailures,
  };
}
