# @akari-video/akari-tools

`akari media` の入出力契約は [`docs/contract-2026-08-29-media-inspect-cli-v0.md`](../../docs/contract-2026-08-29-media-inspect-cli-v0.md) を参照してください。

- `akari media probe <target>` — コンテナ、映像・音声ストリーム、内容ハッシュを調べる。
- `akari media grab <target> -t <time…>` — 指定した source 時刻の静止画を取り出す。
- `akari media filmstrip <target>` — 素材全体の流れをコンタクトシートにする。
- `akari media waveform <target>` — 波形、無音区間、ラウドネスを調べる。
- `akari media transcribe <target>` — ローカル既定の時刻付き文字起こしを返す。
- `akari media transcribe-diff <target> [--engines a,b,c]` — 最新のエンジン別文字起こしを文字単位で比較し、`diff.json` と JSON 要約を返す。句読点だけの差は除外し、1 エンジンなら比較を省略する。
- `akari media transcribe-cuts <target> [--basis b] [--silence-min 0.45] [--silence-break 3.0] [--silence-keep 0.15]` — フィラー・言い直し・無音・未認識を `cuts.json` に候補として保存し、JSON 要約を返す。既存の採否を引き継ぎ、手直しした字幕に重なる候補は既定 OFF にする。
- `akari media audio-level <projectDir>` — `gain_db` 未指定の音声素材を測り、役割別の提案値を表にする。`--write` で `edit.json` へ数値を保存し、`--json` で JSON 配列を返す。
- `akari geo terrain --bbox <西,南,東,北> --out <dir>` — 国土地理院の標高・写真タイルを結合し、`heightmap.png`・`texture.png`・`terrain.json` を作る。出典表示は [`docs/guides/geo-terrain.ja.md`](../../docs/guides/geo-terrain.ja.md) を参照。
- `akari tools localize-external <project> [--apply]` — 断片の外部 URL（`http(s):` / `//`）を project 内へ取り込む（下の節）。

## 外部 URL の取り込み（`akari tools localize-external`）

書き出し・lint・プレビューはネットへ出ない（方針は変えない）。外部 URL を含む部品は GPU 書き出しの
対象外で、全体 OSR に落ちる（[GPU 直結書き出し v0 契約 §14.1](../../docs/contract-2026-08-28-gpu-export-v0.md)）。
作者が明示に実行したときだけ、次のコマンドが参照を project 内のファイルへ置き換える。

```sh
# 一覧だけ（既定）。取得も書き換えもしない
node packages/akari-tools/bin/tools.mjs localize-external ./project

# 取得して assets/external/ に置き、断片の参照を相対パスへ書き換える
akari tools localize-external ./project --apply

# 取り込み後の確認（外部参照の finding が消え、予告が engine: gpu に戻る）
akari lint ./project
```

- 走査するのは `edit.json` の `overlays[]` と `tracks[]` の html item の断片。対象は `<img src>` /
  `<img srcset>` / `<video src|poster>` / `<source src>` / `<link href>` / `<script src>` と、
  `style` 属性・`<style>`・断片から link している project 内 CSS の `url()`（CSS は 1 段だけ中を見る）。
- 保存先は `assets/external/<host>/<path>`。同じパスを別の URL が使うときは `sha256` の先頭 8 桁を
  付ける。元の URL は書き換えた箇所のコメントに `https:\/\/…` の形で残す（生の `https://` は
  残さない — 適格性の判定がコメントを外部参照と読むため）。
- 台帳 `assets/external/INDEX.json` に `{ url, path, sha256, bytes, content_type, fetched_at,
  license: "unknown", note, origin: "external-url" }` を追記する。ライセンスは取得しただけでは
  決まらないので `unknown` のまま。edit-lint は `assets.external-license-unknown` を warning で
  出し続け、配布・出品の門では error になる。
- 安全: 取得するのは `--apply` のときだけ。https のみ（`--allow-http` で http も）、1 件 25 MB・
  合計 200 MB、リダイレクトは同一ホストのみ・最大 5 回、`Content-Type` が `text/html` のものは
  取り込まない。取得したものは保存するだけで実行しない（`<script>` でも評価しない）。
- 取り込めなかった参照は元の URL のまま残し、理由（`--json` の `failures[].reason`）を出す。
  1 件でも失敗すれば終了コードは 1。

## 音声素材の挿入レベル

```sh
# dry-run（edit.json は変更しない）
akari media audio-level ./project

# 提案値と未指定の既定 fade を書き、edit-lint で検証する
akari media audio-level ./project --write

# 自動処理向け。custom target と ceiling も指定できる
akari media audio-level ./project --json \
  --targets '{"narration":-16,"bgm":-26}' --ceiling -1
```

対象は v2 audio lane と legacy `audio.sfx[]` / `audio.narration[]` / `audio.bgm` のうち
`gain_db` が未指定のクリップだけである。素材不在は warning としてその 1 件を省き、書き込み後に
edit-lint error があれば `edit.json` 全文を元へ戻す。計測キャッシュは
`<projectDir>/.akari/cache/audio-measure/` に置き、`--no-cache` で再計測できる。
legacy 形（version 0/1）の dry-run / `--json` は利用できるが、現行 edit-lint は古い形式を
error にするため `--write` は巻き戻される。書き込む場合は先に `akari migrate` で v2 にする。
