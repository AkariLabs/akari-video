# 2026-10-22-bake-mask-floor — ベイクの残りの床（mask の量子化）を測る（Station 5-d）

Station 5-c が「残る 0.88 は YUV の 1 LSB 往復 + mask の CRF 6」と推定したのを受け、
mask を可逆（CRF 0）・full-range（gray/yuvj420p）にしたときの差を 13 コマ × 4 部品で測った。
結論は **mask は既に full-range で、CRF 6 の alpha 誤差も 0.002 程度。床は mask ではなく
色 mp4 の 8-bit YUV 4:4:4 往復**だった。0.3 以下に届く mask の手段は無いため、
**production の符号化は変更していない**（PASS_WITH_DEVIATIONS）。

- 起点: `0628340cd`（統合線）・Electron 39.8.7・ffmpeg 8.1.1・1920×1080 / 30fps / 12 秒
- fixture: Station 5 と同じ 11 部品（内部 `lab/gpu-coresidence` + video-part）
- 計測は符号化済み variant を復号して合成する（符号化込みで比較しない）。B は
  ProRes 4444 をそのまま復号して OSR の O に合成した基準。

## 結論（先に）

1. **現行 mask は既に full-range**。`skills/analyze-footage/bin/person-matte/mask-format.mjs` は
   `MASK_FORMAT = "gray-h264-fullrange"` / `-color_range pc` で、ffprobe は `yuvj420p` / `pc`。
   したがって契約表の **C″（mask を full-range にしたもの）は現行 C444 と同一**。
2. **mask の可逆化は効かない**。mask の alpha 面 MAD は CRF 6 で 0.0023–0.0041、CRF 0 で
   0.0004。合成後の B→C は backface **0.8769 → 0.8768**、nested / static / video は変化なし。
3. **床は色**。色だけ可逆 444（mask は現行 CRF 6）にすると backface 0.8769 → **0.8172**、
   nested 0.8478 → 0.8450。それでも 0.3 には遠い。暗い平坦色（overlay の背景 `#111827` =
   B(17,24,39) が C(16–18,23–24,38) になる）が領域の大半を占め、1–2 LSB の差が MAD 0.8 程度に
   なるためで、8-bit YUV 4:4:4 の往復そのものが床。
4. **0.3 以下に届く組み合わせは無い**（最小は C⁗ = 両方可逆でも backface 0.8172 / video 0.4306）。
   0.3 には 10-bit 以上の色か RGB 経路が必要で、本契約の所有（mask の符号化）の外。
5. よって **mask の符号化は変更しない**。現行 full-range CRF6 を維持し、4:2:0 入力の出力バイトも
   不変。mask が limited に退行しないよう `color_range=pc` を固定する検査だけを足した。
6. 実測の受理状況（起点 `0628340cd`）: 焼かれるのは **backface / video-part の 2 件**
   （Station 2-b で static / nested は DOM 層へ移った）。backface **0.9061** / video-part
   **0.4091** で ≤1.0 だが ≤0.3 ではない。焼かない 9 部品の最大は **0.2224**（≤0.3）。
   GPU 2 走の mp4 SHA と 2 回の bake mov SHA は一致。

## 内訳表（13 コマの矩形 MAD 最大）

C444 = 現行（色 yuv444p CRF6 + mask full-range CRF6）、C′ = mask を可逆 yuv420p **limited**、
C″ = mask を gray/full-range CRF6、C‴ = mask 可逆 + full-range、C⁗ = 色 yuv444p CRF0 +
mask 可逆 + full-range。`alpha` は mask の alpha 面だけの B との MAD（0–255）。

| 部品 | B→O（AA） | B→C444 | B→C′ | B→C″ | B→C‴ | B→C⁗ | alpha CRF6 / CRF0 |
|---|---:|---:|---:|---:|---:|---:|---:|
| css3d-backface | 0.0160 | 0.8769 | 0.8771 | 0.8769 | 0.8768 | **0.8172** | 0.0023 / 0.0004 |
| css3d-nested | 0.0275 | 0.8478 | 0.8481 | 0.8478 | 0.8478 | **0.8449** | 0.0023 / 0.0004 |
| css3d-static | 0.0205 | 0.7242 | 0.7244 | 0.7242 | 0.7242 | **0.7182** | 0.0041 / 0.0004 |
| video-part | 0 | 0.4092 | 0.4092 | 0.4092 | 0.4092 | **0.4306** | 0 / 0 |

- C′ の alpha MAD は **0.9988**（limited の 16..235 を生の luma として読むため）。現行が
  full-range であることの裏返しで、limited に落とすと合成が 1 弱暗くなる。
- 色だけ可逆 444（mask は CRF6）: backface 0.8172 / nested 0.8450 / static 0.7183 /
  video 0.4306。mask 可逆との差は 0.0001 以下。
- 13 コマの生値は `mask-measure.json`、variant の bytes / 所要は `variants.json`。

## mask / 色 variant のサイズと所要（4 部品）

| variant | backface | nested | static | video-part |
|---|---:|---:|---:|---:|
| color420 CRF6 | 383,371 B / 3.2s | 275,460 B / 2.9s | 276,011 B / 3.3s | 57,889 B / 3.6s |
| color444 CRF6 | 361,133 B / 4.4s | 333,276 B / 4.2s | 321,904 B / 4.8s | 57,913 B / 4.7s |
| color444 CRF0 | 1,015,535 B / 4.8s | 433,153 B / 4.5s | 599,503 B / 5.3s | 232,683 B / 5.1s |
| mask full-range CRF6（現行） | 34,449 B / 1.7s | 34,425 B / 1.8s | 41,589 B / 2.1s | 32,059 B / 2.0s |
| mask full-range CRF0 | 32,330 B / 1.8s | 32,362 B / 1.9s | 38,412 B / 2.2s | 31,922 B / 2.2s |
| mask gray CRF6 | 27,185 B / 1.3s | 27,188 B / 1.3s | 30,729 B / 1.6s | 28,241 B / 1.5s |
| mask limited CRF6 | 34,585 B / 1.5s | 34,649 B / 1.6s | 41,856 B / 2.0s | 32,289 B / 1.8s |

- mask の可逆化はバイトを **6% 減らす**（CRF 0 の方が小さい。mask がほぼ 0/255 の平坦だから）。
  ただし high444 profile になり、alpha の利得は 0.0001。**採用しない**。
- 復号形式: `-pix_fmt gray` は ffmpeg が **yuvj420p / High / pc** で出力し、現行 mask と同じ
  WebCodecs 復号経路（実機 R5 が現行 mask で成功）。CRF 0 は **High 4:4:4 Predictive** になるが
  採用しないため Electron 側の追加対応は不要。`isConfigSupported` の個別 probe は足していない。

## 実測の受理（Station 5 の 4 走）

- 走: R1（OSR h264）98.9s / R2（auto 1 回目・bake あり）91.0s / R3（auto 2 回目・
  bake キャッシュ削除）89.9s / R4（OSR 可逆 PNG）28.2s / R5（capture・bake キャッシュ削除）
  80.8s。`runs.json`。
- 焼かれた部品は **backface / video-part の 2 件**（`receipts/R2.json` の `provenance.bake`）。
  static / nested は Station 2-b の DOM 層移行で degraded ではなくなった。
- 11 部品 + 帯の矩形 MAD（`compare.json`）:

  | 部品 | 焼き | 最大矩形 MAD |
  |---|---|---:|
  | css3d-backface | bake | **0.9061** |
  | video-part | bake | **0.4091** |
  | css3d-static | 直接 | 0.1255 |
  | css3d-nested | 直接 | 0.2224 |
  | 他 7 部品（three-scene / iframe / canvas-2d / canvas-webgl / inlined / static-sprite / sweep） | 直接 | ≤ 0.0012 |

- GPU 2 走の mp4 SHA-256 は一致: `e491a5c0ff64ca5383d480696220c2a4a5c6aa92b59f804b3fcc84ea3b5bbddb`。
- bake mov の 2 回 SHA 一致: backface `06f83c35…` / video-part `1d2d835b…`。
- sentinel 失敗 0。差分 PNG 2 枚（11,619 / 12,367 B、100 KB 以下・読み戻し一致）。

## 採否

| 手段 | 実測 | 採否 |
|---|---|---|
| mask を full-range に | 現行と同一（`yuvj420p` / `pc`） | 変更なし（既にそう） |
| mask を可逆 CRF 0（full-range） | B→C 0.8768 / 0.8478 / 0.7242 / 0.4092、alpha 0.0004 | **不採用**（利得 0.0001・high444 化） |
| mask を limited に | alpha 0.9988 悪化 | 不採用 |
| 色を可逆 444 | B→C 0.8172 / 0.8450 / 0.7183 / 0.4306 | 不採用（5-c と同じ・0.3 に届かない） |
| 色を可逆 + mask 可逆 | 0.8172 / 0.8449 / 0.7182 / 0.4306 | 不採用（同上） |

`MASK_CRF` / `MASK_FORMAT` は触らない。`person-matte` の mask 形式も不変。4:2:0 入力の
`alpha-intake` 出力も不変（production のコード変更なし）。

## 検収

- `packages/gpu-export`: **724 pass / 2 skip / 0 fail**（`npm test`）、`assert-zero-readback` PASS。
- `packages/osr-export`: **280 pass / 0 fail**。
- `packages/frame-engine`: **705 pass / 4 skip / 0 fail**（`npm run build` 後の `test:unit`）。
- `packages/render-cut`: **904 pass / 5 fail / 1 skip**。失敗は Station 5 / 5-c と同じ既知 5 件
  （`eight v1 fixtures…` / `captions.test.mjs` / `glass-runtime.test.mjs` /
  `layer-audio.test.mjs`（同梱 ffmpeg 不在）/ `vgpu-sheet.test.mjs`）。
- `packages/media-bin`: **114 pass / 1 fail / 2 skip**。失敗は既知の
  `preview-audio-sidecar-async.test.mjs`（`actualStartSeconds`）。追加した mask `color_range=pc`
  の検査は pass。
- `node scripts/ci/check-distribution-import-closure.mjs`: PASS。
- `node scripts/ci/check-frame-engine-drift.mjs`: current（frame-engine は触っていない）。
- `npm run check:docs-sync`: 緑。
- `git status --short` は所有パス（`packages/media-bin/test/alpha-intake.test.mjs`・evidence・
  `docs/contract-2026-08-28-gpu-export-v0.md`）以外に差分なし。`package-lock.json` は HEAD に戻した。
  リポジトリ直下に `test/` は作っていない。

## 再現

```sh
cd packages/gpu-export/evidence/2026-10-22-bake-mask-floor

# fixture（内部 lab/gpu-coresidence が要る）
node scripts/build-fixture.mjs --lab <internal>/lab/gpu-coresidence

# 計測用に 4 部品を焼く（eligibility に依存せず同じ派生 edit で焼く）
caffeinate -i node scripts/bake-overlays.mjs

# 色 / mask の variant を作る（現行 mask は yuvj420p / pc）
node scripts/make-variants.mjs

# B→C の内訳（Electron 不要）
node scripts/measure-mask.mjs

# Station 5 の受理（Electron 同時 1・caffeinate・load gate は run.mjs が行う）
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R1
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R2
rm -rf fixture-work/.akari/cache/part-bake
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R3
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R4
rm -rf fixture-work/.akari/cache/part-bake
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --only=R5
node scripts/compare.mjs
node scripts/sanitize-receipts.mjs
```

`fixture-work/` / `measure-work/` / `gpu-raw/` / `logs/` は `.gitignore` 済み。

## 逸脱・注意

1. **production の mask 符号化は変えていない**。目標 0.3 に届く手段が無く、可逆化の利得が
   0.0001 だったため。契約の「0.3 以下に届く最も軽い手段を採用」の条件を満たさない。
2. **焼き対象は 4 件ではなく 2 件**。起点 `0628340cd` は Station 2-b（static / nested の DOM 層
   移行）を含むため。4 部品の bake は計測用に `bake-overlays.mjs` で別途焼いた（`measure-work/`）。
3. `mask-format.mjs` と `person-matte` は読み取りのみ・不変。`frame-engine` も不変。
4. 差分 PNG は bake された 2 部品のうち backface の 2 コマだけ（nested は焼かれないため
   `compare.mjs` の DIFF_PLAN がスキップする）。
