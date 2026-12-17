// 取り込んだ外部素材の台帳（`assets/external/INDEX.json`）。
//
// 1 件 = `{ url, path, sha256, bytes, content_type, fetched_at, license, note, origin }`。
// `license` は取得しただけでは分からないので常に `"unknown"` で置き、edit-lint が
// `assets.external-license-unknown` として知らせ続ける（配布・出品の門では error）。
import { promises as fs } from 'node:fs';
import { dirname, join, posix, sep } from 'node:path';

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

/**
 * 台帳の `path` として受け付ける形は、`assets/external/` 配下の正規化済み相対パスだけ。
 * `..`・絶対パス・バックスラッシュ・空セグメント・`.` は受け付けない（脱出の入り口を閉じる）。
 * 実体（symlink）の検査は `resolveExternalAssetFile` が行う。
 */
export function normalizeExternalAssetPath(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (value.includes('\0') || value.includes('\\')) return null;
  if (value.startsWith('/') || /^[A-Za-z]:/u.test(value)) return null;
  if (posix.normalize(value) !== value) return null;
  const segments = value.split('/');
  if (segments.length < 3) return null;
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  if (segments[0] !== 'assets' || segments[1] !== 'external') return null;
  return value;
}

function isWithin(root, candidate) {
  return candidate === root || candidate.startsWith(`${root}${sep}`);
}

/** 大文字小文字を区別しない FS（macOS / Windows）でも同じ実体になり得るパスの比較キー。 */
export function externalPathKey(value) {
  return String(value ?? '').normalize('NFC').toLowerCase();
}

/** 存在しない末尾を許して realpath を解決する（既存の祖先は実体で見る）。 */
async function realpathAllowMissing(target) {
  const missing = [];
  let current = target;
  for (;;) {
    try {
      return join(await fs.realpath(current), ...missing.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      // 実体が無いだけなら親へ。lstat が通るのに realpath が ENOENT なら壊れた symlink。
      const stat = await fs.lstat(current).catch((lstatError) => {
        if (lstatError?.code === 'ENOENT') return null;
        throw lstatError;
      });
      if (stat) throw new LocalizeLedgerError('ledger-path-unsafe');
    }
    const parent = dirname(current);
    if (parent === current) throw new LocalizeLedgerError('ledger-path-unsafe');
    missing.push(current.slice(parent.length).replace(/^[\\/]/u, ''));
    current = parent;
  }
}

/**
 * `assets/external/` 配下の実体パスを返す。次のどれかに当たれば `ledger-path-unsafe`:
 * - 形が `normalizeExternalAssetPath` を通らない
 * - `assets` / `assets/external` 自身が symlink（実体がどこを指していても許可範囲を広げない）
 * - 保存先の既存の祖先（ファイル自身を含む）が symlink で external の実体の外へ出ている
 *
 * 許可する範囲は `realpath(projectRoot)/assets/external` の実体の中だけ。external がまだ無いときは、
 * 字句上 `projectRoot` から `assets/external` までの間だけを祖先として許す（それ以外は作らない）。
 */
export async function resolveExternalAssetFile(projectRoot, relativePath) {
  const normalized = normalizeExternalAssetPath(relativePath);
  if (!normalized) throw new LocalizeLedgerError('ledger-path-unsafe');
  const realRoot = await fs.realpath(projectRoot);
  const lexicalExternal = join(realRoot, ...EXTERNAL_ROOT.split('/'));
  // 字句上のパスと realpath の文字列は比べない。macOS（大文字小文字を区別しない FS）では
  // `Assets/External` のような実在ディレクトリの realpath が字句と大文字小文字だけ違う値を返し、
  // 正当なプロジェクトを「外を指す symlink」と誤判定する。範囲を広げうる 2 か所が symlink か
  // どうかを、実体（lstat）で見る。
  for (const candidate of [join(realRoot, EXTERNAL_ROOT.split('/')[0]), lexicalExternal]) {
    const stats = await fs.lstat(candidate).catch((error) => {
      if (error?.code === 'ENOENT') return null;
      throw error;
    });
    if (stats?.isSymbolicLink()) throw new LocalizeLedgerError('ledger-path-unsafe');
  }
  const realExternal = await realpathAllowMissing(lexicalExternal);
  const destination = join(realExternal, ...normalized.split('/').slice(2));
  const realDestination = await realpathAllowMissing(destination);
  if (realDestination === realExternal || !isWithin(realExternal, realDestination)) {
    throw new LocalizeLedgerError('ledger-path-unsafe');
  }
  return destination;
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
  const items = Array.isArray(value?.items)
    // 形の不正な `path`（`..`・絶対パスなど）は台帳から落とし、取得時に振り直す。
    ? value.items.filter((item) => item && typeof item === 'object'
      && normalizeExternalAssetPath(item.path) !== null)
    : [];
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
    const candidateKey = externalPathKey(candidate);
    const recorded = items.find((item) => typeof item?.path === 'string'
      && externalPathKey(item.path) === candidateKey);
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
  // 台帳自身も assets/external の実体検査を通す（親の symlink で外へ書かない）。
  const destination = await resolveExternalAssetFile(projectRoot, LEDGER_RELATIVE);
  await fs.mkdir(dirname(destination), { recursive: true });
  const temp = `${destination}.tmp-${process.pid}`;
  try {
    await fs.writeFile(temp, `${JSON.stringify({ version: 1, items: ledger.items }, null, 2)}\n`, 'utf8');
    await fs.rename(temp, destination);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
