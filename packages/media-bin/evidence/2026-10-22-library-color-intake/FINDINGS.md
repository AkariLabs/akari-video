# ライブラリ参照の色の取り込み — 実機検証（Station 10-c / task 2026-10-22-library-color-intake）

実機: Electron **39.8.7**（Chromium 142.0.7444.265・ANGLE Metal / Apple M1）、Node v26.3.0、
ffmpeg / ffprobe 8.1.1。fixture は 10-b と同じ 1920×1080 / 30fps / 4 秒・既知 RGB パッチ 8 色で、
`scripts/prepare.mjs` が再生成する（S3 の sha256 は 10-b と一致: `8cb950a9…`、S5 も `86c3e7a9…`）。
**違いは project 内に実体を置かず、一時のライブラリ root（`fixture-work/library`）の
`video/intro/` に置き、`sources[].path = assets/video/intro/S3.mp4` を
`.akari/asset-references.json`（category `video` / id `intro`）で束縛したこと。**
測定は t = 1.0 s（frame 31・1 始まり）のパッチ中心 16×16 平均。指標は 0-c と同じ
「8 パッチの平均 RGB の |ΔR|+|ΔG|+|ΔB| / 3 の平均」。

## 結論

1. **① S3（タグなし H.264）を library 参照のまま `--engine auto` で描き、差 ≤ 1.3 を満たす**。
   派生物（BT.709 limited のタグ付きサイドカー）との差は **0.458**（10-b の project 内素材と同値）。
   出力 frame 31 の PNG は 10-b の `S3-auto-frame31.png` と **sha256 が一致**
   （`3f0871cc9674fe52…`）— library 経由でも画素は project 内素材と同一。
2. **② S5（ProRes 422）は library 参照のまま `--engine auto` で完走**。receipt の
   `provenance.color_intake[0]` は `role: "proxy:main"` / `scope: "library"` /
   `library_root`（fixture-work/library）、入力 `source:main` も `scope: "library"` で
   ライブラリ実体（sha256 `86c3e7a9…`・5,327,694 B）を指す。ffmpeg（proxy）との差は **0.542**。
3. **③ ライブラリ root は不変**。root を `chmod -R a-w`（mode 555）にして描き、前後の
   ファイル一覧 + 各ファイル sha256 が一致、元ファイルの sha256 / bytes も intake 前後で不変。
   書き込みが起きれば EACCES で落ちる状態で完走した。
4. **派生物は project 側だけ**。S3 は `.akari/cache/media/S3.36aaa8752471.tagged.mp4`
   （21,565 B）、S5 は `.akari/cache/media/S5.ff46e8841c09.color-proxy.mp4`（17,664 B）。
   project の `assets/` は空のまま（宣言パスだけを持つ）。キャッシュ鍵は 10-b と異なる
   （ライブラリ実体の sha256 + mtime。同じ実体なら 2 回目は `cached`）。

## 表: ffmpeg（intake 後）との平均絶対差

| 素材 / 経路 | vs intake ffmpeg | vs 元ファイル ffmpeg |
|---|---:|---:|
| S3 library → auto（GPU / WebCodecs） | **0.458** | 6.917 |
| S5 library → auto（proxy 経由） | **0.542** | 0.875 |

## receipt（`<project>/.akari/reports/render-receipts/<digest>.json` の写し）

- `receipts/S3-render-receipt.json`: `provenance.color_intake[0]` = `media-tagged:main` /
  `scope: "library"` / `library_root: "<fixture-work>/library"`、inputs の `source:main` は
  `assets/video/intro/S3.mp4` + `scope: "library"` + sha256 `8cb950a9…`。
- `receipts/S5-render-receipt.json`: 同 `proxy:main` / `scope: "library"`、
  入力 `source:main` は `assets/video/intro/S5.mov` + `scope: "library"` + sha256 `86c3e7a9…`。
- 絶対パスは `<project-S3>` / `<project-S5>` / `<fixture-work>` に置換した（`compare.json` も同じ）。

## 手順（再現）

```sh
cd <public-worktree>
E=packages/media-bin/evidence/2026-10-22-library-color-intake
W=$E/fixture-work
AKARI_HOME=$W/home AKARI_LIBRARY_ROOT=$W/library node $E/scripts/prepare.mjs
chmod -R a-w $W/library
caffeinate -i env -u AKARI_OSR_ELECTRON -u AKARI_EXPORT_ALLOW_DESKTOP -u AKARI_FORCE_GPU \
  AKARI_HOME=$W/home AKARI_LIBRARY_ROOT=$W/library \
  node packages/render-cut/bin/render-cut.mjs $W/project/S3 --engine auto --out out/S3-auto.mp4
caffeinate -i env -u AKARI_OSR_ELECTRON -u AKARI_EXPORT_ALLOW_DESKTOP -u AKARI_FORCE_GPU \
  AKARI_HOME=$W/home AKARI_LIBRARY_ROOT=$W/library \
  node packages/render-cut/bin/render-cut.mjs $W/project/S5 --engine auto --out out/S5-auto.mp4
node $E/scripts/measure.mjs
```

- Electron は同時 1・load gate（1 分 load の整数部 < 24）を通してから。実測 3.06。
- `out/` と `fixture-work/` は `.gitignore`。コミットする PNG は 2 枚（各 ≤ 100 KB）。

## 注意（次に触る人へ）

- ライブラリ root に書かない不変条件は、テスト側では `chmodTree(0o555)` で EACCES を踏ませて
  固定している（`packages/media-bin/test/color-intake-library.test.mjs`）。
- preview は `target: "proxy"` で `sources[].proxy` に派生物を入れる（timeline の `clips[].src` は
  宣言パスのまま）。書き出しは `sources[].path` を差し替えるが、どちらも実体解決が先。
- `resolveInput` を省略した呼び出し（project 内素材）は従来と同一結果（byte 不変テストあり）。
- lint の色 warning は `--media` かつ実体を解決できたときだけ。解決できない参照は既存の
  「参照切れ」検査に任せ、色 warning を重ねない。
