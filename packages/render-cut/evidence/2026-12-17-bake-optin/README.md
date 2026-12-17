# K2: 部品ベイク既定無効の実機再現（全体 OSR・beta.5 との絵の一致）

- 対象: 部品ベイクの対象になっていた 4 形状（`<video>` 部品・CSS backface の裏返しカード・
  スクリプト入り断片・glass）を 1 つの v2 edit に含めた 320×180・30fps・1 秒（30 フレーム）。
- 目的: フラグ無しの `--engine auto` が全体 OSR になり、`9404c4c15` 単体の `--engine auto` と
  同じ絵（矩形 MAD ≤ 1.0）になることを実機（Electron 同時 1）で確かめる。
- 実行:
  `node packages/render-cut/evidence/2026-12-17-bake-optin/reproduce.mjs --baseline <9404c4c15 の worktree>`
  - 作業用プロジェクトは `packages/render-cut/test/fixtures/.akari/` 配下に作り、終了時に削除する。
  - 出力する MP4 / JSON / PNG は evidence に残さない。fixture の mp4 / png も実行時に ffmpeg で作る。
  - `<9404c4c15 の worktree>` は `git worktree add --detach <dir> 9404c4c15` で別に作り、
    `npm install`（または作業用 worktree の `node_modules` の複製）と
    `packages/frame-engine` の `npm run build` を済ませたもの。stash は使わない。

## 実測（2026-12-17・macOS arm64・Electron 39.8.7）

- 書き出し前の予告（`edit-lint --json`・フラグ無し）:
  `engine: osr（理由: overlay video-part: part-bake-disabled, overlay backface: part-bake-disabled, overlay scripted: part-bake-disabled, overlay glass: part-bake-disabled）`
  - `exportGate.bake.candidates` は空、`blocked` は 4 件とも `part-bake-disabled`。
- 参考（同じ edit + `AKARI_GPU_PART_BAKE=1`）: `engine: gpu`、ベイク候補は
  `video-part` / `backface` / `scripted` / `glass` の 4 件（この fixture が実際にベイク対象の形を
  含むことの確認。比較の判定には使わない）。
- 現在のワークツリー（フラグ無しの `--engine auto`）:
  - `provenance.engine = "osr"`、`provenance.bake` / `provenance.bake_failures` は無し。
  - `provenance.bake_skipped` は 4 件とも `part-bake-disabled`。
  - stderr に `part-bake-disabled` の警告（`GPU part bake skipped; keeping whole OSR`）が出る。
- 基準線（`9404c4c15` 単体の `--engine auto`）: `provenance.engine = "osr"`。
- 両走とも 30 フレーム。現在の auto 対 beta.5 の auto の平均絶対差（RGB、0..255）の最大値:
  - 全画面（320×180）: **0.000000**
  - `<video>` 部品の矩形（x 10..149, y 10..79）: **0.000000**
  - backface の矩形（x 170..309, y 10..79）: **0.000000**
  - スクリプト入り断片の矩形（x 10..149, y 100..169）: **0.000000**
  - glass の矩形（x 170..309, y 100..169）: **0.000000**
