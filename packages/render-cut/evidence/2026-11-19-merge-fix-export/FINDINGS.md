# 2026-11-19 合流前修正の実機確認（書き出し側 E1 / E5）

環境: macOS（arm64）・Node v26.3.0・Electron 39.8.7・ffmpeg 8.1.1。
アプリ（shell）の窓は起こさず、`render-cut` の headless Electron だけで確認した。

## N1（r2）: グループの子の焼き対象断片が完成映像に写る（2026-11-20 追記）

- 目的: 2 回目レビューで一致した blocker（グループ内の部品ベイクで断片が消える）の修正を、
  `--engine auto` の実書き出しと画素で確かめる。対象は `n1-group-child/project/`。
- edit: v2・320x180 / 30fps・2 秒。白い板（`board`）の上のトラックにグループ
  （`card-group`・0.5〜1.5 秒）を置き、その子に backface の裏返しカード（`frag`・赤 `#dc2626` の
  FRONT / 緑の BACK・静的 `rotateY(32deg)`）を置く。子の断片は単体なら
  `css-3d-transform` / `css-3d-backface-hidden` で degraded = 焼き対象。
- 実行: `node packages/render-cut/bin/render-cut.mjs <project> --engine auto --out .akari/out/n1.mp4 --progress`
  → **PASS**（`n1-run.txt`）。
  - `PROGRESS stage=bake overlay=frag status=skipped reason=nested-in-group`
  - `PROGRESS stage=render status=start engine=osr`（焼かずに全体 OSR）
  - `render-cut warning: GPU part bake skipped; keeping whole OSR: frag (nested-in-group; parent card-group)`
  - receipt（`n1-receipt.json`・repo root は `<repo>` に置換）: `provenance.engine = "osr"`、
    `provenance.bake` は無し、`provenance.bake_skipped = [{ overlayId: "frag",
    reason: "nested-in-group", parentId: "card-group" }]`。
- 画素（`n1-pixel-counts.txt`・RGB24 の生フレームを数えた）:
  - 0.2 秒（グループ開始前）: 赤 `#dc2626` 相当 **0** / 57600 画素（`n1-frame-0.2s.png`）。
  - 1.0 秒（グループ表示中）: 赤相当 **12078** / 57600 画素（`n1-frame-1.0s.png`）。
  - つまり、グループの子の断片は焼かれず、完成 mp4 に写っている。
- 対照（`n1-gate-check.mjs` → `n1-gate.txt`・Electron は起こさない）:
  - `nested-in-group`: `engine: osr` / `candidates: []` / `excluded: [{ id: "frag",
    reason: "nested-in-group", parentId: "card-group" }]`
  - `track-top-level`（同じ断片をグループの外・板より前へ）: `engine: gpu` /
    `candidates: ["frag"]`（conditions は `css-3d-transform`, `css-3d-backface-hidden`）。
    断片そのものは焼ける対象で、外した理由が入れ子だけであることを示す。
  - `track-top-level-after-earlier-html`（板を先に描く順）: `engine: osr` /
    `excluded: [{ id: "frag", reason: "overlay-order", blockedBy: "board" }]`。N1b の確認。
- `edit-lint` の予告も同じ project で `engine: osr（理由: overlay frag: css-3d-transform,
  css-3d-backface-hidden）` を返す。edit-lint は `edit.overlays` にトラック直下の html しか
  積まないため、`withNestedHtmlOverlays` が子孫の html 宣言を補ってから eligibility を引く
  （書き出し側の判定と揃える）。
- N1b（同一トラックの兄弟順）: OSR は overlay 配列順（後ろが前面）、GPU の単一バンドは
  engine canvas（`z-index: 0`）の上に overlay iframe（`z-index: 1`）を重ねる。焼いた断片は
  canvas 側の media 平面へ移るため、配列で前（背面）の HTML と時間が重なる断片を焼くと、
  全体 OSR では前面だった断片が背面へ回る。上の対照のとおり**逆転する**ので、選別で
  `overlay-order` として外し、全体 OSR へ退避するよう直した（`part-bake-select.mjs`、
  `test/export-gate.test.mjs` と `test/part-bake.test.mjs` で固定）。焼く断片が配列の先頭
  （全体 OSR でも最背面）なら焼ける。
- `buildBakedRuntimeEdit` は、選別を通り抜けた入れ子 id に対してもトラック直下以外は
  置き換えず layer を足さない（`test/part-bake.test.mjs` の
  「runtime edit leaves a degraded fragment inside a v2 group untouched」）。

## E1: HEVC 10bit + 字幕 1 件を `--engine auto` で書き出す

- 素材: `ffmpeg` の `libx265` で 2 秒・640x360・30fps・`yuv420p10le`・`color_range=tv`
  （`e1-hevc-probe.json`）。
- edit: v2・media cut 1 本（0–2 秒）・`captions` アイテム 1 本（`c1` 0–2 秒）。
- 実行: `render-cut <project> --engine auto --out .akari/out/e1.mp4 --progress`
- 結果: **PASS**。engine は GPU（`e1-render-summary.json`）。
  - `.akari/cache/media/` は作られない（HEVC を color proxy に差し替えていない）。
  - receipt の `inputs` は `source:main = assets/hevc.mp4` のまま。`provenance.proxy_used = false`、
    `provenance.color_intake` は無い（`e1-receipt.json`。repo root は `<repo>` に置換）。
  - つまり分岐点と同じく、元素材から最終書き出しまで通っている。

## E5: 焼いた断片の上に字幕を置いたときの重なり順

- 本命の GPU 部品ベイクは、この機械では**焼きの後の復号で止まる**。焼き自体は成功するが、
  `prepareAlphaLayers` が作る `frag.color.mp4` が H.264 High 4:4:4 Predictive（yuv444p）で、
  この Electron/Chromium は `decoder error: Unsupported configuration` を返す
  （`e5-bake-failure.txt`）。基準線の part-bake 統合テストも同じ理由で失敗しており、本票の
  変更による退行ではない。この環境では GPU ベイクの実画を出せない。
- 代わりに、**復号できる stand-in の baked mov**（全面 `#dc2626` の H.264）を使い、実行時 edit の
  積み順だけを値で固定した。`buildBakedRuntimeEdit` が出す正しい edit（`e5-runtime-edit-correct.json`）
  と、旧実装と同じ「baked トラックを末尾へ追加」した edit（`e5-runtime-edit-buggy.json`）を
  `--engine osr` で描き、1.0 秒のコマを RGB24 で数えた（`e5-pixel-counts.txt`）。
  - 正しい順: 字幕の青画素 **4995**、断片の赤画素 47864（`e5-correct-frame.png`）。
  - 旧順: 字幕の青画素 **0**、全面が断片の赤 57600（`e5-buggy-frame.png`）。
  - 同じ edit でも baked トラックを末尾へ移すだけで字幕が完全に隠れる。元のトラック・兄弟位置へ
    差し込む修正が、全体 OSR の積み順を保つことを画素で示す。
- GPU ベイクが使える環境では、`packages/render-cut/test/part-bake.test.mjs` の
  「runtime edit keeps the whole-OSR stacking order…」が同じ不変条件を値で固定する。

## 再現

```
# E1
ffmpeg -f lavfi -i testsrc2=s=640x360:r=30:d=2 -f lavfi -i sine=frequency=440:sample_rate=48000:duration=2 \
  -c:v libx265 -preset ultrafast -pix_fmt yuv420p10le -colorspace bt709 -color_primaries bt709 \
  -color_trc bt709 -color_range tv -x265-params log-level=error -c:a aac -shortest assets/hevc.mp4
node packages/render-cut/bin/render-cut.mjs <project> --engine auto --out .akari/out/e1.mp4 --progress
```

```
# E5（stand-in の baked mov を使う値の確認）
node -e '/* buildBakedRuntimeEdit(...) で edit-correct / edit-buggy を作る */'
node packages/render-cut/bin/render-cut.mjs <project> --engine osr --out .akari/out/e5.mp4
ffmpeg -ss 1 -i <out.mp4> -frames:v 1 -f rawvideo -pix_fmt rgb24 - | <blue/red pixel count>
```

```
# N1 / N1b（n1-group-child/project/）
node packages/render-cut/bin/render-cut.mjs packages/render-cut/evidence/2026-11-19-merge-fix-export/n1-group-child/project \
  --engine auto --out .akari/out/n1.mp4 --progress
node packages/render-cut/evidence/2026-11-19-merge-fix-export/n1-group-child/n1-gate-check.mjs
# 赤画素の数え方（0.2 秒 = 0、1.0 秒 = 12078）
ffmpeg -v error -i <out.mp4> -ss 1.0 -frames:v 1 -f rawvideo -pix_fmt rgb24 - | <red count>
```
