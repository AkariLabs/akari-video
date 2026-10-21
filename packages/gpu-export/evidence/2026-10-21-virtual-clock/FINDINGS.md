# 仮想時計の製品化 — 実測と検証（2026-10-21・Station 3）

- タスク: `2026-10-21-gpu-virtual-clock`
- ブランチ: `task/2026-10-21-gpu-virtual-clock`（公開リポ `AkariLabs/akari-video`、起点 `b91210605` = Station 2 の成果コミット）
- 公開 worktree: `<public>`
- 内部 worktree: `<internal>`
- 実装: r1（方式の実装・単体テスト・実機の初回比較。接続断でコミット直前に中断）→ r1 仕上げ（本票。最終ツリーで実機を再走し FINDINGS / コミットを完成）

## 0. 結論

- **自走時計（rAF / `setTimeout` / `setInterval` / `Date.now` / `performance.now`）と、inline `<script>` で
  1 回描く素の `<canvas>` が `dom-isolated` として GPU の DOM 層で描けるようになった。** 断片ごとに
  同一オリジンの `<iframe srcdoc>` を作り、その window の時計を断片の script より先に差し替え、
  コマごとに `seek(localMs)` で単調に進めてから `drawElementImage(root)` で写す。
- `--engine auto` で **`engine: gpu`**（`engine_requested: auto` / planned・adopted とも `gpu` / `gpu_forced` なし）、
  `gpuEligibility.summary.degraded: 0`。7 部品（自走時計 4・canvas 2・three 同居 1）のうち 6 部品が
  `dom-isolated`、three は従来の `three` 経路。
- OSR との **可逆コマの矩形 MAD は最大 0.000202（閾値 0.1）**、2 走の mp4 は **SHA-256 一致**
  （`fb154832…`）かつ全 240 コマの `framemd5` 一致。receipt は `isolated = { count: 6, seeks: 240,
  rewinds: 0, errors: [] }`。
- 参考値の**符号化込み全画面 MAD は最大 0.286098 / 平均 0.121962**（x264 と WebCodecs の圧縮差。
  受け入れ条件の判定には使わない。§6）。
- 製品の settle（実 rAF / `performance.now` / `chooseSettlePolicy`）と three・字幕の経路は変えていない。
  `page-runtime.js` の差分は `DomLayerRuntime` の mount / settle / captureRun の `dom-isolated` 分岐だけ。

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
  描く値を local time の純関数にする）。CSS アニメーションは従来どおり親の `getAnimations` で固定する
  （iframe 内の CSS アニメーションは親から見えないので対象外。§9 未測）。

`packages/gpu-export/src/page-runtime.js` の `DomLayerRuntime`

- mount: `entry.isolated === true` の entry は `insertAdjacentHTML` の代わりに `<iframe>` を 1 つ作る。
  `width` / `height` は出力サイズ（断片のフレーム）、`border:0; background:transparent;
  allowtransparency`、`sandbox` は付けない。`srcdoc` は「仮想時計 script → リセット CSS → 断片 HTML」の順。
  `iframe.onload` と `contentDocument.fonts.ready` を mount の完了条件に含める。
  ページに `dom-isolated` が 1 つも無ければ時計 script は埋め込まない（既存ページのバイトを変えない）。
- captureRun: 既存の `getAnimations` の pause / currentTime の**前**に、活性な `dom-isolated` entry だけ
  `seek((seconds - entry.start) * 1000)` を呼ぶ。区間外（開始前・終了後）は seek しない。
  settle は既存 policy の前に `contentDocument.body.getBoundingClientRect()` を 1 回読んで
  iframe 内の layout を確定させ、既存の sync-layout / raf2-paint-event へ渡す。
- receipt: `gpu.domLayer.isolated = { count, seeks, rewinds, errors[] }`。`errors` は仮想時計が握った
  例外の先頭 5 件（`window.error` / `unhandledrejection` / callback 例外）。

`packages/gpu-export/src/eligibility.mjs`

- `dom-isolated` を追加。`self-driving-clock` / `script-runtime` / `three-or-canvas-runtime`（three 宣言なし）を
  信号にし、条件が `DOM_LAYER_CONDITIONS` + この 3 つに収まる断片だけ通す。`<script src>` が 1 つでも
  あれば通さない。inline 本体が無い断片（コメント・JSON 宣言だけ等）も通さない（素の `<canvas>` は除く）。
- summary は従来のバケットを壊さないよう `dom-isolated` を `dom` に数える（receipt を読む既存コードの互換）。

## 2. 条件表の変更（before / after）

起点 `b91210605` の `eligibility.mjs` と最終ツリーの `eligibility.mjs` に、**同じ 7 断片 HTML** を渡して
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
| `three-scene` | `three` / `three-scene-sampled-composite` | 変更なし（`three`） |

summary: before = `{ three: 1, degraded: 6 }`（`eligible: false`）→ after = `{ three: 1, dom: 6, degraded: 0 }`
（`eligible: true`）。`<script src>`（相対 / `file://` / `http(s)://` / `data:`）と `type="application/json"` は
`eligibility.test.mjs` で従来の分類に固定した。

## 3. 単体テスト（L1）

`node --test --test-concurrency=1 packages/gpu-export/test/*.test.mjs`（Electron 同時 1・`caffeinate -i`）

- **661 tests / 659 pass / 0 fail / 2 skipped**（所要 24–26 秒）。実機の再走の前後 2 回とも同じ。
  - `virtual-clock.test.mjs`（新規 6 本）: タイマー順序（同時刻は登録順）・interval の再装填と
    rAF の timestamp = now・巻き戻しが no-op で数えられる・`new Date()` が epoch + now・
    callback 例外を記録して seek を続ける・iframe 相当の window に同じ時計が入る。
  - `dom-isolated.test.mjs`（新規・Electron を 2 プロセス起こす）: 4 ケース + canvas 2 の 6 断片を
    1 ページに置き、同じ 7 コマを 2 回描いた PNG が **SHA-256 一致**（3.9 秒）。
    mount 後の eligibility が `dom-isolated` 6 件・`degraded: 0`、`isolated` が
    `{ count: 6, rewinds: 0, errors: [] }`・`seeks >= 6` であることも assert。
  - skip 2 件は caption karaoke の OSR 対比（この環境の既存 skip。本票の変更と無関係）。
- `node --test --test-concurrency=1 packages/render-cut/test/*.test.mjs`: **876 tests / 870 pass / 5 fail / 1 skip**。
  契約の既知失敗 4 件（`captions-textstyle-v1` の `bake` TypeError・`captions.test.mjs` の
  `daihon-row-model.js` 不在・`glass-runtime` / `vgpu-sheet` の hash 不一致）に加えて、
  `layer-audio.test.mjs` が `packages/media-bin/vendor/darwin-arm64/ffmpeg` の **ENOENT** で落ちる。
  このバイナリは `.gitignore` 済み（`packages/media-bin/.gitignore: /vendor/`）で作業ツリーに無く、
  本票の変更とは無関係の環境要因。**どれも直していない**（所有外・既存失敗）。
- `npm run check:docs-sync` / `npm run check:skills-index`: drift なし。
- `dom-layer.test.mjs`（既存 `dom` 経路・settle 計測）は緑のまま。`insertAdjacentHTML` 経路の退行なし。

## 4. 実機（Electron 39.8.7・1920×1080・30fps・8 秒・240 コマ）

`node packages/gpu-export/evidence/2026-10-21-virtual-clock/scripts/run-experiment.mjs`
（`AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` はすべて未設定）

| run | engine requested | engine | planned / adopted | gpu_forced | degraded | isolated | 所要秒 | load(1 分) at start |
|---|---|---|---|---|---|---|---|---|
| `auto-1` | auto | **gpu** | gpu / gpu | なし | **0** | `{count:6, seeks:240, rewinds:0, errors:[]}` | 5.410 | 3.758 |
| `auto-2` | auto | **gpu** | gpu / gpu | なし | **0** | `{count:6, seeks:240, rewinds:0, errors:[]}` | 4.599 | 4.258 |
| `osr-1` | osr | osr | osr / osr | — | — | —（OSR に GPU の domLayer は無い） | 12.993 | 4.181 |

load average（1 分）は走行前 `2.954` → 走行後 `4.184`（load gate の「整数部 < 24」内）。
`warnings` は auto 2 走とも空。`isolated.seeks: 240` は 6 断片 × 40 コマ（8 秒 × 30fps の全区間）。

## 5. 可逆コマの矩形 MAD（部品 × コマ）

判定は**可逆コマ**: GPU は capture 経路の PNG、OSR は `--codec png` の連番。GPU capture は
OSR と同じ順序で**全 240 コマ**を進めてから 13 コマを比べる（仮想時計は「どのコマを取ったか」で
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

- **`clockRectMaxMad = 0.000202`**（4 つの自走時計の最大）・`allRectMaxMad = 0.000202`（7 部品）・
  閾値 0.1 → **PASS**。差は `clock-raf` の移動する角丸カードの AA 画素（最大チャネル差 1・
  over-8 は 0%）だけで、他の 6 部品は 13 コマすべて 0。
- 参考: 可逆コマの**全画面** MAD は最大 0.000033（ほぼ 0）。生の差分はほぼ黒なので、証拠 PNG は
  視認用に 255 倍した（`amplification: 255` を compare.json とファイル名に明記）。
- 差分 PNG は 6 枚（`diffs/`）。全 6 枚が **100 KB 以下**（1,217–8,591 bytes）、生 rgb24 の行ストライドは
  **幅**（高さではない）、書き出した PNG を ffmpeg で同じサイズに decode し直して元画素と **byte 一致**を
  assert している（不一致・100 KB 超・6 枚超はスクリプトが throw する）。

## 6. 符号化込み全画面 MAD（参考・判定には使わない）

符号化済み mp4（GPU = WebCodecs / OSR = x264）同士を同じ 78 コマで比べた値。

- **max 0.286098 / mean 0.121962**（over-8 の最大 0.801%）。可逆コマでは 0.000033 なので、差のほぼ全部が
  符号化差。Station 2 は符号化込みで max 1.675257（閾値 2.0）だった。**符号化込みでは 0.1 に届かない**
  ため、受け入れ条件の「矩形 MAD ≤ 0.1」は可逆コマで判定する（§7-1）。

## 7. 第 1 走が自分で見つけて直したこと

1. **符号化込みの mp4 同士では矩形 MAD 0.1 に届かない。** x264 と WebCodecs の圧縮差で 1〜3 出る
   （Station 2 は符号化込み全画面で 1.675）。そこで**可逆のコマ**で比べる方式に変えた: GPU は capture
   経路の PNG、OSR は `--codec png` の連番。符号化込みの全画面 MAD は参考値として別に出す（§6）。
   受け入れ条件の「矩形 MAD ≤ 0.1」は可逆コマの値で判定する。
2. **OSR 側で時計部品が約 0.3 秒（30fps で 9 コマ）進んでいた**（timeout 32・datenow 84 の大きな MAD の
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
   `.html` にすると 7 断片が基準線に混入する。`.fragment` は走査対象外。あわせて、`render-cut` /
   `edit-lint` が生成する `project/.akari/reports/*.html`（と `project/exports/*.mp4`）は
   `run-experiment.mjs` の最後に消し、`project/exports/` は fixture の `.gitignore` に足した。
   **既存テストは変更していない**（`git diff --stat` に `test/force-eligibility.test.mjs` は無い）。
   ※ 引き継ぎ時点のツリーには前走の `.akari/reports/*.html` が残っていて、このテストが 2 件の
   余分な `.html` で落ちていた。本票で上記の後片付けを入れて緑に戻した。

## 8. SHA-256

| 対象 | SHA-256 |
|---|---|
| `fixture-work/outputs/auto-1.mp4` | `fb15483291fdef32f8d95d9c5b4dbb5d4d9cc36de95aca0d4b11f885e02102df` |
| `fixture-work/outputs/auto-2.mp4` | `fb15483291fdef32f8d95d9c5b4dbb5d4d9cc36de95aca0d4b11f885e02102df`（auto-1 と一致） |
| `fixture-work/outputs/osr-1.mp4` | `6688812f9cc79e9487eadc20fa70c3a2620d8b71f537838beee90681ba45800c` |
| 全 240 コマ `framemd5`（auto-1 = auto-2） | `03cf759bfef99aa77ec6d31d4d8ea5b573843b3ce1bc6da8d11d9c87f1189b52` |

`auto-1` / `auto-2` / `osr-1` の mp4 SHA は、前走（同じコード・別プロセス・別時刻）の compare.json と
同一だった（`fb1548…` / `6688…`）。もう 1 段の再現性の証拠として残す。

証拠ファイル:

| ファイル | SHA-256 |
|---|---|
| `compare.json` | `513d47b750ae6e3bb24570364f5bab027ae543e8a04d2b31f48e55e9b2be6520` |
| `receipts/auto-1.json` | `edaf65b302b207916cc62b2ca2879c993bbc21f29c131aee6f62bae5c6655b45` |
| `receipts/auto-2.json` | `07b16f49f6f36a6d23a3ffbc3f6084cd22d48e320e27bb57d2f2552a0c6a7d83` |
| `receipts/osr-1.json` | `654d85b9a41a37eb7e71a8a994b56954ac95ad3e0950de8f0d1a48b3ec0c6aef` |
| `diffs/frame-000-clock-raf-osr-vs-gpu.png` | `6f07e1c3957614c216c41557777997c9cc0dfdd6a06a25b1ed207c12d27899b7` |
| `diffs/frame-002-clock-raf-diff-x255.png` | `f22e04e5d47c04c7c5079a9d57d7e7f447c19162fe6f8c9d268226820c673666` |
| `diffs/frame-022-clock-raf-diff-x255.png` | `7fdef8b0baaecf03cc76d36ce10c80b2234358371adac6ceccc93bc13cdfceb0` |
| `diffs/frame-024-clock-raf-diff-x255.png` | `e6630d7d3648a33821fa6caf2e91eac1829669ab892c907c5228d7702e6f1764` |
| `diffs/frame-060-clock-datenow-osr-vs-gpu.png` | `3ad3cc20af8d92ba139e82de5cc83ef222aad0dc039364d1a0bf9f44f5b36e3e` |
| `diffs/frame-090-script-dom-rewrite-osr-vs-gpu.png` | `740ea19c2867e83b1f1c313555f9aadff68de159b2262f92ac1dbbe4d8a7da7f` |

## 9. 未測（この票では測っていない）

- `<script src>` の `dom-isolated` 化。相対 / `file://` / `http(s)://` / `data:` のすべてを fail-closed のまま
  分類テストで固定しただけで、iframe への取り込みは実装も実測もしていない。
- `<video>` / `<audio>` を含む断片（`media-element` で `degraded` のまま）。
- world / glass / vgpu 宣言との同居（宣言型 runtime は従来の分類のまま）。
- **backface（`backface-visibility: hidden`）の iframe 内測定**（任意の追加測定）。本票では実施して
  いないので、iframe の中なら効くかは不明。Station 2 の後続で移すかの判断材料にはなっていない。
- iframe 内の CSS アニメーション / transition / WAAPI の seek。親の `getAnimations` は iframe を
  覗かないため、これらは仮想時計の対象外（`dom-isolated` の断片は自前の rAF で描くのが前提）。
- `srcdoc` を入れ子にした断片、iframe 内の `@font-face` / 相対画像、巨大な断片や多数の
  `dom-isolated` 断片を 1 ページに置いたときの性能・メモリ。
- プレビュー（preview-server）経路。本票は書き出し（render-cut → GPU page）だけ。

## 10. 契約逸脱

- `packages/gpu-export/src/page-builder.mjs`（+9 行）は契約の所有パスに無い。**司令塔が本票で追認**
  （`buildDomRuns` が `dom-isolated` を DOM run に含める・`isolated: true` の印・`dom-isolated` が 1 つでも
  あるページにだけ仮想時計 script を載せる）。これ以外に所有パス外の**製品コード**の diff は無い。
  `render-cut` / `osr-export` / 他パッケージに diff は無い。
- `package-lock.json` は `git checkout --` で戻した（diff なし）。
- 第 1 走は接続先の利用上限（OpenCode Go の 429 `GoUsageLimitError`）で FINDINGS とコミット直前に
  中断した。本 r1 仕上げで、最終ツリーの実機再走・FINDINGS・コミット・status/report を完了した。
- 実装中に足した所有内の変更: `run-experiment.mjs` の後片付け（§7-4）と所要秒 / load / 符号化込み MAD /
  差分 PNG の生成、fixture の `.gitignore` への `project/exports/` 追加、`make-project.mjs` の古い
  コメント修正（§7-3）。
- 既存失敗（直していない）: `render-cut` の 4 件（契約で既知）＋ `layer-audio.test.mjs` の
  vendor ffmpeg ENOENT（環境要因）、`gpu-export` の skip 2 件（caption karaoke の OSR 対比）。
- 任意の追加測定（backface）は実施していない（§9）。
