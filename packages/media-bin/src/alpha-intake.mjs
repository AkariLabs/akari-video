import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { extractFragmentAssetReferences } from "../../render-cut/src/fragment-assets.mjs";
import {
  createDeclaredMediaResolver,
  enumerateDeclaredRenderInputs,
  extractRuntimeAssetReferences,
  resolveDeclaredMediaEntity,
} from "../../render-cut/src/render-inputs.mjs";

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
const ALPHA_CACHE_VERSION = "alpha-intake-v1";
const ALPHA_DERIVATIVE_KINDS = Object.freeze({ color: "alpha-color", mask: "alpha-mask" });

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

function verifyPair(source, colorPath, maskPath, ffprobe) {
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

function alphaMetaPathFor(output) {
  return `${output}.json`;
}

function readAlphaMeta(output) {
  const metaPath = alphaMetaPathFor(output);
  const status = inspectTerminalFile(metaPath);
  if (status.state === "missing") return { status: "missing", meta: null, metaPath };
  if (status.state === "unsafe") return { status: "unsafe", meta: null, metaPath, reason: status.reason };
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: "invalid", meta: null, metaPath };
    }
    return { status: "ok", meta: parsed, metaPath };
  } catch {
    return { status: "invalid", meta: null, metaPath };
  }
}

function alphaMetaMatches({ meta, kind, input, output }) {
  return meta?.cache_version === ALPHA_CACHE_VERSION
    && meta?.kind === kind
    && typeof meta?.input === "string" && path.resolve(meta.input) === path.resolve(input)
    && typeof meta?.output === "string" && path.resolve(meta.output) === path.resolve(output);
}

function writeAlphaMeta(output, { kind, input, inputStat, extra = {} }) {
  const metaPath = alphaMetaPathFor(output);
  const metaTerminal = inspectTerminalFile(metaPath);
  if (metaTerminal.state === "unsafe") {
    throw new Error(`alpha 取り込みのメタデータの末端が安全ではありません: ${metaTerminal.reason}`);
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
    if (homeDir === null || current !== homeDir) {
      const candidate = path.join(current, ".akari");
      try {
        if (fs.lstatSync(candidate).isDirectory()) return current;
      } catch {
        // 祖先を順に探す。
      }
    }
    if (homeDir !== null && current === homeDir) {
      return path.dirname(path.resolve(input));
    }
    const parent = path.dirname(current);
    if (parent === current) return path.dirname(path.resolve(input));
    current = parent;
  }
}

function addAlphaProtectedPath(set, value, projectRoot, env = process.env) {
  if (typeof value !== "string" || value === "") return;
  const resolved = projectRoot !== null && !path.isAbsolute(value)
    ? path.resolve(projectRoot, value)
    : path.resolve(value);
  set.add(resolved);
  try {
    const real = fs.realpathSync(resolved);
    if (real !== resolved) set.add(real);
    return;
  } catch {
    // 実体がまだ無い / 解決できない宣言パスはライブラリ fallback も確認する。
  }
  if (projectRoot !== null && !path.isAbsolute(value)) {
    try {
      const entity = resolveDeclaredMediaEntity(projectRoot, value, { env });
      if (entity && !entity.rejected && typeof entity.absolute === "string" && entity.absolute !== "") {
        set.add(path.resolve(entity.absolute));
      }
    } catch {
      // 解決できない宣言パスは字句パスだけを守る。
    }
  }
}

function collectDeclaredEditPaths(edit, projectRoot = null) {
  const values = [];
  const add = (value) => { if (typeof value === "string" && value !== "") values.push(value); };
  if (!edit || typeof edit !== "object") return values;
  add(edit?.source?.path);
  const sourcePathById = new Map();
  for (const source of Array.isArray(edit?.sources) ? edit.sources : []) {
    add(source?.path);
    add(source?.proxy);
    if (typeof source?.id === "string" && typeof source?.path === "string") {
      sourcePathById.set(source.id, source.path);
    }
    if (typeof source?.chroma_key?.background === "string" && source.chroma_key.background !== "") {
      add(source.chroma_key.background);
    }
  }
  for (const layer of Array.isArray(edit?.layers) ? edit.layers : []) {
    add(layer?.src);
    add(layer?.mask);
    for (const region of Array.isArray(layer?.regions) ? layer.regions : []) {
      add(region?.maskRef);
    }
  }
  const visitItems = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.source?.path === "string") add(item.source.path);
      if (typeof item.source?.baked === "string") add(item.source.baked);
      if (typeof item.source?.html === "string" && !item.source.html.trimStart().startsWith("<")) {
        add(item.source.html);
      }
      if (typeof item.source?.src === "string" && sourcePathById.has(item.source.src)) {
        add(sourcePathById.get(item.source.src));
      }
      if (typeof item.mask === "string") {
        add(sourcePathById.get(item.mask) ?? item.mask);
      }
      for (const region of Array.isArray(item.regions) ? item.regions : []) {
        if (typeof region?.maskRef === "string") {
          add(sourcePathById.get(region.maskRef) ?? region.maskRef);
        }
      }
      if (item.keyframes && !Array.isArray(item.keyframes) && typeof item.keyframes.path === "string") {
        add(item.keyframes.path);
      }
      if (Array.isArray(item.items)) visitItems(item.items);
    }
  };
  for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) {
    visitItems(track?.items);
  }
  for (const [index, overlay] of (Array.isArray(edit?.overlays) ? edit.overlays : []).entries()) {
    const html = overlay?.html;
    const inline = typeof html === "string" && html.trimStart().startsWith("<");
    const htmlPath = inline
      ? (typeof overlay?.htmlPath === "string" && overlay.htmlPath !== "" ? overlay.htmlPath : null)
      : (typeof html === "string" && html !== "" ? html : null);
    if (htmlPath !== null) add(htmlPath);
    let htmlText = inline ? html : null;
    if (htmlText === null && htmlPath !== null && projectRoot !== null) {
      const candidate = path.isAbsolute(htmlPath) ? path.resolve(htmlPath) : path.resolve(projectRoot, htmlPath);
      if (inspectTerminalFile(candidate).state === "file") {
        try { htmlText = fs.readFileSync(candidate, "utf8"); } catch { htmlText = null; }
      }
    }
    if (htmlText !== null && htmlPath !== null) {
      const role = `overlay:${overlay?.id ?? index}`;
      try {
        for (const ref of extractRuntimeAssetReferences(htmlText, htmlPath, role)) {
          add(ref?.path);
          add(ref?.fallbackPath);
        }
      } catch {
        // 個別の断片エラーで他の宣言済み入力の保護を止めない。
      }
      try {
        for (const ref of extractFragmentAssetReferences(htmlText, htmlPath, role)) {
          add(ref?.path);
        }
      } catch {
        // 同上。
      }
    }
  }
  const audioItemPath = (item) => (typeof item === "string" ? item : item?.path);
  add(audioItemPath(edit?.audio?.bgm));
  for (const role of ["sfx", "narration", "speech"]) {
    for (const item of Array.isArray(edit?.audio?.[role]) ? edit.audio[role] : []) {
      add(audioItemPath(item));
    }
  }
  if (edit?.thumbnail?.path) add(edit.thumbnail.path);
  return values;
}

function addAlphaDeclaredEntry(set, entry, projectRoot, env = process.env) {
  if (typeof entry === "string") {
    addAlphaProtectedPath(set, entry, projectRoot, env);
    return;
  }
  if (!entry || typeof entry !== "object") return;
  if (typeof entry.absolute_path === "string") addAlphaProtectedPath(set, entry.absolute_path, projectRoot, env);
  if (typeof entry.lexical_path === "string") addAlphaProtectedPath(set, entry.lexical_path, projectRoot, env);
  if (typeof entry.path === "string") addAlphaProtectedPath(set, entry.path, projectRoot, env);
}

async function resolveAlphaProtectedPaths({ projectRoot, edit, declaredInputs, env }) {
  const resolvedRoot = typeof projectRoot === "string" && projectRoot !== ""
    ? path.resolve(projectRoot)
    : null;
  const set = new Set();
  if (Array.isArray(declaredInputs)) {
    for (const entry of declaredInputs) addAlphaDeclaredEntry(set, entry, resolvedRoot, env);
  } else if (edit && typeof edit === "object" && resolvedRoot !== null) {
    let enumerated = null;
    try {
      enumerated = await enumerateDeclaredRenderInputs({ projectRoot: resolvedRoot, edit, env });
    } catch {
      enumerated = null;
    }
    if (Array.isArray(enumerated)) {
      for (const entry of enumerated) addAlphaDeclaredEntry(set, entry, resolvedRoot, env);
    }
  }
  for (const value of collectDeclaredEditPaths(edit, resolvedRoot)) {
    addAlphaProtectedPath(set, value, resolvedRoot, env);
  }
  if (resolvedRoot !== null) {
    const editJsonPath = path.join(resolvedRoot, "edit.json");
    if (inspectTerminalFile(editJsonPath).state === "file") {
      set.add(editJsonPath);
      try {
        const rawEdit = JSON.parse(fs.readFileSync(editJsonPath, "utf8"));
        for (const value of collectDeclaredEditPaths(rawEdit, resolvedRoot)) {
          addAlphaProtectedPath(set, value, resolvedRoot, env);
        }
      } catch {
        // 読み取り途中の不正 JSON 等では渡された edit の宣言集合を使う。
      }
    }
  }
  return set;
}

function normalizeAlphaProtectedPaths(options, projectRoot) {
  const set = new Set();
  const source = options.protectedPaths;
  if (source instanceof Set) {
    for (const value of source) addAlphaProtectedPath(set, value, projectRoot);
  } else if (Array.isArray(source)) {
    for (const entry of source) addAlphaDeclaredEntry(set, entry, projectRoot);
  }
  if (Array.isArray(options.declaredInputs)) {
    for (const entry of options.declaredInputs) addAlphaDeclaredEntry(set, entry, projectRoot);
  }
  return set;
}

function isProtectedAlphaTarget(target, protectedPaths) {
  if (protectedPaths.size === 0) return false;
  const resolved = path.resolve(target);
  if (protectedPaths.has(resolved)) return true;
  try {
    const real = fs.realpathSync(resolved);
    if (real !== resolved && protectedPaths.has(real)) return true;
  } catch {
    // 存在しない派生物は字句パスだけで判定する。
  }
  return false;
}

function alphaCachePathVariant(input, cacheDir, name, attempt) {
  const paths = alphaCacheOutputPaths(input, cacheDir);
  const base = name === "mask" ? paths.maskOut : paths.colorOut;
  if (attempt <= 1) return base;
  const parsed = path.parse(base);
  return path.join(parsed.dir, `${parsed.name}.v${attempt}${parsed.ext}`);
}

function inspectAlphaCandidate(filePath, kind, input) {
  const terminal = inspectTerminalFile(filePath);
  if (terminal.state === "unsafe") {
    throw new Error(`alpha 取り込みの派生物の末端が安全ではありません: ${terminal.reason}`);
  }
  const metaRead = readAlphaMeta(filePath);
  if (metaRead.status === "unsafe") {
    throw new Error(`alpha 取り込みのメタデータの末端が安全ではありません: ${metaRead.reason}`);
  }
  if (terminal.state === "missing") return { state: "missing", info: null };
  if (metaRead.status === "ok" && alphaMetaMatches({ meta: metaRead.meta, kind, input, output: filePath })) {
    return { state: "owned", info: terminal.info };
  }
  return { state: "unconfirmed", info: terminal.info };
}

function ensureAlphaIntakeSync(inputPath, options) {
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
  const protectedPaths = normalizeAlphaProtectedPaths(options, projectRoot);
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
      return true;
    };
    const chooseCacheTarget = (name) => {
      if (projectRoot === null) {
        throw new Error("alpha 取り込みの代替キャッシュ先を決められません（projectRoot がありません）");
      }
      const cacheDir = path.join(projectRoot, ".akari", "cache", "media");
      const inspection = inspectColorIntakeCacheDirectory(projectRoot, cacheDir);
      if (!inspection.safe) {
        throw new Error(`alpha 取り込みのキャッシュ保存先が安全ではありません: ${inspection.reason ?? "unsafe-cache-directory"}`);
      }
      for (let attempt = 1; attempt <= 16; attempt += 1) {
        const candidatePath = alphaCachePathVariant(input, cacheDir, name, attempt);
        if (isProtectedAlphaTarget(candidatePath, protectedPaths)) continue;
        const candidate = inspectAlphaCandidate(candidatePath, ALPHA_DERIVATIVE_KINDS[name], input);
        if (candidate.state === "missing") {
          return { path: candidatePath, writable: true, owned: false, legacy: false, exists: false };
        }
        if (candidate.state === "owned") {
          return { path: candidatePath, writable: true, owned: true, legacy: false, exists: true };
        }
        if (!forceRequested && legacyUsable(name, candidatePath, candidate.info)) {
          return { path: candidatePath, writable: false, owned: false, legacy: true, exists: true };
        }
      }
      throw new Error("alpha 取り込みの代替キャッシュ先を確保できません");
    };
    const chooseTarget = (name, defaultPath) => {
      if (isProtectedAlphaTarget(defaultPath, protectedPaths)) return chooseCacheTarget(name);
      const candidate = inspectAlphaCandidate(defaultPath, ALPHA_DERIVATIVE_KINDS[name], input);
      if (candidate.state === "missing") {
        return { path: defaultPath, writable: true, owned: false, legacy: false, exists: false };
      }
      if (candidate.state === "owned") {
        return { path: defaultPath, writable: true, owned: true, legacy: false, exists: true };
      }
      if (!forceRequested && legacyUsable(name, defaultPath, candidate.info)) {
        return { path: defaultPath, writable: false, owned: false, legacy: true, exists: true };
      }
      return chooseCacheTarget(name);
    };
    const colorTarget = chooseTarget("color", defaultColorPath);
    colorPath = colorTarget.path;
    let maskTarget = null;
    if (!skipMask) {
      maskTarget = chooseTarget("mask", defaultMaskPath);
      maskPath = maskTarget.path;
    }
    if (!forceRequested && !colorTarget.writable && (skipMask || !maskTarget?.writable)) {
      return {
        ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
        maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
      };
    }
    if (colorTarget.writable) fs.mkdirSync(path.dirname(colorPath), { recursive: true });
    if (maskTarget && maskTarget.writable) fs.mkdirSync(path.dirname(maskTarget.path), { recursive: true });
    const lockBase = colorTarget.writable ? colorPath : (maskTarget?.writable ? maskTarget.path : colorPath);
    const lockPath = `${lockBase}.intake.lock`;
    const joinedAnotherProcess = acquireFileLock(lockPath);
    try {
      const readTargetInfo = (target) => {
        if (!target) return null;
        const status = inspectTerminalFile(target.path);
        if (status.state === "unsafe") {
          throw new Error(`alpha 取り込みの派生物の末端が安全ではありません: ${status.reason}`);
        }
        const metaStatus = inspectTerminalFile(alphaMetaPathFor(target.path));
        if (metaStatus.state === "unsafe") {
          throw new Error(`alpha 取り込みのメタデータの末端が安全ではありません: ${metaStatus.reason}`);
        }
        return status.state === "file" ? status.info : null;
      };
      const maskFresh = () => {
        if (skipMask) return true;
        const info = readTargetInfo(maskTarget);
        return Boolean(info && info.mtimeMs >= inputStat.mtimeMs);
      };
      const colorFresh = () => {
        const info = readTargetInfo(colorTarget);
        if (!info || info.mtimeMs < inputStat.mtimeMs) return false;
        if (!/\.mov$/iu.test(input)) return true;
        const source = getSourceFresh();
        if (colorPixelFormatFor(source) !== "yuv444p") return true;
        try { return probeVideo(colorTarget.path, getFfprobe()).pix_fmt === "yuv444p"; } catch { return false; }
      };
      if (!forceRequested && maskFresh() && colorFresh()) {
        return {
          ok: true, alpha: true, skipped: true, input, colorPath, maskPath,
          maskFormat: MASK_FORMAT, reason: null, elapsedMs: performance.now() - startedAt,
        };
      }
      const source = getSourceFresh();
      if (!source.has_alpha) {
        return { ok: true, alpha: false, skipped: true, input, colorPath: input, maskPath: null, reason: null, elapsedMs: performance.now() - startedAt };
      }
      const force = forceRequested && !joinedAnotherProcess;
      const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
      const ffprobe = getFfprobe();
      let maskResult = { ok: true, skipped: true, path: skipMask ? null : maskPath };
      if (!skipMask && maskTarget.writable) {
        maskResult = (options.ensureMask ?? ensureMask)(input, {
          out: maskPath, force, ffmpeg, ffprobe,
        });
        if (!maskResult.ok) throw new Error(maskResult.reason);
      }
      const colorResult = colorTarget.writable
        ? ensureColor(input, source, { output: colorPath, ffmpeg, ffprobe, force })
        : { skipped: true };
      const probe = verifyPair(source, colorPath, skipMask ? null : maskPath, ffprobe);
      const maybeWriteMeta = (name, target, result) => {
        if (!target || !target.writable) return;
        if (target.owned && result.skipped) return;
        writeAlphaMeta(target.path, {
          kind: ALPHA_DERIVATIVE_KINDS[name],
          input,
          inputStat,
          extra: name === "mask" ? { mask_format: MASK_FORMAT } : {},
        });
      };
      maybeWriteMeta("mask", maskTarget, maskResult);
      maybeWriteMeta("color", colorTarget, colorResult);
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
      releaseFileLock(lockPath);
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
  const protectedKey = [...normalizeAlphaProtectedPaths(options, projectRoot || null)].sort().join("\0");
  return [
    input,
    `force=${options.force === true}`,
    `skipMask=${skipMask}`,
    `colorOut=${colorOut}`,
    `maskOut=${maskOut}`,
    `root=${projectRoot}`,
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
    ? await resolveAlphaProtectedPaths({ projectRoot, edit, declaredInputs, env })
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
