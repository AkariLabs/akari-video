# エンジン v2 パリティ契約 — ゴールデンフレーム検収

> **2026-08-28 v2 改訂。** 本契約は面ごとに独立した描画実装を比較する契約から、単一の
> frame-engine を二つの器と二つの出口が消費する契約へ改訂した。互換経路は §4.3 だけが扱い、
> 仕様の正本には含めない。

## 改訂履歴

| 日付 | 版 | 内容 |
|---|---|---|
| 2026-08-02 | v0 | Web UI と shell の挙動仕様を統合 |
| 2026-08-28 | v2 | `packages/frame-engine` の意味論へ統合し、検収をゴールデンフレームへ一本化。出口を OSR と GPU 直結の 2 本に固定し、互換経路を退役節へ移動 |
| 2026-08-31 | v2.1 | §5.2 に断片 CSS の `vw` / `vh` 系単位の出力サイズ基準化（`viewport-units.js`。プレビューがウィンドウ幅基準で解いていた実機報告の修正）を追記 |
| 2026-09-02 | v2.2 | §2.8 に字幕時計の規約（active cue の判定は両プレビューとも出力秒。共有カーネル `caption-clock`）を追記。Web UI を shell に揃えた 4 点（字幕時計・字幕フォント名・`slot-params.js` の差し込み・最下段 cut の track 規則）の記録 |
| 2026-09-10 | v2.3 | §5.8 に shell 合成面の内部解像度（auto / 手動倍率・停止時等倍）と構図一致の許容差を追加 |
| 2026-12-18 | v2.4 | §5.3 に Web UI プレビューサーバーの書き込み口の規則（受け付ける Host / Origin・JSON の Content-Type・CORS・同時保存の排他と競合検出・断片 HTML と edit.json の一括検証と一括保存・書き込み先の実体検査）を追記 |
| 2026-12-18 | v2.5 | §5.3 に中継越しの外部 origin の明示（`--allow-origin` / `AKARI_PREVIEW_ALLOWED_ORIGINS`）と、期待ハッシュ・起動時の中断回復・`.akari` 配下の実体検査・履歴の整理の規則を追記 |

## 1. 役割分担

### 1.1 エンジン

エンジンは `packages/frame-engine` だけである。宣言済みの edit、source、sidecar と時刻 `T` を入力し、
その時刻の完成フレームを返す **`T → frame` の評価関数一個**を意味論の正本とする。cut、layer、
transition、matte、LUT、freeze、framing、keyframe の評価順序や時刻写像を器側へ複製しない。

音声は同じ決定論的予定表から開始、trim、loop、gain、fade、ducking 対象区間を得る。ただし即時再生と
納品マスターの処理差は [v2 音声処理の役割分担](./contract-2026-08-28-v2-audio-roles-v0.md) に従う。

### 1.2 器

器は次の二つである。器の責務は入力のロード、再生クロック、seek、frame-engine の呼び出し、完成フレームと
DOM overlay の提示、診断値の表示に限る。

| 器 | 実体 | 責務 |
|---|---|---|
| Web UI | `packages/preview-server` | ブラウザ内の対話プレビュー、scrub、編集操作、frame-engine の評価結果の提示 |
| shell | `apps/shell` の `akari-preview` | Theia webview 内の対話プレビュー、scrub、編集操作、同じ frame-engine の評価結果の提示 |

器は独自の画素意味論を持たない。器の差はホスト、入力手段、UI chrome、フレーム提示時の転送方式だけである。

### 1.3 出口

出口は `packages/osr-export` の OSR と `packages/gpu-export` の GPU 直結の 2 本である。OSR は
frame-engine の完成フレームと同じ DOM 規約の overlay sheet をページ全体で捕捉する。GPU 直結は、
適格な DOM 層を engine canvas 上のスプライトへ移し、完成 canvas を `VideoFrame` と WebCodecs へ直接渡す。
OSR の page/stamp/seek-paint は [ページ全体 OSR 書き出し v0](./contract-2026-08-28-osr-export-v0.md)、
GPU の適格性/readback/mux は [GPU 直結書き出し v0](./contract-2026-08-28-gpu-export-v0.md) を正本とする。

## 2. エンジンの意味論

### 2.1 cuts と時刻

`cuts[]` は `at` の明示配置、track、source の `in` / `out`、speed、gap を解決した出力タイムラインとして
評価する。指定時刻 `T` に有効な cut がなければ背景を返す。同一 track の重なり、異なる track の積層、
cut 境界の選択は宣言順ではなく解決済みタイムラインと z-order で決める。

**検収:** base parity **28 点**、layer parity **36 点**、frame lifetime **1000 コマ**を raw frame
`diff 0` で判定する。

### 2.2 framing、transform、opacity、freeze、keyframes

> **2026-09-22 — 非等方スケール v1**: `transform.scaleX` / `scaleY` は独立した正数。
> 有効値は `(scaleX ?? scale ?? 1, scaleY ?? scale ?? 1)`。負値・0 は不可。
> `source.kind === 'group'` は軸別指定を持てず、親は常に等比とする。
> 等比親との合成は子の各有効値に親の `scale` を掛け、逆変換は同じ値で割る。
> 書き込み時に両軸の有効値が等しければ `scale` に畳む。既存の `scale` だけの宣言は変更しない。
> keyframes は端点を各軸の有効値へ解決してから補間する（`scale` と `scaleX` の混在も可）。
> overlay の CSS は `translate(...) rotate(...) scale(sx, sy)`。overlay も素材も
> 各軸で伸ばしてから回転する（R·S）。素材は crop の幅・高さへ各軸を掛ける。四隅 resize は両軸へ同じ倍率を掛け、縦横比を維持する。

- `framing.crop` は fit 済みフレームを窓抜きして出力寸法へ再拡大する。
- `framing.keyframes`、transform keyframes は cut 内の出力秒で評価し、hold / linear / ease-in-out の
  指定補間を使う。
- `cuts[].transform` は出力中央を基準に scale、rotate、x / y を適用し、`opacity` は合成前の alpha に掛ける。
- framing と transform は一つの評価グラフで順序を固定する。器の CSS pivot や要素箱へ意味論を委ねない。
- v2 media item（edit-store が `cuts` へ投影するもの）の `crop`（静的）と `keyframes[]` の `transform` / `crop` /
  `opacity` は **layer-style**（ソース実寸 × scale の box、crop 窓、box 中心の rotate。§2.3 の layer と同じ幾何）で
  評価し、frame-engine の base 経路が GPU / OSR 書き出しへそのまま描く（issue #39・2026-09-01）。`keyframes[].t` は
  cut の出力ローカル秒（freeze 中も進む）。`crop` / `perspective` / 2 点以上の `keyframes` を持たない cut は従来の
  fit 基準のままバイト同一。`perspective` は base 経路では未適用で、
  `cut <id>: perspective is not applied by the frame-engine base path yet (issue #39)` を warning に出す（無警告で捨てない）。
- `freeze = {at_sec, duration_sec}` は指定 frame を保持し、cut の出力尺を `duration_sec` だけ伸ばして
  後続の逐次 cut を移動する。freeze の画と独立音声予定表を混同しない。
- **`output.geometry`（幾何の基準。2026-09-02 追記）**: 未指定 = **fit 互換**（cut は出力へ contain fit した後に
  transform。上記の従来どおり）、`"source"` = **実寸基準**（ソース実寸 × scale の box。layer・layer-style cut と同じ幾何）。
  語彙は `"source"` の 1 つだけで、マーカーが立つのは「今 fit 基準で描かれている全 media item に `scale × fit`
  （`fit = min(outputW / srcW, outputH / srcH)`・srcW / srcH は表示回転後）を一度だけ焼き込んだ」ことを意味する
  （部分適用は禁止。移行は `packages/edit-store/bin/normalize-geometry.mjs`）。x / y / rotate は両基準で同じ意味なので触らない。
  **「ソース実寸」= 原本の論理寸法（表示回転後）であり、復号フレームの画素寸法ではない（2026-09-18 追記）**。
  プロキシを復号していてもこの基準は動かない。ここが曖昧だったため、ベースカットのクロップ計算が
  復号フレーム＝プロキシ寸法を使い、追加レイヤーと寸法基準が食い違っていた（不具合メモ 第10項:
  1920×1080 原本 / 960×540 プロキシで crop 幅 0.5・scale 1 が 960×1080 ではなく 480×540 になる）。
  frame-engine 側は `NativeFrameSource.logicalSize` の宣言を基準に使い、宣言が無い / 壊れている
  ときだけ復号寸法へ退避する（`compositionSourceSize`）。したがってプロキシを復号し得る呼び出し側は
  原本メタデータから `logicalSize` を宣言する責務を負う。宣言を足すのと、プロキシ差し替えに伴う
  倍率補償を外すのは、二重補正を避けるため**同一の作業単位**で行う。
  **G1（マーカー・移行・lint の warning `geometry.fit-compat`）ではエンジンはこのマーカーを読まず、描画は 1 バイトも変わらない。
  描画へ反映するのは G2**。cross ref: `docs/contract-2026-07-22-render-basics.md` §4-1（#6 画角操作）。

**検収:** framing / transform / opacity / freeze を含む base parity **28 点**、freeze をまたぐ
frame lifetime **1000 コマ**、故意の **1 px** 差分を必ず FAIL させる否定点で判定する。

### 2.3 layers と keyframes

`layers[]` は base より上、字幕・overlay より下へ z-order 順に積層する。source trim、loop、crop、
transform、opacity、corner-pin perspective、各 keyframe を指定時刻 `T` で評価する。crop の錨点、
perspective の四隅、rotate 後の bounding box は frame-engine 内の同じ座標系で解決する。

**検収:** layer parity **36 点**を `diff 0` で判定する。

### 2.4 transition

cut 間の `dissolve`、`fade-black`、`fade-white`、`reveal-down`、`reveal-up` は、transition 区間に
前後二つの source frame を同時評価して合成する。境界、進捗率、カーブ、色 plate、reveal 方向は
frame-engine の意味論に固定する。器や ffmpeg 固有の xfade 擬似乱数へ依存しない。

**検収:** transition parity **90 点**、transition semantics **30 点**を `diff 0` で判定する。

### 2.5 matte と chroma key

人物 matte と chroma key は source / layer の alpha を生成し、色補正後・積層前の定められた位置で適用する。
matte の frame number は完成画と同じ `T` から得て、非同期応答や前回 frame を流用しない。人物の後ろへ置く
DOM 表現も、この alpha と同じ frame stamp へ同期する。

アルファ付き WebM / MOV は器と出口の入力境界で H.264 の straight color と
`gray-h264-fullrange` mask へ取り込み、frame-engine 自体にはこの 2 入力だけを渡す。同一素材の変換は
冪等かつ同時呼び出しを一つへ合流し、失敗時は該当 layer を警告付きで省略して base の評価を継続する。
互換 `<video>` と legacy filtergraph はこの変換の対象外である。

**検収:** matte parity **3 点以上**、matte sync **300 コマ・mismatches 0**を要求する。
alpha 素材の取り込み形と、事前に color + mask へ分離した形の完成画は 3 点以上で比較し、
channel absolute difference の mean **1.0 以下**、p99.9 **3 以下**を要求する。

### 2.6 LUT と output look

`output.look` は chroma / alpha の意味論を壊さない位置で LUT を適用し、`intensity` は未適用と全適用の
線形混合とする。色変換は `bt709-limited` を正とし、未タグ素材を bt601 とする legacy の換算へ合わせない。

**検収:** look parity **20 点**を `diff 0` で判定する。色裁定の実測は OSR §11.2 の
bt601 MAD **9.28** / maxDelta **155**、bt709 MAD **0.886** を根拠とする。

### 2.7 GOP、B フレーム、末尾 frame

seek は keyframe から対象時刻まで decode し、presentation timestamp と edit list の media time を反映する。
負の DTS、B フレーム並べ替え遅延、GOP 末尾でも直前 frame や 2 コマ手前を返してはならない。source 末尾は
宣言 duration と実在する最終 presentation frame の双方を扱う。

**検収:** gopTail **9 点**、bFrame **160 行**（summary **10**）、bFrameTail **24 行**、
`test:seek` の requestCount **94**、bFrame.rows **720**（coverage full）、bFrameTail.rows **24**、
finalFrameNumber **239**、lookahead hits **8**を要求する。

### 2.8 字幕

字幕は `captions.json` の active cue、style、safe area、word timing を一つの DOM 規約へ正規化する。Web UI と
shell のプレビューでは DOM 層として提示し、書き出しでは同じ DOM 規約から overlay sheet を構成する。
器専用の字幕 HTML や出口専用の再レイアウトを持たない。

行用 `style_vars` は `packages/edit-store/src/caption-display.ts` の
`resolveCaptionLineStyleVars` / `mergeCaptionLineTextStyles` をカーネル単一定義とし、shell、Web UI、
render-cut、`display_policy` の 4 面が同じ関数を呼ぶ。`display_policy` 経路の stroke も
`-webkit-text-stroke` として `width_px × 2` を出し、`paint-order: stroke fill` で描く
（2026-09-13 裁定）。

active cue の判定は両プレビューとも**出力秒**で行う。source 秒の cue（`time_domain: "source"` と未宣言の
legacy）は共有カーネル `packages/edit-store/src/caption-clock.ts` の `normalizeCaptionClock` が cut map
で出力秒へ射影し、削除区間をまたぐ cue は 1 本ずつに分割する（`<id>-output-<n>`、元 id は
`sourceCueId`）。shell は `normalizePreviewCaptionClock`、Web UI は `updateCaption` がこの正規化済み表を
読み、描画層は domain 判定を行わない（2026-09-02。それまで Web UI は source 秒で判定していた）。

**検収:** OSR ソフト描画の同一 fixture 2 走について、字幕を含む全コマ raw BGRA の SHA-256 一致を要求する。

### 2.9 overlays

`overlays[]` の自由 HTML、表、グラフ、2D / 3D 表現は同じ DOM 規約と同じ時刻 stamp で評価する。Web UI と
shell では DOM 層、OSR では overlay sheet として載せる。活性区間ごとに DOM を再構築せず、状態を固定した
ページを seek-safe に更新する。

**検収:** OSR ソフト描画の同一 fixture 2 走について、overlay sheet を含む全コマ raw BGRA の
SHA-256 一致を要求する。GPU は同一マシン一致率を診断値として記録する。

### 2.10 音声

開始、trim、loop、gain、fade、ducking 対象区間は映像と同じ決定論的予定表から求める。器は Web Audio で
即時再生し、出口は ffmpeg で acrossfade、mix、`afftdn`、`loudnorm`、true peak guard を含む納品マスターを
作る。-12 dB 矩形 ducking とマスター処理省略は宣言済みの近似であり、画素パリティへ混ぜない。

**検収:** 5 分通し再生 29 点と 30 回 seek の計 59 点で最大 drift **16.667 ms**、p95 **6.666 ms**、
上限 **33 ms**。音量差は audio-roles §3.2 の I / LRA / TP と ducking 実測を診断値として残す。

### 2.11 video 素材の色（2026-10-22 追加・Station 0-c）

frame-engine は WebCodecs の `VideoFrame.colorSpace` を尊重し、`direct` upload ではタグ付きの
BT.601 / BT.709 limited / BT.709 full を ffmpeg と同じ RGB に戻す（内部 lab
`video-color-consistency` の 1080p30 パッチ 8 色・t = 1.0 s。vs ffmpeg 0.17–0.38）。
一方、`copyTo`（NV12/I420 を `yuv709Unclamped` で RGB 化）は BT.709 limited 固定で、
BT.601 は 6.9、full-range は 12.0 ずれる。タグなし HD は Chromium が BT.601、ffmpeg が
BT.709 と解釈し、`direct` でも 6.0 ずれる。ProRes 422 は WebCodecs が復号できない
（preview は ready にならない）。

したがって intake の正規化（BT.709 limited + タグ）を前提とし、frame-engine 側の色変換は
変えない。プレビューの色一致は「同じ intake 済み素材を `direct` で読む」条件で判定する。

### 2.12 取り込み時の色の揃え方（2026-10-22 追加・Station 10-b／2026-11-19 改訂）

元ファイルは書き換えない。描く前に `media-bin` の `color-intake` が `.akari/cache/media/` へ派生物を作る。
**書き出し（`render-cut`）とプレビュー（`preview-server`）で差し替えの方針を分ける**（`proxyPolicy`）。

- **タグなし H.264** → `h264_metadata`（`colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0`）を
  `-c copy` で当てた `<name>.<hash>.tagged.mp4`。画の NAL は変えず VUI だけを書く（SPS/PPS を除いた NAL の
  sha256 一致で確認する）。ただし **`color_range` が `tv` と分かっている素材だけ**を対象にし、`pc`（フルレンジ）
  または不明の素材には limited の印を書かない（`video_full_range_flag` は元の range を保つ）。
- **書き出し（`proxyPolicy: "never"`）**: タグ付きサイドカーと、[Linux の書き出し用中間ファイル](./contract-2026-08-28-osr-export-v0.md#119-linux-での書き出し)を
  実行時の `sources[].path` に使う。中間ファイルは libx264 の CRF 12 を使い、偶数の解像度、可変フレーム間隔、
  回転、色タグを引き継ぐ。RGB は BT.709 マトリクスで YUV に変換し、入力の色域・伝達特性を引き継ぐ。
  音声は全トラックをコピーし、中間ファイルのコンテナ（MOV または MP4）に格納できない場合は ALAC に変換する。
  音声にだけ使う素材の映像は変換しない。
  プレビュー用 proxy の宣言があっても原本を判定する。書き出しと静止画の取り出しで中間ファイルを共有する。
  入力の内容と変換設定で `.akari/cache/media/` を引き、形式・寸法・回転を確認してから再利用する。
  符号化設定、実際の音声処理と回転の再多重化、8bit 4:2:0 への変換やアルファの消失を `provenance.color_intake` に記録する。
- **プレビュー（`proxyPolicy: "probe-aware"`）**: HEVC・10bit H.264・VP9 / AV1 は分岐点どおり**元素材のまま**
  frame-engine の codec プローブに任せる。分岐点で既に proxy 経路だった形式（ProRes / DNxHR など）だけ、
  既存 proxy レシピ（GOP 1 秒）で H.264 yuv420p BT.709 limited の
  `<name>.<hash>.color-proxy.mp4` を作り、`sources[].proxy` に入れる（`path` は変えない）。
- タグ付きサイドカーとプレビュー用 proxy は mtime + 入力 sha256 でキャッシュし、temp → rename の atomic write。
  既にタグ付きの素材・既に `proxy` を宣言した素材・画像は従来の色取り込みの対象外。派生物は原本と別ファイルに保存する。
- `edit-lint` は描く前に `media.color-untagged` / `media.color.browserUndecodable` を warning で知らせる。
- receipt / render.json には消費した派生物を role `media-tagged:<id>` / `proxy:<id>` / `media-intermediate:<id>`、元ファイルを
  `source:<id>` として残す（`provenance.color_intake`）。
- **素材ライブラリの参照も同じ**（2026-10-22 追加・Station 10-c）。`sources[].path` が project 内に実体を
  持たず `scope: "library"` で解決される素材は、「実体の解決（`projectResolvedMediaPaths` /
  `resolveLibraryFallback` と同じ束縛規則）→ 分類 → 派生物 → パス差し替え」の順で同じ `color-intake`
  を通す（preview-server も同じ関数・同じ順）。**ライブラリ root は読むだけで、派生物は常に project の
  `.akari/cache/media/` に置く**（キャッシュ鍵はライブラリ実体の sha256 + mtime）。receipt の
  `provenance.color_intake[]` は `scope: "library"` と `library_root` を持ち、`source:<id>` はライブラリ
  実体を指す。`edit-lint --media` は実体を解決できたライブラリ参照にも同じ 2 warning を出し、解決できない
  ときは既存の参照切れ検査に任せる（色の warning を重ねない）。
- **実体の束縛検査と拒否（2026-12-17 追加）**: `resolveInput` を渡す経路（書き出し・プレビュー）は、
  宣言済み入力と同じ束縛規則（プロジェクト内の realpath、またはライブラリ fallback）を通った実体だけを
  probe / 変換に使う。実体の不在は `missing-input` の no-op、範囲外・外へ出るシンボリックリンク・通常
  ファイルでない実体は拒否として warning にし、宣言パスへ戻って probe や派生物作成をしない。
  `tracks[]` / `cuts[]` を持つ edit では、タイムラインから参照されない `sources[]` は取り込み対象にしない
  （宣言済み入力・lint と同じ used 基準）。
- **原本を宣言済み入力に残す（2026-12-17 追加・B8）**: 色取り込みで派生物に差し替えた素材は、投影先が
  `cuts[]`・`layers[]`・音声のどれであっても、差し替え前の原本を `source:<id>` として宣言済み入力に
  残す。出力の衝突検査（`ensureOutputDoesNotReplaceInput`）にも原本の実体を渡し、`--out` に原本を
  指定したときは上書き・削除せず拒否する。
- **マスク素材も宣言済み入力（2026-12-18 追加・B16）**: `item.mask` と `regions[].maskRef` が指す素材の
  実体も、色取り込みで差し替えるかどうかに依存せず宣言済み入力と出力の衝突検査へ入れる。解決は既存の
  宣言済み入力と同じ resolver（プロジェクト内 realpath・ライブラリ fallback）を通し、拒否・不在の
  扱いも同じにする。
- **PNG 連番の出力先衝突（2026-12-18 追加・B17）**: `--codec png` のディレクトリ出力では、出力先が
  宣言済み入力の祖先または同一（実体基準。大文字小文字を区別しない FS も考慮）なら拒否する。
  既存の非空ディレクトリは無条件に再帰削除せず、前回の render-cut が書いた印
  （`.akari-render-receipt.json`）があり、中身が連番 PNG・`audio.wav`・その印だけのときに限って
  置き換える。`edit.json` があるディレクトリ・プロジェクト root・その祖先は常に拒否する。
  出力先がシンボリックリンクならリンク切れでも `lstat` で見て拒否する。同じ検査と印の発行は
  3 か所で共有する: `render-cut`、単体 OSR CLI と `exportWithOsr`、GPU の読み戻し出口
  （`exportWithGpu` の PNG）。中間の連番と動画は実行ごとに排他作成した一時ディレクトリへ置き、
  その実行が作った一時ディレクトリだけを片付ける（既存の固定名ディレクトリや出力先を再帰削除しない）。
- **キャッシュ保存先の実体検査（2026-12-17 追加・B13）**: `.akari/cache/media` とその祖先がプロジェクト
  外を指すシンボリックリンク、またはディレクトリでない途中要素なら、派生物の読み取り・ロック・作成の
  前に止めて色取り込みを行わず warning にして元のパスで続ける。アルファ取り込みの派生先にも同じ
  実体検査を適用する。保存先の検査とプロジェクト相対化の判定は実体 root 基準（`realpathSync`）で行い、
  リンク経由のプロジェクト root でも誤拒否しない。
- **プレビュー音声キャッシュ整理の実体検査（2026-12-18 追加・B18）**: プレビュー音声キャッシュの
  自動整理は、`.akari/cache/preview-audio`・`speech-atempo` とその祖先を実体 root 基準で検査し、
  プロジェクト外を指すリンクやディレクトリでない途中要素があれば何も消さない（リンク経由の
  プロジェクト root では誤拒否しない）。削除するのはキャッシュの命名規則（40 桁 hex のキーに
  `.flac` / `.pcm` / `.json` / `.no-audio.json` / `.failed.json` が付くもの、`probe-<fingerprint>.json`、
  旧 `speech-atempo` の `<key>.wav`）に合うファイルだけで、`edit.json` など規則に合わないファイルは
  残す。整理関数の中で検査するので、Web サーバとアプリ RPC の呼び出し側は変えない。
- **取り込みロックの実体検査（2026-12-18 追加・B15）**: 色・アルファ取り込みの `.intake.lock` は
  `lstat` で見て、通常のディレクトリ以外（シンボリックリンク・通常ファイル等）は待たずに拒否し、
  取り込まず警告して元のパスで続ける（アルファで取り込めない層は従来どおり外す）。待機・古いロックの
  削除・ロックの消失後の再試行を含む全経路で期限を検査する。
- **アルファ取り込みの束縛（2026-12-17 追加・B9）**: `.webm` / `.mov` のアルファ層取り込みも宣言済み
  入力と同じ resolver を通し、拒否された入力は probe も変換もせず warning にする。許可された
  読み取り専用ライブラリの派生物はプロジェクト内の `.akari/cache/media/` に置き、ライブラリ root は
  読むだけにする。書き出し（`render-cut` と子の page-builder）も同じ経路を使う。
- **取り込みの派生先と付随 JSON の所有確認（2026-12-18 追加）**: 色・アルファ取り込みは MP4 と
  `.mp4.json` を一組で検査する。どちらかが宣言済み入力（素材・マスク・キーフレームなど）に当たるか、
  所有を確認できない通常ファイルが既にある場合は、その組を避けて専用キャッシュに作る。親のディレクトリ
  リンクを解決した保存先も宣言パスと照合する。所有の判定にはメタデータの版、派生物の種類、入力と出力の
  実体を使う。色取り込みは `.akari/cache/media/<name>.<hash>.tagged.mp4` または
  `<name>.<hash>.color-proxy.mp4` を使う。アルファは入力の隣の `<name>.color.mp4` と
  `<name>.mask.mp4` を先に検査し、衝突時とライブラリ入力では専用キャッシュの
  `<name>.<hash>.{color,mask}.mp4` を使う。代替先で衝突した場合は `.v2.mp4` 以降を順に検査する。
- **アルファの組と旧版互換**: 色とマスクは同じ入力に対応する組を使う。別の入力の目印がある派生物は
  再利用しない。共有の `prepareAlphaLayers` は明示マスク（`layer.mask`）を使い、自動マスクを作らない。
  目印のない旧版のアルファ派生物は、入力が一意で、新しさと映像規格・時間軸が入力に合う場合に読み取り
  専用で再利用する。宣言パスがリンクの場合、旧版がリンクの隣に置いた派生物も読み取り専用で検査する。
  確認記録は専用キャッシュに置き、入力と派生物のファイル情報が一致する間は全フレームを
  数え直さない。アプリ RPC は素材パス単位で取り込むため、明示マスクの選択は共有経路と異なる。
- **派生物とメタデータの末端検査（2026-12-18 追加）**: 色・アルファ取り込みが既存の派生物や `.mp4.json`
  メタデータを読む前に末端も `lstat` し、通常ファイル以外（FIFO・ディレクトリ等）とシンボリックリンクは
  開かない。安全に読めないときは取り込みを見送り、警告して元の素材で続ける（アルファで取り込めない層は
  従来どおり外す）。`isColorDerivativeFresh()` も同じ判定で、特殊ファイルを読み待たない。
- **取り込みロックの回収と解放（2026-12-18 追加）**: 色・アルファ取り込みの `.intake.lock` の古いロック
  回収と解放は、空のディレクトリだけを `rmdir` で消す。中身があるディレクトリは削除せず、取り込みを
  見送って警告し元の素材で続ける（アルファで取り込めない層は外す）。別プロセスが持つ正当な空ロックは
  従来どおり待ち、空になった古いロックは回収して続行する。

## 3. 適合状況

凡例: ✅ = 本契約の経路、🟡 = 契約された近似または実機残課題、— = その境界の責務ではない。

| 機能 | エンジン (`frame-engine`) | Web UI 器 (`preview-server`) | shell 器 (`akari-preview`) | OSR 出口 (`osr-export`) | GPU 出口 (`gpu-export`) |
|---|---|---|---|---|---|
| 時刻 `T`、cuts、gap、track | ✅ 評価 | ✅ 呼び出し・提示 | ✅ 呼び出し・提示 | ✅ 連番駆動 | ✅ 連番駆動 |
| framing / transform / opacity / freeze | ✅ 評価 | ✅ 完成 frame を提示 | ✅ 完成 frame を提示 | ✅ 完成 frame を捕捉 | ✅ canvas を直結 |
| layers / perspective / keyframes | ✅ 評価 | ✅ 完成 frame を提示 | ✅ 完成 frame を提示 | ✅ 完成 frame を捕捉 | ✅ canvas を直結 |
| cuts の crop / transform / opacity keyframes（v2 media item・layer-style） | ✅ 評価（2026-09-01） | 🟡 `public/frame-engine.bundle.js` の再生成待ち | ✅ DOM 層（`applyLayerStyleMediaLayout`） | ✅ 完成 frame を捕捉 | ✅ canvas を直結 |
| cuts の perspective | 🟡 未適用・warning のみ（issue #39） | 🟡 同左 | ✅ DOM 層 | 🟡 warning を run.json へ（seek の warning を回収） | 🟡 warning を run.json へ |
| 5 transitions | ✅ 評価 | ✅ 完成 frame を提示 | ✅ 完成 frame を提示 | ✅ 完成 frame を捕捉 | ✅ canvas を直結 |
| matte / chroma key | ✅ 評価 | ✅ stamp 同期 | ✅ stamp 同期 | ✅ stamp 同期・捕捉 | ✅ 同一 frame 評価 |
| アルファ層の取り込み（`.webm` / `.mov` → color + mask mp4） | — 入力境界の外（media-bin `alpha-intake` が正本） | ✅ サーバ側 `prepareAlphaLayers`（`frameEngine.intake`） | 🟡 node RPC `prepareAlphaIntake`（素材パス単位。明示マスクを持つ層で共有経路と異なる） | ✅ page-builder | ✅ page-builder |
| LUT / `bt709-limited` | ✅ 評価 | ✅ 提示 | ✅ 提示 | ✅ 捕捉・encode | ✅ LUT 後 canvas を直結 |
| 字幕 | — DOM 規約へ active state を供給 | ✅ DOM 層 | ✅ DOM 層 | ✅ 同規約の overlay sheet | 🟡 適格 cue を sprite 化 |
| overlays / 3D | — DOM 規約へ時刻を供給 | ✅ DOM 層 | ✅ DOM 層 | ✅ 同規約の overlay sheet | 🟡 static / 宣言型 3D のみ |
| 音声予定表 | ✅ 区間評価 | 🟡 Web Audio 近似 | 🟡 Web Audio 近似 | ✅ ffmpeg 納品マスター | ✅ carrier 後に同じ master |
| Windows 実機 | ✅ platform-neutral | — Web browser | 🟡 実機残課題 | 🟡 実機残課題 | — v0 非対応 |

未完項目の移管先は [エンジン v2 残課題](./notes-2026-08-28-engine-v2-open-items.md)、近似の判定正本は
[エンジン v2 恒久近似清算表](./contract-2026-08-28-v2-approximation-ledger.md) とする。
フィールド単位の適合性の正本は `packages/schemas/engine-capabilities.json` とし、`edit-lint --engine` が読む。

## 4. 検収と退役

### 4.1 ゴールデンフレーム検収

エンジンの画素検収は `packages/frame-engine/test/golden` 一本に統一する。器別に別の完成画を作って
目視比較する方法は合否判定に使わない。

| 検収群 | 点数・実測値 | 合格条件 |
|---|---:|---|
| base parity | 28 点 | preview / export raw frame `diff 0` |
| layer parity | 36 点 | `diff 0` |
| matte parity | 3 点以上 | `diff 0` |
| transition parity | 90 点 | `diff 0` |
| transition semantics | 30 点 | `diff 0` |
| look parity | 20 点 | `diff 0` |
| GOP tail | 9 点 | 対象 presentation frame と一致 |
| B frame | 160 sampled 行、summary 10 | 対象 presentation frame と一致 |
| B frame tail | 24 行 | 末尾 frame と一致 |
| frame lifetime | 1000 コマ | 全コマ完走、stale frame なし |
| matte sync | 300 コマ | mismatches 0 |
| negative | 故意の差分 1 px | 必ず FAIL |
| `test:seek` | request 94、B frame 720 行、tail 24 行 | coverage full、finalFrameNumber 239、lookahead hits 8 |

### 4.2 許容差

| 境界 | 許容差 | 合否 |
|---|---|---|
| frame-engine golden | raw frame `diff 0` | 1 px でも不合格 |
| OSR ソフト描画 | 同じ入力の 2 走で全コマ raw BGRA SHA-256 一致 | 不一致 1 コマでも不合格 |
| OSR GPU・同一マシン | 2 走の一致率、`differingPixels`、`maxDelta` を記録 | byte-exact は診断値であり合否条件にしない |
| OSR GPU・別マシン | #14 Windows 実機を含む platform 差を記録 | 共通 byte-exact は要求しない |
| GPU 直結・engine 区間 | OSR decode 比較の per-frame MAD ≤ 1.0 | 超過は不合格 |
| GPU 直結・字幕 | cue 代表 5 時刻の下半分 MAD ≤ 1.0 | 超過は不合格 |
| GPU 直結・3D | 3D active 区間 MAD ≤ 1.0 | 超過は不合格 |
| GPU 直結・DOM 層 | overlay 外接矩形内 MAD ≤ 1.0、t=0 を含む代表 5 時刻 | いずれかの超過または sentinel 不一致は不合格 |

OSR の比較は H.264 を再 decode した画像ではなく捕捉時の raw BGRA を使う。ソフト描画の検収と GPU の
診断値を混同しない。

### 4.3 互換経路の残置と退役スケジュール

Web UI と shell に残る `<video>` ベースのプレビュー、および render-cut の ffmpeg filtergraph による
> **2026-09-01 退役:** 以下の互換期間の記述は履歴記録であり、現在の書き出し出口は GPU / OSR のみ。

legacy 合成経路は、移行中の既存利用者と Windows を支えるための**互換期間の残置**だった。どちらも
エンジン意味論や完成画の仕様の正本ではない。

- `<video>` ベースの二つの互換プレビューは、各器で frame-engine が既定になった後 **2 リリース**保持する。
- 当時は legacy 書き出しを明示的な互換選択で残す計画だった。現在は廃止済み。
- legacy 削除（#100b）は、#14 の Windows 実機で OSR が PASS するか、Windows でも OSR を既定にする
  オーナー裁定がある場合にだけ開始する。
- 退役前も新しい意味論を互換経路へ追加しない。差は清算表へ記録し、v2 の合否は §4.1 と §4.2 で決める。

## 5. 器の規約（エンジン意味論の外）

### 5.1 字幕 DOM の既定

字幕の見た目と行分割の正本は、器と overlay sheet が共有する §2.8 の字幕 DOM 規約である。

- 縁取りは shadow ではなく実ストロークとし、既定を
  `-webkit-text-stroke: 0.14em rgba(0,0,0,.9)` と `paint-order: stroke fill` にする。
  `text_style.stroke.width_px` は**外側に見える太さ**を表すため、CSS の実ストローク幅には指定値の
  2 倍を渡す。
- 座布団（plate）の既定は無しとし、`--plate-bg: transparent` を使う。背景は明示指定された場合だけ
  opt-in で描く。
- `output.height > output.width` を縦長、それ以外を横長として次の既定を選ぶ。

| 項目 | 横長 | 縦長 |
|---|---:|---:|
| フォントサイズ | 38 px | `round(output.width × 0.06)` px |
| 1 行の文字数予算 | 20 | 10 |
| 無指定で複数行になる字幕 | 全行を静的表示 | `words[]` があれば reveal へ自動昇格し、無ければ静的表示 |

- 行分割は **明示改行 → 「。」の直後（行末を除く）**で区切る。各区間が文字数予算を超える場合だけ、
  **「、」の直後（予算内で最も後ろ）→ 空白 → 文節境界 → 文字上限**の順に折り返し候補を選ぶ。
  予算内なら「、」を含んでも 1 行のままとし、word の途中の分割点は最寄りの word 境界へスナップする。
  2026-10-02 改訂: オーナー指示により、「、」で短い字幕が 2 行になるのをやめる。
- style、サイズ、行数、表示方式などの明示指定は、常に上記の既定より優先する。

### 5.2 overlays の解決

`overlays[].html` は、値が `<` で始まればインライン HTML、それ以外は
`edit.json` のあるディレクトリからの相対ファイルパスとして解決する。`vars` は `--` で始まるキーだけを
CSS カスタムプロパティとして overlay root へ適用し、それ以外のキーは DOM や JavaScript へ注入しない。

断片 CSS の `vw` / `vh` / `vmin` / `vmax`（`dvw` 等の接頭辞付き・`vi` / `vb` 含む）は**出力サイズ基準**で
解決する（`1vw` = `output.width / 100` px）。書き出しは出力サイズちょうどの viewport で overlay sheet を
描くので素のままで正しいが、器のプレビューはステージを `scale()` でペインへ収めるため素の `vw` は
ウィンドウ幅基準になってしまう。器は mount 時に `packages/overlay-runtime/src/viewport-units.js` で
`<style>` / `style=""` の `<数値><単位>` を `calc(<数値> * var(--akari-vw, 1vw))` へ書き換え、ステージ要素に
`--akari-vw` 等（出力サイズ / 100 px）を定義して一致させる（2026-08-31。shell / Web 共通。`@media` 等の
プレリュード・文字列・`url()` は書き換えない）。

### 5.3 書き込み経路

UI、API、RPC の別を問わず、`edit.json` / `captions.json` へのすべての書き込みは edit-lint ゲートを通す。
lint 実行系が見つからない場合は **fail-open**（2026-08-02 オーナー裁定）とし、警告を表示・記録したうえで
保存を続行する。書き込みは tmp ファイルへの出力と rename による atomic 更新とする。実装は
`packages/edit-store` に一本化し、器や入口ごとの独自書き込み実装を追加してはならない。

Web UI のプレビューサーバー（`packages/preview-server`）の書き込み口は、加えて次を守る（2026-12-18）。

- **受け付ける要求**: Host はサーバーが待ち受けている名前（`localhost`・`127.0.0.1`・`[::1]`・`--host` で
  指定した名前）に限る。`--host` がワイルドカード（`0.0.0.0` / `::`）のときは IP アドレスの直書きと
  このマシンのホスト名も通す（DNS rebinding はドメイン名を使うため）。書き込み（PUT・POST・PATCH・DELETE）と
  WebSocket の接続は、Origin ヘッダが無い（CLI・テスト・エージェント）か、Host と同じ origin（Web UI 自身）の
  ときだけ通し、それ以外は 403。直接接続にはサーバーの HTTP origin を用いる。中継（`tailscale serve` の HTTPS → localhost）越しに
  開くときは、起動時に外部 origin を明示する（`--allow-origin <origin>`・繰り返し可、または環境変数
  `AKARI_PREVIEW_ALLOWED_ORIGINS` にカンマ区切り。`akari preview --allow-origin` からも渡せる）。明示した origin は
  Origin として通し、そのホスト名を Host としても受ける（中継が Host を保つ構成・localhost へ書き換える構成の両方）。
  指定できるのは `scheme://host[:port]` の形式。JSON を受ける API は `Content-Type: application/json` 必須（415）。
  録音音声は音声の Content-Type 必須。API の応答とプロジェクトの中身に `Access-Control-Allow-Origin` は
  付けない（付けるのはリポ所有の固定ルート＝字幕フォント・3D ランタイムなどだけ）
- **保存先はサーバーが決める**: 注釈・録音の API は本文から許可した項目だけを取り出し、
  プロジェクトの root・録音セッション ID を本文から受け取らない
- **同時保存**: 対象指定の書き込み（`item-write` / `item-write-batch` / `caption-write` / `overlay-html`）は
  読み取り → 解決 → lint → 確定をプロセス内で 1 本ずつ通し、確定時は読み取った時点のハッシュを
  `writeProjectFilesGuarded` の `expectedHashes` へ渡す。ほかのプロセスが間に書いていれば何も書かず、
  最新に対して解決と lint をやり直す（3 回で 409）
- **正本のハッシュ**: `GET /api/summary` は `x-akari-edit-hash` と `x-akari-captions-hash` を返す。
  `GET /api/raw-edit.json` と `GET /api/captions.json` でも該当するヘッダーを返す。本文の形は同じで、
  値は `sha256:<64 桁の16進>`、ファイルが存在しない場合は `none`。
  全体・射影の PUT と履歴の復元は `x-akari-expected-edit-hash` と `x-akari-expected-captions-hash` を受け取る。
  復元では本文の `expectedHashes` に `edit.json`・`captions.json` をキーとして指定できる（未作成は `null` または `none`）。
  断片本文の保存（`overlay-html` と `item-write` の `patch.html`）には、正本 HTML の期待値を
  `x-akari-expected-fragment-hash` に指定できる。期待値と違う場合は `409` と `{ error, conflict: true, files }` を返す。
  期待値つきの断片の保存では自動で再試行しない。既存の呼び出し元は期待値を省略できる。
- **回復と履歴**: 中断した書き込みは監視・listen の前に回復する。回復できないときは書き込みを止める。
  履歴の復元もジャーナルを使う。保存候補の検査と正本の照合を通ってから直前の世代を読み取り、保存成功後に公開する。
  履歴ディレクトリがリンクの場合は使わない。整理の対象は正規の世代に限り、一覧取得では削除しない。
- **断片 HTML と edit.json**: 候補一式（断片 + edit.json）で保存前に lint し、通ってからジャーナルつきの
  1 トランザクションで書く。断片 HTML だけの変更も lint を通す。断片の候補は本番と同じディレクトリの
  一時ファイルに置き、edit.json 候補の参照をそこへ向けて検査する（相対参照の素材が同じ場所で解決されるように）
- **書き込み先の実体**: 断片・ライブラリ断片の実体化先・録音セッションの置き場とファイル・履歴の置き場
  （`.akari/history`）、保存ロック・ジャーナル・退避・保存者情報は、各要素を `lstat` で辿り、リンクなら実体がプロジェクトの実体の内側にあることを
  確かめてから読み書きする。プロジェクト自体がリンク配下にある場合は実体どうしで比べるので拒否しない

本編 cut の `crop` 書き戻し（選択枠の辺バー）は **edit.json version 2 の文書だけ**が対象で、legacy の
`cuts[]` schema には席が無いため読み込み層が拒否する。`output.geometry` を宣言していない文書では、crop の
無い cut は出力キャンバスへ contain fit されて描かれるので、**初回の crop と同一 patch で `transform.scale`
へ fit 係数を焼き込む**（ソース実寸基準の layer-style へ移っても画面上の位置・大きさが変わらないため）。

### 5.4 ペン

ペン描画の単一正本は `packages/pen-visuals` の `PEN_TUNING` と描画プリミティブである。器や overlay
sheet が独自の補間、太さ、透明度、消去規則を持ってはならない。フェード時間は **600ms** を正とする
（2026-08-02 オーナー裁定）。

### 5.5 プレビュー用プロキシの規格

frame-engine がランダムアクセスするプレビュー用プロキシは、H.264 High Profile の 8bit
`yuv420p`、GOP 1 秒以下、B フレームなし、faststart とする。GOP はソースの実測 fps を丸めた
フレーム数を使い、`-g <fps> -keyint_min <fps> -sc_threshold 0 -bf 0` を指定する。変換後も尺と
コマ数はソースと一致させる。
29.97 fps の GOP は 30 コマで 1.001 秒になるため、doctor / lint などで機械照合するときの閾値は 1.05 秒に置く。

生成経路は shell の HEVC フォールバックと preview-server の HEVC プロキシの 2 系統であり、
いずれも `packages/media-bin/src/proxy-recipe.mjs` を唯一の定義として使う。レシピ版
`gop1s-v1` は shell のキャッシュキーと preview-server の出力名へ含め、旧規格のキャッシュを
次回参照時に再利用しない。

### 5.6 読み込み予算と原本 / proxy の選択規則

frame-engine のソース読み込み予算は、`Content-Length` が得られる場合
`max(10 秒, bytes / 8 MiB毎秒)` とする。予算を超えても受信進捗が続く間は打ち切らず、進捗が
5 秒間止まった場合に失敗とする。同一 URL の fetch はセッションにつき 1 回に限り、再試行では
取得済みバイトと解析済み moov / キーフレーム索引を再利用する。

v2 プレビューの既定選択は次の順序とする。

1. 宣言済み proxy があれば proxy を使う（`declared`）
2. proxy が無ければ codec をプローブし、`hw || any` で扱える場合は原本を使う
   （`hardware-ok` / `decoder-ok`）
3. 扱えない場合は preview-server に自動プロキシを要求し、生成中は非致命の通知を表示する
   （`auto-proxy`）

Web UI の `?frameEngineSource=original`、または shell の
`AKARI_FRAME_ENGINE_SOURCE=original` では 1 を飛ばして器の実力判定へ進む。`=proxy` では従来どおり
proxy を無条件に優先する。
`AKARI_FRAME_ENGINE_FORCE_SW=1` はハードウェアデコード不可を模擬するテスト用スイッチである。
HEVC は `prefer-software` が通らないため、codec プローブが `sw=false` を返した系列について
ClipSessionPool はソフトウェア退避を学習しない。ソフトウェア退避の学習対象は H.264 のみとする。

tkhd に 90 / 180 / 270 度の回転を持つ素材は、既定でデコーダ出力を毎フレームの
OffscreenCanvas へ焼き直さない。frame-engine は回転メタをフレームへ付帯し、compositor の
UV 逆写像で表示回転を 1 回だけ適用する。crop、framing、keyframe、既存 transform / perspective は
回転後の論理空間を基準とし、90 / 270 度では coded width / height を入れ替えた論理寸法を使う。
この規則は VideoFrame の直接 upload と copyTo の両経路に共通である。

デコーダエラーは window 全域イベントで飛ぶため、他クリップの失敗と区別できない。frame-engine は
検出後 `decoderErrorGraceMs`（既定 1 秒）だけ自分の操作の成功を待ち、期限内に成功した場合はその
エラーを無視する。prime がフレームを返さず、かつエラーを観測した場合だけ、その試行を失敗とする。

### 5.7 映像ソースの読み方とパリティ

frame-engine が MP4 を全体ストリームとして読むか、`ftyp` / `moov` の索引と必要な圧縮サンプルの
Range として読むかは、完成画の意味論に影響しない。どちらの読み込み経路も同じ presentation 時刻の
VideoFrame を §4.1 の評価点へ供給し、`elst.media_time`、B フレームの並べ替え、メディア終端を含めて
golden の `diff 0` を満たさなければならない。ソース取得方法の変更をパリティ差の許容理由にしてはならない。

### 5.8 プレビュー内部解像度（render scale）

shell の frame-engine 合成面は、辺あたり倍率 `s ∈ {1, 0.5, 0.25}` を使える。
設定 `akari.preview.renderScale` の語彙は `'auto' | '1' | '0.5' | '0.25'`、既定は `'auto'`。
環境変数 `AKARI_FRAME_ENGINE_RENDER_SCALE` は設定より優先し、不正値は `auto` とする。
設定項目のみとし、専用ボタンやポップアップは設けない。

`auto` は canvas の `getBoundingClientRect()` に `devicePixelRatio` を掛けた表示寸法に対し、
`output.width × s ≥ 表示幅` かつ `output.height × s ≥ 表示高` を満たす最小の倍率を選ぶ。
上限は `1`、表示寸法が 0 の場合も `1` とする。canvas の `ResizeObserver` と
`matchMedia('(resolution: <dpr>dppx)')` の change で再評価し、100 ms デバウンスする。
内部寸法は各辺を `roundEven(output寸法 × s)`（最寄りの偶数へ丸め、中間は上へ）とし、下限は 2 px。

`auto` では再生停止・スクラブ終了から 250 ms 後に `s = 1` で 1 コマ描き直し、
再生・スクラブの再開で表示寸法に応じた倍率へ戻す。手動倍率は停止中も固定し、停止による追加描画はしない。
倍率変更は scheduler・評価 plan・compose が共有する `renderOutput` の width / height を in-place で更新する。
scheduler を作り直して warmup を捨てず、停止中の寸法更新は 1 コマの再描画へ反映する。
developerMode の計測パネルに倍率・内部寸法・等倍寸法・モードを 1 行表示する。

エンジンのレイヤー / layer-style cut の幾何は出力 px 基準（box = crop × 素材 px × scale、
出力中心 + (x, y)）なので、shell は評価 plan の px 基準の transform（x / y、および px 基準の scale）を
`s` で射影してから合成する。fit 基準の通常 cut の scale と正規化座標は不変とし、入力 plan を変更せず、
`plan.output` は共有参照を保つ。エンジン・ゴールデン検収・書き出しは不変。

一致条件は**構図一致 = 位置・大きさ・時刻・ツマミ値の一致**であり、内部画素数は異なってよい。
[vgpu レイヤー契約 §4](./contract-2026-09-06-vgpu-layer-v0.md#4-api解像度ツマミ) の例外を
shell の合成面全体へ拡張する。等倍の完成画を縮小した画像と縮小倍率で描いた画像を比較し、
`packages/frame-engine/src/metrics/frame-diff.ts` の MAD で **≤ 2.0 / 255** を要求する。
粒状ノイズ FX と dissolve 区間はこの比較から除外する。DOM 層（字幕 / overlay / 3D / ペン）、
`summary.output`、`frameScale`、当たり判定、インスペクター、書き込み経路の規約は不変。

**書き出しとゴールデン検収は常に等倍で、本設定の対象外**。GPU / OSR の page-runtime、
書き出し receipt、§4.1・§4.2 のゴールデンと許容差、`packages/frame-engine` とその生成バンドルは変更しない。
Web UI の合成面、デコード解像度、vgpu 固有の `previewScale`、3D の `PREVIEW_3D_MAX_RENDER_SIZE` も対象外とする。
