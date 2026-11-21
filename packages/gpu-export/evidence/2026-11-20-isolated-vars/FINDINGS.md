# dom-isolated の断片へ外側の状態（ツマミ）を渡す — 実機 FINDINGS

- タスク: 2026-11-20-merge-fix-r3 / ブランチ `task/2026-11-20-merge-fix-r3` / 起点 `3f0f49a1b`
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
