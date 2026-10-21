# GPU 経路の CI 化（2026-10-22・Station 7-b）

タスク: `2026-10-22-gpu-ci-soft`。`engine-v2.yml` の `gpu-export-soft`（required）で GPU 経路の
Electron テストを SwiftShader + `AKARI_GPU_SOFT=1` で回し、参考ジョブ
`gpu-export-electron-matrix` で Electron 版ごとの DOM 能力を Summary に出す。

## 追加・変更したもの

- `.github/workflows/engine-v2.yml`
  - `gpu-export-soft`（required）: 既存ジョブに SwiftShader ラッパー、`AKARI_GPU_SOFT=1` /
    `xvfb-run -a`、render-cut の `part-bake` / `part-bake-cache` / `export-gate`、
    osr-export の `part-bake` のステップを追加した。既存の software frame 検証
    （360 コマ × 2 + readback trap）はそのまま残したため `timeout-minutes` は 45 のまま。
  - `gpu-export-electron-matrix`（参考・`continue-on-error`）を追加。`macos-latest` で
    Electron 39.8.7 / 45.0.0 の 2 版を 1 版ずつ回す。43.1.1 は製品スイッチ
    `--disable-frame-rate-limit` で GPU プロセスが `exit_code=11` になり `capturePage` が
    返らない（`evidence/2026-10-21-dom-capability-probe/FINDINGS.md`）ため入れない。
- `packages/gpu-export/package.json`: `ci:required` を
  `--test-concurrency=1` 付きの全テスト + `assert-zero-readback` にした（Electron 同時 1）。
- Electron を起こすテストの soft 分岐（`AKARI_GPU_SOFT=1` のときだけ）:
  `dom-isolated` / `readback-sink-electron` / `dom-capability-electron` / osr-export `part-bake`。
- `docs/contract-2026-08-28-gpu-export-v0.md` §16（CI の節）。

## soft の効かせ方（重要な落とし穴）

`AKARI_GPU_SOFT=1` を読むのは `resolveGpuRuntimeOptions`（CLI `akari-gpu-export`）だけで、
`exportWithGpu` / `captureFramesWithGpu` の API は環境変数を読まない。テストは
`require("electron")` の実行ファイルを直接 spawn するため、`node_modules/.bin/electron` を
SwiftShader ラッパーに差し替えても子には効かない。

そこでテスト側で `soft: process.env.AKARI_GPU_SOFT === "1"` を渡し、製品の
`SOFT_CHROMIUM_SWITCHES`（`--disable-gpu --enable-unsafe-swiftshader --use-angle=swiftshader`）を
子プロセスへ届かせた。CI の `.bin` ラッパーは契約どおり置くが、主経路はこの `soft` 分岐。

`node_modules/electron/path.txt` は書き換えない。書き換えて `require("electron")` をラッパーに
向けると、子の `process.execPath` はラッパーが exec した実バイナリを指すため、能力キャッシュの
キー（実行ファイルパス + version）が親子でずれ、`dom-capability-electron` の
「キャッシュ → 2 走目」が `css-3d-backface-hidden` で fail-closed になる（ローカルで再現）。
このため SwiftShader 化は `soft` オプション（と CLI 用の `.bin` ラッパー）で行う。

## ローカル同等検証（合否）

環境: macOS 26.2 / arm64 / Node 26.3.0 / Electron 39.8.7（`~/Library/Caches/electron` の
`electron-v39.8.7-darwin-arm64.zip` を展開）/ `AKARI_GPU_SOFT=1`。子の receipt は
`mode: "soft"`、renderer は `ANGLE (Google, Vulkan 1.3.0 ... SwiftShader driver)`。

| コマンド | 結果 | 所要 |
|---|---|---|
| `npm --prefix packages/gpu-export run ci:required` | 700 tests / 698 pass / 0 fail / 2 skip | 87.6 s |
| `node --import ./scripts/ci/default-test-language.mjs --test --test-concurrency=1 packages/render-cut/test/part-bake.test.mjs packages/render-cut/test/part-bake-cache.test.mjs packages/render-cut/test/export-gate.test.mjs` | 21 tests / 20 pass / 0 fail / 1 skip（soft 分岐） | 0.8 s |
| `node --import ./scripts/ci/default-test-language.mjs --test --test-concurrency=1 packages/osr-export/test/part-bake.test.mjs` | 5 tests / 5 pass / 0 fail | 5.8 s |
| `node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron node_modules/electron/dist`（39.8.7・ローカル確認のみ） | 3 fixture / 30/30 sentinel / 12.8 s | — |
| `node -e "require('js-yaml').load(...)"` + `actionlint -shellcheck=` | YAML 構文 OK・actionlint 0 | — |
| `npm run check:docs-sync` | drift なし | — |

- gpu-export の 2 skip は既存の opt-in テスト（`AKARI_KARAOKE_PARITY=1` 未設定）で、soft とは
  無関係。soft 分岐で skip した検査は次の 1 本だけ。
- ローカルの matrix 39.8.7 は Station 6 の実測と一致した: `drawElementImage: true` /
  `layoutAttribute: layoutsubtree` / `backfaceHidden: false` / `video: false` /
  `requestPaint: false`、`probeSource: "product"`、Chromium 142.0.7444.265。
  生データは `matrix-local-39.8.7.json`（実行パスだけ `<worktree>` に伏せた）。

## SwiftShader で通らない検査（soft 分岐）

- render-cut `part-bake` の GPU 統合 1 本（`--engine auto` で bake して 2 走目がキャッシュヒット）。
  `renderProject` は soft オプションを持たず、overlay-only 経路の
  `buildOverlayOnlyGpuArguments` は `--codec` を子へ渡さない（製品コードは本票で変えない）。
  SwiftShader では `prefer-hardware` の H.264 が unsupported になり、GPU 経路が
  「ハードウェア H.264 が無い」で fail-closed する。readback 出口へ切り替えるにも codec が
  子へ届かないため、`AKARI_GPU_SOFT=1` のときだけ理由つきで skip した（残り 7 本は実行）。
  GPU 経路とベイクは gpu-export の Electron 3 本と osr-export の `part-bake`（soft で実行）が担う。
- それ以外の Electron テスト（dom-isolated / readback-sink / dom-capability / osr part-bake）は
  soft でも同じ画素・同じ 2 走一致の契約で通した。閾値は緩めていない。

## 版マトリクス（参考）

`gpu-export-electron-matrix` は Station 6 と同じ macOS（Apple silicon・VideoToolbox の H.264）で
測る。Linux の SwiftShader は `prefer-hardware` の H.264 を持たず、matrix runner は soft を
受け取らないため、`ubuntu-latest` では fixture の書き出し自体が成立しない。Summary は 5 項目の
表を出し、Station 6 の実測（39.8.7 / 45.0.0）と違えば `::warning::` を付ける（required にしない）。

45.0.0 はローカルに stable の cache が無い（`45.0.0-nightly.20260827` のみ）ため、ローカルでは
39.8.7 だけを実行した。CI の参考ジョブは GitHub Releases から stable を取得する。取得や起動に
失敗しても `continue-on-error` + Summary の警告で緑のまま原因を出す。

## 残るリスク

- Linux SwiftShader での初回実走は未検証（このマシンは macOS）。`dom-capability-electron` の
  5 項目は macOS SwiftShader では Station 6 と一致したが、Linux の ANGLE/SwiftShader で
  `drawElementImage` や `layoutAttribute` が違えば required が赤になる。その場合は値を緩めるのでは
  なく、CI 実測を FINDINGS に足してから分岐を決める。
- `gpu-export-soft` は既存の 360 コマ × 2 の software frame 検証を含むため 45 分のまま。
  契約の 30 分より長いが、既存ジョブの内容を削らない選択をした。
- `gpu-export-electron-matrix` の 45.0.0 は stable の存在に依存する（参考ジョブなので失敗は警告）。
- 43.1.1 は引き続き対象外（`--disable-frame-rate-limit` の GPU クラッシュ）。
