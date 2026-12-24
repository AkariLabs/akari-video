# web-editor — 共通 Web エディター

AI にも実行環境にも依存しない、ブラウザの編集画面と HTTP API です。正本はプロジェクトの `edit.json` のままで、画面も AI も同じ保存処理を通ります。設計と API の一覧は [契約](../../docs/contract-2026-12-24-web-editor-v0.md) にあります。

## 使い始める

```sh
# リポジトリのルートで 1 回だけ
npm ci --ignore-scripts
node node_modules/electron/install.js   # MP4 の書き出しに使う

# プロジェクトのコピーを開く
cp -r test-project /tmp/my-project
node packages/web-editor/bin/akari-web-editor.mjs /tmp/my-project
```

表示された URL（既定は `http://127.0.0.1:4580/editor/`）をブラウザで開きます。ffmpeg と ffprobe が要ります。

## AI から使う

```sh
# 今の状態を見る
node packages/web-editor/examples/ai-edit.mjs
# クリップを 3 秒（30fps の 90 フレーム）にする
node packages/web-editor/examples/ai-edit.mjs --name "Claude" '[{"type":"trim","id":"cut-1","duration":90}]'
```

スクリプトからは `src/client/api-client.mjs` の `AkariClient` を使えます。保存には読んだときの版（`revision`）を渡します。ほかの変更が先に入っていれば `code: "conflict"` で拒否され、何も書かれません。最新を読み直して、変更をやり直すかを判断してください。

## どこまで何で動くか

| 機能 | HTML だけ | バックエンドが必要 |
|---|---|---|
| 編集画面の表示 | — | 必要（v0 は HTML 単体の配布を持たない） |
| プレビュー | — | 必要（素材の配信と読み取り） |
| 長さ・テロップの編集と自動保存 | — | 必要（検査と版の照合） |
| AI からの編集・画面への反映 | — | 必要 |
| MP4 の書き出し | — | 必要（同じマシンの CLI・Electron・ffmpeg） |

HTML だけで動く版（Claude のアーティファクトなど）は、その環境の保存機能に合わせたストレージアダプターが別に要ります。

| 環境 | 状態 |
|---|---|
| 画面のない Linux + Chromium | 確認済み（編集・同期・書き出し） |
| macOS / Windows / Safari / Firefox / 実機のスマートフォン | 未検証 |
| ChatGPT・Dots・Claude・Antigravity・Grok・Muse の各サービスからの接続 | 未検証 |

## 別の端末から使う

既定では、起動したマシンの中からしか開けません。外から使う設定では鍵が必須です。

```sh
export AKARI_WEB_EDITOR_TOKEN="$(openssl rand -hex 24)"
node packages/web-editor/bin/akari-web-editor.mjs <project> --allow-origin https://machine.example.ts.net
```

このサーバーは通信を暗号化しません。HTTPS の中継を手前に置いてください。共用マシンでは使わないでください（内部のプレビューサーバーには、同じマシンの別の利用者が鍵なしで届きます）。
