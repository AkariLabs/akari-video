import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

import { RefusalError } from "../../render-cut/src/errors.mjs";
import { enumerateProjectRenderInputs } from "../../render-cut/src/render-cut.mjs";
export { RefusalError };

export const PNG_OUTPUT_RECEIPT_FILE = ".akari-render-receipt.json";
export const PNG_OUTPUT_RECEIPT_SCHEMA = "akari-render-cut-png-output/v1";
const PNG_OUTPUT_RECEIPT_BYTES = `${JSON.stringify({ schema: PNG_OUTPUT_RECEIPT_SCHEMA, format: "png-sequence" })}\n`;

export async function writePngOutputReceipt(directory) {
  await writeFile(join(directory, PNG_OUTPUT_RECEIPT_FILE), PNG_OUTPUT_RECEIPT_BYTES, "utf8");
}

// Preserve the OS's traversal of symlinks before "..". Resolve only the parent
// so the PNG leaf can still be checked for an existing or dangling symlink.
export function resolveOutputDestination(path, base = process.cwd()) {
  const absolute = isAbsolute(path) ? path
    : parse(path).root ? resolve(base, path) : `${base}${sep}${path}`;
  return join(resolveOutputParent(dirname(absolute)), basename(absolute));
}

function resolveOutputParent(path) {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (error?.code !== "ENOENT" || lstatSync(path, { throwIfNoEntry: false })) throw error;
    return join(resolveOutputParent(dirname(path)), basename(path));
  }
}

export async function loadOutputSafetyInputs({ projectRoot, editPath = join(projectRoot, "edit.json"), declaredInputs, env }) {
  const edit = await readFile(editPath, "utf8").then(JSON.parse).catch(() => null);
  let enumerationError = null;
  if (declaredInputs === undefined) {
    try {
      declaredInputs = await enumerateProjectRenderInputs({ projectRoot, editPath, env });
    } catch (error) {
      enumerationError = error;
    }
  }
  return {
    edit,
    inputs: [...(declaredInputs ?? []), { lexical_path: editPath }],
    enumerationError,
  };
}

export function ensureOutputDoesNotReplaceInput(
  projectRoot,
  edit,
  outputPath,
  declaredInputs = [],
  { directory = false, enumerationError = null } = {},
) {
  const inputs = collectOutputInputPaths(projectRoot, edit, declaredInputs);
  if (directory) {
    assertDirectoryOutputDoesNotReplaceInput(projectRoot, outputPath, inputs, enumerationError);
  }
  const resolvedInputs = new Set(inputs.map((value) => resolve(value)));
  for (const value of inputs) {
    try {
      resolvedInputs.add(realpathSync(value));
    } catch {}
  }
  const outputs = new Set([resolve(outputPath)]);
  try {
    outputs.add(realpathSync(outputPath));
  } catch {}
  for (const candidate of outputs) {
    if (resolvedInputs.has(resolve(candidate))) {
      throw new RefusalError("--out must not replace an input file");
    }
  }
}

function collectOutputInputPaths(projectRoot, edit, declaredInputs) {
  const inputs = [resolve(projectRoot, "edit.json")];
  const sources = Array.isArray(edit?.sources) ? edit.sources : [];
  const cuts = Array.isArray(edit?.cuts) ? edit.cuts : null;
  if (cuts !== null) {
    const referencedIds = new Set(cuts.map((cut) => cut?.src));
    for (const source of sources) {
      if (referencedIds.has(source?.id) && typeof source?.path === "string" && source.path !== "") {
        inputs.push(resolve(projectRoot, source.path));
      }
    }
  } else {
    const referencedIds = new Set();
    const visitItems = (items) => {
      for (const item of Array.isArray(items) ? items : []) {
        const source = item?.source;
        if (source && typeof source === "object") {
          if (source.kind === "media") {
            if (typeof source.src === "string" && source.src !== "") referencedIds.add(source.src);
          } else if (typeof source.path === "string" && source.path !== "") {
            inputs.push(resolve(projectRoot, source.path));
          }
        }
        visitItems(item?.items);
      }
    };
    for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) visitItems(track?.items);
    for (const source of sources) {
      if (typeof source?.path === "string" && source.path !== ""
        && (referencedIds.size === 0 || referencedIds.has(source.id))) {
        inputs.push(resolve(projectRoot, source.path));
      }
    }
  }
  for (const overlay of Array.isArray(edit?.overlays) ? edit.overlays : []) {
    const path = overlaySourcePath(overlay);
    if (path) inputs.push(resolve(projectRoot, path));
  }
  const captions = resolve(projectRoot, "captions.json");
  if (existsSync(captions)) inputs.push(captions);
  for (const item of edit?.audio?.bgms ?? (edit?.audio?.bgm ? [edit.audio.bgm] : [])) {
    const bgm = audioPath(item);
    if (bgm) inputs.push(resolve(projectRoot, bgm));
  }
  for (const value of edit?.audio?.sfx ?? []) {
    const path = audioPath(value);
    if (path) inputs.push(resolve(projectRoot, path));
  }
  for (const value of [...(edit?.audio?.narration ?? []), ...(edit?.audio?.speech ?? [])]) {
    const path = audioPath(value);
    if (path) inputs.push(resolve(projectRoot, path));
  }
  for (const layer of edit?.layers ?? []) {
    if (typeof layer?.src === "string" && layer.src !== "") inputs.push(resolve(projectRoot, layer.src));
    if (typeof layer?.mask === "string" && layer.mask !== "") inputs.push(resolve(projectRoot, layer.mask));
    for (const region of Array.isArray(layer?.regions) ? layer.regions : []) {
      if (typeof region?.maskRef === "string" && region.maskRef !== "") inputs.push(resolve(projectRoot, region.maskRef));
    }
  }
  // 色の取り込み後の edit だけを見ると、差し替え前の原本（宣言済み入力）を見落とす。
  // receipt と同じ列挙（原本 + 派生物 + bake mov）を衝突検査にも使う。
  for (const input of declaredInputs) {
    if (typeof input?.lexical_path === "string" && input.lexical_path !== "") {
      inputs.push(resolve(input.lexical_path));
    }
    if (typeof input?.absolute_path === "string" && input.absolute_path !== "") {
      inputs.push(resolve(input.absolute_path));
    }
  }
  return inputs;
}

// PNG 連番のディレクトリ出力は再帰削除を伴う。ファイル出力の完全一致検査に加えて、
// (1) 宣言済み入力の祖先・同一（実体基準・大文字小文字を区別しない FS も考慮）、
// (2) プロジェクト root とその祖先、edit.json があるディレクトリ、
// (3) 前回の書き出しが書いたと確認できる空でない既存ディレクトリだけ、を許可する。
function assertDirectoryOutputDoesNotReplaceInput(projectRoot, outputPath, inputPaths, enumerationError) {
  const lexicalOutput = resolve(outputPath);
  let existing = null;
  try {
    existing = lstatSync(lexicalOutput);
  } catch {}
  if (existing?.isSymbolicLink()) {
    throw new RefusalError("--out must not replace a symbolic link for PNG sequence output");
  }
  const root = canonicalComparisonPath(projectRoot);
  const output = canonicalComparisonPath(lexicalOutput);
  const caseInsensitive = isCaseInsensitiveFileSystem(root);
  if (isSameOrAncestorPath(output, root, caseInsensitive)) {
    throw new RefusalError("--out must not replace the project root or its ancestor");
  }
  if (existsSync(join(output, "edit.json"))) {
    throw new RefusalError("--out must not replace a directory containing edit.json");
  }
  for (const inputPath of inputPaths) {
    if (isSameOrAncestorPath(output, canonicalComparisonPath(inputPath), caseInsensitive)) {
      throw new RefusalError("--out must not replace an input file or a directory containing one");
    }
  }
  if (existing !== null && !existing.isDirectory()) {
    throw new RefusalError("--out must not replace a non-directory path for PNG sequence output");
  }
  if (existing?.isDirectory() && !isReplaceablePngOutputDirectory(lexicalOutput)) {
    throw new RefusalError("--out must not replace a non-empty directory that is not a previous render-cut PNG sequence");
  }
  if (existing?.isDirectory() && enumerationError !== null) {
    throw new RefusalError(`--out must not replace an existing PNG directory: could not enumerate render inputs (${enumerationError.message})`);
  }
}

function overlaySourcePath(overlay) {
  const html = overlay?.html;
  if (typeof html === "string" && html.trimStart().startsWith("<")) {
    return typeof overlay?.htmlPath === "string" && overlay.htmlPath !== "" ? overlay.htmlPath : null;
  }
  return typeof html === "string" && html !== "" ? html : null;
}

function audioPath(value) {
  return typeof value === "string" ? value : value?.path;
}

function canonicalComparisonPath(value) {
  const absolute = resolve(value);
  try {
    return realpathSync(absolute);
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return absolute;
  }
  const tail = [];
  let current = absolute;
  while (true) {
    const parent = dirname(current);
    if (parent === current) return absolute;
    tail.push(basename(current));
    current = parent;
    try {
      return resolve(realpathSync(current), ...tail.reverse());
    } catch (error) {
      if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return absolute;
    }
  }
}

function isCaseInsensitiveFileSystem(probePath) {
  if (process.platform === "win32") return true;
  try {
    const actual = realpathSync(probePath);
    const base = basename(actual);
    if (!/[a-z]/iu.test(base)) return false;
    const toggled = [...base].map((char) => (/[a-z]/iu.test(char)
      ? (char === char.toLowerCase() ? char.toUpperCase() : char.toLowerCase())
      : char)).join("");
    if (toggled === base) return false;
    const alternative = join(dirname(actual), toggled);
    if (!existsSync(alternative)) return false;
    const originalInfo = statSync(actual);
    const alternativeInfo = statSync(alternative);
    return originalInfo.dev === alternativeInfo.dev && originalInfo.ino === alternativeInfo.ino;
  } catch {
    return false;
  }
}

function isSameOrAncestorPath(directory, target, caseInsensitive) {
  const key = (value) => caseInsensitive ? value.toLowerCase() : value;
  const value = relative(key(directory), key(target));
  return value === "" || (value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value));
}

function isReplaceablePngOutputDirectory(directory) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  if (entries.length === 0) return true;
  let hasReceipt = false;
  for (const entry of entries) {
    const path = join(directory, entry.name);
    let info;
    try {
      info = lstatSync(path);
    } catch {
      return false;
    }
    if (!info.isFile() || info.isSymbolicLink()) return false;
    if (entry.name === PNG_OUTPUT_RECEIPT_FILE) {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8"));
        if (parsed?.schema !== PNG_OUTPUT_RECEIPT_SCHEMA || parsed?.format !== "png-sequence") return false;
      } catch {
        return false;
      }
      hasReceipt = true;
      continue;
    }
    if (entry.name === "audio.wav" || /^frame-\d{5}\.png$/u.test(entry.name)) continue;
    return false;
  }
  return hasReceipt;
}
