import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createDeclaredMediaResolver } from "../../render-cut/src/render-inputs.mjs";

import { ensureMask, probeAlphaSource } from "../../../skills/analyze-footage/bin/person-matte/mask-from-alpha.mjs";
import { MASK_CRF, MASK_FORMAT } from "../../../skills/analyze-footage/bin/person-matte/mask-format.mjs";
import { hasProjectAkariDirectory } from "../../asset-resolver/src/project-root.mjs";
import { resolveFfmpeg, resolveFfprobe } from "./index.mjs";
import { addIntakeProtectedPath, normalizeIntakeProtectedPaths, resolveIntakeProtectedPaths, canonicalIntakePath, inspectIntakeTarget, inspectTerminalFile, intakeMetaPath, isProtectedIntakeTarget, versionedIntakePath } from "./intake-target.mjs";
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
const ALPHA_CACHE_VERSION = "alpha-intake-v1";
export const ALPHA_DERIVATIVE_KINDS = Object.freeze({ color: "alpha-color", mask: "alpha-mask" });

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

function probeVideo(filePath, ffprobe, { countFrames = true } = {}) {
  const status = inspectTerminalFile(filePath);
  if (status.state !== "file") {
    throw new Error(`映像ファイルが通常ファイルではありません: ${filePath}${status.reason ? ` (${status.reason})` : ""}`);
  }
  const result = run(ffprobe, [
    "-v", "error", "-select_streams", "v:0",
    ...(countFrames ? ["-count_frames"] : []),
    "-show_entries", "stream=codec_name,profile,pix_fmt,color_range,width,height,r_frame_rate,nb_frames,nb_read_frames,start_pts,duration",
    "-of", "json", filePath,
  ]);
  if (result.error || result.status !== 0) {
    throw new Error(summarize(result.stderr || result.error?.message, `ffprobe に失敗しました: ${filePath}`));
  }
  const stream = JSON.parse(result.stdout)?.streams?.[0];
  if (!stream) throw new Error(`映像ストリームが見つかりません: ${filePath}`);
  return {
    codec_name: String(stream.codec_name ?? ""),
    profile: String(stream.profile ?? ""),
    pix_fmt: String(stream.pix_fmt ?? ""),
    color_range: String(stream.color_range ?? ""),
    width: Number(stream.width),
    height: Number(stream.height),
    r_frame_rate: String(stream.r_frame_rate ?? ""),
    nb_frames: frameCount(stream),
    start_pts: Number(stream.start_pts ?? 0),
    duration: Number(stream.duration),
  };
}

function verifyPair(source, colorPath, maskPath, ffprobe, verifyOrigins) {
  verifyOrigins();
  const color = probeVideo(colorPath, ffprobe);
  const mask = maskPath === null ? null : probeVideo(maskPath, ffprobe);
  const failures = [];
  const expectedColorFormat = colorPixelFormatFor(source);
  if (color.codec_name !== "h264") failures.push(`color codec=${color.codec_name}`);
  if (color.pix_fmt !== expectedColorFormat) {
    failures.push(`color pix_fmt=${color.pix_fmt} (expected ${expectedColorFormat})`);
  }
  if (mask !== null && mask.codec_name !== "h264") failures.push(`mask codec=${mask.codec_name}`);
  const probes = mask === null ? [["color", color]] : [["color", color], ["mask", mask]];
  for (const [label, probe] of probes) {
    if (probe.width !== source.width || probe.height !== source.height) failures.push(`${label} size mismatch`);
    if (probe.r_frame_rate !== source.r_frame_rate) failures.push(`${label} fps mismatch`);
    if (probe.nb_frames !== source.nb_frames) failures.push(`${label} frame count mismatch`);
    if (probe.start_pts !== 0) failures.push(`${label} start_pts=${probe.start_pts}`);
    if (Number.isFinite(source.duration) && Number.isFinite(probe.duration)
      && Math.abs(probe.duration - source.duration) > 1 / source.fps + 1e-9) {
      failures.push(`${label} duration mismatch`);
    }
  }
  if (mask !== null && (color.nb_frames !== mask.nb_frames || color.r_frame_rate !== mask.r_frame_rate)) {
    failures.push("color/mask timeline mismatch");
  }
  if (failures.length > 0) throw new Error(`alpha 取り込み結果の検証に失敗しました: ${failures.join(", ")}`);
  return { color, mask };
}

export function alphaMetaMatches({ meta, kind, input, output }) {
  return meta?.cache_version === ALPHA_CACHE_VERSION
    && meta?.kind === kind
    && Number.isFinite(meta.input_size) && Number.isFinite(meta.input_mtime_ms)
    && typeof meta.input === "string" && canonicalIntakePath(meta.input) === canonicalIntakePath(input)
    && typeof meta.output === "string" && canonicalIntakePath(meta.output) === canonicalIntakePath(output);
}

function writeAlphaMeta(output, { kind, input, inputStat, protectedPaths, extra = {} }) {
  const metaPath = intakeMetaPath(output);
  const existing = inspectAlphaCandidate(output, kind, input, protectedPaths);
  if (existing.state !== "missing" && existing.state !== "owned") {
    throw new Error(`alpha 取り込みのメタデータを置き換えられません: ${metaPath}`);
  }
  const temporary = `${metaPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify({
      cache_version: ALPHA_CACHE_VERSION,
      kind,
      input: path.resolve(input),
      output: path.resolve(output),
      input_size: inputStat.size,
      input_mtime_ms: inputStat.mtimeMs,
      ...extra,
      created_at: new Date().toISOString(),
    }, null, 2)}\n`, "utf8");
    fs.renameSync(temporary, metaPath);
  } finally {
    fs.rmSync(temporary, { force: true });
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
    : (inferProjectRootFromPath(colorPath) ?? (maskPath ? inferProjectRootFromPath(maskPath) : null));
  if (projectRoot === null) return { safe: true, reason: null };
  const colorInspection = inspectColorIntakeCacheDirectory(projectRoot, path.dirname(colorPath));
  if (!colorInspection.safe) return colorInspection;
  if (maskPath !== null && path.dirname(maskPath) !== path.dirname(colorPath)) {
    const maskInspection = inspectColorIntakeCacheDirectory(projectRoot, path.dirname(maskPath));
    if (!maskInspection.safe) return maskInspection;
  }
  return colorInspection;
}


function resolveAlphaProjectRoot(options, input, outputs) {
  if (typeof options.projectRoot === "string" && options.projectRoot !== "") {
    return path.resolve(options.projectRoot);
  }
  for (const output of outputs) {
    if (typeof output !== "string") continue;
    const inferred = inferProjectRootFromPath(output);
    if (inferred !== null) return inferred;
  }
  let homeDir = null;
  try {
    homeDir = path.resolve(os.homedir());
  } catch {
    homeDir = null;
  }
  let current = path.dirname(path.resolve(input));
  for (;;) {
    if (inspectTerminalFile(path.join(current, "edit.json")).state === "file") {
      return current;
    }
    if ((homeDir === null || current !== homeDir) && hasProjectAkariDirectory(current, options.env ?? process.env)) {
      return current;
    }
    if (homeDir !== null && current === homeDir) {
      return path.dirname(path.resolve(input));
    }
    const parent = path.dirname(current);
    if (parent === current) return path.dirname(path.resolve(input));
    current = parent;
  }
}

function inspectAlphaCandidate(output, kind, input, protectedPaths) {
  const candidate = inspectIntakeTarget(output, {
    protectedPaths,
    ownsMeta: (meta) => alphaMetaMatches({ meta, kind, input, output }),
  });
  if (candidate.state === "unsafe") {
    throw new Error(`alpha 取り込みの末端が安全ではありません: ${candidate.reason}`);
  }
  return candidate;
}

function hasAmbiguousLegacySource(input) {
  const { dir, name } = path.parse(input);
  const actualInput = canonicalIntakePath(input);
  return fs.readdirSync(dir).some((entry) =>
    ALPHA_CONTAINER_PATTERN.test(entry) && path.parse(entry).name === name
      && canonicalIntakePath(path.join(dir, entry)) !== actualInput);
}

// Successful legacy checks are immutable and tied to both file identities.
function legacyConfirmation(input, output, kind, projectRoot, protectedPaths) {
  const cacheDir = path.join(projectRoot, ".akari", "cache", "media");
  if (!inspectColorIntakeCacheDirectory(projectRoot, cacheDir).safe) return null;
  const stamp = (file) => {
    const stat = fs.statSync(file, { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String);
  };
  const content = JSON.stringify({
    version: 1,
    kind,
    input: canonicalIntakePath(input),
    output: canonicalIntakePath(output),
    inputStat: stamp(input),
    outputStat: stamp(output),
  });
  const key = createHash("sha256").update(content).digest("hex");
  const record = path.join(cacheDir, `alpha-legacy-${key}.json`);
  if (isProtectedIntakeTarget(record, protectedPaths)) return null;
  const state = inspectTerminalFile(record).state;
  return { cacheDir, record, content, state };
}

function rememberLegacyConfirmation(confirmation) {
  if (confirmation?.state !== "missing") return;
  try {
    fs.mkdirSync(confirmation.cacheDir, { recursive: true });
    // An interrupted or concurrent write cannot replace another file.
    fs.writeFileSync(confirmation.record, confirmation.content, { encoding: "utf8", flag: "wx" });
  } catch {
    // Compatibility checks still work when the optional cache is read-only.
  }
}

function ensureAlphaIntakeSync(inputPath, options, retry = 0, inspectOnly = false) {
  const startedAt = performance.now();
  const input = path.resolve(inputPath);
  const defaultColorPath = path.resolve(options.colorOut ?? colorPathFor(input));
  const defaultMaskPath = path.resolve(options.maskOut ?? alphaMaskPathFor(input));
  const skipMask = options.skipMask === true;
  let colorPath = defaultColorPath;
  let maskPath = skipMask ? null : defaultMaskPath;
  const failure = (reason, extra = {}) => ({
    ok: false,
    alpha: null,
    skipped: false,
    input,
    colorPath,
    maskPath,
    reason,
    elapsedMs: performance.now() - startedAt,
    ...extra,
  });
  const cacheInspection = inspectAlphaCacheDestination(
    input,
    defaultColorPath,
    skipMask ? null : defaultMaskPath,
    options,
  );
  if (!cacheInspection.safe) {
    return failure(`alpha 取り込みのキャッシュ保存先が安全ではありません: ${cacheInspection.reason ?? "unsafe-cache-directory"}`);
  }
  const projectRoot = resolveAlphaProjectRoot(
    options,
    input,
    skipMask ? [defaultColorPath] : [defaultColorPath, defaultMaskPath],
  );
  const protectedPaths = normalizeIntakeProtectedPaths(options, projectRoot);
  addIntakeProtectedPath(protectedPaths, input, projectRoot);
  const forceRequested = options.force === true;
  try {
    const inputStat = fs.statSync(input);
    if (!inputStat.isFile()) throw new Error(`入力が通常ファイルではありません: ${input}`);
    let ffprobeCache = null;
    const getFfprobe = () => {
      if (ffprobeCache === null) ffprobeCache = options.ffprobe ?? resolveFfprobe();
      return ffprobeCache;
    };
    let probedSource = null;
    const getSourceFresh = () => {
      if (probedSource === null) {
        probedSource = (options.probe ?? probeAlphaSource)(input, { ffprobe: getFfprobe() });
      }
      return probedSource;
    };
    const legacyUsable = (name, outputPath, info) => {
      if (!info || !info.isFile() || info.isSymbolicLink()) return false;
      if (info.mtimeMs < inputStat.mtimeMs) return false;
      let confirmation;
      try {
        confirmation = legacyConfirmation(input, outputPath, name, projectRoot, protectedPaths);
        if (confirmation?.state === "file"
          && fs.readFileSync(confirmation.record, "utf8") === confirmation.content) return true;
      } catch {
        // A cache miss or a changed file still has to pass the original probe.
      }
      let source;
      try { source = getSourceFresh(); } catch { return false; }
      if (!source?.has_alpha) return false;
      let probe;
      try { probe = probeVideo(outputPath, getFfprobe()); } catch { return false; }
      if (probe.codec_name !== "h264") return false;
      if (name === "color") {
        if (probe.pix_fmt !== colorPixelFormatFor(source)) return false;
      } else {
        if (probe.profile !== "High" || probe.color_range !== "pc") return false;
      }
      if (probe.width !== source.width || probe.height !== source.height) return false;
      if (probe.r_frame_rate !== source.r_frame_rate) return false;
      if (source.nb_frames !== null && probe.nb_frames !== source.nb_frames) return false;
      if (probe.start_pts !== 0) return false;
      if (Number.isFinite(source.duration) && Number.isFinite(probe.duration)
        && Math.abs(probe.duration - source.duration) > 1 / source.fps + 1e-9) {
        return false;
      }
      if (!inspectOnly) rememberLegacyConfirmation(confirmation);
      return true;
    };
    const alias = typeof options.legacyAlias === "string" ? path.resolve(options.legacyAlias) : null;
    const legacyAlias = alias && alias !== input && canonicalIntakePath(alias) === canonicalIntakePath(input)
      && inspectColorIntakeCacheDirectory(projectRoot, path.dirname(alias)).safe ? alias : null;
    const ambiguityByInput = new Map();
    const legacyHasConflict = (name, output, aliasInput = null) => {
      const legacyInput = aliasInput ?? input;
      if (!ambiguityByInput.has(legacyInput)) {
        ambiguityByInput.set(legacyInput, hasAmbiguousLegacySource(legacyInput));
      }
      if (ambiguityByInput.get(legacyInput)) return true;
      if (skipMask) return false;
      const match = name === "color" ? "mask" : "color";
      const adjacent = output === (name === "color" ? defaultColorPath : defaultMaskPath);
      const companion = aliasInput ? outputPathFor(aliasInput, match)
        : adjacent ? (name === "color" ? defaultMaskPath : defaultColorPath)
          : output.replace(new RegExp(`\\.${name}(\\.v[0-9]+)?\\.mp4$`, "u"), `.${match}$1.mp4`);
      if (companion === output) return false;
      const { meta } = inspectIntakeTarget(companion, { protectedPaths, ownsMeta: () => false });
      return meta?.cache_version === ALPHA_CACHE_VERSION && typeof meta.input === "string"
        && canonicalIntakePath(meta.input) !== canonicalIntakePath(input);
    };
    const chooseTarget = (name, defaultPath) => {
      const kind = ALPHA_DERIVATIVE_KINDS[name];
      const inspect = (output) => inspectAlphaCandidate(output, kind, input, protectedPaths);
      const select = (output, candidate, aliasInput = null) => {
        if (!aliasInput && (candidate.state === "missing" || candidate.state === "owned")) {
          return { path: output, kind, writable: true };
        }
        if (candidate.state === "legacy" && !forceRequested
          && !legacyHasConflict(name, output, aliasInput) && legacyUsable(name, output, candidate.info)) {
          return { path: output, kind, writable: false };
        }
        return null;
      };
      const defaultCandidate = inspect(defaultPath);
      if (legacyAlias && defaultCandidate.state !== "owned") {
        // Older projects may have picked the sidecar name from the declared alias.
        const aliasOutput = outputPathFor(legacyAlias, name);
        const aliasCandidate = inspectIntakeTarget(aliasOutput, { protectedPaths, ownsMeta: () => false });
        const selected = select(aliasOutput, aliasCandidate, legacyAlias);
        if (selected) return selected;
      }
      const adjacent = select(defaultPath, defaultCandidate);
      if (adjacent) return adjacent;
      const cacheDir = path.join(projectRoot, ".akari", "cache", "media");
      const inspection = inspectColorIntakeCacheDirectory(projectRoot, cacheDir);
      if (!inspection.safe) {
        throw new Error(`alpha 取り込みのキャッシュ保存先が安全ではありません: ${inspection.reason ?? "unsafe-cache-directory"}`);
      }
      const outputs = alphaCacheOutputPaths(input, cacheDir);
      const base = name === "mask" ? outputs.maskOut : outputs.colorOut;
      for (let attempt = 1; attempt <= 16; attempt += 1) {
        const output = versionedIntakePath(base, attempt);
        const candidate = select(output, inspect(output));
        if (candidate) return candidate;
      }
      throw new Error("alpha 取り込みの代替キャッシュ先を確保できません");
    };
    const colorTarget = chooseTarget("color", defaultColorPath);
    colorPath = colorTarget.path;
    const maskTarget = skipMask ? null : chooseTarget("mask", defaultMaskPath);
    maskPath = maskTarget?.path ?? null;
    const colorFiles = [colorPath, intakeMetaPath(colorPath)].map(canonicalIntakePath);
    if (maskPath && [maskPath, intakeMetaPath(maskPath)].some(file => colorFiles.includes(canonicalIntakePath(file)))) {
      throw new Error("alpha 取り込みの色とマスクの出力先が重複しています");
    }
    const targets = maskTarget ? [colorTarget, maskTarget] : [colorTarget];
    if (inspectOnly) return { ok: true, colorPath, maskPath };
    const locks = targets.filter((target) => target.writable)
      .map((target) => `${canonicalIntakePath(target.path)}.intake.lock`).sort();
    const readStates = () => new Map(targets.map((target) => [
      target, inspectAlphaCandidate(target.path, target.kind, input, protectedPaths),
    ]));
    const stillOwned = (target) => {
      const current = inspectAlphaCandidate(target.path, target.kind, input, protectedPaths);
      return target.writable ? current.state === "owned" : current.state === "legacy";
    };
    const verifyOrigins = () => {
      if (!targets.every(stillOwned)) throw new Error("alpha 取り込みの色とマスクの入力を確認できません");
    };
    const needsRefresh = ({ meta }) => Boolean(meta && (meta.pending === true
      || meta.input_size !== inputStat.size || meta.input_mtime_ms !== inputStat.mtimeMs));
    const targetFresh = (target, candidate) => candidate.state === (target.writable ? "owned" : "legacy")
      && candidate.info.mtimeMs >= inputStat.mtimeMs && !needsRefresh(candidate);
    const pairFresh = (states) => {
      if (forceRequested || !targets.every((target) => targetFresh(target, states.get(target)))) return false;
      if (!colorTarget.writable || !/\.mov$/iu.test(input)) return true;
      const source = probedSource ?? (options.probe ?? probeAlphaSource)(input, { ffprobe: getFfprobe(), countFrames: false });
      if (colorPixelFormatFor(source) !== "yuv444p") return true;
      try {
        return probeVideo(colorTarget.path, getFfprobe(), { countFrames: false }).pix_fmt === "yuv444p";
      } catch {
        return false;
      }
    };
    const cachedPair = () => ({
      ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
      maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
    });
    const unlocked = () => locks.every((lock) => fs.lstatSync(lock, { throwIfNoEntry: false }) === undefined);
    if (!forceRequested && unlocked() && pairFresh(readStates()) && targets.every(stillOwned) && unlocked()) {
      return cachedPair();
    }
    const acquired = [];
    let joinedAnotherProcess = false;
    try {
      for (const lock of locks) {
        fs.mkdirSync(path.dirname(lock), { recursive: true });
        joinedAnotherProcess = acquireFileLock(lock) || joinedAnotherProcess;
        acquired.push(lock);
      }
      const states = readStates();
      const compatible = (target) => {
        const state = states.get(target).state;
        return target.writable ? (state === "missing" || state === "owned") : state === "legacy";
      };
      if (!targets.every(compatible)) {
        if (retry >= 15) throw new Error("alpha 取り込みの出力先が変更されました");
        for (const lock of acquired.splice(0).reverse()) releaseFileLock(lock);
        return ensureAlphaIntakeSync(inputPath, options, retry + 1);
      }
      if (pairFresh(states)) {
        verifyOrigins();
        return cachedPair();
      }
      const source = getSourceFresh();
      if (!source.has_alpha) {
        return { ok: true, alpha: false, skipped: true, input, colorPath: input, maskPath: null, reason: null, elapsedMs: performance.now() - startedAt };
      }
      const force = forceRequested && !joinedAnotherProcess;
      const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
      const ffprobe = getFfprobe();
      const mark = (target, pending = false) => writeAlphaMeta(target.path, {
        kind: target.kind,
        input,
        inputStat,
        protectedPaths,
        extra: {
          ...(target === maskTarget ? { mask_format: MASK_FORMAT } : {}),
          ...(pending ? { pending: true } : {}),
        },
      });
      // Reserve ownership before publishing a new MP4 so another intake cannot
      // mistake a partially published pair for unmarked legacy media.
      for (const target of targets) {
        const state = states.get(target);
        if (state.state === "missing" && !state.meta) mark(target, true);
      }
      let maskResult = { ok: true, skipped: true, path: skipMask ? null : maskPath };
      if (!skipMask && maskTarget.writable) {
        maskResult = (options.ensureMask ?? ensureMask)(input, {
          out: maskPath, force: force || needsRefresh(states.get(maskTarget)), ffmpeg, ffprobe,
        });
        if (!maskResult.ok) throw new Error(maskResult.reason);
      }
      const colorResult = colorTarget.writable
        ? ensureColor(input, source, { output: colorPath, ffmpeg, ffprobe, force: force || needsRefresh(states.get(colorTarget)) })
        : { skipped: true };
      const probe = verifyPair(source, colorPath, skipMask ? null : maskPath, ffprobe, verifyOrigins);
      if (!maskResult.skipped) mark(maskTarget);
      if (!colorResult.skipped) mark(colorTarget);
      return {
        ok: true,
        alpha: true,
        skipped: Boolean(maskResult.skipped && colorResult.skipped),
        input,
        colorPath,
        maskPath,
        maskFormat: MASK_FORMAT,
        reason: null,
        elapsedMs: performance.now() - startedAt,
        probe,
      };
    } finally {
      for (const lock of acquired.reverse()) releaseFileLock(lock);
    }
  } catch (error) {
    return failure(summarize(error?.message, "alpha 素材の取り込みに失敗しました"));
  }
}

function alphaInFlightKey(inputPath, options) {
  const input = path.resolve(inputPath);
  const skipMask = options.skipMask === true;
  const colorOut = typeof options.colorOut === "string" && options.colorOut !== "" ? path.resolve(options.colorOut) : "";
  const maskOut = !skipMask && typeof options.maskOut === "string" && options.maskOut !== "" ? path.resolve(options.maskOut) : "";
  const projectRoot = typeof options.projectRoot === "string" && options.projectRoot !== "" ? path.resolve(options.projectRoot) : "";
  const protectedKey = [...normalizeIntakeProtectedPaths(options, projectRoot || null)].sort().join("\0");
  return [
    input,
    `force=${options.force === true}`,
    `skipMask=${skipMask}`,
    `colorOut=${colorOut}`,
    `maskOut=${maskOut}`,
    `root=${projectRoot}`,
    `legacyAlias=${options.legacyAlias ?? ""}`,
    `protected=${createHash("sha256").update(protectedKey).digest("hex").slice(0, 16)}`,
  ].join("\0");
}

export function ensureAlphaIntake(inputPath, options = {}) {
  const key = alphaInFlightKey(inputPath, options);
  if (inFlight.has(key)) return inFlight.get(key);
  const pending = Promise.resolve().then(() => ensureAlphaIntakeSync(inputPath, options));
  inFlight.set(key, pending);
  void pending.finally(() => inFlight.delete(key));
  return pending;
}

// Use the same selection rules as intake, without recording ownership or acquiring locks.
export function inspectAlphaIntakeTargets(inputPath, options = {}) {
  const result = ensureAlphaIntakeSync(inputPath, options, 0, true);
  if (!result.ok) return [];
  return result.maskPath === null ? [result.colorPath] : [result.colorPath, result.maskPath];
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
  const hash = createHash("sha256").update(canonicalIntakePath(input)).digest("hex").slice(0, 12);
  return {
    colorOut: path.join(cacheDir, `${base}.${hash}.color.mp4`),
    maskOut: path.join(cacheDir, `${base}.${hash}.mask.mp4`),
  };
}

export async function prepareAlphaLayers(edit, {
  projectRoot,
  ensure = ensureAlphaIntake,
  resolveInput = null,
  declaredInputs = null,
  env = process.env,
} = {}) {
  const layers = Array.isArray(edit?.layers) ? edit.layers : [];
  const hasCandidate = layers.some(
    (layer) => layer && typeof layer.src === "string" && ALPHA_CONTAINER_PATTERN.test(layer.src),
  );
  const resolver = typeof resolveInput === "function"
    ? resolveInput
    : createDeclaredMediaResolver(projectRoot, { env });
  const protectedPaths = hasCandidate
    ? await resolveIntakeProtectedPaths({ projectRoot, edit, declaredInputs, env })
    : new Set();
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
    const ensureOptions = {
      projectRoot,
      protectedPaths,
      ...(typeof layer.mask === "string" && layer.mask !== "" ? { skipMask: true } : {}),
    };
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
    if (resolved?.scope !== "library" && sourcePath !== input) ensureOptions.legacyAlias = sourcePath;
    const intake = await ensure(input, ensureOptions);
    if (!intake.ok) {
      const warning = `layer ${layer.id ?? index}: alpha 取り込みに失敗したためスキップしました: ${intake.reason}`;
      return { index, layer, candidate: true, ok: false, warning, intake };
    }
    if (!intake.alpha) return { index, layer, candidate: true, ok: true, intake };
    const prepared = {
      ...layer,
      src: projectPath(projectRoot, intake.colorPath),
      mask: layer.mask ?? (intake.maskPath ? projectPath(projectRoot, intake.maskPath) : undefined),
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
