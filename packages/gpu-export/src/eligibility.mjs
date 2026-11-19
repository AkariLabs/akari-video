import { CAPTION_ANIMATION_RECIPES, splitCaptionLines } from "../../render-cut/src/captions.mjs";
import { stripHtmlComments, stripCssComments, rawTextElements, htmlTags, findAttribute, isHtmlSpace, startsWithFold } from "../../render-cut/src/html-scan.mjs";
import { hasDepthTransform } from "./three-entrance.mjs";
import { runtimes as overlayRuntimes, readDeclarations, quotedJsonType } from "../../overlay-runtime/runtimes.mjs";
import { captionFontFaces, captionFontFamilies } from '../../render-cut/src/caption-font-faces.mjs';
import { captionLanguageDefaults, normalizeLanguage } from '../../content-language/src/index.mjs';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { captionRunHasOutsideEffect } = require('../../edit-store/lib/index.js');

export const CAPTION_MEASURE_UNSTABLE_REASON = "caption-measure-unstable";
// 分岐点では全体 OSR だった断片（script / canvas / srcdoc）を DOM 層で描くようになった。
// その実行時失敗は auto で OSR に退避して書き出しを終える（E7）。
export const DOM_FRAGMENT_RUNTIME_REASON = "dom-fragment-runtime";

function hasBackfaceHiddenWithDepthTransform(html) {
  return /backface-visibility\s*:\s*hidden/iu.test(html) && hasDepthTransform(html);
}

function balancedBody(source, open, close, start) {
  let depth = 1;
  let quote = null;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (char === "\\") { index += 1; continue; }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") { quote = char; continue; }
    if (char === open) depth += 1;
    else if (char === close && --depth === 0) return source.slice(start, index);
  }
  return null;
}

function firstArgument(args) {
  const closing = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
  const stack = [];
  let quote = null;
  for (let index = 0; index < args.length; index += 1) {
    const char = args[index];
    if (quote) {
      if (char === "\\") { index += 1; continue; }
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (closing.has(char)) stack.push(closing.get(char));
    else if (char === stack.at(-1)) stack.pop();
    else if (char === "," && stack.length === 0) return args.slice(0, index);
  }
  return args;
}

// 時間で変わる depth transform の宣言。DOM 層の静的な 3D 変形は条件 css-3d-transform で
// そのまま描ける（実測: css3d-static / css3d-nested の矩形 MAD 0.13 / 0.22）ので、ここでは
// 「値を動かす仕組み」があるときだけ true にする。backface は別の条件
// （hasBackfaceHiddenWithDepthTransform）で従来どおり degraded のまま。
const TRANSITION_TRANSFORM = /transition(?:-property)?\s*:[^;}]*?(?:\btransform\b|\ball\b)/iu;
const ANIMATION_DECLARED = /\banimation(?:-name)?\s*:/iu;
const SCRIPT_TRANSFORM_WRITE = /\bstyle\s*(?:\.\s*(?:webkit[Tt]ransform|transform)\s*=(?!=)|\.\s*cssText\s*=(?!=)|\[\s*(["'])(?:-webkit-)?transform\1\s*\]\s*=(?!=))|\bsetProperty\s*\(\s*(["'])(?:-webkit-)?transform\2/iu;

// <style> の宣言ブロック（最も内側の { … }）に animation と depth transform が同居するか
// （inline style は呼び出し側で同じ 2 つの述語を直に見る）。巨大な data URI を含む CSS でも走る
// よう、正規表現の捕捉ではなく手で括る（V8 は数 MiB の捕捉でスタックを食い潰す）。
// 引用符の中の括弧は数えない。
function hasAnimatedDepthRule(css) {
  let start = -1;
  let quote = null;
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    if (quote) {
      if (char === "\\") index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "{") start = index + 1;
    else if (char === "}") {
      if (start >= 0) {
        const declarations = css.slice(start, index);
        if (ANIMATION_DECLARED.test(declarations) && hasDepthTransform(declarations)) return true;
      }
      start = -1;
    }
  }
  return false;
}

// 静的な depth transform（inline style / <style> の宣言だけ）は true にしない。degraded にするのは
// keyframes / transition / animation / script で transform が変わるものだけ。
export function hasAuthoredDepthAnimation(html) {
  const inlineStyles = [];
  for (const tag of htmlTags(html)) {
    const style = attributeValue(tag.text, "style");
    if (style !== null) inlineStyles.push(style);
  }
  let transitionTransform = false;
  let depthDeclared = inlineStyles.some((style) => hasDepthTransform(style));
  for (const style of rawTextElements(html, "style")) {
    const css = stripCssComments(html.slice(style.bodyStart, style.bodyEnd));
    for (const keyframes of css.matchAll(/@(?:-[a-z]+-)?keyframes\s+[\w-]+\s*\{/giu)) {
      const body = balancedBody(css, "{", "}", keyframes.index + keyframes[0].length);
      if (body === null || hasDepthTransform(body)) return true;
    }
    if (hasAnimatedDepthRule(css)) return true;
    if (!transitionTransform && TRANSITION_TRANSFORM.test(css)) transitionTransform = true;
    if (!depthDeclared && hasDepthTransform(css)) depthDeclared = true;
  }
  for (const style of inlineStyles) {
    if (ANIMATION_DECLARED.test(style) && hasDepthTransform(style)) return true;
    if (!transitionTransform && TRANSITION_TRANSFORM.test(style)) transitionTransform = true;
  }
  // transition は inline style と <style> のどちらでも効くので、宣言の出どころをまたいで見る。
  if (transitionTransform && depthDeclared) return true;
  for (const script of rawTextElements(html, "script")) {
    if (quotedJsonType(html, script.start + 7, script.bodyStart - 1)) continue;
    const body = html.slice(script.bodyStart, script.bodyEnd);
    for (const animate of body.matchAll(/\.animate\s*\(/gu)) {
      const args = balancedBody(body, "(", ")", animate.index + animate[0].length);
      if (args === null || hasDepthTransform(firstArgument(args))) return true;
    }
    // 書かれる値そのものに depth があるか、他で宣言された depth を書き換えるときだけ。
    // flat な transform の書き換えは css-3d-transform を立てない（script-runtime が別に効く）。
    if (SCRIPT_TRANSFORM_WRITE.test(body) && (depthDeclared || hasDepthTransform(body))) return true;
  }
  return false;
}

function attributeValue(tag, name) {
  for (let at = findAttribute(tag, name, 0, tag.length); at >= 0;
    at = findAttribute(tag, name, at + 1, tag.length)) {
    let cursor = at + name.length;
    while (isHtmlSpace(tag[cursor])) cursor += 1;
    if (tag[cursor++] !== "=") continue;
    while (isHtmlSpace(tag[cursor])) cursor += 1;
    const quote = tag[cursor] === '"' || tag[cursor] === "'" ? tag[cursor] : null;
    if (quote) {
      const end = tag.indexOf(quote, cursor + 1);
      if (end >= 0) return tag.slice(cursor + 1, end);
    }
    // The old unquoted alternative also accepts an unmatched opening quote.
    const start = cursor;
    while (cursor < tag.length && !isHtmlSpace(tag[cursor]) && tag[cursor] !== ">") cursor += 1;
    if (cursor > start) return tag.slice(start, cursor);
  }
  return null;
}

// XML 名前空間宣言（xmlns="http://www.w3.org/2000/svg" / xmlns:xlink="…"）の値は名前を区別する識別子で、
// 取得されるリソースではない。図形アイテム（source.kind: "shape"）はインライン SVG へ降下するため必ず
// xmlns を持ち、素の文字列走査のままだと全図形が absolute-external-url で OSR へ落ちていた。
// 外すのはタグ内・空白直後の xmlns 属性で、値が引用符付きかつ空白・引用符・<> を含まないものだけ。
// src / href / xlink:href / url(…) / xml:base は残るので、実際の外部参照は従来どおり拒否する。
// タグ境界が読めない（属性値に > がある等）ときは外さない側に倒れる（fail-closed）。
export function withoutXmlNamespaceDeclarations(html) {
  const pieces = [];
  let copied = 0;
  for (const tag of htmlTags(html, { noInnerAngle: true })) {
    if (!/[A-Za-z]/u.test(html[tag.start + 1])) continue;
    const replaced = stripXmlnsAttributes(tag.text);
    if (replaced === tag.text) continue;
    pieces.push(html.slice(copied, tag.start), replaced);
    copied = tag.end;
  }
  if (copied === 0) return html;
  pieces.push(html.slice(copied));
  return pieces.join("");
}

function stripXmlnsAttributes(tag) {
  const parts = [];
  let copied = 0;
  let at = tag.indexOf("xmlns");
  while (at >= 0) {
    let cursor = at + 5;
    if (isHtmlSpace(tag[at - 1])) {
      if (tag[cursor] === ":" && /[A-Za-z_]/u.test(tag[cursor + 1] ?? "")) {
        cursor += 2;
        while (/[\w.-]/u.test(tag[cursor] ?? "")) cursor += 1;
      }
      while (isHtmlSpace(tag[cursor])) cursor += 1;
      if (tag[cursor++] === "=") {
        while (isHtmlSpace(tag[cursor])) cursor += 1;
        const quote = tag[cursor++];
        if (quote === '"' || quote === "'") {
          let end = cursor;
          while (end < tag.length && tag[end] !== quote && tag[end] !== '"' && tag[end] !== "'"
            && tag[end] !== "<" && tag[end] !== ">" && !isHtmlSpace(tag[end])) end += 1;
          if (tag[end] === quote) {
            parts.push(tag.slice(copied, at));
            copied = end + 1;
          }
        }
      }
    }
    at = tag.indexOf("xmlns", Math.max(at + 1, copied));
  }
  if (copied === 0) return tag;
  parts.push(tag.slice(copied));
  return parts.join("");
}

export function hasExternalImageSource(html) {
  const opener = /<img\b/iyu;
  let cursor = 0;
  while (cursor < html.length) {
    const at = html.indexOf("<", cursor);
    if (at < 0) return false;
    opener.lastIndex = at;
    if (opener.test(html)) {
      const tagEnd = html.indexOf(">", at + 4);
      const end = tagEnd < 0 ? html.length : tagEnd;
      for (let src = findAttribute(html, "src", at + 4, end); src >= 0;
        src = findAttribute(html, "src", src + 1, end)) {
        let p = src + 3;
        while (isHtmlSpace(html[p])) p += 1;
        if (html[p++] !== "=") continue;
        while (isHtmlSpace(html[p])) p += 1;
        if ((html[p] === '"' || html[p] === "'") && !startsWithFold(html, "data:", p + 1)) return true;
      }
      // The first <img can consume every later opener up to the same >.
      // Once its candidate attributes fail, later openers cannot succeed.
      cursor = tagEnd < 0 ? html.length : tagEnd + 1;
      continue;
    }
    cursor = at + 1;
  }
  return false;
}

// CSS の url()・<img src>・SVG の <image href> から画像として読む SVG は外部リソースを一切読まない。
// よって data:image/ 内の URL は外部参照ではない。data:text/* は中から外部を読めるので残す。
// withoutXmlNamespaceDeclarations は性質テストで旧正規表現版との一致を固定しており、前段で組み合わせる。
// data: URI は数十 MB になり、V8 の正規表現量指定子は 2 バイト文字列で約 8M 文字進むと RangeError（#112）。
// indexOf と添字で線形に走査し、終端が閉じない・改行・生の < を跨ぐときは外さない（fail-closed）。
export function withoutImageDataUriPayloads(html) {
  const pieces = [];
  let copied = 0;
  let searchFrom = 0;
  while (searchFrom < html.length) {
    const colon = html.indexOf(":", searchFrom);
    if (colon < 0) break;
    searchFrom = colon + 1;
    if (colon < 4 || !startsWithFold(html, "data", colon - 4)
      || !startsWithFold(html, "image/", colon + 1)) continue;

    let before = colon - 5;
    const quote = html[before] === "'" || html[before] === '"' ? html[before--] : null;
    while (before >= 0 && isHtmlSpace(html[before])) before -= 1;
    const cssUrl = before >= 3 && startsWithFold(html, "url(", before - 3);
    let imageAttribute = false;
    if (quote && !cssUrl && html[before] === "=") {
      before -= 1;
      while (before >= 0 && isHtmlSpace(html[before])) before -= 1;
      for (const name of ["xlink:href", "href", "src"]) {
        const nameStart = before - name.length + 1;
        if (nameStart > 0 && isHtmlSpace(html[nameStart - 1])
          && startsWithFold(html, name, nameStart)) {
          imageAttribute = true;
          break;
        }
      }
    }
    if (!cssUrl && !imageAttribute) continue;

    const payloadStart = colon + 7;
    let end = -1;
    if (quote) {
      for (let index = payloadStart; index < html.length; index += 1) {
        const char = html[index];
        if (char === "<") break;
        if (cssUrl && char === "\\") {
          if (html[index + 1] === "<") break;
          index += 1;
          continue;
        }
        if (cssUrl && (char === "\n" || char === "\r" || char === "\f")) break;
        if (char === quote) { end = index; break; }
      }
    } else {
      for (let index = payloadStart; index < html.length; index += 1) {
        const char = html[index];
        if (char === ")") { end = index; break; }
        if (char === "<" || char === "'" || char === '"' || isHtmlSpace(char)) break;
      }
    }
    if (end < 0) break;
    pieces.push(html.slice(copied, payloadStart));
    copied = end;
    searchFrom = end + 1;
  }
  if (copied === 0) return html;
  pieces.push(html.slice(copied));
  return pieces.join("");
}

function hasAbsoluteExternalUrl(html) {
  return /(?:file:\/\/\/|https?:\/\/)/iu.test(withoutXmlNamespaceDeclarations(withoutImageDataUriPayloads(html)));
}

// Quoted attributes may contain '>'; a plain tag scan would cut an iframe tag with a raw srcdoc.
// 巨大 HTML でも再帰・量指定子のバックトラックを起こさないよう、添字で線形に走査する。
function* embeddedTags(html) {
  let cursor = 0;
  while (cursor < html.length) {
    const at = html.indexOf("<", cursor);
    if (at < 0) return;
    if (html.startsWith("<!--", at)) {
      const close = html.indexOf("-->", at + 4);
      if (close < 0) return;
      cursor = close + 3;
      continue;
    }
    const nameStart = html[at + 1] === "/" ? at + 2 : at + 1;
    if (!/[A-Za-z]/u.test(html[nameStart] ?? "")) { cursor = at + 1; continue; }
    let quote = null;
    let end = -1;
    for (let index = at + 1; index < html.length; index += 1) {
      const char = html[index];
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        end = index;
        break;
      } else if (char === "<") {
        break;
      }
    }
    if (end < 0) return;
    yield html.slice(at, end + 1);
    cursor = end + 1;
  }
}

// Station 0 (2026-10-21): only `<iframe srcdoc>` was measured to render identically to OSR
// through the DOM layer (rect MAD 0.0001, sentinel 13/13). A `src` iframe is not inlined by
// fragment-assets.mjs (it skips scheme / link references), so relative src, http(s) src,
// object and embed all stay fail-closed until measured.
function embeddedContexts(html) {
  let sameOrigin = false;
  let other = false;
  for (const tag of embeddedTags(html)) {
    if (tag[1] === "/") continue;
    const name = /^<([a-z][\w:-]*)/iu.exec(tag)?.[1].toLowerCase();
    if (name === "object" || name === "embed") { other = true; continue; }
    if (name !== "iframe") continue;
    if (attributeValue(tag, "srcdoc") !== null) { sameOrigin = true; continue; }
    other = true;
  }
  return { sameOrigin, other };
}

const hasSameOriginEmbeddedContext = (html) => embeddedContexts(html).sameOrigin;
const hasOtherEmbeddedContext = (html) => embeddedContexts(html).other;

// 条件表のうちランタイム宣言に依存しない部分（外部参照・埋め込み・CSS・時計・メディア）。
// ランタイム固有の条件は runtimes.mjs の各エントリの conditions.eligibility から来る。
const BASE_OVERLAY_CONDITIONS = [
  ["absolute-external-url", hasAbsoluteExternalUrl, "external"],
  ["font-face-external-resource", /@font-face[\s\S]{0,2000}?src\s*:\s*url\((?!["']?data:)/iu, "external"],
  ["image-external-resource", hasExternalImageSource, "external"],
  // 走査は CSS 宣言の区切り（; }）に加えて引用符とタグ境界で止める。止めないと、末尾に ; の無い
  // インライン style から後続 SVG の fill="url(#id)" まで到達して誤検出する（issue #33）。
  // url(#…) の同一文書内フラグメント参照は外部リソースではない。
  ["background-image-external-resource", /background(?:-image)?\s*:[^;}"'<>]*url\((?!["']?(?:data:|#))/iu, "external"],
  ["embedded-context-same-origin", hasSameOriginEmbeddedContext, "dynamic"],
  ["embedded-context", hasOtherEmbeddedContext, "dynamic"],
  ["css-3d-transform", hasDepthTransform, "dynamic"],
  ["css-3d-backface-hidden", hasBackfaceHiddenWithDepthTransform, "dynamic"],
  ["self-driving-clock", /requestAnimationFrame\s*\(|setTimeout\s*\(|setInterval\s*\(|Date\.now\s*\(|performance\.now\s*\(/iu, "dynamic"],
  ["media-element", /<(?:video|audio)\b/iu, "dynamic"],
];
// ランタイム宣言より後ろに置く条件（従来の並びを変えないため）。
const TAIL_OVERLAY_CONDITIONS = [
  ["script-runtime", /<script\b(?![^>]*type=["']application\/json)/iu, "dynamic"],
  ["animation-timing", /@keyframes|@property|\banimation(?:-[a-z-]+)?\s*:|\btransition(?:-[a-z-]+)?\s*:/iu, "dynamic"],
  ["advanced-css", /backdrop-filter|mix-blend-mode|filter\s*:|mask(?:-image)?\s*:|clip-path\s*:/iu, "dynamic"],
];
const DEFAULT_RUNTIME_RANK = 100;
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const conditionSet = (names) => new Set(Array.isArray(names) ? names : []);

/**
 * Build the eligibility condition tables from the runtime declarations. The runtime-specific
 * regexes and the DOM layer's condition sets live in `runtimes.mjs`, so adding a runtime does not
 * edit this file. Runtime conditions with a rank below DEFAULT_RUNTIME_RANK are inserted before
 * the tail conditions (the historical positions of vgpu / three); the rest keep the historical
 * appended order (glass / world / future entries).
 */
export function buildConditionTables(list = overlayRuntimes) {
  const entries = Array.isArray(list) ? list : [];
  const runtimeConditions = [];
  const runtimeEntryByCondition = new Map();
  for (const entry of entries) {
    if (!entry || entry.declaration === "default") continue;
    const declared = Array.isArray(entry.conditions?.eligibility) ? entry.conditions.eligibility : [];
    const rows = declared.length > 0
      ? declared
      : (entry.declaration?.attr
        ? [{ name: `${entry.id}-runtime`, test: new RegExp(escapeRegExp(entry.declaration.attr), "iu"), kind: "dynamic" }]
        : []);
    for (const row of rows) {
      runtimeConditions.push({
        name: row.name,
        test: row.test,
        kind: row.kind ?? "dynamic",
        rank: Number.isFinite(row.rank) ? row.rank : DEFAULT_RUNTIME_RANK,
        entry,
      });
      runtimeEntryByCondition.set(row.name, entry);
    }
  }
  runtimeConditions.sort((left, right) => left.rank - right.rank);
  const asRows = ({ name, test, kind }) => [name, test, kind];
  const early = runtimeConditions.filter((row) => row.rank < DEFAULT_RUNTIME_RANK);
  const late = runtimeConditions.filter((row) => row.rank >= DEFAULT_RUNTIME_RANK);
  const overlayConditions = [
    ...BASE_OVERLAY_CONDITIONS,
    ...early.map(asRows),
    ...TAIL_OVERLAY_CONDITIONS,
    ...late.map(asRows),
  ];
  const dom = entries.find((entry) => entry.id === "dom") ?? null;
  const domConditions = dom?.conditions ?? {};
  return {
    overlayConditions,
    runtimeConditions,
    runtimeEntryByCondition,
    entriesById: new Map(entries.map((entry) => [entry.id, entry])),
    domEntry: dom,
    domLayerConditions: conditionSet(domConditions.layer),
    isolatedConditions: conditionSet(domConditions.isolated),
    isolatedSignals: conditionSet(domConditions.isolatedSignals),
    sampledConditions: conditionSet(domConditions.sampled),
    compositeConditions: conditionSet(domConditions.composite),
  };
}

const UNSUPPORTED_MOTIONS = new Set();

const SUPPORTED_WORD_STYLES = new Set(["karaoke", "pop", "reveal", "reveal-word"]);
const GEOMETRY_EMPHASIS_STYLES = new Set(["one-char-bang", "one-char-jumble", "size-pulse"]);

// Electron 子プロセスの page build も親と同じ能力キャッシュに追従させるための既定値。
// electron-main が書き出し開始時に一度だけ設定する（renderer / 通常の Node 呼び出しでは null）。
let processCapabilities = null;

export function setProcessGpuCapabilities(value) {
  processCapabilities = value && typeof value === "object" ? value : null;
}

// 部品ベイク後の再判定（render-cut の part-bake-select.mjs `reevaluateAfterBake`）は、
// capabilities を引数で渡さず、焼いた断片を除いた新しい overlays 配列で同じ断片をもう一度
// 通す。能力は Electron の版の性質なので、同じ書出手順の中の再判定だけは同じ実測値で
// 判定しなければならない（渡さないと能力 true の版で media-element が degraded へ戻り、
// 焼いていない video が GPU を止める）。断片ごと（id + HTML の同一性）に覚え、明示指定の
// 無い再判定ではその断片の実測値を使う。別の断片・別のテストの判定には広がらない。
const CAPABILITY_MEMORY_LIMIT = 512;
const capabilitiesByFragment = new Map();

function fragmentCapabilityKey(overlay) {
  const html = typeof overlay?.html === "string" ? overlay.html : "";
  return `${String(overlay?.id ?? "")}\n${createHash("sha1").update(html).digest("hex")}`;
}

function rememberCapabilities(edit, capabilities) {
  if (!Array.isArray(edit?.overlays)) return;
  for (const overlay of edit.overlays) {
    const key = fragmentCapabilityKey(overlay);
    if (capabilities && typeof capabilities === "object") capabilitiesByFragment.set(key, capabilities);
    else capabilitiesByFragment.delete(key);
  }
  while (capabilitiesByFragment.size > CAPABILITY_MEMORY_LIMIT) {
    capabilitiesByFragment.delete(capabilitiesByFragment.keys().next().value);
  }
}

function rememberedCapabilities(edit) {
  for (const overlay of Array.isArray(edit?.overlays) ? edit.overlays : []) {
    const remembered = capabilitiesByFragment.get(fragmentCapabilityKey(overlay));
    if (remembered) return remembered;
  }
  return null;
}

export function evaluateGpuEligibility({
  edit = {},
  captions = [],
  defaultTextStyle = null,
  emphasisWords = [],
  forceDegraded = false,
  // 能力プローブ（capability-cache）の実測値。未知（null）なら従来どおり保守的に判定する。
  // undefined は「呼び出し側の指定なし」で、子プロセスの既定値（setProcessGpuCapabilities）か
  // 同じ断片を直前に測った値（部品ベイク後の再判定）を使う。
  capabilities = undefined,
} = {}) {
  if (capabilities !== undefined) rememberCapabilities(edit, capabilities);
  const resolvedCapabilities = capabilities === undefined
    ? processCapabilities ?? rememberedCapabilities(edit)
    : capabilities;
  const tables = buildConditionTables();
  const threeEntry = tables.entriesById.get("three") ?? null;
  const vgpuEntry = tables.entriesById.get("vgpu") ?? null;
  const entries = [];
  for (const [index, overlay] of (edit.overlays ?? []).entries()) {
    if (overlay?.enabled === false) continue;
    const html = typeof overlay?.html === "string" ? overlay.html : "";
    const source = stripHtmlComments(html);
    const depthTransform = hasAuthoredDepthAnimation(source)
      || (Array.isArray(overlay?.keyframes) && hasDepthTransform(JSON.stringify(overlay.keyframes)));
    const conditions = tables.overlayConditions
      .filter(([, pattern]) => (typeof pattern === "function" ? pattern(source) : pattern.test(source)))
      .map(([condition, , kind]) => ({ condition, kind }));
    if (Array.isArray(overlay?.keyframes)) {
      conditions.unshift({ condition: "item-keyframes", kind: "dynamic" });
    }
    const names = conditions.map((entry) => entry.condition);
    // 版が backface を 0 度でも正しく落とすと実測できたときだけ、backface を DOM 層の
    // 条件として扱う。測れていない版（未知）は従来どおり degraded のまま。
    const backfaceCapability = resolvedCapabilities?.backfaceHidden === true && names.includes("css-3d-backface-hidden");
    const animated = names.includes("animation-timing");
    const threeScene = threeEntry ? readDeclarations(source, threeEntry).length > 0 : false;
    // data-akari-3d-anchor の HTML は Three.js の canvas とは別に DOM へ置かれる。直描き
    // （canvas テクスチャ 1 枚）では消えるため composite（断片全体の転写）へ回す。
    const hasAnchor = /data-akari-3d-anchor(?=[\s=/>])/iu.test(source);
    const id = overlay.id ?? `overlay-${index}`;
    const context = {
      overlay, conditions: names, depthTransform, animated, threeScene, hasAnchor,
      backfaceCapability, capability: resolvedCapabilities,
      classifyIsolated: tables.domEntry?.classifyIsolated?.bind(tables.domEntry),
    };

    // 宣言ランタイムの分類は各エントリの classify が持つ（three の entrance / composite、
    // vgpu の宣言検証など）。ここは優先順だけを持つ。
    const matched = [];
    for (const row of tables.runtimeConditions) {
      if (names.includes(row.name) && !matched.includes(row.entry)) matched.push(row.entry);
    }
    // 従来の優先順: vgpu → three（直描き → 隔離 DOM → composite 群）→ その他。
    matched.sort((left, right) => {
      const rank = (entry) => entry === vgpuEntry ? 0 : entry === threeEntry ? 1 : 2;
      return rank(left) - rank(right);
    });

    let classification = null;
    let reason = null;
    let capabilityUsed = null;
    let flipCard = null;
    if (!threeScene && names.includes("item-keyframes")) {
      // DOM 層はアイテムの keyframes をホスト側で適用する。
      classification = "dom";
      reason = "item-keyframes";
    } else {
      for (const runtime of matched) {
        if (classification) break;
        let descriptor = null;
        try {
          const declarations = readDeclarations(source, runtime);
          if (declarations.length > 0) descriptor = declarations[0].parse();
        } catch {
          descriptor = null;
        }
        const verdict = runtime.accepts?.(html, descriptor, { ...context, first: true });
        if (verdict && verdict.ok === false) continue;
        const result = runtime.classify?.(html, names, context);
        if (!result) continue;
        classification = result.classification;
        reason = result.reason;
        if (result.capabilityUsed) capabilityUsed = result.capabilityUsed;
        if (result.flipCard) flipCard = result.flipCard;
      }
      if (!classification && tables.domEntry) {
        const isolated = tables.domEntry.classifyIsolated?.(source, names, context);
        if (isolated) {
          classification = isolated.classification;
          reason = isolated.reason;
        } else {
          const result = tables.domEntry.classify(source, names, context);
          classification = result.classification;
          reason = result.reason;
          if (result.capabilityUsed) capabilityUsed = result.capabilityUsed;
          if (result.flipCard) flipCard = result.flipCard;
        }
      }
      if (!classification) {
        classification = "degraded";
        reason = names.join(", ");
      }
    }
    const result = entry("overlay", id, classification, reason, classification === "same" ? [] : names);
    if (capabilityUsed) result.capabilityUsed = capabilityUsed;
    if (flipCard) result.flipCard = flipCard;
    entries.push(result);
    // 裏返しカード（8 条を満たす B の形）だけは、動く depth transform でも DOM 層で描く。
    // ok でない動く depth は従来どおり degraded（ベイク）へ落とす。
    if (depthTransform && !flipCard && result.classification !== "degraded" && result.classification !== "unsupported") {
      const depthConditions = names.includes("css-3d-transform") ? names : [...names, "css-3d-transform"];
      entries[entries.length - 1] = entry("overlay", id, "degraded", "css-3d-transform", depthConditions);
    }
  }

  const captionList = Array.isArray(captions) ? captions : captions?.captions ?? [];
  const inheritedTextStyle = defaultTextStyle ?? (Array.isArray(captions) ? null : captions?.default_text_style ?? null);
  const resolvedEmphasis = emphasisWords.length > 0
    ? emphasisWords
    : Array.isArray(captions) ? edit.emphasis_words ?? [] : captions?.emphasis_words ?? edit.emphasis_words ?? [];
  const validEmphasis = Array.isArray(resolvedEmphasis) ? resolvedEmphasis.filter(isValidEmphasis) : [];
  const availableFonts = new Set(captionFontFaces().filter(face => {
    try { accessSync(face.path, constants.R_OK); return statSync(face.path).isFile(); } catch { return false; }
  }).map(face => face.family));
  for (const [index, cue] of captionList.entries()) {
    const id = cue?.id ?? `caption-${index}`;
    const style = typeof cue?.style === "string" && cue.style !== "" ? cue.style : null;
    if (style !== null && !SUPPORTED_WORD_STYLES.has(style)) {
      entries.push(entry("caption", id, "unsupported", `caption-style-unsupported:${style}`, [style]));
      continue;
    }
    const textStyle = mergeTextStyle(inheritedTextStyle, cue?.text_style);
    const unavailableFont = captionFontFamilies(textStyle?.font_family).find(family => !availableFonts.has(family));
    if (unavailableFont) {
      entries.push(entry('caption', id, 'unsupported', `caption-font-unavailable:${unavailableFont}`, ['text_style.font_family']));
      continue;
    }
    const karaoke = inheritedTextStyle?.karaoke || cue?.text_style?.karaoke
      ? { ...(inheritedTextStyle?.karaoke ?? {}), ...(cue?.text_style?.karaoke ?? {}) } : null;
    if (style === 'karaoke' && karaoke?.fill !== undefined
      && !['char', 'word', 'smooth'].includes(karaoke.fill)) {
      entries.push(entry('caption', id, 'unsupported', 'caption-karaoke-fill-unsupported', ['text_style.karaoke.fill']));
      continue;
    }
    const animation = textStyle?.animation ?? null;
    if (textStyle?.fill_gradient && !textStyle?.fill
        && [animation?.in?.id, animation?.out?.id].includes('typewriter')) {
      entries.push(entry('caption', id, 'unsupported', 'caption-typewriter-gradient-osr-empty',
        ['text_style.animation', 'text_style.fill_gradient']));
      continue;
    }
    const motionSupport = isCaptionMotionSupported(animation);
    if (!motionSupport.supported) {
      const reason = motionSupport.unsupported[0] === 'typewriter'
        ? '文字送りは OSR で書き出します'
        : `caption-motion-${motionSupport.unsupported[0]}-unsupported`;
      entries.push(entry("caption", id, "unsupported", reason, motionSupport.unsupported));
      continue;
    }
    const wordSupport = classifyCaptionWordMode({
      cue,
      output: edit.output,
      inheritedTextStyle,
      emphasisWords: validEmphasis,
      locale: Array.isArray(captions) ? 'ja' : captions?.display_policy?.locale,
    });
    const gradientEffects = textStyle?.fill_gradient && !textStyle?.fill
      && (textStyle?.stroke || textStyle?.stroke_inner || textStyle?.extrude
        || textStyle?.shadow || textStyle?.glow);
    const richRun = !gradientEffects && Array.isArray(cue?.runs)
      && cue.runs.some(run => run && captionRunHasOutsideEffect(run));
    if (richRun && [animation?.in?.id, animation?.out?.id].includes('typewriter')) {
      entries.push(entry('caption', id, 'unsupported', 'caption-run-effects-typewriter', ['runs', 'text_style.animation']));
      continue;
    }
    if (wordSupport.hasWordDisplay && richRun) {
      entries.push(entry("caption", id, "unsupported", "caption-run-plate-words-native", ["runs", "words"]));
      continue;
    }
    if (wordSupport.hasWordDisplay && textStyle?.vertical === true) {
      entries.push(entry("caption", id, "unsupported", "caption-text-style-vertical-unsupported", ["text_style.vertical"]));
      continue;
    }
    if (wordSupport.mixedColorAndGeometry) {
      entries.push(entry("caption", id, "unsupported", "words-native-color-and-geometry-mixed", ["words", "emphasis_words"]));
      continue;
    }
    entries.push(entry(
      "caption",
      id,
      "same",
      wordSupport.hasWordDisplay ? "words-native" : "caption-sprite",
      wordSupport.hasWordDisplay ? ["words"] : [],
    ));
  }
  const originalDegraded = entries.filter((value) => value.classification === "degraded").length;
  const forcedEntries = forceDegraded
    ? entries.map((value) => value.kind === "overlay" && value.classification === "degraded"
      ? { ...value, classification: "dom", reason: `forced-dom:${value.reason}`, forced: true }
      : value)
    : entries;
  const summary = { same: 0, three: 0, dom: 0, degraded: 0, unsupported: 0 };
  for (const value of forcedEntries) {
    // `dom-isolated` is a DOM-layer classification. Keep the long-standing summary buckets stable
    // (receipts and other tests read summary.dom) and count it there.
    const bucket = value.classification === "dom-isolated" ? "dom" : value.classification;
    summary[bucket] = (summary[bucket] ?? 0) + 1;
  }
  summary.degraded = originalDegraded;
  if (forceDegraded) summary.forced = forcedEntries.filter((value) => value.forced === true).length;
  return {
    eligible: summary.degraded === 0 && summary.unsupported === 0,
    entries: forcedEntries,
    summary,
  };
}

function isValidEmphasis(value) {
  return value && typeof value.id === "string" && /^e-\d{4}$/u.test(value.id)
    && typeof value.word === "string" && /\S/u.test(value.word)
    && typeof value.emotion === "string" && /\S/u.test(value.emotion)
    && Number.isFinite(value.t_start) && value.t_start >= 0
    && Number.isFinite(value.t_end) && value.t_end > value.t_start
    && (value.src === undefined || (typeof value.src === "string" && /\S/u.test(value.src)))
    && (value.style_hint === undefined || typeof value.style_hint === "string");
}

export function classifyCaptionWordMode({ cue = {}, output = {}, inheritedTextStyle = null, emphasisWords = [], locale = 'ja' } = {}) {
  const portrait = Number(output?.height) > Number(output?.width);
  const textStyle = mergeTextStyle(inheritedTextStyle, cue?.text_style);
  const defaults = captionLanguageDefaults(locale);
  const maximum = textStyle?.max_characters ?? (portrait ? defaults.portraitCharacters : defaults.landscapeCharacters);
  const words = clipWordsToRange(cue?.words, cue?.start, cue?.end);
  const displayText = typeof cue?.display_text === "string" ? cue.display_text : String(cue?.text ?? "");
  let effectiveStyle = SUPPORTED_WORD_STYLES.has(cue?.style) ? cue.style : null;
  if (portrait && effectiveStyle === null && words.length > 0 && splitCaptionLines(displayText, maximum, false, normalizeLanguage(locale) ?? 'ja').length > 1) {
    effectiveStyle = "reveal";
  }
  const normalizedEmphasis = Array.isArray(emphasisWords) ? emphasisWords.filter(isValidEmphasis) : [];
  const matches = words.map((word) => matchingEmphasis(word, normalizedEmphasis));
  const emphasisStyles = [...new Set(matches.filter(Boolean).map(resolveEmphasisStyle))];
  const hasGeometry = emphasisStyles.some((style) => GEOMETRY_EMPHASIS_STYLES.has(style));
  const hasKaraoke = effectiveStyle === "karaoke" && matches.some((match) => !match);
  const hasWordDisplay = effectiveStyle !== null || matches.some(Boolean);
  const wordMode = hasKaraoke ? "karaoke" : hasGeometry || effectiveStyle === "pop" || effectiveStyle === "reveal-word"
    ? "geometry" : "sprite";
  return {
    effectiveStyle,
    emphasisStyles,
    hasWordDisplay,
    mixedColorAndGeometry: hasKaraoke && hasGeometry,
    wordMode,
    wordCount: words.length,
  };
}

function clipWordsToRange(words, rangeStart, rangeEnd) {
  if (!Array.isArray(words)) return [];
  const start = Number.isFinite(rangeStart) ? rangeStart : 0;
  const end = Number.isFinite(rangeEnd) ? rangeEnd : Number.POSITIVE_INFINITY;
  return words
    .filter((word) => word && typeof word.text === "string" && word.text.length > 0
      && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start)
    .filter((word) => word.end > start && word.start < end)
    .map((word) => ({ ...word, start: Math.max(word.start, start), end: Math.min(word.end, end) }))
    .sort((left, right) => left.start - right.start);
}

function matchingEmphasis(word, emphasisWords) {
  if (!Array.isArray(emphasisWords)) return null;
  const wordText = String(word.sourceText ?? word.text).normalize("NFKC").toLowerCase();
  return emphasisWords.find((emphasis) => {
    if (!emphasis || typeof emphasis.word !== "string") return false;
    const emphasisText = emphasis.word.normalize("NFKC").toLowerCase();
    return Number(emphasis.t_end) > word.start && Number(emphasis.t_start) < word.end
      && (wordText === emphasisText || emphasisText.includes(wordText));
  }) ?? null;
}

function resolveEmphasisStyle(emphasis) {
  if (typeof emphasis?.style_hint === "string") {
    return [
      "one-char-bang", "one-char-jumble", "size-pulse", "color-accent", "color-only",
      "outline-bold", "danger", "positive", "highlight",
    ].includes(emphasis.style_hint) ? emphasis.style_hint : "color-accent";
  }
  if (["pain", "surprise", "anger"].includes(emphasis?.emotion)) return "one-char-bang";
  if (emphasis?.emotion === "disgust") return "one-char-jumble";
  if (["joy", "emphasis"].includes(emphasis?.emotion)) return "size-pulse";
  return "color-accent";
}

export function isCaptionMotionSupported(animation) {
  if (!animation || typeof animation !== "object") return { supported: true, unsupported: [] };
  const ids = [animation.in?.id, animation.loop?.id, animation.out?.id].filter(Boolean);
  const unsupported = [...new Set(ids.filter((id) => UNSUPPORTED_MOTIONS.has(id) || !Object.hasOwn(CAPTION_ANIMATION_RECIPES, id)))];
  return { supported: unsupported.length === 0, unsupported };
}

function mergeTextStyle(base, override) {
  if (!base && !override) return null;
  const animation = base?.animation || override?.animation
    ? { ...(base?.animation ?? {}), ...(override?.animation ?? {}) }
    : undefined;
  return { ...(base ?? {}), ...(override ?? {}), ...(animation ? { animation } : {}) };
}

function entry(kind, id, classification, reason, conditions) {
  return { kind, id: String(id), classification, reason, conditions };
}
