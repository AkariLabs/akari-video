# @akari-video/artifact-editor

Claude のアーティファクトの中だけで動く動画エディター。サーバーは使わない。
「動画を選ぶ → 文字を入れる → 書き出す」を最短で済ませることを第一の目的にする。

設計契約: [docs/contract-2026-12-24-artifact-editor-v0.md](../../docs/contract-2026-12-24-artifact-editor-v0.md)

```sh
npm run build --workspace @akari-video/artifact-editor   # dist/index.html（1 ファイル）を作る
npm test --workspace @akari-video/artifact-editor        # 編集操作と保存の単体テスト
```

`dist/index.html` を `index.html` として公開し、次の機能を宣言する。編集データを読み書きできるのは管理者だけにする。

```json
{
  "db": { "rules": [{ "path": "", "read": "admin", "write": "admin" }] },
  "assets": {}, "downloads": true, "sample": {}, "ui": { "claims": ["share"] }
}
```

宣言が無くても編集と書き出しは動く（保存と AI は使えない）。
動画の読み書きは [Mediabunny](https://mediabunny.dev/)（MPL-2.0）を版を固定して jsDelivr から読み込む。
