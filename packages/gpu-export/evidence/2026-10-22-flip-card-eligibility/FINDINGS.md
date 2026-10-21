# 2026-10-22-flip-card-eligibility — 裏返しカード（B の形）を焼かずに DOM 層で描く（Station 2-c）

`backface-visibility` を使わず、表と裏を別要素にして 90 度の交差時刻で `visibility` を切り替える
書き方（B）を、8 条すべて満たすときだけ `dom` に落とした。実機（Electron 39.8.7）で A / B / C の
3 枚を `--engine auto --bake-cache off` に通し、`provenance.bake` が **A だけ**になること、
B / C が OSR と矩形 MAD ≤ 0.3・裏漏れ 0 で一致すること、GPU 2 走の mp4 が SHA 一致することを
確かめた。A（backface 指定あり）の判定は不変で、従来どおり焼く。

## 結論

| 部品 | 形 | 判定（② の eligibilityBeforeBake） | 矩形 MAD（13 コマ最大） | 裏漏れ | 焼き |
|---|---|---|---|---|---|
| A | 両面 `backface-visibility: hidden` | `degraded`（`css-3d-transform, css-3d-backface-hidden, animation-timing`） | 1.6742（auto mp4 復号）／0.5733（capture の可逆 bake） | 0 コマ | **する**（A だけ） |
| B | 90 度で `visibility` を切り替え | **`dom`**（`dom-layer-draw-element`・`flipCard: { cards: 1 }`） | **0.2088**（frame 40） | **0** | しない |
| C | `scaleX` 1 → 0 → −1（3D なし） | `dom`（`flipCard` なし） | **0.0445**（frame 70） | **0** | しない |

- **`provenance.bake` は A の 1 件だけ**（121 コマ・8,158,877 B・`d284a169…`）。B / C は
  `dom-layer-draw-element` で、焼いた後の degraded は **0**（`runtimeEligibility: dom 3`）。
  `engine: gpu`・`engine_requested: auto`・`verify: pass`・`gpu_forced` なし。
- **B は 13 コマすべて ≤ 0.3**。最大は 60 度（frame 40）の **0.2088** で、内部 lab の
  `lab/backface-authoring/FINDINGS.md`（0.2088）と小数 4 桁まで一致した。C は最大 0.0445
  （frame 70、lab は 105 度 = frame 70 の 0.0445）。面の判定は 13 コマ × 3 枚で OSR と一致し、
  0〜75 度の B / C に裏（緑）が透けたコマは 0。
- **GPU 2 走の mp4 は SHA-256 一致**（`3c09316e…680ddec`・211,717 B・`--bake-cache off` で 2 走）。
- **A は焼きのまま**で、値も 0-b / Station 5-c と同じ **1.6742**（auto mp4 を復号した比較）。
  capture（R4）側の A は bake の可逆 mov を GPU 合成するため 0.5733 で、これは h264 符号化
  ノイズを含まない値。判定・焼き対象は変えていない。
- stale は 0 コマ（OSR / GPU / bake のマーカー位置誤差は従来どおり。`compare.json` の `stale`）。

## 判定の置き場所と 8 条

- 新規 `packages/gpu-export/src/flip-card.mjs`（純関数・HTML / CSS の走査だけ・依存ゼロ）。
  `detectFlipCard(html)` が 8 条すべてを満たすときだけ `{ ok: true, cards }` を返す。
- `packages/overlay-runtime/runtimes.mjs` の `dom` エントリの `classify` が、条件
  `css-3d-transform` を持つ断片にだけ `detectFlipCard` を当て、ok のとき `flipCard: { cards: n }`
  を付ける（判定は 4-a の表側）。`eligibility.mjs` は 2 か所だけ: classify の `flipCard` を
  entry に写し、従来の「動く depth は degraded」の強制を `!flipCard` のときだけにする（1 行）。
- `backface-visibility` の判定（`hasBackfaceHiddenWithDepthTransform` / `css-3d-backface-hidden`）
  と A の経路は不変。B の形でも 8 条を 1 つ外せば従来の `degraded`（reason `css-3d-transform`）
  に戻ることをテストで固定した。
- `edit-lint` の予告も変わった: この fixture は `engine: gpu（ベイク 1 件: a）` で、B / C には
  degraded の warning が出ない。A の warning の直し方の文言（0-b）はそのまま。

8 条の実装（保守的・読めない書き方は ok にしない）:

1. overlay 内（CSS / inline style）に `backface-visibility` が 1 つも無い。
2. 動く depth transform は、1 つの wrapper の `rotateY` または `rotateX` の `0 → ±180 度` だけ。
   `@keyframes` の全ブロックが単一関数で、`translateZ` / `translate3d` / 多軸 / `matrix3d` は不可。
   複数の animated depth 要素・複数 animation・`infinite` / delay / reverse / steps は不可。
3. 表と裏が wrapper の**直接の子で 2 つだけ**、同じ矩形（`position: absolute` + 同じ `inset`、
   または同じ `top/left/width/height`）。裏は同じ軸の 180 度。面の入れ子要素は不可。
4. 各面の `visibility`（または `opacity`）が 1 回だけ離散に切り替わり、前後が
   front=visible→hidden / back=hidden→visible。hidden 区間を 49.5% 以上まで維持するか、
   `steps(1, end)` / `step-end` を持つこと。線形補間の `opacity` は不可。
5. 面の背景が不透明（hex 3/6、alpha 付き hex は `ff`、`rgb()` / `hsl()` の alpha 1）。
   画像・グラデーション・`mix-blend-mode` / `filter` / `backdrop-filter` は不可。
6. wrapper が `transform-style: preserve-3d`、`perspective` は親（1 段だけ）。wrapper 自身の
   `perspective`、祖先の `preserve-3d` / depth transform は不可。
7. `<script>` は `type="application/json"` だけ。`requestAnimationFrame` / `setTimeout` /
   `setInterval` / `Date.now` / `performance.now` が無い（`visibility` を script で変えない）。
8. 外部参照（`src` / `href` / `url()` が data: / # 以外）、`<video>` / `<audio>` / `<canvas>` /
   `<iframe>` / `<object>` / `<embed>`、wrapper 以外の depth transform / `preserve-3d` が無い。

**対象外（保守的に degraded のまま）**: WAAPI の `element.animate()`、`@media` / `@supports` など
`@keyframes` 以外の at-rule、`animation-name` + `animation-duration` の longhand 分割、
CSS 変数・`calc()` で書かれた角度、名前付き色の背景、疑似要素の中の 3D。実測で成立した B の形
（CSS keyframes + class + 直接の子 2 枚）だけを通す。

## fixture と走り

- fixture は内部 `lab/backface-authoring/project`（A / B / C の 3 枚 + 背景・1080p30・121 コマ）を
  `fixture-work/` にコピーし、`edit.json` を lab の `build-project.mjs` と同じ形に正規化した。
  `fixture-work/` は gitignore（再生成は下記）。
- R1 = `render-cut --engine osr --codec png`（基準）、R2 = `--engine auto --bake-cache off`、
  R3 = R2 をもう 1 走、R4 = R2 と同じ構成の capture 13 コマ（`preparePartBake` +
  `captureFramesWithGpu`・`bakeCache: "off"`）。Electron は各走の前に `pgrep` が空になるまで待ち、`caffeinate -i`・
  load gate（1 分 load 整数部 < 24）で包んだ。待ちはすべてフォアグラウンド。

| 走 | 内容 | 秒 | load（開始前） | 待ち |
|---|---|---:|---:|---:|
| R1 | OSR png（121 コマ） | 6.9 | 14.62 | 0 s |
| R2 | auto 1 走目（bake A 7,530 ms） | 18.3 | 14.01 | 0 s |
| R3 | auto 2 走目（bake A 7,685 ms） | 18.6 | 14.72 | 0 s |
| R4 | capture 13 コマ（bake A 8,057 ms・キャッシュ off） | 18.6 | 16.10 | 0 s |

- 環境: MacBookAir10,1 / Apple M1 / 16 GiB / Darwin 25.2.0 / Node v26.3.0 /
  Electron 39.8.7（Chromium 142.0.7444.265）/ ffmpeg 8.1.1。
- 生成物（`fixture-work/` / `gpu-raw/` / `bake-raw/` / `logs/`）は gitignore。`receipts/*.json` は
  絶対パスを `<public>` / `<evidence>` / `<home>` に置換済み（`scripts/sanitize-receipts.mjs`）。
- 差分 PNG は 2 枚（`diffs/b-frame-040.png` 5,646 B / `diffs/c-frame-070.png` 3,480 B・原寸
  480×300・4 倍強調）。B の最大コマと C の最大コマ。

## テスト

- `packages/gpu-export/test/flip-card.test.mjs`（12 本）: lab の B = ok / A = 不可、8 条それぞれの
  肯定・否定（2 軸・`translateZ`・90 度止まり・矩形違い・裏なし・入れ子・線形 opacity・steps の
  visibility / opacity・不透明背景・preserve-3d / perspective・script / 自走時計・video / 外部 URL /
  他の depth）。C（3D なし）は wrapper なし。
- `css-3d-eligibility.test.mjs` に B → `dom` + `flipCard`、A → `degraded`、2-b の静的ケース不変、
  8 条を外した B 形 → `degraded`（reason `css-3d-transform`）を追加。
- `force-eligibility.test.mjs` の fixture ベースラインに A / B の 2 行を追加（既存の期待値変更なし）。
- 実行結果: gpu-export 全体 **726 tests / 724 pass / 2 skipped / 0 fail**、`assert-zero-readback` OK、
  render-cut の `export-gate` / `part-bake` / `part-bake-cache` / `eligibility-embedded-assets`
  **22 pass**、edit-lint の `export-gate` / `engine-capabilities` **24 pass**、
  `check-distribution-import-closure` **OK（vendor 332 files / Resources 438 files）**、
  `check:docs-sync` drift なし。
- `flip-card.mjs` は `runtimes.mjs` から import されるため、配布閉包に 1 エントリ足した
  （`packages/akari-launcher/src/vendor-sources.mjs`）。`vendor-sources.mjs` 以外の
  `akari-launcher` は触っていない。

## 再現

```sh
# 公開 worktree（この evidence のリポジトリ）
npm install --ignore-scripts
node node_modules/electron/install.js     # ネットワークが無い場合は electron-v39.8.7-darwin-arm64.zip を
                                          # dist へ展開し、printf '%s' 'Electron.app/Contents/MacOS/Electron' > path.txt
node packages/gpu-export/evidence/2026-10-22-flip-card-eligibility/scripts/run.mjs \
  --lab /path/to/akari-video-internal-wt/2026-10-22-flip-card-eligibility/lab/backface-authoring
node packages/gpu-export/evidence/2026-10-22-flip-card-eligibility/scripts/compare.mjs
node packages/gpu-export/evidence/2026-10-22-flip-card-eligibility/scripts/sanitize-receipts.mjs
```

`run.mjs` は各走の前に `build-fixture.mjs` で fixture を作り直し、`edit-lint` が PASS しないと
走らない。`compare.mjs` は 13 コマの矩形 MAD・面・裏漏れ・stale・mp4 SHA を `compare.json` に、
差分 PNG を `diffs/` に出す。`/tmp` は使わない。
