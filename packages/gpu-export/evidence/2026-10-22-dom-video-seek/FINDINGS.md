# DOM 層の `<video>` コマ送り（Station 6-b）— 実機 FINDINGS

- タスク: 2026-10-22-dom-video-seek / ブランチ `task/2026-10-22-dom-video-seek` / 起点 `d8373a51d`
- コミット: `9a896db6c`（seek 本体 + eligibility）→ `a41197207`（rVFC + ベイク後再判定の能力保持）→ `883ccd1e5`（OSR と同じタイムライン秒）
- 実機: Electron **39.8.7**（製品の既定）と **45.0.0**（評価用・`fixture-work/wt-45` に 45 の dist だけ差し替え・launcher はその worktree の `require("electron")`）
- fixture: 内部 `lab/gpu-coresidence` の 10 部品 + `video-part`（`<video autoplay muted loop>`・12 秒 mp4・タイムライン 1.0–11.0 秒）。1920×1080 / 30fps / 360 コマ
- 比較: 39.8.7 の OSR 可逆 PNG（13 コマ）を基準。数値は `compare.json`、生データは `runs.json` / `receipts/`

## 結論（先に）

1. **45 で video-part は焼かれず DOM 層で描かれる**。`--engine auto --bake-cache off` の warm 2 走で
   `provenance.bake` は `css3d-backface` だけ、`video-part` は `dom` / `capabilityUsed: ["video"]`。
   `gpu.domLayer.video = {status:"ready", videos:1, seeks:300, lastTargetMs:10967, failures:[]}`。
   2 走の mp4 は SHA 一致（`59d8f03e…`・10,063,213 B）。
2. **39.8.7 は不変**。`--engine auto --bake-cache off` の bake は `css3d-backface` + `video-part` の 2 件、
   mp4 は Station 5-d と SHA / バイト数が一致（`e491a5c0…`・10,039,282 B）。
3. **矩形 MAD は 9.99 で契約の ≤ 0.5 を満たさない**（§4）。ただし内訳は**色だけ**で、**帯の位置は
   10 コマすべて GPU / OSR で完全一致**（§5）。OSR は `<video>` をブラウザの合成経路で撮るため、
   `drawElementImage` の decode 値と色がずれる。ffmpeg の decode は GPU 側と一致し、39 の OSR と
   45 の OSR も同じ値なので**版差ではなく合成経路差**。この fixture の飽和色（帯 #38bdf8）では
   帯の無いコマでも色差 2.98 あり、0.5 は原理的に届かない（§6）。
4. 単体は gpu-export **735 件（733 pass / 0 fail / 2 skip）**、zero-readback PASS。既存の期待値変更は 0。

## 1. 実装（製品コード）

- `packages/gpu-export/src/page-runtime.js` の DomLayerRuntime
  - 断片（通常コンテナと同一オリジン iframe）内の `<video>` を、コマごとに `pause()` → `currentTime` → 提示待ち → `drawElementImage` の順で進める。
  - 提示待ちは OSR の `__akariSeekVideos` と同じ。`requestVideoFrameCallback` がある版はそれを使い、
    無い版は `seeked` + 2 rAF。timeout 5 秒。失敗は `video-seek-timeout` / `video-ready-timeout` 等の
    型付きで `inspect().failures` に残し、書き出しは止めない（現在のコマで続行）。
  - target は **タイムライン秒**（`frame / fps`。overlay の開始は引かない）。`playbackRate` を掛け、
    `loop` は要素の duration（未確定なら窓の長さ）で折り返す。
  - `gpu.domLayer.video`（videos / seeks / lastTargetMs / failures / status）を receipt に出す。
- `packages/overlay-runtime/runtimes.mjs` の `dom` エントリ
  - `capabilityLayer: { backfaceHidden: [...], video: ["media-element"] }` を表の宣言として追加。
  - `capabilities.video === true` のときだけ `media-element` を DOM 層の条件として受け、
    `classify` が `capabilityUsed: ["video"]` を返す。`false` / 未知は従来どおり degraded（ベイク）。
    外部 URL の video は `absolute-external-url` が先に落とす。
- `packages/gpu-export/src/eligibility.mjs`
  - 部品ベイク後の再判定（`reevaluateAfterBake`）は capabilities を引数で受け取らない。ここで能力が
    失われると 45 の video-part が bake 後に degraded へ戻り、GPU が OSR へ落ちる（第 2 走で実際に
    観測）。断片（id + HTML）ごとに直前に測った能力を覚え、明示指定の無い再判定だけに使う。
    別の断片・別のテストへは広がらない（単体で固定）。

## 2. 実機の走（`runs.json`）

| 走 | 版 | コマンド | 秒 | bake | domLayer.video |
|---|---|---|---:|---|---|
| R1 | 39.8.7 | `--engine osr --codec png`（基準 PNG 13 コマ） | 57.5 | — | — |
| R2 | 39.8.7 | `--engine auto --bake-cache off`（能力キャッシュ cold） | 89.2 | backface, video-part | videos 0 / seeks 0 |
| R3 | 45.0.0 | 同（cold・1 走目） | 118.1 | backface, video-part | videos 0 / seeks 0 |
| R4 | 45.0.0 | 同（warm・2 走目） | 86.7 | backface だけ | videos 1 / seeks 300 / failures 0 |
| R5 | 45.0.0 | R4 の 2 走目 | 88.1 | backface だけ | videos 1 / seeks 300 / failures 0 |
| R6 | 45.0.0 | capture 13 コマ（warm・`--capabilities-cache`） | 26.2 | backface だけ | capture 内で seeks 10 / failures 0 |

- R3（cold）だけ video-part も焼くのは、能力キャッシュが無い版では従来どおり保守的に判定するため
  （契約「未知 → degraded」）。R4/R5 は R3 が書いた 45 の能力キャッシュ（`video: true`）を読む。
- R4/R5 の `gpu.domLayer.capabilities`: `video: true` / `requestPaint: true` /
  `settlePolicy: "raf2-paint-event"` / Chromium 156.0.8078.48 / Electron 45.0.0。
- R6 の capture: `{"operation":"capture","status":"completed","verify":true,"bakes":1,
  "runtimeEligibility":{"same":8,"three":1,"dom":7,"degraded":0,"unsupported":0}}`。
  video-part の窓に入る 10 コマで `seeks: 10`、`lastTargetMs: 10000`。

## 3. 受け入れ判定（`compare.json` の `acceptance`）

| 条件 | 実測 | 判定 |
|---|---|---|
| 39: mp4 SHA が Station 5-d と一致 | `e491a5c0…` / 10,039,282 B | **PASS** |
| 39: bake 2 件 | `css3d-backface`, `video-part` | **PASS** |
| 45: bake は backface だけ | `[css3d-backface]` | **PASS** |
| 45: video-part が DOM 層（capabilityUsed video） | `dom` / `["video"]` | **PASS** |
| 45: コマ送りが動く | videos 1 / seeks 300 / failures 0 | **PASS** |
| 45: 2 走 mp4 SHA 一致 | `59d8f03e…` = `59d8f03e…` | **PASS** |
| 45: 矩形 MAD ≤ 0.5 | **9.99**（内訳は §4・§6） | **FAIL** |
| 差分 PNG ≤ 2 枚・各 100 KB 以下・読み戻し一致 | 2 枚（771 B / 779 B） | **PASS** |

## 4. 矩形 MAD の内訳（13 コマのうち video-part の窓 10 コマ）

| frame | 30 | 60 | 90 | 120 | 150 | 180 | 210 | 240 | 270 | 300 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 矩形 MAD | 2.98 | 2.98 | 2.98 | 2.98 | 5.95 | **9.99** | 8.68 | 4.60 | 2.98 | 2.98 |

MAD が高い 150–240 は**帯が矩形内に見えているコマ**。帯の無い 30–120 / 270–300 でも 2.98 あるのは、
動画の背景色が GPU `(15,23,43)` / OSR `(14,25,49)` とずれるため（差の平均 = 2.98）。

## 5. コマが進んでいる証明（MAD ではなく位置）

`compare.json` の `videoDiagnosis`。矩形の中央行を走査し、青い帯（#38bdf8 系）の最初 / 最後の列を
GPU と OSR で比べた。**10 コマすべてで完全一致**（`bandMatchesAllFrames: true`）。

| frame | GPU 帯 [first,last] | OSR 帯 [first,last] | 一致 |
|---:|---|---|---|
| 30–120 | 帯なし | 帯なし | ✓ |
| 150 | 0–33（34 px） | 0–33（34 px） | ✓ |
| 180 | 0–80（81 px） | 0–80（81 px） | ✓ |
| 210 | 35–99（65 px） | 35–99（65 px） | ✓ |
| 240 | 81–99（19 px） | 81–99（19 px） | ✓ |
| 270–300 | 帯なし | 帯なし | ✓ |

第 1 走（局所秒で実装）は 1 秒ずれて帯の幅が GPU 34 px / OSR 81 px（MAD 78.77）だった。
`883ccd1e5` で OSR と同じタイムライン秒に揃えた結果、位置は全コマ一致になった。

## 6. 色差の切り分け（なぜ 0.5 に届かないか）

同じ画素（frame 180・矩形中央・帯の内側）の値:

| 経路 | 背景 | 帯 |
|---|---|---|
| GPU 45 `drawElementImage` | (15, 23, 43) | (54, 188, 248) |
| OSR 39（基準 PNG） | (14, 25, 49) | (81, 195, 249) |
| OSR 45（診断・`fixture-work/diag-osr45-frames`） | (14, 25, 49) | (81, 195, 249) |
| ffmpeg decode（元 mp4 の frame 180） | (15, 23, 43) | (54, 187, 247) |

- GPU 側は元 mp4 の decode 値と一致（正しい BT.601 decode）。OSR 側だけが色変換されている。
- **OSR 39 と OSR 45 は同じ値**。したがって 39→45 の版差ではなく、**OSR の video 合成経路と
  `drawElementImage` の差**。OSR 経路の値は表示用に色変換されたもので、DOM 層から同じ値を作る
  手段は無い（readback は zero-readback 契約で禁止）。
- 参考: 内部 lab `osr-exit-coverage` の `video-seek` は 45 で MAD 0.441・差 > 8 が 13.5% と記録されて
  いる。同じ合成経路差でも、平均色が近い素材なら 0.5 未満に収まる。この fixture は 100×280 の
  矩形の 81% が飽和した帯なので、平均差が 9.99 になる。
- 結論: **コマ送り（機能）は正しい。色差は契約の閾値 0.5 がこの fixture の素材色に対して
  達成不能**。契約の閾値を「帯の位置の一致」または「OSR 45 との比較 + 色差の許容」に読み替えるか、
  色変換を含む比較（プロファイル変換）に変える必要がある。実装側で直せる差ではない。

## 7. 単体・検査

- `packages/gpu-export`: 735 件（733 pass / 0 fail / 2 skip）。追加は
  video seek（playbackRate / loop / seeked / rVFC / timeout）、能力 3 分岐（true / false / 未知）、
  DOM 層のタイムライン秒、部品ベイク後の再判定で video が dom のまま eligible になること。
  既存テストの期待値変更は 0。
- `npm run assert-zero-readback`: PASS（`GPU product path has zero readback calls`）。
- `npm run check:docs-sync`: PASS（§9 の契約を更新後）。
- 参考: `packages/render-cut` と `packages/overlay-runtime` の全テストは、この worktree では
  `apps/shell/extensions/akari-transcript/lib/` と `packages/media-bin/vendor/` が未ビルド
  （`npm install --ignore-scripts`）のため一部落ちる。eligibility を通るテストは落ちていない
  （落ちたのは captions の未ビルド require・ffmpeg バイナリ不在・glass の基準バイト・
  caption の puppeteer ヘルパ）。本票の判定には使っていない。

## 8. 契約逸脱・注意

1. **`currentTime` は「局所秒」ではなく「タイムライン秒」**。契約の本文は局所秒と書くが、OSR の
   `__akariSeekVideos` は通常の `<video>` を `seconds`（タイムライン秒）で seek する。局所秒で
   実装すると基準 PNG と 1 秒ずれ、MAD 78.77（帯 34 px vs 81 px）。「OSR に揃える」を優先した。
   局所化するなら OSR 側と同時に変える別票が要る（OSR は本票の読み取り専用）。
2. **矩形 MAD ≤ 0.5 は未達（9.99）**。原因は §6 の合成経路の色差で、帯の位置は全コマ一致。
   status は FAIL（他の受け入れは PASS）。
3. R3（cold）は video-part も焼く。能力キャッシュが無い版は従来どおり保守的（未知 → degraded）で、
   これは契約の 3 分岐どおり。
4. R4/R5 の前に R3 を走らせて 45 の能力キャッシュを作る必要がある（R2 は 39 用にキャッシュを消す）。
   `runs.json` の R4/R5 は R3 の直後に取得した。
5. `fixture-work/`・`gpu-raw/`・`logs/` は `.gitignore`。コミットするのは scripts・runs.json・
   compare.json・receipts（絶対パスを `<public>` 等へ置換）・差分 PNG 2 枚・FINDINGS。
6. 45 の canvas-2d / canvas-webgl / three-scene の崩れは Station 9 の既知の版差で本票の対象外
   （数値だけ `compare.json` の `outOfScope45` に残す: 120.12 / 93.03 / 36.38）。

## 9. 再現

```sh
# 1) 39 と 45 の実機 6 走（Electron は同時 1・load<24 と Electron 不在を待つ）
caffeinate -i node packages/gpu-export/evidence/2026-10-22-dom-video-seek/scripts/run.mjs \
  --lab <internal>/lab/gpu-coresidence

# 2) 比較（MAD・帯の位置・mp4 SHA・bake の id）
node packages/gpu-export/evidence/2026-10-22-dom-video-seek/scripts/compare.mjs

# 3) 45 の OSR を診断で撮る場合（§6 の OSR 45 の値）
caffeinate -i node <wt-45>/packages/render-cut/bin/render-cut.mjs \
  <evidence>/fixture-work/project --engine osr --codec png \
  --out <evidence>/fixture-work/diag-osr45-frames

# 4) 単体・zero-readback
cd packages/gpu-export && npm test && npm run assert-zero-readback
```
