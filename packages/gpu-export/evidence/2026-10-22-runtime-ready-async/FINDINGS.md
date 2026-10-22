# 2026-10-22-runtime-ready-async — 表の `ready` を実際に使う（Station 4-d）

部品ランタイム契約 v0 の `ready: "sync" | "async"` を、書き出しホスト（GPU の page-runtime）と
プレビュー（preview-server / Web UI）が同じ表から読んで守る。three を `"async"` にし、専用の
`waitForThreeReady` を汎用の `waitForRuntimeReady` 1 本へ置き換えた。出力は変えない
（sync のランタイム・mp4 SHA 不変）。テスト専用の `noopAsync` fixture で
「待たないと空・待てば描ける」を Electron で示す。

- 環境: macOS arm64 / Node 26.3.0 / Electron 39.8.7（Chromium 142.0.7444.265）/ ffmpeg 8.1.1
- 出力: 1920×1080 / 30fps / 12 秒 / 360 コマ
- Electron は同時 1・`pgrep` 待ち・1 分 load（整数部）< 24・`caffeinate -i`。
  `AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は設定していない。

## 結論（先に）

- **出力不変**: 11 部品を `--engine auto` で 1 走した mp4 の SHA-256 は
  `e491a5c0ff64ca5383d480696220c2a4a5c6aa92b59f804b3fcc84ea3b5bbddb`。同じ fixture・同じ機械で
  **変更前の base `43078ba2a` を別 worktree に取り出して走らせた値も同一**
  （`baseline-run.json`）。したがって本タスクの変更は 1 バイトも絵を変えていない。
- **5-d の receipt 値 `448b9aeb…` とは一致しない**。5-d（`2026-10-22-bake-quality-floor`）が走った
  時点の HEAD は `4221f688e` で、統合線の先端 `43078ba2a` との間に色の取り込み
  （`bcf5dba39` / `36836ba4a` / `3f59a0f0e`）が入っている。**base の時点で既に SHA が変わっており**、
  本タスクの差分ではない（base worktree の実測が上記 `e491a5…`）。5-d の `runs.json` の値は
  その時点の receipt として残す。
- **契約の証明**: `noopAsync`（`ready: "async"`・400 ms 後に ready・ready 後だけ箱を塗る）を
  Electron capture 1 コマで撮ると、async は箱が塗られ（`runtimeReady.noopAsync = 411 ms`）、
  同じ fixture を `ready: "sync"` に偽装すると 1 コマ目は空（不透明画素 0・`runtimeReady` 空）。
- **three は表の経路**: page-runtime の mount ループは `ready: "async"` の全 record を
  `inspect().status === "ready"` まで待つ。three の専用待ちは無い。待ち時間は run.json の
  `runtimeReady.three`（この走では sheet の `__akariReady` が先に待つため 0 ms）。
  error は即 throw（`threeError` の marker を維持）、未 ready は 30 秒で timeout。

## 証拠ファイル

| ファイル | 内容 |
|---|---|
| `run.json` | 11 部品 `--engine auto` の GPU run（絶対パスを `<public>` に置換）。`runtimeReady.three = 0` |
| `receipt.json` | 同じ走の render receipt（`artifacts[0].sha256 = e491a5…`・verify pass） |
| `baseline-run.json` | base `43078ba2a` を別 worktree で同じ fixture から走らせた run（絶対パスを `<baseline>`） |
| `noop-async-async.png` | async（待つ）: 320×180・#22d3ee で全面が塗られている（609 B） |
| `noop-async-sync.png` | sync 偽装（待たない）: 同じ fixture の 1 コマ目・黒のまま（247 B） |
| `fixture-work/` | 11 部品の実体（gitignore。5-d の fixture-work と同一の edit.json）。 |

## 実装

- `packages/overlay-runtime/runtimes.mjs`
  - `three.ready = "async"`。`runtimeTable()` に `browserGlobal`、`browserManifest()` に
    `ready` / `capabilities` を追加（ホストが同じ判断材料を読む）。
- `packages/gpu-export/src/page-runtime.js`
  - `waitForThreeReady` を `waitForRuntimeReady(entry, runtime, record)` へ汎用化。
    `loading` の間だけ poll（固定回数 rAF 待ちなし）、`error` は即 throw、既定 30 秒 /
    `AKARI_RUNTIME_READY_TIMEOUT_MS` で timeout。タイマーはテストから注入できる。
  - mount ループの後に、`ready: "async"` のランタイムだけ全 record を待つ。`sync` は待たない。
  - host フックを持たない宣言ランタイム（`runtimeParts`）の generic mount / frame / draw を追加。
  - run.json に `runtimeReady`（runtime id ごとの待ち ms）を情報として追加。
- `packages/gpu-export/src/page-builder.mjs`
  - `runtimeParts` の断片を overlay sheet へ載せ、旧来の sheet 側 ready 待ちを通らないよう宣言を
    抜いてスクリプトを頁へ直接差し込む（待ちは page-runtime の 1 か所）。
  - `AKARI_RUNTIME_READY_TIMEOUT_MS` が設定されたときだけ page config に上限を載せる
    （未設定時の page バイト列を変えない）。
- `packages/preview-server/public/app.js`
  - `/runtimes.json` の `ready: "async"` を読み、mount の後に `inspect().status === "ready"` を
    待ってから最初の `updateOverlays()` へ進む（30 秒で諦めて警告）。待ちが済んだ印は
    `data-akari-runtime-ready`（テスト・診断用で描画には使わない）。
- `packages/overlay-runtime/test-harness/fixtures/noop-async-*`
  - テスト専用の async ランタイムと、`ready` を差し替えて表へ足す `withNoopAsyncRuntime()`。

## テスト

| レーン | 結果 |
|---|---|
| `packages/gpu-export` `npm test` | **744 tests / 742 pass / 0 fail / 2 skip**（既存 skip 2） |
| 同 `assert-zero-readback.mjs` | PASS（読み戻し 0） |
| `runtime-ready.test.mjs`（新規） | async 待ち / error / timeout / sync は待たない / three だけ async |
| `runtime-ready-electron.test.mjs`（新規） | async = 塗られている・sync 偽装 = 空（Electron 39） |
| `runtime-table.test.mjs` | descriptor の `ready` / `browserGlobal` / `browserManifest` / noopAsync の runtimeParts |
| `packages/overlay-runtime` `npm test` | 507 tests / 502 pass / **4 fail（既知）** / 1 skip。失敗は環境依存の browser / glass 4 件で Station 5 と同じ基準線 |
| `packages/preview-server` `npm test` | 436 tests / 432 pass / **3 fail** / 1 skip。1 件は既知の watch targets、ほかは browser の timeout（単独再走では 3D refresh は pass） |
| `packages/osr-export` `npm test` | **280 pass / 0 fail** |
| `packages/render-cut` `npm test` | 913 tests / 907 pass / **5 fail（既知）** / 1 skip（eight v1 / captions / glass / bundled ffmpeg / vgpu sheet） |
| `check-frame-engine-drift.mjs` / `check-preview-server-drift.mjs` | どちらも current |
| `check:cross-package-imports` / `check-distribution-import-closure` | OK |
| `check:docs-sync` / `lint:i18n` | OK |

## 再現

```sh
# 11 部品（5-d と同じ fixture-work を使う。無ければ 5-d の build-fixture で作る）
P=packages/gpu-export/evidence/2026-10-22-runtime-ready-async/fixture-work
node packages/edit-lint/bin/edit-lint.mjs "$P"
caffeinate -i node packages/render-cut/bin/render-cut.mjs "$P" --engine auto --out "$P/exports/auto-1.mp4"
shasum -a 256 "$P/exports/auto-1.mp4"   # e491a5c0…（base 43078ba2a も同じ）

# noop-async の 1 コマ（async / sync 偽装）。fixture と Electron main はテストが用意する。
node --import scripts/ci/default-test-language.mjs --test packages/gpu-export/test/runtime-ready-electron.test.mjs
```

## 逸脱・注意

1. **5-d の mp4 SHA とは一致しない**（上記）。base 同士の A/B で出力不変を示した。5-d receipt は
   当時の HEAD の記録として保持する。
2. `runtimeParts` の generic 経路は「host フックを持たない宣言ランタイム」用の最小実装。
   テスト用 noopAsync は mount 時に canvas を作る。canvas を ready 後にしか作らないランタイムは
   この経路では扱わない（必要になったら wait 後に sprite を解決する）。
3. preview-server の watch targets 1 件は base `43078ba2a` でも同じく落ちる（本タスク外）。
4. Electron の実機走は 1 本ずつ。テストの `runtime-ready-electron` も `pgrep` 待ちで直列化している。
