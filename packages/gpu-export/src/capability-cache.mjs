// DOM 層の能力キャッシュ（親 Node プロセス）。
//
// 1 回目の GPU 書き出しで子プロセスの能力プローブが測った `gpu.domLayer.capabilities` を
// Electron 実行ファイルごとに保存し、2 回目以降の eligibility が版に追従できるようにする。
// キーは `sha256(executable の絶対パス + "\n" + Electron の version ファイル内容)`。
// 置き場は `<projectRoot>/.akari/cache/gpu-capabilities/<key>.json` で、project の外には書かない。
// 壊れた JSON・欠けたキー・未知の launcher はすべて「未知」= null（従来どおり保守的に判定）。
import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const CAPABILITY_CACHE_DIRECTORY = join(".akari", "cache", "gpu-capabilities");
const UNKNOWN_VERSION = "unknown";

export function capabilityCacheDirectory(projectRoot) {
  return join(resolve(projectRoot), CAPABILITY_CACHE_DIRECTORY);
}

// Electron の dist は `version` ファイルを dist 直下に持つ。macOS の .app では実行ファイルが
// dist/Electron.app/Contents/MacOS/Electron なので、候補を順に見る。無ければ "unknown"。
export function electronVersionFileCandidates(executable) {
  if (typeof executable !== "string" || executable === "") return null;
  const candidates = [
    join(dirname(executable), "version"),
    resolve(dirname(executable), "..", "..", "..", "version"),
  ];
  return candidates;
}

export async function readElectronVersion(executable) {
  for (const candidate of electronVersionFileCandidates(executable) ?? []) {
    try {
      const value = (await readFile(candidate, "utf8")).trim();
      if (value !== "") return value;
    } catch {}
  }
  return UNKNOWN_VERSION;
}

export function capabilityCacheKey({ executable, electronVersion = UNKNOWN_VERSION } = {}) {
  if (typeof executable !== "string" || executable === "") {
    throw new Error("capability cache key requires an Electron executable path");
  }
  return createHash("sha256")
    .update(`${resolve(executable)}\n${String(electronVersion ?? UNKNOWN_VERSION).trim() || UNKNOWN_VERSION}`)
    .digest("hex");
}

export async function capabilityCachePath({ projectRoot, launcher }) {
  const executable = launcher?.executable;
  if (typeof executable !== "string" || executable === "" || launcher?.tier === 3) return null;
  const electronVersion = await readElectronVersion(executable);
  const key = capabilityCacheKey({ executable, electronVersion });
  return { key, path: join(capabilityCacheDirectory(projectRoot), `${key}.json`) };
}

// 形が崩れた値は未知扱い。probe の 5 項目がすべて型どおりのときだけ返す。
export function normalizeCachedCapabilities(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { drawElementImage, backfaceHidden, video, requestPaint, settlePolicy } = value;
  const layoutAttribute = value.layoutAttribute;
  if (typeof drawElementImage !== "boolean" || typeof backfaceHidden !== "boolean"
    || typeof video !== "boolean" || typeof requestPaint !== "boolean") return null;
  if (layoutAttribute !== null && layoutAttribute !== "layoutsubtree" && layoutAttribute !== "drawable") return null;
  if (typeof settlePolicy !== "string") return null;
  return {
    drawElementImage,
    layoutAttribute,
    backfaceHidden,
    video,
    requestPaint,
    settlePolicy,
    ...(typeof value.chromium === "string" ? { chromium: value.chromium } : {}),
    ...(typeof value.electron === "string" ? { electron: value.electron } : {}),
    ...(Number.isFinite(value.probeMs) ? { probeMs: Math.max(0, Math.round(value.probeMs)) } : {}),
  };
}

function isSameOrInside(root, target) {
  const local = relative(root, target);
  return local === "" || (local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local));
}

// キャッシュの祖先を実体 root から lstat で辿る（media-bin の
// inspectColorIntakeCacheDirectory と同じ考え方）。リンク経由の project root でも誤拒否しない。
// 存在しない下位ディレクトリはこれから作る予定として安全。
async function inspectCapabilityCacheAncestors(projectRoot, targetPath) {
  if (typeof projectRoot !== "string" || projectRoot === "") {
    return { safe: false, reason: "projectRoot is missing" };
  }
  const lexicalRoot = resolve(projectRoot);
  const target = resolve(targetPath);
  let root;
  try {
    root = await realpath(lexicalRoot);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { safe: true, reason: null };
    return { safe: false, reason: `project root cannot be resolved: ${error?.message ?? error}` };
  }
  let relativeTarget;
  if (isSameOrInside(lexicalRoot, target)) relativeTarget = relative(lexicalRoot, target);
  else if (isSameOrInside(root, target)) relativeTarget = relative(root, target);
  else return { safe: false, reason: "cache path escapes the project" };
  const components = relativeTarget === "" ? [] : relativeTarget.split(sep).filter(Boolean);
  let current = root;
  for (const component of components) {
    const candidate = join(current, component);
    let info;
    try {
      info = await lstat(candidate);
    } catch (error) {
      if (error?.code === "ENOENT") return { safe: true, reason: null };
      return { safe: false, reason: `cannot inspect ${component}: ${error?.message ?? error}` };
    }
    if (info.isSymbolicLink()) {
      let actual;
      try {
        actual = await realpath(candidate);
      } catch (error) {
        return { safe: false, reason: `${component} symlink cannot be resolved: ${error?.message ?? error}` };
      }
      if (!isSameOrInside(root, actual)) {
        return { safe: false, reason: `${component} symlink points outside the project` };
      }
      let actualInfo;
      try {
        actualInfo = await stat(actual);
      } catch (error) {
        return { safe: false, reason: `${component} cannot be inspected: ${error?.message ?? error}` };
      }
      if (!actualInfo.isDirectory()) {
        return { safe: false, reason: `${component} does not point to a directory` };
      }
      current = actual;
      continue;
    }
    if (!info.isDirectory()) {
      return { safe: false, reason: `${component} is not a directory` };
    }
    current = candidate;
  }
  return { safe: true, reason: null };
}

async function inspectCapabilityCacheTarget(projectRoot, cachePath) {
  const directoryInspection = await inspectCapabilityCacheAncestors(projectRoot, dirname(cachePath));
  if (!directoryInspection.safe) return directoryInspection;
  let info;
  try {
    info = await lstat(resolve(cachePath));
  } catch (error) {
    if (error?.code === "ENOENT") return directoryInspection;
    return { safe: false, reason: `cannot inspect cache file: ${error?.message ?? error}` };
  }
  if (info.isSymbolicLink()) return { safe: false, reason: "cache file is a symbolic link" };
  if (!info.isFile()) return { safe: false, reason: "cache file is not a regular file" };
  return directoryInspection;
}

export async function readCapabilityCache({ projectRoot, launcher } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  const located = await capabilityCachePath({ projectRoot, launcher });
  if (located === null) return null;
  if (!(await inspectCapabilityCacheTarget(projectRoot, located.path)).safe) return null;
  try {
    const parsed = JSON.parse(await readFile(located.path, "utf8"));
    // 保存形式は { version: 1, capabilities }。旧形式（capabilities を直に置く）も読む。
    return normalizeCachedCapabilities(parsed?.capabilities ?? parsed);
  } catch {
    return null;
  }
}

export async function writeCapabilityCache({ projectRoot, launcher, capabilities } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  const normalized = normalizeCachedCapabilities(capabilities);
  if (normalized === null) return null;
  const located = await capabilityCachePath({ projectRoot, launcher });
  if (located === null) return null;
  if (!(await inspectCapabilityCacheTarget(projectRoot, located.path)).safe) return null;
  const directory = dirname(located.path);
  await mkdir(directory, { recursive: true });
  const temporary = `${located.path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, capabilities: normalized }, null, 2)}\n`, { flag: "wx" });
  try {
    await rename(temporary, located.path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return located.path;
}
