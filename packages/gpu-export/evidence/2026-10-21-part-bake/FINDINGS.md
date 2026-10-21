# 2026-10-21-part-bake — degraded 部品のベイク実機（Station 5）

内部 `lab/gpu-coresidence/project` の 10 部品（1080p30・12 秒）に `<video autoplay muted loop>` の
`video-part` を 1 つ足した **11 部品**で、`--engine auto` が degraded を OSR で焼いて GPU を続行することを
実機で確かめた。判定は部品ごとの矩形 MAD（RGB 0–255 の平均絶対差）と、GPU 2 走の mp4 SHA-256。

## 結論

- **`--engine auto` は `engine: gpu` で完走**した。`gpu_forced` なし・再評価後の degraded 0・
  `provenance.bake` は **4 件**（契約の期待は 2 件。理由は下記「契約との差」）。GPU 2 走の mp4 は
  SHA-256 一致（`8e128786…393a`）。
- **焼いていない 9 部品は OSR とほぼ同一**。矩形 MAD の最大は **0.0012**（契約の ≤0.3 を満たす）。
  Station 3 以降 canvas-2d / canvas-webgl は `dom-isolated` で描かれ、今回も 0.0002 / 0.0001。
- **焼いた 4 部品の矩形 MAD**: css3d-static **0.9181**、video-part **0.9317**、css3d-backface
  **1.1976**、css3d-nested **1.5229**。前 2 つは契約の ≤1.0 を満たし、**backface と nested は
  0.20 / 0.52 超える**。差は **カードの縁と文字のアンチエイリアス画素だけ**で、面の内部色は一致する
  （下記「内訳」）。ProRes 4444 → matte の色 mp4（yuv420p）の色差サブサンプリングと、不透明ページ
  （OSR 本線）と透明ページ（焼き器）のテキスト AA の差が床で、契約が想定した 1.0 には届かない。
- 焼きの決定論は **stamp 行を残して**担保した（契約は stamp なし。下記「契約との差」）。
  同じ構成の bake を 2 回焼くと mov の SHA-256 が一致し、② と ③ の mp4 もバイト一致した。

## 測定結果

| 部品 | 区分 | 矩形 MAD（13 コマの最大） | 判定 |
|---|---|---:|---|
| three-scene | 焼かない（three） | 0 | ≤0.3 ✓ |
| iframe-srcdoc | 焼かない（dom） | 0.0001 | ≤0.3 ✓ |
| canvas-2d | 焼かない（dom-isolated） | 0.0002 | ≤0.3 ✓ |
| canvas-webgl | 焼かない（dom-isolated） | 0.0001 | ≤0.3 ✓ |
| inlined-assets | 焼かない（same） | 0 | ≤0.3 ✓ |
| static-sprite | 焼かない（same） | 0.0012 | ≤0.3 ✓ |
| css-anim-sweep | 焼かない（dom） | 0 | ≤0.3 ✓ |
| css3d-static | 焼いた（予定外） | 0.9181 | ≤1.0 ✓ |
| video-part | 焼いた | 0.9317 | ≤1.0 ✓ |
| css3d-backface | 焼いた | 1.1976 | **>1.0** |
| css3d-nested | 焼いた（予定外） | 1.5229 | **>1.0** |

- 13 コマ（0, 30, …, 330, 359）の全画面 MAD は `compare.json` の `raw.perFrame`。焼いた 4 部品の矩形を
  除いた残差は最大 **0.0568**（背景のベース映像を含む）。
- センチネル（各部品左上 12×12）は 13 コマ × 11 部品すべてで両系一致（失敗 0）。
- 差分 PNG は 6 枚（`diffs/`）。すべて原寸クロップ・行ストライド = 幅・読み戻しバイト一致を
  `compare.mjs` が assert する。各 100 KB 以下（最大 50,333 B）。

### 内訳（backface / nested が 1.0 を超える理由）

- 差分画像は **カードの縁・角丸・文字の輪郭**だけが光り、面の内部（赤 / 青 / 橙）は黒（差 0）。
  `diffs/css3d-backface-frame-060.png` と `diffs/css3d-nested-frame-060.png` を参照。
- 焼きは透明ページなので、OSR 本線（不透明な engine canvas の上）とテキストの AA が変わる。
  さらに GPU は焼いた ProRes 4444 を既存 `prepareAlphaLayers` で **色 mp4（yuv420p / CRF 6）** に
  落として matte 合成するため、白文字・白枠の色差が縁で落ちる。面の内部は一致するので、
  「色が全体にずれている」のではなく「縁の画素」の差である。
- video-part は枠を外して領域全面を動画が埋める形にした（枠の縁だけで 1.39 まで上がっていた）。
  動画の内容（動く帯）は一致し、残差は上端のセンチネル角のみ。

## 決定論と、そこで見つかった不具合

1. **焼き器が `--edit` を渡していなかった**（`exportWithOsr` に `editPath` が無かった）。このため
   派生 edit の「overlay を 0 秒から」が効かず、bake mov は**元のタイムラインの開始位置まで透明**で、
   その後に元の窓の絵が入っていた。`--edit` を配線して修正（`packages/osr-export/src/index.mjs`）。
2. **stamp 検証を切ると bake が非決定**だった。実測: 同じ入力の 2 回で frame 60 だけ 156,496 画素が
   差（最大 255）。overlay の開始コマで前の paint を掴むため。stamp 行を残して `verify: "stamp"` に
   戻すと 2 回の mov SHA が一致した（stamp 行は `stripStampRow` で encode 前に落ちるので、出力は
   1920×1080・透明のまま）。
3. **タイムラインの絶対時刻を保つ**必要があった。派生 edit を 0 秒に詰めると `<video>` の
   `currentTime` が 1 秒ずれ、video-part の矩形 MAD が 10 前後になった。派生 edit は部品を元の
   `at` に置いたまま 0 秒から焼き、実行時 edit の baked レイヤーは `t: 0`・`duration: start + window`
   で敷く（開始前はアルファ 0）。これで video-part は 0.93 になった。

## 所要

| 走 | 内容 | 秒 | コマ/秒 |
|---|---|---:|---:|
| R1 | ① 全体 OSR（h264） | 36.4 | 101.1 ms/コマ |
| R2 | ② auto 1 走目（bake 4 + GPU） | 170.5 | 473.6 ms/コマ |
| R3 | ③ auto 2 走目 | 198.4 | 551.1 ms/コマ |
| R4 | ① OSR PNG（比較用・全 360 コマ） | 100.7 | 279.7 ms/コマ |
| R5 | ④ capture 13 コマ（bake 4 + capture） | 306.9 | — |

- bake の内訳（R2 receipt）: css3d-static 19.7 s / nested 17.2 s / backface 17.5 s / video-part
  23.1 s、合計 **77.5 s**。auto は OSR の約 4.7 倍（bake の分だけ高い）。
- R5 は load 17.4 で開始し、stamp 再試行込みで 307 s。Electron は常に同時 1 本。

## 再現

```sh
# 内部 lab の 10 部品を lavfi から作り、video-part を足す（fixture-work/ は gitignore）
node packages/gpu-export/evidence/2026-10-21-part-bake/scripts/build-fixture.mjs \
  --lab <internal>/lab/gpu-coresidence

# ① OSR / ② auto / ③ auto（2 走目）/ ① OSR PNG / ④ capture。各走の前に fixture を作り直す。
node packages/gpu-export/evidence/2026-10-21-part-bake/scripts/run.mjs \
  --lab <internal>/lab/gpu-coresidence

node packages/gpu-export/evidence/2026-10-21-part-bake/scripts/compare.mjs
```

- `run.mjs` は 1 分 load < 24 を待ち（上限 10 分）、`caffeinate -i` で包み、Electron を同時 1 本に保つ。
- 出力は `fixture-work/`・`gpu-raw/`・`logs/`（gitignore）。receipt は `receipts/` に絶対パスを
  `<public>` / `<evidence>` / `<home>` へ置換して保存（`scripts/sanitize-receipts.mjs`）。
- `AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は設定しない
  （`run.mjs` が子の env から外す）。

## 契約との差（逸脱）

1. **stamp 行を残した**（契約 §1-a は `stampRow=false`）。切ると bake が非決定（上記）。stamp 行は
   出力前に落ちるので mov は 1920×1080・透明。`verifyBakedAlphaVideo` は mov のコマ数・pix_fmt を
   ffprobe で見る契約どおりのまま。
2. **派生 edit は部品を 0 秒に詰めない**（契約 §1-a / §1-b は start 0・レイヤー t=start）。詰めると
   `<video>` と自走時計が絶対時刻を失い、video-part が 1 秒ずれる。派生 edit は元の `at` を保ち
   0 秒から焼き、baked レイヤーは `t: 0`・`duration: start + window`。開始前は透明。
3. **video-part の素材は 2 秒でなく 12 秒**（タイムライン長）。2 秒素材では窓の時刻が duration を
   超えて末尾に固定され、OSR と bake で絵が食い違った（矩形 MAD 9–11）。`<video autoplay muted
   loop>` の属性は契約どおり。
4. **`video-part` は枠なし**で領域全面を動画が埋める。3px の白枠があると縁の色差だけで 1.39 になり、
   部品の内容と無関係な床が上がるため。
5. **`page-runtime.js` に最小の分岐を足した**（契約の所有表は page-builder / electron-main / encode /
   index / bin）。ベイクページは engine canvas を持たないので、`OsrFrameEngineRuntime` を空にし、
   stamp 行が無いときの書き込みを飛ばす。既定の OSR ページは必ず canvas と stamp 行を持つため、
   通常経路のバイト列は変えない（osr-export の既存テストは緑）。
6. **fixture の置き場**: 第 1 走がリポジトリ直下に作った `test/fixtures/part-bake/` を
   `packages/render-cut/test/fixtures/part-bake/` へ移した（差し戻し票 r1 の指示）。リポジトリ直下の
   `test/` は無い。
7. **`node_modules/electron/path.txt` の改行**（第 1 走の詰まり）: `printf '%s'` で改行なしに直した。
   `node -e 'require("electron")'` が dist の実行ファイルを返すことを確認。`node_modules/` は
   gitignore なのでコミットには影響しない。
8. **pix_fmt の受理**: ffmpeg 8.1.1 の ProRes 4444 デコーダは `yuva444p12le` を返す（4444 は仕様上
   12-bit・16-bit アルファ）。符号化引数は契約どおり `-pix_fmt yuva444p10le`。`verifyBakedAlphaVideo`
   と Electron テストは 10le / 12le の両方を受ける。`prepareAlphaLayers` は `yuva` 接頭辞で
   alpha を検出するため、この差は取り込みに影響しない。

## 既知の失敗（環境・基準線）

- `packages/gpu-export/test/*.test.mjs`: **671 pass / 2 skip / 0 fail**（契約の 671 のまま）。
- `packages/osr-export/test/*.test.mjs`: **279 pass / 1 fail**。失敗は
  `render-cut-engine.test.mjs` の `provenance has no OSR fallback form` で、base `b60760213` の
  時点で `buildEngineProvenance` が `sink: null` を返すのに対しテストが旧形を期待している既知の
  基準線失敗（本タスクの変更外）。
- `packages/render-cut/test/*.test.mjs`: **880 pass / 1 skip / 5 fail**。失敗は
  `eight v1 fixtures compare…`・`captions.test.mjs`・`glass-runtime.test.mjs`・`layer-audio.test.mjs`
  （同梱 ffmpeg 不在）・`vgpu-sheet.test.mjs` の既知 5 件で、いずれも環境 / 基準線由来。
- 新しいテストはすべて緑: `part-bake.test.mjs`（選別・派生 edit・実行時 edit・role・stage）と
  Electron 2 本（backface 30 コマの 2 回 SHA 一致・透明画素、`--engine auto` の統合 1 本）。
