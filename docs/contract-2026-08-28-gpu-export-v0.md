# GPU 直結書き出し v0 契約

## 1. 適用範囲

この契約は `render-cut --engine gpu` と `packages/gpu-export` が提供する第 2 の映像出口を定める。
共有 frame-engine の完成 canvas を `VideoFrame(canvas)`、WebCodecs `VideoEncoder`、mp4box direct mux
の順に渡す。**既定の出口（webcodecs）では** raw RGBA/BGRA の読み戻し、renderer-to-main の raw frame pipe、
CPU 色変換、映像の再エンコードは行わない。読み戻し出口（`sink: "readback"`）は prores422 / png 専用の
第 2 の出口で、`src/verify-readback.js` の既存関数だけを使う（§13）。

評価は先頭から末尾まで 1 process、1 timeline、連番で行う。区間並列と複数 process 並列は v0 の
決定論契約に含めない。エンコーダ投入は `encodeQueueSize` と有界 `queueDepth` で制御する。

## 2. 適格性

適格性は宣言時に HTML 文字列、字幕 cue、編集宣言から機械判定する。結果は全件 receipt に残す。
自由 HTML の判定は、`<!-- ... -->` の HTML コメントを除去した文字列に対して行う。コメント内の
`data-akari-3d-scene`、タグ、URL、CSS 語彙は適格性へ影響させず、CSS コメントと
`<script type="application/json">` の内容は従来どおり判定対象の文字列に残す。

| 分類 | 適格 | 意味 |
|---|---|---|
| `same` | はい | 静的 HTML は起動時、対応済み字幕は unit の初回活性時に 1 回だけスプライト化する |
| `three` | はい | JSON の宣言型 3D scene と描画先 canvas を持つ overlay。毎コマ Three.js canvas を更新し、登場表現は `three-scene-entrance-curve`、`three-scene-entrance-sampled`、または `three-scene-sampled-composite` で処理する |
| `vgpu` | はい | pure な `data-akari-vgpu-scene` を WebGPU canvas に描き、毎コマスプライトへ転送する（[vgpu v0 契約](./contract-2026-09-06-vgpu-layer-v0.md)） |
| `degraded` | いいえ | raster 自体は可能でも live DOM と同じ時間変化を保証できない |
| `unsupported` | いいえ | v0 の表現範囲外であり、正しい完成画を生成できない |

判定に使う条件表は `packages/overlay-runtime/runtimes.mjs` の各エントリの宣言から組み立てる
（[部品ランタイム契約](./contract-2026-10-21-part-runtime-v0.md) §6）。ランタイム固有の正規表現と
`three` / `vgpu` / `dom` の条件集合は表だけに書き、Eligibility に分岐を足さない。新しいランタイムは
表に 1 エントリ足すと、条件・`accepts`・`classify` がそのまま門に載る。
**非同期 ready も表が正本**: page-runtime は mount の後、`ready: "async"` のランタイムだけ
`inspect(container).status === "ready"` を待ってから最初の seek へ進む（`"error"` は即失敗・
未 ready は 30 秒 / `AKARI_RUNTIME_READY_TIMEOUT_MS` で timeout。three が唯一の async）。

自由 HTML は、絶対 URL、外部 font/image/background、runtime script、`srcdoc` 以外の iframe / object / embed、
canvas/video、CSS animation/transition/keyframes、filter/mask/clip-path 等を検出する。条件がない静的 HTML だけを
`same` とする。例外として、検出条件が `three-or-canvas-runtime` だけで、
`<script type="application/json" data-akari-3d-scene>` 宣言を属性順にかかわらずちょうど 1 個持ち、
それ以外の script と video を持たない宣言型 3D は `three` とする。3D の描画先である canvas は許可する。

`data-akari-slot` への文言注入（`source.params`。正本 `contract-2026-08-22-overlay-html-slots.md`）は、
静的 HTML のスプライト化の直前と DOM 層の mount 時に、legacy の rasterize / プレビューの overlay-runtime と
同じ `packages/overlay-runtime/src/slot-params.js` の `renderTextSlots` で適用する。params を持つ overlay が
1 件でもあればページに同 runtime を inline し、receipt の manifest に `textSlotOverlayCount` を残す。
params があるのに runtime が無い状態は既定文言を黙って焼かず fail-closed にする（2026-08-31・issue #32）。

frame-engine のメイン時間軸（cuts）は静止画ソース（edit-store の `isStillImageSourcePath`）を
`kind: 'image'` の base 層として描く（尺は `out - in`・ソース時刻なし・transform / crop / keyframes は動画 cut と
同じ。正本 `contract-2026-08-12-still-image-cut-source-v0.md`。2026-08-31・issue #30）。2 本目以降の visual
トラックの映像クリップは `at` / `track` を保持して絶対配置し、番号が大きいトラックが前面（v2 の `tracks[]` 配列順）。
track 0 は従来どおり連結チェーン（freeze で伸び、トランジション重なりは宣言から再計算）のまま
（2026-08-31・issue #31。それまでは GPU / OSR の runtime が導出 `at` / `track` を全 cut から外していたため、
上段のクリップが直列に連結されて出力尺の外へ押し出され、PASS のまま絵が消えていた）。同じ規則を
frame-engine へ cuts を渡す残り 2 面（preview-server の Web UI プレビュー・シェルのプレビュー）にも適用し、
プレビューと書き出しが同じ絵を出す（preview parity。シェルは `renderTrack` の最小値を最下段とみなす）。

字幕は cue ごとに rasterize し、出現・loop・消失を解析的な opacity と中心基準 affine 変換で
再現する。v2 では `words[]` を持つ karaoke、pop、reveal、reveal-word と `emphasis_words` も
語矩形タイルとして GPU-native に合成する。次は引き続き `unsupported` とする。

- 同一 unit に karaoke の色補間と、pop / one-char-bang / one-char-jumble / size-pulse の幾何変形が混在するもの。
- 語矩形タイルで再現できない縦書きの語単位字幕。
- 未知の motion。
- ~~clip-path を使う push/typewriter/wipe/glitch。~~（GPU の板クリップと書記素タイルで対応済み）
- ~~`transform-origin: top center` を必要とする swing。~~（板の上辺中央支点で対応済み）
- `typewriter` と `fill_gradient` を同時指定し、明示的な `fill` がない字幕（後述）。

### 2.1 語単位字幕（v2）

語単位字幕の意味論は `packages/render-cut/src/captions.mjs` が生成する DOM と CSS を正本とする。
GPU 出口はその DOM を別実装で組み直さず、同じ DOM から `getClientRects()` で各語の矩形を採寸する。
1 語が改行をまたいで複数矩形を返す場合は全矩形を保持する。縦長出力で style 無指定かつ
`words[]` があり複数行になる cue は、正本と同じ行分割関数で reveal へ自動昇格する。
採寸は独立した DOM root の挿入ごとに行い、全 variant の全測定値が 2 回連続で厳密一致するまで
測り直す。上限は 32 回とし、収束しなければ `caption-measure-unstable` を理由コードと warning に残して
fail-closed とする。HW で max 6、soft で max 7 だった実測に対する余裕として 32 回を採る。
許容差、平均、丸めによって走間の揺らぎを隠さない。

| 対象 | 毎コマの状態 |
|---|---|
| karaoke | 語の start まで基本色、start〜end は語全体の色を linear 補間、end 以後は highlight 色 |
| pop | start から 0.2 秒、語矩形中心で `translateY(0→-0.08em→0)` と `scale(1→1.12→1)` |
| reveal-word | start から 0.01 秒で opacity 0→1 |
| reveal | 行群を 0/12/99.99/100% の opacity・translateY keyframe で順送りし、前群は終了時に消す |
| one-char-bang / one-char-jumble | 文字ごとに opacity 0→1、scale 1.6→1。jumble の静的変形はラスタへ保持 |
| size-pulse | 語矩形中心で scale 1→1.25→1 |
| 色・太さ・縁取りだけの emphasis | 静的な基本ラスタへ焼き込み、毎コマの状態評価はしない |

karaoke は左から右へのワイプではない。正本の keyframes は `color` の from/to だけなので、基本色と
highlight 色の 2 ラスタを語タイル内で時間比率により mix する。CSS timing function は keyframe 区間ごとに
適用し、pop と size-pulse の 0〜50% / 50〜100% をそれぞれ ease してから補間する。

ラスタ単位を unit と呼ぶ。通常は cue 1 個、reveal は重なった `.akari-caption__reveal-group` 1 個を
unit 1 個とする。unit ごとのラスタは最大 2 枚で、色モードは基本色 / highlight 色、幾何モードは
プレート背景 / 透明背景の文字、状態なしは基本 1 枚だけを持つ。2 状態 DOM の全語矩形は各成分差
0.01 px 以下であることを起動時に検査し、超過は fail-closed とする。ラスタは unit ごとに 1 回だけ作り、毎コマは
行ストリップと語境界でフレームを隙間なく分割した整数タイルを配列順に合成する。3 枚目や毎コマ rasterize は行わない。

ラスタ SVG はフレーム全面ではなく、出力幅を維持した字幕帯だけの `viewBox` を持つ。開始時刻順の
連続する最大 8 unit、かつ全バンド高 4096 px 以下を 1 バッチとし、各 unit の 1〜2 状態を縦方向の
バンドとして 1 枚の SVG に積み、デコードはバッチにつき 1 回だけ行う。variant CSS は
`data-akari-band` ごとにスコープし、埋め込みフォントの `@font-face` は SVG 内に 1 本だけ置く。
初めて必要になった unit のバッチをまとめて登録する一方、GPU texture は活性区間の終了時に unit ごとに
解放し、バッチのために寿命を延ばさない。upload 後の切り出し用 CPU canvas とデコード画像も破棄する。

SVG の入力は data URL に固定する。Blob URL と同一オリジン HTTP URL は SVG 内フォントを含む canvas を
汚染し、`getImageData` だけでなく `texImage2D(canvas)` も `SecurityError` になるため使用しない。
フォント data URL は `encodeURIComponent` 済みの文字列を 1 度だけ作って再利用し、生の base64 を
キャッシュしない。

適格な cue は理由 `words-native` とし、receipt に `mode`（`sprite` / `words-native`）、style、unit 数、
語数、ラスタ枚数、バンド数、タイル数と `captionLayoutMaxDeltaPx`、採寸試行の count / p50 / max、
バッチ実測、字幕ラスタ合計時間を記録する。未知 style は
`caption-style-unsupported:<value>`、色と幾何の混在は `words-native-color-and-geometry-mixed` とする。

検収は style 5 種 × 各 5 時刻について GPU / OSR decode の画面下 1/4 MAD 1.0 以下、語境界の対比画像
6 枚以内の目視、語状態評価と合成の追加コスト中央値 1 ms/コマ以下、hardware / software の指定 fixture
2 走一致、製品経路の読み戻し 0 を要求する。性能 gate は cue ラスタ p50 500 ms 以下、karaoke 44 cue の
akari-video-pv 18 ms/コマ以下、小 fixture（360 コマ・3 cue）の RSS peak 900 MB 以下とする。

`--engine auto` は全 platform で全件適格なら `gpu`、不適格なら `osr` を選ぶ。明示
`--engine gpu` と不適格の組み合わせは理由を全件表示して fail-closed とし、
黙って OSR へ変更しない。GPU launcher が利用できない明示指定も fail-closed とする。

## 3. 合成順と LUT

frame-engine canvas は cuts、layers、transition、matte、LUT を評価する。最終 canvas では、その上へ
静的 HTML、3D、字幕の順でスプライトを合成する。したがって LUT は映像 engine canvas 内だけに適用し、
字幕・HTML・3D は LUT の外に置く。全 upload は `uploadPath = "direct"` を必須とし、fallback を検出した
コマで書き出しを停止する。

**2026-12-17 追記（Astra 6.3 B3）**: 部品ベイク（§14）で焼いた MOV は実行時 edit では映像レイヤー
（`kind: "baked"`）として frame-engine canvas で合成されるため、最終 LUT が掛かる。有効な
`output.look`（`lut` が非空文字列かつ実効 `intensity > 0`）とベイク対象が共存するときは、当面
`--engine auto` の書き出し全体を OSR へ退避する（理由コード `bake-lut-conflict`）。`export-gate` と
`edit-lint` の予告も同じ `selectBakeCandidates` を通し、候補を空にして `bake-lut-conflict` を出す。
恒久策（焼いた部品を LUT 適用後の合成経路へ分ける）は別途。

cuts と layers が同時に空のフレームは、出力解像度の黒 1 枚として合成する。その後の静的 HTML、3D、字幕の
スプライト合成は通常どおりこの黒い frame-engine canvas の上へ重ねる。

3D は engine の時計から得た local seconds を `threeRuntime.render(container, t)` へ直接渡して駆動する。
GPU 出口は overlay sheet の `__akariSeek` を使用しない。毎コマの DOM animation 同期と全 container の
visibility 更新を 3D canvas の texture 更新へ持ち込まないためである。sheet の
`__akariReady` は起動時に 1 回だけ待ち、各 scene が ready でない場合は overlay id と状態を示して
fail-closed にする。active 区間は最終 compositor の draw へ積むかどうかで決める。
**2026-10-22 追記（Station 4-d）**: GPU の 3D ready 待ちは `waitForRuntimeReady` 1 本へ寄せ、
overlay sheet の ready と合わせて表の `ready: "async"` から導出する（待ち時間は run.json の
`runtimeReady.<runtime id>` に情報として残す）。専用の `waitForThreeReady` は持たない。

**2026-09-04 改訂（issue #53）**: video seek 待ちだけは例外とし、sheet が公開する `__akariSeekVideos(seconds)`
（`__akariSeek` から切り出した video 部分・OSR と同一実装）を毎コマ、3D 描画の前に呼ぶ。3D 断片の動画テクスチャは
`<video>` の提示フレームから上がるため、シーク → 提示確定 → 3D 描画 の順序が必要で（`3d.md`）、呼ばないと
GPU 経路の動画テクスチャは起動時の 0 秒の絵に固定される。シートに `<video>` が無ければ呼ばない。

## 4. 読み戻しゼロ

製品実行経路は GPU frame surface を CPU へ読む API を使用しない。静的監査は
`src/verify-readback.js` だけを除外して、WebGL/2D pixel read、`VideoFrame` の byte copy、bitmap 化、
canvas の data/blob export が 0 件であることを要求する。エンコード済み H.264 byte 列の取り出しは
raw frame 読み戻しではない。

`AKARI_GPU_TRAP_READBACK=1` または `--trap-readback` は該当 API を throw 化し、呼び出し counter 0 の
まま完走することを要求する。検証専用の生フレーム SHA 経路は別 module に隔離し、trap と同時には
有効化できない。

2026-10-21 追記（§13）: **既定の出口の監査は変わらない。** `sink: "readback"` は prores422 / png 専用の
第 2 の出口で、読み戻しは `src/verify-readback.js` の既存関数（`readbackCanvasFrame`）だけを使う。
`scripts/assert-zero-readback.mjs` の除外リストは増やさず、`--trap-readback` と readback sink は相互排他。
既定経路（h264 / hevc mp4）は読み戻しゼロ・`readback` counter 0 のままである。

## 5. エンコード、mux、音声

### 5.0 出口 2 種（2026-10-21 追記・§13）

| codec | container | sink | 音声 | 備考 |
|---|---|---|---|---|
| `h264` / `hevc` | `.mp4` | `webcodecs`（既定） | AAC（copy / 無音 carrier） | 読み戻しゼロ。WebCodecs の chunk を incremental muxer が書く |
| `prores422` | `.mov` | `readback` | `pcm_s16le` 48 kHz | ffmpeg `rawvideo` パイプ → `prores_ks` / `prores_videotoolbox`（Windows は `prores_ks`） |
| `png` | 連番ディレクトリ | `readback` | `audio.wav`（`pcm_s16le` 48 kHz） | `frame-00001.png` 連番（OSR の image2 と同じ 1 始まり）。capture 経路と同じ `encodeRgbaPng` |

sink は codec から render-cut が導出する（prores422 / png → `readback`、h264 / hevc → `webcodecs`）。
`--engine osr` は従来どおり OSR の `.mov` / 連番を出し、`provenance.sink` は `null`。
gpu-export は「`sink: "readback"` + h264 / hevc」を拒否する（既定経路に読み戻しを混ぜない）。

映像は H.264 High profile とし、level は解像度・fps・ビットレートを満たす最小値を H.264 Table A-1
（MaxFS / MaxMBPS / MaxBR × 1.25）から導出する。下限は Level 4.0 で、1080p30 = `avc1.640028`（従来と
バイト同一）、1080p60 = `avc1.64002a`、1440p30 = `avc1.640032`、4K30 = `avc1.640033`、4K60 = `avc1.640034`。
`codec` オプションで明示の文字列に上書きできる（2026-09-01 改訂。固定 `avc1.640028` は Blink の
`VerifyCodecSupportStatic` が MaxFS 8192 MB 超を拒否するため、1440p / 4K が HW / SW を問わず全 OS で
`isConfigSupported=false` になっていた — 2026-08-29 調査 §5-4）。
2 秒ごとの keyframe とし、製品は hardware preference、
`--soft` は software preference を指定する。ビットレートは render-cut の quality プリセットにある
GPU ビットレート値（mac では VideoToolbox 用の値と共用）を正本とし、**1080p（1920×1080）基準**で
`high = 12 Mbps`、`standard = 8 Mbps`、`light = 5 Mbps` とする。出力ピクセル数が 1080p を超えるときは
その比で増やし（4K = 4 倍で `high = 48 Mbps`、1440p ≈ 1.78 倍、100 kbps 単位に丸め）、基準未満は 1 倍に
留める（2026-09-01 改訂。receipt の `bitrateSource` は `quality-preset-scaled`）。
`--bitrate` の明示値は quality より優先し、スケールしない。`master` は VideoToolbox ビットレートを宣言しないため、
GPU 出口では `--bitrate` が無ければ理由付きで fail-closed にする。

エンコード済み Annex B sample を main process へ渡し、逐次 muxer が SPS/PPS または decoder config から
avcC を作って `out.mp4` へ直接書き足す。映像の仮ファイルも追加の映像 process も作らない。
MP4 の timescale は `frameRateRational(fps)` が返すレート分子、1 コマは同じ関数が返す分母ティックとし、
track duration は `frames × frameTicks` にする。dts = cts とし、ctts は持たない。
`frames` から計算した上界の `free` 箱を `ftyp` の直後に予約し、finish で moov をその先頭へ上書きして
余りを `free` として残す。mdat は先頭から 64-bit largesize、サンプル位置は co64 で表し、本文を移動せず
moov を mdat より前に置く。2026-09-01 改訂。#37（ffmpeg remux・2026-08-31〜09-01）を経てこの形へ移行した。

GPU 映像は video-only である。現行の正典 audio filtergraph が入力 0 の音声を読めるよう、元の cut 音声を
copy し、音声がない場合は `frames / fps` 秒の無音 carrier を付ける。以後の mux は `-c:v copy` と
`-t frames/fps` を必須とする。最終 MP4 の映像コマ数は要求値と厳密一致し、不一致は fail-closed とする。
A/V 終端差は 1 コマ以内を要求する。

2026-09-02 追記（issue #43）: 上記の無音 carrier は、**明示された音声ソース**に音声ストリームが
無い場合だけ付ける。音声ソース未指定時は audio muxer を呼ばず、video-only 中間物を成果物へ copy して
音声トラックのない「映像のみ」とする。この場合は音声 presence と A/V 終端差を検査対象にしない。
低レベル CLI の `--audio <path>` は書き出し前に音声ストリームを probe し、無ければ carrier を作らず
exit code 2 で中止する。edit.json の音声を混ぜる製品経路は §11 の `render-cut --engine gpu` である。

## 6. 決定論とパリティ gate

| mode | 必須条件 |
|---|---|
| hardware | 指定 fixture を同一機で 2 走し、全コマ SHA-256 と MP4 SHA-256 が一致 |
| software | 360 コマ fixture を 2 走し、エンコード前の生フレーム SHA-256 が 360/360 一致 |
| software H.264 unsupported | `unsupported` を receipt に残し、生フレーム SHA だけを必須とする |

software MP4 SHA はエンコーダが決定論的な場合だけ必須とし、それ以外は警告を伴う診断値とする。
GPU と OSR の decode 比較は、engine-only 区間の per-frame MAD 1.0 以下、字幕 cue の代表 5 時刻の
下半分 MAD 1.0 以下、3D 区間 MAD 1.0 以下を固定閾値とする。

**2026-09-04 追加（issue #53）— 2 経路で同じでなければならない 4 点**:

1. **overlay へ渡す時刻は `frameNumber / fps`**。µs へ丸めてはならない。overlay の `start` は必ず
   `atFrames / fps` なので、丸めると比較が 1 ulp で反転し、カット境界の 1 コマだけ絵が食い違う。
   この `seconds` は時間窓判定・CSS アニメ位相・item keyframes のフレーム番号すべてに流れる。
2. **時間窓の外の container も毎コマ pause して `currentTime` を書く**。飛ばすと窓の外の断片の CSS アニメが
   壁時計（書き出しは分単位）で走り切り、`animation-fill-mode: both/forwards` の最終姿勢に張り付いたまま
   窓へ入ってくる = 同じ時刻でも直前に何を撮ったかで絵が変わる。OSR の `__akariSyncAnimations` は
   active 判定を持たない。
3. **DOM ステージのルートに `data-no-timeline`**。断片の規約は
   `[data-akari-active] .x, [data-no-timeline] .x { animation: … }` の 2 アームで、OSR のシートは `#stage` に
   これを持つ。GPU 側に無いと no-timeline アームだけで宣言した断片が GPU でのみ動かない。
4. **静的スプライトは overlay の `transform` を落とさない**。`.akari-sprite-root` に OSR の
   `.akari-overlay-container` と同じ `translate/scale/rotate` + `transform-origin: center` を宣言する
   （`role: "background"` は両経路とも恒等固定）。

あわせて、manifest 生成時に overlay の `start` / `duration` が有限数でなければ fail-closed とする。
既定値（`?? 0` / `?? duration`）を置くと、欠けたときに「OSR は絶対に出さない・GPU は全尺出す」という
最悪の非対称になる（OSR は `formatNumber(undefined)` が `"NaN"` を書き、`seconds >= NaN` が常に偽になる）。

## 7. receipt

`.akari/render.json` は `provenance.engine = "gpu"` と GPU receipt を持つ。GPU receipt は少なくとも
次を記録する。

```json
{
  "provenance": {
    "engine": "gpu",
    "launcher_tier": 2,
    "mux": "incremental-mp4",
    "sink": "webcodecs",
    "video_reencode": false
  },
  "audio": {
    "mode": "copy",
    "source": "cut-audio.mp4",
    "source_has_audio": true
  },
  "gpu": {
    "platform": "win32",
    "chromium": "140.0.0.0",
    "electron": "39.8.7",
    "renderer": { "vendor": "NVIDIA Corporation", "renderer": "ANGLE (NVIDIA GeForce RTX)" },
    "encoder_support": { "prefer-hardware": true, "prefer-software": false },
    "encoder": "WebCodecsH264Encoder",
    "hardware": "prefer-hardware",
    "uploadPath": "direct",
    "quality": "high",
    "bitrate": 12000000,
    "queueDepth": 4,
    "rss_peak": 0,
    "readback": {},
    "sink": null,
    "eligibility": []
  }
}
```

`provenance.sink` は `webcodecs`（既定・h264 / hevc）、`readback`（prores422 / png）、`null`（osr）の
いずれか。`gpu.sink` は `readback` のときだけ
`{ frames, readbackMs: { p50, p95, max }, pipeMs: { p50, p95, max }, backpressureWaits, bytes }`
を持ち、既定経路は `null`。`gpu.readback`（trap counter）は既定経路でゼロのまま。

`audio.mode` は `copy`（明示ソースの音声を copy）、`silent-carrier`（明示ソースに音声が無く §5 の
carrier を付与）、`none`（音声ソース未指定・映像のみ）のいずれかである。`source` は basename だけを
記録し、絶対パスは残さない。`none` の `source` と `source_has_audio` はともに `null` とする。

`gpu.domLayer.capabilities` は DOM 層を使った書き出しだけに入る能力プローブの実測値（§15）。
キーは `drawElementImage` / `layoutAttribute` / `backfaceHidden` / `video` / `requestPaint` /
`settlePolicy` / `chromium` / `electron` / `probeMs`。DOM 層を使わない既定の mp4 経路では
`gpu.domLayer` は従来どおり `runs: 0` のままで、`capabilities` も probe の timing も増えない。

`gpu.eligibility[]` は overlay/caption/edit の id、4 分類、理由、検出条件を省略せず並べる。memory は
OSR receipt と同じ warning/hard-stop 語彙を使う。`--engine osr` と `--engine gpu` は receipt 以外の
最終成果物パス・命名と `.akari/render.json` の置き場を共有する。

`gpu.platform` と `gpu.chromium` は Electron main process の実行環境、`gpu.renderer` は renderer process
で `WEBGL_debug_renderer_info` から取得した vendor / renderer（取得不能なら `null`）を記録する。
`gpu.encoder_support` は製品と同じ H.264 config の `hardwareAcceleration` だけを差し替えた
`prefer-hardware` / `prefer-software` の対応可否を記録し、取得不能なら `null` とする。WebCodecs は
実際に使われた encoder 実装を露出しないため、「hardware encoder が使われた」という主張は
`encoder_support` と書き出し速度を組み合わせて裏取りする。

## 8. v0 / v2 の限界

- 語矩形で表せない演出、色補間と幾何変形が同居する cue、縦書きの語単位字幕は glyph atlas 等の次段が必要。
- 動的自由 HTML は OSR または事前ベイクが必要。
- launcher tier 1 / 2 があれば、`auto` のエンジン選択は §8.1 に従う。
- 長尺の区間並列、複数 process 並列は非対応。
- ~~インストール済みデスクトップアプリ経由（launcher tier 1）の GPU 書き出しは未配線~~ **2026-08-29 解消**: shell の `electron-entry.js` が `--akari-main packages/gpu-export/src/electron-main.mjs` を受け、`buildElectronArguments` が tier 1 にそれを渡す（osr 契約 §6）。`resolveGpuLauncher` の fail-closed（allowDesktop 既定 false）は v0.1.28 で解除。以下は v0.1.26〜v0.1.27 の記録: （v0.1.25 で判明）。shell の `--render` は OSR ランタイムしか読まず、`buildElectronArguments` は tier 2 にしか mainScript を渡さない。v0.1.26 から `resolveGpuLauncher` は tier 1 を候補から外す（fail-closed）: `auto` は OSR へ（provenance に `engine_fallback` と理由）、`--engine gpu` 明示は拒否。tier 1 の配線（shell contribution に GPU ランタイム選択を足す）は別票。

## 8.1 プラットフォーム

| platform | `--engine gpu` | `--engine auto` | launcher |
|---|---|---|---|
| macOS | 明示利用可 | 適格なら GPU、不適格なら OSR | tier 1 / 2（ただし tier 1 は現状未配線で fail-closed） |
| Windows | 明示利用可 | 適格なら GPU、不適格なら OSR | tier 1 / 2（同上）。ハイブリッド GPU 機では子プロセス（tier 1 / 2 とも）が既定で iGPU に載り `prefer-hardware` が解像度に関係なく unsupported になる（2026-09-01 実測）ため、launcher が GPU 出口の launch で Windows のアプリ別 GPU 設定（HKCU `UserGpuPreferences`・`GpuPreference=2;`）を spawn 直前に一時上書きし終了後に復元する（`auto` は GPU 出口だけ・OSR 出口は `force` のみ・2026-09-02 改訂）（osr 契約 §6 / §11.7・`AKARI_EXPORT_GPU_PREFERENCE=auto|off|force` / `render-cut --gpu-preference`）。下の注記も参照 |
| Linux | 明示利用可 | 画面モードが headless ならソフトウェア描画の OSR（§12.3）。それ以外は適格なら GPU、不適格なら OSR | tier 1 / 2 |

**Windows の注記（2026-09-01 追記・2026-09-02 改訂）**: 一時上書きの判定表・順序・sidecar・記録は osr 契約 §11.7 裁定 1〜7 を正とする。`auto` の一時上書きは GPU 出口（`launchGpuExport` が `exit: "gpu"` を渡す launch）だけに適用し、OSR 出口は `force` のときだけ書く（裁定 1 改訂・根拠は §11.7）。receipt の `provenance.gpu_preference` に `exit` が載る。GPU 出口固有の追加は次の 3 点。

(a) page-runtime の `WebCodecs H.264 config is unsupported` throw は `renderer` と `encoder_support` を error に添え（`gpuDiagnostics` プロパティ + メッセージ末尾の ` renderer=<UNMASKED_RENDERER>` と marker）、`electron-main.mjs` の failed run.json は `gpu.renderer` / `gpu.encoder_support` をそれで埋める（固定 `null` にしない）。
(b) `exportWithGpu` の `attachGpuFailureContext` は run.json の `error` が同文を含むときだけ `error.message` を日本語 1 行（`describeHardwareEncoderFailure`・1 行・改行なし・末尾に `（原因: <元の英語エラー 1 行>）`）に置き換え、`error.originalMessage` に元を保持する。文面は run.json の `gpu.devices` を `summarizeGpuAdapters` で要約した `hybrid / active_is_high_performance` と、launcher の `gpuPreference.reason / applied` で分岐する: hybrid・iGPU・`user-preference-respected` → 省電力固定の説明 + `force` の案内 / hybrid・iGPU・`policy-off` → `auto` の案内 / hybrid・iGPU・`applied` → 書いたのに反映されない旨 + 設定アプリの案内 / dGPU なのに unsupported → ドライバ更新か `--engine osr` / hybrid でない → `--engine osr` / devices null → renderer 文字列だけで同旨 + `（GPU 情報は取得できませんでした）`。render-cut は `render-cut execution error: <この 1 行>` を stderr 最終行に出す。
(c) hardware 不可のときの OSR 自動フォールバックは増やさない（§12.3 の fail-closed を維持）。

書き出しのデコーダは停止判定 8,000 ms、作り直し 3 回、1 コマ全体の上限 30,000 ms を既定とする。作り直し前に 500 / 1,000 / 2,000 ms 待ち、再試行には同じ時刻を使う。`AKARI_EXPORT_DECODER_STALL_MS`、`AKARI_EXPORT_DECODER_RETRIES`（0 可）、`AKARI_EXPORT_DECODE_TIMEOUT_MS` で変更でき、render-cut は前二者を `--decoder-stall-ms` / `--decoder-retries` でも指定できる。上限が停止判定より短ければ停止判定の値まで引き上げる。成功・失敗の `run.json` とチェックポイントの `decoder` に `stallMs`、`recoveryAttempts`、`tickTimeoutMs`、`recoveries`、`recoveryFailures` を記録する。プレビューの既定（2,000 ms・作り直し 1 回）は変えない。

npm Electron の tier 2 は `node_modules/electron/path.txt` を必須とする。値は win32 が
`electron.exe`、darwin が `Electron.app/Contents/MacOS/Electron`、linux が `electron` である。
インストール済みアプリの tier 1 を配布する場合は shell の `extraResources` に
`packages/gpu-export` が同梱されていることを前提とする。ただし現行 tier 1 は
`GPU_DESKTOP_TIER_UNWIRED_REASON` のとおり候補から外し、誤って OSR を GPU receipt として記録しない。

## 9. v1 — HTML-in-Canvas DOM 層

v1 は、CSS animation、transition、`@keyframes`、Web Animations、`@property` で時間変化する自由 HTML を
`dom` 分類として適格化する。書き出し時だけ動的に生成した `canvas[layoutsubtree]` の子へ DOM を mount し、
エンジン時計で元の animation を pause・seek してから `drawElementImage` で透過 2D canvas へ転写する。
その canvas は `SpriteCompositor.updateSprite` で直接 texture 化する。Three.js canvas は従来の別 texture の
ままとし、DOM host へ入れない。

DOM 層は `runtimes.mjs` の `id: "dom"` エントリ（`declaration: "default"`）として同じ表に載る。
書き出しホストは `config.runtimeTable` を走査して mount / 毎コマ / draw を呼び、`DomLayerRuntime` は
そのエントリの mount / frame 実装になる。DOM 層の条件（`DOM_LAYER_CONDITIONS` など）は
エントリの `conditions` 宣言が正本で、Eligibility はそこから集合を組み立てる。

DOM 層の属性は決め打ちしない。mount の前に同じ BrowserWindow で能力プローブを 1 回描き（§15）、
`layoutsubtree`（Chrome 142–150）と `content="drawable"`（Chrome 155 以降の改名・Origin Trial 中）の
うち、実際に画素が出た方を選ぶ。どちらも効かなければ DOM 層を mount せず `dom-layer-unavailable` で
fail-closed とし、`--engine auto` は OSR へ落ちる（`--engine gpu` は拒否）。

GPU 出口だけに `--enable-features=CanvasDrawElement`、`--disable-gpu-vsync`、
`--disable-frame-rate-limit` を付け、`--force-device-scale-factor=1` を維持する。DOM ランは `overlays[]` の
宣言順で連続する項目をまとめ、静的 HTML、3D、DOM ランを元の index 順に合成したあと、字幕を最後に載せる。
すべて LUT の外である。

`<video>` は project 相対の src を持ち、音を使わない（`muted`）ものだけを、能力プローブが
`video: true` を返した版で DOM 層に載せる（§15.3）。`DomLayerRuntime` は断片内の `<video>` を
コマごとに pause し、`currentTime = コマ時刻 * playbackRate` へ seek して提示待ちの後に
`drawElementImage` する。時刻は **OSR の `__akariSeekVideos` と同じタイムライン秒**で、overlay の
`start` は引かない（引くと overlay が 1 秒から始まる fixture で基準 PNG と 1 秒ずれる。実測は
`evidence/2026-10-22-dom-video-seek/`）。提示待ちは版が `requestVideoFrameCallback` を持てば
その通知、無ければ `seeked` + rAF 2 回。`playbackRate` は 1 未満・1 超ともそのまま掛け、`loop` は
要素の `duration`（未確定なら overlay の窓の長さ）で折り返す。5 秒以内に提示が返らない・
`currentTime` の書き込みが失敗する・読み込みが 15 秒以内に終わらない場合は、
`video-seek-timeout` / `video-seek-failed` / `video-load-error` / `video-ready-timeout` の型付きで
`DomLayerRuntime.inspect()` の `status: "error"` に残し、そのコマは現在の絵で続行する（OSR の
`__akariSeekVideos` と同じ「止めない」）。外部 URL の `<video>` は `absolute-external-url` で
従来どおり OSR（ベイク）へ落ちる。

CSS 3D は次の 3 群に分けて判定する。

- 幾何（`perspective` / `perspective-origin` / `rotateX/Y/3d` / `matrix3d` / 非ゼロの
  `translateZ/3d`）は `dom` 適格とする。2026-09-03 の 8 fixture × 5 時刻の実測では最大外接矩形内 MAD
  0.5336（2D ノイズ床 0.1929、予算 1.0）だった。次の例外を維持する。
  **例外（2026-08-31・issue #34）**: Z 成分がリテラル 0 の `translateZ(0)` / `translate3d(x, y, 0)` は
  2D の `translate` と描画結果が同一（実測: 静的スプライトで全コマ YMAX=0）なので 3D として検出しない。
  Z が 0 以外、引数の個数が違う、Z が `var()` / `calc()` 等でリテラルとして読めない場合は 3D 幾何として扱う。
  引数の切り出しは括弧の入れ子を数えるので、`translate3d(var(--x), calc(1px + 2px), 0)` のように X / Y が
  CSS 変数・calc 駆動でも Z のリテラル 0 を読める（オーバーレイ規約は調整値を CSS 変数に出すため自然に現れる形）。
- `backface-visibility: hidden` を伴う CSS 3D は `css-3d-backface-hidden` として fail-closed を維持する。
  2026-09-03 の 8 fixture × 5 時刻の実測では外接矩形内 MAD 13.4318、GPU にだけ現れる画素が最大
  207,679 px であり、裏面除去は転写されなかった。
- `transform-style: preserve-3d` は `dom` 適格とする。ただし GPU 経路の遮蔽順は DOM 順になる。
  子孫の描画域が画面上で交差し、手前の要素が DOM 上で先に描かれる矛盾対を検出した場合は警告するが、
  fail-closed にはしない。
- depth transform は**動くときだけ** degraded。静的（inline style / `<style>` の宣言だけ）の
  `translateZ` / `rotateY` や `preserve-3d` の入れ子は DOM 層（条件 `css-3d-transform`）で描く。
  degraded になるのは `@keyframes` / `transition` / `animation` / script の書き換えで transform が
  変わるものだけ（`hasAuthoredDepthAnimation`、2026-10-22・Station 2-b）。
- **裏返しカード（B の形）は動く depth transform でも DOM 層**（2026-10-22・Station 2-c）。
  `backface-visibility` を一切使わず、表と裏を別要素にして 90 度の交差時刻で `visibility`
  （または `steps(1, end)` で離散化した `opacity`）を切り替える書き方は、8 条をすべて満たすときだけ
  `dom`（reason `dom-layer-draw-element`・entry に `flipCard: { cards }`）へ落とす。判定は
  `packages/gpu-export/src/flip-card.mjs` の `detectFlipCard(html)` が HTML / CSS の走査だけで行い、
  `runtimes.mjs` の `dom` エントリの `classify` が ok のときだけ印を付ける。8 条は
  (1) overlay 内に `backface-visibility` が無い、(2) 3D 変換が 1 つの wrapper の `rotateY` または
  `rotateX` の `0 → ±180 度` アニメーションだけ（`translateZ` / 多軸 / 多段 `preserve-3d` は不可）、
  (3) 表と裏が wrapper の直接の子で同じ矩形（裏は 180 度）、(4) 各面の `visibility` / `opacity` が
  90 度の交差時刻で離散に切り替わる、(5) 面の背景が不透明で `mix-blend-mode` / `filter` /
  `backdrop-filter` を含まない、(6) wrapper が `preserve-3d` で `perspective` は祖先（1 段だけ）、
  (7) `visibility` を script / 自走時計で変えていない、(8) 外部参照・`<video>` / `<canvas>` など他の
  degraded 条件を同時に持たない。1 つでも外れれば従来どおり degraded（ベイク）へ戻る。
  実測（1080p30・0〜180 度の 13 コマ）は `packages/gpu-export/evidence/2026-10-22-flip-card-eligibility/`
  にあり、B の矩形 MAD 0.2088・裏漏れ 0 コマ・GPU 2 走の mp4 SHA 一致、A（backface 指定あり）は
  焼きのまま（mp4 復号の矩形 MAD 1.6742）だった。`backface-visibility` の判定（`css-3d-backface-hidden`）
  は不変。

DOM 層へ埋め込むモーション語彙（`motion-vocab.css`）は、OSR のシートと同じく「語彙を参照する
断片があるときだけ」渡し、参照しないページのバイトは変えない。参照は断片 HTML だけでなく、
container へ実際に置く `source.vars` の値も見る（2026-11-21 追記・Astra 5 回目 B1）。例:
`source.vars` が `{"--anim-easing":"var(--ease-smooth)"}` で、断片が `var(--anim-easing)` だけを
参照する形。OSR は vars を container の `style` 属性へ書いた後の nodes を検査するので拾えるが、
GPU は `entry.html` だけを見ていたため語彙が供給されず、animation 宣言が無効になっていた。

vgpu の理由語彙は `vgpu-scene-canvas-direct`、`vgpu-stateful-unsupported`、`vgpu-invalid-declaration`、`vgpu-condition:<条件をカンマ連結>`（[vgpu v0 契約](./contract-2026-09-06-vgpu-layer-v0.md)）。
`vgpu-scene-stateful-direct` は妥当な `mode: "stateful"` 宣言を表し、状態を持つ WebGPU 効果を固定ステップ replay で canvas 直結する。

`srcdoc` を持つ iframe は `embedded-context-same-origin` として `dom` 適格とする。2026-10-21 の実測
（Electron 39.8.7・sync-layout・three / 字幕 / CSS 3D との同居）では iframe の外接矩形 MAD 0.0001、
sentinel 13 コマ一致で、クラッシュも無かった。`src` を持つ iframe（project 相対・`file://`・`http(s)://` を
問わず）は未測なので `embedded-context` のまま fail-closed とし、`<object>` / `<embed>` も同じ扱いを続ける。
`srcdoc` 経路（`dom`）は iframe の中に断片を置くだけで、DOM 層の settle 時計（実 rAF /
`performance.now`）は変えない。Station 0 は `AKARI_FORCE_GPU=1` で製品と同じ DOM 層を通して一致を
確認している。2026-10-21 の Station 3 で追加した `dom-isolated` だけが、mount / captureRun に
iframe と仮想時計の分岐を持つ（§9.1）。ただし **既定では分類しない**（`AKARI_GPU_DOM_ISOLATED=1`
のときだけ。§9.1）。

overlay HTML 内の project 相対資源は、書き出し（GPU・OSR）とプレビューが共有する
`packages/render-cut/src/fragment-assets.mjs` の `embedFragmentAssets` が、ページを組む前に
`data:` URI（動画・音声は `/media/…`）へ置き換える。GPU の eligibility も、描く側と同じ関数・同じ
`htmlPath` で取り込んだ HTML を判定するため、「判定した HTML」と「描いた HTML」は一致する。これにより
`@font-face`・`img`・`background(-image)` などの相対参照は `*-external-resource` 条件を立てない。
一方、`file:///` の絶対パスと `http(s)://` は `embedFragmentAssets` の対象外（`scanReferences` は
スキーム付き URL を飛ばす）なので、従来どおり `absolute-external-url` で external のまま fail-closed とする。
`<iframe src>` と `<link rel="stylesheet" href>` の取り込みはこの票では行わない（前者は `degraded`。
後者の相対 href は現状の条件表では検出しない）。取り込みは書き出しの入力だけに使い、`edit.json` は書き換えない。

### 9.1 `dom-isolated` — 同一オリジン iframe と仮想時計（2026-10-21 追記 / 2026-11-21 既定無効）

**既定では無効**。環境変数 `AKARI_GPU_DOM_ISOLATED=1` を明示したときだけ、`dom` の許可条件に
加えて、次の 3 つを **`dom-isolated`** として適格化する。描画は DOM 層のまま、
断片ごとの同一オリジン `<iframe srcdoc>` の中で行う。

判定の入口は `packages/overlay-runtime/runtimes.mjs` の `classifyIsolated` 1 か所だけで、
`AKARI_GPU_DOM_ISOLATED === "1"` のとき以外は `null` を返す。`null` は呼び出し側の従来の
`classify` へ落ち、分岐点 `567dbf132` と同じ **degraded**（理由 = 検出条件名の列。例:
`script-runtime, animation-timing`）になる。degraded は部品ベイク（§14）の候補に入るが、
部品ベイクも既定では無効なので、`AKARI_GPU_PART_BAKE=1` のときだけ実際に焼かれる（§14）。
`gpu-export` の Eligibility と、書き出し前の予告（`packages/render-cut/src/export-gate.mjs`・
`packages/edit-lint` の export-gate）は同じ `classifyIsolated` を呼ぶので、予告と書き出しの
エンジンは一致する。焼いた後の再判定（`reevaluateAfterBake`）も同じ条件で eligible になる。

- インライン `<script>` 本体を持つ `self-driving-clock` / `script-runtime` の断片（project 内の
  相対パス classic script を本文として取り込んだ `<script src>` を含む）。
- `data-akari-3d-scene` を持たない素の `<canvas>`（inline script で 1 回描くもの、およびスクリプトの
  無い静止 canvas）。宣言型 3D は従来の three 経路のまま。
- 上記に `animation-timing` / `advanced-css` / 奥行きでない `css-3d-transform` /
  `embedded-context-same-origin` が同居する断片。

次は `dom-isolated` にしない（従来の分類のまま fail-closed）。

- `<script src>` を持つ断片のうち、`inline-fragment-scripts.mjs` の `inlineFragmentScripts` が
  本文へ取り込めないもの。同関数は `<script src="…">` のうち、project root 内に実在する
  相対パス（`lib/x.js` / `./x.js` / `../x.js`）で、`type` が無いか `text/javascript` の
  classic script だけを本文に置き換える（`type="text/javascript"` と `defer` / `async` は捨て、
  それ以外の属性は残す。本文の `</script` は `<\/script` にエスケープする）。取り込むのは
  8 MiB 以下で、`realpath` が project root の外へ出る symlink は含めない。`http(s)://`・`//`・
  `file:///`・`data:`・`type="module"`・root 外・不在・8 MiB 超は**置換せずそのまま残す**ので、
  `scriptInventory` の `hasSource` が立ち、従来どおり `degraded` になる。
  判定（`render-cut` の `collectRenderInputs`）と描画（`page-builder` の `loadAndBuildGpuPage`）は、
  `embedFragmentAssets` の直後に同じ関数・同じ `projectRoot` / `htmlPath` / `overlayId` で適用する。
  OSR とプレビューが共有する `renderOverlaySheet`（`render-cut/src/rasterize.mjs`）も同じ関数を通す。
  OSR の static server は `/media/` と字幕フォントしか配らず、project 相対の script を返さないため、
  ここで取り込まないと OSR / プレビューだけ script が 404 になる。
  よって「判定した HTML」と「描いた HTML」は一致する。取り込み実績は receipt の
  `gpu.domLayer.isolated.inlinedScripts: { count, bytes }` に残す。
- `video` / `audio`、`css-3d-backface-hidden`、奥行き transform、`object` / `embed` / `src` 付き iframe、
  外部 URL、宣言型 3D、`data-akari-3d-anchor` 付き断片。
- `script-runtime` / `self-driving-clock` が文字列として現れるだけで、実行されるインライン script を
  持たない断片（コメント・JSON 宣言・CSS の content など）。

描き方（`packages/gpu-export/src/page-runtime.js` の `DomLayerRuntime` と
`packages/gpu-export/src/virtual-clock.js`）:

1. `scene-content` の中に `<iframe>` を 1 つ作る。`width` / `height` は断片のフレーム（出力サイズ）に
   合わせ、`border:0; background:transparent; allowtransparency` とし、`sandbox` は付けない
   （同一オリジンで `contentWindow` を触る）。`srcdoc` は「仮想時計の script → 外側の状態（`:root`）→
   リセット CSS → 断片 HTML」の順。断片の `<style>` は後ろに来るので、同じ詳細度なら断片側が勝つ
   （OSR の container と同じ「外側が先」の順序）。
2. 仮想時計は iframe の window の `requestAnimationFrame` / `setTimeout` / `setInterval` /
   `performance.now` / `Date.now` / `new Date()` を、断片のどの script よりも先に差し替える。
   `window.__akariClock = { seek(ms), now(), stats() }` を公開する。`seek` は現在時刻から 1/fps 刻みで
   単調に進み、各刻みで「期限の来たタイマー（同時刻は登録順）→ rAF コールバック(timestamp = now)」を
   発火する。同じ時刻の再 seek は rAF を再発火させる（書き出しはコマ順に 1 回ずつ進める）。
3. `seek` の巻き戻しは **no-op**。小さい t は `stats().rewinds` に数え、現在時刻を進めない。
   ページ側はその増分を警告として receipt の `warnings` に残す。
4. mount の完了条件に `iframe.onload` と `contentDocument.fonts.ready` を含める。コマごとの
   `captureRun` は、既存の `getAnimations` の pause / currentTime より前に、活性な
   `dom-isolated` entry だけ `seek((seconds - entry.start) * 1000)` を呼ぶ。entry の区間外は seek しない。
   settle は既存の policy の前に `contentDocument.body.getBoundingClientRect()` を 1 回読んで
   iframe 内の layout を確定させ、最後に `drawElementImage(root)` で container ごと写す。
5. **決定論の責任分界**: 時計（rAF / タイマー / `Date` / `performance.now`）は製品が持つ。
   乱数は断片の責任で、`Math.random` は差し替えない（seed を自前で持つ）。CSS アニメーション /
   transition / WAAPI は iframe の中も含めて製品がコマ時刻で固定する（親と同じ規則）。iframe の
   `contentDocument.getAnimations()` を、親の `container.getAnimations({ subtree: true })` と同じ
   `pause()` + `currentTime = max(0, seconds - entry.start) * 1000` で毎コマ止める。親の
   `getAnimations` は iframe の document を覗かないため、この 1 手を省くと `dom-isolated` の
   CSS アニメーションだけが壁時計で走り、同じコマでも直前の撮影内容で絵が変わる。
6. receipt は `gpu.domLayer.isolated = { count, seeks, rewinds, errors[], animation }` を足す。
   `errors` は仮想時計が握った例外の先頭 5 件。`count` は隔離した断片数、`seeks` は呼んだ回数。
   `animation` は固定の診断で、最後に固定した iframe 内 animation の
   `{ overlayId, count, playState, currentTimeMs, localMs }`（無ければ `null`）。
   `playState: "paused"` と `currentTimeMs === localMs` が固定の証拠になる。
7. **断片から見える外側の状態は OSR の container と同じものにする**（2026-11-20 追記）。
   `dom-isolated` の断片は `container` の子孫ではないので、`container` に置いた値は届かない。
   分岐点の OSR（`render-cut/src/rasterize.mjs` の `renderOverlayNode`）が
   `div.akari-overlay-container` の `style` 属性へ書く集合だけを写す。
   - カスタムプロパティ: `overlay.vars`（= `source.vars`）と `--x` / `--y` / `--scale` /
     `--scale-x` / `--scale-y` / `--rotate`。`srcdoc` の先頭の `<style>`
     （`:root{…}`）に、container に載せたのと同じ値で置く。値からは `;` `{` `}` を落とし、
     `</` は `<\/` に退避して style 要素を閉じさせない。カスタムプロパティ名は
     `--[A-Za-z0-9_-]+` だけを通す（`:root` を乗っ取る宣言を入れない）。
   - 外側の `transform` / `opacity` / `clip-path` は **container 側だけ**に効かせる
     （`:root` へ写さない。写すと二重に掛かる）。`--x` などの値は断片が読めるだけで、
     位置決めは container の `transform` が持つ（OSR と同じ）。
   - `data-no-timeline` を iframe の文書要素に、`data-akari-active` をコマごとに同じ文書要素へ
     写す。断片の規約 `[data-akari-active] .x, [data-no-timeline] .x { animation: … }` は
     OSR のシートでは `#stage`（`data-no-timeline`）と container（`data-akari-active`）が
     祖先に居ることで成立するため、iframe でも同じ 2 つを祖先に置く。
   - `data-akari-params` / `data-akari-keyframes` / `data-akari-item-motion` / `data-start` /
     `data-duration` は **断片のスクリプトが読む口ではない**（OSR はシート自身の後処理
     （`rasterize.mjs` の text slot と `__akariSyncAnimations`）が container から読むだけ。
     GPU は同じ情報を `config.edit.overlays` から読む）。よって iframe へは写さない。
     `params` は従来どおりホスト側の `applyTextSlotParams` が断片 HTML へ適用してから `srcdoc` に入れる。

パリティの測定: 製品 OSR は断片の自走時計を仮想化しない（`render-cut/src/rasterize.mjs` は CSS
アニメーションだけを seek する）。GPU と OSR を同じ時刻で比べるときは、同じ断片 HTML の先頭に
「OSR のときだけ仮想時計を入れ、`__akariSyncAnimations(seconds)` で `(seconds - start)` を seek する」
fixture 側のシムを置き、ホスト（シート自身）の rAF / タイマー / `performance.now` は実物へ委譲する。
2026-10-21 の実測は全 270 コマを同じ順で進めた lossless PNG 同士で、既存 4 つの自走時計の矩形 MAD は
最大 0.000202、iframe 内に CSS アニメーションを持つ `clock-css-mix` は最大 0.055793（閾値 0.1。
差は動く箱の輪郭の subpixel AA で、2 走の mp4 は全コマ画素一致だった）。
2026-11-20 の実測（Electron 39.8.7・640×360・30 コマ・5 コマを比較）は、`source.vars` の
`--accent` / `--size` を持つ断片で色差 0・一辺の差 0px、矩形 MAD はスウォッチ 0 / ゲート 0.1524、
全画面 0.037。`[data-akari-active]` ゲート付きの断片は箱の左端が全コマで一致した。
証跡は `packages/gpu-export/evidence/2026-11-20-isolated-vars/`（修正前は一辺 80px・色 `#ff0000`・
全画面 MAD 26.80）。

既定（フラグなし）では、上の 3 条件を満たす断片も `dom-isolated` にしない。分岐点と同じ
degraded になり、部品ベイクの候補になる（ただし部品ベイク自体も 2026-12-17 から既定無効で、
フラグ無しの `--engine auto` は全体 OSR に落ちる。§14）。`AKARI_GPU_PART_BAKE=1` のときの
実測（2026-11-21・当時はベイクが既定。Electron 39.8.7・640×360・30 コマ・5 コマを比較）は、
3 条件を 1 つにした断片（インライン script + `source.vars` + `:root` 既定値 + `box-sizing` 省略の
padding + `animation: … var(--ease-smooth)`）を `--engine auto` が焼き（receipt の
`provenance.bake` に 3 件・`domLayer.isolated.count: 0`）、OSR と色差 0・寸法差 0px・
アニメーション途中のマーカー重心差 0px（矩形 MAD 最大 0.1541）で一致した。証跡は同ディレクトリ §6
（`runs-optin.json`・`compare-optin-default.json`）。

フラグ有効時の既知の差（2026-11-21・直さない。iframe の中で OSR の描画環境を作り直すのは後の票）:

- **B1**: 断片自身の `:root` 既定値が `source.vars` に勝つ。`:root` へのツマミ注入が断片の
  `<style>` より先に来るため、同じ詳細度では断片側が勝つ（OSR は container のインライン style
  なのでツマミが勝つ）。
- **B2**: `box-sizing` の既定が無い。`srcdoc` のリセット CSS に `* { box-sizing: border-box }` が
  無いので、`width: 60px; padding: 10px` は 80px になる（OSR は border-box で 60px）。
- **B3**: モーション語彙（`--ease-*` / `--anim-duration-*`）が無い。`motion-vocab.css` を iframe へ
  供給しないので、`animation: … var(--ease-smooth)` の宣言が無効になる。

実測（同 evidence §6.3）は 1 つの断片で B1 = 色差 255、B2 = 外寸 10px、B3 = マーカー 46.25px
（22 コマ目）。フラグ有効時の R1（ツマミが auto と osr で一致）は別途緑である。

次の条件は fail-closed のまま `degraded` とし、receipt に overlay id、理由、検出条件を全件残す。

- `srcdoc` を持たない `iframe`、`object`、`embed` の埋め込み context。
- `requestAnimationFrame`、`setTimeout`、`setInterval`、`Date.now`、`performance.now` で自走する時計、
  または JSON 以外の script を持つが、inline script 本体を持たない（`src` 付き等）断片。
- `video`、`audio`、canvas/宣言型 3D 以外の runtime、および JSON 以外の script。
  インライン script・素の canvas を含む断片は、既定では `dom-isolated` を分類しないため
  分岐点（`567dbf132`）と同じ degraded（部品ベイクの候補。実際に焼くには §14 の
  `AKARI_GPU_PART_BAKE=1` も要る）になる。`AKARI_GPU_DOM_ISOLATED=1`
  のときだけ、§9.1 の条件を満たすものが `dom-isolated` になる。
  ただし **`item-keyframes` を持つ断片は script の有無より先に `dom` へ分類される**
  （2026-11-21 追記・Astra 5 回目 B1 の非 blocker）。`packages/gpu-export/src/eligibility.mjs` は
  `threeScene` でなく conditions に `item-keyframes` があれば、ランタイム分類より前に `dom` を
  返す。アイテムの keyframes / motion はホスト側が適用するので DOM 層で描ける。この優先順は
  分岐点 `567dbf132` から変わっていない。したがって「JSON 以外の script を持つ断片はすべて
  焼く」ではない（焼き対象の例外は §14.1 にも書く）。
- `file:///` の絶対 URL と `http(s)://` の外部 resource。project 相対の font/image/background は
  `embedFragmentAssets` が `data:` に取り込むため external にしない。`background(-image)` の `url(` 走査は
  宣言の区切り（`;` `}`）に加えて引用符とタグ境界（`"` `'` `<` `>`）で止め、`url(#id)` の同一文書内フラグメント参照は
  外部扱いしない（2026-08-31・issue #33。それまでは末尾に `;` の無いインライン style から後続 SVG の
  `fill="url(#id)"` まで走査が届いて誤検出していた）。
- `drawElementImage` が利用できない実行環境、または device pixel ratio が 1 でない環境。
- 宣言型 3D が composite 経路の入口条件（`three-or-canvas-runtime` / `animation-timing` /
  `css-3d-transform` / `advanced-css`）を満たさない場合は `three-sampled-condition:<条件名を , 連結>` とし、
  curve 解析の失敗理由を流用しない。CSS 3D 幾何は composite 経路で断片全体を転写するため適格とする。
- root〜Three canvas の祖先チェーン上の `filter` / `clip-path` / `mask(-image)` / `backdrop-filter` /
  `mix-blend-mode` に対する `three-sampled-chain-css:<プロパティ>` は、canvas だけを合成する方式 A（sampled）専用の
  ガードとして走査側に保持する。方式 B（composite）はチェーン内外とも断片全体を転写するため `advanced-css` を通す。
- composite 候補に `@property` がある場合は `three-composite-property` とする。overlay sheet の WAAPI clone と
  DOM 層の素の CSS animation でカスタムプロパティ補間が割れる可能性があるため、実測までは fail-closed とする。
- `transform-style: preserve-3d` を宣言する要素の要素の子に、Three canvas への祖先チェーン上の要素と
  チェーン外の Z を持つ変形を宣言した要素が同居する場合は `three-composite-preserve-3d-siblings` とする。
  静的に判定できない場合も同じ理由で degraded へ倒す（2026-09-04 実測: 外接矩形 MAD 5.0082。
  OSR は z 深度で、GPU は DOM 順で重ねるため）。

settle は mount 時に一度だけ決める。`canvas.requestPaint` がある Chromium では rAF 2 回の後に
`requestPaint()` と `paint` event（上限 250 ms）を待つ。API がない Chromium では computed style、
bounding rect、host height を同期読みして layout を確定し、直ちに転写する。採用 policy、API probe、
DOM 層の固定・待機・転写・upload の p50/p95 は receipt の `gpu.domLayer` に記録する。

`--verify-frames` では各 DOM ラン左上の 8×8 sentinel を frame number から決定論的に着色し、転写後
texture の左上 4×4 が期待 RGB の ±8 に一致するかを毎コマ検査する。CSS `mod()` の自己検査に失敗した
環境では JS channel 指定へ切り替え、その mode も記録する。pixel read は
`src/verify-readback.js` に隔離した検証経路だけに許可し、製品経路の読み戻しゼロ契約は変えない。

DOM 層の OSR decode 比較は、animation 開始時刻を含む代表 5 時刻で、(1) overlay 外接矩形内 MAD 1.0 以下、
または (2) 構造一致（全画面 MAD 0.2 以下、かつ片側にだけ現れる画素の合計が外接矩形面積の 0.5% 以下）の
いずれかを要求する。0.5% はアンチエイリアスの差が面積でなく周長に比例して増えることに基づく
（実測: 二段 preserve-3d の構造一致例は片側 193〜273 px = 外接矩形の 0.136〜0.161% で、
外接矩形の周長の約 17%。面が丸ごと出現する不合格例は片側 207,679 px で 3 桁離れている）。
外接矩形の面積が 1,000 px 未満へ退化した時刻（例: 全面が真横を向いて消える瞬間）は (1) を使わず
全画面 MAD 0.2 以下だけで判定する。`gpu.domLayer.preserve3dOrderConflicts` が非空の overlay は
この比較の対象外とし、**警告が出ていること自体**を合格条件とする（下記の既知の限界を承知で通すため）。
sentinel は全要求 frame 一致を必須とする。既知の限界は karaoke の word texture、
`dom-isolated` の外にある自走時計、3D scene の DOM 入場 animation、OSR/legacy に残る `@property` animation の時刻不整合に加え、
`preserve-3d` の子孫が交差すると遮蔽順が DOM 順になることである。検出器は Z 順との矛盾を警告し、receipt の
`gpu.domLayer.preserve3dOrderConflicts` に残す。`backface-visibility: hidden` は転写されないため degraded とする。

決定論には長尺時の既知の限界がある。短い書き出し（実測 450 / 678 / 900 コマ）は 2 走の全コマ SHA と
MP4 SHA が一致した。一方、大きな文字を持つ DOM overlay を多数含む長い書き出し（実測 5400 コマ）では、
1 つの overlay 区間に閉じた 180 コマ前後で文字の縁のアンチエイリアスが走ごとに変わり、全コマ SHA 一致が
確率的に崩れた（MAD 0.0001〜0.0003、差分画素 11〜41 個）。sentinel は全走一致しており 1 コマ遅れではない。
ラスタライズ関連の起動フラグでは解消しなかった。

**検収裁定（2026-08-29・司令塔）**: DOM 層を含む書き出しの HW 決定論 gate は「2 走の全コマ SHA 一致」ではなく
**「全コマの per-frame MAD ≤ 0.001 かつ sentinel 全一致」を一致とみなす**。上記の文字縁アンチエイリアス差（最大 0.0003）は
この範囲内であり不可視・1 コマ遅れでもないため受け入れる。DOM 層を含まない書き出し（エンジン層・静的スプライト・
語単位字幕のみ）は従来どおり SHA 一致を要求する。

（2026-08-28 v1 時点の記述）字幕 cue はページ起動時に 1 枚ずつ SVG へ焼いており、30 cue の焼き込みが
900 コマの書き出しに約 47 秒（約 52 ms/コマ相当）を上乗せした。字幕を含む短い書き出しでは GPU 出口が
OSR より遅く、同じ題材から字幕を外した実測は GPU 19.2 ms/コマ、OSR 40.9 ms/コマだった。

2026-08-29 の #120f で、土台以外のスプライトを種別ごとのインスタンス描画へまとめた。karaoke の
`drawArrays` は字幕の本数によらず 1 コマ 2 回で一定となり、3 cue 同時と字幕なしの追加 GPU 時間は
+23.4 ms/コマから +1.65 ms/コマへ縮小した。毎コマの字幕描画費用という限界は解消し、実素材
`akari-video-pv`（5,999 コマ）では GPU / OSR 7.2〜8.2 倍へ到達した。

（2026-08-29 #120f 時点の記述）残る字幕差は毎コマの合成費用ではなく、cue 採寸と SVG ラスタの起動費用である。実素材 PV の字幕ありは
150.7 秒（25.1 ms/コマ）、字幕なし対照は 88.0 秒（14.7 ms/コマ）で 1.71 倍だった。30 cue の
`akari-project/dynamic` では字幕ラスタが約 47 秒から 9.95 秒へ短縮したが、30 秒級の短い題材では
起動費用の比率が大きく、GPU / OSR は 1.07〜1.14 倍にとどまる。

2026-08-30 の #120h では、実素材 `akari-video-pv`（5,999 コマ・44 cue・88 band / 6 batch）の
receipt `gpu.captionStartup` をラッパーが 5 走実測した。#120f 時点で約 63 秒だった字幕の起動費用
（SVG ラスタ 20.5〜21.3 秒 + cue 採寸 88 variant）は、`captionStartup.totalMs` 2.75〜5.01 秒と
`captionRasterTotalMs` 5.90〜7.34 秒、合計 **8.7〜12.3 秒**になった。代表する 1 走の内訳は、
フォントの base64 符号化 0.66 秒（符号化後 13.6 MB・走に 1 回だけ）、cue 採寸 1.54 秒
（88 stable call / 176 pass / 264 variant・うちフォント待ち 0.75 秒・レイアウト 0.073 秒）、
SVG ラスタ 5.90 秒（SVG 組み立て 0.046 秒、data URL 割り当て 0.52 秒、decode 2.80 秒、
中間 sheet への描画 1.72 秒、band の blit 0.11 秒、テクスチャ登録 0.004 秒）である。

frame loop 中の `stages.captionRasterBatch` は **0 回**で、6 バッチすべてが書き出し開始前に焼き終わる。
frame loop の `stages.captions` は p50 0 ms / p95 0.1 ms である。採寸の使い回しは cue の内容
（出力寸法・CSS 変数・cue の HTML・unit index・CSS 変種列）が完全に一致したときだけ効く。PV の
44 cue は本文がすべて異なるため `reusedStableCalls` は 0 で、88 stable call は 88 distinct key の
ままである。同じ本文を共有する 3 cue の fixture では、6 stable call のうち 4 が使い回され、
distinct key は 2 へ落ちる。採寸が 32 回で収束しない unit は、その unit だけ sprite へ降格し、
receipt の `gpu.captions[].mode = "sprite"` と warning に出して書き出しは完走する（fail-closed にしない）。

速度の絶対値は 2026-08-30 の測定では取れていない。1 分 load < 20 の静かな窓を 40 分 × 3 回待っても
来ず、観測した最小 load は 52 だった。PV は load 77〜421 の下で 250.6〜687.4 秒、同じ高負荷下の
字幕なし対照は 220.4〜785.4 秒で、字幕ありとの差は走ごとの 3 倍以上の load 変動に埋もれ、対照より
速い走もあった。したがって、静かな窓での「PV ≤ 110 秒」「dynamic ≥ 2×（OSR 比）」は未検証である。
参考値として、高負荷下の `akari-project/dynamic` は GPU 71.1〜80.7 秒 / OSR 93.6〜97.8 秒
（1.2〜1.3 倍）で、#120f 時点の 1.07〜1.14 倍からは改善している。RSS の上限は 531〜914 MB
（1 GB 以内）、`--trap-readback` の読み戻しは 0 だった。

## 10. v3 — 宣言型 3D の登場表現

v3 は、宣言型 Three.js scene の HTML 部分にある CSS animation / transition / `@property` を GPU 経路で
扱う。Three.js 自体は従来どおり engine clock の local seconds を
`threeRuntime.render(container, t)` へ直接渡し、scene 内部の animation、動画 texture、ready 判定は
変更しない。登場表現を従来の文法へ解析できる場合は理由 `three-scene-entrance-curve`、解析できない場合は
計算済みスタイルを実測する理由 `three-scene-entrance-sampled` とする。解析不能だけを理由に fail-closed
にはしない。CSS animation のない宣言型 3D は他の条件を持たない場合は理由 `three-scene-canvas-direct` のままとし、`advanced-css` や CSS 3D 幾何を伴う場合は composite 経路（`three-scene-sampled-composite`）で断片全体を転写する。

curve モードは従来どおり、対になった `[data-akari-active] .root, [data-no-timeline] .root` selector、
1 本・2 endpoint の keyframe、既知の timing、非負 delay、iteration 1、normal direction、`both` または
`forwards` fill、opacity と 2D translate / scale だけを解析する。overlay の `vars` と
`transform.x / y / scale` を解決し、manifest の `entrance` に絶対値を置く。

```json
{
  "durationSec": 1.1,
  "delaySec": 0.05,
  "timing": { "x1": 0.16, "y1": 1, "x2": 0.3, "y2": 1 },
  "fill": "both",
  "from": { "opacity": 0, "tx": -380, "ty": 140, "sx": 0.817, "sy": 0.817 },
  "to": { "opacity": 1, "tx": 0, "ty": 0, "sx": 0.95, "sy": 0.95 }
}
```

毎コマの意味論は次式を正本とする。delay 前は from、終了後は to とし、opacity / tx / ty / sx / sy の
すべてへ同じ eased progress を線形補間で適用する。

```text
local    = seconds - overlay.start
progress = clamp((local - delaySec) / durationSec, 0, 1)
eased    = timing == linear ? progress : cubicBezierAt(progress, x1, y1, x2, y2)
value    = from + (to - from) * eased
```

`cubicBezierAt` は frame-engine の既存 export を使用する。実素材 3 種を Chrome headless の
`getComputedStyle` と delay 前・登場中 3 点・終了後の 5 時刻で突き合わせた実測差は、translate 最大
0.00043 px、scale 最大 0.000001、opacity 0 だった。検収閾値は translate 0.5 px 以下、opacity 0.005
以下、3D 登場区間の GPU / OSR 外接矩形内 MAD 1.0 以下とする。

sampled モードは overlay sheet が生成した paused WAAPI clone を使い、毎コマ、OSR と同じ合成時刻
`seconds * 1000` を `currentTime` に設定する。`data-akari-active` を更新した後、overlay container から
Three canvas までの各要素について計算済み opacity と transform を読み、transform-origin を含む 2D 行列を
上から順に累積する。opacity は積を clamp する。サンプリングは engine clock の時刻だけの関数であり、
壁時計や rAF の進行へ依存しない。

`@property` を使う断片も `degraded` にはせず sampled として扱う。ただし書き出し用 sheet の WAAPI clone
変換は登録済みカスタムプロパティの keyframe を引き継がないため、そのプロパティ自体は GPU / OSR の
どちらでも補間されず初期値のまま描かれる。同じ keyframe に直接宣言した opacity / transform は補間され、
両エンジンの結果も一致するためパリティは保たれる。カスタムプロパティ補間は sheet 側の別課題である。

累積行列が軸平行な translate / scale だけなら 3D canvas を従来の texture のまま使い、中心基準の
sprite draw state へ変換する。回転またはせん断を含む一般 2D affine は、出力寸法の中間 canvas へ
`setTransform(a,b,c,d,e,f)` で描いてから恒等 draw state で合成する。perspective、実 Z 成分、その他の
3D 行列は方式 A では扱わず、方式 B の断片全体転写へ回す。

sampled 方式 A の入口条件は `three-or-canvas-runtime` / `animation-timing` の 2 つで、対象は断片 root から
Three canvas までの祖先チェーン（両端を含む）である。このチェーン上の任意の要素にある
animation / transition は累積行列へ含める。Three canvas の CSS ボックスが出力全面と一致しない場合は、軸平行な
行列でも中間 canvas 経路を使い、元の位置と寸法を保つ。

方式 B（composite）は、方式 A で祖先チェーン内だけと証明できない断片、CSS 3D 幾何、または
`advanced-css` を持つ断片を理由 `three-scene-sampled-composite` で処理する。Three.js は overlay sheet で従来どおり
描画し、その Three canvas を DOM 層コピー側の同じ canvas 要素へ毎コマ `drawImage` で中継する。その後、paused WAAPI を
合成時刻へ seek して断片 root 全体を `drawElementImage` する。DOM 層コピー側の `[data-akari-3d-fallback]` は
`hidden` と `display:none !important` で隠す。断片内は canvas を含む DOM 順と z-index がそのまま効き、断片間は従来どおり
track z、宣言 index の順で合成する。これにより祖先チェーン上の 3D 行列と、チェーン内外の `advanced-css` も転写される。

CSS 3D の判定は DOM 層と同じ 3 群を使う。`backface-visibility:hidden` と深度 transform の組み合わせだけは
`css-3d-backface-hidden` で degraded を維持する。`transform-style:preserve-3d` の交差は composite として通し、
検出した場合は stderr と receipt の `preserve3dOrderConflicts` へ警告を残す。それ以外の CSS 3D は通す。
ただし `preserve-3d` 空間で兄弟同士（3D canvas と兄弟要素など）が z 深度で並び替わる断片は、GPU が DOM 順で描くため
OSR と絵が変わる（2026-09-04 実測: 外接矩形 MAD 5.0082、OSR では z>0 の兄弟だけが canvas の前）。この型は
`three-composite-preserve-3d-siblings` で fail-closed にし、警告なしで絵が変わる断片を通さない。DOM 層の
`preserve3dOrderConflicts` 検出器を兄弟対まで広げれば再解禁できる（次ラウンド候補）。親子対は従来どおり、
検出器の警告を receipt に残して通す（実測パリティ 0.6374）。
composite 候補の `@property` は、overlay sheet と DOM 層で補間結果が割れる可能性があるため
`three-composite-property` で fail-closed とする。方式 A の `three-sampled-chain-css:<プロパティ>` ガードは残すが、
方式 B ではチェーン内外とも断片全体を描くため `advanced-css` を通す。その他の入口外条件は
`three-sampled-condition:<条件名>` とし、curve 解析の失敗理由を流用しない。

manifest の各 3D sprite は `entranceMode: "curve" | "sampled" | "composite" | "none"` を持つ。run payload と receipt の
`gpu.three.overlays[].entrance.mode` は `curve` / `sampled` / `composite` を記録し、`gpu.three.sampling` は sampled
フレームの `count`、`p50`、`p95` ミリ秒を記録する。composite がある場合は `gpu.three.composite` に overlay 数、
DOM 要素数、canvas 中継費用と DOM 層費用の p50/p95 を記録する。

## 11. v2 の cut 音声中間物（2026-08-29 追記）

GPU 経路の映像は `edit.sources` をページ側で直接読み、`cut.mp4` の映像を使用しない。そのため
cut 段は `cut-audio.mp4`、尺延長が必要な場合は続けて `cut-audio-tail-padded.mp4` を生成し、
音声ストリームだけを最終 mux へ渡す。両コマンドは `-vn` とし、映像のデコード・フィルタ・
エンコードを行わない。音声の trim、速度、freeze 無音、transition、gap、AAC 48 kHz の意味論は
従来の映像込み cut / tail-pad と同じである。legacy 経路は従来どおり映像込み中間物を使用する。
音声入力は cut ごとに入力側シーク（`-ss` / `-t`）し、cut 頭 0.5 s の先読みガード（AAC の overlap-add 用）を設け、cut 段の費用を素材長に依存させない。

## 12. 採寸不安定の根治・実行時フォールバック・生フレーム dump（2026-08-30 追記）

### 字幕の文字送り（2026-10-06 追記）

`text_style.animation` の `typewriter` は書記素ごとの span を時刻に合わせて表示する。GPU は同じ HTML の各書記素を採寸し、共通の等分遅延に従ってテクスチャの文字領域を描く。文字以外の板は別のラスタ帯で維持する。push 4 方向と wipe 2 方向は板の正規化クリップ矩形、swing は板の上辺中央を支点にした回転で合成する。glitch は共通 CSS レシピの 0/30/60/100% の移動と単一クリップ矩形を再現する。このレシピには複数スライスや色ずれはない。`stroke_inner`、`fill_gradient`、`extrude` は、共通の字幕 HTML/CSS を板へラスタライズする既存経路で描く。

`typewriter` と `fill_gradient` を組み合わせ、明示的な `fill` がない字幕は引き続き非対応とする。基準側の書き出しが文字を表示しないのに GPU 側は表示するため、見た目の一致を確認できない。適格判定は `caption-typewriter-gradient-osr-empty` を返す。基準側の描画を修正する契約ができるまで GPU 対象には含めない。

### 12.1 事実（2026-08-30・capture-v2-engine レーンの実測と司令塔のコード確認）

- 内部 fieldtest 案件（11 秒・1080p・字幕 **3 cue・`words[]` 無し・style 無指定**・HTML オーバーレイ 2・LUT）で、
  §2.1 の採寸が **32 回で収束せず `caption-measure-unstable` で fail-closed** する。`6da9a353` 以前の main でも同じ地点で落ちる既存不良。
  いちばん単純な字幕でも起こるため、原因は karaoke / pop の語矩形ではなく採寸の土台にある可能性が高い（未特定）
- `render-cut.mjs` は `exportWithGpu` の**実行時失敗を捕捉しない**。`engine_fallback` が発火するのは launcher tier 3（Electron 不在）だけで、
  page runtime が fail-closed すると書き出し全体が失敗する。`--engine auto` は事前の適格判定で gpu を選ぶが、採寸の収束は実行時にしか
  分からないため、適格判定では弾けない
- `akari capture --engine auto` は書き出しと同じ関数でエンジンを解決する（capture 契約 §9.2）ので、同じ案件で同じ地点で落ちる。
  `--engine osr` 明示なら通る
- gpu 書き出しには、エンコーダへ渡す直前のフレームを取り出す機構が無い（読み戻しゼロの設計 §4）。osr には `--dump-frames`
  （`raw/frame-N.bgra`）があり、capture 契約 §9.3 の可逆比較は osr でだけ成立している

### 12.2 要求 A — 採寸不安定の原因特定と決定論化

- 収束しなかった試行について、**どの cue のどの値がどれだけ揺れたか**（variant / token / rect の差分）を run.json と receipt に残す
  （現状は attempts の count / p50 / max だけ）。原因は推測で決めず、この差分と再現案件で特定する
- 特定した原因に対して決定論化の手を入れる。**許容差・平均・丸めで揺らぎを隠さない**（§2.1 の原則は不変）。
  候補は実測で選ぶ: レイアウト確定の待ち方（`getBoundingClientRect` 1 回で足りているか・rAF / フォント metrics の遅延）、
  root の挿入位置・サイズの固定、DPR / zoom の固定、など
- 根治できた範囲と、できなかった条件（あれば）を契約に追記できる形で報告する

### 12.3 要求 B — 実行時フォールバック（必須）

- `--engine auto` で gpu の page runtime が **閉じた集合の理由コード**（v0 は `caption-measure-unstable` のみ）で fail-closed したとき、
  render-cut は **osr で再実行**し、`provenance.engine_fallback = { from: "gpu", reason: "<reasonCode>" }` と gpu 側の失敗 run.json への
  参照を receipt に残す。中間物は捨てて osr を最初から回す（部分再利用しない）
- 明示 `--engine gpu` は従来どおり fail-closed（理由を表示して exit ≠ 0）。フォールバックは `auto` だけ
- `akari capture --engine auto` も同じ関数・同じ理由コード集合でフォールバックし、`capture.json.engine.fallback` に記録する
- フォールバック対象外の失敗（デコード不可・フレーム処理開始後の Electron クラッシュ等）は従来どおり失敗を返す。
- Linux に限り、WebCodecs の `prefer-hardware` で H.264 の設定が非対応だった場合は `h264-encoder-unsupported` を記録する。
  DOM 層の有無にかかわらず `--engine auto` は OSR へ切り替える。フレーム capture は PNG のため、このエンコーダを使わない。
- Linux の画面モードが headless に決まる場合、`render-cut --engine auto` は GPU の起動と部品ベイクを省き、
  最初からソフトウェア描画の OSR を選ぶ。lint は `linux-headless` を選択理由に示し、GPU の部品診断とベイク候補も返す（OSR 契約 §11.9）。
- Linux で GPU の Electron の終了を最初のフレーム処理前にシグナルとして受け取ったら、stderr が空でも
  `render-cut --engine auto` は `linux-gpu-startup-signal` で OSR に切り替える。vGPU のエラーは vGPU 契約 §6 に従って伝播する。
  headless で画面または GPU の初期化失敗を検出した場合は `linux-headless-gpu-startup-failed` を優先する。
  画面ありで GPU の初期化失敗を検出し、シグナル情報を受け取らなかった場合は `linux-gpu-startup-failed` を使う。
  レンダラーが初期化とエンコーダ準備を終え、
  最初のフレームを処理する直前に開始を通知する。この起動時の切り替えは render-cut に適用する。capture は共有の理由コード集合に従う。

### 12.4 要求 C — gpu 書き出しの生フレーム dump（検証専用）

- `--dump-frames <n,...>` を gpu 書き出しに追加。エンコーダへ渡す直前の `finalCanvas` を読み戻して `raw/frame-N.rgba`（8bit・行順は
  osr の dump と同じ規約で明記）に書く。osr の `--dump-frames` と引数・出力先の形を揃える
- **フラグ無しの製品経路は読み戻しゼロを維持**（`assert-zero-readback` の静的監査と `--trap-readback` の両方が引き続き通ること）。
  dump は `--verify-frames` と同じ検証専用の枠に置く
- capture 契約 §9.3 の可逆比較を gpu でも成立させる: `capture --engine gpu -t N` の PNG ≡ `--dump-frames N` の raw（MAD 0）

### 12.5 受け入れ

- fieldtest 案件（複製）で `render-cut --engine auto` が**完走**する。根治できていれば gpu で、できていなければ osr へのフォールバックで。
  receipt にどちらだったかと理由が残る。`capture --engine auto -t 0 3 6` も同様に完走
- 収束しなかった試行の差分ログが run.json / receipt に出る（フィクスチャで再現できなければ、揺らぎを注入したユニットテストで形を固定）
- `--dump-frames` で取った raw と `capture --engine gpu` の PNG が bit 一致（MAD 0・3 フレーム）
- フォールバックが発火しない既存フィクスチャの mp4 SHA は不変。`assert-zero-readback` PASS・`--trap-readback` 完走
- 明示 `--engine gpu` の fail-closed 挙動と exit code は不変（テストで固定）

### 12.6 実装レーンの実測による追記（2026-08-30・検収後）

- **原因（確定）**: `captions.mjs` の `.akari-caption__plate` に付く entrance fade（`akari-caption-fade 180ms ease-out`・
  `translateY(0.18em → 0)` = 既定 38 px で 6.84 px）を、ラスタ側は `settleCss` で停止していたが**採寸 root には当てていなかった**
  （`CAPTION_WORD_FREEZE_CSS` が止めるのは語単位の 6 セレクタのみ）。採寸は生きている transform を任意時点でサンプルしていたため、
  `ease-out` 終端の 0〜0.5 px の残差が毎回違い、許容差ゼロの連続 2 回一致が 32 回でも成立しなかった。#120c r0 の「語矩形 y が
  最大 1.71 px 揺れる」も同じ現象。差分ログの実測: 31 対すべて不一致・揺れたフィールドは `plate.y/bottom` `line[0].y/bottom` の 4 つだけ・
  試行 1→2 で −6.33〜−6.43 px（= 0.18em）
- **原則（§2.1 に追加）**: **採寸 root に適用する CSS は、ラスタ band に適用する CSS と同一集合でなければならない**
  （採寸 = ラスタされる幾何、を構成上保証する）。実装は `measureCss = CAPTION_WORD_FREEZE_CSS + settleCss` で採寸・probe・両 variant を揃え、
  静的テスト「caption measurement roots are frozen in the same settled state the raster uses」で固定。許容差・丸め・平均は入れていない
- **根治の実測**: fieldtest 案件で `captionMeasureAttempts = {count 3, p50 2, max 2}`（理論下限）・diffs 0・`captionLayoutMaxDeltaPx` 0・
  gpu 2 走 mp4 SHA 一致。§12.1 の「32 回で収束せず」は正確には**高確率で**（base では確率的に収束することもある）
- **32 回の上限**は据え置く。根治後は 2 回で確定するため上限は実質保険。下げるなら揺らぎが残る条件を別途観測してから
- **`--dump-frames` の形**: 行順は上から下で osr と同規約。チャネル順はエンジンが本来読み戻す形式のまま（gpu = RGBA `raw/frame-N.rgba` /
  osr = BGRA `raw/frame-N.bgra`）で拡張子が表す。`--trap-readback` とは相互排他
- **receipt / provenance のキー**: フォールバック時は `provenance.engine = "osr"`・`engine_fallback = { from: "gpu", reason }`・
  **`provenance.gpu_failure_run`**（gpu 失敗 run.json のプロジェクト相対パス）。capture は `capture.json.engine.fallback` に同じ内容
- **capture の parity ガード**: render-cut がフォールバックした receipt（`provenance.engine = "osr"`）に対し、capture 側の解決が `"gpu"` でも
  `engine_fallback.from` が一致すれば parity として受ける（これが無いと capture がフォールバックに到達する前に落ちる。launcher tier 3 由来の
  既存フォールバックにも同じ穴があり同時に塞いだ）
- 判定は構造化された `error.reasonCode` だけを見る（メッセージ文字列一致では発火しない）

### 12.7 §9（#120h の「降格して完走」）との関係 — 司令塔裁定（2026-08-30・r3 合流時）

- **事実**: #120h（§9 追記）は採寸が収束しない unit を **sprite へ降格して書き出しを完走**させる（語アニメが落ちる・receipt の
  `captionStartup.measure.degradedUnits` に計上）。§12.3 は「`auto` は osr へフォールバック / 明示 `gpu` は fail-closed」を要求する。
  r3 の合流はこれを **「実測由来の不安定 = 降格（§9）/ 故障注入 `AKARI_GPU_CAPTION_MEASURE_FAULT` = `caption-measure-unstable` を伝播
  → `auto` は osr フォールバック・明示 `gpu` は fail-closed（§12.3）」** に分けて両方を残した。注入は「復旧不能な採寸失敗の代役」であり、
  降格経路を撃つスイッチではなくなった
- **裁定（v0）**: この分離を**採る**。根治（§12.6）により実測由来の不安定は理論下限 2 回で収束しており、降格経路は保険。
  降格が起きたときは warning と `degradedUnits` で**黙らずに**記録される（§2.1「揺らぎを隠さない」に反しない）
- **次版の候補（別票 D・小）**: `auto` で `degradedUnits > 0` になった走は「近似で完走」より「osr で正確に完走」を選ぶべきかを裁定し、
  採るなら降格を `FALLBACK_REASONS` 相当（例 `caption-measure-degraded`）として `auto` だけ osr へ回す。明示 `gpu` は降格 + warning のまま。
  降格経路を実機で撃つための注入モード（例: 値の接尾辞で降格を選ぶ）も同票で
- 採寸 settle の実装は #120h の **`.akari-measure-root` にスコープした `measureSettleCss`** に一本化（§12.6 の原則を満たし、ページ全体の
  アニメは止めない）。`contentKey` で再利用される安定結果は `cssVariants` を鍵に含むため必ず settled 状態で測ったもの（実機確認済み）

## 13. 読み戻し出口（2026-10-21 追加）

prores422（`.mov`）と png（連番ディレクトリ）を GPU 経路でも出すための第 2 の出口。既定の出口
（`sink: "webcodecs"` = h264 / hevc mp4）の挙動・性能・バイト列は変えない。

### 13.1 方式

- **sink は 2 値**: `webcodecs`（既定）と `readback`。gpu-export の `exportWithGpu` オプション、
  bin の `--sink readback`、Electron 子プロセスの `--sink readback` で渡す。`readback` のときだけ
  `src/verify-readback.js` を子ページへ読み込む（既存の capture / verify / dump と同じ条件分岐）。
- **codec と sink の対応は render-cut が決める**: prores422 / png で engine が gpu なら
  `sink: "readback"`、h264 / hevc は `webcodecs`。`--engine auto` は eligibility で gpu が選ばれた
  ときだけ readback になる。`--engine osr` は OSR のまま。
- **コマごと**: `sink === "readback"` では WebCodecs encoder を作らない。各コマの `finalCanvas` を
  `verify-readback.js` の既存 `readbackCanvasFrame` で RGBA8（top-down）にし、
  `bridge.writeSinkFrame({ frameNumber, rgba })` で main へ渡す。main の応答を待つことが
  backpressure になる（capture の `writeCaptureFrame` と同じ待ち方）。
- **main 側**（新規 `packages/gpu-export/src/readback-sink.mjs`）:
  - prores422: `-f rawvideo -pixel_format rgba -video_size WxH -framerate fps -i pipe:0` で ffmpeg を
    起こし、`osr-export/src/encode.mjs` の `resolveOsrVideoEncodeArgs` が返す映像引数 + bt709 の
    `COLOR_ARGS` + `-movflags +faststart` で、実行ごとに排他作成した一時ディレクトリ配下の
    `video.mov` を書く。bounded queue と stdin drain は `encode.mjs` の
    `BoundedAsyncQueue` / `writeWithDrain` を再利用する。
  - png: capture 経路と **同じ `encodeRgbaPng`** で同じ一時ディレクトリ配下の
    `frames/frame-%05d.png`（OSR の image2 と同じ **1 始まり**）を書く。ffmpeg の PNG は pHYs チャンクと zlib 実装差で capture の
    PNG とバイト一致しないため、
    受け入れ条件「sink の png が capture の PNG と bit 一致」を満たすには同じエンコーダを使う必要が
    ある。出力サイズが描画サイズと違うときだけ ffmpeg で `scale` した RGBA を stdout から受け、
    同じ `encodeRgbaPng` で書く。
  - webcodecs 経路を含め、中間の video-only ファイル（と連番）は実行ごとに排他作成した一時ディレクトリ
    （出力先の親配下）へ置き、`finally` ではその実行が作った一時ディレクトリだけを削除する。
    一時置き場の削除は再試行し、失敗が続けばパスと原因を警告する。
    出力先の隣の固定名（`${out}.gpu-video.mp4` 等）には書かず、既存の同名ディレクトリやファイルを削除しない。
  - **実行の記録 `run.json` と `--dump-frames` の生フレームは中間物ではなく残る成果物**（2026-12-18 追記）。
    子は一時ディレクトリに書くが、親は成功・失敗・encoder 非対応（`unsupported`）のいずれでも、片付けの前に
    以前と同じ **出力先の隣**（`dirname(out)/run.json`・`dirname(out)/raw/frame-<n>.rgba`）へ `rename` で移す
    （宛先のシンボリックリンクは辿らず名前だけを置き換える。子が書かなかったものは移さず、既存のファイルにも触れない）。
    中身は従来どおり（成功時は子の記録に親の `audio` / `finalVerify` / `timing` を足した最終形 = `.akari/gpu-run.json` と同一）。
    CI（`--out <dir>/composite.mp4` のあと `<dir>/run.json` を読む）と利用者はこの置き場に依存する。
    起動前に `run.json` と指定された生フレームを出力として検査し、編集ファイルや宣言済み素材と
    重なるときは中止する。既存の通常ファイルの `run.json` を更新できるのは、書き込み可能で過去の
    GPU / OSR 実行記録の形式に合うときに限る。シンボリックリンクの `run.json` はリンク先に書かず、
    入力と重ならない場合にリンク自体を置き換える。生フレームは実ディレクトリ内の書き込み可能な
    通常ファイルだけを更新できる。実際に生成された記録と生フレームは移動前にも検査する。
    osr-export の PNG・MP4・MOV 出力も同じ規則で `run.json` と `raw/` を出力先の隣に残す。
    `.akari/gpu-run-failed.json` の保存に失敗しても、元の書き出しエラーを返し、出力先の隣への記録の移動を試みる。
- **後処理**（`osr-export` と同じ作法）: prores422 は `muxSourceAudio(..., "prores422")` で
  `pcm_s16le` 48 kHz を mux し、`verifyFinalVideoWithDecode`（`normalizeCodecVerification` が
  `prores` を照合）。png は出力先の検査（`render-cut` と同じ規則。宣言済み入力・プロジェクト root・
  `edit.json` のあるディレクトリ・シンボリックリンクを拒否し、印の無い非空ディレクトリを拒否する）を
  通してから、印 `.akari-render-receipt.json` を書いたディレクトリを `out` に rename し、
  `exportPcmAudio` で `audio.wav` を書いて `verifyPngSequence`。以後の render-cut の audio-mix stage は engine に依らず従来どおり。
  render-cut は自身の実行専用一時ディレクトリを `out` に渡すため、この検査で二重に拒否しない。

- **overlay-only も同じ出口**（2026-10-22 追加）: cuts を持たない（`sources: []`）プロジェクトでも、
  render-cut の `buildOverlayOnlyGpuArguments` は通常経路と同じ `buildGpuOutputArguments` を共有して
  `--codec` / `--sink` を子へ渡す（h264 / hevc の引数列は不変）。

### 13.2 排他と既定経路

- `--trap-readback` と `sink: readback` は相互排他（`exportWithGpu` / Electron 引数 / 子 runtime の
  3 か所で拒否）。readback sink は capture とも併用しない。
- `scripts/assert-zero-readback.mjs` の除外は `verify-readback.js` の 1 ファイルのまま。readback
  sink 自身は画素を読まない（main は受け取った RGBA を ffmpeg / PNG へ書くだけ）。
- Electron main の codec 制限は `sink: readback` のときだけ prores422 / png を受ける。

### 13.3 receipt

`provenance.sink`（`webcodecs` | `readback` | `null`）と、readback のときだけ `gpu.sink`
（`frames` / `readbackMs` / `pipeMs` / `encodeMs` / `workers` / `backpressureWaits` / `bytes`）を
記録する（§7）。`encodeMs` は png 符号化そのものの統計、`workers` は実際に使ったプール数
（main 同期符号化と prores422 は `workers: 0`・`encodeMs` は null の 3 つ組）。

### 13.4 限界

- **HDR / 10 bit ソースの保持は対象外**。ffmpeg 側で `yuv422p10le` へ格上げするが、入力は 8 bit
  RGBA（`readbackCanvasFrame`）なので 10 bit の情報は増えない。BT.709 limited を明示する。
- **Windows** は `prores_videotoolbox` が無いため `encode-preset.mjs` の既存フォールバック
  （`prores_ks`）に任せる。
- png の連番は **1 始まり**（`frame-00001.png`）で、OSR の ffmpeg image2 と同じ並び。capture 経路の
  `frame-<n>.png`（0 始まり・検証専用）とは別の名前空間。
- readback は各コマを GPU → CPU へ読むため、既定経路より遅い。性能値は evidence に残す。

### 13.5 png の符号化は worker プール（2026-10-22 追加・Station 7-c）

- png の読み戻し経路（同サイズ / scale ありの両方）は、capture 経路と**同じ `encodeRgbaPng`** を
  `worker_threads` のプール（新規 `src/png-encode-pool.mjs`）で走らせる。**符号化器は変えない**ので
  出力 PNG は main で符号化した場合と byte 一致し、capture 経路との bit 一致（§13.1）も保たれる。
  prores422 経路はプールを使わない。
- worker 数は既定 `min(os.availableParallelism() - 1, 4)`・最低 1。main は `frameNumber` 付きで投入し、
  **書き込みは完成順ではなく `frameNumber` 順**。in-flight 上限は「プール数 + `queueDepth`」で、
  `BoundedAsyncQueue` と同じ背圧。`finish()` は全コマを drain してから統計を返す。
- **`AKARI_PNG_ENCODE_WORKERS=0`** でプールを使わず従来どおり main で同期符号化する（CI の
  SwiftShader 等の退避。既定では使わない）。`1`〜`4` で worker 数を明示できる（上限は並列度 - 1）。
- worker が落ちた場合はその書き出しを失敗させる（黙って main に落とさない）。理由はエラーに載る。
- receipt の `gpu.sink` に `encodeMs`（p50/p95/max）と `workers` を足す（§13.3）。
- 実測と byte / SHA 一致の証拠は `packages/gpu-export/evidence/2026-10-22-png-encode-workers/`。

## 14. 不適格部品のベイク（2026-10-21 追加・Station 5 / 2026-12-17 既定無効）

**既定では無効**（2026-12-17 オーナー裁定）。環境変数 `AKARI_GPU_PART_BAKE=1` を明示したときだけ、
`--engine auto|gpu` で eligibility が `degraded` を返しても、**ベイクできる部品だけ**を OSR で
アルファ付き動画に焼き、実行時 edit で `kind: "baked"` レイヤーへ差し替えて GPU 書き出しを続行する。
フラグ無しでは候補を空にし、`--engine auto` は beta.5（`9404c4c15`）と同じく全体 OSR に落ちる。
`--engine gpu` を明示したときは beta.5 と同じく、描けない部品の理由を並べて拒否する
（`assertGpuEligibility`）。

既定無効の理由: Astra 6.3 の再レビュー（NO-GO）で、部品ベイクが元の全体 OSR と違う絵・
違う時間になる経路が続けて見つかった（B4 の一部・B5 の一部・B10・B11・B12）。dom-isolated（§9.1）と
同じ扱い（既定無効・`AKARI_GPU_PART_BAKE=1` で有効）にする。既知の差は §14.1 末尾。

判定の入口は `packages/render-cut/src/part-bake-select.mjs` の `selectBakeCandidates` 1 か所。
`AKARI_GPU_PART_BAKE === "1"` のとき以外は候補を空にし、理由コード `part-bake-disabled` を返す。
書き出し前の予告（`packages/render-cut/src/export-gate.mjs`・`packages/edit-lint`）も同じ関数を
通すので、予告のエンジンと実行のエンジンは一致する。

全体 OSR に落ちる理由は「フラグ無効（`AKARI_GPU_PART_BAKE !== "1"`）」「外部 URL を含む部品」
「OSR launcher が無い」「焼きに失敗した」のときだけ。
`eligibility.mjs` の条件表は変えない（選別は render-cut 側の集合で行う）。

### 14.1 対象の選別

- **既定では焼かない**（2026-12-17 追記）。`AKARI_GPU_PART_BAKE=1` のときだけ
  `selectBakeCandidates` が候補を返す。フラグが `1` でなければ候補を空にし、理由コード
  `part-bake-disabled` と、degraded の overlay を `excluded`（同じ理由）として返す。
  `--engine auto` の予告と実行はともに全体 OSR に落ちる。理由コードは `export-gate` / `edit-lint` の
  予告の `blocked`、`provenance.bake_skipped`、警告、進捗に残る。
- `collectRenderInputs` → `evaluateGpuEligibility` の直後・`resolveEngineChoice` の前に、
  `engineRequested ∈ {gpu, auto}` かつ `eligible === false` のときだけ試す。
- `degraded` のうち `kind === "overlay"` かつ conditions に
  `absolute-external-url` / `font-face-external-resource` / `image-external-resource` /
  `background-image-external-resource` を**含まない**ものを焼く。`unsupported` が 1 つでもある、
  外部 URL 系を含む、overlay 以外の degraded がある、のいずれかなら従来どおり全体 OSR。
- `css-3d-transform` の**静的な**変形は degraded にならない（DOM 層で描く・§9）。焼き対象になるのは
  **動く** depth transform と `css-3d-backface-hidden` などの条件で degraded になった部品だけ
  （実測: 11 部品の fixture で css3d-backface / video-part の 2 件。2026-10-22 の Station 2-b で
  css3d-static / css3d-nested は DOM 層へ移り、4 件から 2 件になった）。
- `capabilities.video === true` の版では、project 相対の src を持ち `muted` の `<video>` を
  DOM 層で描くため **video は焼かない**（§15.3）。`video: false` / 未知の版は従来どおり
  `media-element` で degraded = ベイク。実測: 39.8.7 は bake 2 件（css3d-backface / video-part）で
  mp4 SHA が Station 5-d と一致し、45.0.0 の能力キャッシュ warm では bake 1 件
  （css3d-backface）で video-part は DOM 層（`evidence/2026-10-22-dom-video-seek/`）。
  この fixture の video-part は OSR の video 合成経路との色差で矩形 MAD 9.99（帯の位置は
  capture の 10 コマすべて一致）になり、色を含む MAD ≤ 0.5 は満たさない（同 FINDINGS §5–§6）。
- `css-3d-backface-hidden` の**作者側の回避**: 表と裏を別要素にし（裏は `rotateY(180deg)`）、
  `backface-visibility` を使わず、回転が 90 度を越える時点で表 `visibility: hidden` / 裏
  `visible` に切り替える。lab 実測（2026-10-22・1080p30・0〜180 度の 13 コマ）では、この書き方の
  GPU DOM 層と OSR の矩形 MAD が最大 0.2088（裏が透けたコマ 0）で一致した。`visibility` は
  「どちらかの端点が visible なら区間は visible」に補間されるため、hidden 区間を 90 度の直前まで
  維持するか `steps(1, end)` で離散化する。**この 8 条を満たせば焼かれない**（§9 の `dom`・
  `flipCard`）。1 つでも外れれば従来どおり degraded として焼く（A の `backface-visibility` は不変）。
  判定は `packages/gpu-export/src/flip-card.mjs` の `detectFlipCard` が行い、`edit-lint` の予告も
  B の形なら「gpu（ベイク 1 件: A）」のようにベイク対象から外れる（2026-10-22・Station 2-c）。
- **`item-keyframes` を持つ断片は焼き対象にならない**（2026-11-21 追記・Astra 5 回目）。
  Eligibility が script の有無より先に `dom` へ分類するため（§9.1 の例外）、degraded に
  ならない。スクリプト入りというだけで焼かれるわけではない。
- `--plan-only` は焼けないので対象外。`AKARI_FORCE_GPU=1` の強制経路でも焼かない。
- **有効な `output.look`（LUT）とベイク対象が共存するときは焼かない**（2026-12-17 追記・B3）。
  `lut` が非空文字列かつ実効 `intensity > 0` のとき、焼いた部品へ最終 LUT が掛かるため
  `--engine auto` は全体 OSR へ退避する。選別は残りの候補を除外理由 `bake-lut-conflict` として返し、
  `provenance.bake_skipped`・警告・進捗・`export-gate` / `edit-lint` の予告にも同じ理由コードを残す。
  `intensity: 0` は LUT が掛からないため従来どおりベイク対象になる。
- **トラック直下の item だけを焼く**（2026-11-20 追記・合流前レビュー r2）。グループ
  （`source.kind: "group"`）の子と HTML 部品袋の子（`parentId` を持つ射影レコードを含む）は
  対象外。焼いて `telop` に置き換えると、GPU 側の投影（`internal-render.mjs` は子孫の
  media 以外を落とす）にも OSR 側の展開（`overlay-runtime/src/parts.mjs` は telop を拾わない）
  にも載らず、完成映像から黙って消えるため。除外は選別で行い、`nested-in-group` /
  `nested-in-parts-bag` を receipt と進捗に残して全体 OSR へ退避する。グループ内のベイク
  （親の時刻・変形・不透明度・クリップ窓込み）は将来の課題（§14.5）。
- **配列で前にあって時間が重なる HTML overlay がある断片は焼かない**（同じ追記・N1b）。
  OSR は overlay 配列順に描くので前にあるものは背面。焼いた断片は GPU では canvas（media
  平面）へ移り、残った HTML overlay はすべてその上に載る。前にある HTML と重なる断片を
  焼くと、全体 OSR では前面だった断片が背面へ回って兄弟順が逆転する。選別は `overlay-order`
  として除外し、全体 OSR へ退避する。
- **外部 URL は作者の操作で取り込んでから解消する**（2026-10-22 追加・Station 10）。書き出し・
  lint・プレビューがネットへ出ない方針は変えない。代わりに、作者が明示に実行する
  `akari tools localize-external <project> [--apply]` が、断片の `http(s):` / `//` の参照を
  `assets/external/<host>/<path>` へ取り込み、参照を project 内の相対パスへ書き換える（元の URL は
  コメントに `https:\/\/…` の形で残す。生の `https://` は残さない — `hasAbsoluteExternalUrl` は
  コメントを外さないため、残すと取り込み後も `absolute-external-url` のままになる）。既定は
  一覧だけの dry-run で、`--apply` のときだけ取得する（https のみ（`--allow-http` で http も）、
  1 件 25 MB、合計 200 MB、同一ホストへのリダイレクトのみ、`text/html` は取り込まない、取得物は
  実行しない）。`assets/external/INDEX.json` の台帳には `url` / `path` / `sha256` / `bytes` /
  `content_type` / `fetched_at` / `license: "unknown"` / `origin: "external-url"` を残す。台帳の
  `license` が不明な間は edit-lint が `assets.external-license-unknown`（warning。配布・出品の門では
  error）を出し続ける。取り込み後は該当部品が再び適格になり、`engine: gpu` の予告に戻る。
- **書き換えはプロジェクト側のファイルだけを置き換える**（2026-12-17 追加）。取り込んだ HTML / CSS の
  書き換えは同じディレクトリの新しい一時ファイルへ書いて `rename` する。テンプレート取り込みが作る
  ハードリンクを通じて、テンプレート原本や別プロジェクトのファイルを書き換えない。
- **保存先の衝突は大文字小文字を畳んだキーで判定し、新規書き込みは排他的にする**（2026-12-17 追加）。
  `assets/external/` の未登録ファイルと台帳の path は大文字小文字を区別しない FS でも衝突とみなし、
  別名（sha256 先頭 8 桁付き）を割り当てる。新規の取得物は `flag: "wx"` で保存し、`EEXIST` なら
  上書きせず別名へ割り当て直す。既存台帳の更新も別素材との path 衝突を確認し、未登録ファイルを
  上書きしない。さらに台帳の SHA-256 と実体が一致しない既存ファイルは所有していると見なさず、
  新規取得と同じ排他的な別名割り当て（`wx`・`EEXIST` で別名）にする（大文字小文字だけ異なる
  未登録ファイルやハードリンク共有元も上書きしない・2026-12-17 追記）。

フラグ有効時の既知の差（2026-12-17・Astra 6.3 r2 の再レビューで確認。直さない）:

- **B4**: glass 部品のベイクキャッシュキー生成で、断片の基準パスが失われる
  （`declaredFragmentPath` が v2 の `tracks[]` を持つ edit の `overlays` を探すため `null` になる）。
  `extractRuntimeAssetReferences` が既定の `fragment.html` を使うので、プロジェクト直下に
  同名ファイルがあると `overlays/` 側の backdrop を差し替えても古い MOV が再利用され得る
  （直下に無ければ正常なヒットも失う）。
- **B10**: 焼いた HTML 部品は `baked` レイヤーになり合成面の境界が消えるため、上段の全画面
  フィルターレイヤー（`filter.type: "invert"`・LUT・彩度変更など）が部品の色まで変える。
  全体 OSR では HTML が合成面の境界となり、上段フィルターは別の透明な合成面に分かれる。
- **B11**: 焼いた MOV は開始前の透明区間を含めて `at: 0` の `telop` に置き換わるため、下段の部品と
  時間が重なる上段 media の cut が `layers` へ移り、`playbackSecondsAt` を通らず `freeze` /
  `transition` の投影が変わる（freeze が失われる）。ベイク前後で既存 media の投影先が
  変わる場合は全体 OSR へ退避するのが望ましいが、本票では未対応。
- **B12**: ベイクキャッシュの読み込み（台帳 JSON・MOV）は `lstat()` でシンボリックリンクや通常
  ファイル以外を排除せず、プロジェクト外へのリンク先を読む。
- **B3 の LUT 退避**: 有効な `output.look` とベイク対象が共存するときは焼かず、理由コード
  `bake-lut-conflict` で全体 OSR へ退避する（§3 末尾・§14.1。恒久策は別途）。

### 14.2 焼き器（osr-export の bake モード）

- `exportWithOsr({ bake: { overlayId, alpha: true }, editPath })` / CLI `--bake-overlay <id>`。
  `editPath` は render-cut が書く**派生 edit**（下記）で、必ず子プロセスへ `--edit` で渡す。
- そのモードだけ BrowserWindow を `transparent: true` / `backgroundColor: "#00000000"` にし、
  OSR ページの `html, body` / `#akari-stage` を透明にする。既定の OSR 出力は 1 バイトも変えない。
- ページに載せるのは指定 overlay 1 つだけ。engine canvas は置かず（透明ページに黒を描かない）、
  字幕・他 overlay・cuts は載せない。`page-runtime.js` は engine canvas が無いとき合成器を作らず
  `renderAt` を no-op にする。
- **stamp 行は残す**。コマの新鮮さを通常の OSR と同じ stamp 検証で確かめるためで、encode 直前に
  `stripStampRow` で 1 行落とすので出力は `width × height` の透明 mov。stamp を切ると overlay の
  開始コマで前の paint を掴み、同じ入力の 2 回で mov が一致しない（実測: frame 60 の 156,496 画素）。
- 符号化は bgra パイプのまま `prores_ks -profile:v 4 -pix_fmt yuva444p10le -vendor apl0`（mov）。
  `encode-preset.mjs` は変えない。出力は `<temp>/bake/<stem>-<sha256(id) の先頭 8 桁>.mov`・音声なし。
  `<stem>` は ID を NFKC 正規化し、文字・数字・`._-` 以外を `-` に畳み、先頭と末尾の `-` を
  落としたもの（空なら `overlay`）。**正規化前の ID** の短い hash を必ず付ける（2026-11-21 追記）。
  `panel` / `-panel`、`card 1` / `card-1`、半角 `ｶｰﾄﾞ` / `カード` のように正規化後に同じ stem に
  なる別 ID でも、保存先が衝突して後から焼いた MOV が先の MOV を上書きしないため。
  派生 edit も同じ stem を使う（`<temp>/bake/bake-<stem>-<hash>-edit.json`）。派生先の色 /
  mask（`<stem>-<hash>.color.mp4` / `<stem>-<hash>.mask.mp4`）は MOV の basename から導かれ、
  内容アドレスキャッシュのファイル名（`<key>.mov` / `<key>.json`）は元 ID を含むキーの
  sha256 なので、いずれも衝突しない（`bakeCacheKey` の構成は変えない）。
- **アルファは乗算前（straight）で書く**（2026-11-21 追記）。Electron の capture bitmap
  （`NativeImage.toBitmap()`）は Chromium の **乗算済み** BGRA で、ProRes 4444 の alpha は
  **乗算前**（unassociated）。GPU 側の合成は色 mp4 に mask を 1 回だけ掛ける
  （`packages/frame-engine/src/compositor/webgl2.ts` の layer fragment の
  `mix(dst, src, mask * opacity)`）。乗算済みのまま書くと alpha が二重に掛かり、半透明の画素が
  全体 OSR より暗くなる（実測: 不透明度 0.75 の `#00ff00` が OSR 191 / 焼いた部品 143）。
  bake モードだけ `unpremultiplyBgraInPlace`（`packages/osr-export/src/premultiplied.mjs`）で
  `round(v * 255 / a)` により乗算前へ戻してから符号化する。alpha 255 の画素は 1 バイトも
  変えない。8bit の量子化により復元誤差は `255 / (2a)` 以下（a = 0.25 で 2、0.5 / 0.75 で 1）。
  既定の OSR 出力（不透明）は 1 バイトも変えない。実測と段ごとの表は
  `packages/render-cut/evidence/2026-11-21-bake-alpha-parity/`。
- 出口検証 `verifyBakedAlphaVideo` は `codec_name = prores` / profile 4 / アルファ付き 4:4:4
  10–12 bit（`yuva444p10le|yuva444p12le`）/ コマ数 / 寸法 / 尺を見る。ffmpeg 8 の 4444 デコーダは
  仕様どおり 12-bit を返すため、符号化引数の 10le とデコーダの 12le の両方を受ける。

### 14.3 派生 edit と実行時 edit

- 派生 edit（`buildBakeDerivedEdit`）: v2・`sources: []`・visual トラック 1 本・対象 item 1 つ。
  item の `at` は**元の開始位置のまま**、`duration` は窓のコマ数。`opacity` / `blend` はレイヤー
  側で当てるので外す。`output` から `background` / `look` を外す。
  - 0 秒に詰めない理由: `<video>` の `currentTime` や自走時計は composition 秒を絶対時刻として
    読む。詰めると OSR と 1 秒ずれる（実測: video-part の矩形 MAD 10 前後）。
  - 焼くコマ数は `start + window`。開始前の区間は透明（overlay は元の窓の外では非表示）。
- 実行時 edit（`buildBakedRuntimeEdit`）: 元 item を**元のトラック・兄弟位置のまま**、
  `{ kind: "telop", preset: "part-bake", baked: <mov の project 相対パス> }` の item へ置き換える
  （2026-11-19 改訂。末尾のトラックへ移すと、全体 OSR の積み順である tracks の配列順 →
  同一トラック内の兄弟順と変わり、上の段の字幕・HTML・映像を焼いた断片が覆う）。
  v2 のグループ子は `items`（旧形は `children`）も辿る。
  baked レイヤーは `t: 0`・`duration: start + window`・`z` は元の段・`opacity` / `blend` は元の
  宣言のまま。開始前はアルファ 0 なので他レイヤーを隠さない。
  - v2 の `TelopSourceV2.baked` は既存の `internal-render.mjs` の `kind: "baked"` 経路に載る。
  - `prepareAlphaLayers` が色 + マスクに分ける既存の matte 合成を使う（GPU 側に新しい入力型は
    作らない）。
  - 色の取り込み後は `normalizedEdit` ではなく差し替え後の `renderEdit` を土台にする
    （2026-11-19 改訂。GPU 子プロセスが読む `part-bake-edit.json` と receipt を一致させる）。
- 実行時 edit で eligibility を**再評価**し、`eligible === true` を確認してから engine を決める。
  GPU 子プロセスも同じ edit を読むので再判定が一致する。
- 失敗したら焼けた分も捨てて全体 OSR に落とし、`provenance.bake_failures` と警告に理由を残す。
- **ベイク部品のアルファ取り込み失敗は書き出しの失敗**（2026-12-17 追記・B5）。GPU ページ構築は
  `prepareAlphaLayers` の結果を検査し、`kind: "baked"`（`telop.baked` 由来のレイヤー）の取り込み
  失敗があれば `baked-alpha-intake-failed` で例外にする（部品が欠けたページを成功として書かない）。
  `--engine gpu` は書き出し失敗、`--engine auto` は既存の退避機構に乗せて元の edit の全体 OSR で
  やり直す。ベイク由来でない通常の透明素材の取り込み失敗は従来どおり警告のうえそのレイヤーだけ外す。
- 同じ入力の焼き結果は project 内の内容アドレスキャッシュから引く（§14.6）。進捗 stage は
  `bake`（`prepare` の前）。

### 14.4 receipt

- `provenance.bake = [{ overlayId, reason, conditions, src, sha256, bytes, frames, ms, osrLauncherTier, cache, cacheKey }]`
  （`frames` は**部品の窓**のコマ数。開始前の透明区間は含めない）。`provenance.engine = "gpu"`。
  `cache` は `"hit" | "miss" | "off"`、`cacheKey` はキーの先頭 16 桁（off でキーを作れないときは null）。
  ヒットの `ms` は「引いて検証した時間」で、焼き時間ではない。
- `gpu.eligibility` は再評価後、`gpu.eligibilityBeforeBake` に元の entries。
- `declaredInputs` / `inputSnapshot` に role `bake:<overlayId>` で mov の SHA-256 を足す
  （`render-inputs.mjs` の role 語彙）。ヒットでもミスでも「レンダが消費した実体」として残す。
- 焼きに失敗したときは `provenance.bake_failures`（`overlayId` / `reason`）。
- 選別で外した断片は `provenance.bake_skipped = [{ overlayId, reason, parentId?, blockedBy? }]`
  （`reason` は `nested-in-group` / `nested-in-parts-bag` / `overlay-order` / `bake-lut-conflict` /
  `part-bake-disabled`）。焼きは行わず全体 OSR で出す（2026-11-20 追記・2026-12-17 更新）。

### 14.5 限界

- **グループ / 部品袋の子は焼かない**（2026-11-20 追記）。焼くには親の時刻・変形・不透明度・
  クリップ窓を子へ反映したうえで、実行時 edit では元グループのトラック直下へ絶対時刻で
  展開する必要がある。今回は全体 OSR へ退避する（§14.1）。

- **取り込み時の色**: 書き出しではタグなし H.264（`color_range` が `tv` と分かるものだけ）を
  `.akari/cache/media` のタグ付きサイドカー（`-c copy`・再圧縮なし）へ差し替える。HEVC / ProRes /
  10bit H.264 は差し替えず元素材のまま渡す（分岐点と同じ）。元ファイルは不変
  （preview-parity §2.12）。
- **全画面サイズ**で焼く（部品の矩形に切り詰める最適化は後続）。1080p の 8–11 秒で 15–27 MB /
  1 部品、所要 17–23 秒（本機実測）を、2 走目以降はキャッシュヒットで数百 ms に短縮する（§14.6）。
- **mtime キャッシュは無い**。`prepareAlphaLayers` の既存分だけ。
- **外部 URL を含む部品は対象外**（ネットワークを引かない方針のまま。従来どおり全体 OSR）。
  作者が `akari tools localize-external --apply` で取り込めば対象外ではなくなる（§14.1）。
- **断片内の音声は捨てる**（bake mov は音声なし）。
- 焼いた部品の比較は、透明ページのテキスト AA と matte の色 mp4 の色差で、縁・文字の画素に床が
  残る。2026-10-22（Station 5-c）に 13 コマの内訳を測り、床の正体を **色 mp4 の yuv420p 色差
  サブサンプリング**と確定した。実測（11 部品・1920×1080 / 30fps）:
  - AA（O→B: ProRes 4444 をそのまま復号して OSR の O に合成）は **0.0136（backface）/
    0.0206（nested）**で、床ではない。
  - 色差 + 符号化（B→C: 現行の色 mp4 yuv420p + mask）は **1.5593 / 1.5322**。色だけ可逆
    yuv420p にすると 1.5551 / 1.5157 なので、符号化（CRF 6）の寄与は 0.004 / 0.016 だけ。
  - 色 mp4 を **yuv444p（High 4:4:4 Predictive）**にすると B→C は **0.8780 / 0.8502**、
    合成器（C→G）は **0.0235 / 0.0160**。O→G は **1.1976 → 0.9061**（backface）、
    **1.5229 → 0.8772**（nested）で契約の 1.0 を満たす。css3d-static 0.9181 → 0.7510、
    video-part 0.9317 → 0.4091。焼かない 9 部品は最大 0.0012 のまま。
  - 5-c 時点では残る 0.88 を「YUV の 1 LSB 往復 + mask の CRF 6」と推定した。5-d の再測で
    **mask は既に full-range**（`mask-format.mjs` の `MASK_FORMAT = "gray-h264-fullrange"` /
    `-color_range pc` で ffprobe は `yuvj420p` / `pc`）かつ CRF 6 の alpha 誤差は 0.002 程度、
    可逆化の利得は合成で 0.0001 以下と分かった。床の主因は **色 mp4 の 8-bit YUV 4:4:4 往復**
    （暗い平坦色が 1–2 LSB 動く）で、mask ではない。
  - 2 倍解像度の yuv420p は、色差は消えるがリサンプリングで 1.91 / 1.88 に悪化するため不採用。
- 2026-10-22（Station 5-d）の mask 内訳（13 コマの矩形 MAD 最大・4 部品・1920×1080 / 30fps）。
  C444 = 現行（色 yuv444p CRF6 + mask full-range CRF6）、C′ = mask を可逆 yuv420p **limited**、
  C″ = mask を gray/full-range CRF6（= 現行と同一）、C‴ = mask 可逆 + full-range、
  C⁗ = 色 yuv444p CRF0 + mask 可逆 + full-range。mask の bytes は full-range CRF6 / CRF0。

  | 部品 | B→C444 | B→C′ | B→C″ | B→C‴ | B→C⁗ | mask alpha MAD (CRF6 / CRF0) | mask bytes |
  |---|---:|---:|---:|---:|---:|---:|---:|
  | css3d-backface | 0.8769 | 0.8771 | 0.8769 | 0.8768 | 0.8172 | 0.0023 / 0.0004 | 34,449 / 32,330 |
  | css3d-nested | 0.8478 | 0.8481 | 0.8478 | 0.8478 | 0.8449 | 0.0023 / 0.0004 | 34,425 / 32,362 |
  | css3d-static | 0.7242 | 0.7244 | 0.7242 | 0.7242 | 0.7182 | 0.0041 / 0.0004 | 41,589 / 38,412 |
  | video-part | 0.4092 | 0.4092 | 0.4092 | 0.4092 | 0.4306 | 0 / 0 | 32,059 / 31,922 |

  - **mask の可逆化は効かない**（backface 0.8769 → 0.8768、他は変化なし）。full-range は既に
    現行と同じで、limited に落とすと alpha が 16..235 に縮み 0.9988 悪化する（採用しない）。
  - 色だけ可逆 444 にすると backface 0.8172 / nested 0.8450 / static 0.7183 / video 0.4306。
    0.06 程度しか下がらず、**どの組み合わせでも 0.3 に届かない**。0.3 には 10-bit 以上の色か
    RGB 経路が必要で、本契約の所有（mask の符号化）の外。
  - したがって **mask の符号化は変更しない**。現行の full-range CRF6 を維持し、4:2:0 入力の
    出力バイトも不変。`packages/media-bin/test/alpha-intake.test.mjs` に mask の `color_range=pc`
    を固定する検査だけを足した（limited への退行防止）。
  - 2026-10-22 の実測（起点 `0628340cd`）では、Station 2-b で css3d-static / css3d-nested が
    DOM 層へ移ったため焼かれるのは **backface / video-part の 2 件**。矩形 MAD は
    backface **0.9061** / video-part **0.4091**（≤1.0 だが ≤0.3 ではない）、焼かない 9 部品の
    最大は **0.2224**（static 0.1255 / nested 0.2224 は直接描画で ≤0.3）。GPU 2 走の mp4 SHA と
    2 回の bake mov SHA は一致。
- 4444 入力（ベイクの ProRes 4444）のときだけ、`prepareAlphaLayers` の色 mp4 を yuv444p にする
  （`packages/media-bin/src/alpha-intake.mjs` の `colorPixelFormatFor` / `ensureColor`）。
  入力が alpha webm・png 連番などの 4:2:0 のときは従来どおり yuv420p で、出力バイトも変えない。
  `verifyPair` は入力の pix_fmt から期待値（yuv444p / yuv420p）を決める。旧版が書いた 420 の色
  mp4 が新しい mtime で残っていても、4444 入力なら pix_fmt を見て作り直す。
- Electron 39.8.7 の WebCodecs は `avc1.f40028` を **prefer-software で復号できる**
  （prefer-hardware は false。`packages/gpu-export/evidence/2026-10-22-bake-quality-floor/codec-probe.json`）。
  復号フレームは `I444` になり WebGL の `texImage2D` に直接渡せないため、`evaluateFrame` で
  `createImageBitmap` → RGBA の VideoFrame に 1 度だけ変換してから合成器へ渡す。**合成器
  （`webgl2.ts`）の direct-upload 判定・シェーダ・YUV 経路は変えない。**

- **video 素材の色（2026-10-22 追加・Station 0-c）**。同じ 1080p30 のパッチ 8 色を 5 通りに
  符号化し、ffmpeg / OSR の `<video>` / GPU cuts / preview で測った（内部
  `lab/video-color-consistency`）。
  - タグ付き BT.601 / BT.709 limited / BT.709 full は 4 経路でほぼ一致する（vs 正解 RGB の
    平均絶対差 0.13–0.67。preview だけ Chromium 版差で最大 1.29）。
  - **タグなし HD は経路で解釈が違う**。Chromium は BT.601、ffmpeg は BT.709 とみなし、
    OSR / GPU cuts は vs ffmpeg 6.79（最大 24）、preview は 6.04 ずれる。
  - frame-engine の `direct` upload はタグを反映するが、`copyTo`（NV12/I420 →
    `yuv709Unclamped`）は BT.709 limited 固定。BT.601 で 6.9、full-range で 12.0 ずれる。
  - ProRes 422 は `<video>` / WebCodecs が復号できない（ffmpeg のみ）。`sources[]` に置くと
    preview / GPU 書き出しが止まる。
  - OSR の**縮小** `<video>` はタグとは別に合成時の色変換が乗る。6-b の
    `(54,188,248) → (81,195,249)` は 100×280 へ縮小したときに再現し、全画面では再現しない
    （BT.601 の行列差ではない）。
  - 揃え方: **intake で BT.709 limited（yuv420p / `tv`）へ正規化し、必ずタグを付ける
    （タグなしを残さない）。ProRes は H.264 へ。** 合成器の変換はこの票では変えない。

### 14.6 キャッシュ（2026-10-21 追加・Station 5-b）

同じ断片・同じ窓・同じ Electron なら焼き直さない。キャッシュは project の中だけに置き、
キーは入力の内容アドレス（sha256）にする。ヒットとミスの最終 mp4 はバイト一致する
（Station 5 で bake mov が同じ入力なら byte 一致することを実測済み）。

- 置き場: `<projectRoot>/.akari/cache/part-bake/<key>.mov` と `<key>.json`（sidecar
  `{ version: 1, key, overlayId, sha256, bytes, frames, electron, createdAt, lastUsedAt }`）。
  sidecar の version は 1 のまま。`lastUsedAt` が無い v1 は `createdAt` を「最後に使った時刻」に
  使う。**このディレクトリはいつ消してよい**（消しても次回ミスとして焼き直すだけ）。
- キー（`packages/render-cut/src/part-bake-cache.mjs` の `bakeCacheKey`）は次を正規化した JSON の sha256:
  - `BAKE_CACHE_VERSION`（焼き器・派生 edit の作り方を変えたら上げる。現在 3）。
    2 は焼く前の capture bitmap を乗算前へ戻した版（§14.2）。1 で焼いた mov は半透明が暗いので
    使わない（キーが変わるため自動でミスになる）。3 はランタイム宣言の参照（下記）を足した版で、
    2 以前で焼いた mov は背景差し替えで古い絵を当て得るため使わない。
  - 派生 edit（`buildBakeDerivedEdit` の戻り値。overlay の html 参照・transform・vars・keyframes・
    motion・at・duration・output の width / height / fps を含む）
  - `embeddedOverlays` のその overlay の `html`（相対資源の取り込み + `<script src>` の取り込み後）
  - 断片が参照する project 内ファイルの sha256。列挙は `extractFragmentAssetReferences` と
    `scanFragmentCssUrls`、加えて取り込み後に残る `/media/…` と `<script src>` / `<link href>`。
    `data:` / `blob:` / `http(s):` / `//` は対象外（内容は HTML 側の hash に入る）。
  - **ランタイム宣言の参照**（2026-12-17 追記・B4）: `packages/overlay-runtime/runtimes.mjs` の
    `extractRuntimeAssetReferences()` を `render-inputs.mjs` と同じ引数（断片 HTML・断片パス・
    overlay 名）で呼び、glass の `backdrop`、3D の `model` / `terrain.heightmap` / `terrain.texture` /
    `texts[].font` / `environment.map` / `materialOverrides.*.texture` などの実体も sha256 に
    入れる。`path` を project 基準で解決し、無ければ `fallbackPath` を試す。宣言の JSON が不正・
    参照が 1 つでも解決できない・project 外・読めない場合はキーを作らない（fail-safe）。
  - Electron の実行ファイル絶対パス + `readElectronVersion(executable)`
  - `totalFrames` / `startFrames` / `durationFrames` / `fps` / 出力の width / height
- キーに**入れない**: overlay の `opacity` / `blend`（焼かずにレイヤー側で当てる）、project の
  絶対パス、時刻。
- fail-safe: 参照を 1 つでも解決できない・project root の外・読めない、または CSS `url(` が
  閉じていないときはキーを作らない（= ミス扱いで焼き、**保存しない**）。壊れた入力で古い mov を
  当てないため。
- ヒット条件: mov と sidecar が両方あり、sidecar の `sha256` が mov の実 hash と一致し
  （`sha256File`）、`frames` が今回の `totalFrames` と一致すること。どれか欠ければミス
  （壊れた mov は使わない）。
- 保存は焼けた mov を `copyFile` → `rename` の atomic 作法で入れる（sidecar も同じ）。
  `writeBakeCache` は `lastUsedAt = createdAt` を書く。
- ヒットの `src` は `.akari/cache/part-bake/<key>.mov` を project 相対のまま実行時 edit の
  `baked` に使う（temp へコピーしない）。`enumerateBakeRenderInputs` が project 内として束縛する。
  ヒットは sidecar の `lastUsedAt` を atomic に更新する（失敗してもヒットは成立させる）。
- 容量上限と LRU（Station 5-e）: bake 段の最後（全部品の write / hit が済んだ後）に
  `pruneBakeCache({ projectRoot, maxBytes, keep })` を 1 回呼ぶ。ディレクトリ内の `<key>.json` を
  読み、`lastUsedAt ?? createdAt` の古い順に、合計が `maxBytes` 以下になるまで `<key>.mov` /
  `<key>.json` / `<key>.color.mp4` / `<key>.mask.mp4` を消す。`keep`（今回書いた / 今回ヒットした
  key）は消さない。
  - **安全境界（2026-12-17 追記・B1）**: 読み書き・整理の前に `.akari` / `cache` / `part-bake`
    の各祖先を含めて実体（realpath）を検査し、project の外を指すシンボリックリンク・
    ディレクトリでない途中要素・解決できない要素があればキャッシュを無効化する。このとき
    `readBakeCache` / `writeBakeCache` は読まず・書かず、`pruneBakeCache` は整理しない
    （`warning` を返し、bake 段は `cacheWarnings` に警告を残してキャッシュ off として続行する）。
  - **削除対象の限定（同・B1）**: `rm` の対象は、ファイル名が正規の SHA-256 キー（小文字 16 進
    64 桁）+ 既知の接尾辞で、かつ有効な台帳（`<key>.json` がその key を持つ JSON オブジェクト）に
    載るキーのファイルだけ。台帳の無い孤児 mov・壊れた sidecar・キー形式でない名前には触らない
    （`data:` / `blob:` 等の整理や掃除はしない）。
    色・マスクの MP4 に付随する JSON は、アルファ取り込みの版・種類・入力 MOV・出力 MP4 が
    一致し、宣言済み入力として参照されていない場合に集計・削除する。
  合計が上限を超えていても keep だけになったら止める。削除の失敗（EACCES 等）は警告にして
  続行する。`maxBytes: 0` は無制限（何も消さない）。既定は 2 GiB。
- 上限の決め方: `--bake-cache-max <size>`（`2G` / `512M` / `0`。1024 進）> env
  `AKARI_BAKE_CACHE_MAX_BYTES`（バイト数。同上の size 表記も可）> 既定 2 GiB。`--bake-cache off`
  のときは間引かない。receipt は `provenance.bakeCache = { maxBytes, before, after, removed }`
  （`removed` は消したキー数）。
- 進捗: ヒットは `PROGRESS stage=bake overlay=<id> status=cache-hit`（ミスは従来の start / end）。
  間引いたときだけ `PROGRESS stage=bake status=pruned removed=<n> before=<bytes> after=<bytes>`。
- フラグ: `--bake-cache <on|off>`（既定 on）。`off` は読みも書きも間引きもしない。

## 15. 能力プローブと版追従（2026-10-21 追加・Station 6）

`layoutsubtree` は Chrome 155 で `content="drawable"` に改名され、Origin Trial は Chrome 160 まで。
`backface-visibility: hidden` と `<video>` の転写も版依存なので、「API があるか」ではなく
「この版で何が写るか」を画素で測る。測定は製品の Electron 子プロセスが行い、結果は receipt と
eligibility の両方に使う。

### 15.1 プローブ（5 項目・画素判定）

DOM 層を mount する前に、同じ BrowserWindow を 512×512 にして 1 ページだけ描く
（`packages/gpu-export/src/dom-capability-probe.js`）。画素は main プロセスの
`webContents.capturePage()` だけで読み、renderer / 既定経路の読み戻しゼロ（§4）は破らない。
`capturePage` は display の色空間へ変換するため、ページに較正パッチを置き、その実測色を基準色に
許容 24 で判定する（macOS の Display P3 でも同じ判定になる）。

| 項目 | 測り方 | 判定 |
|---|---|---|
| `drawElementImage` | 関数の有無 + 単色 div を `drawElementImage` で 224×224 に描く | 期待色 ≥ 90%（どちらかの属性で） |
| `layoutAttribute` | `layoutsubtree` と `content="drawable"` を別々の canvas に描く | 期待色 ≥ 90% の方を `layoutsubtree` → `drawable` の順で選ぶ。両方駄目なら `null` |
| `backfaceHidden` | 前面 `#dc2626` / 背面 `#16a34a`・両面 `backface-visibility: hidden`・`transform: rotateY(0deg)` のカードを placeholder canvas に描く | front なら true、back / both / neither なら false（許容 24・面積 20%） |
| `video` | 1 コマの白 mp4（`test/fixtures/dom-capability/probe-video.mp4` を data: URL で同梱）を `<video>` で placeholder canvas に描く | 期待色 ≥ 50% |
| `requestPaint` | placeholder canvas の `requestPaint` の有無 | 有無。settle policy 名は `raf2-paint-event` / `sync-layout` |

結果は `gpu.domLayer.capabilities`（§7）。`gpu.electron` は `process.versions.electron`。
`run.gpu.domProbe` には画素の実測値（coverage / face / capture 寸法）を残す（receipt には出さない）。
所要は実測 0.5–0.9 秒（Electron 39.8.7 / 43.1.1 / 45.0.0）。プローブは DOM 層を使うページでだけ
走らせ、既定の mp4 経路の時間・バイト列は変えない。

プローブ自体の待ち（`loadURL` / `capturePage` / 状態読み）には 4 秒の上限を置く。GPU プロセスが
落ちて `capturePage` が永久に返らない版では、その版を「属性なし」= fail-closed にして
`dom-layer-unavailable` で auto を OSR へ落とす（実測: Electron 43.1.1 + `--disable-frame-rate-limit`
で GPU プロセスが exit_code=11、`capturePage` が返らない。§15.4）。

### 15.2 能力キャッシュ（project ごと・実行ファイルごと）

- キー = `sha256(executable の絶対パス + "\n" + Electron の version ファイル内容)`。
  version ファイルが無い launcher（インストール済みアプリ等）は `unknown`。
- 置き場 = `<projectRoot>/.akari/cache/gpu-capabilities/<key>.json`。project の外には書かない。
- `exportWithGpu` の完了時に receipt の capabilities を書く。壊れた JSON・型の違う値は「未知」として
  読まない（従来どおり保守的に判定）。
- `render-cut` は eligibility の前に launcher を解決してキャッシュを読む。**プローブのためだけに
  Electron は起動しない**。
- **キャッシュ保存先の実体検査（2026-12-18 追加・B19）**: `.akari/cache/gpu-capabilities` とその祖先が
  プロジェクト外を指すシンボリックリンク、またはディレクトリでない途中要素なら、読み取り・`mkdir`・
  書き込み・`rename` の前に止め、能力未知として続行する（書き出しは失敗させない）。末端のキャッシュ
  ファイル自体がシンボリックリンクのときも読まない・書かない。検査は実体 root 基準（`realpath`）で
  祖先を `lstat` で辿るので、リンク経由のプロジェクト root でも誤拒否しない。

### 15.3 2 段の挙動

1 回目の書き出しで能力が分かり、2 回目から eligibility が版に追従する（同じ project・同じ
Electron 実行ファイル）。

- 能力で DOM 層の条件を緩和するのは次の 2 つだけ。`runtimes.mjs` の `dom` エントリが
  `conditions.capabilityLayer` として宣言し、`accepts` / `classify` が `ctx.capability` を見る。
  - `capabilities.backfaceHidden === true` のときだけ `css-3d-backface-hidden` を DOM 層の条件と
    して扱い、entry に `capabilityUsed: ["backfaceHidden"]` を残す。
  - `capabilities.video === true` のときだけ `media-element`（project 相対の src を持ち、音を
    使わない = `muted` の `<video>`）を DOM 層の条件として扱い、entry に
    `capabilityUsed: ["video"]` を残す。描き方は §9（コマごとの seek + 提示待ち）。
    外部 URL の `<video>` は `absolute-external-url` が残るので対象外。
- 未知（キャッシュ無し・プローブ失敗）は従来どおり `degraded`。`backfaceHidden: false` /
  `video: false` も `degraded`（= ベイク）。
- 能力は**同じ書き出し手順の中の再判定でも保つ**。部品ベイク後の `reevaluateAfterBake` は
  capabilities を引数で受け取らず、焼いた断片を除いた新しい `overlays` 配列で同じ断片を通す。
  ここで能力を失うと、能力 true の版で焼いていない `<video>` が degraded へ戻り、GPU が OSR へ
  落ちる（実測: 45 の warm 2 走目）。eligibility は断片（id + HTML）ごとに直前に測った能力を
  覚え、明示指定の無い再判定だけに使う（別の断片・別の書き出しへは広げない）。
- 実測（2026-10-21・本機 macOS / Apple M1）では 39.8.7 / 43.1.1 / 45.0.0 のいずれも 0 度で裏面が
  出た（`backfaceHidden: false`）。つまり backface の緩和は発火せず、39.8.7 の 2 走目も
  eligibility は変わらない（`evidence/2026-10-21-dom-capability-probe/FINDINGS.md`）。
  `--engine auto` の backface 部品は Station 5 のベイク対象のまま。
- 実測（2026-10-22・`evidence/2026-10-22-dom-video-seek/`）: 39.8.7 は `video: false` で
  video-part を焼き、mp4 SHA は Station 5-d と一致（bake 2 件・不変）。45.0.0 は
  `video: true` で、能力キャッシュ warm の `--engine auto` は video-part を DOM 層で描き、
  bake は css3d-backface の 1 件だけ。OSR 39 の可逆 PNG を基準にした video-part の矩形 MAD は
  13 コマの最大 9.99 で、内訳は色だけ（OSR の合成経路は (81,195,249)、`drawElementImage` は
  ffmpeg の decode と同じ (54,188,248)。OSR 39 と OSR 45 は同じ値）。帯の位置（= コマが進んで
  いるか）は capture の 10 コマすべて GPU / OSR で一致し、45 の 2 走 mp4 SHA も一致する
  （`compare.json` の `videoDiagnosis` / `acceptance`）。

### 15.4 開発者用マトリクス runner

`node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist> [--electron ...]`。
各版で 3 fixture（`static-dom` / `css-anim-sweep` / `backface-0deg`）を GPU で 1 秒ずつ書き出し、
(1) プローブ結果、(2) 0 度 backface の raw 1 コマの矩形判定、(3) `--verify-frames` の sentinel を
`packages/gpu-export/evidence/2026-10-21-dom-capability-probe/` に残す。0deg の差分 PNG は全面
640×360・100 KB 以下・行ストライド = 幅で読み戻し検査する。

製品の起動スイッチでプローブが成立しない版は、能力だけを測る harness（`--disable-frame-rate-limit`
を外した測定専用起動）で補い、`probeSource: "probe-harness"` と失敗理由を matrix に残す。
実測: Electron 43.1.1（Chromium 150）は `--disable-frame-rate-limit` で GPU プロセスが exit_code=11、
`capturePage` が返らないため、製品経路の DOM 層は fail-closed（auto は OSR）。39.8.7 と 45.0.0 は
製品経路で測れた。

### 15.5 限界

- キャッシュは **project ごと**。project を跨ぐと 1 回目は従来判定に戻る。
- プローブは **Electron 実行ファイル単位**。同じ版でも再インストールでパスが変われば別キー。
- CI の版マトリクスは §16 の `gpu-export-electron-matrix`（参考）で回す。
- `capturePage` は display の色空間を通る。較正パッチで吸収するが、display が無い環境（ヘッドレス）は
  対象外。

## 16. CI（`gpu-export-soft` / Electron 版マトリクス）（2026-10-22 追加・Station 7-b）

`.github/workflows/engine-v2.yml` の `gpu-export-soft`（required）は、Linux ランナーで
Electron 39.8.7 を隔離ディレクトリに展開し、`xvfb-run -a` + `AKARI_GPU_SOFT=1` で GPU 経路の
Electron テストを回す。テストは `AKARI_GPU_SOFT=1` を見て `soft: true` を子へ渡し、製品の
`SOFT_CHROMIUM_SWITCHES`（`--disable-gpu --enable-unsafe-swiftshader --use-angle=swiftshader`）で
SwiftShader 起動にする（CLI は `--soft` / `AKARI_GPU_SOFT=1` が同じ switches を渡す）。
対象は gpu-export の全テスト（`packages/gpu-export` の `ci:required`。Electron を起こす 3 本を含む）、
render-cut の `part-bake` / `part-bake-cache` / `export-gate`、osr-export の `part-bake`、
`assert-zero-readback`。Electron は 1 本ずつ（`--test-concurrency=1`）動かす。
render-cut の GPU 統合 1 本は、SwiftShader にハードウェア H.264 が無く `renderProject` が soft 起動を
子へ渡さないため、`AKARI_GPU_SOFT=1` のときだけ理由つきで skip する（残り 7 本は実行する）。
GPU 経路とベイクは gpu-export の Electron 3 本と osr-export の `part-bake` が soft で担う。

ハード符号化に依存する検査（WebCodecs のハードウェア設定や readback の画素一致など）が SwiftShader で
通らない場合は、環境ではなく **`AKARI_GPU_SOFT=1` のときだけ** 閾値を緩める / skip する最小の分岐を
テスト側に置き、理由をテストのコメントと
`packages/gpu-export/evidence/2026-10-22-gpu-ci-soft/FINDINGS.md` に残す。製品コード
（`packages/*/src/**`）には環境分岐を足さない。

`gpu-export-electron-matrix`（参考・`continue-on-error`）は macOS（Apple silicon）ランナーで
39.8.7 と 45.0.0 の 2 版を 1 版ずつ回し、Station 6 と同じ環境（VideoToolbox の H.264・Metal）で
`packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist>` を実行する。
`drawElementImage` / `layoutAttribute` / `backfaceHidden` / `video` / `requestPaint` を Summary の表に出す。
Station 6 の実測（39.8.7: `layoutsubtree` / backface false / video false、45.0.0: drawable も可 / video true）
と違う項目は警告にする（required にしない）。43.1.1 は製品スイッチ `--disable-frame-rate-limit` で
GPU プロセスが落ちるため入れない（§15.4・`evidence/2026-10-21-dom-capability-probe/FINDINGS.md`）。
