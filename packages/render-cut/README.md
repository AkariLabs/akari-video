**English** | [日本語](./README.ja.md)

# render-cut

`@akari-video/render-cut` turns an approved AKARI Video `edit.json` into a verified deliverable. It
renders the project, verifies the resulting artifact, and writes the render state and HTML report
under `.akari/`.

```sh
render-cut /path/to/project --engine osr
```

`--codec prores422` / `--codec png` work with `--engine gpu|auto` too: the GPU path uses the readback
sink (ProRes 422 HQ `.mov` with PCM audio, or a `frame-00001.png` sequence with `audio.wav`).
`--engine osr` keeps the OSR output. h264 / hevc stay on the zero-readback WebCodecs sink.

An unfilled placeholder slot (`source.kind: "slot"`) refuses the export by default (exit 2) and names the
slot ids. `--storyboard` exports the placeholder cards as they are and records what was exported as a
storyboard under `provenance.storyboard.slots` in the receipt. `--plan-only` only warns instead of
refusing. Projects without unfilled slots keep byte-identical output
(contract `docs/contract-2026-10-21-placeholder-v1.md` §7).

With `--engine auto|gpu`, degraded overlay parts that can be baked are rendered by OSR into transparent
ProRes 4444 fragments and replaced by `kind: "baked"` layers at runtime, so the GPU export continues.
The whole export falls back to OSR only when a part uses an external URL, the OSR launcher is
unavailable, or baking fails. The receipt records each bake under `provenance.bake` and each fragment
movie under the declared input role `bake:<overlayId>`. See contract §14.

Bake results are content-addressed in `<project>/.akari/cache/part-bake/`: a second export with the
same fragment HTML, referenced project files, derived edit, Electron build and window/size reuses the
existing `.mov` instead of baking again. `provenance.bake[].cache` is `hit`, `miss`, or `off`, and
`--bake-cache off` disables reads, writes, and pruning. **The cache directory can be deleted at any
time**; the next export simply bakes again. A fragment whose references cannot be resolved is never
cached. See contract §14.6.

The cache is capped at 2 GiB by default. After the bake stage, entries are removed oldest-first by
the sidecar's `lastUsedAt` (falling back to `createdAt`) until the total fits; keys written or hit by
the current run are never removed, and an entry's `.mov`, `.json`, `.color.mp4`, and `.mask.mp4` go
together. Orphan movies and broken sidecars count as the oldest. `--bake-cache-max` accepts `2G`,
`512M`, or `0` (no limit), overriding `AKARI_BAKE_CACHE_MAX_BYTES`. The receipt records the result as
`provenance.bakeCache = { maxBytes, before, after, removed }`.

You can also run it through the package binary:

```sh
node packages/render-cut/bin/render-cut.mjs <project-root>
```

If `node` is not on PATH, use the actual paths shown by `akari doctor` and run `ELECTRON_RUN_AS_NODE=1 "<Electron executable>" "<path to render-cut.mjs>" <project-root>` from a terminal in the logged-in desktop session. This setting runs the parent as Node; it does not fix a missing GUI session.

## Project input paths

Declared input paths must stay inside the project after symbolic links are resolved. A symlink is
accepted when its resolved target is a regular file inside the real project root. A symlink that
resolves outside the project is rejected; use the declared asset-library fallback when an external
library asset is intended.

### Overlay fragment assets

Relative asset references inside an overlay fragment resolve from **the fragment file's directory**.
For example, `overlays/lower-third/fragment.html` resolves `../../assets/logo.png` to
`assets/logo.png` (`../assets/logo.png` resolves to `overlays/assets/logo.png`). During export,
images and fonts are embedded as data URIs; video and audio are served through `/media/`.
Existing `/media/…` and `data:` references are left unchanged. Inline HTML without a fragment
file path retains its existing behavior.
Preview resolves asset URLs from the same fragment directory.
`edit-lint` reports missing, escaping, and absolute local fragment asset references as errors.

Missing assets stop export with the overlay ID, fragment path, and reference in the error.
Embedded files must be at most 16 MiB; reduce larger assets or use video. Video and audio must
be inside the project, even when an asset-library fallback exists.

## Default output name

Without `--out`, render-cut writes to `exports/` and chooses the stem in this order:

1. `edit.name`, when it is a non-empty string
2. the project directory name
3. `render`

The stem is sanitized for use as a file name. Existing outputs are not overwritten: the next name
uses `-2`, then `-3`, and so on. An explicit `--out` remains unchanged, and an output path is never
allowed to replace a declared input.

## Blank-frame scan

Blank-frame verification is enabled by default for rendered video artifacts. One full-frame ffmpeg pass runs `signalstats,metadata=print` and estimates the background YMAX as the median of the lowest 5% of YMAX observations. A frame is background-stuck when `YMAX <= background + 8`; only continuous intervals of at least 0.3 seconds are reported.

The scan does not use `-skip_frame` or scaling, so every decoded frame is measured and the minimum reportable interval remains 0.3 seconds. Each interval is stored in `verify.declared.blank_frames` and shown in the HTML report with active overlay and cut IDs. An interval is a `warning` when at least one declared overlay or cut is active and `info` otherwise. A blank interval fully covered within a one-frame margin by declared fade windows (cut-boundary `fade` / `fade-black` / `fade-white` / `dissolve`, motion `fade`, opacity near zero, or opacity keyframes near zero) becomes `info` even with active IDs; its evidence is recorded in `declared_fades`. Partial overlap remains `warning` when an ID is active. These findings never change the verification verdict.

Use `--no-verify-blank` to disable this scan.

## Development-only GPU override

Set `AKARI_FORCE_GPU=1` only when running an explicit `--engine gpu` export to evaluate degraded overlays through the best-effort DOM layer. This override is strictly for verification, marks the output as GPU-forced, and must never be used for a deliverable.
