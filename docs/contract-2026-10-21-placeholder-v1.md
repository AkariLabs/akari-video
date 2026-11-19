# 仮枠 v1（placeholder slot）契約 — 葉の `source.kind: "slot"`・`slot` 欄・`bindSlot`

> 2026-10-21 起票。対象 = edit.json v2 の仮枠。plan.json の仮枠役は **2026-09-13 に退役済みで、復活しない**。
> 企画の正本は `research-plan.json` / `planning/`、タイムラインの正本は edit.json。plan-edit は既存どおり edit.json を書く。

## 1. 形

### 1.1 空の仮枠 = 葉の `source.kind: "slot"`

```jsonc
{
  "id": "slot-closeup", "name": "商品の寄り [video]", "at": 240, "duration": 120,
  "transform": { "scale": 1.25 },                 // 入ったら効く見た目の設定（任意）
  "source": {
    "kind": "slot", "standin": "assets/standin.png",
    "transition_out": { "type": "dissolve", "duration": 0.4 }   // 次へのつなぎ（media と同じ形・任意）
  },
  "slot": {
    "intent": "手触りが伝わる寄り。ゆっくり回り込む",
    "expects": { "kind": "video", "aspect": "16:9", "min_px": [1920, 1080],
                 "audio": "optional", "alpha": false, "color": "rec709" },
    "role": "broll",
    "route": "generate",
    "drafts": { "generate": { "ref": "drafts/gen.json" } },
    "frame": { "x": 0.2, "y": 0.1, "w": 0.6, "h": 0.6 },
    "fit": "cover",
    "on_audio": "keep",
    "on_short": "freeze",
    "on_long": "trim_start",
    "look": "presets/looks/warm.json",
    "depends": [{ "slot": "slot-hands", "as": "first_frame" }],
    "notes": [{ "id": "n1", "by": "plan", "text": "価格の吹き出しと重ならない右側に" }],
    "from": "legacy-slot-1"
  }
}
```

- `standin` は**見た目用の下書き**。無ければ intent の仮枠カードを描く。
- `transition_out` は仮枠の段階で決めた**次へのつなぎ**（`media` の `source` と同じ欄名・同じ `$ref: transitionOut`、`null` 可）。
  `bindSlot` が素材の `source` へ写し（仮枠の指定が正。未指定なら素材側を触らない）、`unbindSlot` が仮枠の `source` へ戻す。
  空の仮枠のままでも、次のカット・次の仮枠カードとの境目で frame-engine の時間軸評価に載る（§4）。
- `frame` は**出力座標 0..1 の箱**（`x + w <= 1` / `y + h <= 1`）。`transform` / `crop` は束縛時に導出する。
- `expects.kind: "part"` は HTML / 3D などのコード部品を受ける。`kind: "video"` は HTML を拒まない（R1）。
- `drafts` は**ファイル参照**だけを持つ。生成 meta・指示書・撮影表の本文を edit.json へ入れない。
- `slot` 欄は **item 直下**。`source.kind` が `slot` でなくなった後（埋まった後）も残す。
- 音の仮枠は **audio lane** の item で `source.kind: "slot"`・`expects.kind: "audio"`。音量・フェード・ダッキングは `slot.audio_defaults` に先に置き、`bindSlot` が既存の item 直下の欄へ写す（欄の位置は変えない）。
- edit.json v2 のトップレベルは従来の 7 欄のまま。`markers[]` は足さない（時刻メモは `script.json` の memo 行）。

### 1.2 状態は導出する（欄を持たない）

`slotState(item)` の 1 関数だけが状態を決める。

| 条件 | 状態 |
|---|---|
| `item.locked === true` | `locked`（確定） |
| `source.kind === "slot"` かつ `standin` が無い | `empty` |
| `source.kind === "slot"` かつ `standin` がある | `draft` |
| `source.kind !== "slot"` | `filled` |

生成ジョブの状態は従来どおり `generation-meta` が持つ。素材の束縛・承認/ロック・生成ジョブを 1 本の梯子にしない。

### 1.3 種類の判定

`slot.expects.kind` を優先する。無いときだけ名前末尾の `[video]` / `[image]` / `[audio]` に落ちる（後方互換）。
`expects.kind` と名前末尾が食い違うときは保存時 lint が warning を出し、`edit-lint fix` が名前末尾に合わせて `expects.kind` を直す。

## 2. `bindSlot` — 埋める唯一の入口

```ts
bindSlot(edit, { itemId, material: { kind: "media" | "html" | …, path, probe? } })
  → { edit, diagnostics[] }
```

純関数。I/O せず、寸法・尺・音声の有無・色は呼び手が `probe` で渡す。UI の drop（`planSlotDrop` / `swapPlannedSlot`）と、仮枠の差し替え（`on_audio` を宣言した `replaceMaterial`）はこの関数を通る。仮枠を使わない media item の差し替え（`replaceMaterial`）は、統合前と同じ規則（§3）で `source` だけを差し替える。

1. **適合検査**: `expects` と照合する。種類違いは **error**（source を変えない）。縦横比・最小画素・alpha・音声・色の不一致は **warning** で束縛は続ける。`expects.kind: "audio"` の item は audio lane にだけ置ける。
2. **時間の解決**: **枠の尺が正**。素材が短ければ `on_short`（既定 `freeze`）、長ければ `on_long`（既定 `trim_start`）。既にある `media.in` を 0 に上書きしない。`speed` を選んだときは `speed = 素材の使える尺 / 枠の尺`。
3. **空間の解決**: `frame` + `fit` から `transform` / `crop` を導出する。`output.geometry` が無い（fit 互換）ときは contain を fit 基準の scale へ直し、`cover` または `output.geometry: "source"` では素材実寸基準の scale と crop を使う。`frame` が無ければ従来の全面 contain。
4. **音の関連**: `on_audio` が**宣言されているときだけ**音を変える。`mute`（`item.audio: false`）/ `keep`（指定を消す）/ `split-speech`（`cut-audio-split` と同じ形 = 映像 `audio: false` + `role: "speech"` の audio item を `link` で結ぶ）。未宣言なら item の既存の音の欄（`audio: false` など）を触らない。`slot.audio_defaults` は audio item の既存欄（visual は `source.gain_db` / `source.mute`）へ写す。
5. **参照更新**: `source` だけを素材へ差し替える。`slot` 欄（`from` を含む）・id・トラック・尺は不変。

`unbindSlot(edit, { itemId })` は素材を抜いて `source.kind: "slot"` に戻す。`slot` 欄はそのまま残す（使い回しの入口。template 拡張は別票）。

## 3. 後方互換（既存 2 系統）

(a) `group` + `canvas.origin: "plan"` は**場面の器**として有効のまま。子が無い plan キャンバスを仮枠として扱う読み手の挙動は変えない。
(b) generation-v0 の文字カード仮枠（media item + 隣の `.meta.json`）は `slot` 欄を**任意で**持てる。sha256 結線は壊さない。
既存 fixture（schemas / edit-store / render-cut）は無変更で通る。

`planSlotDrop` / `swapPlannedSlot` / `replaceMaterial` の既存呼び出しはそのまま動くが、意図的に次が変わる。

- 仮枠を埋めるときは `source.in` を **0 に戻さない**（利用者が決めた in を尊重する）。
- 仮枠を使わない media item の差し替え（`replaceMaterial`）は、統合前と同じ結果にする: `source` だけを差し替え、`in: 0`・`freeze: null` に戻し、item の `audio` などは保つ。尺の規則も統合前と同じ（画像=窓の尺 / 動画=実尺と窓の短い方 / 音声=次の葉の手前まで）。
- `on_audio` による音の変更は、item が仮枠（`slot` 欄）で `slot.on_audio` を明示しているときだけ。
- 種類の判定は `expects.kind` が先。名前末尾は fallback。

## 4. 時間軸評価（frame-engine）

`source.kind: "slot"` の葉は、既存の plan キャンバスと同じ**仮枠カード**で描く。

- `standin` があればその画像を箱へ cover で描く（動画 standin は通常の media 経路が別途解決する。frame-engine の仮枠経路は静止画のみ）。プレビューでは DOM カードの背景に静止画の standin を cover で敷く（host が still と同じ asset ストリームで URL にして summary の `slotStandinUrls` で渡す。動画 standin は対象外）。
- 無ければ `intent` のカード。`frame` があればその箱の中だけに描き、外は透明。無ければ全面。
- プレビューは canvas ではなく**段の z に乗る DOM 投影**で仮枠カードを描く（§10.5）。**プレビューの限界**: `transition_out`（カードと次のクリップの窓）はプレビューの DOM カードでは描かない（書き出しの計画にだけ効く）。窓の位置・長さの規則は上の段落のとおりで、プレビューでの表示は将来の票。書き出しの base 層のカードは、cut も宣言 layer も無い時刻にだけ出るため、全面 HTML の下に出る限界がある（書き出しは未充足の仮枠で門が閉まる設計。z の修正は Station 8-o）。
- `internal-model` の投影は `kind: "placeholder"`。既存の plan キャンバス投影に揃える。`source.transition_out` は
  media の投影と同じ形で `source` と `declaration` に通す。
- 仮枠カードの `transition_out` は、次のカット・次の仮枠カードとの境目で窓を作る（cut 同士の `transitionWindows` とは
  別の `placeholderTransitions`）。窓の位置・長さは cut と同じ `planTrackTransitions` の規則（宣言尺・両側の余り・
  取り合い）で決め、窓の中はカードと次のクリップを進行度つきで重ねる。**宣言がある境目だけ**動く。
- **golden 不変**（既存 fixture に slot は無い）。書き出しの門は §7（render-cut は既定で止まり、`--storyboard` で仮枠のまま出せる）。

## 5. 保存時 lint（edit-lint）

**error**

- 型・単位・ID 一意・`depends` の参照切れ・自己依存・循環
- `lane` 不整合（`expects.kind: "audio"` の仮枠が visual トラックに居る等）
- `frame` が 0..1 の外、`w` / `h` が 0 以下、`x + w > 1` / `y + h > 1`
- `standin` の参照切れ
- `source.kind: "slot"` なのに `slot` 欄が無い

**warning**

- `expects.kind` と名前末尾 `[video]` の不一致
- `drafts` の参照切れ
- 空の仮枠が残っている件数（`v2.slot-unfilled`）

`edit-lint fix` は「名前末尾 `[video]` / `[image]` / `[audio]` → `expects.kind`」の 1 つを自動修正する。

## 6. 限界（後続の票）

- 右パネル（仮枠の編集 UI）と「＋ 仮枠」メニューは §10 に移した（2026-10-22 実装済み）
- 動画 standin の仮枠経路での解決
- `frame` の contain は「箱へ収める」まで。焦点（どこを切るか）の指定は持たない
- 骨組み（template）への引き取りは §9 に移した（2026-10-22 実装済み）

## 7. 書き出しの門と `--storyboard`

- `render-cut` は lint の直後に `edit.tracks` を再帰し、`source.kind: "slot"` の葉を数える
  （`slotState` の語彙で `empty` / `draft` の両方。standin の有無は問わない。`locked` は確定なので数えない）
- 1 件以上なら**既定で止める**（`RefusalError`・exit 2）。メッセージは
  「空の仮枠が N 件: ids。仮枠のまま書き出すなら `--storyboard`」（ja / en は render-cut の i18n カタログ）
- `--plan-only` は止めずに warning を 1 件出す（門の判定は同じ関数）
- `--storyboard` は「仮枠のまま出す」明示の同意。通常の経路で描き（仮枠カードは frame-engine /
  gpu-export が既に描く。**新しい描画経路は作らない**）、receipt の
  `provenance.storyboard = { slots: [{ id, state, kind, track }] }` に何を仮枠のまま出したかを残す。
  空の仮枠が 0 件でも `--storyboard` は無害で、receipt には `{ slots: [] }` が載る
- `--storyboard` と `--plan-only` の併用は plan のみ（receipt は書かない）。warning も出さない
- 未充填の音の仮枠は従来どおり無音（この票では変えない）
- 書き出し予告（edit-lint `v2.export-engine`）は info のまま「空の仮枠 N 件（`--storyboard` が要る）」を 1 句足す。verdict は変えない
- 仮枠の無いプロジェクトの render-cut / export-nle の出力は byte 不変

## 8. script.json の `slot` と NLE マーカー

- `planning/script.json` の `lines[].slot`（任意・文字列）は edit.json の item id（`slot` 欄を持つ item）を指す。
  `kind: memo` / `plan` のどちらでも持てる。`placeholder`（作り方の仮枠 id）とは別の欄
- `validate-script` は `slot` が文字列であることだけを見る（edit.json を読まない = 存在検査はしない）
- edit-lint は `planning/script.json` があれば `lines[].slot` の参照切れを warning `script.slot-ref` にする
- export-nle は memo 行を sequence marker に写す。名前は `memo:<text>`、`slot` があれば
  `memo[<slot>]:<text>`。位置は `at`（出力軸の秒）。どのカットにも含まれない時刻は `dropped[]` に同じ形（`script:<id>`）で残す
- `planning/script.json` が無いプロジェクトの xmeml / fcpxml は byte 不変
- shell の台本 reader（`script-lines.ts` / `daihon-script-lines.ts`）はこの票では触らない。UI は別票

## 9. template-v0 との接続（2026-10-22）

- 複数トラック・設定・再利用メモ・slot の葉を持つ template（v0.1）と、終わったプロジェクトからの抜き出し
  （`harvest-playbook --template`）、`akari new --from` による slot の葉の生成は
  [contract-2026-10-16-template-v0.md](contract-2026-10-16-template-v0.md) §8 が正本。本契約の欄（`slot` の形・`slotState`・
  `bindSlot` / `unbindSlot`・lint）は変えない
- 仮枠の葉の `source` は `transition_out` を持てる（2026-10-22 Station 8-d で追加・§1.1）。骨組みにのりしろが残る

### 9.1 plan-edit が仮枠を並べる（2026-10-22）

plan-edit の素材なし経路は [skills/plan-edit/slots.md](../skills/plan-edit/slots.md) を本文とし、質問対話で決めた構成を、
動画全体の仮枠（`source.kind: "slot"` の葉）として edit.json v2 の映像・音トラックに最初から並べる。各仮枠は
`intent` / `expects` / `role` / `route` / `drafts` / `frame` + `fit` / `on_audio` / `on_short` / `on_long` / `look` /
`depends` / `notes` を持ち、字幕は仮枠にしない（`captions.json` のまま）。生成器
`skills/plan-edit/bin/scaffold-slots.mjs` が対話結果から edit.json と `planning/script.json` の予定行（`slot` 参照）を書き、
`edit-lint` は PASS（warning は `v2.slot-unfilled` だけ）、`render-cut --plan-only` と `--storyboard` で仮枠のまま確認できる。
埋める作業は route ごとのスキル（`generate-*` / `author-*` / `generate-video` ほか）が担い、`bindSlot` が同じ item に入れる。

## 10. 画面（最小・2026-10-22 実装）

> 対象は Theia shell のタイムライン / 右パネル。見た目の最終判断はオーナー（モック =
> `explainers/2026-10-21-placeholder-panel.html`）。レーンは `tsc -b` + `node --test` の headless まで。
> 文言は `packages/i18n/locales/{ja,en}/annotations.json` の `annotations.slotPanel.*`。

### 10.1 「＋ 仮枠」メニュー

- コマンド `akari.timeline.newSlot.<route>`（route = `shoot` / `author` / `generate` / `external` / `undecided`）を
  `annotations` のサブメニューに並べる。タイムラインの空白の右クリックメニューにも同じ 5 項目を出す
- 並びと言葉はモックの 5 列。**撮る・手持ち / コードで書く / AI で作る / 外のソフト / 未定**
- 選ぶと `source.kind: "slot"` の葉を**現在の再生位置**へ既定 **5 秒**で置く。書くのは §1.1 の
  `source.kind` と item 直下の `slot` 欄だけ（`route` と、列から決まる `expects.kind`）。素材には触らない
- `expects.kind` は列から決める: 撮る・手持ち = `video` / コード = `part` / AI = `video` /
  外のソフト = `video` / 未定 = **持たない**（目的だけの仮枠）
- 置く段は、希望の段（右クリックした段）が映像でロックされておらず範囲が空いていればそこ、
  無ければ**いちばん上の空いている映像の段**、それも無ければ新しい段。1 回の commit で置き、置いた 1 枚を選んで開く
- route 語彙には手持ち用の `import` がある（`SlotV2.route` の既存語彙）。メニューの 5 列には出さず、
  右パネルの作り方の切り替えで選べる（色は `shoot` と同じ）
- **新しい段の名前**: 仮枠のために新しく作る映像の段には名前「仮枠」を付ける（F ツールも同じ）。希望の段が使えないとき、
  空いている「仮枠」という名前の段があれば新しい段を増やさずそこへ置く。置いたあとの通知は
  「仮枠を置きました（<段の表示名>）」、新しい段なら「新しい段「仮枠」に仮枠を置きました」

### 10.1.1 仮枠ツール（F）

- タイムラインの仮枠ツール（F）で段の空白へ描いた枠も、「＋ 仮枠」と同じ `source.kind: "slot"` の葉として置く（描いた範囲と段。PNG の素材は作らない）
- 映像の段は `route: "undecided"`（`expects` なし）、音の段は `expects.kind: "audio"`（§1.1）。下の映像があって半分サイズで置くときは `slot.frame` の箱（中央の 0.5 角）へ写す
- 置いた後は「＋ 仮枠」と同じく選び直して右パネルを開く。段のロック・並びの変化・別のクリップとの重なりの門は従来どおり

### 10.2 右パネル（`slot` 欄を持つ item）

上から 4 段。状態は `slotState` の導出値（空 / 下書き / 埋まった / 確定）で、欄には持たない（§1.2）。

1. **目的とメモ**: 状態（段の表示つき）・`intent`・`notes[]`（`by` = plan / user / agent、追記と削除）
2. **作り方**: `route` の切り替え・`expects.kind`・`drafts.<route>.ref`（今の route の下書きだけを見せ、
   他の route の下書きは触らない）・`role`
3. **入ったら効く設定**: `frame`（x / y / w / h）・`fit`（contain / cover）・`on_audio`（keep / mute / split-speech）・
   `on_short`（freeze / speed / extend）・`on_long`（trim_start / trim_center / speed）・`look`・
   `slot.audio_defaults`（gain_db / fade_in / fade_out / ducking など。音の仮枠向け）
4. **依存**: `depends[]`（`slot` + `as` = first_frame / last_frame / reference。追記と削除）

- 画面からの編集は既存の `updateItem` の作法で、パスの `slot.*` を `slotPanelPatch` 1 本に通して
  edit.json の `slot` 欄へ書き戻す（空文字・null はその欄を消して既定へ戻す）
- `slot.*` 以外の欄（`name`・`transform` など）は既存の欄のまま。保存時の妥当性は §5 の lint が正
- 依存の参照切れ・循環の検査は保存時 lint（§5）に任せる。パネルは文字列の id を書くだけ
- `route = generate` の「作り方」は下書き参照の欄の代わりに、生成の下書き（モデル / プロンプト / 長さ / 見積り…）と「生成する」を出す。
  下書きの正本は `.akari/generation/<itemId>.inputs.json` で、`slot.drafts.generate.ref` にはその相対パスだけを書く（本文は edit.json に入れない・§1.1）。
  初回は既定モデル（最初の絵が必須でない行）・枠の尺・`slot.intent` から作る
- 「生成する」は下書きのモデル 1 本で候補を作り、候補パネルで見比べる。候補の採用は `bindSlot`
  （枠の尺が正・`frame` / `fit` / `on_short` が効く・`slot` 欄は不変で、`drafts.generate.ref` だけが増える）。素材 sidecar は作らない
- 候補生成は generate CLI が slot を受ける（`--candidate` と `--inputs` の下書きが前提。尺は枠から、stand-in の参照は省く）
- **生成の判定は実アプリのスナップショットの形に合わせる**: 選択のスナップショット（`treeItemSnapshot`）は全 item に `sourceKind` を持ち、仮枠は `source`（`standin` を含む）も載せる。生成の対象かどうかは `sourceKind === "slot"` かつ `slot.route === "generate"` で決める（埋まった仮枠は `sourceKind` が `media` になり対象外）
- **生成の状態**: 仮枠には素材 sidecar が無く、状態は走っている候補作りの有無だけで決まる。候補作りが終わる（完了・失敗・キャンセル・承認の取りやめのどれでも）と「生成中」を戻す。「生成する」は費用承認の前から二重起動を弾く（承認ダイアログが二重に出ない・有料バッチは 1 本）。下書きの読み込みが選択の移動で中断されても読み込み済みの印は残さず、戻ったときに読み直す
- **下書きの寿命**: 下書き（`.akari/generation/<itemId>.inputs.json`・進捗）と候補（`assets/generated/candidates/<itemId>/`）は、仮枠を削除しても消さない（削除を Undo すると同じ id が下書きごと戻る）。代わりに、残骸が残っている id は新しい仮枠に割り当てない（`nextSlotItemId` の予約。「＋ 仮枠」と仮枠ツールの両方）。再利用した id が古い下書き・候補を引き継ぐことはない。`slot.drafts.generate.ref` は下書きの保存に成功したあとに書き、同じ仮枠への書き込みは 1 本にまとめる（Undo が 1 つ）

### 10.3 タイムラインの仮枠

- `slot` 欄を持つ葉は**点線**（1.5px dashed）で描く。色は route ごと（モックの 5 色）:

  | route | 色 |
  |---|---|
  | `shoot` / `import`（撮る・手持ち） | `#a8b4c3` |
  | `author`（コードで書く） | `#4fd39a` |
  | `generate`（AI で作る） | `#b28dff` |
  | `external`（外のソフト） | `#ff9f3d` |
  | `undecided`（未定） | `#ffcf5c` |

- `filled` / `locked`（埋まった / 確定）は**実線**。`locked` は不透明度を下げる
- 既存の plan キャンバスの点線（プレビューの仮枠 overlay）は従来どおりで、この票では変えない
- 素材を仮枠へ落とす・差し替える操作は既存どおり `bindSlot` を通る（§2。この票では変えない）
- **最上位の葉も木行として描く**: トラック直下の仮枠（内部 `placeholder`）は互換ビューの cuts / layers / overlays のどこにも入らないため、グループの子と同じく木行（`akari-timeline-tree-item`）として描き、クリックで選択して右パネルを開く。最上位の media / html / captions は従来どおり互換ビュー経路のまま（二重に描かない）。**描く行は段の本来の行（top 0・通常の行高）**で、段の下にもう 1 行足さず段も高くならない（media / html のチップと同じ見え方。同じ段の同じ時刻に別の素材は置けないので重ならない）。グループの見出し行は従来どおり段の下に積み、仮枠のキーフレームのプロパティ行だけ段の下に足す
- **最上位の葉は掴んで動かせる**: グループのチップと同じ操作で、本体を掴んで左右に動かし（`at`）、右端・左端 12px で尺を変える（左端は `at` と尺を反対向きに同じだけ動かし右端は動かない。`at >= 0`・尺 `>= 1` に丸める）。**左端の尺変更は仮枠だけ**で、グループのチップの左端 12px は従来どおり「移動」（グループの尺変更は右端のみ。オーナー裁定 2026-11-10）。ロックされた段ではグループも含めて拒否する。押下の判定・ドラッグ中の見た目・離したあとの復元は DOM を使わない純関数（`chipGrabPlan` / `chipDragStyle` / `chipRestoreStyle`）に切り出してテストで固定する。グループの子の葉と段をまたぐ縦の移動はこの票の対象外

### 10.5 プレビューでの選択

- プレビューに描かれた仮枠カード（段の z に乗る DOM 要素）をクリックすると、タイムラインの同じ葉が選ばれ右パネルが開く。ズーム 105% 超でもパンに奪われない（直接操作面として扱う）。ペン・矩形・クロップ・遠近パネル・モーション描画中は押しても選ばない
- 当たり判定は DOM 要素そのもの（canvas の当たり判定には頼らない。canvas には仮枠カードを描かないので、UI の非表示を知らない判定は見えないカードを選んでしまうため）。frame-engine の純関数 `placeholderCardAt` / `placeholderCardBox` は書き出しの計画側が使う。対象は plan がその時刻に実際に描く 1 枚（区間に入るカードのうち `track` が最小、同じなら `at` が早い）
- 選択のチャンネルは `akari-preview-slot-selected { itemId: string | null }`（webview → host）→ イベント `akari.preview.slotSelected { editUri, itemId }` → タイムラインの `handleSlotSelection`。`null` は、いま選んでいるのがその仮枠のときだけ解除する
- **プレビューのカードは段の z の DOM 投影**。canvas のカードは書き出し用で、プレビューでは描かない（`placeholderText` を frame-engine の plan に渡さない）。cut も宣言 layer も無い時刻にしか出ない base 層のカードは、全面 HTML の背景の下に隠れてしまうため
- **段の非表示**: 仮枠しか居ない段でも効く。host が summary に `placeholderTrackScopes`（段 id → 隠し状態の名前空間 `overlays` / `layers` / `cuts` と番号）を載せ、投影はタイムラインの隠し状態（overlay は番号、cut / layer は種別ごとの番号、全段の一括を含む）を引く。非表示の段のカードは出さず、選択枠も出さない
- **更新**: 仮枠の追加・削除・移動（`placeholderTracks` / `placeholderTrackScopes` / `slotStandinUrls` の差分）は増分更新で、webview を作り直さない。エンジンの時間線が替わってから投影と選択枠を描き直す。作り直しが起きる更新（新しい standin の配信など）に備え、host は選んだカードを覚え（`akari-preview-select-slot` で ready 時に戻す）、別の対象が選ばれたら忘れる
- 投影は overlay-stage の `[data-akari-slot-id]` 要素（点線の枠・名前・意図・置き換えヒント）。z は HTML 部品と同じ `zForItem` / `zForTrack`、同時刻に複数あれば段ごとに全部出す。幾何と z は純関数 `slotCardProjection`。クリック（左ボタンの pointerdown）はその要素で受け、選択は下のチャンネルへ流す。canvas 上の当たり判定は使わない
- 選んだカードにはプレビュー上で、layer と同じ流儀の黄色（`#ffcf5c`、タイムラインの route `undecided` と同じ色）の**実線の選択枠 + 4 隅のハンドル**（`#slot-select-box`）を重ね、再生でカードが居なくなれば消す。カード要素の太い点線は使わず、選択の見た目はこの枠に一本化する。別の対象（layer / cut / 字幕 / overlay）が選ばれた入口で、次の tick を待たずに静かに外れる。選択枠とカードの線幅は一時停止中のリサイズにも追従する。同じカードを押し直すとホストへ再送する
- **選択枠で `slot.frame` を書き戻す**: 枠の本体を掴むと移動、4 隅のハンドルは反対の角を固定した大きさ変更。幾何（出力 px のドラッグ量 → 0〜1・小数 4 桁の `frame`、最小 0.05・出力の外へ出さない）は純関数 `slotFrameFromDrag`。ドラッグ中はカードと枠の見た目だけが動き、数 px 未満の動きは移動扱いにしない
- 確定は離した時の 1 回だけ。`akari-preview-slot-frame-write { itemId, frame }`（webview → host）→ イベント `akari.preview.slotFrameWrite { editUri, itemId, frame }` → タイムラインの `handleSlotFrameWrite`。右パネルの x / y / w / h と同じ `slotPanelPatch` → `commitEditMutation` を通る（パッチは commit に渡された文書の item の `slot` から作るので、キューで待つ間に入った目的・メモ・下書き参照の更新を巻き戻さない）ので、Undo 1 回で戻り、右パネルの数値欄も同じ値になる。ロックされた段は書かずに通知する。`pointercancel` / Esc は元の位置へ戻し、何も送らない

### 10.4 テスト（headless）

`apps/shell/extensions/akari-annotations/test/slot-*.test.mjs` が、メニューの 5 列と段の決め方、
`slot` 欄 → パネルの写しと書き戻し、タイムラインの点線・色の CSS との結線を見る。
画面の最終確認はオーナー（モックとの比較）。
