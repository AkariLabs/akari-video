[English](./README.md) | **日本語**

# render-cut

`@akari-video/render-cut` は、承認済みの AKARI Video `edit.json` を検証済みの成果物へ書き出します。
書き出した生成物を検証し、`.akari/` 配下へレンダー状態と HTML レポートを保存します。

```sh
render-cut /path/to/project --engine osr
```

`--codec prores422` / `--codec png` は `--engine gpu|auto` でも出せます。GPU 経路は読み戻し出口
（ProRes 422 HQ `.mov` + PCM 音声、または `frame-00001.png` 連番 + `audio.wav`）を使います。
`--engine osr` は従来どおり OSR の出力です。h264 / hevc は読み戻しゼロの WebCodecs 出口のままです。

空の仮枠（`source.kind: "slot"`）が 1 つでも残っていると、書き出しは既定で止まり（exit 2）、仮枠の id を
名指しします。`--storyboard` を付けると仮枠カードのまま書き出し、何を仮枠のまま出したかを receipt の
`provenance.storyboard.slots` に残します。`--plan-only` は止まらずに warning だけを出します。仮枠が無い
プロジェクトの出力は変わりません（契約 `docs/contract-2026-10-21-placeholder-v1.md` §7）。

`--engine auto|gpu` では、焼ける degraded の部品だけを OSR で透明な ProRes 4444 の断片に焼き、
実行時 edit で `kind: "baked"` レイヤーへ差し替えて GPU の書き出しを続行します。全体 OSR に落ちるのは
外部 URL を含む部品があるとき・OSR launcher が無いとき・焼きに失敗したときだけです。receipt は
`provenance.bake` に各焼きを、宣言済み入力 role `bake:<overlayId>` に断片 mov の hash を残します。
契約 §14 を参照してください。

焼き結果は `<project>/.akari/cache/part-bake/` に内容アドレスで保存します。断片 HTML・参照する
project 内ファイル・派生 edit・Electron の版・窓と出力サイズが同じ 2 回目以降は、焼き直さずに
既存の `.mov` を使います。`provenance.bake[].cache` は `hit` / `miss` / `off` で、`--bake-cache off`
は読み書きと間引きの両方を止めます。**このディレクトリはいつ消しても構いません**（次回はミスとして
焼き直すだけです）。参照を解決できない断片はキャッシュしません。契約 §14.6 を参照してください。

容量上限は既定 2 GiB です。bake 段の後に sidecar の `lastUsedAt`（無ければ `createdAt`）の
古い順で、合計が上限以下になるまで消します。今回書いた / 今回ヒットした key は消さず、
1 つの key の `.mov` / `.json` / `.color.mp4` / `.mask.mp4` は一緒に消します。sidecar の無い
孤児 mov と壊れた sidecar は最古として扱います。`--bake-cache-max` は `2G` / `512M` / `0`
（無制限）を受け、`AKARI_BAKE_CACHE_MAX_BYTES` より優先します。receipt には
`provenance.bakeCache = { maxBytes, before, after, removed }` を残します。

パッケージのバイナリから実行することもできます。

```sh
node packages/render-cut/bin/render-cut.mjs <project-root>
```

`node` が PATH に無い場合は、`akari doctor` に表示される実パスを使い、ログイン中のターミナルから `ELECTRON_RUN_AS_NODE=1 "<Electron 実行体>" "<render-cut.mjs のパス>" <project-root>` と実行できます。この設定は親を Node として起動するためのもので、GUI セッション無しの問題は解消しません。

## プロジェクト入力パス

宣言した入力パスは、シンボリックリンクを解決した後もプロジェクト内に収まる必要があります。
実体がプロジェクトの realpath 内にある通常ファイルなら、プロジェクト内の symlink 経由でも利用できます。
プロジェクト外を指す symlink は拒否されます。外部ライブラリの素材を使う場合は、宣言済みの素材ライブラリ
fallback を利用してください。

## 既定の出力名

`--out` を省略すると `exports/` へ書き出し、ファイル名の stem を次の順で選びます。

1. 空でない文字列の `edit.name`
2. プロジェクトディレクトリ名
3. `render`

stem はファイル名に使える形へ sanitize されます。既存成果物は上書きせず、次の名前は `-2`、以後は
`-3` のように連番を付けます。明示した `--out` の挙動は変わらず、宣言済み入力を出力で置き換えることも
ありません。

## 空フレーム走査

書き出した動画の空フレーム検証は既定で有効です。ffmpeg の `signalstats,metadata=print` を全フレームに 1 パスだけ実行し、全 YMAX 観測値の下位 5% の中央値を背景 YMAX として推定します。`YMAX <= 背景 + 8` のフレームを背景への張り付きとみなし、0.3 秒以上連続した区間だけを報告します。

走査には `-skip_frame` も縮小も使わないため、デコードした全フレームを測定し、報告可能な最小区間は 0.3 秒のままです。各区間は `verify.declared.blank_frames` と HTML レポートへ、活性な overlay / cut の ID とともに保存されます。宣言上活性な overlay または cut が 1 件以上あれば `warning`、0 件なら `info` です。宣言済みの暗転（カット境界の `fade` / `fade-black` / `fade-white` / `dissolve`、motion の `fade`、opacity が 0 付近、opacity キーフレームが 0 付近の区間）の窓に ±1 フレームで収まる空白区間は、活性 ID があっても `info` に落とし、根拠を `declared_fades` に記録します。窓と一部だけ重なる区間は活性 ID があれば `warning` のままです。これらの finding は検証 verdict を変えません。

この走査を無効にするには `--no-verify-blank` を指定します。

## 開発専用の GPU 強制経路

degraded overlay を best-effort の DOM 層で検証する場合に限り、明示した `--engine gpu` とともに `AKARI_FORCE_GPU=1` を設定します。この迂回は検証専用で、出力には GPU 強制の刻印が付くため、納品物には絶対に使用しないでください。
