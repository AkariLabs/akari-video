---
lifecycle: implemented
created: 2026-12-24
updated: 2026-12-24
---

# 共通 Web エディター v0 — 同じファイルを読み書きする入口としての共通 API

実装は `packages/web-editor`。AI にも実行環境にも依存しないブラウザの編集画面と、画面・AI の両方が使う HTTP API（共通 API）を定める。

## 1. 不変条件との関係

`CLAUDE.md` の「ファイル契約が結合の全て（アプリ⇄エージェント間に IPC を置かない）」は変えない。

- **正本は引き続きプロジェクトのファイル**（`edit.json` version 2）。共通 API は、そのファイルを既存の保存処理で読み書きする**入口**であり、別の状態を持たない。
- API を通さずに `edit.json` を直接書くエージェントも、これまでどおり動く。画面はファイルの変更を検知して反映する。
- 共通 API だけで取れる編集データ、API だけでできる編集は作らない。API が止まってもファイルだけで作業を続けられる。
- 画面用の表示データ（`view`）は応答のたびに `edit.json` から計算し、保存しない。独自の編集 JSON は作らない。
- デスクトップアプリはこの API を使わない。アプリとエージェントの間は、従来どおりファイルだけでつなぐ。
- MCP を足すときは、共通 API を呼ぶ薄い層に限る。編集の規則・検査・保存を MCP 側に置かない。v0 に MCP の実装は無い。

## 2. 構成

```
ブラウザの画面 ─┐
AI のスクリプト ─┼─ 共通 API（/akari/v0/*） ─┬─ ストレージアダプター ─ edit.json・断片・書き出し
（将来の MCP）  ─┘                           └─ レンダーアダプター   ─ edit-lint → render-cut
```

- Web エディターのサーバーは、内部で起動した `preview-server` の手前に立つ。`preview-server` は変更しない。
- `/editor/` が編集画面、`/akari/v0/*` が共通 API、`/` は `/editor/` への転送。それ以外のパスと WebSocket は `preview-server` へ中継する。プレビューは同一 origin の iframe で `/index.html` を開く。
- 編集の計算は `edit-store`（`ripple` / `tree-ops`）を使い、画面と AI で同じ関数を通す。

## 3. 版と競合

- 版（`revision`）は `edit.json` のバイト列の `sha256:<64 桁>`。`preview-server` の `x-akari-edit-hash` と同じ値。
- 書き込みは必ず `baseRevision`（編集の前提にした版）を伴う。無ければ 400。
- 現在の版と違えば **409 で何も書かない**。応答に現在の `revision` を入れる。サーバーは自動で合成も再適用もしない。
- 画面は 409 のとき、「最新を使う」か「自分の変更を最新の上にもう一度当てる」かを人に選ばせる。
- 照合は保存の確定時にも、`edit-store` のロックの中でもう一度行う（`preview-server` の期待ハッシュ）。

## 4. 共通 API

本文と応答は JSON。時刻はすべて整数フレーム。

| メソッドとパス | 内容 |
|---|---|
| `GET /akari/v0/project` | `{ revision, edit, view, capabilities }` |
| `POST /akari/v0/operations` | `{ baseRevision, actor?, operations: [...] }` を 1 回の保存としてまとめて適用。`{ revision, changed, createdIds, project }` |
| `GET /akari/v0/changes` | この起動中の変更履歴（新しい順・最大 200 件） |
| `GET /akari/v0/events` | Server-Sent Events。`hello` / `project`（版が変わった）/ `render`（書き出しの進行） |
| `POST /akari/v0/renders` | `{ revision, actor? }` の書き出しを始める。版が違えば 409、書き出し中でも 409 |
| `GET /akari/v0/renders`・`GET /akari/v0/renders/<id>` | 書き出しの状態と検証結果 |
| `POST /akari/v0/renders/<id>/cancel` | 書き出しを止める |
| `GET /akari/v0/renders/<id>/output`・`…/contact-sheet` | MP4（Range 対応）・代表コマの一覧画像 |

`actor` は `{ kind: "human" | "ai", name }`。**自己申告**で、認証や権限には使わない。履歴の表示にだけ使う。API を通らない変更は `file`、プレビュー画面からの変更は `preview`、書き出しによる登録は `export` と記録する。

エラーは `{ error, code }`。`conflict` 409・`lint_failed` 422（`findings` 付き）・`invalid_operation` 422・`busy` 409・`bad_request` 400・`unauthorized` 401・`forbidden` 403。

### 操作

| `type` | 引数 | 内容 |
|---|---|---|
| `trim` | `id`, `duration`, `ripple?` | 終わりの位置を変える。映像クリップは既定で後続を詰める・送る。ほかのトラックは中身を消さず、後続だけを同じ量動かす（BGM など固定のトラックは動かさない）。素材の長さを超える指定は拒否 |
| `move` | `id`, `at` | 開始位置を変える。同じトラックで重なる指定は拒否 |
| `split` | `id`, `frame` | `splitAtFrame` |
| `remove` | `id`, `ripple?` | 映像クリップは既定で `rippleDeleteItems`、ほかは取り除くだけ |
| `set-text` | `id`, `text`, `slot?` | `source.kind: "html"` の `source.params[slot]` を変える。`slot` の既定は断片の最初の枠 |
| `add-text` | `at`, `duration`, `text` | テロップを足す。文字は `source.params.title`。断片が無ければ `overlays/web-editor-title.html` を新規に作る（既存のファイルは上書きしない） |

1 つでも適用できない操作があれば、全体を書かない。

## 5. アダプター

型の正本は `packages/web-editor/src/adapters/contract.mjs`。

- **ストレージ**: `readEdit` / `writeEdit`（期待する版つき）/ `readText` / `createText`（新規作成だけ）/ `stat` / `openRead`（範囲つき）/ `watch`。実装は `local-folder` の 1 種類。
- **レンダー**: `start` / `get` / `list` / `cancel` / `subscribe` / `close`。実装は `local-cli`（同じマシンの `edit-lint` → `render-cut`）の 1 種類。

R2・S3・NAS・外部レンダーは、この口に合わせて後から足す。満たすべき条件は次のとおり。

- `writeEdit` は版の照合と書き込みを不可分に行う。条件付き書き込みの無い保存先は、そのままでは使えない。
- `writeEdit` は保存の前に `edit-lint` を通す。
- 動画の本体は認証付き HTTP で運ぶ。MCP の応答や LLM のコンテキストに入れない。
- 鍵はアダプターの設定としてサーバー側だけが持ち、画面・`edit.json`・ログに出さない。

プレビューは今のところローカルのファイルを読むので、`local-folder` 以外のストレージでは、手元への同期かプレビュー側の対応が別に要る。

## 6. 待ち受けと認証

- 既定は `127.0.0.1` だけで待ち受ける。
- `--host` で loopback 以外を指定するとき、または `--allow-origin` で外部の origin を許すときは、`AKARI_WEB_EDITOR_TOKEN`（16 文字以上）が無ければ**起動しない**。鍵はコマンドの引数では受け取らない。
- 鍵を設定したら、画面・共通 API・中継・WebSocket のすべてで求める。AI は `Authorization: Bearer`、ブラウザは鍵の入力画面を経た `HttpOnly; SameSite=Strict` の Cookie を使う。
- `Host` と `Origin` を検査し、別サイトからの書き込みと DNS rebinding を拒否する。
- 通信の暗号化はしない。外から使うときは HTTPS の中継を手前に置く。
- 内部の `preview-server` も loopback の空きポートで待ち受ける。同じマシンの別の利用者からは鍵なしで届くので、共用マシンでは使わない。

## 7. 書き出し

`edit-lint` が PASS しなければ始めない。書き出しは共通 API を通しても `render-cut` の契約に従い、成果物は `exports/`、記録は `.akari/render.json` に残る。AI が始めるときは、`render-cut` スキルと同じく、その回の書き出しについて人の承認を先に得る。

書き出した `edit.json` のハッシュ（`render.json` の入力記録）が、指定された版と一致しなければ、その書き出しは失敗として扱う。

`render-cut` は成功すると MP4 を `edit.json` の `sources[]` へ 1 件足すので、書き出しのあとに版が変わる。追記だけの変更は `export` と記録し、画面は「中身は同じ」として扱う（未送信の変更を競合にしない）。
この追記は `render-cut` の既存の処理で、`edit-store` のロックと版の照合を通らない。追記の瞬間（読んでから書くまでの数ミリ秒）に別の保存が重なると、その保存が失われる可能性がある。`render-cut` 側の修正が要る既知の制限。

## 8. v0 に無いもの

MCP・大容量素材の分割送信・字幕の編集・キーフレームの編集・R2 / S3 / NAS / 外部レンダーの実装・画面内チャット・複数人の権限・変更履歴の永続化（編集の世代は従来どおり `.akari/` の編集履歴に残る）。
