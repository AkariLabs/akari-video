# Electron 45.0.0 への版上げ評価（2026-10-22・Station 9）

タスク: `2026-10-22-electron-45-eval`。**製品コードは変えずに**、Electron **45.0.0**（Chromium 156）で
テスト一式と実機（11 部品 fixture・lab の 27 ケース）を回し、「どこが壊れるか」「版上げに何を変えるか」
「`<video>` を焼かずに済むか」を一覧にした。39.8.7 の基準線は**同じ SHA（`faf8fdc9e`）を同じ手順で回して**
取った（Station 5-c の FINDINGS の数字を写していない）。

- 39 の実装: 主 worktree の `node_modules/electron`（39.8.7・dist 同梱）
- 45 の実装: `fixture-work/wt-45`（**同じ SHA の `git worktree`**・`node_modules/electron` だけ 45.0.0）。
  45.0.0 は `fixture-work/electron-45/` に `npm install --ignore-scripts electron@45.0.0` +
  公式 zip（`electron-v45.0.0-darwin-arm64.zip`・`ditto -xk`）で展開した。`AKARI_OSR_ELECTRON` /
  `AKARI_FORCE_GPU` / `ELECTRON_OVERRIDE_DIST_PATH` は使っていない。

## 結論（先に）

- 回したテストは **2,144 件**（gpu-export 700・osr-export 280・render-cut 3 ファイル 21・frame-engine 709・preview-server 434）。
  **45 で新たに落ちたのは gpu-export の 2 件**。うち **1 件だけが版の差（39 固定の期待値）**
  （プローブ receipt が `video: true` / `requestPaint: true` を返すため）で、**もう 1 件は 45 と無関係**
  （wt-45 のパスに `packages/` が含まれることによる `--akari-main` の相対パス assert。electron 39 に
  差し替えた同じ worktree でも落ちる）。preview-server は fail 件数こそ 3 のまま変わらないが**顔ぶれが 1 件交代**しており、
  45 の走だけ落ちた 1 件は**並列時のタイムアウト（同じ版の単独実行で PASS）**。
  つまり **製品の不具合として 45 を止めるテストは 0 件**。
- 逆に **45 で通るようになったもの**: 39 で壊れていたベイクの色 mp4（yuv444p）の復号（render-cut の
  part-bake テスト）、frame-engine の `test:seek`。
- **実機: `provenance.bake` から video-part は消えない**（45 でも焼かれる）。理由は版ではなく
  **製品の eligibility が `capabilities.video` を見ていない**こと（能力で緩和しているのは `backfaceHidden` だけ）。
  `<video>` は `media-element` が DOM 層の条件集合に入っていないので、版に関係なく degraded = 焼き対象。
  しかも 45 で実際に DOM 層へ回すと **`<video>` のコマが進まない（t≈0 で固定）**。矩形 MAD は
  **焼いた構成 0.4091**（≤0.3 に届かない）/ **DOM 層直描き 119.8389**。→ **45 に上げても video は焼きのままが正しい。**
- **45 の実害（新規）: DOM 層が `<canvas>` の中身を拾わなくなり、`dom-isolated` の canvas 部品
  （canvas-2d / canvas-webgl）と `three` 部品（three-scene）が崩れる。** lab 27 ケースでは
  canvas 系 **5/5 が same → broken**（39/43 は same）。製品の capture でも canvas-2d の矩形 MAD が
  **0.0002（39）→ 120.12（45）**。`--disable-frame-rate-limit` を外しても、`content="drawable"` に
  切り替えても直らない（切り分けは `coverage/` の variants）。**この 1 件が版上げの実質的な障害。**
- その他の lab 差: **sync-layout の stale は 45 で再現**（43 と同じ broken・製品は `requestPaint` が
  あるので raf2-paint-event を選ぶ = 実害なし）、**root 背景消失は 45 では出ない**（43 だけ broken）、
  **video は 39 「描けない」→ 45 「描けるが色差 0.441」**（lab の video-seek）。
- **shell は 45 に上げられない（対応版が無い）**。`@theia/electron@1.73.1` の peer は `electron: "39.8.7"` 固め。
  Theia の最新でも 1.77.0-next.66 が **44.4.5**、1.76.0 が 42.8.1 で、**45 を peer に入れた Theia は無い**。
  さらに ABI が 140 → 150 になるので native モジュールの再ビルドが要る。
- **推奨**: **条件付きで上げる**（DOM 層の canvas 復帰と `@theia/electron` の peer 対応が揃うまで上げない。揃わないと
  45 で書き出しの画質が落ちる。今の 39 のままでも `yuv444p` の復号が落ちるので、先に 39/43 側の不具合を直すほうが効く）。

## 受け入れ条件の照合

| 条件 | 結果 |
|---|---|
| 45 で新たに落ちるテストの一覧と原因分類 | **2 件 / 2,144 件**。§1 の表（版差 1 件・実行パス 1 件・負荷の揺れ 1 件は別枠）。45 が原因で落ちる**製品の不具合**は 0 件 |
| 45 で `provenance.bake` に video-part が無いこと（あれば理由） | **有る**（R2–R6 の全走）。理由は §2「video-part がある理由」（eligibility が `capabilities.video` を見ておらず `media-element` は DOM 層の条件集合外。しかも DOM 層の video はコマが進まない） |
| video-part の矩形 MAD | 焼いた構成 **0.4091**（≤0.3 は満たさない。5-c と同じ色 mp4 の床）/ DOM 層直描き **119.8389** |
| backface は焼かれたまま | **焼かれた**（`css3d-backface`・`backfaceHidden: false`・矩形 MAD 0.9061） |
| 2 走 SHA 一致 | **一致**（R2/R3/R5/R6 の 4 走が同一 `f82c8b46…`） |
| coverage 27 ケースの 39 / 43 / 45 の表 | §3（`coverage/table-39-43-45.md`） |
| shell の変更箇所一覧と Theia 対応版の有無 | §4（対応版は **無い**。1.77.0-next.66 でも 44.4.5） |
| `git status --short` が evidence 以外空・`package-lock.json` に diff なし | コミット前に確認して空にした（evidence ディレクトリのみ追加） |

## 1. テスト（39 と 45・同じ SHA）

| スイート | 39.8.7 | 45.0.0 | 差 |
|---|---|---|---|
| gpu-export `npm test`（Electron 3 本を含む全体） | 698 pass / 0 fail / 2 skip（700） | 696 pass / **2 fail** / 2 skip（700） | 2 件（下記・1 件は 45 原因ではない） |
| gpu-export `assert-zero-readback` | exit 0 | exit 0 | なし |
| osr-export `npm test` | 280 pass / 0 fail | 280 pass / 0 fail | なし |
| render-cut（part-bake / part-bake-cache / export-gate） | 20 pass / **1 fail** | **21 pass / 0 fail** | 45 で解消 |
| frame-engine `build + test:unit + test:seek + test:golden` | 705 pass / 0 fail / 4 skip、exit 1（`test:seek` が落ちる） | 705 pass / 0 fail / 4 skip、exit 1（`test:seek` は通り `test:golden` が落ちる） | 中身が入れ替わり（両方とも golden は落ちる） |
| preview-server `npm test` | 429 pass / 3 fail / 2 skip（434） | 430 pass / 3 fail / 1 skip（434） | fail の顔ぶれが 1 件交代・skip が 1 件減（下記・負荷の揺れ） |

一次データ: `tests.json`（スイートごとの exit・pass/fail/skip・落ちたテスト名）、`logs-summary.json`
（対照・切り分けの走の ✔/✖ と失敗の signature・集計・末尾。全文のログは `logs/` にありこのリポには入れない）。

### 45 で新たに落ちたテストと分類

| テスト | 原因の分類 | 根拠 |
|---|---|---|
| gpu-export: `Electron 39 probe receipt reports the DOM layer capabilities and keeps the default path clean` | **API/能力差（期待値が 39 固定）** | `test/dom-capability-electron.test.mjs` が `video: false` / `requestPaint: false` / `settlePolicy: "sync-layout"` を直書き。45 の実測は `video: true` / `requestPaint: true` / `raf2-paint-event`（Station 6 と同じ）。wt-45 のパスで electron **39** に差し替えると PASS（`logs/control-wt45-with-electron39.log`）→ 版差。diff PNG は不要（能力値の差）。 |
| gpu-export: `tier 1 GPU arguments carry --akari-main before --render` | **環境（実行パス）・45 と無関係** | `osr-export/src/runner.mjs` の `packageRelativeMain` が最初の `packages/` を拾うため、`…/evidence/…/fixture-work/wt-45/packages/gpu-export/src/electron-main.mjs` になる。electron 39 に差し替えた同じ wt-45 でも同じ assert で落ちる。 |
| preview-server: `3D fragment and referenced assets notify changed paths; preview retries and shows errors only when enabled` | **タイムアウト（負荷）** | 45 の全体走（並列・load 23.9）で 404 と 20 秒待ち。同じ 45 で単独実行は 9.4 秒で PASS（`logs/45-rerun-preview-3d-refresh.log`）、39 も単独で PASS（`logs/39-rerun-preview-3d-refresh.log`）。 |

45 で**落ちなくなったもの**: render-cut の `--engine auto bakes the degraded overlay, then hits the cache on the
second run`（39 は `decoder error: Unsupported configuration` で落ちる＝yuv444p の色 mp4 を 39 の WebCodecs が
復号できない。45 では通る）、frame-engine の `test:seek`（39 は `VideoDecoder.close` の `InvalidStateError`）。

### 39 と 45 の両方で落ちるもの（基準線・45 のせいではない）

- frame-engine `test:golden` — `DecoderExecutionError: decoder error: Decoding error`。39 で golden を単独実行しても
  **同じ**（`logs/39-frame-engine-golden-alone.log`）。39 の全体走では `test:seek` が先に落ちて golden まで届かない。
  → **期待値は更新していない**（契約どおり）。この失敗の差分は画素の比較に届かない（`results.json` が `pass:false` のみ）。
- render-cut の 3 ファイル以外（eight v1 / captions / glass-runtime / layer-audio / vgpu-sheet 等）は本票の対象外で回していない。
- preview-server の `Web UI and render-cut agree for placed and spoken captions in both routes`（30 秒タイムアウト）、
  `watch targets contain the fragment and declared 3D assets only`（watch 対象に `overlays/assets/...` が重複）は 39/45 とも失敗。

## 2. 実機（11 部品 fixture・Station 5-b/5-c と同じ lab `gpu-coresidence` + video-part）

走の一覧（`runs.json`・`receipts/R*.json`・`compare.json`）:

| 走 | 内容 | 版 | exit | 秒 | engine | `provenance.bake` の id |
|---|---|---|---:|---:|---|---|
| R1 | `--engine osr --codec png`（比較の基準・360 コマ） | 39.8.7 | 0 | 28.9 | osr | — |
| R2 | `--engine auto --bake-cache off`（能力キャッシュ **cold**・1 走目） | 45.0.0 | 0 | 255.7 | gpu | css3d-static, css3d-nested, css3d-backface, **video-part** |
| R3 | 同（**warm**・2 走目） | 45.0.0 | 0 | 408.8 | gpu | 同 4 件（video-part は焼かれたまま） |
| R5 | 同（warm・3 走目） | 45.0.0 | 0 | 234.2 | gpu | 同 4 件 |
| R6 | `--engine auto --force --bake-cache off`（CLI の `--force` が効くかの確認） | 45.0.0 | 0 | 175.2 | gpu | 同 4 件（**`--force` では焼きが外れない**） |
| R4 | capture 13 コマ（R3 と同じ判定） | 45.0.0 | 0 | 174.1 | — | — |
| R7 | capture 13 コマ（**capture API の `force`** で degraded を DOM 層へ） | 45.0.0 | 0 | 6.5 | — | 0 件（`no degraded overlays`） |

- **`gpu.domLayer.capabilities`（45 の製品経路）**: `drawElementImage: true` / `layoutAttribute: "layoutsubtree"` /
  `backfaceHidden: false` / **`video: true`** / **`requestPaint: true`** / `settlePolicy: "raf2-paint-event"` /
  `chromium: "156.0.8078.48"` / `electron: "45.0.0"`（probe 0.47–0.60 秒）。Station 6 の 45 の実測と一致。
- **mp4 の決定論**: R2 / R3 / R5 / R6 の 4 走が **バイト一致**（`f82c8b46…e9ddd5be9`・10,115,108 B）。
  2 走（R3/R5）はもちろん一致。
- **`provenance.bake` に video-part がある理由（版ではなく実装）**: `eligibility.mjs` が能力で緩和するのは
  `backfaceHidden` だけ（`resolvedCapabilities?.backfaceHidden === true && names.includes("css-3d-backface-hidden")`）。
  `media-element` は `packages/overlay-runtime/runtimes.mjs` の `DOM_LAYER_CONDITIONS` に入っておらず、
  `capabilities.video` を見る箇所は製品に 1 つも無い。能力キャッシュが warm（`video: true`）でも
  R3/R5 の `eligibilityBeforeBake` は `video-part: degraded (media-element)` のまま。
- **backface は従来どおり焼かれたまま**（R2–R6 の `bake` に `css3d-backface`）。0 度で裏面が出るのは
  39 / 43 / 45 共通（Station 6）で、45 でも `backfaceHidden: false`。

### 矩形 MAD（13 コマ 0,30,…,330,359・R1 の 39 OSR 可逆 PNG が基準・`compare.json`）

| 部品 | 焼いた構成（R4・45） | DOM 層直描き（R7・45） | 39 の同じ構成（対照） |
|---|---:|---:|---:|
| three-scene | **36.383** | **36.383** | 0 |
| css3d-static | 0.7510 | 0.1255 | 0.1255 |
| css3d-nested | 0.8772 | 0.2224 | 0.2224 |
| css3d-backface | 0.9061 | 66.6563 | 66.6563 |
| iframe-srcdoc | 0.0001 | 0.0001 | 0.0001 |
| canvas-2d | **120.1166** | **120.1166** | **0.0002** |
| canvas-webgl | **93.0342** | **93.0342** | **0.0001** |
| inlined-assets | 0 | 0 | 0 |
| static-sprite | 0.0012 | 0.0012 | 0.0012 |
| video-part | **0.4091** | **119.8389** | 141.2706（39 の DOM 層は video を描かない） |
| css-anim-sweep | 0 | 0 | 0 |

- 「39 の同じ構成」は **R7 と同じ `--force`（焼かずに DOM 層）を 39 で撮った対照**（`scripts/gate-and-run.mjs` +
  `capture-baked-frames.mjs --force`）。39 はベイクの色 mp4（yuv444p）を復号できないため、**焼いた構成を 39 で
  撮る対照は作れない**（`logs/control-capture-39.log` が `Unsupported configuration` で落ちる）。
- **canvas 部品と three-scene が 45 で崩れる**（背景色の面が丸ごと別色になる。`diffs/` の
  `bake-canvas-2d-frame-060.png`）。39 の同じ構成は 0.0002 / 0.0001 / 0 で一致していたので、**版の差**。
  lab の canvas 5 ケースも同じ結論（§3）。
- **video-part**: 焼いた構成は 5-c と同じ 0.4091（色 mp4 の床）。**DOM 層直描きは 119.8389**。内訳を追うと、
  帯が画面外のコマは色差 2.98 で一致（`(14,25,49)` 対 `(15,23,43)`）だが、**帯が見えるべきコマ（150/180/210/240）
  で 45 の DOM 層に帯が無い** → `<video>` のコマが進んでいない（t≈0 で固定）。よって「video が描ける」は
  Station 6 / lab の 1 コマ判定の話で、**タイムラインの再生はまだ正しくない**。
- センチネルは両構成とも 13 コマ × 11 部品で失敗 0。スイープ帯の位置ずれ（stale）は両構成とも 0 コマ・誤差 0 px。
- 差分 PNG 6 枚（`diffs/`・原寸クロップ・行ストライド = 幅・読み戻し一致・最大 15,698 B）:
  `bake-canvas-2d-frame-060.png` / `bake-css3d-backface-frame-060.png` / `bake-video-part-frame-060.png` /
  `dom-css3d-backface-frame-060.png` / `dom-video-part-frame-060.png` / `dom39-canvas-2d-frame-060.png`。

### 走の所要（45）

- R2（cold・bake 4 件）255.7 秒、R3（warm）408.8 秒（他レーンの負荷で gate 待ちが長く、走の所要が伸びた）、
  R5 234.2 秒。要するに 45 でも bake を含むと 1 走 4 分前後（39 の Station 5-c 実測 239.6 秒と同水準）。
  bake の内訳（R2 receipt・合計 76.1 s）: css3d-static 18.7 s / css3d-nested 16.1 s / css3d-backface 16.1 s / video-part 25.2 s。
  R3 の bake も同じ 4 件で mov の SHA-256 が一致した（`df634618ad4b` / `fc757edfb52e` / `06f83c3596fc` / `1d2d835b0048`）。

## 3. coverage（lab `osr-exit-coverage` の 27 ケース・39 / 43 / 45）

一次データ: `coverage/results-electron-45.json`（45 の今回の実測）・`coverage/table-39-43-45.json` / `.md`
（39 / 43 は lab の既存 `results-electron-{39,43}.json`）。判定は lab の規則（same / degraded / broken / crash）。

| 判定 | 39.8.7 | 43.1.1 | 45.0.0 |
|---|---|---|---|
| same | 23 | 20 | 17 |
| degraded | 3 | 4 | 4 |
| broken | 1 | 3 | **6** |

**45 で変わったケース（39 → 45）:**

| ケース | 39 | 45 | 解釈 |
|---|---|---|---|
| canvas-2d-static | same（0.041） | **broken（MAD 7.792・領域差 93.5%）** | canvas の子を drawElementImage が拾わない |
| canvas-webgl-static | same（0.041） | **broken（16.083・97.0%）** | 同上 |
| canvas-webgl-static-nopreserve | same（0.041） | **broken（16.083・97.0%）** | 同上（preserveDrawingBuffer 無しでも同じ） |
| canvas-2d-raf-virtual | same（0.041） | **broken（7.258・93.5%）** | 同上（仮想時計の rAF 駆動でも同じ） |
| canvas-webgl-raf-virtual | same（0.041） | **broken（16.244・97.0%）** | 同上 |
| settle-sync-layout-stale | same | **broken（8.721・99.2%）** | 43 と同じ stale。製品は `requestPaint` があるので `raf2-paint-event` を選び実害なし（`settle-raf2-control` は 45 でも same） |
| video-seek | broken（22.279・95.6%） | **degraded（0.441・13.5%）** | **描けるようになった**（色変換差のみ） |

45 で**変わらなかった**もの: css3d-static / preserve3d-nested / backface-flip-back / backface-flip-partial（いずれも same。
**43 だけ出た root 背景消失は 45 では出ない**）、css3d-keyframes-seek（degraded 0.149）、video-seek-drawimage（degraded 1.621）、
iframe / clock（仮想時計）/ script-dom-rewrite / external-image / external-font（すべて same）。

**canvas の切り分け（`fixture-work/osr-exit-coverage/evidence/results-electron-45-plainflags*.json`）:**

| 条件 | canvas-2d-static | canvas-webgl-static | canvas-2d-raf-virtual |
|---|---|---|---|
| 45・製品と同じスイッチ（`--disable-gpu-vsync` + `--disable-frame-rate-limit`） | broken 93.5% | broken 97.0% | broken 93.5% |
| 45・`--disable-frame-rate-limit` を外す | broken 93.5% | broken 97.0% | broken 93.5% |
| 45・host を `content="drawable"` に（`layoutsubtree` の代わり） | broken 93.5% | broken 97.0% | broken 93.5% |

→ **起動スイッチの問題でも、属性選択の問題でもない**（45 / Chromium 156 で `<canvas>` の子が drawElementImage に
入らない）。lab の測定は公開リポの `page-runtime.js` と同じ呼び方（`layoutsubtree` host → root → 中身、
getAnimations の pause + currentTime、settle = rAF×2 → `requestPaint`）をしている。

## 4. shell（`apps/shell`）— 45 に上げるのに変える箇所と Theia の対応版

### Theia の対応版の有無: **無い**

| パッケージ | peer の electron | 出典 |
|---|---|---|
| `@theia/electron@1.73.1`（現行・`apps/shell/package.json`） | **`39.8.7`（完全一致）** | `node_modules/@theia/electron/package.json` |
| `@theia/electron@1.74.0` | `42.3.0` | `npm view @theia/electron@1.74.0 peerDependencies` |
| `@theia/electron@1.75.0` / `1.76.0`（最新 stable） | `42.8.1` | 同上 |
| `@theia/electron@1.77.0-next.66`（next の最新） | **`44.4.5`** | 同上 |

- **45 を peer に入れた Theia は無い**（next でも 44.4.5 止まり）。45 にするには ① Theia を上げても 44 止まり、
  ② peer を `overrides` / `--legacy-peer-deps` で外して自前検証、のどちらか。
- Electron の ABI は **39.8.7 = 140 / 45.0.0 = 150**（`node_modules/electron/abi_version`）。native モジュール
  （`@theia/ffmpeg`・`node-pty`・`keytar`・`drivelist`・`native-keymap`・`@parcel/watcher`）は**全部作り直し**が要る
  （`theia build` の `prepareElectron()` と `@theia/ffmpeg` の `libffmpeg.dylib` 差し替え → `resign-electron.mjs`）。

### 変える箇所の一覧（ファイル・行・何を変えるか）

| # | ファイル | 行 | 変える内容 |
|---|---|---|---|
| 1 | `apps/shell/package.json` | 42 | `devDependencies.electron` `"39.8.7"` → `"45.0.0"` |
| 2 | `apps/shell/package.json` | 543 | `allowScripts["electron@39.8.7"]` → `"electron@45.0.0"`（npm の allow-scripts ゲートが版名で見るため。旧キーを残すと postinstall がブロックされる） |
| 3 | `apps/shell/package.json` | 20（ほか `@theia/*` 全 17 行） | `@theia/*` を peer の合う版へ揃える（45 は無いので 44.4.5 の 1.77.0-next か、peer を外す判断）。上げるなら 17 個の `@theia/*` と `@theia/cli` を同時に |
| 4 | `package-lock.json` | 9838–9841 | electron 39.8.7 → 45.0.0（`npm install` で再生成。integrity も変わる） |
| 5 | `packages/gpu-export/package.json` | 21 | `optionalDependencies.electron` `"^39.8.7"` → `"^45.0.0"` |
| 6 | `packages/osr-export/package.json` | 20 | 同上（`"^39.8.7"` → `"^45.0.0"`） |
| 7 | `.github/workflows/engine-v2.yml` | 37, 45, 143, 153, 295, 426, 863 | `electron@39.8.7` の固定 7 か所 → `electron@45.0.0`（zip の URL は `ver` から組むので他は不変） |
| 8 | `.github/workflows/engine-v2.yml` | 664, 767 | `gpu-export-electron-matrix` は既に `["39.8.7", "45.0.0"]` と 45 の期待値（`video: true` / `requestPaint: true`）を持っている。**基準線を 45 にしたら 39 を外す** |
| 9 | native モジュール（`node_modules`） | — | ABI 140 → 150。`npm rebuild` + `theia build`（`prepareElectron`）+ `@theia/ffmpeg` の `libffmpeg.dylib` 差し替え + `resign-electron.mjs`（`codesign --deep --sign -`） |
| 10 | `apps/shell/scripts/ensure-electron-dist.mjs` | — | 変更不要（版は `node_modules/electron/package.json` から読む。zip は `@electron/get` のキャッシュ → `ditto -xk`） |
| 11 | `apps/shell/scripts/resign-electron.mjs` | — | 変更不要（版に依存しない） |
| 12 | `.github/workflows/release.yml` | 248–263 | 変更不要（版を `package.json` から読む。`npm approve-scripts --no-workspaces electron …` も版非依存） |
| 13 | `docs/dev/windows-build.md` | 68 | 「Electron 39.8.7 の ABI」の記述を版上げ後の ABI 150 に更新（ドキュメント） |

### shell を 45 で起動できたか: **できていない（理由 3 つ）**

1. この worktree は `npm install --ignore-scripts` 直後で `apps/shell/lib` と `src-gen` が無い。`theia start` は先に
   `theia build --mode production`（webpack の production ビルド + `prepareElectron`）が要る。
2. `@theia/electron@1.73.1` の peer が `electron: "39.8.7"` 固定なので、`node_modules/electron` を 45 に差し替えると
   npm のツリーは不整合（peer 違反）になる。45 を通すには peer を外す判断が要る。
3. native モジュールが ABI 140 でビルド済み（39）。45（ABI 150）で読み込むと `NODE_MODULE_VERSION` 不一致で
   あるいは読めても FFmpeg ヘルパが落ちる。再ビルド（手順 9）を本票の外で行う必要がある。

（したがって shell の「最初の画面」確認はしていない。起動確認は版上げ票の中で、Theia の peer 判断と
native 再ビルドの後に行うこと。）

## 5. 判断材料（推奨 1 行）

**条件付きで上げる: DOM 層が `<canvas>` を再び拾えるようになる（または canvas 部品を DOM 層へ通さない判定に戻す）まで 39 のまま。
上げると書き出しの画質が落ち、`@theia/electron` の peer（39 固定）も破る。**

### 上げる場合の票の分割案（shell / 書き出し / CI の順）

1. **書き出し（先）**: 45 で `dom-isolated` の `<canvas>` と `three` が崩れる件の原因切り分けと修正。
   - `packages/overlay-runtime/runtimes.mjs` の DOM 層判定から `three-or-canvas-runtime` を外すより先に、
     `page-runtime.js` の drawElementImage 呼び出し（canvas を含む子の描き方）を 45 で確認する。
   - 修正できるまで **eligibility で canvas を含む部品を degraded（= 焼き）へ戻す**ゲート（版で切る）を入れる。
   - `capabilities.video` を見るゲート（`media-element` を `DOM_LAYER_CONDITIONS` へ）は**しない**。
     DOM 層の `<video>` はコマが進まない（矩形 MAD 119.8）。焼いたほうが正しい（0.41）。
   - 同時に **39 でも壊れているベイクの色 mp4（yuv444p）復号**（part-bake テストが 39 で落ちる）を潰す。
2. **shell**: `@theia/*` の版を決める（45 を peer に持つ版は無いので、44.4.5 へ上げるか peer を外す）。
   `apps/shell/package.json` の electron / allowScripts / `@theia/*`、lock、native 再ビルド、`resign-electron.mjs` の後に
   最初の画面と起動の確認。`packages/{gpu,osr}-export` の optionalDependencies も同時。
3. **CI**: `engine-v2.yml` の `electron@39.8.7` 7 か所と `gpu-export-electron-matrix` の期待値・版リスト。
   `test:golden`（39 でも落ちる）と `test:seek` の扱い（45 では seek が通る）を基準線に合わせて整理する。
   **`test/dom-capability-electron.test.mjs` の期待値を版で分ける**（`video` / `requestPaint` / `settlePolicy`）。

## 6. 再現

```sh
# 45 の実装（別 worktree・node_modules/electron だけ 45）
git worktree add --detach packages/gpu-export/evidence/2026-10-22-electron-45-eval/fixture-work/wt-45 faf8fdc9e
(cd packages/gpu-export/evidence/2026-10-22-electron-45-eval/fixture-work/electron-45 \
  && npm install --ignore-scripts electron@45.0.0 \
  && curl -sSL -o e.zip https://github.com/electron/electron/releases/download/v45.0.0/electron-v45.0.0-darwin-arm64.zip \
  && ditto -xk e.zip node_modules/electron/dist \
  && printf 'Electron.app/Contents/MacOS/Electron' > node_modules/electron/path.txt)

# テスト（39 = 主 worktree / 45 = wt-45）
node <evidence>/scripts/run-tests.mjs --worktree <public>                    --label 39
node <evidence>/scripts/run-tests.mjs --worktree <evidence>/fixture-work/wt-45 --label 45

# 実機（fixture を作り直して R1–R7。Electron は同時 1・load gate つき）
node <evidence>/scripts/run.mjs --lab <internal>/lab/gpu-coresidence       # R1–R5
node <evidence>/scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R6,R7
node <evidence>/scripts/compare.mjs

# coverage（lab のコピーに 45 の dist を足して回す）
node <evidence>/scripts/gate-and-run.mjs --cwd <evidence>/fixture-work/osr-exit-coverage \
  --log <evidence>/logs/coverage-45.log -- node scripts/run.mjs --electron=45 --load-max=24
node <evidence>/scripts/build-coverage.mjs
```

## 7. 限界

- 45 の dist は macOS arm64（Apple M1）のみ。Windows / Linux の実機は測っていない（`engine-v2.yml` の matrix が
  Linux の SwiftShader で回すのは参考扱い）。
- 39 の「焼いた構成」の対照は作れない（39 が yuv444p を復号できず bake が落ちる。`logs/control-capture-39.log`）。
  39 と 45 を同じ構図で比べられるのは **DOM 層直描き（`--force`）** だけ。
- lab の 27 ケースは t=1.2 秒 1 コマの判定（lab の設計）。製品の 13 コマ比較は §2 のとおり。
- 45 で「canvas が崩れる」原因を製品コードのどこまで特定したか: DOM 層の drawElementImage 経路で canvas の
  子が入らない、までを画素で確認した（`--disable-frame-rate-limit` と `content="drawable"` を除外）。内部の
  原因（Chromium 156 の合成経路）は未特定。
