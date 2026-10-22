[English](./README.md) | **日本語**

# @akari-video/media-bin

AKARI Video の各パッケージが使う `ffmpeg` / `ffprobe` / `whisper-cli` バイナリの解決を一元化します（`src/index.mjs`）。ffmpeg / ffprobe の探索順は `AKARI_FFMPEG_BIN` / `AKARI_FFPROBE_BIN` → `FFMPEG_PATH`（ffmpeg のみ・既存互換） → `PATH` → `binary-manifest.mjs` でピン留めした同梱バイナリ（`vendor/`）、`whisper-cli` は `AKARI_WHISPER_BIN` → 同梱バイナリ → `PATH` です。見つからないときはコマンド名へ黙ってフォールバックせず、何を入れればよいかを含む Error を投げます。

## プレビュー音声サイドカー（`src/preview-audio-sidecar.mjs`）

`ensurePreviewAudioSidecar` は、重い WAV や速度変更した台詞の代わりにプレビューが再生する 48 kHz FLAC サイドカー（`preview-audio-flac-v1`）を `<project>/.akari/cache/preview-audio/<key>.flac` に生成し、`sweepPreviewAudioSidecars` が不要分を掃除します。

- 生成は非同期です。ffmpeg / ffprobe は promise で包んだ `child_process.spawn` で走るので、素材を HTTP Range 配信する Theia バックエンドや preview-server の `/api/summary` は変換中も応答し続けます。非同期 probe は `probePreviewAudioSourceAsync`、同期版 `probePreviewAudioSource` はスクリプト向けに残しています。
- 同じサイドカーパスに解決される同時要求は 1 本の promise（ffmpeg 1 回）に合流し、ファイルができた後は再利用します（`skipped: true`）。
- 1 プロセスあたり ffmpeg の変換は 2 本、ffprobe は 4 本まで（`PREVIEW_AUDIO_CONCURRENCY`）。変換は 30 分、probe は 60 秒で kill します（`PREVIEW_AUDIO_TIMEOUT_MS`）。呼び出しごとに `concurrency: { ffmpeg, ffprobe }` / `timeoutMs: { ffmpeg, ffprobe }` で上書きできます（テストで使用）。

## video 素材の色の取り込み（`src/color-intake.mjs`）

`applyColorIntakeToEdit` / `ensureColorIntake` は元ファイルを変えず、描く側が読む素材を
`<project>/.akari/cache/media/` に用意します。

- **タグなし H.264** → `h264_metadata` のビットストリームフィルタ（`-c copy`）で BT.709 limited の VUI を
  書いたタグ付きサイドカー（`<name>.<hash>.tagged.mp4`）。画の NAL は変えず、VUI だけを書きます
  （`nalPayloadSha256` は SPS/PPS を除くので、テストで VUI だけの変更を証明できます）。
- **ブラウザが復号できない形式**（ProRes / DNxHR / HEVC 10bit 等）→ 既存 proxy レシピ（GOP 1 秒）で
  H.264 yuv420p BT.709 limited の proxy（`<name>.<hash>.color-proxy.mp4`）。
- どちらも mtime + 入力 sha256 でキャッシュし、temp → rename の atomic write。元ファイルは変更しません。
  既にタグ付きの素材・既に `proxy` を宣言した素材・画像は対象外です。
- プロジェクト外に実体がある宣言（素材ライブラリ参照・`scope: "library"`）も、実体を解決した後に同じ
  取り込みを通します。ライブラリ root は読むだけで、派生物は常にプロジェクト側のキャッシュに置きます
  （`resolveInput` オプション。キャッシュ鍵 = ライブラリ実体の sha256 + mtime）。
- `classifyVideoColor(probe)` は純関数で `{ tagged, matrix, primaries, trc, range, browserDecodable, reason }` を返します。
  `ensureTaggedSidecar` / `ensureBrowserProxy` / `ensureColorIntake` が非同期の入口です。

## テスト

```sh
npm --prefix packages/media-bin test
```
