# 2026-10-22-bake-quality-floor — ベイクの画質床（Station 5-c）

Station 5 で焼いた 4 部品（backface / nested / static / video-part）の矩形 MAD が 1.0 を超えた原因を
13 コマ（0, 30, …, 330, 359）の内訳で切り分け、**色差サブサンプリングの分だけ**を消した。
fixture は Station 5 と同じ 11 部品（内部 `lab/gpu-coresidence` + video-part）。Electron 39.8.7・
ffmpeg 8.1.1・1920×1080 / 30fps / 12 秒。

## 結論（先に）

- **AA は床ではなかった**。ProRes 4444 をそのまま復号して OSR の絵に合成した B は OSR の O と
  矩形 MAD **0.0136（backface）/ 0.0206（nested）**。透明ページと不透明ページのテキスト AA 差は
  ほぼ無い。
- 床は **色 mp4 の yuv420p 色差サブサンプリング**。B → C（現行の `prepareAlphaLayers` の色 mp4 +
  mask）が **1.5593 / 1.5322**。色 mp4 を **CRF 0 の可逆 yuv420p** にしても 1.5551 / 1.5157 で、
  符号化（CRF 6）の寄与は **0.004 / 0.016** だけ。つまりほぼ全部が 4:2:0 の色差。
- 対策は **4444 入力のときだけ色 mp4 を yuv444p（High 4:4:4 Predictive）にする**こと。
  Electron 39 の WebCodecs は `avc1.f40028` を **ソフトウェア復号でサポート**する
  （`codec-probe.json`: `prefer-hardware=false` / `prefer-software=true`）。復号フレームは `I444` に
  なるので、frame-engine の評価器で **RGBA の VideoFrame に 1 度だけ変換**してから既存の合成器へ渡す
  （合成器 `webgl2.ts` は変えない）。
- 結果（13 コマの矩形 MAD 最大、11 部品の実測）:

| 部品 | 変更前 | 変更後 | 判定 |
|---|---:|---:|---|
| css3d-backface | 1.1976 | **0.9061** | < 1.0 ✓ |
| css3d-nested | 1.5229 | **0.8772** | < 1.0 ✓ |
| css3d-static | 0.9181 | 0.7510 | < 1.0 ✓ |
| video-part | 0.9317 | 0.4091 | < 1.0 ✓ |
| 焼かない 9 部品（最大） | 0.0012 | 0.0012 | ≤ 0.3 ✓ |

- GPU 2 走の mp4 SHA-256 は一致（`448b9aeb…`）。bake mov 4 件も 2 回の焼きで SHA 一致。
  他の 9 部品・センチネル 13 コマ × 11 部品は不変（sentinel 失敗 0）。

## 内訳表

`breakdown.json` に 13 コマ × 全部品の生値、`measure-baseline.json` / `measure.json` に測定の生データ。
以下は 13 コマの最大値。O = OSR 可逆 PNG、B = ProRes 4444 を復号して O に合成、C = 現行の
yuv420p 色 + mask を復号して合成、C′ = 色だけ可逆 yuv420p、C444 = 色を yuv444p、G = GPU capture。

| 部品 | O→B（AA） | B→C420 | B→C′（可逆420） | B→C444 | C444→G（合成器） | O→G（変更後） |
|---|---:|---:|---:|---:|---:|---:|
| css3d-backface | 0.0136 | 1.5593 | 1.5551 | 0.8780 | 0.0235 | 0.9061 |
| css3d-nested | 0.0206 | 1.5322 | 1.5157 | 0.8502 | 0.0160 | 0.8772 |

- **和の確認（変更後）**: 0.0136 + 0.8780 + 0.0235 = **0.9151** vs O→G **0.9061**
  （nested: 0.0206 + 0.8502 + 0.0160 = 0.8868 vs 0.8772）。C を 444 にすると C→G が
  「合成器の誤差だけ」になるので、3 項の和が O→G にほぼ一致する。
- **変更前は和が合わない**（backface: 0.0136 + 1.5593 + 0.9781 = 2.551 vs O→G 1.1976）。これは
  G が C420 と同じ色差を持ち、B→C と C→G が同じ誤差を二重に数えるため（MAD は符号を消すので
  三角不等式側に振れる）。「C→G が小さい = 合成器が正しい」ではなく「C と G が同じように間違って
  いる」だった、というのが Station 5 の 1.0 超えの正体。
- 残る 0.88 は **YUV の 1 LSB 往復 + mask の CRF 6**。色を可逆 444 にしても 0.8184 までしか下がらず、
  符号化よりむしろ alpha（mask）の量子化が支配的。今回の目標（< 1.0）には十分なので深追いしない。

### 13 コマの O→G（変更前 → 変更後）

`frames = 0,30,60,90,120,150,180,210,240,270,300,330,359`（部品の窓の外は 0）。

| 部品 | 変更前 | 変更後 |
|---|---|---|
| css3d-backface | 0, 0, 1.1976, 0.9393, 0.7347, 0.8934, 1.1026, 1.1025, 1.1026, 1.1022, 0, 0, 0 | 0, 0, 0.6933, 0.7317, 0.9061, 0.7186, 0.6651, 0.6651, 0.6651, 0.6870, 0, 0, 0 |
| css3d-nested | 0, 0, 1.5220, 1.5220, 1.5220, 1.5220, 1.5220, 1.5220, 1.5220, 1.5229, 0, 0, 0 | 0, 0, 0.8701, 0.8701, 0.8701, 0.8701, 0.8701, 0.8700, 0.8701, 0.8772, 0, 0, 0 |

## 試した手段と採否

| 手段 | 実測（backface / nested） | 採否 |
|---|---|---|
| 色 mp4 を yuv444p（High 4:4:4 Predictive） | B→C444 0.8780 / 0.8502、O→G 0.9061 / 0.8772 | **採用** |
| 色 mp4 を 2 倍解像度の yuv420p（色差を実効フル解像度に） | B→C420x2 1.9106 / 1.8790（リサンプリングで悪化） | 不採用（計測のみ） |
| ベイクを不透明ページで描く | 焼き器に合成前の背景画素が無い | 不採用（AA も 0.02 で不要） |
| 色 mp4 を可逆 444（CRF 0） | B→C444lossless 0.8184 / 0.8476 | 不採用（0.06 の改善にファイルサイズ増） |

## 実装

### `packages/media-bin/src/alpha-intake.mjs`

- `colorPixelFormatFor(source)`: 入力 pix_fmt が `yuva444p*`（ProRes 4444 等）のときだけ `yuv444p`、
  それ以外（alpha webm / png 連番）は従来どおり `yuv420p`。出力バイトは 4:2:0 入力では不変。
- `ensureColor`: 4444 のとき `-pix_fmt yuv444p -profile:v high444`。それ以外は引数も従来と同じ。
- `verifyPair`: 期待 pix_fmt を入力から決める（4444 は yuv444p、それ以外は yuv420p）。
- 以前の版が書いた 420 の色 mp4 を 4444 入力で掴まないよう、MOV の skip 判定では 4444 のときだけ
  既存色 mp4 の pix_fmt を ffprobe で見て、420 なら作り直す。
- `packages/media-bin/test/alpha-intake.test.mjs`: 444 入力が yuv444p になること、webm が
  yuv420p のままであること、古い 420 を 444 に作り直すことを追加（既存テストの期待値は不変）。

### `packages/frame-engine/src/evaluate.ts`（合成器は変えない）

- WebGL の `texImage2D` は `I444` の VideoFrame を直接アップロードできない（実測: direct upload
  失敗 → copyTo も I444 非対応で失敗）。`evaluateFrame` で `I444` のときだけ
  `createImageBitmap` → `new VideoFrame(bitmap)`（RGBA）に変換して合成器へ渡す。
  `webgl2.ts` の direct-upload 判定・合成シェーダ・YUV 経路は 1 行も変えていない。
- 変換した VideoFrame は compose 後に close する（フレームごとのリークなし）。
- `packages/frame-engine/generated/frame-engine.iife.js` を再生成（`node scripts/gen-frame-engine-bundles.mjs`）。

## 検収

- `compare.json`: 焼いた 4 部品の最大 0.9061（< 1.0）、焼かない 9 部品の最大 0.0012（≤ 0.3）、
  GPU 2 走 mp4 SHA 一致、bake mov 4 件の 2 回 SHA 一致、sentinel 失敗 0、差分 PNG 4 枚
  （11,619 / 12,367 / 28,943 / 30,016 B、すべて 100 KB 以下・行ストライド = 幅・読み戻し一致）。
- 走の所要（`runs.json`）: R1 76.9s / R2 239.6s / R3 182.7s / R4 27.2s / R5 70.0s。
  R2 / R3 / R5 は bake キャッシュを消して**毎回焼き直した**（R2 と R3 の mov SHA 一致を確認）。
- テスト:
  - `packages/gpu-export`: **698 pass / 2 skip / 0 fail**（`npm test`）
  - `packages/osr-export`: **280 pass / 0 fail**
  - `packages/render-cut`: **901 pass / 5 fail / 1 skip**。失敗は既知の 5 件
    （`eight v1 fixtures…` / `captions.test.mjs` / `glass-runtime.test.mjs` /
    `layer-audio.test.mjs`（同梱 ffmpeg 不在）/ `vgpu-sheet.test.mjs`）で、Station 5 と同じ基準線。
  - `packages/frame-engine`: **703 pass / 4 skip / 0 fail**（`npm run test:unit`）
  - `packages/media-bin`: **114 pass / 1 fail / 2 skip**。失敗は
    `preview-audio-sidecar-async.test.mjs` の期待キー集合（`actualStartSeconds` の追加）で、
    本タスクの変更外（この worktree のベース 4221f688e で既に不一致）。
  - `assert-zero-readback`: PASS。`gen-frame-engine-bundles.mjs --check`: current。
- 既定経路: gpu-export の既存テストは期待値変更ゼロで 698 pass。webm 入力の色 mp4 は
  yuv420p のまま（新テストで確認）。

## 再現

```sh
node packages/gpu-export/evidence/2026-10-22-bake-quality-floor/scripts/build-fixture.mjs \
  --lab <internal>/lab/gpu-coresidence

# R1 → R2（キャッシュ削除）→ R3（キャッシュ削除）→ R4 → R5
node packages/gpu-export/evidence/2026-10-22-bake-quality-floor/scripts/run.mjs \
  --lab <internal>/lab/gpu-coresidence

node packages/gpu-export/evidence/2026-10-22-bake-quality-floor/scripts/compare.mjs
node packages/gpu-export/evidence/2026-10-22-bake-quality-floor/scripts/sanitize-receipts.mjs
```

- 走は `caffeinate -i`・1 分 load（整数部）< 24 を待つ・Electron 同時 1。`AKARI_OSR_ELECTRON` /
  `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は設定しない。
- `measure.mjs` は `measure-work/bake-baseline` の mov から B / C / C′ / C444 を作り、
  `measure-work/osr-frames` と `gpu-raw/frames` を読む。中間物は `.gitignore` 済み。

## 逸脱・注意

1. **frame-engine の評価器に I444 → RGBA の変換を足した**（契約の所有は「デコーダ設定（必要なら
   最小）」）。合成器（`webgl2.ts`）は変更していない。I444 を直接 `texImage2D` できない以上、
   色差を保ったまま通す最小の場所がここだった。生成 bundle も同時に更新。
2. **2 倍解像度 420 は不採用**。色差は消えるが、ダウンスケールのリサンプリングで矩形 MAD が
   1.91 / 1.88 に悪化した（計測は `measure.json` の `C420x2`）。
3. `media-bin` の 1 fail は本タスク外の基準線（上記）。`render-cut` の 5 fail も Station 5 と同じ既知。
4. 変更前の G は、実装を一時的に戻して同じ fixture・同じキャッシュ済み mov で R5 を 1 回走らせて
   取った（99.6 s）。`measure-baseline.json` がその値。実装を戻した後の最終 R5 は 70.0 s。
