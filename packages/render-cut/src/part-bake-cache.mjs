// 不適格部品のベイク結果（透明 ProRes 4444 の mov）を project 内に内容アドレスで保存する
// （契約 §14.6）。キーは「焼き器・派生 edit の作り方の版 + 派生 edit + 断片 HTML +
// 断片が参照する project 内ファイルの sha256 + Electron の実体 + 窓・出力」。opacity / blend は
// レイヤー合成側で当てるのでキーに入れない。project の絶対パス・時刻も入れない。
//
// fail-safe: 参照を 1 つでも解決できない・project root の外・読めないなら `bakeCacheKey` は
// null を返す。呼び出し側はそれをミスとして焼き、キャッシュへ保存しない（壊れた入力で
// 古い mov を当てない）。壊れたキャッシュ（mov 欠落・sha 不一致・コマ数不一致）もミス。
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { readElectronVersion } from "../../gpu-export/src/capability-cache.mjs";
import { extractFragmentAssetReferences, scanFragmentCssUrls } from "./fragment-assets.mjs";
import { sha256File } from "./render-support.mjs";

// 焼き器（osr-export）・派生 edit / 実行時 edit の作り方を変えたら上げる。
export const BAKE_CACHE_VERSION = 1;
// sidecar の保存形式。キーとは独立に上げる。
export const BAKE_SIDECAR_VERSION = 1;
export const BAKE_CACHE_CHOICES = Object.freeze(["on", "off"]);
export const BAKE_CACHE_DIRECTORY = join(".akari", "cache", "part-bake");

const SCHEME = /^[a-z][a-z\d+.-]*:/iu;
const SKIPPED_REFERENCE = /^(?:data:|blob:|https?:|\/\/|#)/iu;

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

async function resolveReferenceHash({ projectRoot, root, htmlPath, raw, cache }) {
  const normalized = normalizeReferencePath(raw, projectRoot, htmlPath);
  if (normalized.skip === true) return null;
  if (normalized.error) return { error: normalized.error };
  let actual;
  let info;
  try {
    actual = await realpath(normalized.target);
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
  const references = [];
  for (const raw of fragmentReferenceValues(html, htmlPath)) {
    const resolved = await resolveReferenceHash({ projectRoot: root, root, htmlPath, raw, cache });
    if (resolved === null) continue;
    if (resolved.error) return null;
    references.push(resolved.path);
  }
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
 * @returns {Promise<null | { key: string, movPath: string, relativeMov: string, sha256: string, bytes: number, frames: number, overlayId: unknown, createdAt: unknown, electron: unknown }>}
 */
export async function readBakeCache({ projectRoot, key, totalFrames } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "" || typeof key !== "string" || key === "") return null;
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
  return {
    key,
    movPath: paths.movPath,
    relativeMov: paths.relativeMov,
    sha256: actual,
    bytes: info.size,
    frames: sidecar.frames,
    overlayId: sidecar.overlayId ?? null,
    createdAt: sidecar.createdAt ?? null,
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
  const sidecar = {
    version: BAKE_SIDECAR_VERSION,
    key,
    overlayId: overlayId === null || overlayId === undefined ? null : String(overlayId),
    sha256,
    bytes,
    frames: finiteNumber(frames),
    electron: String(electron ?? "unknown"),
    createdAt: new Date().toISOString(),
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
