# Station 4-a — 部品ランタイム契約 v0 実機・検収（2026-10-22）

- ブランチ: `task/2026-10-21-part-runtime-contract`
- 起点: `5042988bc`（Station 5-b の積み上げ）
- 目的: 出力を 1 バイトも変えない refactor。ランタイム表を唯一の宣言にし、page-runtime を表走査へ、
  eligibility を宣言駆動にし、DOM 層を同じ表へ載せる。

## 実機 1 走（`--engine auto --bake-cache off`）

| 項目 | 値 |
|---|---|
| コマンド | `caffeinate -i node <public>/packages/render-cut/bin/render-cut.mjs <fixture> --engine auto --bake-cache off --out exports/auto.mp4` |
| 出力 | `exports/auto.mp4` / 10,083,415 bytes / 1,287 PROGRESS frame 行 |
| mp4 SHA-256 | `8e12878652034a939674ceaa54d15e4c124dd0f6654d50fe25ebf866ff19393a` |
| 期待値（Station 5-b R2 / R3） | `8e12878652034a939674ceaa54d15e4c124dd0f6654d50fe25ebf866ff19393a`（完全一致） |
| 実行（gate 後） | 182.9 秒 |
| load gate | 1 分 load が 24 未満にならず、上限 10 分（600 秒）で打ち切って実行（`capReached: true`、開始時 load 70.75） |
| exit | 0 |

receipt:

- `receipts/R1-render.json`（`render.json`。絶対パスは `<public>` / `<fixture>` / `<evidence>` / `<home>` に置換済み）
- `receipts/R1-gpu-run.json`（`gpu-run.json`。同上）
- `runs.json`（実測値の要約）

### 適格性の一致

`R1-render.json` の `provenance.gpu.eligibilityBeforeBake` は 17 件。このうち `same` / `dom` /
`dom-isolated` を除いた 5 件（classification / reason）が Station 5-b R2 の
`eligibilityBeforeBake` と**完全一致**した（`runs.json` の `eligibilityMatchesStation5bR2: true`）。

| id | classification | reason |
|---|---|---|
| three-scene | three | three-scene-sampled-composite |
| css3d-static | degraded | css-3d-transform |
| css3d-nested | degraded | css-3d-transform |
| css3d-backface | degraded | css-3d-transform, css-3d-backface-hidden, animation-timing |
| video-part | degraded | media-element |

GPU run receipt（`gpu-run.json`）の `eligibility.entries` は 13 件で、conditions も含めて
`R1-gpu-run.json` に残した（`runs.json` の `eligibilityEntries`）。

## 表の追加だけで通る証明（noop）

- `packages/gpu-export/test/runtime-table.test.mjs` が `withRuntimes([...runtimes, noopEntry])` で
  (a) eligibility が `noop` エントリを返す、(b) page-builder の `manifest.runtimes` と
  `spriteManifest.runtimeParts.noop` に載る、を Node だけで確認する。
- noop の実装は `packages/overlay-runtime/test-harness/fixtures/noop-entry.mjs` /
  `noop-runtime.js`（透明 canvas 1 枚）。製品配列には残さない。
- `eligibility.mjs` / `page-runtime.js` は 1-b / 1-c のコミット以降**無変更**:
  `git diff 509079d52 -- packages/gpu-export/src/eligibility.mjs packages/gpu-export/src/page-runtime.js` は 0 行。

## 既存テスト（更新ゼロ）

| スイート | 結果 |
|---|---|
| `packages/gpu-export`（`test/*.test.mjs`） | **698 pass / 0 fail / 2 skip**（既存 693 件は移行前と同じ。新規 5 件は表の契約テスト。golden・sha256 の期待値は 1 つも更新していない） |
| `packages/overlay-runtime`（`test-harness/*.test.mjs`） | 501 pass / 4 fail / 1 skip。失敗は移行前の基準線と同じ環境要因（Chrome 実行パス未指定 1・glass プレビュー 1・three 2）。`browserManifest()` の DOM `selector` を `:not(*)` にして world registry の回帰は解消済み |
| `packages/render-cut`（`test/*.test.mjs`） | 890 pass / 5 fail / 1 skip。失敗 2 件（glass / vgpu のシート byte 固定）は**移行前の worktree でも同じ actual hash** で失敗する既知の環境差。残り 3 件も Electron/ffmpeg の環境要因 |
| `packages/gpu-export` の Electron golden（`dom-isolated` / `readback-sink-electron`） | 2 pass / 0 fail（dom-isolated は 2 走の画素 SHA 一致、readback sink は capture 経路と byte 一致） |
| `packages/osr-export`（`test/*.test.mjs`） | 280 pass / 0 fail |
| `node packages/gpu-export/scripts/assert-zero-readback.mjs` | `GPU product path has zero readback calls` |
| `npm run check:docs-sync` | drift なし（契約 98 件） |

page-runtime の単体テストのうち、`orderedSpriteDraws` の引数を `records` 1 つへ変えたことに伴い、
呼び出し形だけを新しい契約へ合わせた（期待値・分類・描画結果は変えていない）。golden の期待値は未更新。

## 差分・注意

- 配布 import 閉包の `overlay-runtime/runtimes.mjs -> gpu-export/src/three-entrance.mjs (missing)` は
  起点から既知ではなく **4-a が同梱を落としたもの**。4-c（2026-10-22-vendor-closure）が
  `vendor-sources.mjs` に `three-entrance.mjs` を足して解消した。
- fixture の `edit.json` SHA-256 は `8abaddc0…` で、Station 5-b の `fc798ea6…` と異なる
  （内部 lab の `build-project.mjs` が 5-b 以降に更新されたため）。**mp4 と適格性は完全一致**しており、
  Station 5-b の入力そのものではなく同じ 11 部品の再生成で検収した。
- Electron は 1 走のみ。実行前に `pgrep` で他レーンの render-cut を確認し、同時起動しないよう
  load gate で待った（待ちはフォアグラウンド）。`AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` /
  `AKARI_FORCE_GPU` は設定していない。
