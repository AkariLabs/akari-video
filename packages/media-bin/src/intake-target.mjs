import fs from "node:fs";
import path from "node:path";

// 派生物・メタデータの末端を lstat で見る。シンボリックリンクや通常ファイル以外
// （FIFO・ディレクトリ・デバイス等）は開かず、待たずに拒否する。
export function inspectTerminalFile(filePath) {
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

// Resolve existing ancestors as well, so a missing file declared through a directory
// alias is protected before intake creates it.
export function canonicalIntakePath(filePath) {
  const absolute = path.resolve(filePath);
  try {
    return fs.realpathSync(absolute);
  } catch {
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(canonicalIntakePath(parent), path.basename(absolute));
  }
}

export function intakeMetaPath(output) {
  return `${output}.json`;
}

export function isProtectedIntakeTarget(output, protectedPaths) {
  return [output, intakeMetaPath(output)].some((file) =>
    protectedPaths.has(path.resolve(file)) || protectedPaths.has(canonicalIntakePath(file)));
}

export function inspectIntakeTarget(output, { protectedPaths, ownsMeta }) {
  if (isProtectedIntakeTarget(output, protectedPaths)) return { state: "occupied" };
  const terminal = inspectTerminalFile(output);
  const metaPath = intakeMetaPath(output);
  const metaTerminal = inspectTerminalFile(metaPath);
  for (const status of [terminal, metaTerminal]) {
    if (status.state === "unsafe") return status;
  }
  if (metaTerminal.state === "missing") {
    return { state: terminal.state === "missing" ? "missing" : "legacy", info: terminal.info };
  }
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  } catch {
    return { state: "occupied" };
  }
  if (!ownsMeta(meta)) return { state: "occupied" };
  return { state: terminal.state === "missing" ? "missing" : "owned", info: terminal.info, meta };
}

export function versionedIntakePath(output, attempt) {
  if (attempt === 1) return output;
  const { dir, name, ext } = path.parse(output);
  return path.join(dir, `${name}.v${attempt}${ext}`);
}
