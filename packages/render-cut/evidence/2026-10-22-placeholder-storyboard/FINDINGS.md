# FINDINGS — 仮枠 v1 後続（Station 8-b）: 書き出しの門・`--storyboard`・script.json の `slot`・NLE メモマーカー

- タスク: `2026-10-22-placeholder-storyboard`
- ブランチ: `task/2026-10-22-placeholder-storyboard`（起点 `8345e43e9`）
- 検証: L1 + Electron 実機 1 走（2026-10-22、macOS arm64）
- 判定: **PASS**

## 1. 実機（Electron）— 小 fixture で ①②③

fixture は `fixture-work/`（`/fixture-work/` で gitignore）。320×180 / 10 fps / 4 秒。

- 映像の仮枠 1: `slot-closeup`（`source.kind: "slot"`・`intent`・`expects.kind: "video"`・`frame {x:0.2,y:0.1,w:0.6,h:0.6}`）
- 音の仮枠 1: `slot-audio`（audio lane・`expects.kind: "audio"`）
- 既存の静止画 1 枚: `assets/bg.png` を 0–1 秒と 3–4 秒の 2 カットで使用（仮枠の 1–3 秒と重ねない）

手順はすべてフォアグラウンド。Electron を起こす前に `pgrep -f "Electron.app/Contents/MacOS/Electron"` が空、
load average（整数部）< 24 を確認し、`caffeinate -i` で 1 走。`AKARI_OSR_ELECTRON` /
`AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は未設定。golden は回していない。

### ① 既定（`--engine auto`）は止まる

```sh
node packages/render-cut/bin/render-cut.mjs packages/render-cut/evidence/2026-10-22-placeholder-storyboard/fixture-work/project \
  --engine auto --out exports/refused.mp4
```

- exit code **2**
- stderr: `render-cut refused: 空の仮枠が 2 件: slot-closeup, slot-audio。仮枠のまま書き出すなら --storyboard`
- 出力ファイルは作られない

### ② `--storyboard --engine auto` は完走し、receipt に storyboard が載る

```sh
node packages/render-cut/bin/render-cut.mjs <project> --storyboard --engine auto --out exports/storyboard.mp4
```

- exit code **0** / `PASS: exports/storyboard.mp4`
- `.akari/render.json`: `phase: verified` / `verify.verdict: pass` / `provenance.engine: gpu` /
  `provenance.sink: webcodecs`
- `provenance.storyboard`:
  ```json
  {"slots":[
    {"id":"slot-closeup","state":"empty","kind":"video","track":"v-slot"},
    {"id":"slot-audio","state":"empty","kind":"audio","track":"a-slot"}
  ]}
  ```
- receipt `dbb086a6dbcd541287bc5cf4c21501571b9566d9bfd8bc2e2bc916ae713af851.json` も同じ
  `provenance.storyboard` を持ち、`provenance.engine: gpu`。`receipt.json` として同梱（絶対パスを含まない。
  `grep -c "/Users/"` = 0）
- 出力: `exports/storyboard.mp4` 8,128 bytes / sha256
  `f68c8500c4292dd6fc15c4075177aefe84befa4ee97de453f752b6ef0b38ad9a` /
  ffprobe 320×180・10 fps・4.000 秒・40 フレーム・h264 + aac

### ③ capture 1 コマ（2 秒 = 仮枠の表示区間）

```sh
ffmpeg -ss 2 -i exports/storyboard.mp4 -frames:v 1 capture-2s.png
```

`capture-2s.png`（320×180・8,567 bytes ≤ 100 KB）。画素は RGB で実測した。

| 位置 | 画素 |
|---|---|
| box 内 中心 (160,72) | `#242830`（36,40,48） |
| box 内 (80,30) | `#24282c`（36,40,44） |
| box 内 最頻色（x 70–250, y 24–120） | `#24282c`（6,281 px） |
| box 内 平均 | `#2a2e32`（文字・枠線を含む） |
| box 外 左 (0–50, 全高) 平均 | `#000000` |
| box 外 上 (全幅, y 0–12) 平均 | `#000000` |
| box 外 下 (全幅, y 140–180) 平均 | `#000000` |

box は `frame` の 0.2..0.8 × 0.1..0.7 = x 64..256 / y 18..126。カードの塗り
`#23262d` が h264 の YUV 変換で ±2 程度ずれて `#24282c` になり、箱の外は背景の黒。
**カードは frame の箱の中だけに描かれている**（新しい描画経路は作っていない）。

## 2. L1（決定的テスト）

| スイート | 結果 |
|---|---|
| `packages/render-cut` 全件 | **907 tests / 901 pass / 5 fail / 1 skipped** |
| `packages/edit-lint` 全件 | **493 pass / 0 fail** |
| `packages/schemas` 全件 | **709 tests / 708 pass / 1 skipped / 0 fail** |
| `packages/export-nle` 全件 | **34 pass / 0 fail** |

render-cut の 5 fail は起点から既知の環境・基準線由来で、今回の変更に起因しない（タスク契約の
「既知 5 fail」と一致）。

- `captions-textstyle-v1.test.mjs`「eight v1 fixtures compare …」（golden、apps 未ビルド）
- `captions.test.mjs`（apps 未ビルド）
- `glass-runtime.test.mjs`（byte hash 基準）
- `layer-audio.test.mjs`（同梱 ffmpeg 不在）
- `vgpu-sheet.test.mjs`（byte hash 基準）

新規テストは 7 件（render-cut の門）+ 4 件（edit-lint `script.slot-ref` / 予告）+ 3 件（schemas の
`slot`）+ 5 件（export-nle のメモマーカー）で、すべて pass。既存テストの期待値は変更していない。

その他の検査:

- `npm run check:docs-sync`: drift なし（スキル 27・契約 99）
- `npm run lint:i18n`: passed（ja / en の追加キーは同数・placeholder 一致）
- `npm run check:cross-package-imports`: OK（28 packages / 678 files）
- `node scripts/gen-frame-engine-bundles.mjs --check`: current

### 既存 fixture の export-nle byte 不変（基点との直接比較）

起点 `8345e43e9` を `git worktree` に取り出し、script.json の無い `test-project/` を同じ条件で
書き出して sha256 を比較した（`--no-probe --format fcpxml,xmeml`）。

| 出力 | 現在 | 基点 |
|---|---|---|
| `test-project.fcpxml` | `dc1dc632…` | `dc1dc632…`（SAME） |
| `test-project.premiere.xml` | `8d67fb58…` | `8d67fb58…`（SAME） |

`export-report.json` だけは `--out` のパスを埋めるため DIFF（差分は `written[].path` のみ）。
XML 本体は byte 一致。

CLI 経由のメモマーカーも確認した（一時的に `planning/script.json` を置いて実行、後始末済み）。

- 0.5 秒（`bg-open` 内）→ fcpxml / xmeml とも `memo[slot-closeup]:図解を差し込む`
- 3.5 秒（`bg-close` 内）→ 両方 `memo:締めの確認`
- 2 秒（仮枠の時刻でカットが無い）→ 両方 `dropped[]` に `script:m-02`

## 3. 実装メモ

### 門（render-cut）

- `collectStoryboardSlots(edit)` が `edit.tracks` を再帰し、`source.kind: "slot"` の `empty` / `draft`
  を拾う（standin の有無は問わない。`locked` は確定なので数えない）。`state` / `kind`（`expects.kind`）/
  `track` を返す。
- lint の直後（`collectRenderInputs`）で `resolveStoryboardGate` を通す。既定は `RefusalError(..., 2)`、
  `--plan-only` は warning、`--storyboard` は通す。`--storyboard` と `--plan-only` の併用は warning も出さない。
- `--storyboard` のとき `state.provenance.storyboard = { slots }` を plan-only の早期 return より前に置く
  （plan-only でも観測できる）。receipt は既存の provenance 経路でそのまま載る。
- USAGE と README（ja / en）に `--storyboard` を追記。

### script.json の `slot` と edit-lint

- `script.schema.json` の `lines[].slot`（`type: string, minLength: 1`）。tolerant reader
  `readScript` も非文字列 / 空文字の `slot` を壊れた行として捨てる。
- edit-lint は `planning/script.json` があるときだけ `lines[].slot` を edit.json の `slot` 欄を持つ
  item id と照合し、参照切れを warning `script.slot-ref` にする（無いときは skipped も足さない =
  既存 fixture の出力を動かさない）。
- 予告 `v2.export-engine` は info のまま ` — 空の仮枠 N 件（--storyboard が要る）` を 1 句足す
  （`--json` の `exportGate.line` / `exportGate.slots` にも出る）。verdict 不変。

### export-nle

- `normalizeEdit` が `<project>/planning/script.json` の `kind: "memo"` 行だけを `memos` に読む
  （無い・壊れているは空配列。NLE 書き出しは止めない）。
- xmeml は sequence marker、fcpxml は含むクリップ上の marker。名前は `memo:<text>` /
  `memo[<slot>]:<text>`、位置は `at`（timeline 秒）。fcpxml はクリップのローカル時間へ speed も考慮して写す。
- どのカットにも含まれない `at` は `dropped[]` に `script:<id>` で残す。script.json の無い fixture は
  `memos: []` で、既存 writer の出力は byte 不変（既存 34 テストが通る）。

### 見つけた統合ギャップ: frame-engine の生成 bundle が古かった

起点 `8345e43e9` の `scripts/gen-frame-engine-bundles.mjs --check` は**すでに drift**していた。
`packages/frame-engine/src/timeline/placeholder-card.ts` は Station 8（`3ffd74bb0`）で slot 対応済みだが、
チェックイン済みの `packages/frame-engine/generated/frame-engine.iife.js` は再生成されておらず、
GPU / OSR のページが読む bundle には slot 分岐が無かった。このため最初の実機 ② は完走したが
③ の capture は全面黒（カードが出ない）だった。

`node scripts/gen-frame-engine-bundles.mjs` で bundle を src に同期したところ ③ が通り、
`--check` も current になった。**描画コードは変えていない**（生成物の同期のみ）。ただし
`packages/frame-engine/generated/frame-engine.iife.js` はファイル境界の「読み取りのみ」に
含まれるパスなので、この 1 ファイルだけ境界外の変更として記録する。Station 8 の src を
正典どおり実機へ届けるために必須だった。

### shell reader（読むだけ）

- `apps/shell/extensions/akari-transcript/src/common/daihon-script-lines.ts` は
  `[key: string]: unknown` を持ち、未知キー（`slot`）を保持する。
- `apps/shell/extensions/akari-annotations/src/common/script-lines.ts` は読み取り用に
  `id` / `at` / `text` / `duration` / `done` だけを射影する（`slot` は落ちる）。ただしこの経路は
  **書き戻さない** read-only のタイムライン行なので、ファイル上の `slot` は失われない。UI は別票。
- どちらも本票では触っていない。

## 4. 変更ファイル

- 実装: `packages/render-cut/src/{render-cut,cli-arguments}.mjs`、`packages/edit-lint/src/edit-lint.mjs`、
  `packages/edit-lint/src/lint/{slot,export-gate}.mjs`、`packages/schemas/{script.schema.json,validate-script.mjs}`、
  `packages/export-nle/src/{edit-model,xmeml,fcpxml}.mjs`
- i18n: `packages/i18n/locales/{ja,en}/{render,lint-messages}.json`
- テスト: `packages/render-cut/test/placeholder-storyboard-gate.test.mjs`、
  `packages/edit-lint/test/script-slot-ref.test.mjs`、`packages/export-nle/test/memo-markers.test.mjs`、
  `packages/schemas/test/validate-script.test.mjs`
- 文書: 契約 3 本（placeholder-v1 §7 / §8、script-lines-v0、export-nle-beta）、
  `packages/render-cut/README.md` / `README.ja.md`
- 生成物同期: `packages/frame-engine/generated/frame-engine.iife.js`（上記ギャップの解消）
- 証拠: `packages/render-cut/evidence/2026-10-22-placeholder-storyboard/{FINDINGS.md,receipt.json,capture-2s.png,.gitignore}`
