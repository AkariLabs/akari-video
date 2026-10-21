# DOM 層の能力マトリクス（Electron 版 × 項目）

`node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist> ...` の実測。
各版は順に 1 つずつ起動し、3 fixture を GPU で 1 秒ずつ書き出した。

| 項目 | Electron 39.8.7 | Electron 43.1.1 | Electron 45.0.0 |
|---|---|---|---|
| chromium | 142.0.7444.265 | 150.0.7871.114 | 156.0.8078.48 |
| probe source | product | probe-harness | product |
| drawElementImage | true | true | true |
| layoutAttribute（選択結果） | layoutsubtree | layoutsubtree | layoutsubtree |
| probe: layoutsubtree coverage | 1 | 1 | 1 |
| probe: drawable coverage | 0 | 0 | 1 |
| backfaceHidden | false | false | false |
| probe: backface face | back (front 0 / back 50176) | back (front 0 / back 200704) | back (front 0 / back 50176) |
| video | false | true | true |
| probe: video coverage | 0 | 1 | 1 |
| requestPaint / settlePolicy | false / sync-layout | true / raf2-paint-event | true / raf2-paint-event |
| probeMs | 514 | 497 | 499 |
| sentinel css3d-static | 30/30 (mismatch 0) | — | 30/30 (mismatch 0) |
| sentinel css-anim-sweep | 30/30 (mismatch 0) | — | 30/30 (mismatch 0) |
| backface 0deg 矩形 | back (front 0 / back 229227 / 230400) | — | back (front 0 / back 229227 / 230400) |
| 0deg 差分 PNG | 2363 B (stride 1920) | — | 2363 B (stride 1920) |

## 製品経路で測れなかった版

- 43.1.1 / static-dom: Error: GPU DOM layer requires layoutsubtree or content="drawable" (dom-layer-unavailable); overlays: static-dom
- 43.1.1 / css-anim-sweep: Error: GPU DOM layer requires layoutsubtree or content="drawable" (dom-layer-unavailable); overlays: css-anim-sweep
- 43.1.1 / backface-0deg: Error: GPU DOM layer requires layoutsubtree or content="drawable" (dom-layer-unavailable); overlays: backface-0deg

- 43.1.1: 製品スイッチ（--disable-frame-rate-limit）で GPU プロセスが落ち capturePage が返らないため、能力だけを --disable-frame-rate-limit を外した測定専用起動（GPU プロセスが exit_code=11 で落ち、capturePage が返らないため） で測った（probe-harness）。

差分 PNG は各版の `evidence/2026-10-21-dom-capability-probe/<version>/diff.png`。
0deg の矩形判定は raw RGBA（dump frame）の全面 640x360 を、前面 #dc2626 / 背面 #16a34a・許容 24・面積 20% で分類した。
