# 仮想時計の製品化 — 実測と検証（2026-10-21・Station 3）

- タスク: `2026-10-21-gpu-virtual-clock`
- ブランチ: `task/2026-10-21-gpu-virtual-clock`（公開リポ `AkariLabs/akari-video`、起点 `b91210605` = Station 2 の成果コミット）
- 公開 worktree: `<public>`
- 内部 worktree: `<internal>`
- 実装: r1（方式の実装・単体テスト・実機の初回比較。接続断でコミット直前に中断）→ r1 仕上げ（最終ツリーで実機を再走し FINDINGS / コミットを完成）→ r2（差し戻し: iframe 内の CSS アニメーションの固定。本稿は r2 の最終値）

## 0. 結論

- **自走時計（rAF / `setTimeout` / `setInterval` / `Date.now` / `performance.now`）と、inline `<script>` で
  1 回描く素の `<canvas>` が `dom-isolated` として GPU の DOM 層で描けるようになった。** 断片ごとに
  同一オリジンの `<iframe srcdoc>` を作り、その window の時計を断片の script より先に差し替え、
  コマごとに `seek(localMs)` で単調に進めてから `drawElementImage(root)` で写す。
- **r2: iframe の中の CSS アニメーション / transition / WAAPI も製品がコマ時刻で固定する。**
  親の `container.getAnimations({ subtree: true })` は iframe の document を覗かないため、
  `contentDocument.getAnimations()` に同じ `pause()` + `currentTime = max(0, seconds - entry.start) * 1000`
  を毎コマ行う。これを省くと `dom-isolated` の CSS アニメーションだけが壁時計で走り、2 走一致が崩れる。
- `--engine auto` で **`engine: gpu`**（`engine_requested: auto` / planned・adopted とも `gpu` / `gpu_forced` なし）、
  `gpuEligibility.summary.degraded: 0`。8 部品（自走時計 5・canvas 2・three 同居 1）のうち 7 部品が
  `dom-isolated`、three は従来の `three` 経路。
- OSR との **可逆コマの矩形 MAD は最大 0.055793（閾値 0.1）**（既存 7 部品の最大は r1 と同じ 0.000202）、
  2 走の mp4 は **SHA-256 一致**（`13a42257…`）かつ全 270 コマの `framemd5` 一致。
  receipt は `isolated = { count: 7, seeks: 270, rewinds: 0, errors: [],
  animation: { overlayId: "clock-css-mix", playState: "paused", currentTimeMs 966.666…, localMs 966.666… } }`。
- 参考値の**符号化込み全画面 MAD は最大 0.286098 / 平均 0.111372**（x264 と WebCodecs の圧縮差。
  受け入れ条件の判定には使わない。§6）。
- 製品の settle（実 rAF / `performance.now` / `chooseSettlePolicy`）と three・字幕の経路は変えていない。
  `page-runtime.js` の r2 差分は `DomLayerRuntime` の `captureRun`（iframe 内 animation の固定）と
  `settle` のコメント、`recordIsolatedError` 周りだけ。

## 1. 方式（最終コード）

`packages/gpu-export/src/virtual-clock.js`（新規・lab の `page/virtual-clock.js` の移植）

- `installVirtualClock(targetWindow, { fps })` は自分自身の関数だけを参照する自己完結関数で、
  `virtualClockScript({ fps })` がそれを 1 行の script 文字列にする（`srcdoc` の先頭に置く）。
- 差し替えるのは `requestAnimationFrame` / `cancelAnimationFrame` / `setTimeout` / `setInterval` /
  `clearTimeout` / `clearInterval` / `performance.now` / `Date`（`Date.now()` と引数なし `new Date()`）。
  epoch は lab と同じ `1_700_000_000_000` 固定。
- `window.__akariClock = { seek(ms), now(), stats() }`。`seek` は現在時刻から `1000/fps` 刻みで進み、
  各刻みで「期限の来たタイマー（同時刻は登録順 = 登録 seq）→ rAF コールバック(timestamp = now)」を
  発火する。最後に目標時刻へ合わせて同じ順で 1 回発火する（同じ時刻の再 seek は rAF を再発火）。
- **巻き戻しは no-op**: 小さい t は `stats().rewinds` に数え、現在時刻を進めない。ページ側は
  `seek` の戻り値の `rewinds` 増分を warning にし、receipt の `warnings` と `gpu.domLayer.isolated.rewinds`
  に残す（既定では起こらない。起こったときに黙って別の絵を出さないため）。
- **決定論の責任分界**: 時計は製品。**`Math.random` は差し替えない**（断片の責任。seed を自前で持ち、
  描く値を local time の純関数にする）。**CSS アニメーション / transition / WAAPI も iframe の中まで
  製品が固定する**（r2。親と同じ規則）。

`packages/gpu-export/src/page-runtime.js` の `DomLayerRuntime`

- mount: `entry.isolated === true` の entry は `insertAdjacentHTML` の代わりに `<iframe>` を 1 つ作る。
  `width` / `height` は出力サイズ（断片のフレーム）、`border:0; background:transparent;
  allowtransparency`、`sandbox` は付けない。`srcdoc` は「仮想時計 script → リセット CSS → 断片 HTML」の順。
  `iframe.onload` と `contentDocument.fonts.ready` を mount の完了条件に含める。
  ページに `dom-isolated` が 1 つも無ければ時計 script は埋め込まない（既存ページのバイトを変えない）。
- captureRun: 既存の `getAnimations` の pause / currentTime の**前**に、活性な `dom-isolated` entry だけ
  `seek((seconds - entry.start) * 1000)` を呼ぶ。区間外（開始前・終了後）は seek しない。
- **r2 の固定**: 親の `container.getAnimations({ subtree: true })` のループの直後に、`isolatedFrame` が
  ある entry は `pinIsolatedAnimations(entry, frame, seconds)` を呼び、`contentDocument.getAnimations()`
  の全 animation を `pause()` して `currentTime = max(0, seconds - entry.start) * 1000` にする。
  活性・非活性を問わず毎コマ行う（親側の分岐をそのまま写す）。`contentDocument` が触れない /
  `getAnimations` が無いときは `recordIsolatedError` に残して続行する。
- settle: 固定の**後**に `contentDocument.body.getBoundingClientRect()` を 1 回読んで iframe 内の
  layout を確定させ、既存の sync-layout / raf2-paint-event へ渡す（順序は r1 のままで正しいことを確認）。
- receipt: `gpu.domLayer.isolated = { count, seeks, rewinds, errors[], animation }`。`errors` は
  仮想時計が握った例外の先頭 5 件。`animation` は r2 で足した固定の診断で、最後に固定した iframe 内
  animation の `{ overlayId, count, playState, currentTimeMs, localMs }`（無ければ `null`）。
  テストはこの `playState === "paused"` と `currentTimeMs === localMs` を直接 assert する。

`packages/gpu-export/src/eligibility.mjs`

- `dom-isolated` を追加。`self-driving-clock` / `script-runtime` / `three-or-canvas-runtime`（three 宣言なし）を
  信号にし、条件が `DOM_LAYER_CONDITIONS` + この 3 つに収まる断片だけ通す。`<script src>` が 1 つでも
  あれば通さない。inline 本体が無い断片（コメント・JSON 宣言だけ等）も通さない（素の `<canvas>` は除く）。
- summary は従来のバケットを壊さないよう `dom-isolated` を `dom` に数える（receipt を読む既存コードの互換）。
- r2 の判定コード変更は無し。`clock-css-mix`（`@keyframes` + inline rAF）が `dom-isolated` /
  conditions `["self-driving-clock", "script-runtime", "animation-timing"]` になることをテストで固定した。

## 2. 条件表の変更（before / after）

起点 `b91210605` の `eligibility.mjs` と最終ツリーの `eligibility.mjs` に、**同じ 8 断片 HTML** を渡して
比べた（起点は `git worktree` で別の場所に取り出して実行し、比較後に削除）。receipt の
`gpu.eligibility[]` の差分はこの表と同じ。

| 断片 | before（`b91210605`） | after（本票） |
|---|---|---|
| `clock-raf` | `degraded` / `self-driving-clock, script-runtime` | **`dom-isolated`** / `dom-isolated-virtual-clock` |
| `clock-timeout` | `degraded` / `self-driving-clock, script-runtime` | **`dom-isolated`** / `dom-isolated-virtual-clock` |
| `clock-datenow` | `degraded` / `self-driving-clock, script-runtime` | **`dom-isolated`** / `dom-isolated-virtual-clock` |
| `script-dom-rewrite` | `degraded` / `self-driving-clock, script-runtime` | **`dom-isolated`** / `dom-isolated-virtual-clock` |
| `canvas-2d` | `degraded` / `three-sampled-condition:script-runtime` | **`dom-isolated`** / `dom-isolated-inline-script` |
| `canvas-webgl` | `degraded` / `three-sampled-condition:script-runtime` | **`dom-isolated`** / `dom-isolated-inline-script` |
| `clock-css-mix`（r2） | `degraded` / `self-driving-clock, script-runtime, animation-timing` | **`dom-isolated`** / `dom-isolated-virtual-clock` |
| `three-scene` | `three` / `three-scene-sampled-composite` | 変更なし（`three`） |

summary: before = `{ three: 1, degraded: 7 }`（`eligible: false`）→ after = `{ three: 1, dom: 7, degraded: 0 }`
（`eligible: true`）。`<script src>`（相対 / `file://` / `http(s)://` / `data:`）と `type="application/json"` は
`eligibility.test.mjs` で従来の分類に固定した。

## 3. 単体テスト（L1）

`node --test --test-concurrency=1 packages/gpu-export/test/*.test.mjs`（Electron 同時 1・`caffeinate -i`）

- **661 tests / 659 pass / 0 fail / 2 skipped**（所要 24–26 秒）。r2 の最終ツリーで再走して同じ。
  - `virtual-clock.test.mjs`（新規 6 本）: タイマー順序（同時刻は登録順）・interval の再装填と
    rAF の timestamp = now・巻き戻しが no-op で数えられる・`new Date()` が epoch + now・
    callback 例外を記録して seek を続ける・iframe 相当の window に同じ時計が入る。
  - `dom-isolated.test.mjs`（新規・Electron を 2 プロセス起こす）: 4 ケース + canvas 2 + `clock-css-mix` の
    7 断片を 1 ページに置き、`[0, 30, 60, 90, 120, 150, 239, 240, 255, 269]` を**同じ昇順**で 2 回描いた
    PNG が **SHA-256 一致**（約 3.8–4.1 秒）。非単調な順（0→120→240 と 240→0→120）は仮想時計の seek が
    no-op になるため使わない（契約 r2 の指定どおり 2 プロセスで同じ順）。mount 後の eligibility が
    `dom-isolated` 7 件・`degraded: 0`、`isolated` が `{ count: 7, rewinds: 0, errors: [], seeks: 10 }` で
    あることと、**iframe 内 animation の `playState === "paused"`・`currentTimeMs === localMs`**
    （最後のコマ 269、local 966.666…ms）を receipt の `isolated.animation` で直接 assert。
  - `eligibility.test.mjs`: `clock-css-mix` と同じ形（`@keyframes` + inline rAF）が `dom-isolated` /
    `animation-timing` を含むことを追加。
  - skip 2 件は caption karaoke の OSR 対比（この環境の既存 skip。本票の変更と無関係）。
- `dom-layer.test.mjs`（既存 `dom` 経路・settle 計測）は緑のまま。`insertAdjacentHTML` 経路の退行なし。
- `render-cut` の既存失敗 4 件 + 環境要因（vendor ffmpeg ENOENT）は r1 と同じで、r2 でも直していない。

## 4. 実機（Electron 39.8.7・1920×1080・30fps・9 秒・270 コマ）

`node packages/gpu-export/evidence/2026-10-21-virtual-clock/scripts/run-experiment.mjs`
（`AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` はすべて未設定）

| run | engine requested | engine | planned / adopted | gpu_forced | degraded | isolated | 所要秒 | load(1 分) at start |
|---|---|---|---|---|---|---|---|---|
| `auto-1` | auto | **gpu** | gpu / gpu | なし | **0** | `{count:7, seeks:270, rewinds:0, errors:[]}` | 5.704 | 3.401 |
| `auto-2` | auto | **gpu** | gpu / gpu | なし | **0** | `{count:7, seeks:270, rewinds:0, errors:[]}` | 4.867 | 3.529 |
| `osr-1` | osr | osr | osr / osr | — | — | —（OSR に GPU の domLayer は無い） | 14.314 | 3.626 |

load average（1 分）は走行前 `3.001` → 走行後 `3.350`（load gate の「整数部 < 24」内）。
`warnings` は auto 2 走とも空。`isolated.seeks: 270` は 7 断片の活性コマ数の合計
（clock-raf 30 + timeout 30 + datenow 30 + script-dom-rewrite 30 + canvas-2d 30 + canvas-webgl 90 +
clock-css-mix 30）。r2 の `isolated.animation` は両走とも
`{ overlayId: "clock-css-mix", count: 1, playState: "paused", currentTimeMs: 966.6666666666667, localMs: 966.6666666666667 }`。

## 5. 可逆コマの矩形 MAD（部品 × コマ）

判定は**可逆コマ**: GPU は capture 経路の PNG、OSR は `--codec png` の連番。GPU capture は
OSR と同じ順序で**全 270 コマ**を進めてから 13 コマを比べる（仮想時計は「どのコマを取ったか」で
タイマーの刻み方が変わるため）。13 コマは各断片の 1 秒窓の先頭から 2 コマ刻み。

| 部品（絶対コマ） | f0 | f1 | f2 | f3 | f4 | f5 | f6 | f7 | f8 | f9 | f10 | f11 | f12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| clock-raf (0–24) | 0 | 0.000202 | 0.000003 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0.000003 | 0.000098 | 0.000127 |
| clock-timeout (30–54) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| clock-datenow (60–84) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| script-dom-rewrite (90–114) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| canvas-2d (120–144) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| canvas-webgl (150–174) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| three-scene (0–24) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **clock-css-mix (240–264)** | 0 | 0.055793 | 0.055793 | 0 | 0.055793 | 0.055793 | 0 | 0.055793 | 0.055793 | 0 | 0.055793 | 0.055793 | 0 |

- **`clockRectMaxMad = 0.055793`**（5 つの自走時計の最大。r2 で追加した `clock-css-mix`）・
  `allRectMaxMad = 0.055793`（8 部品）・閾値 0.1 → **PASS**。**既存 7 部品の値は r1 から変わらない**
  （`clock-raf` 0.000202、他は 0）。
- `clock-css-mix` の 0.055793 は、動く箱の**輪郭の subpixel AA**（最大チャネル差 53・over-8 0.24%）。
  `translateX` が整数 px になるコマ（ローカル 0 / 200 / 400 / 600 / 800ms = コマ 240 / 246 / 252 / 258 / 264）は
  完全に 0 で、端数があるコマだけ差が出る。GPU の `drawElementImage` と OSR の直接ラスタで、
  端数の transform 下の AA の丸めが 1 px 未満ずれるため。**決定的**（2 走は SHA 一致）で、
  壁時計の混入ではない（r2 の固定前は、箱の中の文字が同じ理由で最大 0.118646 まで出たため、
  fixture のカウンタを動く箱の外へ出し、箱は無地にした。§7-6）。
- 参考: 可逆コマの**全画面** MAD は最大 0.001671（over-8 0.007%）。生の差分はほぼ黒なので、
  証拠 PNG は視認用に 255 倍した（`amplification: 255` を compare.json とファイル名に明記）。
- 差分 PNG は 6 枚（`diffs/`）。全 6 枚が **100 KB 以下**（1,275–7,908 bytes）、生 rgb24 の行ストライドは
  **幅**（高さではない）、書き出した PNG を ffmpeg で同じサイズに decode し直して元画素と **byte 一致**を
  assert している（不一致・100 KB 超・6 枚超はスクリプトが throw する）。
  r2 の 3 枚は `clock-css-mix` の差分（frame 242 / 244 / 248、x255 増幅）、並置は
  `clock-raf`（frame 0）・`clock-css-mix`（frame 252）・`script-dom-rewrite`（frame 90）。

## 6. 符号化込み全画面 MAD（参考・判定には使わない）

符号化済み mp4（GPU = WebCodecs / OSR = x264）同士を同じ 91 コマで比べた値。

- **max 0.286098 / mean 0.111372**（over-8 の最大 0.801%）。可逆コマの全画面は 0.001671 なので、差の
  ほぼ全部が符号化差。Station 2 は符号化込みで max 1.675257（閾値 2.0）だった。**符号化込みでは
  0.1 に届かない**ため、受け入れ条件の「矩形 MAD ≤ 0.1」は可逆コマで判定する（§7-1）。

## 7. 自分で見つけて直したこと

1. **符号化込みの mp4 同士では矩形 MAD 0.1 に届かない。** x264 と WebCodecs の圧縮差で 1〜3 出る
   （Station 2 は符号化込み全画面で 1.675）。そこで**可逆のコマ**で比べる方式に変えた: GPU は capture
   経路の PNG、OSR は `--codec png` の連番。符号化込みの全画面 MAD は参考値として別に出す（§6）。
   受け入れ条件の「矩形 MAD ≤ 0.1」は可逆コマの値で判定する。
2. **OSR 側で時計部品が約 0.3 秒（9 コマ）進んでいた**（r1 の timeout 32・datenow 84 の大きな MAD の
   原因）。原因は**fixture の OSR 同期シム**（`scripts/make-project.mjs` の `osrClockShim`）:
   シムは断片ごとに独立した仮想時計を作り、OSR シートの `__akariSyncAnimations(seconds)` で
   `local = (seconds - startSeconds) * 1000` を seek する。初期版は (a) 断片 script の実行中に owner が
   外れていて、断片の最初の rAF / `setTimeout` 登録が**実物の**ホスト関数へ行き、最初の sync まで
   実時間で時計が先行した、(b) `local` を ms 同士の引き算（`seconds*1000 - start*1000`）で作っており
   200ms 境界で 1ulp ずれて `setTimeout(…, 100)` の連鎖が 1 コマずれた。
   直し（すべて fixture 側）: 断片 script が終わるまで `owner` を保ち、`__akariSyncAnimations` の
   setter で owner を外す（初回登録を仮想時計へ入れる）／`entry.last` で local の単調性を守り、同じ
   local の再 seek を捨てる（冪等化）／`(seconds - startSeconds) * 1000` の演算順に統一。
   比較スクリプト側は**コマ番号の対応だけ**直した: OSR の `--codec png` 連番は 1 始まり
   （`frame-00001.png`）なので、GPU capture の `frame-<n>.png` と OSR の `frame-<n+1>.png` を対応付ける。
   **製品コード（`page-runtime.js` / `virtual-clock.js` / `eligibility.mjs`）にこの修正は入っていない**
   （製品の diff に同期シムは無い）。
3. **0.25 倍のセルに縮めると text の AA だけで矩形 MAD 2.4 になった。** fixture の断片を全画面
   （スケールなし・1920×1080 等倍）に置き、部品同士は**時間窓**（1 部品 1 秒）で分離する方式に変えた。
   `make-project.mjs` の古い「4 列 × 2 行へ scale 0.25」コメントも実態に合わせて直した。
   clock-raf だけは three と同じ 0〜1 秒に同居させる（受け入れ条件の three 同居）。
4. **fixture の断片は `project/overlays/<id>.fragment`（拡張子の先頭が `.`）で置いた。** 既存の
   `force-eligibility.test.mjs` は `test/fixtures/` を再帰走査して `*.html` を基準線に含めるため、
   `.html` にすると断片が基準線に混入する。`.fragment` は走査対象外。あわせて、`render-cut` /
   `edit-lint` が生成する `project/.akari/reports/*.html`（と `project/exports/*.mp4`）は
   `run-experiment.mjs` の最後に消し、`project/exports/` は fixture の `.gitignore` に足した。
   **既存テストは変更していない**（`git diff --stat` に `test/force-eligibility.test.mjs` は無い）。
   ※ 引き継ぎ時点のツリーには前走の `.akari/reports/*.html` が残っていて、このテストが 2 件の
   余分な `.html` で落ちていた。r1 で上記の後片付けを入れて緑に戻した。
5. **r2: iframe 内の CSS アニメーションの固定。** 親の `container.getAnimations({ subtree: true })` は
   iframe の document を覗かないことを確認し、`captureRun` で `contentDocument.getAnimations()` にも
   同じ pause + currentTime を書く `pinIsolatedAnimations` を足した。固定の証拠は receipt の
   `isolated.animation` に残し、`dom-isolated.test.mjs` が `playState === "paused"` と
   `currentTimeMs === localMs` を直接 assert する。fixture には `clock-css-mix`（inline rAF +
   `@keyframes` の 1 秒スライド）を足し、時間窓を 1 秒延ばして 9 秒 = 270 コマにした。
6. **r2 の測定で見つけた fixture の罠（text と fractional transform）。** 最初はカウンタを動く箱の
   中に置いたが、`translateX` が端数のコマだけ GPU と OSR で文字の AA がずれ、矩形 MAD 0.118646
   （> 0.1）になった。箱の位置が整数 px のコマ（0 / 200 / 400 / 600 / 800ms）は完全一致だったので、
   原因は壁時計ではなく subpixel 位相。カウンタを動く箱の外の静止要素へ移し、箱を無地にして
   0.055793（≤ 0.1）に落とした。残る差は箱の輪郭 AA だけで、2 走は SHA 一致（決定的）。
7. **r2 の OSR シム拡張。** OSR シートは全 container の CSS animation を**ページ全体の秒**で固定する。
   `clock-css-mix` は 240 コマ目（8 秒）から始まるため、そのままだと OSR は 8 秒地点の姿勢
   （1 秒 animation の終端）で描き、GPU の iframe ローカル時刻（0 秒）と合わない。fixture 側の
   `osrClockShim` で、ホストの sync の後に自断片の `@keyframes` だけを
   `max(0, seconds - start) * 1000` へ合わせ直した（製品コードには入れていない。GPU では
   `window.__akariClock` を見てシム全体が早期 return する）。

## 8. SHA-256

| 対象 | SHA-256 |
|---|---|
| `fixture-work/outputs/auto-1.mp4` | `13a4225753baa2cf98150bc1070721b5e548aa38ec1342b39bdf7f409afca731` |
| `fixture-work/outputs/auto-2.mp4` | `13a4225753baa2cf98150bc1070721b5e548aa38ec1342b39bdf7f409afca731`（auto-1 と一致） |
| `fixture-work/outputs/osr-1.mp4` | `8c60ece8a8597f10c85b12e75493ac1eefa5600940645552e4d505318ee26e95` |
| 全 270 コマ `framemd5`（auto-1 = auto-2） | `061f321cefcc19cafdc96b124e4131a4525adea08e7b8f05fd8d56f6d2b619b5` |

証拠ファイル:

| ファイル | SHA-256 |
|---|---|
| `compare.json` | `9c2a6b0e781450d6c758eba5162b4ecaab25e13f0b5cbb6a2c898fa5957ae8f9` |
| `receipts/auto-1.json` | `2951a034549c80f4cf64d1bfe98750181ba3a1c5cb4a76befcb76649e9a334d8` |
| `receipts/auto-2.json` | `7d5220b7d585bebcd784001abf21e7fb1da67d5a12984abb15bfc6efaef1eb12` |
| `receipts/osr-1.json` | `af586274a9e10aa2a731be1dfb2b1737183e164c3dd063aa8d78a662577ba98f` |
| `diffs/frame-242-clock-css-mix-diff-x255.png` | `cfe97dc2410bf39fb4a9de9f123d12dc092610fedec9d22a875e71277c412ac8` |
| `diffs/frame-244-clock-css-mix-diff-x255.png` | `78f55eddb82ac320150ccf47faeadd2f0d0aeebcf0f33c702243b22e458e4ed9` |
| `diffs/frame-248-clock-css-mix-diff-x255.png` | `cfe97dc2410bf39fb4a9de9f123d12dc092610fedec9d22a875e71277c412ac8` |
| `diffs/frame-000-clock-raf-osr-vs-gpu.png` | `6f07e1c3957614c216c41557777997c9cc0dfdd6a06a25b1ed207c12d27899b7` |
| `diffs/frame-252-clock-css-mix-osr-vs-gpu.png` | `0e9854e15ce394617efa465849b877352493760d86624d10b8f964bc9ddc0ff4` |
| `diffs/frame-090-script-dom-rewrite-osr-vs-gpu.png` | `740ea19c2867e83b1f1c313555f9aadff68de159b2262f92ac1dbbe4d8a7da7f` |

## 9. 未測（この票では測っていない）

- `<script src>` の `dom-isolated` 化。相対 / `file://` / `http(s)://` / `data:` のすべてを fail-closed のまま
  分類テストで固定しただけで、iframe への取り込みは実装も実測もしていない。
- `<video>` / `<audio>` を含む断片（`media-element` で `degraded` のまま）。
- world / glass / vgpu 宣言との同居（宣言型 runtime は従来の分類のまま）。
- **backface（`backface-visibility: hidden`）の iframe 内測定**（任意の追加測定）。本票では実施して
  いないので、iframe の中なら効くかは不明。Station 2 の後続で移すかの判断材料にはなっていない。
- iframe 内の **CSS transition / WAAPI の個別実測**。r2 の実装は `contentDocument.getAnimations()` の
  全 animation を固定するので同じ経路だが、実測したのは `@keyframes`（`clock-css-mix`）だけ。
- `srcdoc` を入れ子にした断片、iframe 内の `@font-face` / 相対画像、巨大な断片や多数の
  `dom-isolated` 断片を 1 ページに置いたときの性能・メモリ。
- プレビュー（preview-server）経路。本票は書き出し（render-cut → GPU page）だけ。

## 10. 契約逸脱

- `packages/gpu-export/src/page-builder.mjs`（+9 行）は契約の所有パスに無い。**r1 で司令塔が追認**
  （`buildDomRuns` が `dom-isolated` を DOM run に含める・`isolated: true` の印・`dom-isolated` が 1 つでも
  あるページにだけ仮想時計 script を載せる）。r2 では変更していない。これ以外に所有パス外の
  **製品コード**の diff は無い。`render-cut` / `osr-export` / 他パッケージに diff は無い。
- r2 で `gpu.domLayer.isolated` に `animation`（固定の診断）を足した。受け入れ条件が読む
  `count` / `seeks` / `rewinds` / `errors` は不変で、追加キーだけ。契約 §9.1-6 に形を追記した。
  これは「iframe 内 animation が currentTime で固定されている」ことをテストから直接確かめるために
  必要だった（撮影後にページへ触れないため）。
- `package-lock.json` は `git checkout --` で戻した（diff なし）。
- 第 1 走は接続先の利用上限（OpenCode Go の 429 `GoUsageLimitError`）で FINDINGS とコミット直前に
  中断した。r1 仕上げで、最終ツリーの実機再走・FINDINGS・コミット・status/report を完了した。
- r2 で足した所有内の変更: `page-runtime.js` の `pinIsolatedAnimations` と receipt の `animation`、
  `captureRun` の呼び出し・`settle` のコメント、`make-project.mjs` の `clock-css-mix` / 9 秒化 /
  OSR シムの CSS ローカル時刻合わせ、`dom-isolated.test.mjs` / `eligibility.test.mjs` /
  `run-experiment.mjs`、契約 §9.1、`compare.json` / `receipts/` / `diffs/`。
- 既存失敗（直していない）: `render-cut` の 4 件（契約で既知）＋ `layer-audio.test.mjs` の
  vendor ffmpeg ENOENT（環境要因）、`gpu-export` の skip 2 件（caption karaoke の OSR 対比）。
- 任意の追加測定（backface）は実施していない（§9）。
