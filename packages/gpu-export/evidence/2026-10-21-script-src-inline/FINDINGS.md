# FINDINGS — 相対 `<script src>` を `dom-isolated` に通す（2026-10-21 Station 3-b）

## 何を測ったか

`packages/gpu-export/test/fixtures/virtual-clock/` に `clock-script-src` を 1 断片足した。
断片は `<script src="lib/clock-script-src.js"></script>` だけで、本文は
`overlays/lib/clock-script-src.js` に置いた。本文は OSR 用の仮想時計シムと、`clock-raf` と
同じ rAF の箱（`#box`）を含む。`make-project.mjs` の時間窓を +1 秒し、10 秒 = 300 コマにした。

- `--engine auto` を 2 走（`auto-1` / `auto-2`）、`--engine osr` を 1 走（`osr-1`）。
- パリティは符号化差を除く可逆コマで測った。GPU は capture PNG（`frame-<n>.png`）、
  OSR は `--codec png`（`frame-<n+1>.png`）。全 300 コマを同じ昇順で進めてから、
  各断片 13 コマの部品矩形 MAD を比較した。
- 差分 PNG は行ストライドを幅で作り、書き戻して byte 一致を assert した（6 枚以内・各 100 KB 以下）。

## 結果

| 部品 | 新規 max MAD | Station 3 の max MAD |
|---|---:|---:|
| clock-raf | 0.000202 | 0.000202 |
| clock-timeout | 0 | 0 |
| clock-datenow | 0 | 0 |
| script-dom-rewrite | 0 | 0 |
| canvas-2d | 0 | 0 |
| canvas-webgl | 0 | 0 |
| three-scene | 0 | 0 |
| clock-css-mix | 0.055793 | 0.055793 |
| **clock-script-src** | **0.000075** | — |

- 全体の部品矩形 max MAD = **0.055793**（受け入れ閾値 0.1、PASS）。
- 既存 8 断片の値は Station 3 と 1 桁まで一致し、変わっていない。
- `auto-1` / `auto-2` は同じ SHA-256（`twoRunPixelsMatch: true`）。
- `auto-1` receipt: `engine: gpu`、`degraded: 0`、`domLayer.isolated.count: 8`、
  `seeks: 300`、`rewinds: 0`、`errors: []`、`inlinedScripts: { count: 1, bytes: 13412 }`。
- `osr-1` receipt: `engine: osr`。`clock-script-src` の窓（270〜299 コマ）でも
  OSR と GPU の箱の位置・回転・文字が一致した（`diffs/frame-284-clock-script-src-osr-vs-gpu.png`）。
- load gate: 開始時 1 分 load = 5.375 / 7.427 / 7.521 / 6.759（すべて整数部 < 24）。
  実行は `caffeinate -i`、Electron 同時 1。

## 分かったこと（契約の前提とのずれ）

1. **OSR の static server は project 相対の script を配らない。**
   契約は「OSR は static server が相対 src を配るので今のままで正しい」としていたが、
   `packages/osr-export/src/static-server.mjs` が返すのは `/page.html`、`/overlay-sheet.html`、
   字幕フォント、`/media/` だけである。`overlays/lib/clock-script-src.js` は 404 になり、
   OSR だけ箱が出なかった（実測: `clock-script-src` の MAD 123.099157）。
   OSR とプレビューが共有する `renderOverlaySheet`（`packages/render-cut/src/rasterize.mjs`）でも
   `embedFragmentAssets` の直後に同じ `inlineFragmentScripts` を通し、同じ本文を描くようにした。
   この変更で `clock-script-src` の MAD は 0.000075 になった。
2. **未宣言資源ガードが相対 `<script src>` を拒否していた。**
   `packages/render-cut/src/render-inputs.mjs` の `assertNoUndeclaredHtmlAssets` は
   `src=…` を未宣言資源として扱うため、`renderProject` が `collectRenderInputs` より前に
   拒否していた。project 内の相対 classic script だけを通す判定を足した。実際の root 内・
   実在・8 MiB 以下の検証は `inlineFragmentScripts` が行い、取り込めないものは src のまま
   残って eligibility が degraded にする。
3. **符号化済み mp4 同士の参考値は取らなかった。**
   300 コマから 124 コマを選ぶ ffmpeg の `select` 式が式パーサの上限を超えた
   （`Cannot allocate memory`）。受け入れ判定は可逆コマの矩形 MAD だけを使っている。

## 証拠

- `compare.json` — 走の SHA、receipt の抜粋、全サンプルコマの部品矩形 MAD、差分 PNG の一覧。
- `receipts/auto-1.json` / `auto-2.json` / `osr-1.json` — render-cut の receipt。
- `diffs/` — 差分 3 枚（MAD の大きい `clock-css-mix`）と OSR/GPU の並置 3 枚。
- `scripts/run-experiment.mjs` — 再現用。`fixture-work/` は生成物なので gitignore。
