# ローカル同等検証のログ要約（2026-10-22）

CI の `gpu-export-soft` と同じコマンド列を、macOS 26.2 / arm64 / Node 26.3.0 /
Electron 39.8.7（`~/Library/Caches/electron/.../electron-v39.8.7-darwin-arm64.zip`）で実行した。
`AKARI_GPU_SOFT=1` を立て、テストは `soft: true` を子へ渡す（`FINDINGS.md` の「soft の効かせ方」）。
子の receipt は `mode: "soft"`、renderer は SwiftShader。

## 1. gpu-export（required 相当）

```sh
AKARI_GPU_SOFT=1 npm --prefix packages/gpu-export run ci:required
```

- `@akari-video/gpu-export` の全テスト: 700 tests / 698 pass / 0 fail / 2 skip / 87.6 s
- 実行された Electron 3 本:
  - `dom-isolated fragments render the same pixels in two Electron processes` — pass
  - `readback sink png is byte-identical to the capture path and deterministic` — pass
  - `Electron 39 probe receipt reports the DOM layer capabilities and keeps the default path clean` — pass
  - `a cached backface capability lets the child build the DOM layer and is re-measured` — pass
- `assert-zero-readback`: `GPU product path has zero readback calls`
- skip 2 本は既存の opt-in（`AKARI_KARAOKE_PARITY=1` 未設定）で、soft 分岐ではない:
  - `GPU and OSR karaoke highlight pixels agree at fill boundaries`
  - `GPU and OSR policy karaoke agree around every word and a fragment switch`
- 参考 receipt（`packages/gpu-export/test/fixtures/dom-capability/fixture-work/electron/static-dom/run.json`）:
  `mode: "soft"` / `renderer: "ANGLE (Google, Vulkan 1.3.0 (... SwiftShader driver))"`

## 2. render-cut（3 ファイル）

```sh
AKARI_GPU_SOFT=1 node --import ./scripts/ci/default-test-language.mjs --test --test-concurrency=1 \
  packages/render-cut/test/part-bake.test.mjs \
  packages/render-cut/test/part-bake-cache.test.mjs \
  packages/render-cut/test/export-gate.test.mjs
```

- 21 tests / 20 pass / 0 fail / 1 skip / 0.8 s
- skip 1 本は soft 分岐:
  `--engine auto bakes the degraded overlay, then hits the cache on the second run`
  （理由: SwiftShader にハードウェア H.264 が無く、`renderProject` は soft を子へ渡さない。
  `FINDINGS.md` §SwiftShader で通らない検査）
- `part-bake-cache` / `export-gate` と part-bake の純粋 7 本は pass。

## 3. osr-export part-bake

```sh
AKARI_GPU_SOFT=1 node --import ./scripts/ci/default-test-language.mjs --test --test-concurrency=1 \
  packages/osr-export/test/part-bake.test.mjs
```

- 5 tests / 5 pass / 0 fail / 5.8 s
- `baking a backface card twice yields identical alpha ProRes 4444` — pass（soft 起動）。
  2 走の ProRes 4444 は byte 一致、alpha も透明画素あり。

## 4. YAML と docs

```sh
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/engine-v2.yml','utf8'))"
actionlint -shellcheck= .github/workflows/engine-v2.yml
npm run check:docs-sync
```

- js-yaml: パース OK（`gpu-export-electron-matrix.strategy.matrix.electron = ["39.8.7","45.0.0"]`）
- actionlint: 0（`-shellcheck=` で無効化。素の actionlint は既存の Windows ジョブの SC2028 info のみで、
  変更前の基準線でも同じ）
- `check:docs-sync`: `drift なし（スキル数 27 件・契約 99 件 ...）`

## 5. matrix runner（39.8.7 のみ・ローカル確認）

```sh
node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron node_modules/electron/dist
```

- 3 fixture / 各 30/30 sentinel / 12.8 s / `probeSource: "product"`
- capabilities: `drawElementImage: true` / `layoutAttribute: "layoutsubtree"` /
  `backfaceHidden: false` / `video: false` / `requestPaint: false`
  → Station 6 の 39.8.7 実測と一致（差分警告なし）
- 生データ: `matrix-local-39.8.7.json`（実行パスは `<worktree>` に伏せた）
- 実行後に Station 6 の evidence（`evidence/2026-10-21-dom-capability-probe/`）は
  `git checkout --` で復元済み。作業ツリーに差分なし。
- 45.0.0 stable はローカル cache に無い（nightly のみ）ため未実行。CI の参考ジョブで取得する。

## 6. 作業ツリーの門

```sh
git diff --stat -- 'packages/*/src'     # 空
git status --short                     # 所有パス + 本 evidence のみ
git diff -- package-lock.json          # 空（npm install 後に復元）
```
