import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

import { findCloseTag, isHtmlSpace, startsWithFold } from "../../render-cut/src/html-scan.mjs";

// fragment-assets.mjs の MAX_EMBED_BYTES（16 MiB）とは別の上限。script は本文として
// iframe の srcdoc に載るので、8 MiB を超えるものは取り込まず fail-closed（degraded）のままにする。
export const MAX_INLINE_SCRIPT_BYTES = 8 * 1024 * 1024;

const CLASSIC_SCRIPT_TYPE = "text/javascript";
const DROPPED_ATTRIBUTES = new Set(["src", "type", "defer", "async"]);

/**
 * project 内の相対パス `<script src>` を classic script として本文に取り込む。
 *
 * 判定（eligibility）と描画（page-builder）の両方で同じ関数・同じ引数を使う。取り込めない
 * `<script src>` はそのまま残し、`scriptInventory` の `hasSource` により従来どおり degraded になる。
 *
 * @returns {{ html: string, inlined: Array<{ src: string, bytes: number }>, skipped: Array<{ src: string, reason: string }> }}
 */
export function inlineFragmentScripts(html, { projectRoot, htmlPath, overlayId } = {}) {
  const source = typeof html === "string" ? html : "";
  const inlined = [];
  const skipped = [];
  if (source === "") return { html: source, inlined, skipped };

  const root = resolveProjectRoot(projectRoot);
  const base = resolveHtmlBase(root, htmlPath);
  const replacements = [];
  for (const script of fragmentScripts(source)) {
    const attributes = parseOpeningTag(script.opening);
    if (attributes === null) continue;
    const srcAttribute = attributes.find((attribute) => attribute.name === "src");
    if (!srcAttribute) continue;
    const rawSrc = srcAttribute.value ?? "";
    const src = rawSrc.trim();
    const typeAttribute = attributes.find((attribute) => attribute.name === "type");
    if (typeAttribute && (typeAttribute.value === null
      || typeAttribute.value.trim().toLowerCase() !== CLASSIC_SCRIPT_TYPE)) {
      skipped.push({ src, reason: "non-classic-type" });
      continue;
    }
    if (root === null) {
      skipped.push({ src, reason: "project-root-unavailable" });
      continue;
    }
    if (base === null) {
      skipped.push({ src, reason: "html-path-unavailable" });
      continue;
    }
    const read = readRelativeScript(src, { root, base });
    if (read.skip) {
      skipped.push({ src, reason: read.skip });
      continue;
    }
    replacements.push({
      start: script.start,
      end: script.end,
      text: `${serializeOpeningTag(attributes)}${escapeScriptBody(read.text)}</script>`,
    });
    inlined.push({ src, bytes: read.bytes });
  }

  if (replacements.length === 0) return { html: source, inlined, skipped };
  const pieces = [];
  let copied = 0;
  for (const replacement of replacements) {
    pieces.push(source.slice(copied, replacement.start), replacement.text);
    copied = replacement.end;
  }
  pieces.push(source.slice(copied));
  return { html: pieces.join(""), inlined, skipped };
}

function resolveProjectRoot(projectRoot) {
  if (typeof projectRoot !== "string" || projectRoot.trim() === "") return null;
  try {
    return realpathSync(resolve(projectRoot));
  } catch {
    return null;
  }
}

// fragment-assets.mjs と同じ基準: 宣言パス（inline 断片は htmlPath、file 断片は html）の
// ディレクトリを起点に project root からの相対で解決する。
function resolveHtmlBase(root, htmlPath) {
  if (typeof htmlPath !== "string" || htmlPath.trim() === "") return null;
  if (isAbsolute(htmlPath)) return dirname(htmlPath);
  if (root === null) return null;
  return dirname(resolve(root, htmlPath));
}

function readRelativeScript(src, { root, base }) {
  if (src === "") return { skip: "empty-src" };
  if (src.startsWith("//")) return { skip: "protocol-relative-url" };
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(src)) return { skip: "absolute-url" };
  if (isAbsolute(src) || /^[A-Za-z]:[\\/]/u.test(src)) return { skip: "absolute-path" };
  // URL 区切り・HTML 実体参照・Windows の区切りは、ブラウザと解決規則が揃わないので取り込まない。
  if (src.includes("\\") || src.includes("?") || src.includes("#") || src.includes("&")) {
    return { skip: "unsupported-src" };
  }
  const target = resolve(base, src);
  if (!isWithin(root, target)) return { skip: "outside-project-root" };
  let actual;
  try {
    actual = realpathSync(target);
  } catch {
    return { skip: "missing" };
  }
  // symlink で root の外へ出るものは取り込まない（fragment-assets.mjs と同じ realpath 判定）。
  if (!isWithin(root, actual)) return { skip: "outside-project-root" };
  let stats;
  try {
    stats = statSync(actual);
  } catch {
    return { skip: "missing" };
  }
  if (!stats.isFile()) return { skip: "not-a-file" };
  if (stats.size > MAX_INLINE_SCRIPT_BYTES) return { skip: "too-large" };
  let text;
  try {
    text = readFileSync(actual, "utf8");
  } catch {
    return { skip: "unreadable" };
  }
  return { text, bytes: Buffer.byteLength(text, "utf8") };
}

function isWithin(root, target) {
  const local = relative(root, target).replaceAll("\\", "/");
  return local !== ".." && !local.startsWith("../") && !isAbsolute(local);
}

// script 本文が HTML の閉じタグとして解釈されないようにする。JS の文字列・正規表現では
// `<\/script` と `</script` は同じ意味なので、本文の実行結果は変えない。
function escapeScriptBody(body) {
  return body.replace(/<\/script/giu, "<\\/script");
}

// コメント・style / textarea / title の中の `<script>` は要素ではない。raw text の終端は
// findCloseTag で探し、閉じない断片はそこで走査を止める（fail-closed）。
function* fragmentScripts(source) {
  let cursor = 0;
  while (cursor < source.length) {
    const at = source.indexOf("<", cursor);
    if (at < 0) return;
    if (source.startsWith("<!--", at)) {
      const close = source.indexOf("-->", at + 4);
      if (close < 0) return;
      cursor = close + 3;
      continue;
    }
    const skippedRaw = skipRawText(source, at);
    if (skippedRaw !== null) {
      if (skippedRaw < 0) return;
      cursor = skippedRaw;
      continue;
    }
    const bodyStart = rawTextOpen(source, "script", at);
    if (bodyStart === null) {
      cursor = at + 1;
      continue;
    }
    const close = findCloseTag(source, "script", bodyStart);
    if (!close) return;
    yield { start: at, end: close.end, opening: source.slice(at, bodyStart) };
    cursor = close.end;
  }
}

const NON_SCRIPT_RAW_TEXT = ["style", "textarea", "title"];

function skipRawText(source, at) {
  for (const name of NON_SCRIPT_RAW_TEXT) {
    const bodyStart = rawTextOpen(source, name, at);
    if (bodyStart === null) continue;
    const close = findCloseTag(source, name, bodyStart);
    return close ? close.end : -1;
  }
  return null;
}

function rawTextOpen(source, name, at) {
  if (!startsWithFold(source, `<${name}`, at)) return null;
  const boundary = source[at + name.length + 1];
  if (boundary !== undefined && !isHtmlSpace(boundary) && boundary !== ">" && boundary !== "/") return null;
  const end = source.indexOf(">", at + name.length + 1);
  return end < 0 ? null : end + 1;
}

// 属性の生テキストを保ったまま、name / value / raw を返す。引用符で囲まれた `>` は
// rawTextOpen が最初の `>` で切るため、src / type の値に `>` が来る形は取り込まない。
function parseOpeningTag(opening) {
  const attributes = [];
  let at = "<script".length;
  const end = opening.length - 1;
  while (at < end) {
    while (at < end && isHtmlSpace(opening[at])) at += 1;
    if (at >= end) break;
    if (opening[at] === "/") {
      at += 1;
      continue;
    }
    const nameStart = at;
    while (at < end && !isHtmlSpace(opening[at]) && !["=", "/", ">"].includes(opening[at])) at += 1;
    const name = opening.slice(nameStart, at);
    if (name === "" || /["'<=`]/u.test(name)) return null;
    let cursor = at;
    while (cursor < end && isHtmlSpace(opening[cursor])) cursor += 1;
    let value = null;
    let rawEnd = at;
    if (opening[cursor] === "=") {
      cursor += 1;
      while (cursor < end && isHtmlSpace(opening[cursor])) cursor += 1;
      const quote = opening[cursor] === '"' || opening[cursor] === "'" ? opening[cursor] : null;
      if (quote) {
        cursor += 1;
        const valueStart = cursor;
        while (cursor < end && opening[cursor] !== quote) cursor += 1;
        if (cursor >= end) return null;
        value = opening.slice(valueStart, cursor);
        cursor += 1;
      } else {
        const valueStart = cursor;
        while (cursor < end && !isHtmlSpace(opening[cursor]) && opening[cursor] !== ">") cursor += 1;
        value = opening.slice(valueStart, cursor);
      }
      rawEnd = cursor;
    }
    attributes.push({ name: name.toLowerCase(), value, raw: opening.slice(nameStart, rawEnd) });
    at = rawEnd;
  }
  return attributes;
}

function serializeOpeningTag(attributes) {
  const kept = attributes
    .filter((attribute) => !DROPPED_ATTRIBUTES.has(attribute.name))
    .map((attribute) => ` ${attribute.raw}`);
  return `<script${kept.join("")}>`;
}
