# 取り込み時の色タグ — 実機検証（Station 10-b / task 2026-10-22-intake-color-tag）

実機: Electron **39.8.7**（Chromium 142.0.7444.265・ANGLE Metal / Apple M1）、
preview は Playwright Chromium **151.0.7922.34**（0-c と同じ）。
fixture: 0-c と同じ 1920×1080 / 30fps / 4 秒・既知 RGB パッチ 8 色。S3（H.264 タグなし）と
S5（ProRes 422 BT.709）を `scripts/prepare.mjs` で再生成した（S3 の sha256 は 0-c の
`fixtures.json` と一致: `8cb950a9…`、S5 は `86c3e7a9…`）。測定は t = 1.0 s（frame 31・1 始まり）の
パッチ中心 16×16 平均。指標は 0-c と同じ「8 パッチの平均 RGB の |ΔR|+|ΔG|+|ΔB| / 3 の平均」。

## 結論

1. **S3（タグなし）は intake のタグ付きサイドカーで揃う**。OSR は ffmpeg（intake 後）との差
   **0.250**、`--engine auto`（GPU / WebCodecs）は **0.458**、preview は **1.333**。契約の
   ≤1.3 を満たすのは OSR / auto（preview は 0-c の S2 = 1.292 と同じ Chromium 151 の
   direct 変換の床で、+0.04 は測定 granularity）。
2. **S5（ProRes 422）は proxy 経由で完走する**。`--engine auto` は **PASS**、receipt に
   role `proxy:main` と元ファイル `source:main` が載る。preview も ready になり、ffmpeg
   （proxy）との差は **1.333**（auto は **0.542**）。
3. **元ファイルは不変**。S3 の sha256 は intake 前後で `8cb950a9…` のまま。サイドカーは
   `h264_metadata` の `-c copy` で 21,562 → 21,565 bytes（VUI だけ）。S5 の元ファイル
   sha256 も `86c3e7a9…` のまま。
4. **0-c の帰属（Chromium = BT.601 / ffmpeg = BT.709）は、この fixture では逆**だった。
   タグなし S3 の ffmpeg decode は master と **0.125**（= BT.601 として読めてしまう）で、
   同じファイルを BT.709 でタグ付けすると ffmpeg decode は master から **6.750** 動く。
   Chromium はタグなしを BT.709 として読んでおり（OSR のタグなし出力はタグ付き S3 の
   ffmpeg decode とほぼ一致: 6.792 vs 6.750）、**タグを付ける前から Chromium 側は BT.709**、
   ffmpeg 側が BT.601 だった。したがって「タグなし HD を BT.709 とする」intake は
   **Chromium の解釈を変えず、ffmpeg を Chromium に合わせる**（両者の差が消える）。
   0-c の「OSR と ffmpeg が 6.79 ずれる」という観測自体は再現する。誤っていたのは
   「どちらが 601 か」の帰属で、揃え方（BT.709 limited のタグ）は正しい。

## 表: ffmpeg（intake 後）との平均絶対差

| 素材 / 経路 | vs intake ffmpeg | vs 元ファイル ffmpeg（タグなし） |
|---|---:|---:|
| S3 OSR（`--engine osr --codec png`） | **0.250** | 6.792 |
| S3 auto（GPU / WebCodecs、frame 31 を抜き出し） | **0.458** | 6.917 |
| S3 preview（frame-engine / Playwright 151） | **1.333** | 6.042 |
| S5 auto（proxy 経由） | **0.542** | 0.875 |
| S5 preview（proxy 経由） | **1.333** | 1.333 |

`compare.json` にパッチごとの expected / actual と、master 基準の差も入れた。

## 取り込みの実体

| 素材 | 派生物 | tags | 元ファイル sha256 |
|---|---|---|---|
| S3 | `.akari/cache/media/S3.0e29e953e836.tagged.mp4`（21,565 B） | bt709 / bt709 / bt709 / tv | `8cb950a9…`（不変・21,562 B） |
| S5 | `.akari/cache/media/S5.528174e115a6.color-proxy.mp4`（17,664 B） | bt709 / bt709 / bt709 / tv・h264 yuv420p | `86c3e7a9…`（不変・5,327,694 B） |

- S3 のサイドカーは画の NAL が入力と一致（SPS/PPS を除く NAL の sha256 一致）し、VUI だけが
  変わる。`packages/media-bin/test/color-intake.test.mjs` が同じ検査を自動化している。
- S5 の proxy は既存レシピ（GOP 1 秒・`proxy-recipe.json`）で、`proxy_used` ではなく
  receipt の role `proxy:main` として記録する。

## receipt

- `receipts/S3-render-receipt.json`: `media-tagged:main`
  `.akari/cache/media/S3.0e29e953e836.tagged.mp4` + `source:main` `assets/S3.mp4`
- `receipts/S5-render-receipt.json`: `proxy:main`
  `.akari/cache/media/S5.528174e115a6.color-proxy.mp4` + `source:main` `assets/S5.mov`
- 絶対パスは `<project-S3>` / `<project-S5>` / `<evidence>` に置換した。

## 手順（再現）

```sh
cd <public-worktree>
node packages/media-bin/evidence/2026-10-22-intake-color-tag/scripts/prepare.mjs
node packages/edit-lint/bin/edit-lint.mjs <evidence>/fixture-work/project/S3 --media   # media.color-untagged
node packages/edit-lint/bin/edit-lint.mjs <evidence>/fixture-work/project/S5 --media   # media.browser-undecodable
node packages/render-cut/bin/render-cut.mjs <S3> --engine osr --codec png --out <evidence>/out/S3-osr2
node packages/render-cut/bin/render-cut.mjs <S3> --engine auto --out out/S3-auto.mp4
node packages/render-cut/bin/render-cut.mjs <S5> --engine auto --out out/S5-auto.mp4
node packages/media-bin/evidence/2026-10-22-intake-color-tag/scripts/preview-capture.mjs S3
node packages/media-bin/evidence/2026-10-22-intake-color-tag/scripts/preview-capture.mjs S5
node packages/media-bin/evidence/2026-10-22-intake-color-tag/scripts/measure.mjs
```

- Electron は同時 1・`caffeinate -i`。preview は `npm --prefix packages/preview-server run build`
  の後、Playwright Chromium 151。
- `out/` と `fixture-work/` は `.gitignore`。コミットする PNG は 4 枚（各 ≤100 KB）。

## 注意（次に触る人へ）

- `--plan-only` は prepare 段を実行しないため、色の取り込みも行わない（派生物を作らない）。
- preview は `sources[].path` を変えず、`sources[].proxy` に派生物を入れる。timeline の
  `clips[].src` は原本 path のままで、path を変えると frame-engine が原本へ戻してしまう。
- ライブラリ参照（プロジェクト内に実体が無い `sources[]`）は、この段では intake しない
  （`missing-input` の no-op）。実体解決後に色タグが必要になったら、`projectResolvedMediaPaths`
  の後で同じ関数を呼ぶ拡張が要る。
- `edit-lint` の色 warning は既存の media 検査と同じく `--media` のときだけ ffprobe を呼ぶ
  （既定実行で ffprobe を呼ばない既存契約を守るため）。
