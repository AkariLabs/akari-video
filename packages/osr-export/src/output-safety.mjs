import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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

export async function writeProjectDiagnostic(projectRoot, path, contents, { declaredInputs, editPath, env } = {}) {
  const inputs = declaredInputs === undefined
    ? (await collectExportInputPaths({ projectRoot, editPath, env })).inputs
    : collectOutputInputPaths(projectRoot, null, declaredInputs);
  await publishProjectDiagnostic(projectRoot, path, contents, inputs);
}

async function publishProjectDiagnostic(projectRoot, path, contents, inputs) {
  const root = realpathSync(projectRoot);
  const destination = join(root, relative(resolve(projectRoot), resolve(path)));
  const directory = dirname(destination);
  const parts = relative(root, directory).split(sep);
  if (parts[0] !== ".akari") throw new RefusalError(`diagnostic must be inside .akari: ${path}`);
  function checkDestination(createDirectories = false) {
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      if (createDirectories) {
        try {
          mkdirSync(current);
        } catch (error) {
          if (error?.code !== "EEXIST") throw error;
        }
      }
      if (!lstatSync(current).isDirectory()) {
        throw new RefusalError(`${current} is not a regular contained project directory`);
      }
    }
    assertWritableArtifact(destination);
    assertFilesDoNotReplaceInputs([destination], inputs, "diagnostic");
  }
  checkDestination(true);
  const temporaryDirectory = await mkdtemp(join(directory, ".akari-diagnostic-"));
  try {
    const temporary = join(temporaryDirectory, basename(destination));
    await writeFile(temporary, contents, { flag: "wx" });
    checkDestination();
    await rename(temporary, destination);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

// Preserve the OS's traversal of symlinks before "..". Resolve only the parent
// so the PNG leaf can still be checked for an existing or dangling symlink.
export function resolveOutputDestination(path, base = process.cwd(), { lexicalBase = false } = {}) {
  if (lexicalBase && !parse(path).root) {
    // Leading dot segments belong to the requested project path. Preserve
    // traversal through symlinks in the remaining output path.
    const dotSegments = sep === "\\" ? /^(?:\.{1,2}(?:[/\\]+|$))+/u : /^(?:\.{1,2}(?:\/+|$))+/u;
    const prefix = path.match(dotSegments)?.[0] ?? "";
    base = resolve(base, prefix);
    path = path.slice(prefix.length) || base;
  }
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

async function collectExportInputPaths({ projectRoot, editPath = resolve(projectRoot, "edit.json"), declaredInputs, env }) {
  const edit = await readFile(editPath, "utf8").then(JSON.parse).catch(() => null);
  let enumerationError = null;
  if (declaredInputs === undefined) {
    try {
      declaredInputs = await enumerateProjectRenderInputs({ projectRoot, editPath, env });
    } catch (error) {
      enumerationError = error;
    }
  }
  const inputs = collectOutputInputPaths(projectRoot, edit, declaredInputs ?? []);
  inputs.push(editPath);
  return { inputs, enumerationError };
}

export async function prepareOutputSafety({
  projectRoot, editPath, declaredInputs, env, out, pngOutput, audioSourcePath, rawNames,
}) {
  const { inputs, enumerationError } = await collectExportInputPaths({ projectRoot, editPath, declaredInputs, env });
  if (audioSourcePath) inputs.push(audioSourcePath);
  const checkOutput = () => {
    if (pngOutput) assertDirectoryOutputDoesNotReplaceInput(projectRoot, out, inputs, enumerationError);
    assertFilesDoNotReplaceInputs([out], inputs);
  };
  const checkRunArtifacts = (names, includeRun = true) => {
    const runPath = join(dirname(out), "run.json");
    const rawDirectory = join(dirname(out), "raw");
    const rawPaths = names.map((name) => join(rawDirectory, name));
    const artifactPaths = includeRun ? [runPath, ...rawPaths] : rawPaths;
    assertFilesDoNotReplaceInputs(artifactPaths, [...inputs, out], "run artifact");
    if (rawPaths.length > 0) {
      if (relative(rawDirectory, out) === "") throw new RefusalError("--out must not be the dumped frames directory");
      const rawInfo = lstatSync(rawDirectory, { throwIfNoEntry: false });
      if (rawInfo && !rawInfo.isDirectory()) {
        throw new RefusalError(`dumped frames destination must be a real directory: ${rawDirectory}`);
      }
      for (const path of rawPaths) assertWritableArtifact(path);
    }
    if (includeRun) {
      const previousRun = assertWritableArtifact(runPath, { allowSymlink: true });
      if (previousRun && !isPreviousExportRun(runPath)) {
        throw new RefusalError(`run artifact is not a previous export run record: ${runPath}`);
      }
    }
  };
  checkOutput();
  checkRunArtifacts(rawNames);
  const writeDiagnostic = (path, contents) => publishProjectDiagnostic(projectRoot, path, contents, [...inputs, out]);
  return { checkOutput, checkRunArtifacts, writeDiagnostic };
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
  assertFilesDoNotReplaceInputs([outputPath], inputs);
}

function assertFilesDoNotReplaceInputs(outputs, inputs, artifactLabel = null) {
  if (outputs.length === 0) return;
  const inputPaths = new Set(inputs.flatMap((path) => [resolve(path), canonicalComparisonPath(path)]));
  for (const path of outputs) {
    if (inputPaths.has(resolve(path)) || inputPaths.has(canonicalComparisonPath(path))
      || aliasesInputFile(path, inputs)) {
      const label = artifactLabel === null ? "--out" : `${artifactLabel} ${path}`;
      throw new RefusalError(`${label} must not replace an input file`);
    }
  }
}

function aliasesInputFile(path, inputs) {
  const output = fileIdentity(path);
  return output !== null && inputs.some((input) => {
    const source = fileIdentity(input);
    return source !== null && source.dev === output.dev && source.ino === output.ino;
  });
}

function fileIdentity(path) {
  try {
    const info = statSync(path, { throwIfNoEntry: false, bigint: true });
    return info?.isFile() ? info : null;
  } catch {
    return null;
  }
}

function assertWritableArtifact(path, { allowSymlink = false } = {}) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  // The legacy run-record publisher replaces this entry without opening its target.
  if (!info || (allowSymlink && info.isSymbolicLink())) return false;
  if (!info.isFile()) throw new RefusalError(`run artifact destination must be a regular file: ${path}`);
  try {
    accessSync(path, constants.W_OK);
  } catch {
    throw new RefusalError(`run artifact is not writable: ${path}`);
  }
  if ((info.mode & 0o222) === 0) throw new RefusalError(`run artifact is not writable: ${path}`);
  return true;
}

function isPreviousExportRun(path) {
  try {
    const run = JSON.parse(readFileSync(path, "utf8"));
    return (["completed", "unsupported", "running", "failed"].includes(run?.status)
        && Number.isInteger(run.framesRequested) && run.framesRequested > 0
        && run.gpu !== null && typeof run.gpu === "object"
        && (run.version === 1 || (run.version === undefined && run.status === "running")))
      || (run?.status === "failed" && run.version === undefined && typeof run.error === "string"
        && run.eligibility === null && typeof run.output_scale === "object" && run.output_scale !== null);
  } catch {
    return false;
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
        if (typeof item?.keyframes?.path === "string" && item.keyframes.path !== "") {
          inputs.push(resolve(projectRoot, item.keyframes.path));
        }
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
  for (const item of Array.isArray(edit?.audio?.bgms) ? edit.audio.bgms : [edit?.audio?.bgm]) {
    const bgm = audioPath(item);
    if (bgm) inputs.push(resolve(projectRoot, bgm));
  }
  for (const role of ["sfx", "narration", "speech"]) {
    const items = edit?.audio?.[role];
    for (const value of Array.isArray(items) ? items : []) {
      const path = audioPath(value);
      if (path) inputs.push(resolve(projectRoot, path));
    }
  }
  for (const layer of Array.isArray(edit?.layers) ? edit.layers : []) {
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
  const path = typeof value === "string" ? value : value?.path;
  return typeof path === "string" ? path : null;
}

function canonicalComparisonPath(value) {
  const absolute = resolve(value);
  try {
    return realpathSync.native(value);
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
