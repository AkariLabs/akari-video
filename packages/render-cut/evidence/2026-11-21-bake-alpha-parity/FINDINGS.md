# 焼いた部品の半透明が OSR より暗い — 原因・修正・実機（2026-11-21-bake-alpha-parity）

対象: A1（blocker）部品ベイクの半透明。併せて A2（DOM 層のモーション語彙が `entry.vars` を
見ない）と A3（契約の書き分け）を同じ票で直した。数値はすべて本機（Electron 39.8.7 /
Chromium 142.0.7444.265・640×360・30fps）の実測。

- 起点: `7b2c11e2a`（統合線の先端）
- 修正前の実測: `compare-before.json` / `stages-before.json`
- 修正後の実測: `compare.json` / `stages-after.json` / `runs.json`
- 段ごとの実測: `scripts/inspect-stages.mjs`（bake → ProRes → alpha-intake の色 mp4 / mask mp4）
- 画素比較: `scripts/compare-parity.mjs`（auto と osr の可逆 PNG）

## 1. 結論

**原因はアルファの二重乗算**。OSR の capture bitmap（`NativeImage.toBitmap()`）は Chromium の
**乗算済み** BGRA だが、焼き器はそれをそのまま ProRes 4444 へ書いていた。ProRes 4444 の alpha は
**乗算前**（unassociated）で、GPU 側の合成は色 mp4 に mask を **1 回だけ**掛ける。そのため
焼いた部品だけ `色 × alpha × alpha` になり、半透明の画素が OSR の `色 × alpha` より暗くなっていた。
実測はどのパッチでも `auto = osr × alpha`（例: 不透明度 0.75 の `#00ff00` は OSR 191 / 焼いた部品 143）。

直しは**焼く直前の 1 箇所だけ**: ベイクのフレームを乗算前へ戻してから ProRes へ書く
（`packages/osr-export/src/premultiplied.mjs` の `unpremultiplyBgraInPlace`、`bakeMode` のときだけ）。
alpha-intake・合成シェーダ・既定の OSR 出力は変えていない。

## 2. 原因の表（22 コマ目・8bit）

`stages-before.json` の実測。パッチは `project/overlays/patch-swatch.fragment` の 9 枚
（不透明度 0.25 / 0.5 / 0.75 × 白 `#ffffff` / `#00ff00` / 中間灰 `#808080`）と、
`gated-swatch` の動く緑の箱が暗い箱の外へ出た半透明の点（x=520, y=120）。

raw dump（`--dump-frames`）は**エンコーダへ渡す直前**のフレームなので、修正後は変換後の
乗算前の値になる（`stages-after.json`）。Chromium の bitmap 自体は修正前と同じ乗算済みで、
修正前の表がその実測。

| 段 | 何を書くか | 実測（`#00ff00` @0.75） | 実測（白 @0.5） | 実測（gate の半透明 x=520） | 乗算済みか |
|---|---|---|---|---|---|
| OSR の capture bitmap（`paint-bitmap.mjs:178` の `toBitmap()`） | BGRA（Chromium N32 premul） | `0,191,0` / A=191 | `128,128,128` / A=128 | `0,200,0` / A=200 | **乗算済み** |
| ProRes 4444 に書く値（`electron-main.mjs:289` → `encode.mjs:86`） | `prores_ks -pix_fmt yuva444p10le` | `0,191,0` / A=191 | `128,128,128` / A=129 | `0,200,0` / A=201 | **乗算済みのまま** |
| alpha-intake の色 mp4（`alpha-intake.mjs:159` の `format=yuv444p`） | alpha を落とした色だけ | `0,191,0` | `128,128,128` | `0,200,0` | **乗算済みのまま** |
| alpha-intake の mask mp4（`alpha-intake.mjs:304` が `layer.mask` に） | `alphaextract` の gray | 191 | 128 | 200 | alpha そのもの |
| GPU の合成（`webgl2.ts:841`） | `alpha = src.a * maskA * opacity` → `mix(dst, src.rgb, alpha)` | `191 × 191/255 = 143` | `128 × 128/255 = 64` | `200 × 200/255 = 157` | **二重に掛かる** |
| 全体 OSR（正） | ブラウザが 1 回だけ合成した結果 | 191 | 128 | 200 | 1 回 |

合成の式（`packages/frame-engine/src/compositor/webgl2.ts` の layer fragment）:

```glsl
float alpha = clamp(src.a * maskA * opacity * cornerCoverage, 0.0, 1.0);
color = vec4(mix(dst.rgb, blend(dst.rgb, src.rgb), alpha), 1.0);
```

色 mp4 の `src.rgb` は **乗算前**でなければならない（`src.a` は色 mp4 では 1、mask が alpha）。
ProRes が乗算済みだと `mix()` が `P × a` を返し、`P = C × a` なので `C × a²` になる。
観測値がちょうど `osr × alpha` だったのはこの式のとおり。

## 3. 修正

- `packages/osr-export/src/premultiplied.mjs`（新規）: `unpremultiplyBgraInPlace(frame)`。
  alpha 255 の画素は 1 バイトも変えず、alpha 0 は RGB を 0 にし、それ以外は
  `round(v × 255 / a)`（256×256 の参照表）。復元誤差は 8bit の量子化で `255 / (2a)` 以下
  （a = 0.25 で 2、0.5 / 0.75 で 1）。
- `packages/osr-export/src/electron-main.mjs:292`: `bakeMode` のときだけ、`stripStampRow` の直後・
  `frameHashes` と encoder へ渡す前に変換する。stamp 検証は変換前の bitmap で済んでいる。
  既定の OSR（不透明）は `bakeMode` でないので 1 バイトも変えない。
- `packages/render-cut/src/part-bake-cache.mjs`: `BAKE_CACHE_VERSION` を 1 → 2。1 で焼いた mov は
  半透明が暗いので、キーが変わって自動的にミスになる。
- **変えていない**: `encode.mjs` の符号化引数、`media-bin` の色 mp4 / mask mp4 の作り方、
  `frame-engine` の合成シェーダ（→ 生成バンドルの再生成は不要。drift チェックは緑）。

## 4. 実機の数値（床）

床: 半透明パッチ 9 枚の各チャンネルが OSR と ±3 以内（8bit）、矩形 MAD ≤ 1.0。
`gated-swatch` も比較から外さず、ゲート領域の矩形 MAD ≤ 1.0 と箱の左端の差 ≤ 1px を課す
（前の票で使っていたゲートの判定と同じ。±3 の床はパッチに適用する）。

| コマ | パッチ矩形 MAD 前 → 後 | ゲート矩形 MAD 前 → 後 | 全画面 MAD 前 → 後 | パッチ最大色差 前 → 後 | ゲート左端差 前 → 後 |
|---:|---:|---:|---:|---:|---:|
| 1 | 18.3612 → 0.0682 | 0.4133 → 0.1337 | 8.1976 → 0.0673 | 64 → 1 | 0 → 0 |
| 8 | 18.3612 → 0.0682 | 2.0561 → 0.3972 | 8.6539 → 0.1405 | 64 → 1 | 0 → 0 |
| 15 | 18.3612 → 0.0682 | 3.4547 → 0.2318 | 9.0424 → 0.0946 | 64 → 1 | 0 → 0 |
| 22 | 18.3612 → 0.0682 | 4.0038 → 0.4063 | 9.1949 → 0.1430 | 64 → 1 | 0 → 0 |
| 30 | 18.3612 → 0.0682 | 1.2062 → 0.4043 | 8.4178 → 0.1425 | 64 → 1 | 0 → 0 |

`compare-before.json`: **FAIL**（パッチ 18.36 > 1.0、ゲート 4.00 > 1.0、色差 64 > 3）。
`compare.json`: **PASS**（パッチ 0.0682、ゲート 0.4063、色差 1、左端差 0）。

パッチ中心の画素（全 5 コマで同じ。`compare-before.json` / `compare.json`）:

| パッチ | 修正前 auto | OSR | 修正後 auto | 差 |
|---|---|---|---|---|
| 白 @0.25 | 16,16,16 | 64,64,64 | 64,64,64 | 0 |
| `#00ff00` @0.25 | 0,16,0 | 0,64,0 | 0,64,0 | 0 |
| 灰 @0.25 | 8,8,8 | 32,32,32 | 32,32,32 | 0 |
| 白 @0.5 | 64,64,64 | 128,128,128 | 128,128,128 | 0 |
| `#00ff00` @0.5 | 1,64,1 | 0,128,0 | 0,128,1 | 1 |
| 灰 @0.5 | 32,32,32 | 64,64,64 | 64,64,64 | 0 |
| 白 @0.75 | 143,143,143 | 191,191,191 | 191,191,191 | 0 |
| `#00ff00` @0.75 | 0,143,0 | 0,191,0 | 0,191,1 | 1 |
| 灰 @0.75 | 71,71,71 | 96,96,96 | 96,96,96 | 0 |

`gated-swatch` の代表点（22 コマ目）: 焼く前の capture は `0,200,0` / A=200、修正前の ProRes は
同じ乗算済み、合成は `200 × 200/255 = 157`。修正後は ProRes `0,255,0` / A=201、色 mp4 `0,255,1`、
mask 200、合成は OSR と同じ 200 前後（`stages-after.json`）。22 コマ目の緑の箱の中
（x=480, y=120）は auto も osr も G=193 で一致した。

**残る差（隠さない）**: 修正後のゲート内側の最大色差は 4（8 コマ目 x=356,47 / 30 コマ目 x=482,49）。
±3 を 1 だけ超えるが、これは alpha の差ではなく **色 mp4（H.264 4:4:4 CRF6）の圧縮ノイズ**。
同じ点の前後の近傍は G が同じで R/B だけが 1〜4 揺れる（例: `11,113,22` と `9,113,18`）。
パッチ 9 枚の ±3 は満たしており、ゲートは矩形 MAD 0.4063 で床（≤1.0）を満たす。
色 mp4 を可逆にする変更はこの票の所有外（`media-bin` の符号化規則を変える）なので行っていない。

## 5. 赤 → 緑

1. `packages/osr-export/test/premultiplied.test.mjs`（新規・5 本）:
   実装前は `premultiplied.mjs` が無く **赤**（`test/premultiplied.test.mjs` が fail）。
   実装後は 5/5 緑。実測値そのままの `(0,191,0,191) → (0,255,0,191)`、不透明不変、alpha 0、
   全 alpha の量子化上限、長さ検査を固定。
2. `packages/osr-export/test/part-bake.test.mjs` の
   「baking a semi-transparent part keeps straight (unassociated) colour in ProRes 4444」:
   fixture `packages/render-cut/test/fixtures/part-bake/project/overlays/semi-transparent.html`
   （緑 @0.5 / 白 @0.75 / 灰 @0.25）を実際に Electron で焼き、ProRes を復号して画素を見る。
   修正前は **赤**（`green @0.5: G=128, expected straight 255 (alpha 129)`）、修正後は緑。
   `AKARI_GPU_SOFT=1` の CI でも同じ（`soft` を子へ渡す）。

## 6. A2（DOM 層のモーション語彙が `entry.vars` を見ない）

- 直した: `packages/gpu-export/src/page-builder.mjs` の語彙判定を、DOM ラン `entry.html` に加えて
  `entry.vars` の値（container に実際に置く値）も見るようにした。OSR は vars を style へ書いた後の
  nodes を検査するので元から拾えていた（`render-cut/src/rasterize.mjs:210`）。
- テスト: `packages/gpu-export/test/page-dom-motion-vocab.test.mjs` に 2 本追加。
  `source.vars` = `{"--anim-easing":"var(--ease-smooth)"}`・断片は `var(--anim-easing)` だけを参照
  → 語彙が埋め込まれる（修正前は**赤**、修正後は緑）。語彙を参照しない vars では足さない（バイト不変）。

## 7. A3（文書）

`docs/contract-2026-08-28-gpu-export-v0.md`:

- §9.1 の「インライン script を含む断片は degraded（部品ベイクの候補）」に、**`item-keyframes` は
  script の有無より先に `dom` へ分類される**例外を追記（`eligibility.mjs` の優先順。分岐点
  `567dbf132` から不変）。
- §14.1 に「`item-keyframes` を持つ断片は焼き対象にならない」を追記。
- §9 に DOM 層の語彙供給条件（断片 HTML + `entry.vars` の値）を追記（A2）。
- §14.2 に焼くときの alpha 表現（乗算済み → 乗算前・`round(v × 255 / a)`・誤差上限・既定 OSR 不変）を追記。
- §14.6 の `BAKE_CACHE_VERSION` を「現在 2」に更新し、1 の mov を使わない理由を追記。

## 8. 再現

```sh
# 段ごとの表（bake → ProRes → 色 mp4 / mask mp4）
node packages/render-cut/evidence/2026-11-21-bake-alpha-parity/scripts/inspect-stages.mjs --out stages-after.json

# auto と osr の実機比較（edit-lint → auto → osr → compare。receipt は sanitize して receipts/）
node packages/render-cut/evidence/2026-11-21-bake-alpha-parity/scripts/run-parity.mjs
```

`exports/`・`stages/`・`receipts-raw/` は gitignore。`stages-before.json` / `compare-before.json` は
修正前のコードで同じスクリプトを実行して取った（`electron-main.mjs` の 1 行を外しただけ）。

## 9. やらなかったこと

- **fail-safe（半透明の部品を焼かず全体 OSR へ落とす）は使っていない**。原因の段で直し、床を満たした。
- 色 mp4 の符号化（CRF / 可逆化）は変えていない。ゲート内側に残る最大色差 4 はこの経路の圧縮ノイズ。
- `packages/gpu-export/src/page-runtime.js`、`encode.mjs` の符号化引数、`webgl2.ts` の合成式、
  `alpha-intake.mjs` の分離規則は変えていない。
- frame-engine を変えていないので生成バンドルは再生成していない（drift チェックで確認）。
