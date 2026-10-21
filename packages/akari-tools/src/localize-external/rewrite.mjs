// 外部 URL の参照を project 内の相対パスへ書き換える。
//
// 元の URL はコメントで残す（要素の直前は `<!-- akari external: … -->`、CSS の url() の前は
// `/* akari external: … */`）。コメントは走査対象の外なので、もう一度走らせても何も変わらない（冪等）。
import { posix } from 'node:path';

/** 断片（project 相対）から見た素材の相対パス。 */
export function relativeAssetReference(fromFile, assetPath) {
  const from = posix.dirname(String(fromFile).replaceAll('\\', '/'));
  return posix.relative(from === '.' ? '' : from, assetPath);
}

function safeCommentText(value) {
  return String(value ?? '')
    // コメント内でも `https://` / `//` の生の並びは残さない。書き出しの適格性（gpu-export の
    // eligibility）はコメントを外さずに `https?://` の文字列を外部参照とみなすので、生の URL を
    // 残すと取り込み後も「外部 URL を含む部品」= 全体 OSR のままになる。JSON と同じ `\/` で
    // 書けば人の目には元の URL が読め、台帳（assets/external/INDEX.json）には完全な URL が残る。
    .replace(/\/\//gu, '\\/\\/')
    .replace(/--+/gu, '-')
    .replace(/\*\//gu, '* /')
    .replace(/[\r\n]+/gu, ' ')
    .trim();
}

/**
 * `references` を置き換える。`replacementFor(reference)` は `{ replacement, url }` か
 * null（その参照は触らない）を返す。コメントは同じ位置のものをまとめて 1 つにする。
 * 戻り値の `rewritten` は置き換えた URL の一覧。
 */
export function applyReferenceRewrites(text, references, replacementFor) {
  const edits = [];
  const comments = new Map();
  const rewritten = [];
  for (const reference of references) {
    const resolved = replacementFor(reference);
    if (!resolved) continue;
    edits.push({ start: reference.start, end: reference.end, text: resolved.replacement });
    rewritten.push(resolved.url ?? reference.raw);
    const anchor = reference.origin === 'css' ? reference.tokenStart : reference.tagStart;
    if (!Number.isInteger(anchor)) continue;
    const style = reference.origin === 'css' ? 'css' : 'html';
    const key = `${anchor}:${style}`;
    if (!comments.has(key)) comments.set(key, { start: anchor, style, urls: [] });
    const group = comments.get(key);
    if (!group.urls.includes(reference.raw)) group.urls.push(reference.raw);
  }
  for (const group of comments.values()) {
    const body = safeCommentText(group.urls.join(' '));
    edits.push(group.style === 'css'
      ? { start: group.start, end: group.start, text: `/* akari external: ${body} */ ` }
      : { start: group.start, end: group.start, text: `<!-- akari external: ${body} -->` });
  }
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  let result = text;
  for (const edit of edits) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  return { text: result, rewritten };
}
