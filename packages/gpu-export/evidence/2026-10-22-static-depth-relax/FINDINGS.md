# 2026-10-22-static-depth-relax — 静的な depth transform を焼かずに DOM 層で描く（Station 2-b）

`hasAuthoredDepthAnimation` を「**時間で変わる** depth transform だけ」に絞り、Station 5 の 11 部品
fixture（1080p30・12 秒）で `--engine auto` の `provenance.bake` が **4 件 → 2 件**になること、
css3d-static / css3d-nested が DOM 層（条件 `css-3d-transform`）で描かれて OSR 対比の矩形 MAD が
**≤ 0.3**、他の部品が不変、GPU 2 走の mp4 が SHA 一致することを実機（Electron 39.8.7）で確かめた。

## 結論

- **`provenance.bake` は 2 件**（`css3d-backface`・`video-part`）。css3d-static / css3d-nested は
  `dom`（reason `dom-layer-draw-element`・条件 `css-3d-transform`）で、もう焼かれない。
  `engine: gpu` で完走し `gpu_forced` なし・焼いた後の degraded 0・`verify: pass`。
- **CSS 3D の 2 部品は OSR とほぼ同一**: css3d-static 矩形 MAD **0.1255**、css3d-nested **0.2224**
  （13 コマの最大。Station 0 の 0.1254 / 0.2223 と同じ）。どちらも 13 コマのうち部品が見えている
  コマでは値が一定（下記）。
- **焼いた 2 部品は Station 5-c（`2026-10-22-bake-quality-floor`）と同じ値**: backface **0.9061**、
  video-part **0.4091**（13 コマの最大）。bake mov の SHA-256 も Station 5 と同一
  （`06f83c35…` / `1d2d835b…`）。判定は変わっていないので、焼きの中身は 1 バイトも変わらない。
- **GPU 2 走の mp4 は SHA-256 一致**（`e491a5c0…5bbddb`・10,039,282 B・`--bake-cache off` で 2 走）。
- **bake 段の所要は 41.7 秒**（R3・backface 17.4 s / video-part 24.2 s）。Station 5-b R1 の 4 件
  75.6 秒（static 19.4 s / nested 16.8 s / backface 16.5 s / video 22.9 s）と比べて **2 本ぶん
  減った**（残り 2 件は同水準）。R2 は走らせたときの load が高く（22.1/3 コア）bake が膨らんだ
  （110.2 s）ので、load の近い R3（18.5）を比較に使った。
- 焼かない 9 部品（3D・iframe・canvas ×2・inlined-assets・static-sprite・sweep）は最大 **0.0012** で
  従来どおり。センチネル 13 コマ × 11 部品すべて一致（失敗 0）。帯（sweep）の位置誤差も 0 コマ。

## 測定結果（13 コマの矩形 MAD 最大）

| 部品 | 区分 | 矩形 MAD | 判定 |
|---|---|---:|---|
| three-scene | 焼かない（three） | 0 | ≤0.3 ✓ |
| css3d-static | **DOM 層（この票で 4 件 → 2 件のうちの 1 つ）** | **0.1255** | ≤0.3 ✓ |
| css3d-nested | **DOM 層（同上）** | **0.2224** | ≤0.3 ✓ |
| css3d-backface | 焼く（backface） | 0.9061 | ≤1.0 ✓（Station 5-c と同一） |
| iframe-srcdoc | 焼かない（dom） | 0.0001 | ≤0.3 ✓ |
| canvas-2d | 焼かない（dom-isolated） | 0.0002 | ≤0.3 ✓ |
| canvas-webgl | 焼かない（dom-isolated） | 0.0001 | ≤0.3 ✓ |
| inlined-assets | 焼かない（same） | 0 | ≤0.3 ✓ |
| static-sprite | 焼かない（same） | 0.0012 | ≤0.3 ✓ |
| css-anim-sweep | 焼かない（dom） | 0 | ≤0.3 ✓ |
| video-part | 焼く（media-element） | 0.4091 | ≤1.0 ✓（Station 5-c と同一） |

- css3d-static は部品が可視の 11 コマ（30, 60, …, 330）すべて 0.1255、css3d-nested は 8 コマ
  （60, …, 240）すべて 0.2224。コマによる揺れが無いので、静的変形の描き方が OSR と同じである。
- 全画面 MAD の最大は 0.1302（部品の矩形を含む）。焼いた矩形を除いた残差の最大は 0.0762
  （背景のベース映像を含む）。`compare.json` の `raw.perFrame` に 13 コマぶん。
- 差分 PNG は 2 枚（`diffs/`・原寸クロップ・行ストライド = 幅・読み戻しバイト一致を `compare.mjs`
  が assert）。`css3d-static-frame-060.png` 9,506 B / `css3d-nested-frame-060.png` 10,398 B（各 100 KB 以下）。
  4 倍ゲイン（`differenceImage` の既定）で、光っているのは**カードの縁・角丸・文字の輪郭**だけ
  （差の出る x 範囲は static 121–408 / nested 55–488 = カードの内側）。面の内部色は差 0。
  表示上の MAD（0.50 / 0.88）÷4 が上の表の 0.1255 / 0.2224 と一致する。

## 「backface / video は Station 5 と同じ値」について（差の理由）

契約は backface / video-part の MAD を Station 5（`2026-10-21-part-bake`）と同じ値としているが、
実測は Station 5 の 1.1976 / 0.9317 ではなく **0.9061 / 0.4091** で、これは Station 5-c
（`2026-10-22-bake-quality-floor`）が焼いた色 mp4 を yuv420p → **yuv444p** に変えた後の値と
**小数 4 桁まで一致**する。基準線（`ad8d08edf`）には 5-c が既に合流しているので、この 2 値は
この票の判定変更では動かない（bake mov の SHA-256 が Station 5 と同一であることも同じ結論を支える）。
「Station 5 と同じ」は**同じ基準線で同じ**の意味に読み替えた。判定経路は不変（backface は
`css-3d-backface-hidden`、video-part は `media-element`）。

## 所要（load つき）

| 走 | 内容 | 秒 | コマ/秒 | load（開始前・待ち） |
|---|---|---:|---:|---|
| R1 | ① `--engine osr --codec png`（比較の基準） | 29.5 | 81.9 ms/コマ | 21.0・0 s |
| R2 | ② `--engine auto --bake-cache off`（1 走目） | 243.6 | 676.7 ms/コマ | 22.1・60 s 待ち |
| R3 | ③ ② をもう 1 走 | 215.2 | 597.8 ms/コマ | 18.5・120 s 待ち |
| R4 | ④ ② の capture 13 コマ | 105.1 | — | 22.9・0 s |

- bake 段（R3 受領書）: backface 17,442 ms / video-part 24,208 ms、合計 **41,650 ms**。
  Station 5-b R1 は 4 件 75,583 ms（static 19,432 / nested 16,818 / backface 16,467 / video 22,866）。
  残った 2 件はほぼ同値で、消えた 2 件（36,250 ms）だけが減った。
- R1 が 29.5 秒と速いのは、基準線に合流した `png encode workers`（`2026-10-22-png-encode-workers`）
  の効果で、Station 5 の 100.7 秒とは比べられない（コマ数・解像度は同じ 360 コマ）。
- 実行時の load は 18.5–22.9（3 コア）で高く、GPU/OSR 走の秒数は同じ条件の Station 5 と
  単純比較できない。**bake 段の ms は load の近い R3 で比較した**（R2 は load 22.1 で膨らんだ）。
  load 1 分の整数部 < 24 の gate は全走で満たした（待ちは 0 / 60 / 120 / 0 秒、上限 10 分は未達）。
- Electron は常に同時 1 本（走の前に `pgrep -f "Electron.app/Contents/MacOS/Electron"` が空になるまで
  待つ）。`AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` などの env は設定しない
  （`run.mjs` が子の env から外す）。`caffeinate -i` で包む。

## 判定の変更（`hasAuthoredDepthAnimation`）

`packages/gpu-export/src/eligibility.mjs`。

- **true（degraded）**: `@keyframes` の中で transform に depth がある / `transition(-property)` が
  transform（または all）を含み、inline style か `<style>` のどこかに depth transform がある /
  同じ宣言ブロック（inline style を含む）に `animation` と depth transform が同居する /
  script が `.animate()` の引数に depth を渡す / script が `style.transform`（`.webkitTransform`・
  `style["transform"]`・`setProperty("transform")`・`style.cssText`）を書き換え、書かれる値か
  文書のどこかに depth がある。
- **false（DOM 層）**: inline style / `<style>` の**静的**な `translateZ` / `rotateY` / `perspective` /
  `preserve-3d` の入れ子だけの部品。条件 `css-3d-transform` は `DOM_LAYER_CONDITIONS` にあるので
  `dom` に落ちる（`runtimes.mjs` は変えていない）。
- backface（`backface-visibility: hidden` + depth）の判定（`hasBackfaceHiddenWithDepthTransform`）は
  不変。`item.keyframes` の depth も従来どおり degraded。
- 巨大な CSS（24 MiB の data URI）でも動くように、宣言ブロックの走査は正規表現の捕捉ではなく
  手で括る（V8 は数 MiB の捕捉でスタックを使い切る。実装中に `eligibility-large-html` が
  `Maximum call stack size exceeded` を出したため）。

## 期待値を変えたテスト（意図した変更）

「静的 depth = degraded」を固定していたものだけ。golden / sha256 は変えていない。

| テスト | 変更前 | 変更後 | 理由 |
|---|---|---|---|
| `eligibility.test.mjs`「depth transforms in CSS animations degrade while static inline depth uses the DOM layer」（旧題: …inline styles degrade…） | inline style の静的 depth が `eligible: false`、`transform-style:preserve-3d` が `eligible: false` | `dom`（条件 `css-3d-transform`） | 本票の目的そのもの。Station 0 の実測で DOM 層が GO |
| `eligibility-large-html.test.mjs` の参照実装 `referenceDepthAnimation`（旧 `oldDepthAnimation`） | inline style の静的 depth でも true | 時間で変わる depth だけ true（本実装と同じ規則の独立した参照） | 旧参照は旧い仕様を固定していた。ランダム HTML との同値テスト（スキャナの壊れ検出）はそのまま残す |

追加したテスト（`css-3d-eligibility.test.mjs`）: 静的 translateZ / rotateY / preserve-3d 入れ子 → `dom`、
keyframes の rotateY / transition: transform + depth / animation + depth / script の書き換え → `degraded`
（reason `css-3d-transform`）、backface + depth → `degraded`（不変）。

render-cut の part-bake / export-gate と edit-lint の export-gate の fixture は、予告のベイク件数を
静的な depth に依存させていない（part-bake の backface fixture は `backface-visibility:hidden` で、
edit-lint の overlay-motion-rules は keyframes で degraded）ため**変更なし**。akari-launcher の
vendored edit-lint テストも期待値は `["backface"]` のままで通る。

## 再現

```sh
# 内部 lab の 10 部品を lavfi から作り、video-part を足す（fixture-work/ は gitignore）
node packages/gpu-export/evidence/2026-10-22-static-depth-relax/scripts/build-fixture.mjs \
  --lab <internal>/lab/gpu-coresidence

# ① OSR PNG / ② auto（--bake-cache off）/ ③ auto（もう 1 走）/ ④ capture 13 コマ
node packages/gpu-export/evidence/2026-10-22-static-depth-relax/scripts/run.mjs \
  --lab <internal>/lab/gpu-coresidence

node packages/gpu-export/evidence/2026-10-22-static-depth-relax/scripts/compare.mjs
node packages/gpu-export/evidence/2026-10-22-static-depth-relax/scripts/sanitize-receipts.mjs
```

- 出力は `fixture-work/`・`gpu-raw/`・`logs/`（gitignore）。receipt は `receipts/` に絶対パスを
  `<public>` / `<evidence>` / `<fixture>` / `<home>` へ置換して保存。
- `run.mjs` は各走の前に fixture を作り直し、1 分 load（整数部）< 24 と「Electron が 0 本」を
  フォアグラウンドで待つ（どちらも上限 10 分）。`--only=R1,...` で 1 走だけ回せる。

## 契約との差・注意

1. 走の番号: 契約の ①②③④ をそのまま R1–R4 にした（Station 5 の R1–R5 とは番号が違う）。
   ① は PNG のみ（契約どおり）。h264 の OSR 走はこの票では走らせていない（比較は可逆 PNG 同士）。
2. 差分 PNG は 2 枚（契約の上限 2 枚）。焼かなくなった css3d-static / css3d-nested を選んだ
   （焼いた 2 部品の差分は Station 5-c の evidence にある）。
3. backface / video-part の MAD は Station 5 ではなく Station 5-c の値と一致する（上記）。
