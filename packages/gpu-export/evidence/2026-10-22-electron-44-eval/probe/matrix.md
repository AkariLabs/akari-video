# DOM 層の能力マトリクス（Electron 版 × 項目）

`node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist> ...` の実測。
各版は順に 1 つずつ起動し、3 fixture を GPU で 1 秒ずつ書き出した。

| 項目 | Electron 39.8.7 | Electron 44.4.5 |
|---|---|---|
| chromium | 142.0.7444.265 | 152.0.7977.130 |
| probe source | product | product |
| drawElementImage | true | true |
| layoutAttribute（選択結果） | layoutsubtree | layoutsubtree |
| probe: layoutsubtree coverage | 1 | 1 |
| probe: drawable coverage | 0 | 0 |
| backfaceHidden | false | false |
| probe: backface face | back (front 0 / back 50176) | back (front 0 / back 50176) |
| video | false | true |
| probe: video coverage | 0 | 1 |
| requestPaint / settlePolicy | false / sync-layout | true / raf2-paint-event |
| probeMs | 611 | 1237 |
| sentinel css3d-static | 30/30 (mismatch 0) | 30/30 (mismatch 0) |
| sentinel css-anim-sweep | 30/30 (mismatch 0) | 30/30 (mismatch 0) |
| backface 0deg 矩形 | back (front 0 / back 229227 / 230400) | back (front 0 / back 229227 / 230400) |
| 0deg 差分 PNG | 2363 B (stride 1920) | 2363 B (stride 1920) |

差分 PNG は各版の `probe/<version>/diff.png`。
0deg の矩形判定は raw RGBA（dump frame）の全面 640x360 を、前面 #dc2626 / 背面 #16a34a・許容 24・面積 20% で分類した。
