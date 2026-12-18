import { createHash } from "node:crypto";
import { renderText } from './i18n.mjs';
import { createReadStream, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CAPTION_FONT_REPOSITORY_RELATIVE_PATH, CAPTION_FONT_ROLE } from "./caption-font.mjs";
import { extractFragmentAssetReferences, scanFragmentCssUrls } from "./fragment-assets.mjs";
import { stripHtmlComments } from "./html-scan.mjs";
import {
  resolveAssetLibraryRoots,
  resolveLibraryFallback,
} from "./library-reference.mjs";

const PRESETS_LUTS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "presets", "luts");
const EXTERNAL_HTML_REFERENCE_PATTERN = /\b(?:src|href)\s*=\s*["']([^"']+)["']/giu;
const NON_CSS_URL_REFERENCE_PATTERN = /url\(\s*["']?([^"')]+)/giu;
export const ABSENT_DECLARED_INPUT_SENTINEL = "AKARI_DECLARED_INPUT_ABSENT/v1";

import { extractRuntimeAssetReferences, RenderInputError } from "../../overlay-runtime/runtimes.mjs";
export * from "../../overlay-runtime/runtimes.mjs";

// 解決規則は enumerator に集約する。用途によらず library として解決した全入力を渡す。
export function buildRenderMediaReferences(inputs) {
  return Object.fromEntries(inputs.filter((input) => input.scope === "library").map((input) => [
    input.path.replaceAll("\\", "/"),
    { absolute: input.absolute_path, library_root: input.library_root },
  ]));
}

// ffmpeg の計画だけが消費する写し。宣言・receipt・ページの /media/ URL は変更しない。
// パス欄だけを書き換え、同じ文字列を持つ ID・テキスト・HTML には触れない。
export function projectResolvedMediaPaths({ projectRoot, edit, inputs }) {
  const bindings = new Map(inputs.filter(input => input.scope === "library").map(input => [
    resolve(projectRoot, input.path), input.absolute_path,
  ]));
  const path = value => typeof value === "string"
    ? bindings.get(resolve(projectRoot, value)) ?? value
    : value;
  const copy = structuredClone(edit);
  for (const source of copy.sources ?? []) {
    source.path = path(source.path);
    if (source.chroma_key?.background) source.chroma_key.background = path(source.chroma_key.background);
  }
  for (const layer of copy.layers ?? []) layer.src = path(layer.src);
  const audioItem = item => {
    if (typeof item === "string") return path(item);
    if (item && typeof item === "object" && typeof item.path === "string") item.path = path(item.path);
    return item;
  };
  if (copy.audio) {
    if (copy.audio.bgm !== undefined) copy.audio.bgm = audioItem(copy.audio.bgm);
    for (const role of ["sfx", "narration", "speech"]) {
      if (Array.isArray(copy.audio[role])) copy.audio[role] = copy.audio[role].map(audioItem);
    }
  }
  return copy;
}

// 不適格部品のベイク（契約 §14）で作った ProRes 4444 を、宣言済み入力と同じ束縛規則で
// role `bake:<overlayId>` として列挙する。焼き直しはしない（毎回焼く）ので、ここは
// 「レンダが消費した実体」を receipt に載せるためだけに使う。
export function enumerateBakeRenderInputs(projectRoot, bakes, { env = process.env } = {}) {
  const root = realpathSync(resolve(projectRoot));
  const inputs = [];
  for (const bake of bakes ?? []) {
    const src = typeof bake?.src === "string" ? bake.src : null;
    if (src === null || src === "") continue;
    addProjectInput(inputs, root, `bake:${bake.overlayId ?? "overlay"}`, src, { env });
  }
  return inputs.sort((left, right) =>
    left.role.localeCompare(right.role, "en") || left.path.localeCompare(right.path, "en"));
}

export async function enumerateDeclaredRenderInputs({
  projectRoot,
  edit,
  editPath = null,
  editText = null,
  captionFontAsset = null,
  internalEdit = null,
  env = process.env,
}) {
  const root = realpathSync(resolve(projectRoot));
  const inputs = [];
  const addInput = (role, value, options = {}) => addProjectInput(
    inputs,
    root,
    role,
    value,
    { ...options, env },
  );
  const addOptionalInput = (role, value) => addOptionalProjectInput(
    inputs,
    root,
    role,
    value,
    env,
  );
  if (editPath === null) {
    addInput("edit", "edit.json", { text: editText });
  } else {
    // An explicitly selected edit is a CLI input. Its asset references still
    // follow the project binding rules below.
    const lexical = resolve(projectRoot, editPath);
    const actual = realpathSync(lexical);
    if (!lstatSync(actual).isFile()) throw new RenderInputError("edit is not a regular file");
    inputs.push({
      role: "edit",
      path: relative(resolve(projectRoot), lexical),
      lexical_path: lexical,
      absolute_path: actual,
      project_root: root,
      scope: isWithin(root, actual) ? "project" : "external",
      text: editText,
    });
  }

  const used = new Set((edit.cuts ?? []).map((cut) => cut?.src));
  for (const source of (edit.sources ?? []).filter((value) => used.has(value.id))) {
    addInput(`source:${source.id}`, source.path);
    const chromaBackground = source?.chroma_key?.background;
    if (isPathBackedChromaBackground(chromaBackground)) {
      addInput(`chroma-background:${source.id}`, chromaBackground);
    }
  }

  const captionsPath = join(root, "captions.json");
  if (existsSync(captionsPath)) addInput("caption", "captions.json");
  if (captionFontAsset !== null) addBoundCaptionFontInput(inputs, captionFontAsset);

  for (const [index, overlay] of (edit.overlays ?? []).entries()) {
    const role = `overlay:${overlay.id ?? index}`;
    const entry = addInput(role, overlaySourcePath(overlay));
    const html = readFileSync(entry.absolute_path, "utf8");
    for (const reference of extractRuntimeAssetReferences(html, overlaySourcePath(overlay), role)) {
      try {
        addInput(`${role}:${reference.role}`, reference.path);
      } catch (error) {
        // 3D の断片基準のパスが無ければ、従来のプロジェクト基準で探す（既存の断片の後方互換）
        if (!(error instanceof RenderInputError) || reference.fallbackPath === undefined) throw error;
        addInput(`${role}:${reference.role}`, reference.fallbackPath);
      }
    }
    const fragmentReferences = extractFragmentAssetReferences(html, overlaySourcePath(overlay), role);
    for (const reference of fragmentReferences) {
      try {
        addInput(`${role}:fragment-asset`, reference.path);
      } catch (error) {
        if (error instanceof RenderInputError) {
          error.message = renderText('render.fragment.error.assetReference', { role, html: overlaySourcePath(overlay), reference: reference.raw, message: error.message });
        }
        throw error;
      }
    }
    assertNoUndeclaredHtmlAssets(html, role, fragmentReferences);
  }

  const bgm = audioPath(edit.audio?.bgm);
  if (bgm) addInput("audio:bgm", bgm);
  for (const [index, sfx] of (edit.audio?.sfx ?? []).entries()) {
    const path = audioPath(sfx);
    if (path) addInput(`audio:sfx:${index}`, path);
  }
  for (const [index, narration] of (edit.audio?.narration ?? []).entries()) {
    const path = audioPath(narration);
    if (path) addOptionalInput(`audio:narration:${narration?.id ?? index}`, path);
  }
  for (const [index, speech] of (edit.audio?.speech ?? []).entries()) {
    const path = audioPath(speech);
    if (path) addOptionalInput(`audio:speech:${speech?.id ?? index}`, path);
  }
  for (const [index, layer] of (edit.layers ?? []).entries()) {
    const role = `layer:${layer?.id ?? index}`;
    if (typeof layer?.src === "string" && layer.src !== "") {
      addInput(role, layer.src);
    }
    // item.mask / regions[].maskRef は描画側が実体を読む宣言済み入力。
    // 色取り込みで差し替わらない素材でも、ここで落とさず resolver を通す。
    if (typeof layer?.mask === "string" && layer.mask !== "") {
      addInput(`${role}:mask`, layer.mask);
    }
    for (const [regionIndex, region] of (Array.isArray(layer?.regions) ? layer.regions : []).entries()) {
      if (typeof region?.maskRef !== "string" || region.maskRef === "") continue;
      addInput(`${role}:region-mask:${region?.id ?? regionIndex}`, region.maskRef);
    }
  }
  if (edit.thumbnail?.path) addInput("thumbnail", edit.thumbnail.path);

  const lut = edit.output?.look?.lut;
  if (typeof lut === "string" && lut !== "") {
    const absolute = resolveLutPath(root, lut);
    if (isWithin(root, absolute)) {
      addInput("lut", absolute);
    } else {
      addAkariInput(inputs, "lut", absolute);
    }
  }

  return inputs.sort(
    (left, right) => left.role.localeCompare(right.role, "en")
      || left.path.localeCompare(right.path, "en"),
  );
}

function overlaySourcePath(overlay) {
  const html = overlay?.html;
  if (typeof html === "string" && html.trimStart().startsWith("<")) {
    if (typeof overlay?.htmlPath !== "string" || overlay.htmlPath === "") {
      throw new RenderInputError("inline overlay html requires htmlPath");
    }
    return overlay.htmlPath;
  }
  return html;
}

function addBoundCaptionFontInput(inputs, asset) {
  if (!isRecord(asset) || asset.role !== CAPTION_FONT_ROLE || asset.scope !== "akari"
      || asset.repository_relative_path !== CAPTION_FONT_REPOSITORY_RELATIVE_PATH
      || typeof asset.repository_root !== "string" || typeof asset.lexical_path !== "string"
      || typeof asset.absolute_path !== "string") {
    throw new RenderInputError("caption-font binding does not match the canonical renderer asset");
  }
  const expectedLexical = join(asset.repository_root, CAPTION_FONT_REPOSITORY_RELATIVE_PATH);
  if (resolve(asset.lexical_path) !== resolve(expectedLexical)
      || !isWithin(asset.repository_root, asset.absolute_path)) {
    throw new RenderInputError("caption-font binding escapes the canonical AKARI root");
  }
  inputs.push({
    role: CAPTION_FONT_ROLE,
    path: `akari:${CAPTION_FONT_REPOSITORY_RELATIVE_PATH}`,
    lexical_path: asset.lexical_path,
    absolute_path: asset.absolute_path,
    repository_root: asset.repository_root,
    scope: "akari",
    text: null,
  });
}

/**
 * 宣言済み入力 1 件の実体を 1 回読み、バイト数と sha256 を返す。
 * hashDeclaredRenderInputs の既定実装。テストが読み込み回数を数えるための差し替え口でもある。
 */
export async function measureDeclaredInputFile(path) {
  const info = await stat(path);
  return { bytes: info.size, sha256: await sha256File(path) };
}

/**
 * 不具合メモ第23項（2026-09-18）: 参照用途ごとに入力項目を列挙する設計はそのままで、
 * 「用途別の結果行を残す必要」と「同じ実体を何度も読み直す必要」を切り離す。
 * 88 分 4K の保存記録では入力 115 項目に対して一意の実体は 7 件しかなく、
 * 4K 原本を 1 件読むだけで数十秒級なので、同じ実体の再読み込みがそのまま無駄になっていた。
 *
 * **キャッシュの寿命はこの関数呼び出し 1 回（= 1 スナップショット）の内部だけ**。
 * measurements は呼び出しごとに新しく作られ、戻り値と一緒に捨てられるのでモジュール外へ出ない。
 * render-receipt.mjs の照合は「レンダ中に素材が差し替わっていないか」を見るための
 * **別スナップショット**なので、そこでは必ず再計測が走る（= 差し替えを見逃さない）。
 * スナップショットを跨いで共有すると検証が無意味になるため、ここを跨がせてはならない。
 */
export async function hashDeclaredRenderInputs(inputs, {
  useConsumedText = false,
  measureFileImpl = measureDeclaredInputFile,
} = {}) {
  const measurements = new Map();
  // 同じ実体を指す項目は 1 回だけ読む。realpath 済みの absolute_path を鍵にするので、
  // シンボリックリンク経由の別名で宣言された項目も同じ実体として 1 回に収まる。
  const measureOnce = (currentPath, identity) => {
    const key = identity ?? currentPath;
    let pending = measurements.get(key);
    if (pending === undefined) {
      pending = measureFileImpl(currentPath);
      measurements.set(key, pending);
    }
    return pending;
  };
  const result = [];
  for (const input of inputs) {
    if (input.missing === true) {
      assertMissingProjectInputBinding(input);
      result.push({
        role: input.role,
        path: input.path,
        state: "absent",
        bytes: 0,
        sha256: sha256(`${ABSENT_DECLARED_INPUT_SENTINEL}:${input.role}:${input.path}`),
      });
      continue;
    }
    // 束縛の検証は共有しない: 項目ごとに毎回 realpath/lstat で確認する（読み込みだけを共有する）。
    const currentPath = assertCurrentInputBinding(input);
    const consumedText = useConsumedText && typeof input.text === "string" ? input.text : null;
    // 消費済みテキストを持つ項目は実体ではなくそのテキストが証拠なので、実体読み込みは行わない。
    const measurement = consumedText === null
      ? await measureOnce(currentPath, input.absolute_path)
      : null;
    result.push({
      role: input.role,
      path: input.path,
      ...(input.scope === "akari" || input.scope === "library" ? { scope: input.scope } : {}),
      bytes: consumedText === null ? measurement.bytes : Buffer.byteLength(consumedText),
      sha256: consumedText === null ? measurement.sha256 : sha256(consumedText),
    });
  }
  return result;
}

export function resolveDeclaredProjectInput(
  projectRoot,
  value,
  label = "render input",
  env = process.env,
) {
  return resolveDeclaredProjectInputBinding(projectRoot, value, label, env).absolute;
}

function resolveDeclaredProjectInputBinding(projectRoot, value, label, env) {
  const root = realpathSync(resolve(projectRoot));
  if (typeof value !== "string" || value.trim() === "") {
    throw renderInputFailure(`${label} path is required`, "absent");
  }
  const lexical = isAbsolute(value) ? resolve(value) : resolve(root, value);
  if (!isWithin(root, lexical)) {
    throw renderInputFailure(`${label} escapes the project root`, "rejected");
  }
  let actual;
  try {
    actual = realpathSync(lexical);
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") {
      const fallback = resolveLibraryFallback({
        projectRoot: root,
        declaredPath: lexical,
        libraryRoots: resolveAssetLibraryRoots(env).read,
      });
      if (fallback.path !== null) {
        return {
          absolute: fallback.path,
          lexical: fallback.path,
          libraryRoot: fallback.libraryRoot,
          scope: "library",
        };
      }
      throw renderInputFailure(`${label} could not be resolved: ${messageOf(error)}`, "absent");
    }
    throw renderInputFailure(`${label} could not be resolved: ${messageOf(error)}`, "rejected");
  }
  if (!isWithin(root, actual) || !lstatSync(actual).isFile()) {
    throw renderInputFailure(`${label} is not a regular project file`, "rejected");
  }
  return { absolute: actual, lexical, libraryRoot: null, scope: "project" };
}

function renderInputFailure(message, kind) {
  const error = new RenderInputError(message);
  error.kind = kind;
  return error;
}

/**
 * 色の取り込み（media-bin `color-intake`）が使う「実体の解決」の口。
 * 宣言済み入力と同じ束縛規則（project 内の実体 → ライブラリ fallback）で 1 本だけ解決する。
 * 不在は `null`、範囲外・外へ出るシンボリックリンク・通常ファイルでない実体は
 * `{ rejected: true, reason }` を返す（呼び出し側は不在と拒否を区別し、拒否は probe しない）。
 * ライブラリの実体は読むだけで、派生物は project の `.akari/cache/media/` に置く。
 */
export function resolveDeclaredMediaEntity(projectRoot, value, { env = process.env } = {}) {
  if (typeof value !== "string" || value.trim() === "") return null;
  try {
    const binding = resolveDeclaredProjectInputBinding(projectRoot, value, "color-intake input", env);
    return {
      absolute: binding.absolute,
      scope: binding.scope,
      libraryRoot: binding.libraryRoot ?? null,
    };
  } catch (error) {
    if (error?.kind === "absent") return null;
    return { rejected: true, reason: error?.message ?? "unsafe color-intake input" };
  }
}

/** `applyColorIntakeToEdit` の `resolveInput(id, source)` を作る（render-cut / preview 共通）。 */
export function createDeclaredMediaResolver(projectRoot, { env = process.env } = {}) {
  return (_id, source) => resolveDeclaredMediaEntity(projectRoot, source?.path, { env });
}

export function resolveLutPath(projectRoot, lutRef) {
  if (!lutRef.includes("/") && !lutRef.includes("\\")) {
    return join(PRESETS_LUTS_ROOT, lutRef, `${lutRef}.cube`);
  }
  return resolve(projectRoot, lutRef);
}

function addProjectInput(inputs, root, role, value, { text = null, env = process.env } = {}) {
  const lexical = resolveProjectLexicalPath(root, value, role);
  const binding = resolveDeclaredProjectInputBinding(root, value, role, env);
  const entry = {
    role,
    path: relative(root, lexical),
    lexical_path: binding.lexical,
    absolute_path: binding.absolute,
    project_root: root,
    scope: binding.scope,
    text,
    ...(binding.scope === "library" ? { library_root: binding.libraryRoot } : {}),
  };
  inputs.push(entry);
  return entry;
}

/**
 * 色の取り込み（media-bin `color-intake`）が作った派生物 / 元ファイルを、宣言済み入力と同じ
 * 束縛規則（プロジェクト内・realpath・ライブラリ fallback）で列挙する。
 * receipt に role `media-tagged:<id>` / `proxy:<id>` として載せるために使う。
 */
export function enumerateExplicitRenderInputs(projectRoot, entries, { env = process.env } = {}) {
  const root = realpathSync(resolve(projectRoot));
  const inputs = [];
  for (const entry of entries ?? []) {
    if (typeof entry?.role !== "string" || entry.role === ""
      || typeof entry?.path !== "string" || entry.path === "") {
      throw new RenderInputError("explicit render input requires role and path");
    }
    addProjectInput(inputs, root, entry.role, entry.path, { env });
  }
  return inputs.sort(
    (left, right) => left.role.localeCompare(right.role, "en")
      || left.path.localeCompare(right.path, "en"),
  );
}

// 色の取り込みで差し替えた素材は、描く側が消費する派生物（role `media-tagged:<id>` /
// `proxy:<id>`）と、元ファイル（role `source:<id>`）の両方を receipt に載せる。
// タグ付き素材・既存 proxy・画像は結果に role を持たないので、宣言済み入力は一切変わらない。
export function applyColorIntakeDeclaredInputs(declaredInputs, colorIntake, { projectRoot, env = process.env } = {}) {
  const colorInputs = [];
  for (const result of colorIntake?.results ?? []) {
    if (!result?.role || typeof result.outputPath !== "string" || result.outputPath === "") continue;
    // 投影先が cut のときだけ `source:<id>` が宣言済み入力に居るわけではない。layer や audio
    // だけで使う素材でも、差し替え前の原本を `source:<id>` として残す（出力衝突検査と receipt 用）。
    const sourceRole = `source:${result.id}`;
    const index = declaredInputs.findIndex(input => input.role === sourceRole);
    if (index !== -1) declaredInputs[index] = { ...declaredInputs[index], role: result.role };
    colorInputs.push({
      role: sourceRole,
      path: result.originalPath ?? result.input,
    });
  }
  if (colorInputs.length > 0) {
    declaredInputs.push(...enumerateExplicitRenderInputs(projectRoot, colorInputs, { env }));
    declaredInputs.sort((a, b) => a.role.localeCompare(b.role, "en") || a.path.localeCompare(b.path, "en"));
  }
  return declaredInputs;
}

function addOptionalProjectInput(inputs, root, role, value, env = process.env) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const lexical = isAbsolute(value) ? resolve(value) : resolve(root, value);
  if (!isWithin(root, lexical)) throw new RenderInputError(`${role} escapes the project root`);
  if (existsSync(lexical)) return addProjectInput(inputs, root, role, lexical, { env });
  const fallback = resolveLibraryFallback({
    projectRoot: root,
    declaredPath: value,
    libraryRoots: resolveAssetLibraryRoots(env).read,
  });
  if (fallback.path !== null) return addProjectInput(inputs, root, role, lexical, { env });
  const parentBinding = resolveNearestExistingParentBinding(root, lexical, role);
  const entry = {
    role,
    path: relative(root, lexical),
    absolute_path: null,
    lexical_path: lexical,
    project_root: root,
    parent_lexical_path: parentBinding.lexical,
    parent_absolute_path: parentBinding.actual,
    scope: "project",
    text: null,
    missing: true,
  };
  inputs.push(entry);
  return entry;
}

function addAkariInput(inputs, role, absolute) {
  const lexical = resolve(absolute);
  const repositoryRoot = resolve(PRESETS_LUTS_ROOT, "..", "..");
  let actual;
  try {
    actual = realpathSync(lexical);
  } catch (error) {
    throw new RenderInputError(`${role} could not be resolved: ${messageOf(error)}`);
  }
  if (!lstatSync(actual).isFile()) throw new RenderInputError(`${role} is not a regular file`);
  const relativePreset = relative(repositoryRoot, actual);
  if (!isWithin(repositoryRoot, actual)) throw new RenderInputError(`${role} escapes AKARI preset roots`);
  inputs.push({
    role,
    path: `akari:${relativePreset}`,
    lexical_path: lexical,
    absolute_path: actual,
    repository_root: repositoryRoot,
    scope: "akari",
    text: null,
  });
}

function isInlineableScriptSrc(html, at, reference) {
  if (reference.startsWith("//") || /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(reference)) return false;
  if (reference.startsWith("/") || reference.includes("\\") || /[?#&]/u.test(reference)) return false;
  const open = html.lastIndexOf("<", at);
  if (open < 0) return false;
  // 開きタグの中だけを見る。inline script の本文にある `src="…"` の文字列を
  // 外部参照として許可しない。
  const tagEnd = html.indexOf(">", open);
  if (tagEnd < 0 || at > tagEnd) return false;
  return /^<script(?:\s|\/|>)/iu.test(html.slice(open, at));
}

function assertNoUndeclaredHtmlAssets(html, overlayLabel, fragmentReferences = []) {
  const declared = new Set(fragmentReferences.map((reference) => reference.raw));
  const activeHtml = stripHtmlComments(html);
  const css = scanFragmentCssUrls(activeHtml);
  const assertDeclared = value => {
    const reference = value.trim();
    if (reference === "" || reference.startsWith("#") || reference.startsWith("data:")) return;
    if (declared.has(reference)) return;
    throw new RenderInputError(`${overlayLabel} contains an undeclared local/network asset reference: ${reference}`);
  };
  let match;
  EXTERNAL_HTML_REFERENCE_PATTERN.lastIndex = 0;
  while ((match = EXTERNAL_HTML_REFERENCE_PATTERN.exec(activeHtml)) !== null) {
    const reference = (match[1] ?? "").trim();
    if (reference === "" || reference.startsWith("#") || reference.startsWith("data:")) continue;
    if (!/^href\b/iu.test(match[0]) && declared.has(reference)) continue;
    // project 内の相対 classic script は inlineFragmentScripts が本文へ取り込む（root 内・実在・
    // 8 MiB 以下だけ。取り込めないものは src のまま残り eligibility が degraded にする）。
    // ここで未宣言資源として止めると、その取り込みに到達できない。
    if (/^src\b/iu.test(match[0]) && isInlineableScriptSrc(activeHtml, match.index, reference)) continue;
    throw new RenderInputError(`${overlayLabel} contains an undeclared local/network asset reference: ${reference}`);
  }
  for (const value of [...css.values, ...css.unfinished]) assertDeclared(value);
  // Only CSS contexts may contain opaque data URI bodies. Outside them, retain
  // the old url( regex guard, including script, text, and other attributes.
  const nonCss = activeHtml.split("");
  for (const { start, end } of css.ranges) nonCss.fill(" ", start, end);
  const nonCssHtml = nonCss.join("");
  NON_CSS_URL_REFERENCE_PATTERN.lastIndex = 0;
  while ((match = NON_CSS_URL_REFERENCE_PATTERN.exec(nonCssHtml)) !== null) {
    assertDeclared(match[1]);
  }
}

function audioPath(value) {
  return typeof value === "string" ? value : value?.path;
}

function isPathBackedChromaBackground(value) {
  return typeof value === "string" && value !== "" && !isColorLike(value);
}

function isColorLike(value) {
  return /^(?:#|0x)[0-9a-f]{3,8}$/iu.test(value)
    || new Set(["black", "white", "red", "green", "blue", "yellow", "cyan", "magenta", "gray", "grey", "orange", "transparent"]).has(value.toLowerCase());
}

function isRelativeReference(value) {
  return typeof value === "string" && value !== "" && !value.startsWith("/") && !/^[a-z][a-z\d+.-]*:/iu.test(value);
}

function isWithin(root, target) {
  const value = relative(root, target);
  return value === "" || (!value.startsWith("..") && !isAbsolute(value));
}

function resolveNearestExistingParentBinding(root, target, label) {
  let candidate = dirname(target);
  while (!existsSync(candidate) && candidate !== dirname(candidate)) candidate = dirname(candidate);
  try {
    const actual = realpathSync(candidate);
    if (!isWithin(root, actual)) throw new RenderInputError(`${label} escapes the project root through a symlink`);
    return { lexical: candidate, actual };
  } catch (error) {
    if (error instanceof RenderInputError) throw error;
    throw new RenderInputError(`${label} parent could not be resolved: ${messageOf(error)}`);
  }
}

function resolveProjectLexicalPath(root, value, label) {
  if (typeof value !== "string" || value.trim() === "") throw new RenderInputError(`${label} path is required`);
  const lexical = isAbsolute(value) ? resolve(value) : resolve(root, value);
  if (!isWithin(root, lexical)) throw new RenderInputError(`${label} escapes the project root`);
  return lexical;
}

function assertCurrentInputBinding(input) {
  const lexical = input.lexical_path ?? input.absolute_path;
  let actual;
  let actualInfo;
  try {
    actual = realpathSync(lexical);
    actualInfo = lstatSync(actual);
  } catch (error) {
    throw new RenderInputError(`${input.role} binding could not be resolved: ${messageOf(error)}`);
  }
  if (!actualInfo.isFile() || actual !== input.absolute_path) {
    throw new RenderInputError(`${input.role} lexical input binding changed during rendering`);
  }
  if (input.scope === "project" && !isWithin(input.project_root, actual)) {
    throw new RenderInputError(`${input.role} lexical input binding escapes the project root`);
  }
  if (input.scope === "akari" && (!input.repository_root || !isWithin(input.repository_root, actual))) {
    throw new RenderInputError(`${input.role} lexical input binding escapes the AKARI root`);
  }
  if (input.scope === "library" && (!input.library_root || !isWithin(input.library_root, actual))) {
    throw new RenderInputError(`${input.role} lexical input binding escapes the AKARI library root`);
  }
  return lexical;
}

function assertMissingProjectInputBinding(input) {
  try {
    lstatSync(input.lexical_path);
    throw new RenderInputError(`${input.role} appeared during rendering`);
  } catch (error) {
    if (error instanceof RenderInputError) throw error;
    if (error?.code !== "ENOENT") {
      throw new RenderInputError(`${input.role} absence could not be verified: ${messageOf(error)}`);
    }
  }
  const current = resolveNearestExistingParentBinding(input.project_root, input.lexical_path, input.role);
  if (current.lexical !== input.parent_lexical_path || current.actual !== input.parent_absolute_path) {
    throw new RenderInputError(`${input.role} absent-input parent binding changed during rendering`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function sha256File(path) {
  const hash = createHash("sha256");
  await new Promise((resolvePromise, rejectPromise) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectPromise);
    stream.on("end", resolvePromise);
  });
  return hash.digest("hex");
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
