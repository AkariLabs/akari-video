# 2026-11-19 合流前修正の実機確認（書き出し側 E1 / E5）

環境: macOS（arm64）・Node v26.3.0・Electron 39.8.7・ffmpeg 8.1.1。
アプリ（shell）の窓は起こさず、`render-cut` の headless Electron だけで確認した。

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
