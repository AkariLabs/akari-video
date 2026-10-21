# DOM 層の能力プローブと Electron 版マトリクス（2026-10-21・Station 6）

タスク: `2026-10-21-gpu-dom-capability-probe`。DOM 層の `layoutsubtree` 決め打ちをやめ、
Electron の版ごとに「何が写るか」を画素で測って receipt と eligibility に使う。

## 結論

- 39.8.7 の製品経路で、receipt に
  `gpu.domLayer.capabilities = { drawElementImage: true, layoutAttribute: "layoutsubtree",
  backfaceHidden: false, video: false, requestPaint: false, settlePolicy: "sync-layout" }` と
  `gpu.electron: "39.8.7"` が出た。`layoutsubtree` は画素で 100% 描け、`content="drawable"` は 0%。
- **0 度 backface は 39.8.7 / 43.1.1 / 45.0.0 のすべてで裏面が出た**（`backfaceHidden: false`）。
  39.8.7 の製品 capture（raw 1 コマ・640×360 全面）でも、前面 `#dc2626` 0 px / 背面 `#16a34a`
  229,227 px（99.5%）で、lab `gpu-coresidence` の「0deg で GPU が裏面を描く」を再現した。
  したがって本票では backface の eligibility 緩和は発火せず、Station 5 のベイク対象のまま。
- **`<video>` は 39.8.7 だけ転写されない**（probe の video coverage 0 / 白 0 px、`readyState` は 4）。
  43.1.1 と 45.0.0 は 100%。lab `osr-exit-coverage` の「39 で video が空白」と一致する。
- **`content="drawable"` は 45.0.0（Chromium 156）でだけ描けた**（coverage 100%）。39.8.7 / 43.1.1 は
  `drawElementImage` が「layoutsubtree が無い canvas には使えない」と投げ、coverage 0。
  選択順（layoutsubtree → drawable → null）どおり、3 版とも `layoutsubtree` を選んだ。
- `requestPaint` は 39.8.7 に無く（settle policy `sync-layout`）、43.1.1 / 45.0.0 にある
  （`raf2-paint-event`）。
- **Electron 43.1.1 は製品の起動スイッチ `--disable-frame-rate-limit` で GPU プロセスが
  `exit_code=11` で落ち、`capturePage` が永久に返らない**。製品経路の DOM 層は
  `dom-layer-unavailable` で fail-closed（auto は OSR）。能力だけは `--disable-frame-rate-limit` を
  外した測定専用 harness で測った（matrix の `probeSource: "probe-harness"`）。45.0.0 は製品経路で
  問題なく測れた。この 1 件は本票の対象外だが、次の版更新時に潰すべき既知事項。

## マトリクス（実測）

`node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist> ...` の出力。
版 × 項目の表と各版の receipt は `matrix.md` / `matrix.json` / `<version>/` にある。

| 項目 | 39.8.7 (Chromium 142) | 43.1.1 (150) | 45.0.0 (156) |
|---|---|---|---|
| probe source | 製品経路 | harness（下記） | 製品経路 |
| drawElementImage | true | true | true |
| layoutAttribute | layoutsubtree | layoutsubtree | layoutsubtree |
| layoutsubtree coverage | 1 | 1 | 1 |
| drawable coverage | 0 | 0 | 1 |
| backfaceHidden | false | false | false |
| probe の backface | back（front 0 / back 50,176） | back（front 0 / back 200,704・harness の capture scale 2） | back（front 0 / back 50,176） |
| video | false | true | true |
| video coverage | 0 | 1 | 1 |
| requestPaint / settlePolicy | false / sync-layout | true / raf2-paint-event | true / raf2-paint-event |
| probeMs | 514 | 497 | 499 |
| sentinel（css3d-static） | 30/30 | —（製品経路が起動しない） | 30/30 |
| sentinel（css-anim-sweep） | 30/30 | — | 30/30 |
| backface 0deg 矩形 | back（front 0 / back 229,227 / 230,400） | — | back（front 0 / back 229,227 / 230,400） |
| 0deg 差分 PNG | 2,363 B・stride 1,920・読み戻し一致 | — | 2,363 B・stride 1,920・読み戻し一致 |

- 0deg の差分 PNG は全面 640×360 の raw RGBA から「期待する前面色との差」を 4 倍して作り、
  100 KB 以下・行ストライド = 幅（640×3 = 1,920 B）・書いた画素の読み戻し一致を検査した。
- sentinel は既存の `--verify-frames`（css-mod チャネル）で、`matched/requested`。

## 45.0.0（最新 stable）の注意

45.0.0 は `layoutsubtree` と `content="drawable"` の両方が描ける。製品は選択順で `layoutsubtree` を
選ぶので、Origin Trial が終わって `layoutsubtree` が消える版では自動的に `content="drawable"` へ
切り替わる。どちらも消えた場合は `dom-layer-unavailable` で fail-closed になる。

## 43.1.1 で製品経路が起動しない理由（実測）

| 起動スイッチ | 43.1.1 の挙動 |
|---|---|
| なし | probe 成功（0.5 秒） |
| `--disable-gpu-vsync` のみ | 成功 |
| `--disable-frame-rate-limit` のみ | GPU プロセス `exit_code=11`、`capturePage` が返らない |
| 両方 | 同上 |

プローブは `capturePage` に 4 秒の上限を置いたので、43.1.1 では 4.2 秒で fail-closed になる
（永久には待たない）。`probe-harness` はこの 1 個だけを外した測定専用起動で、能力（版の性質）を
測るためのもの。製品の DOM 層が 43.1.1 で動くかは、このスイッチを直した後に別途測る。

## 2 段の挙動（キャッシュ → 2 走目）

`cache-follow.json` は同じ project で 2 回 `render-cut --engine auto` を回した実測。

1. 1 回目（static-dom・DOM 層あり）: `engine_requested: auto` → `engine: gpu`。receipt の
   `gpu.domLayer.capabilities` が `.akari/cache/gpu-capabilities/<sha256>.json` に残った
   （`backfaceHidden: false`）。
2. 2 回目（同じ project に backface-0deg 断片へ差し替え）: キャッシュを読んだ結果は
   `eligibilityBeforeBake = [{ classification: "degraded", reason: "css-3d-transform,
   css-3d-backface-hidden" }]` で、キャッシュ無しの判定と同一。`capabilityUsed` は付かない。
   その後 Station 5 が部品をベイクし（`provenance.bake`・30 コマ・2.5 秒）、`engine: gpu` で完走した。
   つまり 39.8.7 では「キャッシュ → 2 走目」で eligibility は変わらず、従来どおりベイクに回る。

`backfaceHidden: true` の側（DOM 層へ通す）は実機で測れる版が無かったため、`eligibility.test.mjs` の
`capabilities gate css-3d-backface-hidden for the DOM layer` で固定した。

## lab の既知差との突き合わせ

- lab `gpu-coresidence` の「0deg で GPU が裏面」→ **39.8.7 で再現**（229,227/230,400 px が背面色）。
- lab `osr-exit-coverage` の「39 で `<video>` が空白」→ **再現**（probe の video coverage 0）。
- 43 の「root 背景消失」「sync-layout の stale」→ **本票では測れていない**。43.1.1 は製品スイッチで
  GPU プロセスが落ち、製品経路の DOM 層を走らせられないため。probe-harness は能力（5 項目）だけを
  測るので、root 背景や stale の再現判定には使っていない。43.1.1 の見え方の再測定は、上記スイッチを
  直した後（または lab と同じ起動スイッチの harness を拡張して）別途行う。

## プローブの作り

- `packages/gpu-export/src/dom-capability-probe.js`
  - 512×512 の 1 ページ。左上 = `layoutsubtree` 候補、右上 = `content="drawable"` 候補、
    左下 = 0 度 backface カード（前面 `#dc2626` / 背面 `#16a34a`・両面 `backface-visibility: hidden`）、
    右下 = `<video>`（白 1 コマ）。下段に較正パッチ（前面・背面・白・予備）。
  - 段 1 で属性候補を描き、段 2 で選んだ属性に backface / video を描く。
  - 判定は main の `capturePage` の画素だけ。`getImageData` / `readPixels` / `toBlob` /
    `createImageBitmap` / `copyTo` は製品 src に置かない（`assert-zero-readback` を維持）。
  - 較正パッチの実測色を基準に許容 24 で判定する（`capturePage` が Display P3 へ変換する環境でも
    同じ結果になる。39.8.7 / 45.0.0 の製品経路は `--force-color-profile=srgb` で 1:1・sRGB）。
  - `capturePage` / `loadURL` / 状態読みに 4 秒の上限。GPU プロセスが落ちる版でも fail-closed。
- probe の `<video>` は `test/fixtures/dom-capability/probe-video.mp4`（白 224×224・0.5 秒・10 fps・
  H.264 baseline・yuv420p・1,708 B）を base64 で data: URL に同梱。
  生成コマンド:
  `ffmpeg -f lavfi -i "color=c=white:s=224x224:d=0.5:r=10" -c:v libx264 -pix_fmt yuv420p -profile:v baseline -movflags +faststart -an probe-video.mp4`
  （テストが同梱 base64 と fixture のバイト一致を検査する）。
- fixture は `test/fixtures/dom-capability/{static-dom,css-anim-sweep,backface-0deg}/`（各 1 断片・1 秒・
  640×360）。`backface-0deg` は座標ずれの影響を受けないようカードが全面を覆う。

## 実装の当たり

- `page-runtime.js`: `config.domCapabilities.layoutAttribute` で `layoutsubtree` / `content="drawable"`
  を選ぶ。`null` は `dom-layer-unavailable` で throw。`run.gpu.capabilities` に実測値、
  `run.gpu.domProbe` に画素の実測値。
- `electron-main.mjs`: DOM 層を使うページ（`built.manifest.domRunCount > 0`）だけでプローブを起動。
  `gpu.electron` を追加。`dom-layer-unavailable` を fallback 理由に伝播。
- `receipt.mjs`: `gpu.domLayer.capabilities` と `gpu.electron`。型の崩れた値は出さない。
- `capability-cache.mjs`: project 内キャッシュ（sha256(executable + version)）。壊れた JSON は未知。
- `eligibility.mjs`: `capabilities.backfaceHidden === true` のときだけ `css-3d-backface-hidden` を
  DOM_LAYER_CONDITIONS 扱い。entry に `capabilityUsed: ["backfaceHidden"]`。
- `render-cut.mjs`: eligibility の前に launcher を解決してキャッシュを読む（Electron は起動しない）。
- `index.mjs`: `dom-layer-unavailable` を FALLBACK_REASONS に追加。書き出し完了時にキャッシュ保存。

## 限界

- キャッシュは project ごと・Electron 実行ファイルごと。project を跨ぐと 1 回目は従来判定。
- プローブは display のある環境が前提（`capturePage`）。CI の版マトリクス化は別票。
- 43.1.1 の製品経路は `--disable-frame-rate-limit` の GPU クラッシュで動かない（本票の範囲外）。
- 0 度 backface は「カード全面」の色で判定する。部分的な裏面漏れは面積 20% 未満なら front と
  判定し得る（lab の 0deg は全面反転なので検出できる）。
