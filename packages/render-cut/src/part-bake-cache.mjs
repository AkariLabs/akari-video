// 不適格部品のベイク結果（透明 ProRes 4444 の mov）を project 内に内容アドレスで保存する
// （契約 §14.6）。キーは「焼き器・派生 edit の作り方の版 + 派生 edit + 断片 HTML +
// 断片が参照する project 内ファイルの sha256 + Electron の実体 + 窓・出力」。opacity / blend は
// レイヤー合成側で当てるのでキーに入れない。project の絶対パス・時刻も入れない。
//
// fail-safe: 参照を 1 つでも解決できない・project root の外・読めないなら `bakeCacheKey` は
// null を返す。呼び出し側はそれをミスとして焼き、キャッシュへ保存しない（壊れた入力で
// 古い mov を当てない）。壊れたキャッシュ（mov 欠落・sha 不一致・コマ数不一致）もミス。
//
// 容量上限と LRU（Station 5-e）: 書き込みの後に `pruneBakeCache` が `lastUsedAt ?? createdAt`
// の古い順に、合計が上限以下になるまで消す。ヒットは sidecar の `lastUsedAt` を更新する。
// sidecar は version 1 のまま（`lastUsedAt` が無ければ `createdAt` を使う）。
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { readElectronVersion } from "../../gpu-export/src/capability-cache.mjs";
import { ALPHA_DERIVATIVE_KINDS, alphaMetaMatches } from "../../media-bin/src/alpha-intake.mjs";
import { canonicalIntakePath, resolveIntakeProtectedPaths } from "../../media-bin/src/intake-target.mjs";
import { extractRuntimeAssetReferences } from "../../overlay-runtime/runtimes.mjs";
import { extractFragmentAssetReferences, scanFragmentCssUrls } from "./fragment-assets.mjs";
import { sha256File } from "./render-support.mjs";

// 焼き器（osr-export）・派生 edit / 実行時 edit の作り方を変えたら上げる。
// 2: 焼く前の capture bitmap を乗算前（straight）へ戻すようにした（ProRes 4444 の alpha と
//    GPU 合成の 1 回掛けに合わせる）。1 で焼いた mov は半透明が暗いので使わない。
// 3: ランタイム宣言（glass の backdrop・3D の model / terrain など）の参照もキーに含める。
//    2 以前で焼いた mov は背景差し替えで古い絵を当て得るため使わない。
export const BAKE_CACHE_VERSION = 3;
// sidecar の保存形式。キーとは独立に上げる。
export const BAKE_SIDECAR_VERSION = 1;
export const BAKE_CACHE_CHOICES = Object.freeze(["on", "off"]);
export const BAKE_CACHE_DIRECTORY = join(".akari", "cache", "part-bake");
// 既定の容量上限（2 GiB）。0 は無制限。
export const BAKE_CACHE_DEFAULT_MAX_BYTES = 2 * 1024 ** 3;
export const BAKE_CACHE_MAX_ENV = "AKARI_BAKE_CACHE_MAX_BYTES";

const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const SKIPPED_REFERENCE = /^(?:data:|blob:|https?:|\/\/|#)/iu;

// 同じ key の mov、アルファ派生物と各 JSON をまとめて集計・削除する。
const CACHE_FILE_SUFFIXES = Object.freeze([
  ".color.mp4.json", ".mask.mp4.json", ".color.mp4", ".mask.mp4", ".mov", ".json",
]);
const SIZE_MULTIPLIERS = Object.freeze({
  "": 1,
  b: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 ** 2,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  g: 1024 ** 3,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  t: 1024 ** 4,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
});

/**
 * `2G` / `512M` / `1048576` / `0`（無制限）をバイト数へ。不正なら例外。
 * 単位は 1024 進（GiB / MiB / KiB）。小数は許すが、結果は整数へ丸める。
 * @returns {number}
 */
export function parseBakeCacheMaxBytes(value) {
  const text = String(value ?? "").trim();
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/iu.exec(text);
  const multiplier = match ? SIZE_MULTIPLIERS[match[2].toLowerCase()] : undefined;
  const amount = match ? Number(match[1]) : Number.NaN;
  if (multiplier === undefined || !Number.isFinite(amount) || amount < 0) {
    throw new Error(`--bake-cache-max must be a non-negative size such as 2G, 512M, or 0, got: ${value}`);
  }
  const bytes = Math.round(amount * multiplier);
  if (!Number.isSafeInteger(bytes)) {
    throw new Error(`--bake-cache-max is too large, got: ${value}`);
  }
  return bytes;
}

/**
 * 上限の決め方: CLI（option）> env `AKARI_BAKE_CACHE_MAX_BYTES` > 既定 2 GiB。
 * env が不正なときは既定へ落とす（起動を止めない）。
 * @returns {number}
 */
export function resolveBakeCacheMaxBytes({ option = undefined, env = process.env } = {}) {
  if (option !== undefined && option !== null) return Number(option);
  const raw = env?.[BAKE_CACHE_MAX_ENV];
  if (raw === undefined || raw === null || String(raw).trim() === "") return BAKE_CACHE_DEFAULT_MAX_BYTES;
  try {
    return parseBakeCacheMaxBytes(raw);
  } catch {
    return BAKE_CACHE_DEFAULT_MAX_BYTES;
  }
}

const CANONICAL_CACHE_KEY = /^[0-9a-f]{64}$/u;

function cacheKeyForName(name) {
  for (const suffix of CACHE_FILE_SUFFIXES) {
    if (name.endsWith(suffix)) {
      const key = name.slice(0, -suffix.length);
      if (CANONICAL_CACHE_KEY.test(key)) return key;
      return null;
    }
  }
  return null;
}

function isSameOrInside(root, target) {
  const local = relative(root, target);
  return local === "" || (local !== ".." && !local.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(local));
}

/**
 * キャッシュのディレクトリ（祖先 `.akari` / `cache` を含む）の実体を検査する。
 * シンボリックリンクが project の外を指す・途中がディレクトリでない・実体を読めないときは
 * `safe: false`（読み書きも整理も行わない）。存在しない下位ディレクトリは作成予定として安全。
 * @returns {Promise<{ directory: string | null, safe: boolean, reason: string | null }>}
 */
export async function inspectBakeCacheDirectory(projectRoot) {
  if (typeof projectRoot !== "string" || projectRoot === "") {
    return { directory: null, safe: false, reason: "projectRoot is missing" };
  }
  const directory = bakeCacheDirectory(projectRoot);
  let root;
  try {
    root = await realpath(resolve(projectRoot));
  } catch (error) {
    return { directory, safe: false, reason: `project root cannot be resolved: ${error?.message ?? error}` };
  }
  let current = root;
  for (const component of [".akari", "cache", "part-bake"]) {
    const candidate = join(current, component);
    let info;
    try {
      info = await lstat(candidate);
    } catch (error) {
      if (error?.code === "ENOENT") return { directory, safe: true, reason: null };
      return { directory, safe: false, reason: `cannot inspect ${component}: ${error?.message ?? error}` };
    }
    if (info.isSymbolicLink()) {
      let actual;
      try {
        actual = await realpath(candidate);
      } catch (error) {
        return { directory, safe: false, reason: `${component} symlink cannot be resolved: ${error?.message ?? error}` };
      }
      if (!isSameOrInside(root, actual)) {
        return { directory, safe: false, reason: `${component} symlink points outside the project` };
      }
      let actualInfo;
      try {
        actualInfo = await stat(actual);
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

async function ownsAlphaMarker(directory, key, name, path, kind, protectedPaths) {
  if (protectedPaths.has(resolve(path)) || protectedPaths.has(canonicalIntakePath(path))) return false;
  try {
    if (!(await lstat(path)).isFile()) return false;
    const meta = JSON.parse(await readFile(path, "utf8"));
    return alphaMetaMatches({
      meta,
      kind,
      input: join(directory, `${key}.mov`),
      output: join(directory, name.slice(0, -".json".length)),
    });
  } catch {
    return false;
  }
}

async function scanCacheFiles(directory, protectedPaths) {
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  const entries = [];
  for (const name of names) {
    const key = cacheKeyForName(name);
    if (key === null) continue;
    const path = join(directory, name);
    let info;
    try {
      info = await lstat(path);
    } catch {
      continue;
    }
    if (!info.isFile()) continue;
    const alphaKind = ALPHA_DERIVATIVE_KINDS[name.match(/\.(color|mask)\.mp4\.json$/u)?.[1]];
    if (alphaKind && !(await ownsAlphaMarker(directory, key, name, path, alphaKind, protectedPaths))) continue;
    entries.push({ key, name, path, bytes: info.size, alphaKind });
  }
  return entries;
}

// sidecar がその key の台帳として読めるか。壊れた JSON・別 key・欠落は「台帳に載らない」
// （= 削除対象にしない）。
async function hasValidLedger(directory, key) {
  const path = join(directory, `${key}.json`);
  let info;
  try {
    info = await lstat(path);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;
  let sidecar;
  try {
    sidecar = JSON.parse(await readFile(path, "utf8"));
  } catch {
    return false;
  }
  return Boolean(sidecar && typeof sidecar === "object" && !Array.isArray(sidecar) && sidecar.key === key);
}

// sidecar から「最後に使った時刻」を読む。壊れた json・key 不一致・時刻なしは最古扱い
// （Number.NEGATIVE_INFINITY）。sidecar version は見ない（v1 に lastUsedAt を足しただけ）。
async function readCacheTimestamp(directory, key) {
  let sidecar;
  try {
    sidecar = JSON.parse(await readFile(join(directory, `${key}.json`), "utf8"));
  } catch {
    return { value: Number.NEGATIVE_INFINITY, text: null, valid: false };
  }
  if (!sidecar || typeof sidecar !== "object" || Array.isArray(sidecar) || sidecar.key !== key) {
    return { value: Number.NEGATIVE_INFINITY, text: null, valid: false };
  }
  const text = typeof sidecar.lastUsedAt === "string" && sidecar.lastUsedAt !== ""
    ? sidecar.lastUsedAt
    : (typeof sidecar.createdAt === "string" && sidecar.createdAt !== "" ? sidecar.createdAt : null);
  const value = text === null ? Number.NaN : Date.parse(text);
  if (!Number.isFinite(value)) return { value: Number.NEGATIVE_INFINITY, text, valid: true };
  return { value, text, valid: true };
}

/**
 * キャッシュを容量上限まで LRU で間引く（純関数。I/O は fs だけ）。
 * `lastUsedAt ?? createdAt` の古い順に、合計が `maxBytes` 以下になるまで `<key>.mov` /
 * `<key>.json`、色・マスクの MP4 と所有確認済みの付随 JSON を消す。`keep` の key は消さない。
 * 有効な台帳に載らないキーは残す。`maxBytes: 0` は無制限。
 * 削除の失敗（EACCES 等）は `onWarning` に渡して続行する。
 * @returns {Promise<{ before: number, after: number, removed: Array<{ key: string, bytes: number, lastUsedAt: string | null }> }>}
 */
export async function pruneBakeCache({ projectRoot, maxBytes = BAKE_CACHE_DEFAULT_MAX_BYTES, keep = new Set(), onWarning = null } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") {
    return { before: 0, after: 0, removed: [], warning: null };
  }
  const inspection = await inspectBakeCacheDirectory(projectRoot);
  if (inspection.safe !== true) {
    return { before: 0, after: 0, removed: [], warning: `bake cache disabled: ${inspection.reason}` };
  }
  const directory = inspection.directory;
  const protectedPaths = await resolveIntakeProtectedPaths({ projectRoot });
  const files = await scanCacheFiles(directory, protectedPaths);
  const before = files.reduce((sum, file) => sum + file.bytes, 0);
  if (!(Number(maxBytes) > 0) || before <= Number(maxBytes)) {
    return { before, after: before, removed: [], warning: null };
  }
  const keepKeys = keep instanceof Set ? keep : new Set(keep ?? []);
  const grouped = new Map();
  for (const file of files) {
    if (!grouped.has(file.key)) grouped.set(file.key, []);
    grouped.get(file.key).push(file);
  }
  const entries = [];
  for (const [key, keyFiles] of grouped) {
    if (keepKeys.has(key)) continue;
    // 削除対象は正規キーかつ有効な台帳（sidecar）に載るものだけ。孤児 mov・壊れた json・
    // キー形式でない名前には触らない（B1）。
    if (!(await hasValidLedger(directory, key))) continue;
    const timestamp = await readCacheTimestamp(directory, key);
    entries.push({ key, files: keyFiles, order: timestamp.value, lastUsedAt: timestamp.text });
  }
  // 古い順。同時刻は key で決める（走査順に依らない）。
  entries.sort((left, right) => (left.order - right.order) || left.key.localeCompare(right.key, "en"));
  const removed = [];
  let total = before;
  for (const entry of entries) {
    if (total <= Number(maxBytes)) break;
    let removedBytes = 0;
    let removedAny = false;
    for (const file of entry.files) {
      if (file.alphaKind && !(await ownsAlphaMarker(directory, file.key, file.name, file.path, file.alphaKind, protectedPaths))) continue;
      try {
        await rm(file.path, { force: true });
        removedBytes += file.bytes;
        removedAny = true;
      } catch (error) {
        if (typeof onWarning === "function") onWarning(`bake cache prune could not remove ${file.name}: ${error?.message ?? error}`);
      }
    }
    if (removedAny) {
      total -= removedBytes;
      removed.push({ key: entry.key, bytes: removedBytes, lastUsedAt: entry.lastUsedAt });
    }
  }
  // 失敗した削除も含めた「実際に残った量」を返す。
  const remaining = await scanCacheFiles(directory, protectedPaths);
  const after = remaining.reduce((sum, file) => sum + file.bytes, 0);
  return { before, after, removed, warning: null };
}

export function bakeCacheDirectory(projectRoot) {
  return join(resolve(projectRoot), BAKE_CACHE_DIRECTORY);
}

export function bakeCachePaths(projectRoot, key) {
  const directory = bakeCacheDirectory(projectRoot);
  return {
    directory,
    movPath: join(directory, `${key}.mov`),
    sidecarPath: join(directory, `${key}.json`),
    relativeMov: join(BAKE_CACHE_DIRECTORY, `${key}.mov`).replaceAll("\\", "/"),
  };
}

// receipt に載せる短縮キー（sha256 の先頭 16 桁）。
export function shortBakeCacheKey(key) {
  return typeof key === "string" && key !== "" ? key.slice(0, 16) : null;
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function finiteNumber(value, fallback = null) {
  return Number.isFinite(Number(value)) ? Number(value) : fallback;
}

// 断片 HTML が参照する project 内ファイルを列挙する。
// `extractFragmentAssetReferences` は相対参照（残った `<script src>`・CSS url() など）を、
// `scanFragmentCssUrls` は CSS url() を返す。ただし取り込み後の HTML では画像・音声が
// `data:` / `/media/...` に置き換わっており、fragment-assets はその両方を意図的に除外する。
// そのため `/media/...` と `<script src>` / `<link href>` はここで補って列挙する。
function fragmentReferenceValues(html, htmlPath) {
  const values = [];
  if (typeof html !== "string" || html === "") return values;
  for (const reference of extractFragmentAssetReferences(html, htmlPath ?? "")) values.push(reference.raw);
  for (const value of scanFragmentCssUrls(html).values) values.push(value);
  // srcset は契約の列挙に無いので見ない。タグ名で対象を絞り、<a href> 等は拾わない。
  const tags = /<!--[\s\S]*?-->|<([a-z][\w:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu;
  const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
  let tag;
  while ((tag = tags.exec(html)) !== null) {
    const name = tag[1]?.toLowerCase();
    if (!name) continue;
    const sourceTags = new Set(["video", "source", "img", "audio", "script"]);
    if (!sourceTags.has(name) && name !== "link") continue;
    const openingLength = 1 + tag[1].length;
    for (const attribute of tag[0].slice(openingLength, -1).matchAll(attributes)) {
      const key = attribute[1].toLowerCase();
      if (name === "link" ? key !== "href" : (key !== "src" && !(name === "video" && key === "poster"))) continue;
      const value = attribute[2] ?? attribute[3] ?? attribute[4];
      if (value !== undefined) values.push(value);
    }
  }
  return values;
}

function normalizeReferencePath(raw, projectRoot, htmlPath) {
  const value = raw.trim();
  if (value === "" || SKIPPED_REFERENCE.test(value)) return { skip: true };
  let target;
  if (value.startsWith("/media/")) {
    let local;
    try {
      local = decodeURIComponent(value.slice("/media/".length));
    } catch {
      return { error: "undecodable media reference" };
    }
    target = resolve(projectRoot, local);
  } else if (value.startsWith("/")) {
    // fragment-assets が project 相対の `data:` / `/media/` 以外に書き換えることは無いが、
    // サイト絶対の `/foo` も project root 基準で解決する（無ければ fail-safe でミス）。
    target = resolve(projectRoot, value.slice(1));
  } else if (SCHEME.test(value)) {
    // data: / blob: / http(s): / `//` 以外のスキームは project 内ファイルとして解決できない。
    return { error: `unsupported reference scheme: ${value.slice(0, 32)}` };
  } else {
    if (typeof htmlPath !== "string" || htmlPath === "") return { error: "relative reference without a fragment path" };
    target = resolve(projectRoot, join(dirname(htmlPath), value));
  }
  return { target };
}

async function resolveTargetReferenceHash({ root, target, raw, cache }) {
  let actual;
  let info;
  try {
    actual = await realpath(target);
    info = await stat(actual);
  } catch {
    return { error: `reference does not resolve: ${raw.slice(0, 64)}` };
  }
  const local = relative(root, actual);
  if (local === "" || local === ".." || local.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(local)) {
    return { error: `reference is outside the project: ${raw.slice(0, 64)}` };
  }
  if (!info.isFile()) return { error: `reference is not a file: ${raw.slice(0, 64)}` };
  const path = local.replaceAll("\\", "/");
  if (cache.has(path)) return { path };
  let sha256;
  try {
    sha256 = await sha256File(actual);
  } catch {
    return { error: `reference is not readable: ${raw.slice(0, 64)}` };
  }
  cache.set(path, { path, sha256, bytes: info.size });
  return { path };
}

async function resolveReferenceHash({ projectRoot, root, htmlPath, raw, cache }) {
  const normalized = normalizeReferencePath(raw, projectRoot, htmlPath);
  if (normalized.skip === true) return null;
  if (normalized.error) return { error: normalized.error };
  return resolveTargetReferenceHash({ root, target: normalized.target, raw, cache });
}

// ランタイム宣言（glass の backdrop・3D の model / terrain / フォント / テクスチャなど）が
// 参照する project 内ファイル。`extractRuntimeAssetReferences` の返す path は project root
// 基準（three は fallbackPath も持つ）。render-inputs と同じ順で解決し、1 つでも解決できなければ
// fail-safe で null（キーを作らない）。
async function resolveRuntimeReferenceHashes({ root, html, htmlPath, cache }) {
  let references;
  try {
    references = extractRuntimeAssetReferences(html, htmlPath ?? undefined, "bake");
  } catch {
    return null;
  }
  for (const reference of references) {
    const candidates = [reference?.path, reference?.fallbackPath]
      .filter((value) => typeof value === "string" && value !== "");
    let resolved = null;
    let lastError = null;
    for (const candidate of candidates) {
      const target = resolve(root, candidate);
      const attempt = await resolveTargetReferenceHash({ root, target, raw: candidate, cache });
      if (!attempt.error) {
        resolved = attempt;
        break;
      }
      lastError = attempt.error;
    }
    if (resolved === null) return lastError ?? "runtime reference has no path";
  }
  return { ok: true };
}

/**
 * 断片が参照する project 内ファイルの sha256 を列挙する。
 * 1 つでも解決できない・project root の外・読めないなら null（fail-safe）。
 * @returns {Promise<Array<{ path: string, sha256: string, bytes: number }> | null>}
 */
export async function collectBakeReferenceHashes({ projectRoot, html, htmlPath = null } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  const { unfinished } = scanFragmentCssUrls(typeof html === "string" ? html : "");
  if (unfinished.length > 0) return null;
  let root;
  try {
    root = await realpath(resolve(projectRoot));
  } catch {
    return null;
  }
  const cache = new Map();
  for (const raw of fragmentReferenceValues(html, htmlPath)) {
    const resolved = await resolveReferenceHash({ projectRoot: root, root, htmlPath, raw, cache });
    if (resolved === null) continue;
    if (resolved.error) return null;
  }
  const runtime = await resolveRuntimeReferenceHashes({ root, html, htmlPath, cache });
  if (runtime?.ok !== true) return null;
  return [...cache.values()].sort((left, right) => left.path.localeCompare(right.path, "en"));
}

/**
 * ベイク 1 本の内容アドレスキー。同じ入力なら同じキー、どれか 1 つでも変われば別キー。
 * `electronVersion` を省略したときだけ `readElectronVersion(executable)` を読む。
 * @returns {Promise<{ key: string, references: Array<{ path: string, sha256: string, bytes: number }> } | null>}
 */
export async function bakeCacheKey({
  projectRoot,
  overlayId = null,
  html,
  htmlPath = null,
  derived,
  electronExecutable,
  electronVersion,
  totalFrames,
  startFrames = 0,
  durationFrames,
  fps,
  width,
  height,
} = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  if (typeof html !== "string" || html === "") return null;
  if (typeof electronExecutable !== "string" || electronExecutable === "") return null;
  if (!derived || typeof derived !== "object") return null;
  const references = await collectBakeReferenceHashes({ projectRoot, html, htmlPath });
  if (references === null) return null;
  const version = electronVersion === undefined
    ? await readElectronVersion(electronExecutable)
    : electronVersion;
  const payload = {
    version: BAKE_CACHE_VERSION,
    ...(overlayId === null ? {} : { overlayId: String(overlayId) }),
    derived,
    html,
    references,
    electron: {
      executable: resolve(electronExecutable),
      version: String(version ?? "unknown").trim() || "unknown",
    },
    window: {
      totalFrames: finiteNumber(totalFrames),
      startFrames: finiteNumber(startFrames, 0),
      durationFrames: finiteNumber(durationFrames),
    },
    fps: finiteNumber(fps),
    output: { width: finiteNumber(width), height: finiteNumber(height) },
  };
  const key = createHash("sha256").update(canonicalJson(payload)).digest("hex");
  return { key, references, electronVersion: payload.electron.version };
}

/**
 * ヒット条件: mov と sidecar があり、sidecar の sha256 が mov の実 hash と一致し、
 * frames が今回のコマ数と一致する。どれか欠ければ null（ミス）。
 * ヒットしたら sidecar の `lastUsedAt` を atomic に更新する（失敗してもヒットは返す）。
 * @returns {Promise<null | { key: string, movPath: string, relativeMov: string, sha256: string, bytes: number, frames: number, overlayId: unknown, createdAt: unknown, lastUsedAt: string, electron: unknown }>}
 */
export async function readBakeCache({ projectRoot, key, totalFrames } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "" || typeof key !== "string" || key === "") return null;
  if ((await inspectBakeCacheDirectory(projectRoot)).safe !== true) return null;
  const paths = bakeCachePaths(projectRoot, key);
  let sidecar;
  try {
    sidecar = JSON.parse(await readFile(paths.sidecarPath, "utf8"));
  } catch {
    return null;
  }
  if (!sidecar || typeof sidecar !== "object" || Array.isArray(sidecar)) return null;
  if (sidecar.version !== BAKE_SIDECAR_VERSION || sidecar.key !== key) return null;
  if (!Number.isFinite(sidecar.frames) || sidecar.frames !== Number(totalFrames)) return null;
  if (typeof sidecar.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(sidecar.sha256)) return null;
  let actual;
  try {
    actual = await sha256File(paths.movPath);
  } catch {
    return null;
  }
  if (actual !== sidecar.sha256) return null;
  let info;
  try {
    info = await stat(paths.movPath);
  } catch {
    return null;
  }
  if (!info.isFile()) return null;
  if (Number.isFinite(sidecar.bytes) && sidecar.bytes !== info.size) return null;
  // ヒットで「最後に使った時刻」を進める。更新に失敗してもヒットは成立させる
  // （次回の LRU が少し古く見えるだけ）。
  const lastUsedAt = new Date().toISOString();
  const sidecarTemporary = `${paths.sidecarPath}.${process.pid}.tmp`;
  try {
    await writeFile(sidecarTemporary, `${JSON.stringify({ ...sidecar, lastUsedAt }, null, 2)}\n`, "utf8");
    await rename(sidecarTemporary, paths.sidecarPath);
  } catch {
    await rm(sidecarTemporary, { force: true }).catch(() => {});
  }
  return {
    key,
    movPath: paths.movPath,
    relativeMov: paths.relativeMov,
    sha256: actual,
    bytes: info.size,
    frames: sidecar.frames,
    overlayId: sidecar.overlayId ?? null,
    createdAt: sidecar.createdAt ?? null,
    lastUsedAt,
    electron: sidecar.electron ?? null,
  };
}

// 焼けた mov を copyFile → rename でキャッシュへ入れる（sidecar も同じ作法）。
// 途中で失敗しても tmp を残さない。
export async function writeBakeCache({
  projectRoot,
  key,
  overlayId,
  sourcePath,
  frames,
  electron = "unknown",
} = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/u.test(key)) return null;
  if (typeof sourcePath !== "string" || sourcePath === "") return null;
  if ((await inspectBakeCacheDirectory(projectRoot)).safe !== true) return null;
  const paths = bakeCachePaths(projectRoot, key);
  await mkdir(paths.directory, { recursive: true });
  const sha256 = await sha256File(sourcePath);
  const bytes = (await stat(sourcePath)).size;
  const movTemporary = `${paths.movPath}.${process.pid}.tmp`;
  try {
    await copyFile(sourcePath, movTemporary);
    await rename(movTemporary, paths.movPath);
  } catch (error) {
    await rm(movTemporary, { force: true }).catch(() => {});
    throw error;
  }
  const createdAt = new Date().toISOString();
  const sidecar = {
    version: BAKE_SIDECAR_VERSION,
    key,
    overlayId: overlayId === null || overlayId === undefined ? null : String(overlayId),
    sha256,
    bytes,
    frames: finiteNumber(frames),
    electron: String(electron ?? "unknown"),
    createdAt,
    lastUsedAt: createdAt,
  };
  const sidecarTemporary = `${paths.sidecarPath}.${process.pid}.tmp`;
  try {
    await writeFile(sidecarTemporary, `${JSON.stringify(sidecar, null, 2)}\n`, "utf8");
    await rename(sidecarTemporary, paths.sidecarPath);
  } catch (error) {
    await rm(sidecarTemporary, { force: true }).catch(() => {});
    throw error;
  }
  return { ...sidecar, movPath: paths.movPath, relativeMov: paths.relativeMov };
}
