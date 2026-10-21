// DOM 層の能力キャッシュ（親 Node プロセス）。
//
// 1 回目の GPU 書き出しで子プロセスの能力プローブが測った `gpu.domLayer.capabilities` を
// Electron 実行ファイルごとに保存し、2 回目以降の eligibility が版に追従できるようにする。
// キーは `sha256(executable の絶対パス + "\n" + Electron の version ファイル内容)`。
// 置き場は `<projectRoot>/.akari/cache/gpu-capabilities/<key>.json` で、project の外には書かない。
// 壊れた JSON・欠けたキー・未知の launcher はすべて「未知」= null（従来どおり保守的に判定）。
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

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

export async function readCapabilityCache({ projectRoot, launcher } = {}) {
  if (typeof projectRoot !== "string" || projectRoot === "") return null;
  const located = await capabilityCachePath({ projectRoot, launcher });
  if (located === null) return null;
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
  const directory = dirname(located.path);
  await mkdir(directory, { recursive: true });
  const temporary = `${located.path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, capabilities: normalized }, null, 2)}\n`);
  try {
    await rename(temporary, located.path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return located.path;
}
