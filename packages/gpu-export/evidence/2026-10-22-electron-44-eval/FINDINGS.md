# Electron 44.4.5 への版上げ評価（2026-10-22・Station 9-b）

タスク: `2026-10-22-electron-44-eval`。**製品コードは変えずに**、Theia 1.77 の peer である
Electron **44.4.5**（Chromium **152.0.7977.130**・ABI 149）で、能力プローブ・lab の 27 ケース・
実機 11 部品（同じ fixture）・Electron 系テストを回し、39.8.7（基準）と 45.0.0（Station 9 の値）の
3 列で比べた。39 の実機基準線は同じ SHA（`d533c8485`）の主 worktree で撮り直し、44 は同じ SHA の
`fixture-work/wt-44`（`node_modules/electron` だけ 44.4.5）で回した。45 の値は Station 9 の実測
（`evidence/2026-10-22-electron-45-eval/`）を再利用した（再走していない）。

## 結論（先に）

**44 は上げられる: 45 で見つかった canvas 退行は 44 に無く（lab canvas 5/5 が same・製品の canvas MAD 0.0002 / 0.0001・three 0）、
43 の起動スイッチ落ち（`--disable-frame-rate-limit` で GPU プロセス exit_code=11）も 44 では再現しない（3 fixture × 30 コマ sentinel 30/30）。
次に上げる版の候補は 44.4.5（Theia 1.77.0-next の peer = 44.4.5）。**

- **canvas**: lab 27 ケースの canvas 系 **5/5 が same**（MAD 0.041。45 は 5/5 broken 7.2–16.2）。
  製品の capture でも canvas-2d **0.0002**・canvas-webgl **0.0001**・three-scene **0**（45 は 120.12 / 93.03 / 36.38）。
- **起動スイッチ**: 44 は製品の `DOM_LAYER_SWITCHES`（`--disable-gpu-vsync` + `--disable-frame-rate-limit`）で
  GPU プロセスが落ちない。能力プローブは製品経路（probeSource = product）で成立し、sentinel 30/30。
- **DOM 能力**: `drawElementImage: true` / `layoutAttribute: "layoutsubtree"` / `backfaceHidden: false` /
  **`video: true`** / **`requestPaint: true`** / `settlePolicy: "raf2-paint-event"`。39 は video/requestPaint が false。
- **テスト**: 2,203 件を 39 と 44 で同条件に回し、**44 で新たに落ちたのは gpu-export の 2 件だけ**。
  1 件は期待値が 39 固定（能力差）、1 件は wt-44 のパスに `packages/` を含むことによる assert（版と無関係）。
  **44 が原因の製品不具合は 0 件**。
- **実機**: bake は **cold（能力キャッシュ無し）2 件 / warm 1 件**（39 は 2 件・45 は 4 件）。
  warm で video-part が bake から外れるのは、この SHA の製品がすでに `capabilities.video` を見ているため
  （44 は video: true）。**44 の DOM 層の `<video>` はコマが進む**（帯の位置が 39 OSR と一致。39/45 の DOM 層は固定）。
- mp4 は **同じ構成の warm 2 走がバイト一致**（`96d24e58…`・10,038,690 B）。cold は video-part を焼くため
  構成が違い、ハッシュも変わる（`56420205…`）。
- **shell 側の条件**: `@theia/electron` の peer が 44.4.5 なのは **1.77.0-next.66 / next.71**（stable 最新 1.76.0 は 42.8.1）。
  stable 1.77 は未リリースなので、shell は next へ上げる判断と native モジュールの再ビルド（ABI 140 → 149）が要る。
  `DOM_LAYER_SWITCHES` の見直しは**不要**（44 は現行スイッチで落ちない）。

## 受け入れ条件の照合

| 条件 | 結果 |
|---|---|
| 3 列の表が埋まり「44 は上げられるか」を 1 行で答えられる | 上記 1 行 + §3・§4 の表。canvas 5/5 same、起動スイッチ落ちなし、bake 2（cold）/1（warm）、warm 2 走 SHA 一致 |
| 製品コード不変（`git diff --stat` に `packages/*/src` が無い） | 変更は evidence と `engine-v2.yml` の matrix 1 要素のみ（§7 で確認） |
| `engine-v2.yml` は matrix の 1 要素だけ・actionlint 緑 | `electron: ["39.8.7", "44.4.5", "45.0.0"]` の 1 行のみ。actionlint は既存の SC2028 info 1 件だけ |
| 証拠（compare / runs / tests / receipts / diffs / coverage） | `compare.json`・`runs.json`・`tests.json`・`receipts/R*.json`・`coverage/`・`probe/`・`diffs/` 6 枚（最大 11,619 B） |

## 3 列の表（39.8.7 / 44.4.5 / 45.0.0）

| 項目 | 39.8.7（基準） | **44.4.5** | 45.0.0（Station 9） |
|---|---|---|---|
| Chromium | 142.0.7444.265 | **152.0.7977.130** | 156.0.8078.48 |
| ABI | 140 | **149** | 150 |
| 起動スイッチ `--disable-frame-rate-limit` で GPU が落ちるか | 落ちない | **落ちない**（sentinel 30/30・probeSource product） | 落ちない |
| 43 の exit_code=11 の再現 | — | **なし** | — |
| DOM 能力: drawElementImage / layoutAttribute | true / layoutsubtree | **true / layoutsubtree** | true / layoutsubtree |
| DOM 能力: backfaceHidden | false | **false** | false |
| DOM 能力: video | false | **true** | true |
| DOM 能力: requestPaint / settlePolicy | false / sync-layout | **true / raf2-paint-event** | true / raf2-paint-event |
| lab 27 ケース（same / degraded / broken） | 23 / 3 / 1 | **22 / 4 / 1** | 17 / 4 / 6 |
| lab canvas 系 5 ケース | 5/5 same | **5/5 same** | 5/5 broken |
| lab settle-sync-layout-stale | same | **broken**（製品は raf2 を選ぶので実害なし） | broken |
| lab video-seek | broken（22.279） | **degraded（0.441）** | degraded（0.441） |
| 実機 bake 件数（`--engine auto`） | 2（css3d-backface, video-part） | **cold 2 / warm 1**（warm は css3d-backface のみ） | 4（css3d-static, css3d-nested, css3d-backface, video-part） |
| 実機 canvas-2d 矩形 MAD | 0.0002 | **0.0002** | 120.1166 |
| 実機 canvas-webgl 矩形 MAD | 0.0001 | **0.0001** | 93.0342 |
| 実機 three-scene 矩形 MAD | 0 | **0** | 36.383 |
| 実機 video-part 矩形 MAD（焼いた構成） | —（39 は色 mp4 を復号できず対照不能） | **0.4091（cold bake）** | 0.4091 |
| 実機 video-part 矩形 MAD（DOM 層） | 141.2706（コマ固定） | **9.99（帯は進む・色差）** | 119.8389（コマ固定） |
| 実機 css3d-backface（焼く） | 焼く | **焼く（0.9061）** | 焼く（0.9061） |
| 実機 2 走 mp4 SHA | 一致（5-c） | **warm 2 走一致 / cold は構成違いで別 SHA** | 一致（4 走） |
| テスト（件数・44 で新たに落ちる） | 2,203 件・0 | **2,203 件・2（どちらも 44 原因ではない）** | 2,144 件・2（同じ 2 件） |
| shell の Theia 対応版 | 1.73.1（39.8.7 固定） | **1.77.0-next.66/71 が 44.4.5** | 無い（next でも 44.4.5 止まり） |

## 1. 起動スイッチと DOM 能力（probe/）

`node scripts/dom-capability-matrix.mjs --electron <39 dist> --electron <44 dist>` の実測
（一次データ: `probe/matrix.json` / `probe/matrix.md`・版ごとの receipt と 0 度 backface の差分 PNG）。
43 の「製品スイッチで GPU プロセスが exit_code=11」は `evidence/2026-10-21-dom-capability-probe/FINDINGS.md` の既知。

| 項目 | 39.8.7 | 44.4.5 |
|---|---|---|
| probe source | product | **product** |
| drawElementImage | true | true |
| layoutAttribute（選択結果） | layoutsubtree | layoutsubtree |
| layoutsubtree coverage / drawable coverage | 1 / 0 | 1 / 0 |
| backfaceHidden | false | false |
| 0 度 backface の面 | back（front 0 / back 50,176） | back（同じ） |
| video | false | **true**（coverage 1） |
| requestPaint / settlePolicy | false / sync-layout | **true / raf2-paint-event** |
| probeMs | 611 | 1,237 |
| sentinel css3d-static / css-anim-sweep | 30/30・30/30 | **30/30・30/30** |
| 0 度差分 PNG | 2,363 B（stride 1,920） | 2,363 B（stride 1,920） |

→ **44 は 43 のようなスイッチ落ちが無く、能力は 45 と同じ向き（video / requestPaint が true）**。
`--disable-frame-rate-limit` は 44 でも製品経路で成立するので、`DOM_LAYER_SWITCHES` を変える必要はない。

## 2. テスト（39 と 44・同じ SHA）

| スイート | 39.8.7 | 44.4.5 | 差 |
|---|---|---|---|
| gpu-export `npm test` | 744（742 pass / 0 fail / 2 skip・exit 0） | 744（740 pass / **2 fail** / 2 skip・exit 1） | 2 件（下記） |
| gpu-export `assert-zero-readback` | exit 0 | exit 0 | なし |
| osr-export `npm test` | 280 pass / 0 fail・exit 0 | 280 pass / 0 fail・exit 0 | なし |
| render-cut（part-bake / part-bake-cache / export-gate） | 33 pass / 0 fail・exit 0 | 33 pass / 0 fail・exit 0 | なし |
| frame-engine（build + unit + seek + golden） | 709（705 pass / 0 fail / 4 skip・exit 1） | 709（705 pass / 0 fail / 4 skip・exit 1） | なし（両方 `test:golden` で exit 1） |
| preview-server `npm test` | 437（432 pass / 3 fail / 1 cancelled / 1 skip・exit 1） | 437（434 pass / **2 fail** / 1 skip・exit 1） | 39 の 1 件（負荷の揺れ）が 44 では PASS。新しい失敗なし |

合計 **2,203 件**（39 / 44 とも）。一次データ: `tests.json`（スイートごとの exit・pass/fail/skip・落ちたテスト名・分類）。
全文ログは `logs/` にあり、このリポには入れない。

### 44 で新たに落ちたテストと分類

| テスト | 原因の分類 | 根拠 |
|---|---|---|
| gpu-export: `Electron 39 probe receipt reports the DOM layer capabilities and keeps the default path clean` | **API/能力差（期待値が 39 固定）** | `test/dom-capability-electron.test.mjs` が `video: false` / `requestPaint: false` / `settlePolicy: "sync-layout"` を直書き。44 の実測は true / true / `raf2-paint-event`（§1）。能力値の差で、描画の退行ではない。 |
| gpu-export: `tier 1 GPU arguments carry --akari-main before --render` | **環境（実行パス）・44 と無関係** | 同じテストが主 worktree（パスに `packages/` を含まない）で PASS、wt-44 で FAIL。実際の値は `packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/wt-44/packages/gpu-export/src/electron-main.mjs` で、`packageRelativeMain` が最初の `packages/` を拾うため。この assert は args 組み立ての純粋関数の話で、Electron の版に依存しない。 |

### 39 と 44 の両方で落ちるもの（基準線・44 のせいではない）

- frame-engine `test:golden` — 39 は `decode submission failed for sample 5` + `VideoDecoder.close` の
  `InvalidStateError`、44 は `decoder error: Decoding error`。どちらも `test/golden/run.mjs:59` で exit 1。
  **期待値は更新していない**（契約どおり）。
- preview-server の `Web UI and render-cut agree for placed and spoken captions in both routes`（30 秒タイムアウト）と
  `watch targets contain the fragment and declared 3D assets only`（watch 対象の重複）は 39/44 とも FAIL。
  39 だけ落ちた `3D fragment and referenced assets notify changed paths; preview retries and shows errors only when enabled` は
  並列時のタイムアウトで、44 では PASS（Station 9 でも同じ揺れを確認済み）。

## 3. lab coverage（27 ケース・39 / 43 / 44 / 45）

一次データ: `coverage/results-electron-44.json`（今回の 44）・`coverage/table-39-43-44-45.json` / `.md`。
39 / 43 は lab の既存結果、45 は Station 9 の結果。判定は lab の規則（same / degraded / broken / crash）。

| 判定 | 39.8.7 | **44.4.5** | 45.0.0 | 43.1.1 |
|---|---|---|---|---|
| same | 23 | **22** | 17 | 20 |
| degraded | 3 | **4** | 4 | 4 |
| broken | 1 | **1** | 6 | 3 |

**44 で 39 から変わったケース:**

| ケース | 39 | 44 | 解釈 |
|---|---|---|---|
| video-seek | broken（22.279） | **degraded（0.441・13.5%）** | `<video>` が描けるようになった（色変換差のみ）。45 と同じ |
| settle-sync-layout-stale | same | **broken（8.721・99.2%）** | 43/45 と同じ stale。製品は `requestPaint` があるので `raf2-paint-event` を選び、`settle-raf2-control` は 44 でも same。実害なし |

**canvas 系 5 ケース（44 で same のまま）:**

| ケース | 39 | **44** | 45 |
|---|---|---|---|
| canvas-2d-static | same（0.041） | **same（0.041）** | broken（7.792） |
| canvas-webgl-static | same（0.041） | **same（0.041）** | broken（16.083） |
| canvas-webgl-static-nopreserve | same（0.041） | **same（0.041）** | broken（16.083） |
| canvas-2d-raf-virtual | same（0.041） | **same（0.041）** | broken（7.258） |
| canvas-webgl-raf-virtual | same（0.041） | **same（0.041）** | broken（16.244） |

**注記（再走で確認した揺れ）**: 44 の初回 27 ケース走では `external-image-http-cors` が broken（22.743）、
`external-font-http` / `external-font-inlined` が degraded（1.031）になった。同じ 44 で 3 件だけを再走すると
すべて same（0.036 / 0.031 / 0.031）で、HTTP 素材サーバの初回起動に伴う揺れとみられる。表は再走値を採用した。
また `clock-raf-real`（実時計アニメ）は 39 の既存結果が same だったが、この機械で 39 を再走すると
degraded（1.290）だったため、39 の値も再走値に更新した（44 は 0.377）。どちらも同じ判定で、版差ではない。

## 4. 実機（11 部品 fixture）

走の一覧（`runs.json`・`receipts/R*.json`・`compare.json`）:

| 走 | 内容 | 版 | exit | 秒 | engine | bake の id |
|---|---|---|---:|---:|---|---|
| R1 | `--engine osr --codec png`（比較の基準・360 コマ） | 39.8.7 | 0 | 25.3 | osr | — |
| R2 | `--engine auto --bake-cache off`（能力キャッシュ **cold**・1 走目） | 44.4.5 | 0 | 113.6 | gpu | css3d-backface, **video-part** |
| R3 | 同（**warm**・2 走目） | 44.4.5 | 0 | 77.3 | gpu | css3d-backface |
| R5 | 同（warm・3 走目 = R3 との SHA 一致） | 44.4.5 | 0 | 85.8 | gpu | css3d-backface |
| R4 | capture 13 コマ（warm と同じ判定） | 44.4.5 | 0 | 37.1 | — | css3d-backface |
| R7 | capture 13 コマ（**capture API の force** で degraded を DOM 層へ） | 44.4.5 | 0 | 5.3 | — | 0 件 |
| R8 | capture 13 コマ（39 の `--force` 対照） | 39.8.7 | 0 | 5.2 | — | 0 件 |

- **`gpu.domLayer.capabilities`（44 の製品経路）**: §1 のとおり（video true / requestPaint true / `raf2-paint-event` /
  chromium 152.0.7977.130 / electron 44.4.5）。
- **bake 件数の内訳**: cold（R2）は css3d-backface 16 s + video-part 25 s の 2 件、warm（R3/R5）は css3d-backface のみ。
  warm で video-part が外れるのは、この SHA の `eligibility` が能力キャッシュの `video: true` を見て
  `media-element` を DOM 層へ回すため（39 は video: false なので焼く）。Station 9 の SHA では
  `eligibility` が `capabilities.video` を見ていなかったため 45 でも 4 件焼いていた。**版ではなく製品コードの差**。
- **mp4 の決定論**: warm の R3 / R5 がバイト一致（`96d24e581b7fefa55f0e7801090d775191f17dd96c3112b50fad404c181e2e2f`・10,038,690 B）。
  cold の R2 は video-part を焼くため構成が違い、`56420205f10078fa540a4130cce42cfdd83764ce7d91b21e3c4ae7c796e9489b`・10,040,058 B。
- センチネルは全構成・13 コマ × 11 部品で失敗 0。スイープ帯の位置ずれ（stale）も 0 コマ。

### 矩形 MAD（13 コマ 0,30,…,330,359・R1 の 39 OSR 可逆 PNG が基準・`compare.json`）

| 部品 | 44 warm（R4・video は DOM） | 44 cold（bake 2 件） | 45（Station 9） |
|---|---:|---:|---:|
| three-scene | **0** | 0 | 36.383 |
| css3d-static | 0.1255 | 0.1255 | 0.7510 |
| css3d-nested | 0.2224 | 0.2224 | 0.8772 |
| css3d-backface | 0.9061 | 0.9061 | 0.9061 |
| iframe-srcdoc | 0.0001 | 0.0001 | 0.0001 |
| canvas-2d | **0.0002** | **0.0002** | 120.1166 |
| canvas-webgl | **0.0001** | **0.0001** | 93.0342 |
| inlined-assets | 0 | 0 | 0 |
| static-sprite | 0.0012 | 0.0012 | 0.0012 |
| video-part | **9.99（DOM 層）** | **0.4091（焼いた構成）** | 0.4091（焼く）/ 119.8389（DOM） |
| css-anim-sweep | 0 | 0 | 0 |

- **canvas と three は 44 で 39 と同じ**（45 だけが崩れる）。差分 PNG `diffs/bake-canvas-2d-frame-060.png` は
  ほぼ全黒（1,587 B）で、差が無いことの画素証拠。
- **backface は 44 でも焼かれたまま**（0.9061。0 度で裏面が出るのは 39 / 44 / 45 共通）。

### video-part の DOM 層（6-b の seek）

44 の DOM 層で `<video>` のコマが進むかを、帯の位置で確かめた（素材は背景 + 動く縦帯の mp4。
一次データは `video-band.json`・走査行 y = 部品内 140・帯色に近い最初の x）。

| コマ（30fps） | 39 OSR の帯の左端（部品内 x） | **44 DOM の帯の左端** | 39 DOM（対照） |
|---|---:|---:|---|
| 150 | 0 px | **0 px** | 帯なし（固定） |
| 180 | 0 px | **0 px** | 帯なし |
| 210 | 35 px | **35 px** | 帯なし |
| 240 | 82 px | **82 px** | 帯なし |

- **44 は帯の位置が 39 OSR と一致する**（`<video>` の絶対 seek が効いている）。39 の DOM 層は
  `(0,231,255)` の平坦な面で固定（矩形 MAD 141.2706）、45 も 45 の DOM 層は t≈0 で固定（119.8389）。
- 44 の video-part 矩形 MAD が **9.99** なのは位置ずれではなく**色差**（背景 OSR `(14,25,49)` 対 DOM `(15,23,43)`、
  帯 OSR `(81,195,249)` 対 DOM `(54,188,248)`）。焼いた構成の 0.4091 と同じ「色 mp4 の床」の延長で、
  帯の幾何は一致している。差分 PNG `diffs/bake-video-part-frame-060.png`（754 B）と
  `diffs/bakecold-video-part-frame-060.png`（1,583 B）を参照。
- したがって「44 で video を DOM 層に回せるか」の答えは **回せる（コマは進む）が、色は OSR とわずかに違う**。
  焼くか DOM に回すかは製品の判断（この票では変えない）。現状は cold で焼き、warm で DOM に回る。

## 5. shell（Theia）— 44 に上げるのに要るもの

### Theia の対応版

| パッケージ | peer の electron | 出典 |
|---|---|---|
| `@theia/electron@1.73.1`（現行・`apps/shell/package.json`） | **`39.8.7`（完全一致）** | `apps/shell/package.json` |
| `@theia/electron@1.76.0`（stable 最新） | `42.8.1` | `npm view @theia/electron@1.76.0 peerDependencies` |
| `@theia/electron@1.77.0-next.66` | **`44.4.5`** | `npm view @theia/electron@1.77.0-next.66 peerDependencies` |
| `@theia/electron@1.77.0-next.71`（next 最新） | **`44.4.5`** | `npm view @theia/electron@1.77.0-next.71 peerDependencies` |

- **stable の 1.77 はまだ無い**（stable 最新 1.76.0 は 42.8.1）。44.4.5 に上げるには
  `@theia/*` を 1.77.0-next.66 以降へ上げる（17 個の `@theia/*` と `@theia/cli` を同時に）か、
  peer を外して自前検証するかの判断が要る。
- ABI は **39.8.7 = 140 / 44.4.5 = 149 / 45.0.0 = 150**。native モジュール
  （`@theia/ffmpeg`・`node-pty`・`keytar`・`drivelist`・`native-keymap`・`@parcel/watcher`）は**全部作り直し**が要る
  （`theia build` の `prepareElectron()` と `@theia/ffmpeg` の `libffmpeg.dylib` 差し替え → `resign-electron.mjs`）。

### 変える箇所（shell を 44 に上げる場合）

| # | ファイル | 変える内容 |
|---|---|---|
| 1 | `apps/shell/package.json` | `devDependencies.electron` `"39.8.7"` → `"44.4.5"` |
| 2 | `apps/shell/package.json` | `allowScripts["electron@39.8.7"]` → `"electron@44.4.5"`（版名で見るため） |
| 3 | `apps/shell/package.json` | `@theia/*` を peer の合う 1.77.0-next.66 以降へ揃える |
| 4 | `package-lock.json` | electron と `@theia/*` を再生成（integrity も変わる） |
| 5 | `packages/gpu-export/package.json` / `packages/osr-export/package.json` | `optionalDependencies.electron` を `^44.4.5` へ（上げる場合） |
| 6 | native モジュール（`node_modules`） | ABI 140 → 149。`npm rebuild` + `theia build`（`prepareElectron`）+ `libffmpeg.dylib` 差し替え + `resign-electron.mjs` |
| 7 | `.github/workflows/engine-v2.yml` | 本票では参考 matrix に `44.4.5` を 1 要素足しただけ。基準線を 44 にするなら `electron@39.8.7` の固定 7 か所と期待値の整理が別途要る |
| 8 | `apps/shell/scripts/ensure-electron-dist.mjs` / `resign-electron.mjs` | 変更不要（版は `node_modules/electron/package.json` から読む。版に依存しない） |

### `DOM_LAYER_SWITCHES` の見直し: **不要**

44 は `--disable-gpu-vsync` + `--disable-frame-rate-limit` のままで能力プローブが成立し（probeSource = product）、
sentinel 30/30・GPU プロセス落ちなし。43 の exit_code=11 は 44 では再現しない。スイッチを外す必要も無い。

### 44 で新たに必要になるテスト側の対応

- `test/dom-capability-electron.test.mjs` の期待値を版で分ける（44 は `video: true` / `requestPaint: true` /
  `settlePolicy: "raf2-paint-event"`）。39 固定のままだと 1 件落ちる（§2）。
- `test/runner.test.mjs` の `--akari-main` assert は、worktree のパスに `packages/` を含めない場所に置けば通る
  （本票の `fixture-work/wt-44` は evidence 配下なので通らない。版と無関係）。

## 6. CI

`.github/workflows/engine-v2.yml` の `gpu-export-electron-matrix` を
`electron: ["39.8.7", "45.0.0"]` → `electron: ["39.8.7", "44.4.5", "45.0.0"]` に変えた（参考ジョブのまま）。
`actionlint .github/workflows/engine-v2.yml` は既存の **SC2028 info 1 件のみ**（834 行・`echo may not expand escape sequences`）。
CI の実走は main 合流後（この票では実走しない）。44 は期待値表（`matrix.json` の版別 expected）に無いため、
Summary では全項目が「—」で出る（警告にはならない）。

## 7. 再現

```sh
# 39 の dist は主 worktree の node_modules/electron（39.8.7）。44 は fixture-work/electron-44 に
# 公式 zip を ditto -xk し、path.txt を printf で書いた（AKARI_OSR_ELECTRON 等は使わない）。
# 44 の実装 worktree は同じ SHA の git worktree:
env -u GIT_CONFIG_COUNT git worktree add --detach \
  packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/wt-44 d533c8485

# 能力プローブ（39 と 44）
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/dom-capability-matrix.mjs \
  --electron node_modules/electron/dist \
  --electron packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/electron-44/node_modules/electron/dist

# 実機（fixture を作り直して R1–R8。Electron は同時 1・load gate つき）
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/build-fixture.mjs \
  --lab <internal>/lab/gpu-coresidence --out packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/project
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/run.mjs \
  --lab <internal>/lab/gpu-coresidence --only=R1,R2,R3,R4,R7,R8
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/compare.mjs

# tests（39 = 主 worktree / 44 = wt-44）
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/run-tests.mjs --worktree <public> --label 39
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/run-tests.mjs \
  --worktree packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/wt-44 --label 44

# coverage（lab のコピーに 44 の dist を足して回す・39/43/45 は既存結果）
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/gate-and-run.mjs \
  --cwd packages/gpu-export/evidence/2026-10-22-electron-44-eval/fixture-work/osr-exit-coverage \
  --log packages/gpu-export/evidence/2026-10-22-electron-44-eval/logs/coverage-44.log \
  -- node scripts/run.mjs --electron=44 --load-max=24
node packages/gpu-export/evidence/2026-10-22-electron-44-eval/scripts/build-coverage.mjs
```

## 8. 限界

- 44 の dist は macOS arm64（Apple M1）のみ。Windows / Linux の実機は測っていない。
- 39 の「焼いた構成」の対照は作れない（39 が色 mp4 `yuv444p` を復号できず bake が落ちる）。39 と 44 を
  同じ構図で比べられるのは DOM 層直描き（`--force`）だけ。44 の cold/warm は両方撮れた。
- lab の 27 ケースは t=1.2 秒 1 コマの判定（lab の設計）。製品の 13 コマ比較は §4 のとおり。
- 45 の列は Station 9 の SHA（`faf8fdc9e`）の値で、本票の SHA（`d533c8485`）とは製品コードが違う。
  特に bake 件数は、Station 9 の後に `eligibility` が `capabilities.video` を見るようになった影響を受ける
  （§4 の注記）。テスト件数も 45 の 2,144 件に対し本票は 2,203 件で、スイートの版差を含む。
- 44 で canvas が崩れない理由の内部（Chromium 152 と 156 の合成経路の差）は未特定。画素で「崩れない」ことを
  確認したところまで。
- 実機の走は他のレーンの負荷の合間に回した（load 7–23）。gate 待ちは合計 20 分未満で、走の削減はしていない。
