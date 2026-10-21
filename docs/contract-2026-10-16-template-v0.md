---
lifecycle: accepted
created: 2026-10-16
updated: 2026-10-22
---

# template-v0（テンプレート = 作り方の深さ 3）契約

- 日付: 2026-10-16
- 状態: **v0 受理（2026-10-16 オーナー GO）**。実装は本契約の範囲に限る
- 前提: `contract-2026-10-15-playbook-v0.md`（作り方。本契約はその §8 の「深さ 3」を、範囲を絞って範囲内に入れる）/
  `contract-2026-09-25-canvas-v0.md`（キャンバスと仮枠 = `source.kind: group` + `canvas.origin: plan`）/
  `contract-2026-09-02-asset-reference-model.md`（参照台帳）/ `contract-2026-10-15-project-manifest-v0.md`（依存グラフ）/
  `contract-2026-09-13-extension-kit-v0.md`（キットで配る）
- 発端: 他の編集ソフトでは、作り込み済みのひとまとまり（音・テロップ・動き・尺が決まっていて、映像だけ空いている）を
  ライブラリからタイムラインへ落とし、中の映像だけを入れ替えて使える。作り方（手順を AI が組み立てる）とは別に、
  「映像を変えるだけでいい」ものを同じ仕組みで持ちたい
- スコープ: テンプレートの**形（playbook.json の `template` と断片ファイル）・置き場・検査・ライブラリの棚・タイムラインへ置く規則・仮枠への差し替え規則・テンプレートを書き出す CLI**
- 非スコープ（§7）: Lab での販売の画面 / タイムラインの右クリックから書き出す画面 / テンプレートの中の文字の一括差し替え / プロジェクト全体（edit.json 全部）の配布

## 0. 位置づけ

| 語 | 意味 |
|---|---|
| 作り方 | 深さ 1・2。手順・設定・仮枠。中身（素材）は持たない（playbook-v0） |
| **テンプレート** | **深さ 3 の作り方**。作り込み済みのまとまり 1 つ（`group` の項目 1 つ + その子）と、その中で使う素材の実体を持つ。空いているのは仮枠だけ |
| （呼び名） | 画面・CLI の表示・説明文では必ず「テンプレート」と書き、「テンプレ」と略さない（略すと伝わらない人がいる。オーナー 2026-10-16）。コードの識別子は `template` |
| スロット | テンプレートの中の仮枠のうち、使う人が埋める枠。`placeholders[]` の 1 行と、断片の中の仮枠の項目 1 つを結ぶ |
| 置く（place） | ライブラリからタイムラインへ落とし、まとまり 1 つとして入れる |
| 差し替える（swap） | スロットへ素材を落とし、枠の尺のまま中身を替える |

- テンプレートは作り方の一種で、新しい `kind` や置き場を作らない。`kind: "akari-playbook"`・`depth: 3`・`template` を持つ
- 深さ 3 のテンプレートでも `steps` は必須のまま（「スロットを埋める → 書き出す」の 2 工程でよい）。プロジェクトを始める入口（`akari new --from`）からも使える（§5）

## 1. 置き場

作り方と同じ棚（`~/.akari/playbooks/<id>/`・`channels/<ch>/playbooks/<id>/`・キットの `playbooks/<id>/`）。テンプレートはその中に次を足す。

```
<id>/
  playbook.json            # depth: 3 と template を持つ
  playbook.md
  preview/                 # 任意（playbook-v0 と同じ）
  template/
    item.json              # 断片 = group の項目 1 つ（下の §2）
    media/<file>           # 断片が使う素材の実体
```

## 2. 形

### playbook.json に足すもの

```json
{
  "depth": 3,
  "template": {
    "item": "template/item.json",
    "fps": 30, "width": 1080, "height": 1920,
    "durationSec": 15,
    "slots": [
      { "placeholder": "main", "item": "slot-main" },
      { "placeholder": "product", "item": "slot-product" }
    ],
    "media": [
      { "path": "template/media/jingle.wav", "sha256": "…", "license": "CC0-1.0", "source": "builtin" }
    ]
  }
}
```

- `template.item`: 断片ファイルの相対パス。中身は edit.json v2 の `itemV2` 1 つで、`source.kind` は `group`（`canvas.origin: user`）。
  子は普通の `items[]`（`at` は親からの相対）。断片の中の素材の参照は **`template/media/<file>` の相対パス**だけ（絶対パス・`assets/` 外・URL は fail）
- `template.fps` / `width` / `height` / `durationSec`: 作ったときの値。置く先のプロジェクトと違えば、置くときに時間はフレームに直し（秒で保つ）、画は edit.json の既存の拡縮の規則に任せる
- `template.slots[]`: `placeholder` は `placeholders[].id`、`item` は断片の中の**仮枠の項目**（`source.kind: group`・`canvas.origin: plan`）の `id`。
  スロットの `kind`（video / image / audio）と尺は、`placeholders[]` と仮枠の項目から読む
- `template.media[]`: 断片が参照する素材を**全部**載せる（載っていない参照は fail・載っているのに使われていないものは警告）。
  `sha256` は必須。`source` は playbook-v0 の語彙のうち `builtin` / `lab` / `ai` / `own`（作った人が自分で作り権利を持つもの）。**`site` は fail**。
  `license` は必須。テンプレートそのものの `license` より緩いものは不可（例: テンプレートが `LicenseRef-AKARI-Assets-v0` なら素材はそれか CC0）
- 断片の中の仮枠の葉（`source.kind: "slot"`）は `source.transition_out` を持てる（media の source と同じ欄名・同じ型）。
  差し替え対象の「次へのつなぎ」は骨組みでも外さず残す
- depth 3 は `template` が必須。depth 1・2 は `template` を持たない

### 検査（`validate-playbook.mjs` に足す）

- 上の fail / 警告。断片の JSON が edit.json v2 の `itemV2` の形であること（edit.schema の該当定義で検査）
- スロットの `item` が断片の中に在り、仮枠の項目であること。`placeholders[]` のうちスロットに結ばれていないものは警告
- `media[].sha256` が実体と一致すること

## 3. ライブラリの棚（2026-10-16 改訂 — vocabulary-v0 §2）

- **ライブラリに並べるのはテンプレートだけ**。深さ 1・2 の作り方は文書なので棚に並べない（ホームの「作り始める」が入口）。表紙は `preview`、タイルに「尺・空き枠の数」の印
- 棚からドラッグできるのはテンプレート。落とすと §4 のとおり 1 つのまとまりになる
- （改訂前は「作り方の棚」を足し、深さ 2 も落とせるとしていた。深さ 2 を骨として置く機能は「作り方から始める」側に寄せる）

## 4. 置く・差し替える

### 置く

1. 落とした位置のフレーム・落としたトラックに、まとまり 1 つとして入れる。そのトラックのその区間が埋まっていれば、新しいトラックを足して入れる（既存の素材のドロップの規則に合わせる）
2. 断片の素材は `<project>/assets/templates/<playbook-id>/` へ写す（同じボリュームならハードリンク・違えばコピー。同名で中身が違えば `-2` を付ける = シーンの共通素材と同じ規則）。参照をそのパスに書き換える
3. 項目の `id` はすべて新しく振り直す（同じテンプレートを 2 回置いても衝突しない）。まとまりの `name` はテンプレートの `name`
4. 参照台帳に写した素材を載せる。プロジェクトに `.akari/manifest.json` があれば `uses` の線（そのシーン / プロジェクト → `asset:...`）を足す
5. 1 回の取り消しで全部戻る

### 差し替える

- 仮枠（テンプレートのスロットに限らず、`canvas.origin: plan` の項目すべて）に素材を落としたとき:
  - 空なら今の規則のまま中へ入れる（枠の尺に収める）
  - **すでに素材が 1 つ入っていれば、その素材を入れ替える**（位置と尺は枠に合わせたまま。音は入れ替えない）
- 合わない素材を落としたとき（スロットが映像なのに音を落とした 等）は入れずに知らせる。尺が足りない映像は入れたうえで「足りない」と知らせる
- タイムラインで、テンプレートから置いたまとまりの中のスロットは、まとまりを閉じたままでもドロップの的になる

## 5. 始める（`akari new --from` と `akari playbook apply`）

- テンプレートを `akari new --from <id>` で始めたときは、新しいプロジェクトの edit.json の 0 秒にまとまりを 1 つ置く（§4 の「置く」と同じ処理）。
  既存のプロジェクトへの `akari playbook apply` も同じ（最後のフレームの後ろに置く）

## 6. 書き出す（CLI）

- `akari playbook template <project> --item <group-item-id> --id <playbook-id> [--name ...] [--out ~/.akari/playbooks]`:
  edit.json の group の項目 1 つを断片にし、中で使う素材を `template/media/` へ写し、`sha256` と `license` を埋めてテンプレートを書く
  - 子の仮枠（`canvas.origin: plan`）をスロットにする。`placeholders[]` は仮枠の `intent` を `role` に、中身の種類を `kind` に
  - 素材の `license` / `source` は参照台帳と `meta.json` から写す。分からない素材があれば**書き出さずに止め**、どれが分からないかを出す（`--license-own <license>` を付けたときだけ、出どころ不明を `own` として通す）
  - `site` の素材が入っていれば止める（その素材を仮枠にしてから書き出す案内）

## 7. 非スコープ

- Lab での販売・審査の画面（キットで配る経路は既存のまま使える）
- タイムラインの右クリック「テンプレートとして書き出す」の画面（CLI だけ先に）
- テンプレートの中の文字（テロップ）をまとめて差し替える入力欄
- プロジェクト全体の配布（edit.json 全部 + 全素材）

## 8. v0.1 追記（2026-10-22）— 複数トラック・設定・再利用メモ・slot の葉・ID 再配線

起点のタスク: `2026-10-22-placeholder-template`（Station 8-c）。**追加のみ**で、`template.tracks` を持たない
v0 の形（`template.item` = `canvas.origin: user` の group 1 つ）はそのまま有効。depth 1・2 の作り方も変わらない。

### 8.1 形

- `template.tracks[]`: edit.json v2 の `tracks[]` と同じ形（`id` / `lane` / `items`、任意で `name` / `muted` / `target` / `sync`）。
  中の item は edit.json v2 の item（`slot` の葉を含む）。`items[].at` はトラック上（0 起点）、子の `at` は親からの相対。
  `tracks` を持つテンプレは `template.item` を省略できる（`item` を書くときは `template/item.json` だけ）
- `template.slots[]`: `item` は **slot の葉**（`source.kind: "slot"` の item）の `id` を指せる。従来の group + `canvas.origin: plan` も可。
  `placeholders[].kind` は `slot.expects.kind` から（`part` は `video` として数える）、`role` は `slot.role ?? slot.intent` から導く
- `template.settings`: 全体設定。`output.background` / `output.look`（edit.json の `output` と同じ形）、
  `audio`（BGM の `ducking` / `duck_db` / `duck_attack` / `duck_release` などの計画）、`lut`（既定の LUT のプリセット参照）。
  `akari new --from` は `output.background` / `output.look`（無ければ `lut` を `{ "lut": … }` として）を新しいプロジェクトの
  `output` に写す。空きの仮枠には `slot.audio_defaults` として音の既定が付く（placeholder-v1 §1.1 の欄）
- `template.reuse_notes[]`: `{ id, text, by?, slot? }`。`slot.notes[]` のうち `by: "plan"` と、明示で残したものを載せる。
  `slot` はテンプレ内の item id。案件限定メモ（`by: "user"` / `by: "agent"`）は既定で持ち越さない
- slot どうしの依存（生成の入力・参照元）は **item の `slot.depends`** に入っているので別欄は作らない。
  **ID の再配線表（`id_map`）は template に持たない**。template の中では元 id のまま

### 8.2 置く（`akari new --from` / `akari playbook apply`）

- `template.tracks` があるときは、1 つの group を置く代わりに **tracks を写して slot の葉を作る**（グループを作らない）。
  無いときは v0 §5 のまま（group 1 つを置く）。新プロジェクトの edit-lint は pass し、warning は `v2.slot-unfilled` だけになる形を保つ
  （overlay の部品は cuts と同じトラックに混ぜず、別トラックに置く形が前提。混ぜると `timeline.tracks.declaration-missing` が出る）
- ID は **衝突したときだけ**振り直す（`<id>-2`, `<id>-3`…）。振り直したときは `slot.from` に元の id を残し、
  同じ対応表で `slot.depends[].slot`・音声 item の `link`・作り方の写しの `template.slots[].item` と `template.reuse_notes[].slot` を更新する
- 素材は v0 §4 と同じ（`template/media/<file>` → `assets/templates/<playbook-id>/`・sha256 の確認・同ハードリンクとコピー・衝突は `-2`）。
  生成のレシピ（`slot.drafts[].ref` = `template/drafts/<file>`）も同じ場所へ写し、参照を `assets/templates/<playbook-id>/<file>` に書き換える
- 参照台帳・manifest の `uses` の線は v0 §4 と同じ

### 8.3 書き出す（`harvest-playbook --template`）

`record-playbook.mjs <project> --template --id <playbook-id> --name <name> --category <category> [--out <playbooks-dir>] [--license <license>] [--license-own <license>] [--keep-user-notes]`

要素ごとに **保持 / 差し替え / パラメータ化** を決める（内部の Astra §5 の 6 か条）。

1. **差し替え対象**: `source.kind: "media"` の item は `unbindSlot` で束縛を外し、`slot` の葉にする。`slot` 欄が無い item には
   `slot: { intent: <name>, expects: { kind } }` を生成する（`expects.kind` は名前末尾の `[video]` / `[image]` / `[audio]`、
   無ければ素材の拡張子、audio レーンなら `audio`）。目的・`frame` / `fit` / `on_*` / `look`・`slot.audio_defaults`（音量・フェード・ダッキング）・`depends` は残す
2. **生成**: `slot.drafts.<route>.ref` のファイルを `template/drafts/` に同梱し、`ref` を `template/drafts/<file>` に書き換える。
   レシピの中の `inputs` / `first_frame` のうち、edit の item に解決できるものは `slot.depends[{ slot, as }]` として残す。
   生成された出力（mp4 / png）は抜く
3. **継承しない**: 生成ジョブ ID・失敗状態・採用済み判定（レシピの JSON からは `job` / `status` / `adopted` / `history` 等を落とす）・
   `locked`・`review.json` の注釈・生成の `.meta.json` サイドカー
4. **コード部品**（html / three / vgpu）: 既定で中身ごと残す。依存ファイルを `template/media/` に同梱する。`site` の素材は同梱できないので、
   その item を仮枠（`expects.kind: "part"`）にして FINDINGS に残す。題材固有の文字は `source.text` / html の直書きを FINDINGS に
   「パラメータ化候補」として列挙するだけ（自動では書き換えない）
5. **ID**: template の中では元 id のまま。振り直しは置く側（8.2）
6. **メモ**: `slot.notes[]` のうち `by: "plan"` だけ残し、`template.reuse_notes[]` にも同じものを載せる。`by: "user"` は `--keep-user-notes` のときだけ

尺の集計（役割の集約・設定の `targetDurationSec`）は直下の item だけでなく group の子も走査する（既存の不足の修正。既存の出力は不変）。

### 8.4 検査（`validate-playbook` に足したもの）

- `tracks` があるとき: lane は `visual` / `audio` の 2 値、item は edit.schema の itemV2（audio レーンは `itemV2AudioMedia`）、
  id（トラックと item）の一意、`slots[].item` の存在と仮枠であること、`depends` の参照先の存在と自己依存の禁止、
  レーンと `expects.kind` の整合（`audio` は audio レーンだけ）
- 素材の同梱・sha256・権利（`site` は fail）・`template.drafts/` の参照存在は v0 と同じ規則を `tracks` にも当てる
- `placeholders[].kind` と `slot.expects.kind` の食い違いは警告

### 8.5 分かっている限界（後続の票）

- **トランジション（2026-10-22 解除）**: 仮枠の葉の `source` も `transition_out` を持てる（`slot` 欄には足さない）。
  `harvest-playbook --template` は差し替え対象ののりしろを仮枠の葉に残し、`bindSlot` が素材へ引き継ぐ。
  空の仮枠のままでのカード → 次のカットの評価は frame-engine の `placeholderTransitions` が担う
- 生成の入力は、レシピか edit の item に解決できるものだけを依存にする（解決できない入力は残さない）
- 部品の文字・画像の自動パラメータ化、Lab での販売・テンプレートのドラッグ書き出しの画面は v0 §7 の非スコープのまま
