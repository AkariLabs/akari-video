# 2026-10-21-part-bake-cache — 部品ベイクの内容アドレスキャッシュ（Station 5-b）

Station 5 の 11 部品 fixture（1080p30・12 秒）を `--engine auto` で 4 走し、2 走目が bake 4 本を
すべてキャッシュヒットで済ませること、ヒットしても最終 mp4 が 1 走目とバイト一致すること、
断片を 1 語変えた 3 走目はその 1 本だけミスすること、`--bake-cache off` は 4 本とも焼くことを
実機で確かめた。判定は `runs.json` の `compare.checks`（全 8 項目 PASS）と `receipts/R*.json`。

## 結論

- **② は bake 4 件すべて `cache: "hit"`**。ヒット 1 本の `ms` は 15–31 ms、**bake 段の所要は
  196 ms**（① は 75,935 ms）。4 本の mov は ① と同一 SHA-256（`df634618…` / `fc757edf…` /
  `06f83c35…` / `1d2d835b…`）。
- **① と ② の mp4 は SHA-256 一致**（`8e128786…393a`・10,083,415 B）。ヒットは焼かずに同じ mov を
  使うので、出力は 1 バイトも変わらない。
- **③ は backface だけ `miss`（16.7 秒焼き直し）・他 3 件は `hit`**。mp4 は `8704291033…` に変わり、
  変わったのは backface の文字だけ（キャッシュキーが html の変更を拾った）。
- **④ `--bake-cache off` は 4 件すべて `off`**。bake 段 76,042 ms（① の 75,935 ms と同等）で、
  mp4 は ① と SHA-256 一致（`8e128786…393a`）。
- **ミス経路の出力は Station 5 と不変**。① の mp4 は Station 5 の ②（`8e128786…393a`）と一致。

## 測定結果

| 走 | 内容 | bake の cache | bake 段 | 全体 | mp4 SHA-256 |
|---|---|---|---:|---:|---|
| R1 | ① `--engine auto` 1 走目 | static/nested/backface/video-part = **miss** | 75,935 ms | 151.4 s | `8e128786…393a` |
| R2 | ② `--engine auto` 2 走目 | 4 件すべて **hit**（31 / 23 / 19 / 15 ms） | **196 ms** | 71.4 s | `8e128786…393a` |
| R3 | ③ backface の文字を `FRONT` → `FRONTIER` | 3 件 **hit** / backface **miss** | 17,020 ms | 58.2 s | `8704291033…6930` |
| R4 | ④ `--bake-cache off` | 4 件すべて **off** | 76,042 ms | 153.9 s | `8e128786…393a` |

- 環境: macOS arm64 / Node v26.3.0 / Electron 39.8.7 / ffmpeg 8.1.1。load gate は各走の前に
  1 分 load（整数部）< 24 を満たした（`runs.json` の `runs[].load`）。
- ④ の前に ③ の 1 語変更を元へ戻している（fixture の作り直しではなく 1 ファイルの復元）。
  ① と同じ入力で off を測るための処置で、`runs[].before` に残した。
- `②` の全体 71.4 s は bake 以外（GPU 描画・encode・verify）が支配的。bake 段は 196 ms。

## キーと保存（実装の要約）

- 置き場 `<project>/.akari/cache/part-bake/<key>.mov` + `<key>.json`。sidecar は
  `{ version: 1, key, overlayId, sha256, bytes, frames, electron, createdAt }`。
- キーは `BAKE_CACHE_VERSION=1` / 派生 edit / その overlay の embedded html / 参照する project 内
  ファイルの sha256 / Electron の絶対パス + `readElectronVersion` / `totalFrames` / `startFrames` /
  `durationFrames` / `fps` / 出力 width・height の正規化 JSON の sha256。
- `opacity` / `blend` はキーに入れない（焼かずにレイヤー合成側で当てる）。project の絶対パス・時刻も
  入れない。
- ヒット条件は mov と sidecar の存在・sidecar.sha256 = mov の実 hash・frames = 今回の totalFrames。
  壊れた mov は使わない。
- 参照が 1 つでも解決できない・root 外・読めない断片はキーを作らず、焼いても保存しない（fail-safe）。
- 進捗は `PROGRESS stage=bake overlay=<id> status=cache-hit ms=<n>`（ミスは従来の start / end）。
  `R2.log` の先頭 6 行がヒット 4 件、`R3.log` は backface だけ start / end になっている。
- `.akari/cache/part-bake/` は**いつ消してもよい**（上限・LRU は後続）。消せば次回ミスとして
  焼き直すだけ。既存の `prepareAlphaLayers` が同じディレクトリへ `<key>.color.mp4` /
  `<key>.mask.mp4`（matte の既存キャッシュ）も書くが、これらも一緒に消してよい。

## 再現

```sh
node scripts/build-fixture.mjs --lab <internal>/lab/gpu-coresidence --out fixture-work
node scripts/run.mjs --lab <internal>/lab/gpu-coresidence --rebuild
```

`scripts/run.mjs` が 1 回だけ fixture を作り、R1→R2→R3→R4 を順に走らせて `runs.json` と
`receipts/` を書く（`receipts/` の絶対パスは `<public>` / `<evidence>` / `<fixture>` / `<home>` /
`<lab>` に置換）。`fixture-work/` と `logs/` は gitignore。fixture の生成は Station 5 の
`../2026-10-21-part-bake/scripts/build-fixture.mjs` をそのまま使う。
