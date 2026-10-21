// 取り込んだ外部素材の台帳（`assets/external/INDEX.json`）。
//
// 1 件 = `{ url, path, sha256, bytes, content_type, fetched_at, license, note, origin }`。
// `license` は取得しただけでは分からないので常に `"unknown"` で置き、edit-lint が
// `assets.external-license-unknown` として知らせ続ける（配布・出品の門では error）。
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';

export const EXTERNAL_ROOT = 'assets/external';
export const LEDGER_RELATIVE = 'assets/external/INDEX.json';
export const EXTERNAL_ORIGIN = 'external-url';

export class LocalizeLedgerError extends Error {
  constructor(code, message = code) {
    super(message);
    this.name = 'LocalizeLedgerError';
    this.code = code;
  }
}

export function createLedger() {
  return { version: 1, items: [] };
}

/** 台帳を読む。無ければ空の台帳（`exists: false`）。壊れていれば例外。 */
export async function readLedger(projectRoot) {
  let text;
  try {
    text = await fs.readFile(join(projectRoot, ...LEDGER_RELATIVE.split('/')), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { ledger: createLedger(), exists: false };
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LocalizeLedgerError('ledger-invalid');
  }
  const items = Array.isArray(value?.items) ? value.items.filter((item) => item && typeof item === 'object') : [];
  return { ledger: { version: 1, items }, exists: true };
}

export function findLedgerItem(ledger, url) {
  return (ledger?.items ?? []).find((item) => item.url === url);
}

const CONTENT_TYPE_EXTENSIONS = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/svg+xml', '.svg'],
  ['image/avif', '.avif'],
  ['font/woff', '.woff'],
  ['font/woff2', '.woff2'],
  ['font/ttf', '.ttf'],
  ['font/otf', '.otf'],
  ['application/font-woff', '.woff'],
  ['text/css', '.css'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['audio/mpeg', '.mp3'],
  ['audio/wav', '.wav'],
  ['application/javascript', '.js'],
  ['text/javascript', '.js'],
]);

function safeSegment(segment) {
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch { /* keep the raw segment */ }
  const cleaned = decoded.replace(/[^\p{L}\p{N}._-]/gu, '_').replace(/^\.+$/u, '_');
  return cleaned === '' ? '_' : cleaned;
}

/** `https://host/a/b.png?x=1` → `assets/external/host/a/b.png`。 */
export function externalAssetPath(url, { contentType = '' } = {}) {
  const host = (url.host || 'unknown-host').replace(/[^\p{L}\p{N}._-]/gu, '_');
  const segments = url.pathname.split('/').filter((part) => part !== '').map(safeSegment);
  const extension = CONTENT_TYPE_EXTENSIONS.get(contentType) ?? '';
  if (segments.length === 0) segments.push(`index${extension}`);
  else if (extension !== '' && !/\.[A-Za-z0-9]+$/u.test(segments.at(-1))) segments[segments.length - 1] += extension;
  return [EXTERNAL_ROOT, host, ...segments].join('/');
}

/**
 * 保存先を決める。同じパスを別の URL が使うときは、`sha256` の先頭 8 桁を付ける。
 * `exists` を渡すと、台帳に載っていないファイルとの衝突も避ける。
 */
export function assignExternalPath({ url, sha256, ledger, contentType = '', exists }) {
  const base = externalAssetPath(url, { contentType });
  const key = typeof url === 'string' ? url : url.toString();
  const items = ledger?.items ?? [];
  const free = (candidate) => {
    const recorded = items.find((item) => item.path === candidate);
    if (recorded) return recorded.url === key;
    return typeof exists === 'function' ? !exists(candidate) : true;
  };
  if (free(base)) return { path: base, collision: false };
  const slash = base.lastIndexOf('/');
  const directory = base.slice(0, slash + 1);
  const filename = base.slice(slash + 1);
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const extension = dot > 0 ? filename.slice(dot) : '';
  const short = String(sha256 ?? '').slice(0, 8) || 'unknown0';
  let candidate = `${directory}${stem}-${short}${extension}`;
  // `exists` は同期の述語として呼ぶ（非同期の戻り値は常に真になって衝突し続ける）。
  for (let index = 2; index < 1000 && !free(candidate); index += 1) {
    candidate = `${directory}${stem}-${short}-${index}${extension}`;
  }
  return { path: candidate, collision: true };
}

export function appendLedgerItem(ledger, item) {
  const existing = findLedgerItem(ledger, item.url);
  if (existing) return { ledger, added: false };
  ledger.items.push(item);
  return { ledger, added: true };
}

export async function writeLedger(projectRoot, ledger) {
  const destination = join(projectRoot, ...LEDGER_RELATIVE.split('/'));
  await fs.mkdir(dirname(destination), { recursive: true });
  const temp = `${destination}.tmp-${process.pid}`;
  try {
    await fs.writeFile(temp, `${JSON.stringify({ version: 1, items: ledger.items }, null, 2)}\n`, 'utf8');
    await fs.rename(temp, destination);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
