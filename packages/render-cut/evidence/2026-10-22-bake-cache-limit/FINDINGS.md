# 2026-10-22-bake-cache-limit — ベイクキャッシュの上限と LRU（Station 5-e）

`<project>/.akari/cache/part-bake/` を容量上限（既定 2 GiB・`--bake-cache-max` / `AKARI_BAKE_CACHE_MAX_BYTES`）で
「最後に使った時刻」の古い順に間引き、ヒットで sidecar の `lastUsedAt` を更新する。実機は
11 部品 fixture（1080p30・12 秒・360 コマ）を `--engine auto` で走らせ、上限 1M の間引き（`removed: 1`）と
既定での 2 件ヒット（`removed: 0`・`lastUsedAt` 更新）を確認した。**mp4 の SHA-256 は 3 走とも
`e491a5c0…bbddb` で、4-d の基準線と一致**（間引きは出力に影響しない）。

- 環境: macOS arm64 / Node v26.3.0 / Electron 39.8.7 / ffmpeg 8.1.1
- 出力: 1920×1080 / 30fps / 12 秒 / 360 コマ
- Electron は同時 1・`pgrep` 待ち・1 分 load（整数部）< 24・`caffeinate -i`。
  `AKARI_OSR_ELECTRON` / `AKARI_EXPORT_ALLOW_DESKTOP` / `AKARI_FORCE_GPU` は設定していない。

## 結論（先に）

- **① 上限 1M**: 前走のキー 1 件（css3d-backface `6b6c237a…`・19,059,715 B）が今回未使用のまま
  残っていたので、prune がそれを最初に消した。receipt は
  `provenance.bakeCache = { maxBytes: 1048576, before: 50216160, after: 31156087, removed: 1 }`、
  進捗は `PROGRESS stage=bake status=pruned removed=1 before=50216160 after=31156087`。
  **今回書いた / 今回 hit した 2 キーは残った**（`after` が上限を超えているのは keep だけになったため）。
- **② 既定 2 GiB**: 2 件とも `cache: "hit"`（23 ms / 12 ms）、`bakeCache = { maxBytes: 2147483648,
  before: 31246059, after: 31246059, removed: 0 }`（pruned 行は出ない）。sidecar の `lastUsedAt` は
  両方とも `04:04:37Z` → `04:05:38Z` へ進んだ（`createdAt` は不変）。
- **出力不変**: W1 / R1 / R2 の mp4 は 3 本とも SHA-256 `e491a5c0…bbddb`、10,039,282 B。
  4-d の基準線（`packages/gpu-export/evidence/2026-10-22-runtime-ready-async/receipt.json`）と一致。
  間引きもヒットも焼き直しも絵を 1 バイトも変えない。

## 走の設計（なぜ「未使用キー」を作ったか）

`keep` は**今回書いた / 今回 hit したキー**を守る（受け入れ条件）。したがって、1 走の中で焼いた
2 件だけのキャッシュに対して上限をかけても `removed: 0` になる（両方が keep）。「上限で消える」を
実機で見るには、**今回の走が使わないキー**がディレクトリに残っている必要がある。

そこで W1 でキャッシュを 2 件作り、R1 の前に `overlays/css3d-backface.html` の末尾へ改行を 1 個足した。
キャッシュキーは断片 HTML の生バイトを内容アドレスで拾うので backface だけ新キー
（`e690d554…`）になり、**前走の `6b6c237a…` は今回未使用**になる。改行は描画に影響せず、
R1 の出力 SHA は基準線と一致した（＝キーだけが変わった）。R1 は新キーを焼き、video-part は
ヒットし、prune が未使用の旧キーを 1 件消した。R2 は新キーと video-part の 2 件ヒットになる。

## 測定結果

| 走 | 内容 | bake の cache | 上限 | bakeCache（before → after / removed） | mp4 SHA-256 |
|---|---|---|---:|---|---|
| W1 | 準備走（空から 2 件作る） | backface miss 17,005 ms / video miss 23,015 ms | 2 GiB | 31,156,087 → 31,156,087 / **0** | `e491a5c0…bbddb` |
| R1 | ① `--bake-cache-max 1M` | backface miss 17,595 ms（新キー） / video **hit** 19 ms | 1 MiB | 50,216,160 → 31,156,087 / **1** | `e491a5c0…bbddb` |
| R2 | ② 既定 | backface **hit** 23 ms / video **hit** 12 ms | 2 GiB | 31,246,059 → 31,246,059 / **0** | `e491a5c0…bbddb` |

- R1 の `before` は「新キーを焼いた後・間引く前」の合計（31,156,087 + 19,059,715 + 若干の alpha）。
  prune が消したのはキー `6b6c237a…` の `.mov` / `.json` 一式。
- R1 の video-part ヒットで `prepareAlphaLayers` が `<key>.color.mp4` / `<key>.mask.mp4` を書いた
  （R2 では backface 側にもできる）。消す時は同じキーの 4 種をまとめて消す（テストで担保）。
- R2 の `before` は alpha の 2 ファイルぶん（57,913 + 34,449 / 361,133 + 32,059 など）を含む。
- 各走の 1 分 load: W1 2.32 / R1 3.10 / R2 6.70（すべて整数部 < 24）。

## 証拠ファイル

| ファイル | 内容 |
|---|---|
| `receipts/R1.json` | ① の render receipt（絶対パスは含まれない＝すべて project 相対。`output.sha256 = e491a5c0…`・`provenance.bakeCache.removed = 1`） |
| `receipts/R2.json` | ② の render receipt（2 件 hit・`removed = 0`） |
| `runs.json` | 3 走の load・bake・bakeCache・sidecar の `lastUsedAt`（before / after）・SHA |
| `scripts/build-fixture.mjs` + `scripts/shared/layout.mjs` | 11 部品 fixture の作り方（4-d と同じ。内部 lab が要る） |
| `fixture-work/` | 11 部品の実体（**gitignore**。4-d の fixture-work をコピーし、`.akari/lint.json` を生成） |
| `logs/` | W1 / R1 / R2 の `--progress` ログ（**gitignore**。絶対パスを含むため） |

receipt に絶対パスが無いことは `grep -E '"/(Users|Applications|opt|private|var|usr)' receipts/*.json` で
確認済み（0 件）。`runs.json` の `removedKeys` は消えたキー（`ls` の before / after で確認）。

## 再現

```sh
E=packages/render-cut/evidence/2026-10-22-bake-cache-limit
P=$E/fixture-work

# fixture（4-d の fixture-work をコピーするか、内部 lab から作る）
node packages/edit-lint/bin/edit-lint.mjs "$P"

# W1: 準備（2 件 miss）
caffeinate -i node packages/render-cut/bin/render-cut.mjs "$P" --engine auto \
  --out "$PWD/$P/exports/warm.mp4" --progress

# R1: 未使用キーを作ってから 1M で 1 走（removed: 1・SHA は基準線）
printf '\n' >> "$P/overlays/css3d-backface.html"
caffeinate -i node packages/render-cut/bin/render-cut.mjs "$P" --engine auto \
  --bake-cache-max 1M --out "$PWD/$P/exports/R1.mp4" --progress

# R2: 既定で 1 走（2 件 hit・removed: 0・lastUsedAt 更新）
caffeinate -i node packages/render-cut/bin/render-cut.mjs "$P" --engine auto \
  --out "$PWD/$P/exports/R2.mp4" --progress

shasum -a 256 "$P/exports/"{warm,R1,R2}.mp4   # 3 本とも e491a5c0…bbddb
```

`--out` は project root 相対に解決されるため、fixture の外へ出すときは上のように絶対パスを渡す。

## テスト

| レーン | 結果 |
|---|---|
| `packages/render-cut`（133 ファイル） | 926 tests / 920 pass / **5 fail（既知・4-d と同じ基準線）** / 1 skip。失敗は eight v1 / captions（`daihon-*` の未ビルドで MODULE_NOT_FOUND） / glass sheet / bundled ffmpeg（vendor 欠落） / vgpu sheet |
| 同 `test/part-bake-cache.test.mjs` | **21 pass / 0 fail**（LRU・keep・孤児 mov・壊れた json・color/mask 同時削除・`0` 無制限・sidecar v1・hit の `lastUsedAt`・env 優先・off で間引かない） |
| `packages/gpu-export` | 744 tests / 742 pass / 0 fail / 2 skip |
| `packages/media-bin` | 128 tests / 125 pass / 2 skip / **1 fail（環境依存・本タスク外）**: `preview-audio-sidecar-async` が ffprobe 8.1.1 の `actualStartSeconds` を許容しない既知の差分 |
| `check:cross-package-imports` | OK（28 packages / 687 files） |
| `check-distribution-import-closure` | OK（vendor 334 / Resources 439。`env -u GIT_CONFIG_COUNT` で実行） |
| `check:docs-sync` | drift なし（スキル 27・契約 99） |
| `lint:i18n` | passed（104 source files） |

## 逸脱・注意

1. **① の「焼いた 2 件のうち古い方」ではなく「前走の未使用キー」を消した**。`keep` が今回の
   書き込み / ヒットを守るため、1 走の 2 件だけでは `removed` は 0 になる。未使用キーを
   出力不変の入力変更（末尾改行）で作った理由と手順は上の「走の設計」に書いた。
2. R1 で新しく焼いた backface のキーは `e690d554…`（`6b6c237a…` ではない）。**`bakeCacheKey` の
   構成は変えていない**。fixture の断片 HTML を 1 バイト変えたことによるもの。
3. `packages/media-bin` の 1 fail は ffprobe の版差（`actualStartSeconds`）。本タスクの変更前から
   同じく落ちる環境依存で、`packages/render-cut` の既知 5 fail も 4-d の記録と同一。
4. `fixture-work/` と `logs/` は gitignore（前者は 4-d からコピーした 31 MB の実体、後者は絶対パス入り）。
