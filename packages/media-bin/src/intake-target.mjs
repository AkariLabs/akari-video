import fs from "node:fs";
import path from "node:path";

import { extractFragmentAssetReferences } from "../../render-cut/src/fragment-assets.mjs";
import {
  enumerateDeclaredRenderInputs,
  extractRuntimeAssetReferences,
  resolveDeclaredMediaEntity,
} from "../../render-cut/src/render-inputs.mjs";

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

export function inspectIntakeTarget(output, { protectedPaths, ownsMeta, metaPath = intakeMetaPath(output) }) {
  if (isProtectedIntakeTarget(output, protectedPaths)) return { state: "occupied" };
  const terminal = inspectTerminalFile(output);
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
  if (!ownsMeta(meta, terminal.info)) return { state: "occupied", meta };
  return { state: terminal.state === "missing" ? "missing" : "owned", info: terminal.info, meta };
}

export function versionedIntakePath(output, attempt) {
  if (attempt === 1) return output;
  const { dir, name, ext } = path.parse(output);
  return path.join(dir, `${name}.v${attempt}${ext}`);
}

export function addIntakeProtectedPath(set, value, projectRoot, env = process.env) {
  if (typeof value !== "string" || value === "") return;
  const resolved = projectRoot !== null && !path.isAbsolute(value)
    ? path.resolve(projectRoot, value)
    : path.resolve(value);
  set.add(resolved);
  set.add(canonicalIntakePath(resolved));
  try {
    fs.realpathSync(resolved);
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
  add(edit?.source?.proxy);
  add(edit?.output?.look?.lut);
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
  const collectOverlay = (overlay, index) => {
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
  };
  const visitItems = (items) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.source?.path === "string") add(item.source.path);
      if (typeof item.source?.baked === "string") add(item.source.baked);
      if (typeof item.source?.html === "string") collectOverlay(item.source, item.id);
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
  (Array.isArray(edit.overlays) ? edit.overlays : []).forEach(collectOverlay);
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

function addDeclaredEntry(set, entry, projectRoot, env = process.env) {
  if (typeof entry === "string") {
    addIntakeProtectedPath(set, entry, projectRoot, env);
    return;
  }
  if (!entry || typeof entry !== "object") return;
  if (typeof entry.absolute_path === "string") addIntakeProtectedPath(set, entry.absolute_path, projectRoot, env);
  if (typeof entry.lexical_path === "string") addIntakeProtectedPath(set, entry.lexical_path, projectRoot, env);
  if (typeof entry.path === "string") addIntakeProtectedPath(set, entry.path, projectRoot, env);
}

export async function resolveIntakeProtectedPaths({ projectRoot, edit, declaredInputs, env }) {
  const resolvedRoot = typeof projectRoot === "string" && projectRoot !== ""
    ? path.resolve(projectRoot)
    : null;
  const set = new Set();
  if (Array.isArray(declaredInputs)) {
    for (const entry of declaredInputs) addDeclaredEntry(set, entry, resolvedRoot, env);
  } else if (edit && typeof edit === "object" && resolvedRoot !== null) {
    let enumerated = null;
    try {
      enumerated = await enumerateDeclaredRenderInputs({ projectRoot: resolvedRoot, edit, env });
    } catch {
      enumerated = null;
    }
    if (Array.isArray(enumerated)) {
      for (const entry of enumerated) addDeclaredEntry(set, entry, resolvedRoot, env);
    }
  }
  for (const value of collectDeclaredEditPaths(edit, resolvedRoot)) {
    addIntakeProtectedPath(set, value, resolvedRoot, env);
  }
  if (resolvedRoot !== null) {
    const editJsonPath = path.join(resolvedRoot, "edit.json");
    if (inspectTerminalFile(editJsonPath).state === "file") {
      addIntakeProtectedPath(set, editJsonPath, resolvedRoot, env);
      try {
        const rawEdit = JSON.parse(fs.readFileSync(editJsonPath, "utf8"));
        for (const value of collectDeclaredEditPaths(rawEdit, resolvedRoot)) {
          addIntakeProtectedPath(set, value, resolvedRoot, env);
        }
      } catch {
        // 読み取り途中の不正 JSON 等では渡された edit の宣言集合を使う。
      }
    }
  }
  return set;
}

export function normalizeIntakeProtectedPaths(options, projectRoot) {
  const set = new Set();
  const source = options.protectedPaths;
  if (source instanceof Set) {
    for (const value of source) addIntakeProtectedPath(set, value, projectRoot);
  } else if (Array.isArray(source)) {
    for (const entry of source) addDeclaredEntry(set, entry, projectRoot);
  }
  if (Array.isArray(options.declaredInputs)) {
    for (const entry of options.declaredInputs) addDeclaredEntry(set, entry, projectRoot);
  }
  return set;
}
