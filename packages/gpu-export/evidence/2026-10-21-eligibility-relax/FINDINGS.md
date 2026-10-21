# GPU 適格判定の緩和 — 実測と検証（2026-10-21・Station 2）

- タスク: `2026-10-21-gpu-eligibility-relax`
- ブランチ: `task/2026-10-21-gpu-eligibility-relax`（公開リポ `AkariLabs/akari-video`、起点 `origin/main` `567dbf132`）
- 公開 worktree: `<public>`
- 内部 worktree: `<internal>`
- 実装: r1（条件表の分割・実機比較）→ r2（取り込みを既存 `embedFragmentAssets` に一本化、iframe は `srcdoc` だけ dom）

## 0. 結論

- `embedded-context`（iframe / object / embed）を 2 条件に分けた。**`srcdoc` を持つ iframe だけ**を
  `embedded-context-same-origin` として `dom` に移し、`src` 付き iframe（相対・`file://`・`http(s)://`）、
  `<object>`、`<embed>` は `embedded-context` のまま `degraded` に残した。
- 外部資源の取り込みは、描く側（GPU / OSR / preview）と共有する既存の
  `packages/render-cut/src/fragment-assets.mjs` の `embedFragmentAssets` に一本化した。eligibility は
  **描く側と同じ関数・同じ `htmlPath`** で取り込んだ HTML を判定する。r1 で新設した
  `packages/gpu-export/src/inline-local-resources.mjs` とそのテストは削除した（取り込み関数の識別子は
  `packages/` 配下に 0 件）。
- 7 部品 fixture の `--engine auto` は `engine: gpu`・`gpuEligibility.summary.degraded: 0`・`gpu_forced` なし。
  OSR との 13 コマ全画面 MAD は **max 1.675257 / mean 1.505765**（閾値 2.0・pass）。auto 2 走に加え、r2 の
  再走 1 本も **SHA-256 が完全一致**した（`c58cbd3e…`）。

## 1. 条件表の変更（`packages/gpu-export/src/eligibility.mjs`）

| 条件 | 変更前 | 変更後 | 根拠 |
|---|---|---|---|
| `embedded-context-same-origin`（新設） | — | **`dom`**（`DOM_LAYER_CONDITIONS` に追加） | Station 0: iframe-srcdoc の矩形 MAD 0.0001・sentinel 13 コマ一致・three / 字幕 / CSS 3D と同居してもクラッシュなし |
| `embedded-context` | iframe / object / embed 全部 `degraded` | **`srcdoc` を持たない iframe・`<object>`・`<embed>` のみ `degraded`** | 相対 `src` の iframe は `embedFragmentAssets` の対象外（スキーム付き URL を飛ばす）で未測。object / embed も未測 |
| `absolute-external-url` / `font-face-external-resource` / `image-external-resource` / `background-image-external-resource` | `external` → 全体 OSR | **条件は変えない**。project 相対資源は `embedFragmentAssets` が `data:` にしてから判定するため立たない。`file:///` と `http(s)://` は従来どおり `external` | r2 の固定。`file:///` は `scanReferences` がスキーム付きとして飛ばす |
| `css-3d-transform` / `animation-timing` / `advanced-css` | `dom` | 変えない | 既存実測（css3d-static 0.13 / css3d-nested 0.22 / sweep stale 0 px） |
| `css-3d-backface-hidden` | `degraded` | 変えない | 0deg でも裏面が出る NO-GO（85,329 px 差） |
| `three-or-canvas-runtime`（素の canvas）/ `script-runtime` / `self-driving-clock` | `degraded` | 変えない（Station 3） | DOM 層は断片 script を実行せず canvas が透明 |
| `media-element` / `vgpu-runtime` / world・glass runtime | `degraded` | 変えない | video は 39 で空白（別票） |

`COMPOSITE_CONDITIONS` / `SAMPLED_CONDITIONS`（three の分岐）、字幕の eligibility、`AKARI_FORCE_GPU` の意味は
変更していない。`page-runtime.js` も変更していない（r2 の指示どおり iframe 用の変更は不要だった）。

`embedded-context` の検出は、r1 で追加した「引用符内の `>` でタグを切らない」線形スキャナ
（`embeddedTags`）を使う。`srcdoc` 属性の有無だけを見るので、`srcdoc` の中に `src` 付き iframe の
文字列があっても外側の属性として誤認しない。

## 2. eligibility の入力（r2: `embedFragmentAssets` に一本化）

`packages/render-cut/src/render-cut.mjs` の `collectRenderInputs` で、`loadOverlays` の各 overlay に対して
次を行う（GPU / OSR 共通。OSR の描画入力は従来の `loadedOverlays` のままで、これは判定用の写し）。

```
inline = isInlineHtml(declared.html)
htmlPath = inline ? declared.htmlPath : overlaySourcePath(declared)
html = inline && !htmlPath
  ? overlay.html
  : embedFragmentAssets(overlay.html, { projectRoot, htmlPath, overlayId: overlay.id })
```

- 分岐は `packages/gpu-export/src/page-builder.mjs` の overlay 読み込みと同じ。中身直書きで `htmlPath` が
  無い断片は取り込まず、ファイル断片は宣言パス、`htmlPath` 付き inline 断片はその `htmlPath` を基準にする。
- `enabled === false` の overlay は page-builder と同じく取り込まない。
- `embedFragmentAssets` が `RenderInputError` を投げたら、従来どおり書き出しを拒否する（OSR も同じ入力で
  落ちるため挙動は変えない）。
- `packages/render-cut/src/fragment-assets.mjs` は **diff なし**。iframe `src` と `<link rel="stylesheet">` の
  取り込みはこの票では行わない。
- 取り込みは判定の入力だけに使い、`edit.json` と overlay の実ファイルは書き換えない。

r2 で削除したもの:

- `packages/gpu-export/src/inline-local-resources.mjs`
- `packages/gpu-export/test/inline-local-resources.test.mjs`

## 3. receipt の差分（条件表の before / after）

`receipts/eligibility-before-after.json` に全 entry を残した。要約は次のとおり。

| | eligible | same | three | dom | degraded | unsupported |
|---|---|---:|---:|---:|---:|---:|
| before（変更前の条件表） | false | 2 | 1 | 3 | **1** | 0 |
| after（変更後） | **true** | 2 | 1 | **4** | **0** | 0 |

差分の実体は `iframe-srcdoc` の 1 件だけ。

```
before: classification "degraded", reason "embedded-context",       conditions ["embedded-context"]
after:  classification "dom",      reason "dom-layer-draw-element", conditions ["embedded-context-same-origin"]
```

他の 6 entry（three-scene / css3d-static / css3d-nested / inlined-assets / static-sprite / css-anim-sweep）は
before と after で classification / conditions が同一。

## 4. 単体テスト

| コマンド | 結果 |
|---|---|
| `node --test packages/gpu-export/test/*.test.mjs` | **652 tests / 650 pass / 0 fail / 2 skipped**（7.9s） |
| `node --test --test-concurrency=1 packages/render-cut/test/*.test.mjs` | **876 tests / 871 pass / 4 fail / 1 skipped**（281s） |
| `npm run test:unit`（pure レーン） | 5569 tests / 5507 pass / **53 fail** / 9 skipped（既存失敗。下記） |
| `npm run lint:i18n` | pass（104 source files） |
| `npm run check:docs-sync` | drift なし（スキル 27・契約 97） |
| `npm run check:cross-package-imports` | OK（28 packages / 666 files） |

追加・変更したテスト:

- `packages/gpu-export/test/eligibility.test.mjs`
  - `srcdoc` を持つ iframe（ダブルクォート / シングルクォート）→ `dom`・`embedded-context-same-origin`
  - 相対 `src` / `./` 相対 / `file:///` / `https://` / プロトコル相対 `//` / `src` なしの iframe → `degraded`・`embedded-context`
  - `<object>` / `<embed>` / srcdoc + object の混在 → `degraded`
  - srcdoc iframe + CSS animation → `dom`・条件は `["embedded-context-same-origin", "animation-timing"]`
  - data: 画像・フォント → 条件なし / `https://` 画像 → `absolute-external-url`
  - backface・素の canvas・`<video>` → 従来どおり `degraded`（退行）
- `packages/render-cut/test/eligibility-embedded-assets.test.mjs`（新規 1 本）
  - 相対 `img` を持つ断片は取り込み前の `evaluateGpuEligibility` で `image-external-resource`（degraded）。
  - 同じ断片を `renderProject`（`planOnly`・`--engine gpu`）に通すと拒否されず `engine: gpu` まで進む
    （= eligibility の入力が `embedFragmentAssets` の出力になっている）。
  - overlay の実ファイルは相対 `src` のまま書き換わらない。

### render-cut の既存失敗 4 件（本変更と無関係・直さない）

| テスト | 症状 | 判断 |
|---|---|---|
| `captions-textstyle-v1.test.mjs`「eight v1 fixtures compare …」 | `page.evaluate: TypeError: Cannot read properties of undefined (reading 'bake')`（埋め込み page-runtime の caption 経路） | `page-runtime.js` / Playwright 側。本変更は page-runtime を触っていない |
| `captions.test.mjs` | `MODULE_NOT_FOUND: ../../../apps/shell/extensions/akari-transcript/lib/common/daihon-row-model.js` | この checkout に shell 拡張の実体が無い。import 時点で失敗し、本変更のコードに到達しない |
| `glass-runtime.test.mjs`「glass-free 2D and 3D …」 | `renderOverlaySheet` の byte hash 不一致（actual `a8cca064…` / expected `d0d180fb…`） | `rasterize.mjs` のスナップショット。`fragment-assets.mjs` も `rasterize.mjs` も diff なし |
| `vgpu-sheet.test.mjs`「sheet injects vgpu …」 | 同上（actual `2d6eae2f…` / expected `6a45b39c…`） | 同上 |

基準線の確認: `567dbf132` を別の `git worktree` に取り出し、この 4 ファイルだけを実行したところ
**14 tests / 10 pass / 4 fail** で、失敗内容も本ツリーと同一だった（`a8cca064…` / `2d6eae2f…` の actual hash、
`daihon-row-model.js` の `MODULE_NOT_FOUND`、caption page-runtime の `bake` TypeError）。基準線の worktree は
確認後に削除した。

### `npm run test:unit` の既存失敗（本変更と無関係・直さない）

失敗パッケージは **`packages/asset-resolver`（249/252）・`packages/akari-launcher`（696/710）・
`packages/akari-vibe`（34/35）・`scripts/test`（78/113）・`scripts/release/test`（50/51）** の 5 つ。
`akari-launcher` / `scripts/release/test` の失敗は実行環境の `GIT_CONFIG_COUNT` 不整合
（`error: missing config key GIT_CONFIG_KEY_0`）で git を起動できないことに由来する。他の 3 つも
gpu-export / render-cut の変更ファイルを通らない。契約の境界外なので修正していない。

## 5. 実機（Electron 39.8.7・load gate 24 / 10 分・env なし）

fixture は内部 lab の `scripts/` と `project/` を `fixture-work/` にコピーし、`build-project.mjs`（lavfi のみ）で
作り直した。`prepare-7parts.mjs` で NO-GO の 3 部品（canvas-2d / canvas-webgl / css3d-backface）を外し、
css3d の inline style を同じ宣言の CSS 規則へ移した（inline の奥行き変形は既存ガードで degraded になるため）。
各走の前に fixture を作り直し、`edit.json` の SHA-256 を `feff1a14…` に揃えた。

| 走行 | `--engine` | adopted | `gpu_forced` | degraded | 所要 | load（1 分・実行前） | 出力 SHA-256 |
|---|---|---|---|---:|---:|---:|---|
| OSR（r1 第 2 回・既存） | `osr`（`--encoder x264`） | osr | false | 0 | 未記録 | 未記録 | `3ef6f8e6…` |
| OSR（r2 再走） | `osr`（`--encoder x264`） | osr | false | 0 | 26s | 3.886 | `3ef6f8e6…` |
| auto-1（r1 実装で再走） | `auto` | **gpu** | false | **0** | 14s | 3.004 | `c58cbd3e…` |
| auto-2（r1 実装で再走） | `auto` | **gpu** | false | **0** | 15s | 3.178 | `c58cbd3e…` |
| auto-r2（r2 実装・1 走） | `auto` | **gpu** | false | **0** | 14s | 6.551 | `c58cbd3e…` |

- すべて `caffeinate -i` で包み、Electron は同時 1 つ。load の整数部はすべて 24 未満で gate を満たした。
- 3 走（OSR / auto-1 / auto-2）と r2 の再走の receipt は、`inputs["edit.json"].sha256` がすべて
  `feff1a14c8c1c8ea04fb2126ca22dd60e6a9a21f0eb0c029d1b4dc7850184637` で一致した。
- auto の receipt は `provenance.engine: "gpu"`、`provenance.engine_requested: "auto"`、
  `provenance.rasterizer.planned/adopted: "gpu"`、`gpu_forced` なし、`summary.degraded: 0`。
- r2 の auto 1 走は r1 の `outputs/auto-1.mp4` と **SHA-256 が完全一致**した（MAD を出し直す必要はない）。
- OSR の r2 再走も既存 OSR と SHA-256 が一致した。r1 第 2 回の OSR は所要・load の記録が無かったため、
  r2 で同じ入力・同じエンコーダ（x264）で再走して数値を埋めた。
- `AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は設定していない
  （r1 で `AKARI_OSR_ELECTRON` を素の Electron に向けると tier 1 で待ち続けたため、最終走行では env なし）。
- `--out` は project root 基準の `exports/<name>.mp4` を渡し、完了後に `fixture-work/outputs/<name>.mp4` へ
  コピーした（project 外を直接指定すると final verify が拒否するため）。

## 6. 13 コマ全画面 MAD（OSR 対 auto-1・符号化込み）

`compare.json` の `comparison.frames`（frame / time / MAD / max channel diff / over-8%）。

| frame | time (s) | MAD | max diff | over 8% |
|---:|---:|---:|---:|---:|
| 0 | 0.000 | 1.175716 | 163 | 3.643438 |
| 30 | 1.000 | 1.380830 | 151 | 4.337272 |
| 60 | 2.000 | 1.597975 | 163 | 4.828189 |
| 90 | 3.000 | 1.675257 | 170 | 5.022730 |
| 120 | 4.000 | 1.574665 | 172 | 4.724891 |
| 150 | 5.000 | 1.616260 | 153 | 4.989680 |
| 180 | 6.000 | 1.622741 | 168 | 4.789706 |
| 210 | 7.000 | 1.662197 | 162 | 4.958639 |
| 240 | 8.000 | 1.566114 | 170 | 4.794335 |
| 270 | 9.000 | 1.568806 | 150 | 4.883070 |
| 300 | 10.000 | 1.463097 | 169 | 4.210825 |
| 330 | 11.000 | 1.357657 | 162 | 4.179929 |
| 359 | 11.967 | 1.313626 | 157 | 3.998521 |

- **max MAD 1.675257 / mean 1.505765 / 閾値 2.0 → pass**。
- 差分 PNG は `diffs/` に 6 枚だけ（差分 3 枚 + OSR/auto 並置 3 枚）。すべて 100 KB 以下
  （46,832 / 63,366 / 75,412 / 92,309 / 92,921 / 99,565 bytes）。`frames/` と `fixture-work/` は `.gitignore` 済み。

## 7. SHA-256 と ffprobe

| 出力 | SHA-256 | ffprobe |
|---|---|---|
| `outputs/osr.mp4` / `outputs/osr-r2.mp4` | `3ef6f8e6cbca10b1776552dd0714262585a5c69ac56b0d0b72be6ebf3daf6f15` | 1920x1080・30fps・h264 High・yuv420p・360 frames・12s・aac |
| `outputs/auto-1.mp4` / `auto-2.mp4` / `auto-r2.mp4` | `c58cbd3edc7c0c16dbc9197a356e34b1c633ede80f6ec723a7bf715992d7c950` | 同上 |

- `compare.json` は `fixture-work/outputs/{osr,auto-1,auto-2}.mp4` を指す。
- `runs.auto2ShaMatch: true`。r2 の `auto-r2` も同じ SHA であることを別途 `shasum -a 256` で確認した。
- 比較スクリプトは `scripts/compare.mjs`。`diffs/` を毎回作り直し、古い PNG を残さない。

## 8. 未測・対象外

- `src` を持つ iframe（project 相対・`file:///`・`http(s)://`）、`<object>`、`<embed>` は `degraded` のまま。
- `file:///` の絶対パス資源と `http(s)://` の外部資源は `external` のまま（書き出しでネットワークを引かない）。
- `<iframe src>` の `srcdoc` 変換、`<link rel="stylesheet">` のインライン化、`<script src>` の取り込みは
  この票では行わない（r2 で明示的に対象外）。
- `video` / `script-runtime` / `self-driving-clock` / `css-3d-backface-hidden` は従来どおり fail-closed。
- iframe-srcdoc と three / 字幕 / CSS 3D の同居は Station 0 の実測と本 fixture の 1 条件のみ。world / glass /
  vgpu との組み合わせは未測。

## 9. 契約逸脱・注意

- r1 は接続エラー（OpenCode Go の transport error）で中断し、成果が未コミットで残った。本レーンで
  再実行・再比較して数値を揃えた。r1 の auto 出力は fixture 作り直しで消えていたため、同じ r1 実装で
  再走して SHA が一致することを確認した（元の比較値 `c58cbd3e…` と一致）。
- r1 は外部資源の取り込みを新設モジュールで二重実装していた。r2 の指示で削除し、既存
  `embedFragmentAssets` に一本化した。**最終ツリーに `inline-local-resources.mjs` は存在しない。**
- `npm run test:unit` と `render-cut` の 4 件は既存失敗で、本変更のファイルを通らない。境界外なので直していない。
- r1 第 2 回の OSR 走行は所要秒・load の記録が無かった。r2 で OSR を再走して同じ SHA を確認し、
  数値を埋めた（表の「OSR（r2 再走）」）。
- 本ファイルと `receipts/*.json` にローカルの絶対パスは残していない。receipt は公開 worktree のパスを
  `<public>` / `<home>` に置換して保存した（raw は `logs/raw-receipts/`・gitignore 対象）。

## 10. 再現手順

```sh
cd <public>

# 単体テスト
node --test packages/gpu-export/test/*.test.mjs
node --test --test-concurrency=1 packages/render-cut/test/*.test.mjs

# fixture（内部 lab の scripts/ と project/ を fixture-work/ にコピー済み）
cd packages/gpu-export/evidence/2026-10-21-eligibility-relax
node fixture-work/scripts/build-project.mjs
node scripts/prepare-7parts.mjs

# OSR と auto（各走の前に build-project + prepare-7parts で作り直す）
cd <public>
caffeinate -i node packages/render-cut/bin/render-cut.mjs \
  packages/gpu-export/evidence/2026-10-21-eligibility-relax/fixture-work/project \
  --engine osr --encoder x264 --out exports/osr-r2.mp4
caffeinate -i node packages/render-cut/bin/render-cut.mjs \
  packages/gpu-export/evidence/2026-10-21-eligibility-relax/fixture-work/project \
  --engine auto --out exports/auto-r2.mp4

# 比較（fixture-work/outputs/ に 3 本を置いてから）
node packages/gpu-export/evidence/2026-10-21-eligibility-relax/scripts/compare.mjs
```
