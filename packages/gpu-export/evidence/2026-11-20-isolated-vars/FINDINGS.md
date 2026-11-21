# dom-isolated の断片へ外側の状態（ツマミ）を渡す — 実機 FINDINGS

- タスク: 2026-11-20-merge-fix-r3 / ブランチ `task/2026-11-20-merge-fix-r3` / 起点 `3f0f49a1b`
- 追記（2026-11-21）: タスク 2026-11-21-isolated-optin / ブランチ `task/2026-11-21-isolated-optin` /
  起点 `2123df2f9`。`dom-isolated` を既定で無効にし、焼く経路へ回した結果を §6 に足した。
- 対象: `packages/gpu-export/src/page-runtime.js` の `DomLayerRuntime`（`dom-isolated`）
- 実機: Electron **39.8.7**（製品の既定・`packages/gpu-export` の optionalDependency）。加算 env は
  設定していない（`AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は未設定）。
  GPU 側の receipt: `electron: "39.8.7"` / `chromium: 142.0.7444.265` / `policy: "sync-layout"`。
- 比較: `--engine auto`（GPU の `dom-isolated` 2 件）と `--engine osr`（分岐点 = 正）の可逆 PNG を
  同じコマで比べた。数値は `compare.json`（修正後）と `compare-before.json`（修正前）、
  生の receipt は `receipts/`（絶対パスは `<repo>` / `<project>` / `<home>` に置換）。

## 結論（先に）

1. **直った**。`source.vars` の `--accent`（背景色）と `--size`（一辺）を持つインライン script 入りの
   断片は、修正後 `--engine auto` と `--engine osr` で **色差 0・一辺の差 0px**。矩形 MAD は
   スウォッチ 0、ゲート 0.1524（最大）、全画面 0.037（最大）。閾値は矩形 0.5 / チャンネル 2 /
   辺 1px。
2. 修正前は同じ入力で **一辺 80px（既定値）・色 `#ff0000`（既定値）** になった（色差 255・
   一辺の差 120px・全画面 MAD 26.80）。CSS カスタムプロパティが文書境界を越えないことによる。
3. ついでに **断片の `[data-akari-active] .x, [data-no-timeline] .x` ゲートも iframe で成立**する
   ようにした（OSR のシートでは `#stage` と container が祖先に居る）。修正前は iframe に
   animation が 1 本も存在せず（receipt `isolated.animation: null`）、ゲート付き断片は 0% の姿勢で
   止まっていた（ゲート箱の左端が 320 のまま・修正後は 320→436 と OSR と一致）。
4. 既存の `dom-isolated` 実機テスト（`test/dom-isolated.test.mjs`・2 走の画素一致）は緑のまま。
   単体は gpu-export 748 件（746 pass / 0 fail / 2 skip）。

## 1. 実装（製品コード）

`packages/gpu-export/src/page-runtime.js`

- `isolatedRootStyle(vars)`: OSR の `renderOverlayNode` が container の `style` 属性へ書く集合
  （`overlay.vars` と `--x` / `--y` / `--scale` / `--scale-x` / `--scale-y` / `--rotate`）を
  `:root{…}` にする。名前は `--[A-Za-z0-9_-]+` だけ、値からは `;` `{` `}` を落とし `</` を `<\/` へ。
- `isolatedSrcdoc(entry, clockScript, width, height)`: `srcdoc` を
  「仮想時計 → `:root` → リセット CSS → 断片」の順に組む（断片の `<style>` が後ろで勝つ = OSR と同じ順）。
- mount: container に載せた `--scale-x` / `--scale-y` を `isolatedVars` にも控え、同じ値を `:root` へ。
  iframe の文書要素に `data-no-timeline` を立てる。
- captureRun: `container.toggleAttribute("data-akari-active", active)` と同じ値を iframe の
  文書要素にも写す（CSS の `[data-akari-active] .x` は祖先条件なので、container が文書の外に
  あると当たらない）。
- 外側の `transform` / `opacity` / `clip-path` は従来どおり container だけに効かせ、`:root` へは写さない
  （写すと二重に掛かる）。

## 2. 断片から見える外側の状態（R1 で調べた一覧と扱い）

OSR（`render-cut/src/rasterize.mjs` の `renderOverlayNode` / `__akariSyncAnimations`）が
断片に対して持つ「外側の状態」を全部拾い、iframe でも同じに読めるかを見た。

| 外側の状態 | OSR での見え方 | 扱い |
|---|---|---|
| container のカスタムプロパティ（`overlay.vars` = `source.vars`、`--x`/`--y`/`--scale`/`--scale-x`/`--scale-y`/`--rotate`） | 継承して `var(--x)` が解ける | **`:root` へ同じ値を写す**（今回） |
| container の `transform` / `opacity` / `clip-path` | 祖先の変形・不透明度として効く | container だけに効かせる（`:root` へ写さない・二重回避） |
| `data-akari-active`（container・毎コマ） | `[data-akari-active] .x { animation }` の祖先条件（`motion.md` の規約） | **文書要素へ毎コマ写す**（今回） |
| `data-no-timeline`（OSR は `#stage` が持つ） | `[data-no-timeline] .x { animation }` の祖先条件（2 アームの規約） | **文書要素へ mount 時に写す**（今回） |
| `data-akari-params` | 断片のスクリプトは読まない。OSR のシート自身の後処理（`rasterize.mjs:228` の text slot）だけが container から読む | 写さない。`params` は従来どおりホスト側の `applyTextSlotParams` が断片 HTML へ適用してから `srcdoc` に入れる |
| `data-akari-keyframes` / `data-akari-fps` / `data-akari-opacity` / `data-akari-background` / `data-akari-item-motion` | 断片のスクリプトは読まない。OSR の `__akariSyncAnimations` が container から読む | 写さない。GPU は `config.edit.overlays` から同じ情報を読む |
| `data-start` / `data-duration` / `data-overlay-id` / `data-track-index` | OSR のシートの後処理（時間窓・video seek）が container から読む | 写さない（断片側の読み手はリポ内に無い） |
| `class="akari-overlay-container scene clip"` と `.scene-content` の入れ子 | 断片は `.scene-content` の子。OSR のシート CSS が container / scene-content に当たる | 写さない（container は iframe の外）。親を `.akari-overlay-container` として辿る素材は `assets/`・`templates/`・`skills/` に無い |
| `#stage`（寸法・`data-no-timeline`） | OSR は断片を `#stage` の子孫に置く | 寸法は iframe の `html,body` のリセット CSS が同じ値で持つ。`#stage` セレクタ依存の CSS は写せない（該当素材なし） |
| `window.akari.*`（宣言ランタイムのスクリプト） | OSR は宣言に応じた runtime script をページへ inline する | iframe は仮想時計だけを持つ。`dom-isolated` は宣言ランタイムの条件を持てない（`classifyIsolated` の条件集合の外）ので、宣言付き断片は従来どおり従来経路へ落ちる |

残る差（今回の対象外・既知）:

- 断片が `parentElement.closest('.akari-overlay-container')` のように **DOM の親を辿って**外側の
  属性を読む形は、iframe では親が居ないので成立しない。リポ内（`assets/`・`templates/`・`skills/`）と
  fixture には該当が無く、`classifyIsolated` の条件集合でも検出できないため、今回は写さない。
  将来こうした素材が現れたら `classifyIsolated` で `dom-isolated` から外す（契約 §9.1 に明記）。

## 3. fixture

`project/`（640×360 / 30fps / 30 コマ・音声なし）に `dom-isolated` を 2 件。

| id | 断片 | 何を測るか |
|---|---|---|
| `vars-swatch` | `overlays/vars-swatch.fragment`。インライン script が白い 24×24 のマーカーを足す。`left:40px;top:40px;width:var(--size,80px);height:var(--size,80px);background:var(--accent,#ff0000)` | `source.vars` の `--accent: "#00ff00"` / `--size: "200px"` が届くか（色と一辺） |
| `gated-swatch` | `overlays/gated-swatch.fragment`。`[data-akari-active] .gate__box, [data-no-timeline] .gate__box { animation: gate-in 1s linear both }`（`opacity .2→1`・`translateX 0→120px`） | ゲートが iframe で成立するか（箱の左端と不透明度） |

`edit-lint` は PASS（`engine: gpu`）。eligibility は 2 件とも `dom-isolated`
（`reason: dom-isolated-inline-script`）。`--engine auto` の receipt は
`provenance.engine: "gpu"`・`engine_requested: "auto"`・`fallback: null`。

## 4. 実機の数値

再現: `node scripts/run.mjs`（lint → auto → osr）→ `node scripts/sanitize.mjs` →
`node scripts/compare.mjs`。修正前は `page-runtime.js` の `:root` と `data-*` の 3 か所だけを外して
`node packages/render-cut/bin/render-cut.mjs project --engine auto --codec png --out exports/auto-before`
を 1 走し、`node scripts/compare.mjs --gpu exports/auto-before --out compare-before.json` で測った
（製品コードは測後に戻し、`git diff` が空であることを確認）。

`compare.json`（修正後）:

| コマ | 全画面 MAD | スウォッチ矩形 MAD | ゲート矩形 MAD | スウォッチ一辺 auto/osr | 色 auto/osr | ゲート箱の左端 auto/osr |
|---:|---:|---:|---:|---|---|---|
| 1 | 0 | 0 | 0 | 200 / 200 | `#00ff00` / `#00ff00` | 320 / 320 |
| 8 | 0.0065 | 0 | 0.0267 | 200 / 200 | 同上 | 348 / 348 |
| 15 | 0 | 0 | 0 | 200 / 200 | 同上 | 376 / 376 |
| 22 | 0.037 | 0 | 0.1524 | 200 / 200 | 同上 | 404 / 404 |
| 30 | 0 | 0 | 0 | 200 / 200 | 同上 | 436 / 436 |

`compare-before.json`（修正前・同じ入力）:

| コマ | 全画面 MAD | スウォッチ矩形 MAD | ゲート矩形 MAD | スウォッチ一辺 auto/osr | 色（箱の中） auto/osr | ゲート箱の左端 auto/osr |
|---:|---:|---:|---:|---|---|---|
| 1 | 16.45 | 65.81 | 0 | 80 / 200 | `#ff0000` / `#00ff00` | 320 / 320 |
| 15 | 21.56 | 65.81 | 21.02 | 80 / 200 | 同上 | 320 / 376 |
| 30 | 26.80 | 65.81 | 38.79 | 80 / 200 | 同上 | 320 / 436 |

差分の可視化は `diffs/`（gitignore）。ゲート矩形の 0.15 は動く箱の輪郭の subpixel AA で、
位置（左端）は全コマで一致している。

receipt の差（同じ fixture・同じコマ列）:

| 項目 | 修正前 | 修正後 |
|---|---|---|
| `gpu.domLayer.isolated.animation` | `null`（iframe に animation が 1 本も無い） | `{ overlayId: "gated-swatch", count: 1, playState: "paused", currentTimeMs: 966.667, localMs: 966.667 }` |
| `gpu.domLayer.isolated.seeks` | 60 | 60 |
| `gpu.domLayer.isolated.errors` | `[]` | `[]` |

## 5. やらなかったこと / 限界

- `data-akari-params` などの `data-*` を iframe へは写していない（断片側の読み手が無く、OSR も
  シート自身の後処理が container から読むだけ）。`params` はホスト側適用のまま。
- iframe の外側 `#stage` 相当（`#stage` セレクタ依存の CSS、`window.akari.*` の宣言ランタイム）は
  写していない。`dom-isolated` の条件集合が宣言ランタイムを許さないため、宣言付き断片は
  従来経路に落ちる。
- 親 DOM を辿って外側の属性を読む断片は対象外（§2 の残る差）。
- 既存の `dom-isolated` fixture（`test/fixtures/virtual-clock`）の画素は変えていない
  （`[data-akari-active]` / `[data-no-timeline]` を使う断片が入っていないため）。
- 大きなバイナリ（PNG 列・差分画像・生 receipt）はコミットしていない（`.gitignore`）。

## 6. 既定で `dom-isolated` を無効にし、焼く経路へ回す（2026-11-21 追記）

- タスク: 2026-11-21-isolated-optin / ブランチ `task/2026-11-21-isolated-optin` / 起点 `2123df2f9`
- 実機: Electron **39.8.7** / chromium **142.0.7444.265**（§1 と同じ環境。
  `AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は未設定）。
- fixture: `project-optin/`（640×360 / 30fps / 30 コマ・音声なし）。
  `project/`（§3）の 2 断片に、Astra r4 の 3 条件を 1 つにした `r4-combo` と、
  iframe でない DOM 層（`dom`）の比較用 `r4-dom-layer` を足した。
  `r4-dom-layer` は script を持たず静的な `translateZ(40px)` で `css-3d-transform` を立てるため、
  この統合線では `dom` に回る（分岐点では degraded = 全体 OSR だった形）。
- 比較: `--engine auto`（既定） / `--engine auto`（`AKARI_GPU_DOM_ISOLATED=1`） / `--engine osr`。
  数値は `runs-optin.json`・`compare-optin-default.json`・`compare-optin-flag.json`、
  生 receipt は `receipts-optin/`（絶対パスは `<repo>` / `<project>` / `<home>` に置換）。
  再現: `node scripts/run-optin.mjs` → `node scripts/sanitize-optin.mjs` →
  `node scripts/compare-optin.mjs --strict` と
  `node scripts/compare-optin.mjs --gpu exports/auto-flag --out compare-optin-flag.json --label "AKARI_GPU_DOM_ISOLATED=1"`。

### 6.1 判定の入口（I1）

`dom-isolated` の有効・無効は **`packages/overlay-runtime/runtimes.mjs` の `classifyIsolated` 1 か所**
で決める（`domIsolatedEnabled()` が `AKARI_GPU_DOM_ISOLATED === "1"` のときだけ true）。
`eligibility.mjs` は dom エントリと three エントリの両方から同じ関数を呼ぶので、書き出し前の予告
（`render-cut` の `predictExportEngine` と `edit-lint` の export-gate）も同じ判定になる。
無効時は `classifyIsolated` が `null` を返し、分岐点 `567dbf132` の `classify` へ落ちる。

| 断片 | 既定（フラグなし） | `AKARI_GPU_DOM_ISOLATED=1` |
|---|---|---|
| `vars-swatch` / `gated-swatch` / `r4-combo`（インライン script） | `degraded`（`script-runtime` / `script-runtime, animation-timing`） | `dom-isolated`（`dom-isolated-inline-script`） |
| `r4-dom-layer`（script なし・静的 depth） | `dom`（`dom-layer-draw-element`） | `dom`（同じ） |

- 既定の `--engine auto` は 3 件を **部品ベイク** し、`r4-dom-layer` だけを DOM 層で描いた。
  receipt（`runs-optin.json` の R1・`receipts-optin/R1-auto-default-render.json`）:
  `provenance.engine: "gpu"`、`provenance.bake` に 3 件（各 30 コマ・`osrLauncherTier: 2`・`cache: "miss"`）、
  `gpu.domLayer.isolated: { count: 0, seeks: 0, errors: [] }`、実行時 edit の再判定は
  `{ dom: 1, degraded: 0 }`。
- 書き出し前の予告（`edit-lint --json` の `exportGate.line`）も同じ:
  `engine: gpu（ベイク 3 件: vars-swatch, gated-swatch, r4-combo）`。
- フラグ有効時は 3 件が `dom-isolated`（`receipts-optin/R3-auto-flag-gpu-run.json` の
  `domLayer.isolated: { count: 3, seeks: 90, rewinds: 0, errors: [], animation: { playState: "paused", currentTimeMs: 966.667, localMs: 966.667 } }`）。
- `selectBakeCandidates` / `reevaluateAfterBake` は変更していない。焼いた後の再判定は
  R1 のとおり `eligible: true`（`packages/render-cut/test/part-bake-select-optin.test.mjs`）。

### 6.2 I2: 3 条件を持つ断片が焼く経路で OSR と一致する

`r4-combo` はインライン script + `source.vars`（`--r4-accent: #00aaff` / `--r4-size: 90px`）+
断片自身の `:root` 既定値（`#ff0000` / `60px`）+ `box-sizing` 省略の `padding: 10px` +
`animation: r4-slide 1s var(--ease-smooth) both` を持つ。

既定の `--engine auto` と `osr` の可逆 PNG 比較（`compare-optin-default.json`）:

| コマ | combo 矩形 MAD | 色 auto / osr | 外寸 auto / osr | マーカー重心 x auto / osr |
|---:|---:|---|---|---|
| 1 | 0.1401 | `#00aaff` / `#00aaff` | 90 / 90 | 74.63 / 74.63 |
| 8 | 0.1493 | 同上 | 90 / 90 | 87.58 / 87.58 |
| 15 | 0.1511 | 同上 | 90 / 90 | 110.96 / 110.96 |
| 22 | 0.1509 | 同上 | 90 / 90 | 116.77 / 116.77 |
| 30 | 0.1541 | 同上 | 90 / 90 | 118.07 / 118.07 |

最大 MAD 0.1541（床 0.5）、色差 0、寸法差 0px、マーカー重心差 0px。
`source.vars` が `:root` 既定値に勝ち、`box-sizing` は省略でも border-box で 90px になり、
アニメーションは途中のコマ（8 / 15 / 22）でも一致した。焼く経路（OSR で部品だけ焼く）なので
構造的に OSR と同じ絵になる。

`r4-dom-layer`（I4 の比較用・既定でも DOM 層）も同じ比較で矩形 MAD 0・色差 0・寸法差 0px・
マーカー重心差 0px（全 5 コマ）。

既存 R1 の `vars-swatch` は最大 MAD 0.2694・色差 1・寸法差 0px で一致した（スクリプトが足す
白マーカーは焼いた部品の中にあり、両方に出る）。

残る差（この票の範囲外・報告のみ）: `gated-swatch`（`opacity 0.2 → 1` の半透明の箱）は
焼いた部品の半透明画素が OSR とわずかにずれる（矩形 MAD 最大 3.7238、箱の左端の差 0px。
例: 22 コマ目の箱の中の G が auto 145 / osr 193）。部品ベイクの合成は読み取りのみの
`packages/render-cut/**` 側で、この票では直していない。フラグ有効時（iframe）は同じ断片が
MAD 0.1333・左端差 0px で一致するため、従来の R1 のパリティは保たれている。

### 6.3 I3: フラグ有効時は従来どおり（R1）と、フラグ有効時の既知の差

`AKARI_GPU_DOM_ISOLATED=1` の `--engine auto` と `osr` の比較（`compare-optin-flag.json`）:

| 断片 | 矩形 MAD | 色差 | 寸法差 | その他 |
|---|---:|---:|---:|---|
| `vars-swatch` | 0 | 0 | 0px | 一辺 200px が両方（ツマミが届く） |
| `gated-swatch` | 0.1333 | — | — | 箱の左端の差 0px（全 5 コマ） |
| `r4-dom-layer` | 0 | 0 | 0px | マーカー重心差 0px |

`r4-combo` だけはフラグ有効時に **既知の差** として一致しない。Astra r4 の 3 条件が
1 つの断片で同時に出ている:

| 条件 | 既定（焼く経路 = OSR） | フラグ有効（iframe） | 差 |
|---|---|---|---|
| B1: 断片の `:root` 既定値が `source.vars` に勝つ | 背景 `#00aaff`（ツマミ） | 背景 `#ff0000`（`:root` 既定値） | 色差 255 |
| B2: `box-sizing` の既定が無い | 外寸 90px（border-box） | 外寸 80px（60px + padding 20px = content-box） | 10px |
| B3: モーション語彙が無い | マーカーが 74.63 → 118.07 と動く | 71.83 で止まる（animation 宣言が無効） | 22 コマ目で 46.25px |

契約 `docs/contract-2026-08-28-gpu-export-v0.md` §9.1 に「フラグ有効時の既知の差」として
この 3 件を書いた（直さない）。フラグ有効時の R1（ツマミが auto と osr で一致）は上の表の
`vars-swatch` / `gated-swatch` で緑。

### 6.4 I4: iframe でない DOM 層（`dom`）の同じ 3 条件

| 条件 | DOM 層の扱い | 差 |
|---|---|---|
| `source.vars`（ツマミ） | `mountDom` が `entry.vars` を container のインライン style に置く。断片の `:root` は文書ルートなので、より近い container が勝つ（OSR の `renderOverlayNode` と同じ） | なし（既定・フラグ有効とも `r4-dom-layer` の色差 0・寸法差 0px） |
| `box-sizing` 省略 + padding | `#akari-dom-stage, #akari-dom-stage * { box-sizing: border-box; }` が既にある（分岐点 `567dbf132` の時点で存在）。OSR は `fragmentNeedsBoxSizingDefault` が真のときだけ `* { box-sizing: border-box; }` を足す。width/height + padding の形では両方 border-box | なし（`r4-dom-layer` は外寸 110px が両方） |
| モーション語彙 `var(--ease-*)` | **無かった**。OSR は語彙を参照するシートにだけ `motion-vocab.css` を埋め込むが、GPU ページは DOM 層へ供給していなかった | あり → 直した（下記） |

直した内容: `packages/gpu-export/src/page-builder.mjs` が、DOM 層に載る断片
（`dom` runs）のどれかが `var(--ease-` / `var(--anim-duration-` を参照するときだけ、
OSR と同じ条件で `overlay-runtime/src/motion-vocab.css` をページの `<head>` へ埋め込む。
参照しないページのバイトは変えない（`test/page-dom-motion-vocab.test.mjs` が両方を固定）。

実機の前後（`r4-dom-layer` の矩形・マーカー）:

| コマ | 修正前の矩形 MAD | 修正前のマーカー重心 auto / osr | 修正後の矩形 MAD | 修正後のマーカー重心 auto / osr |
|---:|---:|---|---:|---|
| 1 | 0 | 317.5 / 317.5 | 0 | 317.5 / 317.5 |
| 8 | 4.589 | 317.5 / 338.5 | 0 | 338.5 / 338.5 |
| 15 | 4.589 | 317.5 / 376.0 | 0 | 376.0 / 376.0 |
| 22 | 4.589 | 317.5 / 386.0 | 0 | 386.0 / 386.0 |
| 30 | 4.589 | 317.5 / 387.5 | 0 | 387.5 / 387.5 |

修正前は `animation: r4d-slide 1s var(--ease-smooth) both` が無効でマーカーが初期位置に止まり、
修正後は OSR と同じ位置・同じ MAD 0 になった。

残る差（分岐点から既に `dom` だった形・報告のみ）: `#akari-dom-stage *` は ID 詳細度なので、
断片が子孫に `box-sizing: content-box` を **明示** した場合は GPU が勝つ（OSR の `*` は
詳細度 0 なので断片側が勝つ）。width/height + padding で `box-sizing` を省略する形
（Astra B2）は両方 border-box で差が無い。この規則は分岐点にもあるため、この票では変えていない。

### 6.5 この追記でやらなかったこと

- `dom-isolated` の iframe 実装（`page-runtime.js`）は変えていない。Astra r4 の 3 条件は
  フラグ有効時の既知の差として契約に書き、直していない（環境の作り直しは後の票）。
- `gated-swatch` の焼いた半透明画素の差（§6.2 の残る差）は部品ベイクの合成側で、この票の
  読み取り範囲外。数値だけ残した。
- DOM 層の `box-sizing` 明示 content-box の詳細度差（§6.4 の残る差）は分岐点からの既存挙動。
- 大きなバイナリ（PNG 列・生 receipt）はコミットしていない（`.gitignore`）。
  `compare-optin-*.json` の `diffs` は生成していない（数値と配置で足りるため）。
