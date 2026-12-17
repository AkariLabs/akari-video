# 部品ランタイム契約 v0 — 時刻 t に絵を 1 枚返す差し込み口

- 日付: 2026-10-21
- 状態: v0（実装済み。`packages/overlay-runtime/runtimes.mjs` が唯一の宣言）
- 対象: HTML 断片・3D・WebGPU・DOM 層など、タイムライン上の「絵を出す部品」の描き方

## 1. 位置づけ

タイムライン上の部品は、描き方（ランタイム）ごとに実装を持つ。本契約はその差し込み口を 1 つに固定し、
**新しい描き方を足すときに Eligibility や書き出しホストへ分岐を足さない**ことを目的にする。

| 役割 | 実装 |
|---|---|
| 宣言の正本 | `packages/overlay-runtime/runtimes.mjs` の `runtimes` 配列（1 エントリ = ランタイム 1 つ） |
| 書き出しホスト | `packages/gpu-export/src/page-runtime.js`（`config.runtimeTable` を走査する） |
| 書き出し前の門 | `packages/gpu-export/src/eligibility.mjs`（表の `accepts` / `classify` / `conditions` を読む） |
| プレビュー | `packages/preview-server`（`GET /runtimes.json` のマニフェストを読む） |
| 素材検査・入力束縛 | `packages/schemas` / `packages/render-cut`（同じ配列を読む） |

既存の `three` / `glass` / `vgpu` / `world` と、宣言を持たない HTML を描く `dom` がこの表に載る。
字幕は当面、専用の描画（スプライト / 単語タイル）のままとし、この表には載せない。
将来 `video` / `lottie` / `rive` / `hyperframes` / `remotion` / `shader` を足すときも、表のエントリ 1 つで受ける。

## 2. ランタイムの形（v0）

```ts
interface RuntimeEntry {
  id: string;                                  // "dom" | "three" | "vgpu" | "world" | "glass" | 将来の id
  declaration: { attr: string } | "default";   // 断片内の <script type="application/json" data-akari-*-scene>
                                               // "default" = 宣言を持たない HTML（dom だけ）
  capabilities: {
    alpha: "premultiplied";                    // 出力は常に premultiplied RGBA
    determinism: "bitwise" | "tolerance";      // 同一機 2 走の保証。既定は tolerance
    readback: "none";                          // ランタイム内で CPU 読み戻しをしない
    audio: "none";                             // 部品は音を出さない（音は tracks[] の audio）
    size: "declared-box" | "stage";            // 宣言矩形か全面か。DPR は 1 固定
    time: "continuous" | { fps: [num, den] };  // どの t でも描けるか、素材の fps しか持たないか
    needs: { backdrop?: boolean };             // glass のように下の絵を入力に要るか
  };
  ready: "sync" | "async";                     // mount の後に inspect().status の ready を待つか
  conditions?: {
    eligibility?: { name: string; test: RegExp; kind: "external" | "dynamic"; rank?: number }[];
    layer?: string[];                          // DOM 層が許す条件
    isolated?: string[];                       // 同一オリジン iframe + 仮想時計で描ける条件（既定は未使用・下記）
    isolatedSignals?: string[];                // 隔離を選ぶ合図（同じくフラグ有効時だけ）
    sampled?: string[];                        // 3D を毎コマ標本化できる条件
    composite?: string[];                      // 断片全体を転写できる条件
  };
  accepts(html: string, descriptor: unknown, ctx: HostContext): { ok: true } | { ok: false; reason: string };
  classify?(html: string, conditions: string[], ctx: HostContext):
    { classification: string; reason: string; capabilityUsed?: string[] } | null;
  scripts?: { path: string; when?: { nonEmptyArray: string } }[]; // ブラウザへ配るスクリプト
  browserGlobal?: string;                      // window.akari.<browserGlobal>
  host?: { mount?: string; frame?: string; draw?: string; afterMount?: string; afterDomMount?: string };
}
```

- **`capabilities` はホストが読む宣言**であり、実装の自己申告ではない。現行の値は
  `three` = `tolerance` / `declared-box` / `continuous`、`glass` = `tolerance` / `declared-box` / `continuous` /
  `needs.backdrop: true`、`vgpu` = `bitwise` / `declared-box` / `continuous`、`world` / `dom` = `tolerance` /
  `stage` / `continuous`。
- **`accepts` は fail-closed**。既定は `validate` を包み、エラーが 1 つでもあれば `ok: false` を返す。
  Eligibility は `accepts` が false の部品を先へ進めない。
- **`classify` はランタイム固有の分類**（3D の直描き / composite、vgpu の宣言検証、DOM の隔離判定など）。
  条件名だけでは決まらない判定を、Eligibility ではなくランタイム側に置く。例: `dom` の `classify` は
  条件 `css-3d-transform` だけでは degraded になる動く depth transform でも、裏返しカードの 8 条
  （`packages/gpu-export/src/flip-card.mjs` の `detectFlipCard`）を満たすときだけ `dom` +
  `flipCard: { cards }` を返す（2026-10-22・Station 2-c）。
- **`isolated` / `isolatedSignals` は既定で使わない**（2026-11-21）。`dom` の `classifyIsolated` は
  環境変数 `AKARI_GPU_DOM_ISOLATED=1` のときだけ隔離を返し、それ以外は `null` を返して従来の
  `classify`（分岐点 `567dbf132` と同じ degraded = 部品ベイクの候補）へ落とす。部品ベイク自体も
  既定では無効で（2026-12-17）、`AKARI_GPU_PART_BAKE=1` のときだけ候補が焼かれる。理由と既知の差は
  [gpu-export 契約 §9.1 / §14](./contract-2026-08-28-gpu-export-v0.md) が正本。Eligibility と書き出し前の
  予告は同じ関数を呼ぶので、予告と書き出しのエンジンは一致する。
- **`conditions` が条件表の正本**。ランタイム固有の正規表現と、DOM 層が使う条件集合はここにだけ書く。
  `conditions.eligibility` を省略したエントリは、`declaration.attr` から `<id>-runtime` を自動で作る。
- **`dom` は `declaration: "default"`**。断片から宣言を読まず、ブラウザへスクリプトも配らない
  （`browserManifest()` では `scripts: []`、`selector` は何にも一致しない `:not(*)`）。
- **`runtimeTable()`** がホストへ渡す JSON（関数を含まない）。`hooks` は文字列名で、page-runtime 側の
  実装表を引く。`ready` と `browserGlobal` も載り、ホストはランタイム実体を `window.akari.<browserGlobal>`
  から引いて `inspect(container)` を待つ。テスト専用のランタイムは `withRuntimes([...runtimes, entry])` で差し込み、
  製品の配列には残さない。`browserManifest()`（preview-server の `GET /runtimes.json`）も `ready` と
  `capabilities` を返し、プレビューは書き出しと同じ判断材料で待つ。
- **`ready` はホストの待ち方を決める**。`"sync"` は mount（最初の `render(container, 0)`）の後すぐ描く。
  `"async"` は mount の後、そのランタイムの**各 record** の `inspect(container).status` が `"ready"` に
  なるまで待ってから最初の `seek` / 描画へ進む（page-runtime の `waitForRuntimeReady` 1 本）。
  `"error"` は即 throw（three は従来どおり `threeError` の marker を run.json へ復元）、
  ready にならないときは **timeout で失敗**する（既定 30 秒・`AKARI_RUNTIME_READY_TIMEOUT_MS` で上書き・
  エラー文に runtime id と overlay id）。`inspect` を持たないランタイムを async にしたときは待たず、
  run.json の warnings に 1 行残す。固定回数の rAF 待ちを待ち方にしない。

## 3. 規律（ランタイムが守る約束）

1. **時計は t だけ**: `Date.now` / `performance.now` / `requestAnimationFrame` / `setTimeout` /
   `setInterval` で自走しない。ホストが渡す時刻だけで描く。
2. **同じ t は同じ画素**: 逆シークを含めて同じ入力から同じ出力を得る。vgpu の固定ステップ +
   reset/replay と同じ規律。
3. **中身は手元に閉じる**: 書き出し中にネットへ出ない。外部 URL・外部フォントは `accepts` が拒み、
   ホストが取り込む。
4. **準備が済んでから描く**: `mount` が resolve するまで `seek` しない。フォント・画像・デコーダ・
   glTF の ready を内部で待つ。固定回数の rAF 待ちを契約にしない。内部で待つランタイムは表の
   `ready: "async"` を名乗り、ホストは `inspect().status === "ready"` を待つ（§2）。**three は async**
   （glTF・texture・text フォントを mount 後に読む）。`dom` と `vgpu` は mount の中で wait を終える
   `"sync"` のまま。
5. **読み戻しゼロ**: `getImageData` / `readPixels` / `toDataURL` / `VideoFrame.copyTo` を使わない。
   ホストの trap で検出する（[gpu-export 契約](./contract-2026-08-28-gpu-export-v0.md) §4）。
6. **音を出さない**: `<audio>` / AudioContext を作らない。音は共通の音の計画へ置く。
7. **配置・不透明度・keyframes・blend・LUT・トランジションはホストの責務**。ランタイムは自分の箱の中
   だけを描く。
8. **失敗は型つき**: capability 不足・準備 timeout・device lost は `inspect().status: "error"` と
   `reason` で返す。空の絵や前コマの再利用で成功を装わない。

## 4. 時間の物差し

- 正本は**出力の整数コマ番号** + 有理数 fps（`[30000, 1001]` など）。部品の局所秒は
  `frameIndex / fps - start`。
- `time: "continuous"` のランタイムはどの t でも描ける。`time: { fps }` の素材（動画・外部で焼いた
  部品）は、ホストが 1 か所で「出力コマ → 素材コマ」を決める（既定 = 最近傍）。
- 音は `t0〜t1` の波形を共通の音の計画が持ち、合成はホストが行う。

## 5. 出口（出力・画質・色）

- 出力は edit.json の `output`（幅・高さ・fps・色域）で 1 つ。ランタイムは `size` を名乗るだけで、
  配置・拡縮はホストが行う。
- 解像度に縛られない部品（`dom` / `three` / `vgpu`）は**出力の解像度で**描く。プレビューの縮小版で
  描かない。画素が決まっている素材（動画・焼いた部品）が出力より小さければ、書き出し前の門で
  「拡大されます」と警告する。
- 色空間は Rec.709 / premultiplied alpha に統一する。

## 6. 書き出し前の門

- **静的**: `accepts` の結果（部品ごとの理由つき）/ 外部参照 / `<video>`・`<audio>` / 自走時計 /
  未登録ランタイム / 不正宣言。条件表は `runtimes.mjs` の宣言から `buildConditionTables()` が組み立てる。
- **動的**: 代表 3 コマを 2 回描いて同じ絵（`capabilities.determinism` の許容内）になるか。
- 通らない部品は「どこが・なぜ・どう直すか」を作者へ返す。直せない部品は前もって動画に焼く（§7）。
- **静的の門は `edit-lint` の `v2.export-*` 規則**（2026-10-22 追加）。判定は render-cut の
  `predictExportEngine`（`packages/render-cut/src/export-gate.mjs`）と同じ関数・同じ入力
  （字幕の計画・`embedFragmentAssets` 済みの overlay HTML・Station 6 の能力キャッシュ）を共有し、
  `--engine auto` が選ぶエンジン、ベイク対象の id、全体 OSR に落ちる理由を保存時 / 書き出し前に
  予告する。既存の外部参照の指摘（`external.mjs` / `overlays.mjs`）とは役割を分け、この規則は
  「その結果どう出るか」だけを言う。verdict は変えない（degraded / unsupported は warning、
  予告の 1 行は info）。この予告は npm 配布版の `akari lint` でも同じに出る（vendor 閉包には
  export-gate と選別（`part-bake-select.mjs`）だけを同梱し、焼き器と Electron 系は入れない）。
  有効な `output.look`（LUT）とベイク対象が共存するときは `bake-lut-conflict` で全体 OSR を
  予告する（2026-12-17 追記・B3。詳細は gpu-export 契約 §3 / §14.1）。
  部品ベイクは既定で無効（2026-12-17 オーナー裁定）。環境変数 `AKARI_GPU_PART_BAKE=1` のときだけ
  `selectBakeCandidates` が候補を返し、それ以外は理由コード `part-bake-disabled` で候補を空にして
  全体 OSR を予告する（詳細と既知の差は gpu-export 契約 §14）。

## 7. 焼く（ベイク）

**既定では無効**（2026-12-17 オーナー裁定）。環境変数 `AKARI_GPU_PART_BAKE=1` を明示したときだけ、
直せない部品（Chromium の版で崩れる CSS 3D など）を、保存時 / 書き出し時に専用の窓で色 + マスクの
動画に焼き、`video` 部品として載せる。フラグ無しの `--engine auto` は全体 OSR に落ちる。
元の断片・レシピの hash が変われば焼き直す（キャッシュ）。AI 生成は非決定・有償なので自動では
焼き直さない。既定無効の理由（Astra 6.3 r2 の B4 一部・B5 一部・B10・B11・B12）と既知の差
（B4 / B10 / B11 / B12、および B3 の LUT 退避）、手順と receipt は
[gpu-export 契約](./contract-2026-08-28-gpu-export-v0.md) §14 を正本とする。

## 8. ランタイムの足し方（noop を例に）

新しい描き方は、**ランタイム 1 ファイル + 表の 1 エントリ**で足す。Eligibility と page-runtime は
編集しない。以下はテスト専用の `noop`（1 枚の透明 canvas を返すだけ）の実例。

1. ブラウザ実装を `packages/overlay-runtime/src/<id>-runtime.js`（テストは
   `test-harness/fixtures/noop-runtime.js`）に置く。`render` / `inspect` / `dispose` を公開し、
   レジストリへ登録する。

   ```js
   (() => {
     const entry = {
       id: "noop",
       selector: 'script[type="application/json"][data-akari-noop-scene]',
       render(container) {
         let canvas = container.querySelector("canvas[data-akari-noop]");
         if (!canvas) {
           canvas = document.createElement("canvas");
           canvas.width = canvas.height = 1;
           canvas.dataset.akariNoop = "";
           container.appendChild(canvas);
         }
         canvas.getContext("2d").clearRect(0, 0, 1, 1);
       },
       inspect: () => ({ status: "ready" }),
       dispose(container) { container.querySelector("canvas[data-akari-noop]")?.remove(); },
     };
     window.akari = window.akari || {};
     window.akari.noopRuntime = entry;
     if (window.akari.runtimes) window.akari.runtimes.register(entry);
     else (window.akari.pendingRuntimes ??= []).push(entry);
   })();
   ```

2. `runtimes.mjs` にエントリを 1 つ足す。`capabilities` と `accepts` は必須、`classify` は
   既定（`degraded`）から変えたいときだけ書く。`conditions` を省略すれば
   `data-akari-noop-scene` を条件名 `noop-runtime` として自動で表に載る。

   ```js
   {
     id: "noop",
     declaration: { attr: "data-akari-noop-scene" },
     browserGlobal: "noopRuntime",
     scripts: [{ path: "test-harness/fixtures/noop-runtime.js" }],
     capabilities: {
       alpha: "premultiplied", determinism: "bitwise", readback: "none",
       audio: "none", size: "declared-box", time: "continuous",
     },
     ready: "sync",
     accepts: () => ({ ok: true }),
     classify: () => ({ classification: "noop", reason: "noop-scene" }),
   }
   ```

3. 断片に `<script type="application/json" data-akari-noop-scene>{}</script>` を置く。
   Eligibility は `noop` エントリとして返し、page-builder は `runtimeParts.noop` と
   `manifest.runtimes` に載せる。`browserManifest()` の `scripts` に配布スクリプトが現れる。
4. 実装の検収は、既存の golden / sha256 を**更新せずに**通すこと。表の追加だけで
   既存ランタイムの出力が 1 バイトでも変わったら、挙動が変わったとして扱う。
5. テスト専用のエントリは `withRuntimes([...runtimes, entry])` で差し込む。製品配列には残さない。
   非同期 ready の実例は `test-harness/fixtures/noop-async-entry.mjs` + `noop-async-runtime.js`
   （`ready: "async"`・400 ms 後に ready になり、ready 後だけ箱を塗る。`ready: "sync"` に偽装すると
   待ちが効いていることが空のコマで分かる）。
