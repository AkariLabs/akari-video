# B3: 有効な LUT とベイク対象の共存（実機再現）

- 対象: `output.look`（`film-warm` / intensity 1）とスクリプト入り HTML タイトル（320×180・30fps・1 秒）を持つ v2 edit。
- 目的: `--engine auto` が `bake-lut-conflict` で全体 OSR に退避し、タイトル矩形の色が `--engine osr` と一致する（矩形 MAD ≤ 1.0）ことを実機で測る。
- 実行: `node packages/render-cut/evidence/2026-12-17-astra63-b3-lut/reproduce.mjs`
  - 作業用プロジェクトは `packages/render-cut/test/fixtures/.akari/` 配下に作り、終了時に削除する。
  - 出力する MP4 / JSON / PNG は evidence に残さない。

## 実測（2026-12-17・macOS arm64・Electron 39.8.7）

- 両走とも 30 フレーム。
- タイトル矩形（x 60..259, y 40..139）の `auto` 対 `osr` の平均絶対差（RGB、0..255）:
  - frame 0 / 5 / 10 / 15 / 20 / 25 / 29 のいずれも **0.000000**、最大 **0.000000**。
  - タイトル矩形の平均色は両走とも `(223, 58, 58)`。
- `auto` の警告: `render-cut warning: GPU part bake skipped; keeping whole OSR: title (bake-lut-conflict)`
