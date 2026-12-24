/**
 * 差し替え口の型（正本）。設計は docs/contract-2026-12-24-web-editor-v0.md §5。
 * v0 の実装は local-folder.mjs と local-cli.mjs の 1 種類ずつ。
 *
 * @typedef {object} StorageAdapter
 * @property {string} kind 種類の名前（例: local-folder）
 * @property {() => Promise<{ edit: object, revision: string }>} readEdit
 *   edit.json と、その版（バイト列の sha256:<hex>）。
 * @property {(input: { edit: object, expectedRevision: string }) => Promise<{ revision: string }>} writeEdit
 *   現在の版が expectedRevision と一致するときだけ、検査を通して書く。照合と書き込みは不可分に行う。
 *   違えば ApiError 409 conflict、検査で落ちれば 422 lint_failed を投げ、どちらも何も書かない。
 * @property {(path: string) => Promise<string | null>} readText プロジェクト相対のテキスト。無ければ null
 * @property {(path: string, text: string) => Promise<{ created: boolean, undo: () => Promise<void> }>} createText
 *   新規作成だけ。既にあれば上書きせず created: false を返す。
 * @property {(path: string) => Promise<{ size: number } | null>} stat
 * @property {(path: string, range?: { start: number, end: number }) => import('node:stream').Readable} openRead
 *   end は含む。
 * @property {(reference: string) => Promise<number | null>} mediaDuration 素材の秒数。分からなければ null
 * @property {(listener: () => void) => (() => void)} watch edit.json が変わったかもしれないときに呼ぶ
 *
 * @typedef {object} RenderJob
 * @property {string} id
 * @property {'checking' | 'rendering' | 'done' | 'failed' | 'cancelled'} status
 * @property {string} revision 書き出しの対象にした版
 * @property {string} startedAt
 * @property {string | null} finishedAt
 * @property {{ frame: number, total: number } | null} progress
 * @property {string | null} error
 * @property {string | null} output プロジェクト相対の MP4
 * @property {string | null} contactSheet プロジェクト相対の代表コマ画像
 * @property {object | null} measured 検証で測った値（duration_seconds / frame_count / width / height / fps）
 *
 * @typedef {object} RenderAdapter
 * @property {string} kind
 * @property {(input: { revision: string }) => RenderJob} start 書き出し中なら ApiError 409 busy
 * @property {(id: string) => RenderJob | null} get
 * @property {() => RenderJob[]} list 新しい順
 * @property {(id: string) => boolean} cancel
 * @property {(listener: (job: RenderJob) => void) => (() => void)} subscribe
 * @property {() => void} close
 */

export const STORAGE_METHODS = ['readEdit', 'writeEdit', 'readText', 'createText', 'stat', 'openRead', 'mediaDuration', 'watch'];
export const RENDER_METHODS = ['start', 'get', 'list', 'cancel', 'subscribe', 'close'];

function assertAdapter(role, adapter, methods) {
  const missing = methods.filter(name => typeof adapter?.[name] !== 'function');
  if (typeof adapter?.kind !== 'string' || !adapter.kind) missing.unshift('kind');
  if (missing.length) throw new TypeError(`${role} adapter is missing: ${missing.join(', ')}`);
  return adapter;
}

/** @returns {StorageAdapter} */
export const assertStorageAdapter = adapter => assertAdapter('storage', adapter, STORAGE_METHODS);
/** @returns {RenderAdapter} */
export const assertRenderAdapter = adapter => assertAdapter('render', adapter, RENDER_METHODS);
