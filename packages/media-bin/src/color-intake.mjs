// 取り込み時の色の揃え方（Station 10-b / task 2026-10-22-intake-color-tag）。
//
// 元ファイルは書き換えない。代わりに `.akari/cache/media/` の下へ派生物を作り、描く側
// （render-cut / preview-server / frame-engine）はそのパスを読む。
//
// 1. タグなし H.264 → `h264_metadata` のビットストリームフィルタで BT.709 limited の VUI だけを
//    書いたサイドカー（`-c copy`）。画の NAL は変えない（`nalPayloadSha256` で確認できる）。
// 2. ブラウザ（WebCodecs）が復号できない形式（ProRes / DNxHR / HEVC 等）→ 既存の proxy レシピ
//    （GOP 1 秒・`proxy-recipe.json`）で H.264 yuv420p BT.709 limited（タグ付き）へ変換。
// 3. Linux の書き出し → 画質と入力のタイムスタンプを優先する別レシピで中間ファイルを作る。
//
// 派生物は入力 sha256 でキャッシュし、変換完了後に公開する。

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  addIntakeProtectedPath,
  canonicalIntakePath,
  inspectIntakeTarget,
  inspectTerminalFile,
  intakeMetaPath,
  normalizeIntakeProtectedPaths,
  resolveIntakeProtectedPaths,
  versionedIntakePath,
} from "./intake-target.mjs";
import { packagedBinaryPath, vendorBinaryPath } from "./binary-manifest.mjs";
import { resolveFfmpeg, resolveFfprobe } from "./index.mjs";
import { parseFrameRate, previewProxyVideoArgs } from "./proxy-recipe.mjs";

export const TAGGED_SUFFIX = ".tagged.mp4";
export const BROWSER_PROXY_SUFFIX = ".color-proxy.mp4";
const CACHE_VERSION = "color-intake-v1";
// H.264 の VUI: primaries=1 / transfer=1 / matrix=1（いずれも BT.709）・video_full_range_flag=0（tv）。
const H264_BT709_LIMITED_BSF = [
  "h264_metadata=colour_primaries=1",
  "transfer_characteristics=1",
  "matrix_coefficients=1",
  "video_full_range_flag=0",
].join(":");

export const EXPECTED_COLOR = Object.freeze({
  matrix: "bt709",
  primaries: "bt709",
  trc: "bt709",
  range: "tv",
});

const LOCK_STALE_MS = 30 * 60 * 1000;
const LOCK_WAIT_MS = 10 * 60 * 1000;

// WebCodecs が（少なくとも一般的な Chromium で）そのまま復号できる組み合わせだけを true にする。
// H.264 の 10bit / 4:4:4、HEVC、ProRes、DNxHR は proxy 経路へ回す。
const BROWSER_PIX_FMTS = new Map([
  ["h264", new Set(["yuv420p", "yuvj420p"])],
  ["vp8", null],
  ["vp9", new Set(["yuv420p", "yuv420p10le"])],
  ["av1", new Set(["yuv420p", "yuv420p10le"])],
]);

// frame-engine の codec プローブ（moov から fourcc を読み WebCodecs で実力判定）に任せられる
// コーデック。これらは「ブラウザが復号できる」表とは別で、10bit H.264 / HEVC も含む。
// プレビューは分岐点どおり元素材を渡し、復号できないときだけ frame-engine / preview-server の
// 既存 proxy 経路へ落とす（color-intake が先回りして非可逆 proxy に差し替えない）。
const PROBE_CODECS = new Set(["h264", "hevc", "vp8", "vp9", "av1"]);
const ALPHA_CAPABLE_CONTAINER = /\.(?:webm|mov)$/iu;
const EXPORT_INTERMEDIATE_RECIPE = "h264-export-v2";

// `proxyPolicy`:
// - "always"（既定・従来）: ブラウザが復号できない形式は color-intake の H.264 proxy にする。
// - "probe-aware"（プレビュー）: codec プローブに任せられる形式は元素材のまま。
// - "never"（書き出し）: proxy を作らない（許すのはタグ付き H.264 のサイドカーだけ）。
export const PROXY_POLICIES = Object.freeze(["always", "probe-aware", "never"]);

function normalizeProxyPolicy(value) {
  return PROXY_POLICIES.includes(value) ? value : "always";
}

const intakeQueues = new Map();

function summarize(value, fallback) {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text ? text.slice(0, 1000) : fallback;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256FileSync(filePath) {
  const hash = createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const read = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (read <= 0) break;
      hash.update(chunk.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function shortHash(value) {
  return sha256(value).slice(0, 12);
}

function streamFromProbe(probe) {
  if (!probe || typeof probe !== "object") return null;
  if (Array.isArray(probe.streams)) {
    return probe.streams.find((stream) => stream?.codec_type === "video")
      ?? probe.streams.find((stream) => typeof stream?.codec_name === "string")
      ?? null;
  }
  return typeof probe.codec_name === "string" ? probe : null;
}

/**
 * ffprobe の映像ストリーム（または `{ streams: [...] }`）から色の状態を分類する純関数。
 *
 * @returns {{
 *   tagged: boolean,
 *   matrix: string|null,
 *   primaries: string|null,
 *   trc: string|null,
 *   range: string|null,
 *   browserDecodable: boolean,
 *   codec: string|null,
 *   pixFmt: string|null,
 *   reason: string,
 * }}
 */
export function classifyVideoColor(probe) {
  const stream = streamFromProbe(probe);
  if (stream === null) {
    return {
      tagged: false,
      matrix: null,
      primaries: null,
      trc: null,
      range: null,
      browserDecodable: false,
      codec: null,
      pixFmt: null,
      reason: "no-video-stream",
    };
  }
  const codec = typeof stream.codec_name === "string" && stream.codec_name !== ""
    ? stream.codec_name
    : null;
  const pixFmt = typeof stream.pix_fmt === "string" && stream.pix_fmt !== ""
    ? stream.pix_fmt
    : null;
  const matrix = nonEmpty(stream.color_space);
  const primaries = nonEmpty(stream.color_primaries);
  const trc = nonEmpty(stream.color_transfer);
  const range = nonEmpty(stream.color_range);
  const tagged = matrix !== null && primaries !== null && trc !== null && range !== null;
  const browserDecodable = isBrowserDecodable(codec, pixFmt);
  let reason;
  if (!browserDecodable) reason = "browser-undecodable";
  else if (!tagged) reason = "untagged";
  else reason = "tagged";
  return { tagged, matrix, primaries, trc, range, browserDecodable, codec, pixFmt, reason };
}

function nonEmpty(value) {
  return typeof value === "string" && value !== "" ? value : null;
}

function isBrowserDecodable(codec, pixFmt) {
  if (codec === null) return false;
  if (!BROWSER_PIX_FMTS.has(codec)) return false;
  const formats = BROWSER_PIX_FMTS.get(codec);
  if (formats === null) return true;
  return pixFmt !== null && formats.has(pixFmt);
}

export function exportIntermediatePolicy({ platform = process.platform, env = process.env } = {}) {
  if (platform !== "linux") return "never";
  const mode = env.AKARI_EXPORT_INTERMEDIATE;
  return mode === "always" || mode === "never" ? mode : "auto";
}

/** Linux Electron のソフトウェア復号で扱える組み合わせを基準にする。 */
export function exportIntermediateReason(probe, options) {
  const policy = exportIntermediatePolicy(options);
  const color = classifyVideoColor(probe);
  if (policy === "never" || !color.codec) return null;
  if (options?.alphaLayer && hasVideoAlpha(probe)) return null;
  if (policy === "always") return "forced";
  return color.browserDecodable ? null : "linux-decoder-unsupported";
}

export function hasVideoAlpha(probe) {
  const stream = streamFromProbe(probe);
  const alphaMode = stream?.alpha_mode ?? Object.entries(stream?.tags ?? {})
    .find(([name]) => name.toLowerCase() === "alpha_mode")?.[1];
  return String(alphaMode) === "1"
    || /^(?:yuva|gbrap|rgba|bgra|argb|abgr|ayuv|vuya|ya(?:8|16))/u.test(stream?.pix_fmt ?? "");
}

export function hasOddVideoDimensions(video) {
  return video.width % 2 === 1 || video.height % 2 === 1;
}

export function exportSourceLayerUsage(projectedEdit, id, sourcePath, maskIds) {
  const declared = path.normalize(sourcePath);
  const matchingLayers = (projectedEdit.layers ?? []).filter(layer =>
    typeof layer?.src === "string" && path.normalize(layer.src) === declared);
  const layer = matchingLayers.length > 0;
  const hasCut = (projectedEdit.cuts ?? []).some(cut => cut?.src === id);
  const alphaLayer = layer && ALPHA_CAPABLE_CONTAINER.test(sourcePath) && !hasCut;
  return { alphaLayer, alphaLayerConflict: maskIds?.has(id) || (layer && !alphaLayer) };
}

function exportPixelFormatChanges(pixFmt) {
  const changes = [];
  if (/(?:9|10|12|14|16)(?:le|be)$/u.test(pixFmt) || /^(?:p0[013][026]|rgb48|bgr48)/u.test(pixFmt)) {
    changes.push("bit-depth");
  }
  if (!/^yuvj?420|^(?:nv12|nv21|p0)/u.test(pixFmt)) changes.push("chroma-subsampling");
  return changes;
}

export function taggedSidecarPathFor(input, cacheDir) {
  const resolved = path.resolve(input);
  const base = path.basename(resolved, path.extname(resolved));
  return path.join(cacheDir ?? defaultCacheDir(resolved), `${base}.${shortHash(resolved)}${TAGGED_SUFFIX}`);
}

export function browserProxyPathFor(input, cacheDir) {
  const resolved = path.resolve(input);
  const base = path.basename(resolved, path.extname(resolved));
  return path.join(cacheDir ?? defaultCacheDir(resolved), `${base}.${shortHash(resolved)}${BROWSER_PROXY_SUFFIX}`);
}

function defaultCacheDir(input) {
  return path.join(path.dirname(input), ".akari", "cache", "media");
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

function isSameOrInside(root, target) {
  const local = path.relative(root, target);
  return local === "" || (local !== ".." && !local.startsWith(`..${path.sep}`) && !path.isAbsolute(local));
}

// 字句 root と実体 root のどちらからでも target をプロジェクト相対にできる。
// プロジェクト root がシンボリックリンクでも、実体側のパス（resolver が返す隣接パスなど）を
// 「プロジェクト外」と誤判定しない。どちらにも入らなければ null。
function projectRelativePath(projectRoot, target) {
  const lexicalRoot = path.resolve(projectRoot);
  const resolvedTarget = path.resolve(target);
  const roots = [lexicalRoot];
  const targets = [resolvedTarget];
  try {
    const realRoot = fs.realpathSync(lexicalRoot);
    if (realRoot !== lexicalRoot) roots.push(realRoot);
  } catch {
    // 実体 root を解決できない場合は字句 root だけで判定する。
  }
  try {
    const realTarget = fs.realpathSync(resolvedTarget);
    if (realTarget !== resolvedTarget) targets.push(realTarget);
  } catch {
    // 対象がまだ存在しない場合は渡されたパスだけで判定する。
  }
  for (const root of roots) {
    for (const candidate of targets) {
      const relative = path.relative(root, candidate);
      if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        return relative.split(path.sep).join("/");
      }
    }
  }
  return null;
}

/**
 * 色の取り込みの派生物を置くディレクトリ（既定は project の `.akari/cache/media` とその祖先）を
 * 実体で検査する。シンボリックリンクがプロジェクト外を指す・途中がディレクトリでない・
 * 実体を読めないときは `safe: false`（読み取り・ロック・作成を一切行わない）。存在しない
 * 下位ディレクトリはこれから作る予定として安全。部品ベイクの `inspectBakeCacheDirectory()` と
 * 同じ考え方（media-bin から render-cut のベイク実装へ依存しないよう、この場で完結させる）。
 * @returns {{directory: string | null, safe: boolean, reason: string | null}}
 */
export function inspectColorIntakeCacheDirectory(projectRoot, cacheDirectory) {
  if (typeof projectRoot !== "string" || projectRoot === "") {
    return { directory: null, safe: false, reason: "projectRoot is missing" };
  }
  const lexicalRoot = path.resolve(projectRoot);
  const directory = typeof cacheDirectory === "string" && cacheDirectory !== ""
    ? (path.isAbsolute(cacheDirectory) ? path.resolve(cacheDirectory) : path.resolve(lexicalRoot, cacheDirectory))
    : path.resolve(lexicalRoot, ".akari", "cache", "media");
  let root;
  try {
    root = fs.realpathSync(lexicalRoot);
  } catch (error) {
    // プロジェクト root 自体がまだ無い（テストの仮想パス等）なら、キャッシュの祖先も無いので安全。
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { directory, safe: true, reason: null };
    return { directory, safe: false, reason: `project root cannot be resolved: ${error?.message ?? error}` };
  }
  // 保存先は字句 root 配下でも実体 root 配下でも同じ判定にする。実体側へ正規化した相対
  // パスを実体 root から lstat で辿るので、途中のシンボリックリンクがプロジェクト外を
  // 指す場合の拒否（B13）は弱めない。
  let relativeDirectory;
  if (isSameOrInside(lexicalRoot, directory)) {
    relativeDirectory = path.relative(lexicalRoot, directory);
  } else if (isSameOrInside(root, directory)) {
    relativeDirectory = path.relative(root, directory);
  } else {
    return { directory, safe: false, reason: "cache directory escapes the project" };
  }
  const components = relativeDirectory === "" ? [] : relativeDirectory.split(path.sep).filter(Boolean);
  let current = root;
  for (const component of components) {
    const candidate = path.join(current, component);
    let info;
    try {
      info = fs.lstatSync(candidate);
    } catch (error) {
      if (error?.code === "ENOENT") return { directory, safe: true, reason: null };
      return { directory, safe: false, reason: `cannot inspect ${component}: ${error?.message ?? error}` };
    }
    if (info.isSymbolicLink()) {
      let actual;
      try {
        actual = fs.realpathSync(candidate);
      } catch (error) {
        return { directory, safe: false, reason: `${component} symlink cannot be resolved: ${error?.message ?? error}` };
      }
      if (!isSameOrInside(root, actual)) {
        return { directory, safe: false, reason: `${component} symlink points outside the project` };
      }
      let actualInfo;
      try {
        actualInfo = fs.statSync(actual);
      } catch (error) {
        return { directory, safe: false, reason: `${component} cannot be inspected: ${error?.message ?? error}` };
      }
      if (!actualInfo.isDirectory()) {
        return { directory, safe: false, reason: `${component} does not point to a directory` };
      }
      current = actual;
      continue;
    }
    if (!info.isDirectory()) {
      return { directory, safe: false, reason: `${component} is not a directory` };
    }
    current = candidate;
  }
  return { directory, safe: true, reason: null };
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

function inspectCacheForOutput(output, options, { cacheDirectory = null } = {}) {
  let projectRoot = typeof options.projectRoot === "string" && options.projectRoot !== ""
    ? path.resolve(options.projectRoot)
    : null;
  if (projectRoot === null) projectRoot = inferProjectRootFromPath(cacheDirectory ?? options.cacheDir ?? output);
  if (projectRoot === null) return { directory: null, safe: true, reason: null };
  const directory = cacheDirectory
    ?? (typeof options.cacheDir === "string" && options.cacheDir !== "" ? options.cacheDir : path.dirname(output));
  const inspection = inspectColorIntakeCacheDirectory(projectRoot, directory);
  if (!inspection.safe) return inspection;
  const outputDirectory = path.dirname(path.resolve(output));
  if (path.resolve(directory) !== outputDirectory) {
    const outputInspection = inspectColorIntakeCacheDirectory(projectRoot, outputDirectory);
    if (!outputInspection.safe) return outputInspection;
  }
  return inspection;
}

function inspectCacheForInput(inputPath, options) {
  let projectRoot = typeof options.projectRoot === "string" && options.projectRoot !== ""
    ? path.resolve(options.projectRoot)
    : null;
  const defaultDirectory = path.join(path.dirname(path.resolve(inputPath)), ".akari", "cache", "media");
  if (projectRoot === null) {
    projectRoot = inferProjectRootFromPath(options.cacheDir ?? options.out ?? defaultDirectory);
  }
  if (projectRoot === null) return { directory: null, safe: true, reason: null };
  const directory = typeof options.cacheDir === "string" && options.cacheDir !== ""
    ? options.cacheDir
    : (typeof options.out === "string" && options.out !== "" ? path.dirname(options.out) : defaultDirectory);
  return inspectColorIntakeCacheDirectory(projectRoot, directory);
}

function cacheSafetyReason(inspection, label = "色の取り込み") {
  return `${label}のキャッシュ保存先が安全ではありません: ${inspection.reason ?? "unsafe-cache-directory"}`;
}

function probeJson(args, ffprobe, { timeout, spawnImpl = spawnSync } = {}) {
  const result = spawnImpl(ffprobe, args, {
    ...(timeout === undefined ? {} : { timeout, killSignal: "SIGKILL" }),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw Object.assign(new Error(summarize(result.stderr || result.error?.message, "ffprobe に失敗しました")), {
      code: result.error?.code,
    });
  }
  return JSON.parse(result.stdout);
}

/**
 * 映像ストリーム 1 本の色・形式・時間情報を ffprobe で読む。
 * 返す形は `classifyVideoColor` にそのまま渡せる（`codec_type` を含む）。
 */
export function probeVideoColor(filePath, {
  ffprobe, includeRotation = false, includeAudio = false, includeAlpha = false,
  countFrames = false, timeout, spawnImpl,
} = {}) {
  // A bounded probe must also avoid the resolver's unbounded ffprobe -version.
  const command = ffprobe ?? (timeout === undefined ? resolveFfprobe() : process.env.AKARI_FFPROBE_BIN || undefined);
  const rotationEntries = includeRotation ? ":stream_side_data=rotation" : "";
  const tagEntries = includeAlpha ? ":stream_tags" : includeRotation ? ":stream_tags=rotate" : "";
  const args = [
    "-v", "error",
    ...(includeAudio ? [] : ["-select_streams", "v:0"]),
    ...(countFrames ? ["-count_frames"] : []),
    "-show_entries",
    "stream=codec_type,codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate,nb_frames,nb_read_frames,time_base,start_time,duration,color_space,color_transfer,color_primaries,color_range"
      + rotationEntries + tagEntries + ":format=duration",
    "-of", "json",
    filePath,
  ];
  const probeOptions = { timeout, spawnImpl };
  let parsed;
  try {
    parsed = probeJson(args, command ?? "ffprobe", probeOptions);
  } catch (error) {
    if (command !== undefined || error?.code !== "ENOENT") throw error;
    const bundled = [vendorBinaryPath("ffprobe"), packagedBinaryPath("ffprobe")].find(file => fs.existsSync(file));
    if (bundled === undefined) throw error;
    parsed = probeJson(args, bundled, probeOptions);
  }
  const stream = includeAudio ? parsed?.streams?.find(entry => entry.codec_type === "video") : parsed?.streams?.[0];
  if (!stream) return null;
  const formatDuration = Number(parsed?.format?.duration);
  const duration = Number(stream.duration);
  return {
    ...stream,
    codec_type: "video",
    ...(includeAudio ? { audioStreams: parsed.streams.filter(entry => entry.codec_type === "audio").length } : {}),
    streamDuration: Number.isFinite(duration) ? duration : null,
    containerDuration: Number.isFinite(formatDuration) ? formatDuration : null,
    duration: Number.isFinite(duration) ? duration : (Number.isFinite(formatDuration) ? formatDuration : null),
  };
}

function runFfmpeg(args, ffmpeg, label) {
  const result = spawnSync(ffmpeg, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw Object.assign(new Error(summarize(result.stderr || result.error?.message, `${label} に失敗しました`)), {
      code: result.error?.code,
    });
  }
  return result;
}

/**
 * H.264 の Annex B ストリームから、パラメータセット（SPS / PPS）を除いた NAL の sha256。
 * VUI は SPS にだけ入るので、これが一致すれば「画の NAL は同じで VUI だけ違う」と言える。
 *
 * 512MB を超える入力でも `maxBuffer` で失敗しないよう、ffmpeg の stdout を読みながら
 * ストリームで NAL を切り出して hash する（2026-11-19・E8）。
 */
export function nalPayloadSha256(filePath, { ffmpeg, spawnImpl = spawn } = {}) {
  const command = ffmpeg ?? resolveFfmpeg();
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawnImpl(command, [
      "-hide_banner", "-nostdin", "-loglevel", "error",
      "-i", filePath,
      "-map", "0:v:0",
      "-c:v", "copy",
      "-bsf:v", "h264_mp4toannexb",
      "-f", "h264",
      "pipe:1",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const hasher = createNalPayloadHasher();
    let stderr = "";
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    };
    child.stdout?.on("data", (chunk) => hasher.update(chunk));
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", (error) => fail(error));
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      if (code !== 0) {
        rejectPromise(new Error(summarize(stderr, "H.264 の NAL 抽出に失敗しました")));
        return;
      }
      resolvePromise(hasher.digest());
    });
  });
}

/**
 * Annex B の chunk を逐次受け取り、SPS / PPS を除いた NAL を 4 バイト長 + 本体で
 * sha256 に流す。start code が chunk 境界をまたいでも同じ結果になる。
 */
export function createNalPayloadHasher() {
  const hash = createHash("sha256");
  let pending = Buffer.alloc(0);
  let started = false;
  let nalChunks = [];
  let nalBytes = 0;

  const flushNal = () => {
    if (nalBytes > 0) {
      const nal = Buffer.concat(nalChunks, nalBytes);
      const type = nal[0] & 0x1f;
      // type 7 = SPS / 8 = PPS。VUI は SPS に入るので、ここを除いた画の NAL だけを比べる。
      if (type !== 7 && type !== 8) {
        const length = Buffer.allocUnsafe(4);
        length.writeUInt32BE(nal.length, 0);
        hash.update(length);
        hash.update(nal);
      }
    }
    nalChunks = [];
    nalBytes = 0;
  };
  const append = (chunk) => {
    if (chunk.length === 0) return;
    nalChunks.push(chunk);
    nalBytes += chunk.length;
  };
  const findStartCode = (buffer, from) => {
    for (let index = from; index + 2 < buffer.length; index += 1) {
      if (buffer[index] !== 0 || buffer[index + 1] !== 0) continue;
      if (buffer[index + 2] === 1) return { index, length: 3 };
      if (buffer[index + 2] === 0 && index + 3 < buffer.length && buffer[index + 3] === 1) {
        return { index, length: 4 };
      }
    }
    return null;
  };
  const consume = () => {
    let offset = 0;
    for (;;) {
      const start = findStartCode(pending, offset);
      if (start === null) break;
      if (start.index > offset) {
        if (started) append(pending.subarray(offset, start.index));
      }
      if (started) flushNal();
      started = true;
      offset = start.index + start.length;
    }
    // start code は最大 4 バイト。末尾 3 バイトは次の chunk と結合して判定する。
    const keepFrom = Math.max(offset, pending.length - 3);
    if (started && keepFrom > offset) append(pending.subarray(offset, keepFrom));
    pending = pending.subarray(keepFrom);
  };

  return {
    update(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      pending = pending.length === 0 ? buffer : Buffer.concat([pending, buffer]);
      consume();
    },
    digest() {
      if (pending.length > 0) {
        if (started) append(pending);
        pending = Buffer.alloc(0);
      }
      flushNal();
      return hash.digest("hex");
    },
  };
}

function acquireFileLock(lockPath) {
  const startedAt = Date.now();
  const waitArray = new Int32Array(new SharedArrayBuffer(4));
  const timeout = () => new Error(`色の取り込み lock の待機がタイムアウトしました: ${lockPath}`);
  const timedOut = () => Date.now() - startedAt >= LOCK_WAIT_MS;
  const nonEmpty = () => new Error(`色の取り込み lock が空のディレクトリではありません（拒否しました）: ${lockPath}`);
  while (true) {
    if (timedOut()) throw timeout();
    try {
      fs.mkdirSync(lockPath);
      return;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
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
      throw new Error(`色の取り込み lock がシンボリックリンクです（拒否しました）: ${lockPath}`);
    }
    if (!info.isDirectory()) {
      throw new Error(`色の取り込み lock が通常のディレクトリではありません（拒否しました）: ${lockPath}`);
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
      if (timedOut()) throw timeout();
      continue;
    }
    if (timedOut()) throw timeout();
    Atomics.wait(waitArray, 0, 0, 100);
  }
}

const COLOR_KINDS = new Set(["tagged", "browser-proxy"]);

function inspectColorTarget(input, output, { protectedPaths = new Set(), kind, metaPath } = {}) {
  return inspectIntakeTarget(output, {
    protectedPaths,
    metaPath,
    ownsMeta: (meta) => meta?.cache_version === CACHE_VERSION
      && COLOR_KINDS.has(meta.kind) && (kind === undefined || meta.kind === kind)
      && typeof meta.input === "string" && canonicalIntakePath(meta.input) === canonicalIntakePath(input)
      && typeof meta.output === "string" && canonicalIntakePath(meta.output) === canonicalIntakePath(output)
      && /^[0-9a-f]{64}$/u.test(meta.input_sha256) && Number.isFinite(meta.input_size)
      && Number.isFinite(meta.input_mtime_ms),
  });
}

function freshColorTarget(candidate, input, inputStat) {
  if (candidate.state !== "owned" || candidate.info.size === 0 || candidate.meta.pending === true
    || candidate.info.mtimeMs < inputStat.mtimeMs) return false;
  const { meta } = candidate;
  if (meta.input_size === inputStat.size && meta.input_mtime_ms === inputStat.mtimeMs) return true;
  return meta.input_sha256 === sha256FileSync(input);
}

export function isColorDerivativeFresh({ input, output, metaPath = intakeMetaPath(output) }) {
  const candidate = inspectColorTarget(input, output, { metaPath });
  if (candidate.state !== "owned") return false;
  let inputStat;
  try {
    inputStat = fs.statSync(input);
  } catch {
    return false;
  }
  return inputStat.isFile() && freshColorTarget(candidate, input, inputStat);
}

// Serialize local writers while the tagged route awaits the two NAL hashes.
// The on-disk locks also cover callers in other processes.
function queueColorIntake(output, work) {
  const directory = canonicalIntakePath(path.dirname(output));
  const previous = intakeQueues.get(directory) ?? Promise.resolve();
  const pending = previous.then(work);
  const tail = pending.catch(() => {});
  intakeQueues.set(directory, tail);
  void tail.then(() => {
    if (intakeQueues.get(directory) === tail) intakeQueues.delete(directory);
  });
  return pending;
}

function selectColorTarget(input, baseOutput, kind, options, intermediate = null) {
  const projectRoot = options.projectRoot ?? inferProjectRootFromPath(baseOutput);
  const protectedPaths = normalizeIntakeProtectedPaths(options, projectRoot);
  addIntakeProtectedPath(protectedPaths, input, projectRoot);
  const available = ({ state }) => state === "missing" || state === "owned";
  const readCached = (candidate, inputStat, output) => {
    if (options.force === true || candidate.state !== "owned") return false;
    return intermediate ? intermediate.readCached(candidate, output) : freshColorTarget(candidate, input, inputStat);
  };
  for (let attempt = 1; attempt <= 16; attempt += 1) {
    const output = versionedIntakePath(baseOutput, attempt);
    const inspect = () => {
      const candidate = intermediate
        ? inspectIntakeTarget(output, { protectedPaths, ownsMeta: intermediate.ownsMeta })
        : inspectColorTarget(input, output, { kind, protectedPaths });
      if (candidate.state === "unsafe") throw new Error(`派生物の末端が安全ではありません（${candidate.reason}）`);
      return candidate;
    };
    const initial = inspect();
    if (!available(initial)) continue;
    const lockPath = `${canonicalIntakePath(output)}.intake.lock`;
    if (protectedPaths.has(`${output}.intake.lock`) || protectedPaths.has(lockPath)
      || protectedPaths.has(canonicalIntakePath(lockPath))) continue;
    options.checkOutputPaths?.([output, intakeMetaPath(output), lockPath]);
    const unlocked = () => fs.lstatSync(lockPath, { throwIfNoEntry: false }) === undefined;
    if (initial.state === "owned" && options.force !== true && unlocked()) {
      const inputStat = fs.statSync(input);
      const cached = readCached(initial, inputStat, output);
      if (cached && unlocked()) {
        return { output, lockPath: null, candidate: initial, inputStat, cached };
      }
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    acquireFileLock(lockPath);
    let locked = false;
    try {
      const candidate = inspect();
      if (!available(candidate)) continue;
      const inputStat = fs.statSync(input);
      const cached = readCached(candidate, inputStat, output);
      locked = true;
      return { output, lockPath, candidate, inspect, inputStat, cached };
    } finally {
      if (!locked) releaseFileLock(lockPath);
    }
  }
  throw new Error("色の取り込みの代替キャッシュ先を確保できません");
}

function removeNewColorFile(file, created) {
  const current = inspectTerminalFile(file);
  if (current.state === "file" && current.info.dev === created.dev && current.info.ino === created.ino) {
    fs.rmSync(file, { force: true });
  }
}

function publishNewColorFile(temporary, destination) {
  const source = fs.statSync(temporary);
  try {
    fs.linkSync(temporary, destination);
    return source;
  } catch (error) {
    if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"].includes(error?.code)) throw error;
  }

  // Some volumes lack hard links. Reserve the name before copying so an
  // existing file is never overwritten, even if it appeared after inspection.
  const input = fs.openSync(temporary, "r");
  try {
    const output = fs.openSync(destination, "wx", source.mode & 0o777);
    let created;
    try {
      try {
        created = fs.fstatSync(output);
        const buffer = Buffer.alloc(64 * 1024);
        let size;
        while ((size = fs.readSync(input, buffer, 0, buffer.length, null)) > 0) {
          let written = 0;
          while (written < size) {
            written += fs.writeSync(output, buffer, written, size - written, null);
          }
        }
        created = fs.fstatSync(output);
      } finally {
        fs.closeSync(output);
      }
    } catch (error) {
      if (created) removeNewColorFile(destination, created);
      throw error;
    }
    return created;
  } finally {
    fs.closeSync(input);
  }
}

function writeMeta(metaPath, payload, replace) {
  const temporary = `${metaPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    if (!replace) return publishNewColorFile(temporary, metaPath);
    fs.renameSync(temporary, metaPath);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function publishColorDerivative(temporary, output, inspect, meta, finalizeMeta = null) {
  const candidate = inspect();
  if (candidate.state !== "owned" && candidate.state !== "missing") {
    throw new Error(`色の取り込みの出力先が変更されました: ${output}`);
  }
  const metaPath = intakeMetaPath(output);
  const pending = candidate.meta ? null : writeMeta(metaPath, { ...meta, pending: true }, false);
  let published;
  try {
    if (candidate.state === "owned") {
      if (finalizeMeta) published = fs.statSync(temporary);
      fs.renameSync(temporary, output);
    } else {
      published = publishNewColorFile(temporary, output);
    }
  } catch (error) {
    if (pending) removeNewColorFile(metaPath, pending);
    throw error;
  }
  writeMeta(metaPath, finalizeMeta ? finalizeMeta(meta, published) : meta, true);
}

function assertCompatibleTimeline(source, output, label) {
  if (output.width !== source.width || output.height !== source.height) {
    throw new Error(`${label} の寸法が入力と一致しません`);
  }
  if (source.r_frame_rate && output.r_frame_rate !== source.r_frame_rate) {
    throw new Error(`${label} のフレームレートが入力と一致しません`);
  }
  if (typeof source.duration === "number" && typeof output.duration === "number"
    && Math.abs(output.duration - source.duration) > 0.1) {
    throw new Error(`${label} の実尺が入力と一致しません`);
  }
}

function assertColorTags(probe, label, expectedRange = EXPECTED_COLOR.range) {
  if (probe.color_space !== EXPECTED_COLOR.matrix
    || probe.color_primaries !== EXPECTED_COLOR.primaries
    || probe.color_transfer !== EXPECTED_COLOR.trc
    || probe.color_range !== expectedRange) {
    throw new Error(`${label} の色タグが BT.709 ${expectedRange} になっていません`
      + ` (${probe.color_space}/${probe.color_primaries}/${probe.color_transfer}/${probe.color_range})`);
  }
}

/**
 * タグなし H.264 に BT.709 limited の VUI を書いたサイドカーを作る（`-c copy`・画素不変）。
 * H.264 以外・既にタグ付き・既にサイドカーなら何もしない。
 *
 * @returns {Promise<{ok:boolean, applied:boolean, skipped:boolean, input:string, outputPath:string,
 *   inputSha256:string|null, reason:string|null, elapsedMs:number}>}
 */
export async function ensureTaggedSidecar(inputPath, options = {}) {
  const input = path.resolve(inputPath);
  const cacheDir = options.cacheDir;
  const output = path.resolve(options.out ?? taggedSidecarPathFor(input, cacheDir));
  return queueColorIntake(output, () => ensureTaggedSidecarSync(input, output, options));
}

async function ensureTaggedSidecarSync(input, output, options) {
  const startedAt = performance.now();
  const base = { input, outputPath: output, inputSha256: null, sidecar: output };
  const cacheInspection = inspectCacheForOutput(output, options);
  if (!cacheInspection.safe) {
    return {
      ...base,
      ok: false,
      applied: false,
      skipped: false,
      reason: cacheSafetyReason(cacheInspection),
      elapsedMs: performance.now() - startedAt,
    };
  }
  try {
    if (TAGGED_SUFFIX && input.endsWith(TAGGED_SUFFIX)) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "already-a-sidecar", elapsedMs: 0 };
    }
    const initialInputStat = fs.statSync(input);
    if (!initialInputStat.isFile()) {
      throw new Error(`入力が通常ファイルではありません: ${input}`);
    }
    const ffprobe = options.ffprobe ?? resolveFfprobe();
    const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
    const source = probeVideoColor(input, { ffprobe });
    if (source === null) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "no-video-stream", elapsedMs: performance.now() - startedAt };
    }
    const classification = classifyVideoColor(source);
    if (classification.codec !== "h264") {
      return { ...base, ok: true, applied: false, skipped: true, reason: "not-h264", classification, elapsedMs: performance.now() - startedAt };
    }
    if (classification.tagged) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "already-tagged", classification, elapsedMs: performance.now() - startedAt };
    }
    // N3: 部分タグの素材に bt709 を書くと、既にある matrix / primaries / transfer を
    // 上書きして色行列が変わる。1 つでも bt709 と食い違う値が付いているなら書かない。
    const conflicts = ["matrix", "primaries", "trc"]
      .filter((key) => classification[key] !== null && classification[key] !== EXPECTED_COLOR[key]);
    if (conflicts.length > 0) {
      return {
        ...base,
        ok: true,
        applied: false,
        skipped: true,
        reason: "color-tags-conflict",
        conflicts,
        classification,
        elapsedMs: performance.now() - startedAt,
      };
    }
    // video_full_range_flag は元の range を保つ。pc（フルレンジ）と不明の素材に limited の
    // 印を書くと、画素の解釈が変わってコントラストが崩れる。tv と分かっているものだけが対象。
    if (classification.range !== EXPECTED_COLOR.range) {
      return {
        ...base,
        ok: true,
        applied: false,
        skipped: true,
        reason: classification.range === null ? "range-unknown" : "range-not-limited",
        classification,
        elapsedMs: performance.now() - startedAt,
      };
    }
    const target = selectColorTarget(input, output, "tagged", options);
    output = target.output;
    Object.assign(base, { outputPath: output, sidecar: output });
    try {
      const { inputStat } = target;
      if (target.cached) {
        return {
          ...base,
          ok: true,
          applied: false,
          skipped: true,
          reason: "cached",
          inputSha256: target.candidate.meta.input_sha256,
          classification,
          elapsedMs: performance.now() - startedAt,
        };
      }
      const inputSha256 = sha256FileSync(input);
      const temporary = path.join(
        path.dirname(output),
        `.${path.basename(output)}.${process.pid}.${Date.now()}.tmp.mp4`,
      );
      let outputProbe = null;
      try {
        runFfmpeg([
          "-hide_banner", "-nostdin", "-loglevel", "error",
          "-i", input,
          "-map", "0:v:0", "-map", "0:a?",
          "-c", "copy",
          "-bsf:v", H264_BT709_LIMITED_BSF,
          "-movflags", "+faststart",
          "-y", temporary,
        ], ffmpeg, "タグ付きサイドカーの作成");
        outputProbe = probeVideoColor(temporary, { ffprobe });
        assertColorTags(outputProbe, "タグ付きサイドカー", classification.range);
        assertCompatibleTimeline(source, outputProbe, "タグ付きサイドカー");
        const inputNal = await nalPayloadSha256(input, { ffmpeg });
        const outputNal = await nalPayloadSha256(temporary, { ffmpeg });
        if (inputNal !== outputNal) {
          throw new Error("タグ付きサイドカーの画の NAL が入力と一致しません");
        }
        publishColorDerivative(temporary, output, target.inspect, {
          cache_version: CACHE_VERSION,
          kind: "tagged",
          input,
          output,
          input_sha256: inputSha256,
          input_size: inputStat.size,
          input_mtime_ms: inputStat.mtimeMs,
          bsf: H264_BT709_LIMITED_BSF,
          created_at: new Date().toISOString(),
        });
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return {
        ...base,
        ok: true,
        applied: true,
        skipped: false,
        reason: null,
        inputSha256,
        classification,
        outputProbe,
        elapsedMs: performance.now() - startedAt,
      };
    } finally {
      if (target.lockPath !== null) releaseFileLock(target.lockPath);
    }
  } catch (error) {
    return {
      ...base,
      ok: false,
      applied: false,
      skipped: false,
      reason: summarize(error?.message, "タグ付きサイドカーの作成に失敗しました"),
      elapsedMs: performance.now() - startedAt,
    };
  }
}

/**
 * ブラウザが復号できない形式を、既存 proxy レシピ（GOP 1 秒）で H.264 yuv420p BT.709 limited へ
 * 変換したサイドカーを作る。既にブラウザで復号できる形式なら何もしない。
 *
 * @returns {Promise<{ok:boolean, applied:boolean, skipped:boolean, input:string, outputPath:string,
 *   inputSha256:string|null, reason:string|null, elapsedMs:number}>}
 */
export async function ensureBrowserProxy(inputPath, options = {}) {
  const input = path.resolve(inputPath);
  const cacheDir = options.cacheDir;
  const output = path.resolve(options.out ?? browserProxyPathFor(input, cacheDir));
  return queueColorIntake(output, () => ensureBrowserProxySync(input, output, options));
}

function ensureBrowserProxySync(input, output, options) {
  const startedAt = performance.now();
  const base = { input, outputPath: output, inputSha256: null, sidecar: output };
  const cacheInspection = inspectCacheForOutput(output, options);
  if (!cacheInspection.safe) {
    return {
      ...base,
      ok: false,
      applied: false,
      skipped: false,
      reason: cacheSafetyReason(cacheInspection),
      elapsedMs: performance.now() - startedAt,
    };
  }
  try {
    if (input.endsWith(BROWSER_PROXY_SUFFIX)) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "already-a-sidecar", elapsedMs: 0 };
    }
    const initialInputStat = fs.statSync(input);
    if (!initialInputStat.isFile()) {
      throw new Error(`入力が通常ファイルではありません: ${input}`);
    }
    const ffprobe = options.ffprobe ?? resolveFfprobe();
    const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
    const source = probeVideoColor(input, { ffprobe });
    if (source === null) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "no-video-stream", elapsedMs: performance.now() - startedAt };
    }
    const classification = classifyVideoColor(source);
    if (classification.browserDecodable) {
      return { ...base, ok: true, applied: false, skipped: true, reason: "browser-decodable", classification, elapsedMs: performance.now() - startedAt };
    }
    const target = selectColorTarget(input, output, "browser-proxy", options);
    output = target.output;
    Object.assign(base, { outputPath: output, sidecar: output });
    try {
      const { inputStat } = target;
      if (target.cached) {
        return {
          ...base,
          ok: true,
          applied: false,
          skipped: true,
          reason: "cached",
          inputSha256: target.candidate.meta.input_sha256,
          classification,
          elapsedMs: performance.now() - startedAt,
        };
      }
      const inputSha256 = sha256FileSync(input);
      const fps = parseFrameRate(source.avg_frame_rate ?? source.r_frame_rate);
      const temporary = path.join(
        path.dirname(output),
        `.${path.basename(output)}.${process.pid}.${Date.now()}.tmp.mp4`,
      );
      let outputProbe = null;
      try {
        runFfmpeg([
          "-hide_banner", "-nostdin", "-loglevel", "error",
          "-i", input,
          "-map", "0:v:0", "-map", "0:a?",
          ...previewProxyVideoArgs({ fps, pixFmt: "yuv420p", preset: "fast", crf: 23 }),
          "-colorspace", "bt709",
          "-color_primaries", "bt709",
          "-color_trc", "bt709",
          "-color_range", "tv",
          // libx264 は -color_primaries / -color_trc を VUI へ書かないため、x264 側にも
          // 同じ値を渡す（既存の fixture 生成と同じ作法）。
          "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
          "-c:a", "aac",
          "-movflags", "+faststart",
          "-y", temporary,
        ], ffmpeg, "ブラウザ用 proxy の作成");
        outputProbe = probeVideoColor(temporary, { ffprobe });
        if (outputProbe.codec_name !== "h264") {
          throw new Error(`ブラウザ用 proxy の codec が h264 ではありません (${outputProbe.codec_name})`);
        }
        if (!BROWSER_PIX_FMTS.get("h264").has(String(outputProbe.pix_fmt))) {
          throw new Error(`ブラウザ用 proxy の pix_fmt が ${outputProbe.pix_fmt} です`);
        }
        assertColorTags(outputProbe, "ブラウザ用 proxy");
        assertCompatibleTimeline(source, outputProbe, "ブラウザ用 proxy");
        publishColorDerivative(temporary, output, target.inspect, {
          cache_version: CACHE_VERSION,
          kind: "browser-proxy",
          input,
          output,
          input_sha256: inputSha256,
          input_size: inputStat.size,
          input_mtime_ms: inputStat.mtimeMs,
          created_at: new Date().toISOString(),
        });
      } finally {
        fs.rmSync(temporary, { force: true });
      }
      return {
        ...base,
        ok: true,
        applied: true,
        skipped: false,
        reason: null,
        inputSha256,
        classification,
        outputProbe,
        elapsedMs: performance.now() - startedAt,
      };
    } finally {
      if (target.lockPath !== null) releaseFileLock(target.lockPath);
    }
  } catch (error) {
    return {
      ...base,
      ok: false,
      applied: false,
      skipped: false,
      reason: summarize(error?.message, "ブラウザ用 proxy の作成に失敗しました"),
      elapsedMs: performance.now() - startedAt,
    };
  }
}

function exportColorSettings({ matrix, primaries, trc, range, pixFmt }) {
  const known = value => value && value !== "unknown" && value !== "unspecified";
  const rgb = matrix === "gbr" || /^(?:gbr|rgb|bgr|argb|abgr|0rgb|0bgr)/u.test(pixFmt ?? "");
  const outputRange = range === "pc" || range === "tv" ? range : rgb ? "pc" : null;
  const rgbPrimaries = known(primaries) ? primaries : "bt709";
  const rgbTransfer = known(trc) ? trc : "iec61966-2-1";
  const filter = rgb
    ? `scale=out_color_matrix=bt709:out_range=${outputRange},setparams=color_primaries=${rgbPrimaries}:color_trc=${rgbTransfer}`
    : outputRange ? `scale=in_range=${outputRange}:out_range=${outputRange}` : null;
  const entries = [
    ["color_space", "-colorspace", rgb ? "bt709" : matrix],
    ["color_primaries", "-color_primaries", rgb ? rgbPrimaries : primaries],
    ["color_transfer", "-color_trc", rgb ? rgbTransfer : trc],
    ["color_range", "-color_range", outputRange],
  ].filter(([, , value]) => known(value));
  return {
    args: [
      ...(filter ? ["-vf", filter] : []),
      ...entries.flatMap(([, flag, value]) => [flag, value]),
      // x264 can omit the range flag when limited range is the only known color tag.
      ...(outputRange ? ["-bsf:v", `h264_metadata=video_full_range_flag=${outputRange === "pc" ? 1 : 0}`] : []),
    ],
    tags: Object.fromEntries(entries.map(([field, , value]) => [field, value])),
  };
}

function exportFrameCount(video) {
  for (const value of [video?.nb_frames, video?.nb_read_frames]) {
    const count = Number(value);
    if (Number.isSafeInteger(count) && count > 0) return count;
  }
  return null;
}

function checkExportIntermediateMetadata(source, output, tags, frameCount) {
  const outputFrames = exportFrameCount(output);
  if (frameCount !== null && outputFrames !== null && frameCount - outputFrames >= 2) {
    throw new Error(`export intermediate nb_frames mismatch: expected ${frameCount}, got ${outputFrames}, tolerance 1`);
  }
  for (const [field, expected] of Object.entries(tags)) {
    if (output[field] !== expected) {
      throw new Error(`export intermediate ${field} mismatch: expected ${expected}, got ${output[field]}`);
    }
  }
  // A missing stream duration cannot be compared to a container duration that includes audio.
  const duration = source.streamDuration === undefined ? source.duration : source.streamDuration;
  const outputDuration = output.streamDuration === undefined ? output.duration : output.streamDuration;
  if (!Number.isFinite(duration) || !Number.isFinite(outputDuration)) return undefined;
  const microsPerSecond = 1_000_000;
  const sourceMicros = Math.round(duration * microsPerSecond);
  const differenceMicros = Math.round(outputDuration * microsPerSecond) - sourceMicros;
  const truncationThresholdMicros = Math.max(microsPerSecond, Math.ceil(sourceMicros / 20));
  if (-differenceMicros >= truncationThresholdMicros) {
    throw new Error(`export intermediate duration mismatch: expected ${duration}, got ${outputDuration}, shortened by at least ${truncationThresholdMicros / microsPerSecond} s`);
  }
  const rates = [source.avg_frame_rate, source.r_frame_rate]
    .map(parseFrameRate).filter(rate => rate !== undefined);
  const frameDuration = rates.length > 0 ? 1 / Math.min(...rates) : (frameCount ? duration / frameCount : 1 / 30);
  if (Math.abs(differenceMicros) <= Math.round(frameDuration * microsPerSecond)) return undefined;
  return {
    source_seconds: duration,
    intermediate_seconds: outputDuration,
    difference_seconds: outputDuration - duration,
  };
}

function intermediateFailure(error) {
  const detail = error?.message ?? "";
  if (error?.failure) return error.failure;
  if (error?.code === "ENOSPC" || error?.code === "EDQUOT" || /no space left|disk quota exceeded/iu.test(detail)) return "storage";
  if (["EACCES", "EPERM", "EROFS"].includes(error?.code) || /permission denied|operation not permitted|read-only file system/iu.test(detail)) return "permissions";
  if (error?.code === "ENOENT" || /unknown (?:encoder|decoder)|(?:encoder|decoder).*not (?:found|available)|no decoder|decoding requested.*no decoder/iu.test(detail)) return "codec";
  if (/colorspace|color_(?:primaries|trc|range)|out_color_matrix/iu.test(detail)) return "color";
  if (/not divisible by|invalid (?:frame size|dimensions)/iu.test(detail)) return "dimensions";
  return "general";
}

function ensureExportIntermediate(input, source, classification, selectionReason, options) {
  const { ffmpeg, ffprobe, probeVideo, runFfmpegImpl = runFfmpeg } = options;
  if (hasOddVideoDimensions(source)) {
    throw Object.assign(new Error(`${source.width}×${source.height}. Convert to even dimensions before use.`), {
      failure: "oddDimensions",
    });
  }
  const color = exportColorSettings(classification);
  // The timeline projection treats an overlapping upper MOV/WebM as a layer.
  // Use a real H.264 MOV for either declaration so the child projects it the same way.
  const useMov = ALPHA_CAPABLE_CONTAINER.test(options.declaredSourcePath ?? input);
  const extension = useMov ? ".mov" : ".mp4";
  // Include the MOV muxer in the hashed arguments and keep existing MP4 cache keys.
  const muxArgs = ["-movflags", "+faststart", ...(useMov ? ["-f", "mov"] : [])];
  const inputArgs = ["-copyts", "-start_at_zero", "-noautorotate"];
  const outputArgs = [
    "-map", "0:v:0", "-map", "0:a?",
    "-c:v", "libx264", "-preset", "slow", "-crf", "12", "-pix_fmt", "yuv420p", "-bf", "0",
    "-fps_mode:v", "passthrough", "-enc_time_base:v", "demux",
    ...color.args, ...muxArgs,
  ];
  const rotation = videoRotation(source);
  const rotationArgs = [
    "-display_rotation:v:0", String(rotation),
    "-map", "0", "-c", "copy", ...muxArgs,
  ];
  const pixelFormatChanges = exportPixelFormatChanges(classification.pixFmt ?? "");
  if (hasVideoAlpha(source)) pixelFormatChanges.push("alpha");
  const inputStat = fs.statSync(input);
  const inputSha256 = sha256FileSync(input);
  const cacheDir = path.resolve(options.cacheDir ?? defaultCacheDir(input));
  const key = sha256(JSON.stringify([inputSha256, EXPORT_INTERMEDIATE_RECIPE, inputArgs, outputArgs, rotationArgs]));
  const baseOutput = path.join(cacheDir, `${key}.export-intermediate${extension}`);
  const cacheInspection = inspectCacheForOutput(baseOutput, options);
  if (!cacheInspection.safe) throw new Error(cacheSafetyReason(cacheInspection));
  const outputProbe = file => probeVideo(file, { ffprobe, includeRotation: true, includeAudio: true });
  const compatible = video => video?.codec_name === "h264" && isBrowserDecodable("h264", video.pix_fmt)
    && video.width === source.width && video.height === source.height && videoRotation(video) === rotation
    && (source.audioStreams === undefined || video.audioStreams === source.audioStreams);
  const cacheIdentity = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(":");
  const withTarget = run => {
    const target = selectColorTarget(input, baseOutput, "export-intermediate", options, { ownsMeta, readCached });
    try {
      assertInputUnchanged();
      return run(target);
    } finally {
      if (target.lockPath !== null) releaseFileLock(target.lockPath);
    }
  };
  const ownsMeta = (meta, info) => {
    if (!meta || !["copy", "alac", "none"].includes(meta.audio)
      || typeof meta.rotationRemuxed !== "boolean") return false;
    const current = meta.kind === "export-intermediate" && meta.cache_version === CACHE_VERSION
      && meta.key === key;
    // Older intermediates recorded only the published file's identity. Never
    // grant ownership if that file was swapped out or no longer exists.
    if (meta.kind === undefined && meta.cache_version === undefined) {
      return info !== null && meta.identity === cacheIdentity(info);
    }
    return current && (info === null || (meta.pending !== true && meta.identity === cacheIdentity(info)));
  };
  const readCached = ({ info, meta }, outputPath) => {
    if (!info.size || !Object.hasOwn(meta, "sourceFrames")) return null;
    try {
      const output = outputProbe(outputPath);
      if (!compatible(output)) return null;
      const savedCount = Number.isSafeInteger(meta.sourceFrames) && meta.sourceFrames > 0 ? meta.sourceFrames : null;
      const durationDifference = checkExportIntermediateMetadata(source, output, color.tags, exportFrameCount(source) ?? savedCount);
      return { ...meta, durationDifference };
    } catch {
      return null;
    }
  };
  const assertInputUnchanged = () => {
    const current = fs.statSync(input);
    if (["size", "mtimeMs", "ctimeMs", "ino", "dev"].some(field => current[field] !== inputStat[field])) {
      throw new Error("source changed while preparing its export intermediate");
    }
  };
  const result = (outputPath, { audio, rotationRemuxed, durationDifference }, reused) => ({
    ok: true, action: "intermediate", input, outputPath, inputSha256, classification,
    conversion: {
      recipe: EXPORT_INTERMEDIATE_RECIPE,
      selectionReason,
      inputArgs,
      outputArgs: [...outputArgs, ...(audio === "none" ? [] : ["-c:a", audio])],
      rotationRemuxArgs: rotationRemuxed ? ["-copyts", ...rotationArgs] : [],
      audio,
      pixelFormatChanges,
    },
    ...(durationDifference ? { durationDifference } : {}),
    applied: !reused, skipped: reused, reason: reused ? "cached" : null,
  });

  assertInputUnchanged();
  const hit = withTarget(({ output, cached }) => cached && result(output, cached, true));
  if (hit) return hit;
  const work = fs.mkdtempSync(path.join(cacheDir, ".export-intermediate-"));
  const temporary = path.join(work, `intermediate${extension}`);
  const encode = audio => runFfmpegImpl([
    "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", ...inputArgs, "-i", input,
    ...outputArgs, ...(audio === "none" ? [] : ["-c:a", audio]), "-y", temporary,
  ], ffmpeg, "export intermediate");
  try {
    let audio = source.audioStreams === 0 ? "none" : "copy";
    try {
      encode(audio);
    } catch (error) {
      const unsupportedAudio = /Could not find tag for codec .* in stream #[1-9]\d*, codec not currently supported in container/iu.test(error.message)
        || (useMov && /\b(?:opus|flac) only supported in MP4\b/iu.test(error.message));
      if (audio !== "copy" || !unsupportedAudio) {
        throw error;
      }
      audio = "alac";
      encode(audio);
    }
    let preparedPath = temporary;
    let output = outputProbe(preparedPath);
    // FFmpeg versions that drop the display matrix during encoding can carry it in stream copy.
    const rotationRemuxed = rotation !== 0 && videoRotation(output) !== rotation;
    if (rotationRemuxed) {
      const [flag, angle, ...remuxArgs] = rotationArgs;
      preparedPath = path.join(work, `rotated${extension}`);
      runFfmpegImpl([
        "-hide_banner", "-nostdin", "-loglevel", "error", "-copyts",
        flag, angle, "-i", temporary, ...remuxArgs, "-y", preparedPath,
      ], ffmpeg, "export intermediate rotation");
      output = outputProbe(preparedPath);
    }
    if (!compatible(output)) {
      throw new Error("export intermediate has an unexpected video format, dimensions, rotation or audio stream count");
    }
    // Some containers do not store a frame count. Count decoded frames only when we generate a file.
    const sourceFrames = exportFrameCount(source)
      ?? exportFrameCount(probeVideo(input, { ffprobe, countFrames: true }));
    const durationDifference = checkExportIntermediateMetadata(source, output, color.tags, sourceFrames);
    return withTarget(({ output, cached, inspect }) => {
      if (cached) return result(output, cached, true);
      const meta = { cache_version: CACHE_VERSION, kind: "export-intermediate", key, audio, rotationRemuxed, sourceFrames };
      publishColorDerivative(preparedPath, output, inspect, meta,
        (payload, info) => ({ ...payload, identity: cacheIdentity(info) }));
      return result(output, { ...meta, durationDifference }, false);
    });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function videoRotation(probe) {
  const angle = Number(probe?.side_data_list?.find(sideData => sideData.rotation !== undefined)?.rotation
    ?? probe?.tags?.rotate ?? 0);
  return Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : 0;
}

/**
 * 1 本の入力に対して必要な取り込みだけを行う。
 * - ブラウザが復号できない → proxy
 * - タグなし H.264 → タグ付きサイドカー
 * - それ以外 → 何もしない
 */
export async function ensureColorIntake(inputPath, options = {}) {
  const startedAt = performance.now();
  const ffprobe = options.ffprobe ?? resolveFfprobe();
  const ffmpeg = options.ffmpeg ?? resolveFfmpeg();
  const input = path.resolve(inputPath);
  const cacheInspection = inspectCacheForInput(input, options);
  if (!cacheInspection.safe) {
    return {
      ok: false,
      action: "none",
      applied: false,
      skipped: false,
      input,
      originalPath: null,
      outputPath: input,
      inputSha256: null,
      reason: cacheSafetyReason(cacheInspection),
      classification: null,
      elapsedMs: performance.now() - startedAt,
    };
  }
  const noop = (reason, classification = null) => ({
    ok: true,
    action: "none",
    applied: false,
    skipped: true,
    input,
    originalPath: null,
    outputPath: input,
    inputSha256: null,
    reason,
    classification,
    elapsedMs: 0,
  });
  // 宣言だけで実体が無い（未取得のライブラリ参照・これから作る素材）ものは、この段では触らない。
  // ライブラリ参照でも実体が解決できたものは、呼び出し側がその絶対パスを渡してくる。
  // 実体の不在は呼び出し側の解決（または既存のエラー）が扱う。
  let inputStat;
  try {
    inputStat = fs.statSync(input);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return noop("missing-input");
    return {
      ...noop("probe-failed"),
      ok: false,
      skipped: false,
      reason: summarize(error?.message, "映像の入力ファイルを確認できませんでした"),
    };
  }
  if (!inputStat.isFile()) {
    return {
      ...noop("probe-failed"),
      ok: false,
      skipped: false,
      reason: `入力が通常ファイルではありません: ${input}`,
    };
  }
  const probeVideo = options.probeVideo ?? probeVideoColor;
  let probe;
  let classification;
  try {
    const includeRotation = options.exportIntermediate && exportIntermediatePolicy(options) !== "never";
    probe = probeVideo(input, { ffprobe, includeRotation, includeAudio: includeRotation, includeAlpha: includeRotation });
    if (probe === null) return noop("no-video-stream");
    classification = classifyVideoColor(probe);
  } catch (error) {
    return {
      ...noop("probe-failed"),
      ok: false,
      skipped: false,
      reason: summarize(error?.message, "映像の色を判定できませんでした"),
    };
  }
  if (options.exportIntermediate && exportIntermediatePolicy(options) !== "never"
    && hasVideoAlpha(probe) && options.alphaLayerConflict) {
    return {
      ...noop("This source uses alpha in a layer or mask that cannot be preserved by a shared H.264 intermediate.", classification),
      ok: false, action: "intermediate", skipped: false, failure: "alpha",
    };
  }
  if (options.exportIntermediate && exportIntermediatePolicy(options) !== "never"
    && options.alphaLayer && hasVideoAlpha(probe)) {
    return noop("alpha-layer", classification);
  }
  const selectionReason = options.exportIntermediate ? exportIntermediateReason(probe, options) : null;
  if (selectionReason) {
    try {
      const result = ensureExportIntermediate(input, probe, classification, selectionReason, {
        ...options, ffmpeg, ffprobe, probeVideo,
      });
      return { ...result, elapsedMs: performance.now() - startedAt };
    } catch (error) {
      return {
        ...noop(summarize(error.message, "ffmpeg failed"), classification),
        ok: false,
        action: "intermediate",
        failure: intermediateFailure(error),
        dimensions: [probe.width, probe.height],
        skipped: false,
        elapsedMs: performance.now() - startedAt,
      };
    }
  }
  if (options.intermediateOnly) return noop("intermediate-not-needed", classification);
  if (options.skipTaggedSidecar) return noop("declared-proxy", classification);
  if (!classification.browserDecodable) {
    const proxyPolicy = normalizeProxyPolicy(options.proxyPolicy);
    // 書き出しは非可逆 proxy を作らない。プレビューも codec プローブに任せられる形式
    // （HEVC・10bit H.264 など）は元素材のまま渡す（分岐点と同じ経路）。
    if (proxyPolicy === "never") {
      return noop("proxy-disabled", classification);
    }
    if (proxyPolicy === "probe-aware" && PROBE_CODECS.has(classification.codec)) {
      return noop("delegated-to-codec-probe", classification);
    }
    const result = await ensureBrowserProxy(inputPath, { ...options, ffmpeg, ffprobe });
    return {
      ...result,
      action: result.applied || result.reason === "cached" ? "proxy" : "none",
      classification,
    };
  }
  if (!classification.tagged && classification.codec === "h264") {
    const result = await ensureTaggedSidecar(inputPath, { ...options, ffmpeg, ffprobe });
    return {
      ...result,
      action: result.applied || result.reason === "cached" ? "tagged" : "none",
      classification,
    };
  }
  return {
    ok: true,
    action: "none",
    applied: false,
    skipped: true,
    input: path.resolve(inputPath),
    outputPath: path.resolve(inputPath),
    inputSha256: null,
    reason: classification.reason,
    classification,
    elapsedMs: 0,
  };
}

export function colorIntakeRole(result) {
  if (result?.action === "tagged") return `media-tagged:${result.id}`;
  if (result?.action === "proxy") return `proxy:${result.id}`;
  if (result?.action === "intermediate" && result.ok) return `media-intermediate:${result.id}`;
  return null;
}

/**
 * edit（v2 `sources[]` / v1 `source`）の video を分類し、必要な派生物を作ってパスを差し替えた
 * 写しを返す。元の edit は変更しない。既に `proxy` を宣言している素材には触れない
 * （既存 proxy の経路を byte 不変に保つ）。
 *
 * 素材ライブラリの参照（`sources[].path` が project 内に実体を持たず、`scope: "library"` で
 * 解決されるもの）も同じ関数を通す。`resolveInput(id, source)` を渡すと、呼び出し側が
 * 宣言済み入力と同じ束縛規則で解決した実体（`{ absolute, scope, libraryRoot }`）を渡せる。
 * **ライブラリ側は読むだけで、派生物は常に project の `cacheDir` に置く。**
 * `resolveInput` を省略したときは従来どおり project 相対の宣言パスを使う（結果は byte 不変）。
 * `resolveInput` を渡したときは検査を通った実体だけで probe / 変換する。未解決（`null`）は
 * 不在の no-op、`{ rejected: true, reason }` は取り込まず warning にする（宣言パスへ戻らない）。
 * v2 `tracks[]` / v1 `cuts[]` を持つ edit では、タイムラインから参照されない `sources[]` は
 * 取り込み対象にしない（宣言済み入力・lint と同じ used 基準）。
 *
 * @param {{
 *   projectRoot?: string,
 *   cacheDir?: string,
 *   ffmpeg?: string,
 *   ffprobe?: string,
 *   force?: boolean,
 *   ensure?: Function,
 *   isStillImage?: (value: string) => boolean,
 *   logger?: ((message: string) => void) | null,
 *   target?: "path" | "proxy",
 *   resolveInput?: ((id: string, source: object) => ({absolute?: string, scope?: string, libraryRoot?: string|null, rejected?: boolean, reason?: string}|null)) | null,
 * }} [options]
 * @returns {Promise<{edit:object, results:Array<object>, warnings:string[]}>}
 */
export async function applyColorIntakeToEdit(edit, {
  projectRoot,
  cacheDir,
  ffmpeg,
  ffprobe,
  force = false,
  ensure = ensureColorIntake,
  isStillImage = defaultIsStillImage,
  logger = null,
  target = "path",
  resolveInput = null,
  proxyPolicy = "always",
  declaredInputs = null,
  editPath = null,
  exportIntermediate = false,
  exportSourceUsage = null,
  platform = process.platform,
  env = process.env,
} = {}) {
  const copy = structuredClone(edit);
  const root = path.resolve(projectRoot);
  const resolvedCacheDir = path.resolve(cacheDir ?? path.join(root, ".akari", "cache", "media"));
  const results = [];
  const warnings = [];
  const cacheInspection = inspectColorIntakeCacheDirectory(root, resolvedCacheDir);
  if (!cacheInspection.safe) {
    const warning = `${cacheSafetyReason(cacheInspection)}ため、色の取り込みを中止しました`;
    warnings.push(warning);
    if (logger) logger(warning);
    return { edit: copy, results, warnings };
  }
  const sources = Array.isArray(copy?.sources)
    ? copy.sources
    : (copy?.source && typeof copy.source === "object" ? [{ id: "default", ...copy.source }] : []);
  const legacy = !Array.isArray(copy?.sources) && sources.length === 1;
  const exportingIntermediate = exportIntermediate && exportIntermediatePolicy({ platform, env }) !== "never";
  const usedSourceIds = collectUsedSourceIds(copy, { visualOnly: exportingIntermediate });
  const protectedPaths = sources.length > 0
    ? await resolveIntakeProtectedPaths({ projectRoot: root, edit, declaredInputs, env })
    : new Set();
  addIntakeProtectedPath(protectedPaths, editPath, root, env);

  for (const source of sources) {
    if (!source || typeof source.path !== "string" || source.path === "") continue;
    const id = typeof source.id === "string" && source.id !== "" ? source.id : "default";
    if (usedSourceIds !== null && !usedSourceIds.has(id)) continue;
    // 実体の解決。`resolveInput` が渡された場合は、その検査を通った実体だけを probe / 変換に使う。
    // 不在（null）は宣言パスへ戻らず `missing-input` の no-op、拒否（`rejected`）は warning にする。
    const resolved = typeof resolveInput === "function" ? resolveInput(id, source) : null;
    const fallbackInput = resolveProjectPath(root, source.path);
    const declaredFallback = path.relative(root, fallbackInput).split(path.sep).join("/");
    const resolvedAbsolute = typeof resolved?.absolute === "string" && resolved.absolute !== ""
      ? path.resolve(resolved.absolute)
      : null;
    const noopRecord = (reason) => ({
      ok: true,
      action: "none",
      applied: false,
      skipped: true,
      input: resolvedAbsolute ?? fallbackInput,
      originalPath: declaredFallback,
      outputPath: resolvedAbsolute ?? fallbackInput,
      inputSha256: null,
      reason,
      classification: null,
      elapsedMs: 0,
    });
    if (resolved?.rejected === true) {
      const warning = `source ${id}: 色の取り込みを拒否しました（プロジェクトの許可範囲外または安全でないパスです）: ${resolved.reason ?? "unsafe-input"}`;
      warnings.push(warning);
      if (logger) logger(warning);
      results.push({ id, ...noopRecord("rejected-input"), role: null });
      continue;
    }
    if (typeof resolveInput === "function" && resolvedAbsolute === null) {
      results.push({ id, ...noopRecord("missing-input"), role: null });
      continue;
    }
    const libraryScope = resolved?.scope === "library" && resolvedAbsolute !== null;
    const libraryRoot = libraryScope && typeof resolved.libraryRoot === "string"
      ? path.resolve(resolved.libraryRoot)
      : null;
    // 宣言済み入力と同じく、解決済みの実体（project 内は realpath、ライブラリは project の外）を使う。
    const input = resolvedAbsolute ?? fallbackInput;
    // ライブラリ参照の宣言パスは project の外を指すので、project 相対へ潰さず宣言のまま残す
    // （receipt の `source:<id>` がこのパスを同じ規則で実体へ解決する）。
    const declaredPath = libraryScope
      ? source.path.replaceAll("\\", "/")
      : declaredFallback;
    const scopeFields = libraryScope
      ? { scope: "library", ...(libraryRoot ? { libraryRoot } : {}) }
      : {};
    const declaredProxy = typeof source.proxy === "string" && source.proxy !== "";
    // 書き出しの復号器は path を使う。Linux の中間ファイル判定には proxy の宣言を使わない。
    if (declaredProxy && (!exportIntermediate || exportIntermediatePolicy({ platform, env }) === "never")) {
      results.push({ id, action: "none", applied: false, skipped: true, input, originalPath: declaredPath, outputPath: input, reason: "declared-proxy", role: null, ...scopeFields });
      continue;
    }
    if (isStillImage(source.path)) {
      results.push({ id, action: "none", applied: false, skipped: true, input, originalPath: declaredPath, outputPath: input, reason: "still-image", role: null, ...scopeFields });
      continue;
    }
    const result = await ensure(input, {
      cacheDir: resolvedCacheDir,
      projectRoot: root,
      protectedPaths,
      ...(ffmpeg ? { ffmpeg } : {}),
      ...(ffprobe ? { ffprobe } : {}),
      force,
      proxyPolicy,
      ...(exportIntermediate ? { exportIntermediate, platform, env, skipTaggedSidecar: declaredProxy } : {}),
      ...(exportingIntermediate ? { ...exportSourceUsage?.(id, source), declaredSourcePath: source.path } : {}),
    });
    const record = {
      ...result,
      id,
      originalPath: declaredPath,
      role: colorIntakeRole({ ...result, id }),
      ...scopeFields,
    };
    results.push(record);
    if (record.ok !== true) {
      if (record.action === "intermediate") continue; // render-cut が実行エラーとして扱う。
      const warning = `source ${id}: 色の取り込みに失敗したため元の素材を使います: ${record.reason}`;
      warnings.push(warning);
      if (logger) logger(warning);
      continue;
    }
    if (record.action === "none") continue;
    const relative = projectRelativePath(root, record.outputPath);
    if (relative === null) {
      warnings.push(`source ${id}: 派生物がプロジェクト外にあります: ${record.outputPath}`);
      continue;
    }
    // render-cut / 子プロセスは `sources[].path` を差し替える。preview は timeline 側が
    // 原本 path を指したままなので、`proxy` に派生物を入れて frame-engine の chooseSource に
    // 選ばせる（path を変えると clips[].src の原本で上書きされる）。
    if (target === "proxy") {
      if (legacy) copy.source = { ...copy.source, proxy: relative };
      else source.proxy = relative;
    } else if (legacy) {
      copy.source = { ...copy.source, path: relative };
    } else {
      source.path = relative;
    }
  }
  return { edit: copy, results, warnings };
}

function resolveProjectPath(root, value) {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
}

/** タイムライン（v2 `tracks[]` / v1 `cuts[]`）が参照する source ID。時間軸情報が無ければ null。 */
export function collectUsedSourceIds(edit, { visualOnly = false, masksOnly = false } = {}) {
  if (!Array.isArray(edit?.tracks) && !Array.isArray(edit?.cuts)) return null;
  const ids = new Set();
  const visit = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (item.source?.kind === "media") {
        if (!masksOnly && typeof item.source.src === "string") ids.add(item.source.src);
        // mask と regions[].maskRef も sources[].id を指す（edit-v2 の media item）。
        if (typeof item.mask === "string" && item.mask !== "") ids.add(item.mask);
        if (Array.isArray(item.regions)) {
          for (const region of item.regions) {
            if (region && typeof region === "object" && typeof region.maskRef === "string" && region.maskRef !== "") {
              ids.add(region.maskRef);
            }
          }
        }
      }
      if (Array.isArray(item.items)) visit(item.items);
    }
  };
  for (const track of edit?.tracks ?? []) {
    if (!visualOnly || track?.lane === "visual") visit(track?.items);
  }
  for (const cut of edit?.cuts ?? []) {
    if (!masksOnly && typeof cut?.src === "string") ids.add(cut.src);
  }
  return ids;
}

export function defaultIsStillImage(value) {
  return typeof value === "string" && /\.(?:png|jpe?g|webp|bmp|gif|avif)$/iu.test(value.split(/[?#]/u)[0]);
}
