// 外部 URL の取得。安全のため、すべての上限をここで 1 か所に持つ。
//
// - 取得するのは `--apply` のときだけ（呼ぶ側が決める）。
// - 既定は https のみ。`http` は `--allow-http` のときだけ。
// - 1 件 25 MB・合計 200 MB。合計は呼ぶ側が残りを渡す。
// - リダイレクトは元の URL と同一ホスト（ポート込み）のみ・最大 5 回。
// - `Content-Type` が text/html のものは素材と誤認しないよう取り込まない。
// - 取得したバイト列は保存するだけで実行しない（script であっても評価しない）。
import { createHash } from 'node:crypto';

export const FETCH_LIMITS = Object.freeze({
  itemBytes: 25 * 1024 * 1024,
  totalBytes: 200 * 1024 * 1024,
  redirects: 5,
});

/** `//host/path` は https として解釈する。取得可否もここで決める。 */
export function resolveFetchUrl(raw, { allowHttp = false } = {}) {
  const value = String(raw ?? '').trim();
  if (value === '') return { error: 'invalid-url' };
  const absolute = value.startsWith('//') ? `https:${value}` : value;
  let url;
  try {
    url = new URL(absolute);
  } catch {
    return { error: 'invalid-url' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: 'scheme' };
  if (url.protocol === 'http:' && !allowHttp) return { error: 'http-not-allowed' };
  if (url.username !== '' || url.password !== '') return { error: 'credentials' };
  return { url: url.toString() };
}

function header(response, name) {
  const headers = response?.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) ?? '';
  const value = headers[name] ?? headers[name.toLowerCase()];
  return typeof value === 'string' ? value : '';
}

export function contentTypeName(value) {
  return String(value ?? '').split(';')[0].trim().toLowerCase();
}

async function readCapped(response, limitBytes) {
  const declared = Number(header(response, 'content-length'));
  if (Number.isFinite(declared) && declared > limitBytes) return { error: 'too-large', bytes: declared };
  if (!response?.body || typeof response.body.getReader !== 'function') {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > limitBytes ? { error: 'too-large', bytes: bytes.length } : { bytes };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limitBytes) {
        await reader.cancel().catch(() => {});
        return { error: 'too-large', bytes: length };
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return { bytes: Buffer.concat(chunks, length) };
}

/**
 * 1 本の外部 URL を取り込む。成功は `{ ok: true, bytes, contentType, finalUrl, redirects }`、
 * 失敗は `{ ok: false, reason, status? }`。`reason` は CLI の i18n キーへ写す。
 */
export async function fetchExternal(rawUrl, { fetchImpl = fetch, allowHttp = false, limits = FETCH_LIMITS,
  remainingBytes = limits.totalBytes } = {}) {
  const target = resolveFetchUrl(rawUrl, { allowHttp });
  if (target.error) return { ok: false, reason: target.error };
  const origin = new URL(target.url);
  let current = target.url;
  for (let hop = 0; hop <= limits.redirects; hop += 1) {
    let response;
    try {
      response = await fetchImpl(current, {
        redirect: 'manual',
        headers: { accept: '*/*', 'user-agent': 'akari-video localize-external' },
      });
    } catch (error) {
      return { ok: false, reason: 'network', detail: error?.message ?? String(error) };
    }
    const status = Number(response?.status ?? 0);
    if (status >= 300 && status < 400) {
      const location = header(response, 'location');
      if (!location) return { ok: false, reason: 'http-status', status };
      let next;
      try {
        next = new URL(location, current);
      } catch {
        return { ok: false, reason: 'redirect-invalid', status };
      }
      if (next.host !== origin.host) return { ok: false, reason: 'redirect-host', status };
      if (next.protocol !== 'https:' && !(allowHttp && next.protocol === 'http:')) {
        return { ok: false, reason: next.protocol === 'http:' ? 'http-not-allowed' : 'scheme', status };
      }
      current = next.toString();
      continue;
    }
    if (!response?.ok) return { ok: false, reason: 'http-status', status };
    const contentType = contentTypeName(header(response, 'content-type'));
    // ページ（text/html）は素材ではない。取り込むと静的資産として配信されてしまう。
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      return { ok: false, reason: 'html' };
    }
    const limit = Math.min(limits.itemBytes, remainingBytes);
    if (limit <= 0) return { ok: false, reason: 'total-too-large' };
    const body = await readCapped(response, limit);
    if (body.error === 'too-large') {
      return { ok: false, reason: limit < limits.itemBytes ? 'total-too-large' : 'too-large', bytes: body.bytes };
    }
    return { ok: true, bytes: body.bytes, contentType, finalUrl: current, redirects: hop };
  }
  return { ok: false, reason: 'redirect-limit' };
}

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
