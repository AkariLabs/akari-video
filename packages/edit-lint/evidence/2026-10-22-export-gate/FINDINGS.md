# 書き出し前の門（Station 4-b）— edit-lint の `v2.export-*` 予告

- 日付: 2026-10-22
- ブランチ: `task/2026-10-22-export-gate-lint`（起点 `01507a6fd`）
- 契約: 公開 `docs/contract-2026-10-21-part-runtime-v0.md` §6 / gpu-export 契約 §14
- 実機: Electron なし。`edit-lint` の予告だけを走らせ、Station 5-b の receipt と id 集合を比較した。

## 1. 判定の共有（複製しない）

`packages/render-cut/src/export-gate.mjs` を新設し、render-cut が eligibility に渡す入力を 1 か所へ
切り出した。

- `loadCaptions` / `loadOverlays` / `embedOverlays`（`embedFragmentAssets` + `inlineFragmentScripts`）
  は render-cut からこのファイルへ移し、render-cut は re-export して既存 API を保つ。
- `evaluateExportGate` が `resolveGpuLauncher` → `readCapabilityCache` → `evaluateGpuEligibility`
  → `selectBakeCandidates`（`part-bake.mjs`）→ `reevaluateAfterBake` を 1 回だけ通す。
  `renderProject` はこの結果（eligibility / bakeSelection / launcher）をそのまま使い、
  判定をやり直さない。`--plan-only` は従来どおりベイク候補を選ばない。
- `predictExportEngine({ projectRoot, edit, editText, env, engine, force, planOnly })` は
  `prepareExportInputs` + `evaluateExportGate` の薄い入口。Electron は起動しない
  （`resolveGpuLauncher` はパス解決だけ。tier 3 でも予告は eligibility で決める）。
- 戻り値: `engine` / `requested` / `eligibility` / `effectiveEligibility` /
  `bake { candidates, details, blocked, reason }` / `gpuRefusal { ids, entries }` /
  `launcher` / `capabilities`。

### edit-lint への渡し方（選んだ方式と理由）

`scripts/ci/check-cross-package-imports.mjs` が検査するのは `@akari-video/*` の specifier だけで、
相対 import 自体は禁止していない。ただし edit-lint は npm 配布 launcher の vendor に
`packages/edit-lint/src` を丸ごと同梱しており、静的 import を足すと
`check-distribution-import-closure` の閉包（`vendor-sources.mjs`）まで広げる必要がある。
`vendor-sources.mjs` はこのタスクの所有外なので触らず、**ライブラリ本体はパッケージ外を知らない**
まま、CLI 入口 `packages/edit-lint/bin/edit-lint.mjs` が
`options.loadExportGate` として `predictExportEngine` を注入する形にした。

- `lintProject(input, { engine, exportGate })`: `exportGate` は予告オブジェクトそのもの
  （既存 `engine` 引数と同じ作法）。`loadExportGate` は CLI 専用の関数入力。
- `bin/edit-lint.mjs` は `await import("../../render-cut/src/export-gate.mjs")` で読み、
  `runCli(argv, io, { exportGateLoader })` から渡す。
- loader が無い / 解決できないときは `skipped[]` に `export-gate is unavailable: …` を残し、
  従来どおり検査を続ける（verdict 不変）。**既知の制約**: package 済み launcher の vendor には
  `render-cut/src/export-gate.mjs` が入っていないため、配布版の `akari lint` では予告が skipped に
  なる。配布で出すには `vendor-sources.mjs` の render-cut 閉包に export-gate とその依存
  （part-bake / eligibility / capability-cache / caption-resolve / fragment-assets ほか）を
  足す必要がある（所有外のため本レーンでは変更しない）。

## 2. edit-lint の規則

- `v2.export-engine`（info・1 件）: 予告の 1 行。
  - `engine: gpu`
  - `engine: gpu（ベイク N 件: <id>…）`
  - `engine: osr（理由: 外部 URL <id>）`
  - `engine: gpu（--engine gpu は拒否: unsupported <id>）`
- `v2.export-part-degraded`（warning・部品ごと）: id / classification / reason / conditions と
  「ベイクで GPU 続行」か「全体 OSR に落ちる（原因）」。直し方 1 行。
  外部 URL が 1 つあると `selectBakeCandidates` は全候補を返さないので、他の baked 可能部品は
  「外部 URL <id> のためベイクできない」と原因を名指しする。
- `v2.export-part-unsupported`（warning・部品ごと）: `--engine gpu` は拒否、auto は OSR。
- 予告の finding は verdict を変えない。標準出力の末尾に 1 行、`--json` に `exportGate`、
  `report.mjs` に「書き出しの予告」表を出す。部品が 1 つも無い project では自明な
  `engine: gpu` の finding を足さない（stdout / JSON / report には出す）。
- 既存の `external.mjs` / `overlays.mjs` の外部参照の指摘はそのまま。export-gate は
  「どこが外部か」ではなく「その結果どのエンジンで出るか」だけを言う。

## 3. 実機（Station 5-b の 11 部品 fixture）

再現:

```sh
node packages/gpu-export/evidence/2026-10-21-part-bake/scripts/build-fixture.mjs \
  --lab <internal>/lab/gpu-coresidence \
  --out packages/edit-lint/evidence/2026-10-22-export-gate/fixture-work/station5b
node packages/edit-lint/bin/edit-lint.mjs \
  packages/edit-lint/evidence/2026-10-22-export-gate/fixture-work/station5b --json
```

結果（`station5b.lint.json`）:

```text
engine: gpu（ベイク 4 件: css3d-static, css3d-nested, css3d-backface, video-part）
```

Station 5-b の receipt `packages/gpu-export/evidence/2026-10-21-part-bake-cache/receipts/R1.json` は
`provenance.engine = gpu`、`provenance.bake[].overlayId = [css3d-static, css3d-nested,
css3d-backface, video-part]`。id 集合は一致（`verify.mjs` が assert）。

外部 URL 断片（`<img src="https://example.invalid/x.png">` + `external-url` item）を 1 つ足した
`station5b-external.lint.json`:

```text
engine: osr（理由: 外部 URL external-url）
```

`verify.mjs` の実行結果:

```text
OK: gpu bake 4 (css3d-backface, css3d-nested, css3d-static, video-part) == receipt R1
OK: external URL predicts osr (外部 URL external-url)
```

`fixture-work/` は `.gitignore` 済み。JSON はリポジトリ絶対パスを `<repo>` に置換して保存した。

## 4. テスト

- `packages/render-cut` 新規 `test/export-gate.test.mjs`（4 形）: 4 pass。
  既存の `part-bake` / `eligibility-embedded-assets` / `engine-gpu` / `part-bake-cache` を合わせて
  29 pass・1 skip（Electron 不在）。
- `packages/edit-lint` 新規 `test/export-gate.test.mjs`（4 形・ja/en・`--json`・report・library 静音）:
  9 pass。既存を含む全 485 pass。
  既存 CLI テストのうち、新しい info 所見を「既存規則の所見」として数えていた 3 か所だけ
  `v2.export-*` を除外するよう更新した（verdict は不変）。
- `packages/render-cut` 全体: 900 tests / 848 pass / 40 fail。内訳は
  **Electron 不在 35 件**（OSR 起動が必要）と、**起点 `01507a6fd` でも同じく落ちる既知 5 件**
  （`captions-textstyle-v1` golden / `captions.test.mjs`（apps 未ビルド）/ `glass-runtime` byte /
  `layer-audio` bundled ffmpeg 不在 / `vgpu-sheet` byte）。起点を別 worktree に取り出して
  5 件が同一に落ちることを確認済み。新しい失敗は 0。
- `packages/gpu-export`: 652 tests / 641 pass / 5 fail。5 ファイルは Electron 未インストールで
  ファイル単位に import できず落ちる（`--ignore-scripts` の環境由来。コード変更なし）。
- `packages/preview-server`: 434 tests / 430 pass / 3 fail。3 件はブラウザの 3D 反映待ち
  （`preview-3d-refresh` 2 件）と WebUI caption の待ち（`caption-rounded-stroke-webui` 1 件）で、
  今回の変更（preview-server は無変更）とは独立。`test/runtime-registry.test.mjs` は
  `/runtimes.json` の `dom` エントリ（`scripts: []`）を含めて 2/2 pass。script 注入は
  `scripts` を走査するので空配列でも壊れない。preview-server への修正は不要だった。
- `npm run check:cross-package-imports`: OK（28 packages / 675 files）。
- `npm run check:docs-sync`: drift なし。`check:skills-index`: drift なし。
- `npm run lint:i18n`: passed（ja/en の追加キーは同数・placeholder 一致）。
- `check-distribution-import-closure`: **4-a が導入した missing**
  `overlay-runtime/runtimes.mjs -> gpu-export/src/three-entrance.mjs`（「起点から既知」は誤り）。
  4-c（2026-10-22-vendor-closure）が `three-entrance.mjs` を vendor に足して解消し、配布版の予告も出す。
  新規 `edit-lint/src/lint/export-gate.mjs` は vendor 閉包に含まれ、追加の missing は出ない。

## 5. 文書

- 公開契約 §6 に「静的の門は `edit-lint` の `v2.export-*`。判定は `predictExportEngine` と同じ関数」
  の段落を追加。
- `packages/edit-lint/README.md` に Export preview 節、`skills/render-cut/SKILL.md` の
  「edit-lint PASS → render」の段に予告の読み方を 1 段落追加。
