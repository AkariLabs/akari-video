# GPU 読み戻し出口 — 実測と検証（2026-10-21）

- タスク: `2026-10-21-gpu-readback-sink`（公開リポ `AkariLabs/akari-video`）
- ブランチ: `task/2026-10-21-gpu-readback-sink`（起点 `ef627094a` = Station 3 の成果）
- 実装: 新規 `packages/gpu-export/src/readback-sink.mjs`、`gpu-export` の main / page-runtime / runner /
  receipt / bin、`render-cut` の engine 解決・sink 導出。既定の webcodecs 出口は触らない。
- 証拠: `runs.json`（実機 7 走の生値）・`compare.json`（比較）・`default-path.json`（既定経路）・
  `receipts/`・`diffs/`。`fixture-work/` は `.gitignore`。

## 0. 結論

- **prores422（mov）と png（連番）を GPU 経路（`--engine gpu|auto`）で出せるようになった。**
  `sink: "readback"` は page-runtime が `verify-readback.js` の既存 `readbackCanvasFrame` で
  RGBA8 を取り、main が prores422 は ffmpeg rawvideo パイプ（OSR と同じ作法・bounded queue +
  drain）、png は capture 経路と同じ `encodeRgbaPng` で書く第 2 の出口。
- **png は読み戻し出口の png と capture 経路の PNG が 270/270 コマ **ファイル SHA-256 一致**。**
  同じ engine の 2 走（Electron 2 プロセス）も 60/60 コマ SHA 一致（Electron テスト）。
- **png の OSR 対比は可逆コマで全画面 max MAD 0.001671・部品矩形 max 0**（Station 3 と同じ床。
  13 コマのうち 12 コマは完全一致、差は frame 269 の 0.001671 だけ）。
- **prores422 は OSR 対比の復号同士 13 コマ全画面 max MAD 0.002427（≤ 1.0）**、
  **GPU 2 走は SHA-256 一致**（`4263d5c0…`）かつ framemd5 一致。ffprobe は
  `270 コマ / 1920×1080 / yuv422p10le / prores HQ / pcm_s16le 48 kHz` で OSR と一致。
- **`--engine auto --codec png` は gpu に選ばれ、receipt は `engine: gpu`・`provenance.sink: readback`・
  `degraded: 0`・`gpu_forced` なし。**
- **既定経路（h264 mp4）は `provenance.sink: "webcodecs"`・`gpu.sink: null`・
  `gpu.readback` 全 0 のまま。`--trap-readback` も完走**（`default-path.json`）。
- 性能（1920×1080・30fps・9 秒・270 コマ・load 2.9〜4.1）: png は GPU 58.0 ms/コマ vs OSR 41.3 ms/コマ、
  prores422 は GPU 50.1 ms/コマ vs OSR 64.0 ms/コマ。読み戻し p50 は約 8 ms/コマ。

## 1. 方式（最終コード）

`packages/gpu-export/src/readback-sink.mjs`（新規）

- `buildReadbackSinkArgs` は prores422 の ffmpeg 引数（`-f rawvideo -pixel_format rgba
  -video_size WxH -framerate fps -i pipe:0` + `resolveOsrVideoEncodeArgs` の映像引数 + bt709 の
  `COLOR_ARGS` + `-movflags +faststart`）と、png の scale 用 rawvideo 引数を組み立てる。
- `startReadbackSink` は prores422 で `osr-export/src/encode.mjs` の `BoundedAsyncQueue` /
  `writeWithDrain` を再利用し、`backpressureWaits`・`pipeMs` を記録する。png で出力サイズが
  描画サイズと同じときは ffmpeg を起動せず `encodeRgbaPng` で 1 コマずつ書く（`frame-%05d.png`・OSR と同じ 1 始まり）。
  サイズが違うときだけ ffmpeg で `scale` した RGBA を stdout から受け、同じ encoder で書く。
- `finish({ readbackMs })` が `{ frames, bytes, readbackMs:{p50,p95,max}, pipeMs:{...},
  backpressureWaits }` を返す。

`packages/gpu-export/src/page-runtime.js`

- `config.sink === "readback"` のとき WebCodecs encoder を作らない。`verify-readback.js` の
  `readbackCanvasFrame` で `finalCanvas` を RGBA8（top-down）にし、`bridge.writeSinkFrame` の
  応答を待つ（= backpressure）。読み戻し時間は `stages.readback`、main の書き込みは `stages.pipe`。
- `gpu.encoder = "readback-sink"`・`gpu.sink`・`result.sink` を receipt に載せる。
- 既定経路（`encoder` あり）の分岐・バイト列は変えていない。

`packages/gpu-export/src/electron-main.mjs` / `preload.mjs`

- `--sink webcodecs|readback`・`--encoder`（readback の prores 引数）・`--ffmpeg` を追加。
  `sink: readback` のときだけ prores422 / png を受け、`--trap-readback`・capture とは相互排他。
- `gpu:sink-frame` / `gpu:sink-finish` を追加。`sink` を runtime config に載せ、readback のときだけ
  `verify-readback.js` を子ページへ渡す（既存の capture / verify / dump と同じ条件分岐）。
- mp4 経路の mux ガード（`mp4-mux.test.mjs` の「electron-main に ffmpeg remux を入れない」）を
  壊さないよう、readback の ffmpeg コマンドは `readbackFfmpegCommand` として分離した。

`packages/gpu-export/src/index.mjs` / `runner.mjs` / `receipt.mjs`

- `exportWithGpu({ sink })` が codec と sink の組み合わせを検証（readback + h264/hevc は拒否、
  trap + readback は拒否）。readback は prores422 `.gpu-video.mov` / png `.gpu-frames` を子に作り、
  後処理で OSR と同じ `muxSourceAudio(..., "prores422")` / `exportPcmAudio` + `verifyPngSequence` を行う。
- receipt に `provenance.sink` と `gpu.sink` を追加（既定経路は `webcodecs` / `null`）。
- `--encoder` は readback の prores 引数だけに使い、webcodecs の引数は変えない。

`packages/render-cut/src/{cli-arguments,render-cut}.mjs`

- `assertCodecEngine` の「prores422 / png + gpu を拒否」を削除。`buildEngineProvenance` の codec 固定を
  削除し、`sink: engine === "gpu" ? sinkForCodec(codec) : null` を返す。
- `shouldEvaluateGpu` を mp4 / mov / directory すべてで評価し、engine は `resolveEngineChoice` だけで
  決める。`commonV2Options` に `sink`（codec から導出）と `encoder` を足す。gpu 失敗で osr へ
  フォールバックしたら `provenance.sink = null` に戻す。

## 2. PNG の bit 一致（受け入れ条件）

`compare.json` の `png.bitMatchWithCapture`:

- ② gpu-png の `frame-00001.png … frame-00270.png` と ⑦ capture の `frame-0.png … frame-269.png` を
  コマ番号で対応付けて **270/270 コマ**ファイル SHA-256 比較し、**不一致 0**。
- 例: frame 0 は両方 `dc796d7ddd09b59e92088572bc7e87e10ce5693ae35e0767dae79d6dd6976b53`。
- Electron テスト `test/readback-sink-electron.test.mjs` は 2 秒（60 コマ）で、
  **2 プロセスの png 連番 SHA 一致**と **capture 経路の PNG との file SHA 一致**を直接 assert する。

**実装上の判断（契約からの逸脱 1）**: 契約の方式は png を ffmpeg `-f image2` で書くことを指定して
いたが、ffmpeg の PNG は (a) `pHYs` チャンクを必ず付け、(b) zlib の実装差で圧縮バイト列が Node の
`deflateSync` と一致しない（ノイズ画像で確認）。capture 経路の `encodeRgbaPng` とファイル SHA を
一致させる受け入れ条件を満たせないため、**png だけ capture と同じ `encodeRgbaPng` で書く**。
prores422 は指定どおり ffmpeg の rawvideo パイプ。この理由は契約 §13 にも書いた。

## 3. PNG の OSR 対比（可逆コマ）

② と ①（OSR png）の 13 コマ。全画面 MAD は **max 0.001671**（frame 269 のみ。他 12 コマは 0）。
部品矩形 MAD は **全 13 コマ・全部品で 0**（Station 3 の区画・同じ閾値 0.1、clock-css-mix は 0.3）。

| コマ | 全画面 MAD | 有効部品（矩形 MAD） |
|---|---|---|
| 0 | 0 | clock-raf 0, three-scene 0 |
| 30 | 0 | clock-timeout 0 |
| 60 | 0 | clock-datenow 0 |
| 90 | 0 | script-dom-rewrite 0 |
| 120 | 0 | canvas-2d 0 |
| 150 | 0 | canvas-webgl 0 |
| 180 / 210 / 239 | 0 | （有効部品なし） |
| 240 / 255 | 0 | clock-css-mix 0 |
| 269 | 0.001671 | （窓外。全画面のみ） |

Station 3 の可逆コマは全画面 max 0.001671・部品 max 0.055793 だった。今回の 13 コマは
clock-css-mix の整数 px コマ（240/255/269）に当たるため部品差 0 で、既存部品もすべて 0。
**sink が画素を変えていない**ことは §2 のファイル SHA 一致で直接示している。

## 4. prores422

- ④ OSR と ⑤ GPU を ffmpeg で rgb24 に復号し、13 コマ全画面 MAD を比較:
  **max 0.002427（frame 269）・他 12 コマは 0**。閾値 1.0 → PASS。
- ⑤ と ⑥ の SHA-256 は一致: `4263d5c0ad167df4f1a2c74203cdf3016b387d2e547000b218ef52125486885c`。
  全 270 コマの framemd5 も一致。
- ffprobe（④ = ⑤）: `270 コマ / 1920×1080 / prores HQ / yuv422p10le / pcm_s16le 48 kHz` が一致。
  音声は `-t 9s` の PCM で、A/V 終端も復号検証（`verifyFinalVideoWithDecode`）を通る。

## 5. auto と receipt

③ `--engine auto --codec png` の receipt:

- `provenance.engine = "gpu"`・`engine_requested = "auto"`・`provenance.sink = "readback"`・
  `provenance.gpu.provenance.sink = "readback"`・`gpu_forced` なし。
- eligibility summary は `{ three: 1, dom: 7, degraded: 0, unsupported: 0 }`。
- `gpu.sink = { frames: 270, readbackMs: { p50: 7.8, p95: 11.25, max: 24.5 },
  pipeMs: { p50: 21.9, p95: 25.6, max: 28.3 }, backpressureWaits: 0, bytes: 2239488000 }`。
- `gpu.readback` は全 0（readback sink は trap counter を踏まない）。

⑤ gpu-prores の `gpu.sink` は `readbackMs p50 8.6 / pipeMs p50 7.2 / backpressureWaits 270`。
prores は bounded queue（depth 3）が毎コマ drain を待つため wait が立つ（設計どおり）。

## 6. 既定経路の非退行（`default-path.json`）

同じ fixture の 2 秒（60 コマ）で `exportWithGpu` を直接 2 回:

| 走 | sink | gpu.sink | gpu.readback | 最終 ffprobe |
|---|---|---|---|---|
| h264（既定） | `webcodecs` | `null` | 全 0 | matched |
| h264 + `--trap-readback` | `webcodecs` | `null` | 全 0 | matched（完走） |

`zero-readback.test.mjs` も緑（除外リストは増やしていない）。

## 7. 性能（1920×1080・30fps・9 秒・270 コマ）

| 走 | 合計秒 | ms/コマ | load(1 分) 開始 → 終了 | readback p50 | pipe p50 | waits |
|---|---|---|---|---|---|---|
| ① osr png | 11.140 | 41.259 | 2.15 → 3.96 | — | — | — |
| ② gpu png（r1 再走） | 15.660 | 58.000 | 2.95 → 3.48 | 8.0 | 23.1 | 0 |
| ③ auto png | 14.216 | 52.652 | 3.37 → 3.73 | 7.8 | 21.9 | 0 |
| ④ osr prores | 17.292 | 64.044 | 3.73 → 3.85 | — | — | — |
| ⑤ gpu prores | 13.535 | 50.130 | 3.85 → 3.72 | 8.6 | 7.2 | 270 |
| ⑥ gpu prores 再走 | 13.516 | 50.059 | 3.72 → 4.26 | 8.5 | 6.4 | 270 |
| ⑦ capture 270 コマ（r1 再走） | 15.323 | 56.752 | — | — | — | — |

load gate（1 分の整数部 < 24）内。png は書き込み（PNG 圧縮）が支配的で OSR より約 17 ms/コマ
遅いが、prores は OSR より速い。readback 自体は p50 約 8 ms/コマ。③ auto png の output / receipt は
r1 では再走していない（r0 のままで、当時の png 名は 0 始まり）。

## 8. テスト

- `packages/gpu-export`: **669 tests / 667 pass / 0 fail / 2 skipped**（skip は既存の caption karaoke
  OSR 対比）。追加は `readback-sink.test.mjs`（7 本）と `readback-sink-electron.test.mjs`（Electron 1 本）。
- `packages/render-cut`: **877 tests / 871 pass / 5 fail / 1 skip**。失敗は契約で既知の 5 件
  （`captions-textstyle-v1`・`captions.test.mjs`・`glass-runtime`・`layer-audio` の vendor ffmpeg ENOENT・
  `vgpu-sheet`）で、本票の変更に起因する新規失敗は無い。`format-container.test.mjs` は
  「prores422 / png は GPU で拒否しない」「provenance が codec で osr に固定されない・sink を持つ」に更新した。

## 9. 実装で踏んだこと

1. **png の bit 一致は ffmpeg image2 では不可能**。`-pred 0 -compression_level 6` で IDAT は
   Node の `deflateSync` と一致する場合があるが、ノイズ画像では zlib のブロック分割が変わり、
   さらに ffmpeg は `pHYs` を必ず付ける。capture と同じ `encodeRgbaPng` に切り替えて解決した（§2）。
2. **`mp4-mux.test.mjs` の「electron-main に ffmpegCommand を入れない」ガード**に触れた。
   readback 用の変数を `readbackFfmpegCommand` に分離し、ffmpeg の spawn は readback-sink.mjs に
   置いたまま（mp4 経路の incremental mux は不変）。
3. **`parseElectronArguments` は vm で `process` 無しに評価される**。既定値で `process.env` を
   参照しないよう、ffmpeg の解決は `runGpuExport` 側へ遅延した。
4. **`--out` は拡張子を補わない**（OSR / GPU 共通）。prores の実験スクリプトは `.mov` を明示する。
5. **fixture の作り直し**。render-cut は書き出し後に `edit.json` の `sources[]` へ追記するため、
   各走の前に `make-project.mjs --out fixture-work/project` で作り直した。
6. **r1: png の連番を OSR に揃えた**。readback sink の png を `frame-00000.png`（0 始まり）から
   OSR の ffmpeg image2 と同じ `frame-00001.png`（1 始まり）にした。capture 経路（`frame-<n>.png`・
   検証専用）は変えていない。r1 の再走は png の ②と⑦ だけで、bit 一致 270/270 と OSR 対比の MAD は
   変わらない（§2・§3）。

## 10. 契約からの逸脱

- **png の書き手**: 契約 §1 は「png → `-f image2`」を指定していたが、§2 の受け入れ条件
  （capture の PNG と bit 一致）を満たすため `encodeRgbaPng` にした。prores422 は指定どおり
  ffmpeg rawvideo パイプ。契約 §13 に理由と方式を追記済み。
- `readback-sink.mjs` は `packages/osr-export/src/encode.mjs` の `resolveOsrVideoEncodeArgs` /
  `BoundedAsyncQueue` / `writeWithDrain` を import して再利用した（osr-export は読み取りのみ）。
- 所有パス外の変更は無い。`package-lock.json` は `git checkout --` で戻した（diff なし）。
