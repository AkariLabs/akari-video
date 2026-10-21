# png 出口の符号化 worker 化 — 実測と検証（2026-10-22・Station 7-c）

- タスク: `2026-10-22-png-encode-workers`（公開リポ `AkariLabs/akari-video`）
- ブランチ: `task/2026-10-22-png-encode-workers`（起点 `95425cafe` = Station 8-c 合流後の統合線）
- 実装: 新規 `packages/gpu-export/src/png-encode-pool.mjs`、`readback-sink.mjs` の png 経路 2 本
  （同サイズ / scale あり）と `finish()`、receipt の `gpu.sink.encodeMs` / `workers`。
  符号化器は **`osr-export/src/png.mjs` の `encodeRgbaPng` のまま**（capture 経路と同一）。
- 証拠: `runs.json`（実機 5 走）・`compare.json`（比較）・`receipts/`・`scripts/`。
  `fixture-work/` は `.gitignore`。PNG 本体は残していない。

## 0. 結論

- **② gpu png（既定 = worker プール）39.052 ms/コマ < ① osr png 43.552 ms/コマ**（同日・同 fixture・
  同一時間帯。1.115 倍）。読み戻し（p50 9.6 ms）は触っていない。main 同期の ④ は 80.563 ms/コマで、
  プール化だけで約 2 倍速くなった。
- **② の 270 枚は ⑤ capture 経路の 270 枚と 270/270 ファイル SHA-256 一致**（frame 0 =
  `dc796d7ddd09b59e92088572bc7e87e10ce5693ae35e0767dae79d6dd6976b53`）。
- **② と ③ の 270 枚も 270/270 SHA 一致**（2 走決定性）。
- ④ `AKARI_PNG_ENCODE_WORKERS=0` も 270/270 で capture と一致し、receipt は `workers: 0`。
- receipt の `gpu.sink` に `encodeMs`（p50/p95/max）と `workers` が載る（②: workers 4）。
- `--trap-readback` と既定経路（webcodecs / h264・hevc）は変更なし（既存テスト・zero-readback 緑）。

## 1. 方式

`packages/gpu-export/src/png-encode-pool.mjs`（新規）

- `worker_threads` のプール。既定の worker 数 = `min(os.availableParallelism() - 1, 4)`・最低 1。
  worker は同じ `encodeRgbaPng` を import し、RGBA を **transfer** で受け、PNG bytes を transfer で返す。
- main は `frameNumber` 付きで投入し、**書き込みは完成順ではなく frameNumber 順**。
  in-flight 上限 = 「プール数 + `queueDepth`」（sink の `BoundedAsyncQueue` と同じ背圧）。
  `finish()` は全コマを drain してから統計を返す。
- 同サイズ経路は worker の PNG をそのまま `frame-%05d.png` へ書く。scale あり経路は ffmpeg stdout の
  RGBA を 1 コマずつプールへ投入し、同じ順序で書く。prores422 経路は従来どおり ffmpeg パイプのみ。
- **`AKARI_PNG_ENCODE_WORKERS=0`**: worker を作らず main で同期符号化（従来コードと同一経路）。
  `1`〜`4` で worker 数を明示できる（上限は並列度 - 1）。
- worker の `error` / `exit` / 符号化例外はその書き出しを失敗させる（main へ黙って落とさない）。
  エラーには frame 番号と理由が載る。
- 単体テスト `test/png-encode-pool.test.mjs`: 完成順を逆にしても frameNumber 順で出る・in-flight 上限・
  main / worker の byte 一致・`=0` で worker を作らない・worker 失敗で reject。

`packages/gpu-export/src/readback-sink.mjs`

- png の 2 経路をプール経由に。`finish()` の戻り値に `encodeMs: { p50, p95, max }` と `workers` を追加
  （prores422 と main 同期は `workers: 0`・`encodeMs` は null の 3 つ組）。
- `pipeMs` は png では「書き込み（writeFile）」の時間になった（符号化は `encodeMs` へ分離）。

`packages/gpu-export/src/receipt.mjs`

- `normalizeReadbackSinkStats` が `encodeMs` / `workers` を通す。

## 2. 実測（1920×1080・30 fps・9 秒・270 コマ）

fixture は `packages/gpu-export/test/fixtures/virtual-clock` の build 手順を流用。現在の
`make-project.mjs` の既定は 10 秒（300 コマ）なので、Station 7 と同じ **先頭 270 コマ（9 秒）** に
切ってから各走を回した（先頭 270 コマの中身は変えていない）。各走の前に fixture を作り直している。

| 走 | engine | 条件 | 秒 | ms/コマ | 備考 |
|---|---|---|---|---|---|
| ① osr-png | osr | png | 11.759 | **43.552** | 比較の基準 |
| ② gpu-png | gpu | 既定（worker 4） | 10.544 | **39.052** | **① より 1.115 倍速い** |
| ③ gpu-png-2 | gpu | 既定（worker 4） | 11.124 | 41.200 | ② と SHA 一致 |
| ④ gpu-png-main | gpu | `AKARI_PNG_ENCODE_WORKERS=0` | 21.752 | 80.563 | 従来の main 同期 |
| ⑤ capture | gpu | 検証用 270 コマ | 20.218 | 74.881 | byte 一致の基準 |

② の receipt（`gpu.sink`）:

| 項目 | p50 | p95 | max |
|---|---|---|---|
| `readbackMs` | 9.600 | 13.975 | 51.000 |
| `encodeMs`（worker） | 28.187 | 50.452 | 110.639 |
| `pipeMs`（writeFile） | 0.829 | 6.577 | 14.568 |

- `workers: 4`・`frames: 270`・`backpressureWaits: 0`。
- ④ の `encodeMs` p50 は 25.552 ms/コマ（main 同期・writeFile を含む `pipeMs` p50 は 27.082）。
  worker 側の p50 が 28.2 ms でも、4 本並列で throughput が上がり、全体は 39.05 ms/コマになった。
- load は 20〜31（他レーンと同居）。それでも ② < ① は成立した。

比較（`compare.json`）:

- `png.bitMatchWithCapture`: **270/270**・不一致 0。
- `png.deterministicTwoRuns`: **270/270**。
- `png.mainThreadFallbackAlsoMatchesCapture`: **270/270**。
- `acceptance`: 5 項目すべて true（② < ①・270 byte 一致・2 走 SHA・workers > 0・encodeMs あり・
  `=0` で workers 0）。

## 3. テスト

- `packages/gpu-export`: 687 件（electron 依存 4 ファイルを除く）→ 685 pass / 2 skip / 0 fail。
  新規 `png-encode-pool.test.mjs` 7 件と `readback-sink.test.mjs` の追加 3 件を含む。
- `readback-sink-electron.test.mjs`: 1 pass（2 プロセスの png SHA 一致 + capture 経路との
  file SHA 一致。1920×1080・60 コマ・12.6 秒）。
- `osr-export`: 280 pass / 0 fail。`assert-zero-readback`: PASS。
- `render-cut`: 907 件・901 pass / 5 fail / 1 skip。失敗 5 件は既知の
  （`eight v1 fixtures` / `captions` / `glass-free` / `bundled ffmpeg` / `vgpu-sheet`）で、本変更の
  パス（gpu-export / osr-export の png）には触れていない。

## 4. 限界・注意

- png の符号化は capture と同じ関数のままなので、**worker 数より画質・バイト列は変わらない**。
  速くなるのは main を塞がなくなることと並列化のぶんだけ。
- scale あり経路は ffmpeg が 1 本なので、scale 自体は並列化されない（PNG 符号化だけプール）。
- worker が落ちた run は失敗する（フォールバックしない）。CI の SwiftShader 等で worker が使えない
  環境は `AKARI_PNG_ENCODE_WORKERS=0` で従来経路に退避できる。
- fixture の既定が 10 秒に変わっているため、9 秒への切り出しは実験スクリプト内で行っている
  （`scripts/run-experiment.mjs` の `clampToNineSeconds`）。fixture 自体は変更していない。
