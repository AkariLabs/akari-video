**English** | [日本語](./README.ja.md)

# @akari-video/media-bin

Resolves the `ffmpeg` / `ffprobe` / `whisper-cli` binaries for every AKARI Video package (`src/index.mjs`). ffmpeg and ffprobe are searched as `AKARI_FFMPEG_BIN` / `AKARI_FFPROBE_BIN` → `FFMPEG_PATH` (ffmpeg only, legacy) → `PATH` → the bundled `vendor/` binary pinned by `binary-manifest.mjs`; `whisper-cli` is searched as `AKARI_WHISPER_BIN` → bundled binary → `PATH`. When nothing is found the error says what to install instead of silently falling back to a command name.

`postinstall` (`scripts/fetch-binaries.mjs`) validates the manifest before reusing cached binaries or downloading archives. It checks each download's SHA-256 before extraction and verifies that all required archive members are present before copying them into `vendor/`.
On Linux, GNU `tar` uses `--no-same-owner`. If it fails to extract a `.tar.xz` archive, `postinstall` tries `python3` with `lzma` and `tarfile` once.
On Linux, download or extraction failures and `vendor/` placement errors (`EROFS`, `EACCES`, `ENOSPC`) trigger a warning and exit `0` if both binaries pass `-version` within 5 seconds each. This check honors `AKARI_FFMPEG_BIN` / `AKARI_FFPROBE_BIN`, the legacy `FFMPEG_PATH` (ffmpeg only), and `PATH`.
Manifest errors, including missing required archive members, and SHA-256 mismatches fail on every OS.
Set `AKARI_MEDIA_BIN_STRICT=1` to disable this Linux `postinstall` fallback; importing `ensureVendorBinaries()` directly (for desktop app bundling) always stays strict and throws on failure.

## Preview audio sidecars (`src/preview-audio-sidecar.mjs`)

`ensurePreviewAudioSidecar` produces the 48 kHz FLAC sidecars (`preview-audio-flac-v1`) that the preview plays instead of heavy WAVs and speed-changed speech, cached under `<project>/.akari/cache/preview-audio/<key>.flac` and pruned by `sweepPreviewAudioSidecars`.

- Generation is asynchronous: ffmpeg and ffprobe run through promise-wrapped `child_process.spawn`, so the Theia backend (which also serves media bytes over HTTP Range) and preview-server's `/api/summary` keep responding while a transcode runs. `probePreviewAudioSourceAsync` is the non-blocking probe; the synchronous `probePreviewAudioSource` remains for scripts.
- Concurrent requests that resolve to the same sidecar path share one promise (one ffmpeg); once the file exists it is reused (`skipped: true`).
- At most 2 ffmpeg transcodes and 4 ffprobe calls run per process (`PREVIEW_AUDIO_CONCURRENCY`), and a transcode is killed after 30 min, a probe after 60 s (`PREVIEW_AUDIO_TIMEOUT_MS`). Override per call with `concurrency: { ffmpeg, ffprobe }` and `timeoutMs: { ffmpeg, ffprobe }` (used by tests).

## Video color intake (`src/color-intake.mjs`)

`applyColorIntakeToEdit` / `ensureColorIntake` keep the original file untouched and prepare the media the renderer
draws, under `<project>/.akari/cache/media/`:

- **Untagged H.264** gets a BT.709 limited tagged sidecar (`<name>.<hash>.tagged.mp4`) written with the
  `h264_metadata` bitstream filter (`-c copy`). Picture NALs are unchanged; only the VUI is written
  (`nalPayloadSha256` ignores SPS/PPS so tests can prove it).
- **Formats WebCodecs cannot decode** (ProRes, DNxHR, HEVC 10-bit, ...) get an H.264 yuv420p BT.709 limited
  proxy (`<name>.<hash>.color-proxy.mp4`) built with the existing proxy recipe (GOP 1 second).
- Both are cached by mtime + input sha256, written atomically (temp → rename), and never modify the input.
  Tagged sources, sources that already declare a `proxy`, and still images are left alone.
- Sources declared outside the project (asset-library references, `scope: "library"`) run through the same
  intake after the entity is resolved; the library root is read-only and derivatives always land in the
  project cache (`resolveInput` option; cache key = library file sha256 + mtime).
- `classifyVideoColor(probe)` is pure and returns `{ tagged, matrix, primaries, trc, range, browserDecodable, reason }`.
  `ensureTaggedSidecar`, `ensureBrowserProxy`, and `ensureColorIntake` are the async entry points.

## Tests

```sh
npm --prefix packages/media-bin test
```
