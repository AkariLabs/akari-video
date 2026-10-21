// 外部 URL（http(s) / `//`）の参照を、project の overlay 断片と CSS から列挙する。
//
// render-cut の `scanFragmentCssUrls` は「project 内を指す相対パス」だけを返す設計なので、
// スキーム付きの URL は取り出せない。代わりに同関数が返す CSS の範囲（style 属性の値と
// `<style>` の本文）をそのまま使い、その中だけを url() として読む。範囲の外（コメント・
// 属性・スクリプト）は走査しないため、断片の中身を素材と誤認しない。
import { scanFragmentCssUrls } from '../../../render-cut/src/fragment-assets.mjs';

const EXTERNAL_URL = /^(?:https?:)?\/\//iu;

/** `http(s):` と `//`（プロトコル相対）を外部参照とみなす。 */
export function isExternalUrl(raw) {
  return EXTERNAL_URL.test(String(raw ?? '').trim());
}

// 取り込む対象の属性。`<link href>` は CSS / フォントの外部参照を拾う。
const ELEMENT_ATTRIBUTES = new Map([
  ['img', ['src', 'srcset']],
  ['video', ['src', 'poster']],
  ['source', ['src', 'srcset']],
  ['audio', ['src']],
  ['link', ['href']],
  ['script', ['src']],
]);

// 中身を HTML として読んではいけない要素（fragment-assets.mjs と同じ扱い）。
const RAW_TEXT_ELEMENTS = new Set(['script', 'textarea', 'title']);

function srcsetTokens(value) {
  const tokens = [];
  let match;
  // `data:` の中のカンマは区切りではないが、data: は外部参照になり得ないので
  // 誤分割しても拾う URL は変わらない（外部 URL のトークンだけを見る）。
  const pattern = /(?:^|,)\s*([^\s,]+)/gu;
  while ((match = pattern.exec(value)) !== null) {
    const raw = match[1];
    const start = match.index + match[0].length - raw.length;
    tokens.push({ raw, start, end: start + raw.length });
  }
  return tokens;
}

function scanAttributeReferences(html) {
  const found = [];
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/giu;
  let tag;
  while ((tag = tags.exec(html)) !== null) {
    if (!tag[1]) continue;
    const name = tag[1].toLowerCase();
    const openingLength = 1 + tag[1].length;
    const wanted = ELEMENT_ATTRIBUTES.get(name);
    if (wanted) {
      const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;
      for (const attribute of tag[0].slice(openingLength, -1).matchAll(attributes)) {
        const key = attribute[1].toLowerCase();
        if (!wanted.includes(key)) continue;
        const value = attribute[2] ?? attribute[3] ?? attribute[4];
        if (value === undefined) continue;
        const valueOffset = attribute[0].length - value.length - (attribute[4] === undefined ? 1 : 0);
        const offset = tag.index + openingLength + attribute.index + valueOffset;
        if (key === 'srcset') {
          for (const token of srcsetTokens(value)) {
            found.push({ element: name, attribute: key, origin: 'srcset', raw: token.raw,
              start: offset + token.start, end: offset + token.end, tagStart: tag.index });
          }
          continue;
        }
        const raw = value.trim();
        if (raw === '') continue;
        const start = offset + value.indexOf(raw);
        found.push({ element: name, attribute: key, origin: 'attribute', raw,
          start, end: start + raw.length, tagStart: tag.index });
      }
    }
    if (RAW_TEXT_ELEMENTS.has(name) || name === 'style') {
      const closing = new RegExp(`</${name}\\s*>`, 'giu');
      closing.lastIndex = tags.lastIndex;
      const end = closing.exec(html);
      tags.lastIndex = end ? closing.lastIndex : html.length;
    }
  }
  return found;
}

/** CSS の url() を、コメントと文字列を丸ごと読み飛ばして列挙する（値の範囲つき）。 */
function cssUrlTokens(text) {
  const found = [];
  const tokens = /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\burl\(/giu;
  let token;
  while ((token = tokens.exec(text)) !== null) {
    if (!/url\($/iu.test(token[0])) continue;
    const tokenStart = token.index;
    let cursor = tokens.lastIndex;
    while (/\s/u.test(text[cursor] ?? '') && cursor < text.length) cursor += 1;
    const quote = text[cursor] === '"' || text[cursor] === "'" ? text[cursor] : null;
    if (quote) cursor += 1;
    const start = cursor;
    let depth = 0;
    while (cursor < text.length) {
      const char = text[cursor];
      if (char === '\\') { cursor += 2; continue; }
      if (quote && char === quote) break;
      if (!quote && (char === '"' || char === "'")) {
        const inner = char;
        cursor += 1;
        while (cursor < text.length && text[cursor] !== inner) cursor += text[cursor] === '\\' ? 2 : 1;
        if (cursor < text.length) cursor += 1;
        continue;
      }
      if (!quote && char === '(') depth += 1;
      if (!quote && char === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      cursor += 1;
    }
    const end = cursor;
    if (quote && text[end] === quote) {
      // 閉じていない url( は参照として読まない。
      tokens.lastIndex = end + 1;
    } else {
      while (/\s/u.test(text[cursor] ?? '') && cursor < text.length) cursor += 1;
      if (text[cursor] !== ')' || depth !== 0) { tokens.lastIndex = text.length; continue; }
      tokens.lastIndex = cursor + 1;
    }
    found.push({ raw: text.slice(start, end), start, end, tokenStart });
  }
  return found;
}

function externalCssReferences(text, baseOffset = 0) {
  const found = [];
  for (const token of cssUrlTokens(text)) {
    const raw = token.raw.trim();
    if (!isExternalUrl(raw)) continue;
    const start = baseOffset + token.start + token.raw.indexOf(raw);
    found.push({ element: 'css', attribute: 'url', origin: 'css', raw,
      start, end: start + raw.length, tokenStart: baseOffset + token.tokenStart });
  }
  return found;
}

/** 断片（HTML）の中の外部参照。CSS は render-cut が示す範囲の中だけを見る。 */
export function scanHtmlExternalReferences(html) {
  const found = scanAttributeReferences(html).filter((reference) => isExternalUrl(reference.raw));
  for (const range of scanFragmentCssUrls(html).ranges) {
    found.push(...externalCssReferences(html.slice(range.start, range.end), range.start));
  }
  return found.sort((a, b) => a.start - b.start);
}

/** CSS ファイル 1 つ分の外部参照（`url()` だけ）。 */
export function scanCssExternalReferences(css) {
  return externalCssReferences(String(css ?? ''));
}

/** edit.json の `overlays[]` と `tracks[]` の html item から、断片のパスを集める。 */
export function collectFragmentPaths(edit) {
  const paths = new Set();
  for (const overlay of Array.isArray(edit?.overlays) ? edit.overlays : []) {
    if (typeof overlay?.html === 'string' && overlay.html.trim() !== '') paths.add(overlay.html);
  }
  const visit = (item) => {
    if (item?.source?.kind === 'html' && typeof item.source.path === 'string' && item.source.path.trim() !== '') {
      paths.add(item.source.path);
    }
    for (const child of Array.isArray(item?.items) ? item.items : []) visit(child);
  };
  for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) {
    for (const item of Array.isArray(track?.items) ? track.items : []) visit(item);
  }
  return [...paths];
}

/** 断片が project 内の相対パスかを確かめて正規化する（`..` と絶対パスは受け付けない）。 */
export function projectRelativePath(value) {
  const normalized = String(value ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
  if (!normalized || normalized.startsWith('/') || /^[a-z]:/iu.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => part === '..')) return null;
  return parts.filter((part) => part !== '.' && part !== '').join('/') || null;
}

/** 断片から参照している project 内の CSS（1 段だけ中を見る）。 */
export function localStylesheetReferences(html) {
  const found = [];
  for (const reference of scanAttributeReferences(html)) {
    if (reference.element !== 'link' || reference.attribute !== 'href') continue;
    if (isExternalUrl(reference.raw)) continue;
    if (!reference.raw.replace(/[?#].*$/u, '').toLowerCase().endsWith('.css')) continue;
    found.push(reference.raw);
  }
  return found;
}
