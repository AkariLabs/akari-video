# slots — Lay out the whole video as provisional slots with no media

Read this leaf from the "When there is no media" branch of [workflow.md](workflow.md) §2. The timeline SSOT is `edit.json`; the provisional timeline is a set of **slot leaves** (`source.kind: "slot"`) on the visual and audio tracks. The old `plan.json` provisional-slot role is retired: do not write `plan.json`, and do not keep a second provisional timeline outside `edit.json`.

Canonical field contract: [contract-2026-10-21-placeholder-v1.md](https://github.com/AkariLabs/akari-video/blob/main/docs/contract-2026-10-21-placeholder-v1.md). This leaf covers the plan-edit procedure: dialogue → slots → route and draft assignment → script lines → validation.

When recorded footage exists, do not use this leaf. Keep the existing analysis report → direction → cuts flow in [workflow.md](workflow.md). Only the no-media part becomes slots.

## 1. Settle the direction through questions

- Ask one multiple-choice (ABC) question at a time. Settle purpose, duration, tone, and the structural beats. One question must represent one decision; do not blur several decisions into a compound question.
- Use the existing [decision-cards](https://github.com/AkariLabs/akari-video/tree/main/packages/decision-cards) dialogue surface unchanged: create `<plan-dir>/slot-dialogue.html` + `<plan-dir>/slot-dialogue.html.decisions.json` and present it with `node packages/decision-cards/report-helper.mjs`. If the helper is unavailable, use explicit chat approval and record that substitution (the same fallback as the checkpoints in [approvals-and-generation.md](approvals-and-generation.md)).
- Keep this `decisions.json` exclusive to the dialogue and separate from `decision-log.md`: `decisions.json` holds raw dialogue data, while `decision-log.md` summarizes settled decisions and is append-only.
- Do not lock anything by AI judgement. A slot stays `proposed` in the conversation until the human confirms the structure; only then write it as part of the edit.

## 2. Split the structure into slots

Lay out **the whole video**, from the first frame to the last, not only the beats that already have an idea.

- **One cut = one slot.** A slot on a visual track is one shot or one still beat; its `at` and `duration` cover that beat.
- **B-roll goes on its own visual track as a slot.** Put the overlay slot on a later visual track (tracks stack in array order). It can overlap the main cut and has its own `frame` / `fit` when it does not fill the screen.
- **Sound goes on audio tracks as slots.** BGM, SFX, and narration are audio-lane slots with `expects.kind: "audio"`; put their volume, fades, and ducking in `slot.audio_defaults`.
- **Captions are never slots.** Captions stay in `captions.json` and are created from measured speech later; do not add a caption placeholder to `edit.json` or `planning/script.json`.
- **Do not leave holes.** A gap in the structure is still a slot with an `intent`; if the intent is unknown, use `route: "undecided"` rather than dropping the beat.
- **Use a skeleton when one fits.** To reuse a saved template, start with `akari new --from <playbook-id>` instead of stacking items by hand. It writes the template's tracks and empty slot leaves into `edit.json`; then fill them and edit on top ([template-v0 contract](https://github.com/AkariLabs/akari-video/blob/main/docs/contract-2026-10-16-template-v0.md) §8).
- **Stable ids.** Use kebab-case ids such as `slot-hook`, `slot-keyvisual`, `slot-bgm`. The id is how a draft, a script line, and `depends` refer to the slot, so do not rename it after drafts or the script point at it.

## 3. Write each slot

Each slot is one `edit.json` v2 item. Put the creative and production intent in the item-level `slot` object; do not invent fields.

| Field | Meaning |
|---|---|
| `id` | Stable slot id, unique in the edit. |
| `name` | Human label. Do **not** append `[video]` / `[image]` / `[audio]`; `slot.expects.kind` is the canonical type. |
| `at` / `duration` | Output position and length in **integer frames** (not seconds). A slot has a real duration; `duration` is the frame budget the fill must hit. |
| `source.kind` | `"slot"` while the slot is not filled. Keep the `slot` field after it is filled. |
| `source.standin` | Optional still used only as a visual draft. It does not mean the slot is filled. |
| `source.transition_out` | Optional outgoing transition chosen at plan time, same shape as media `source.transition_out`. |
| `slot.intent` | What this beat must achieve, in one or two sentences. Write purpose, not an asset filename. |
| `slot.expects` | What can fill it: `kind` (`video` / `image` / `audio` / `part`) plus optional `aspect`, `min_px`, `audio` (`none` / `optional` / `required`), `alpha`, `color` (`rec709` / `log`). |
| `slot.role` | Production role in this edit, for example `a-roll`, `b-roll`, `key-visual`, `title`, `bgm`, `sfx`, `narration`. |
| `slot.route` | How it will be made: `shoot`, `import`, `author`, `generate`, `external`, or `undecided` (see §4). |
| `slot.drafts` | File references only. One route may point at its brief or generation-meta draft (see §5). |
| `slot.frame` | Optional output-space box `{ x, y, w, h }` in 0..1. `x + w <= 1` and `y + h <= 1`. |
| `slot.fit` | `contain` or `cover` inside that box. |
| `slot.on_audio` | What to do with the material's audio: `mute`, `keep`, or `split-speech`. |
| `slot.on_short` / `slot.on_long` | Fill policy when the material is shorter or longer than the frame budget (`freeze` / `speed` / `extend`, `trim_start` / `trim_center` / `speed`). |
| `slot.look` | Optional look preset reference that takes effect when the slot is filled. |
| `slot.depends` | Other slots this fill needs, with `as`: `first_frame`, `last_frame`, or `reference` (see §5). |
| `slot.notes` | Planning notes for the fill, `{ id, by, text }` with `by: "plan"`. Use these for framing, continuity, and "do not" instructions. |
| `slot.audio_defaults` | Audio-lane only: `gain_db`, `mute`, `fade_in`, `fade_out`, `ducking`, `duck_db`, `duck_attack`, `duck_release`. |

A visual slot:

```json
{
  "id": "slot-solution",
  "name": "Product in use",
  "at": 270,
  "duration": 90,
  "source": { "kind": "slot" },
  "slot": {
    "intent": "A short move that starts from the key visual and shows the product being used",
    "expects": { "kind": "video", "aspect": "16:9", "min_px": [1920, 1080], "audio": "optional", "color": "rec709" },
    "role": "a-roll",
    "route": "generate",
    "drafts": { "generate": { "ref": "planning/frames/slot-solution.json" } },
    "fit": "cover",
    "on_audio": "keep",
    "on_short": "freeze",
    "on_long": "trim_start",
    "depends": [{ "slot": "slot-keyvisual", "as": "first_frame" }],
    "notes": [{ "id": "n1", "by": "plan", "text": "Start exactly on the approved key visual." }]
  }
}
```

An audio slot keeps its mix intent next to the picture plan:

```json
{
  "id": "slot-bgm",
  "name": "Light bed",
  "at": 0,
  "duration": 600,
  "role": "bgm",
  "source": { "kind": "slot" },
  "slot": {
    "intent": "A quiet bed that leaves the owner's voice dominant",
    "expects": { "kind": "audio", "audio": "required" },
    "role": "bgm",
    "route": "generate",
    "drafts": { "generate": { "ref": "planning/frames/slot-bgm.json" } },
    "audio_defaults": { "gain_db": -18, "ducking": true, "duck_db": -12, "fade_in": 0.5, "fade_out": 1 }
  }
}
```

Rules of thumb:

- `intent` is what the viewer should get, not "make a video". "Macro pass over the surface so the material reads before the demo" can be filled; "cool B-roll" cannot.
- Set `expects` honestly. If any 16:9 video will do, do not demand `min_px`; if the slot must accept an HTML part, use `kind: "part"`. A type mismatch blocks `bindSlot`; an over-constrained slot blocks good material.
- `frame` / `fit` / `on_*` are decisions about the fill, so settle them now when they are already known. Everything in `slot` survives filling and remains available for "make it again".
- Do not put a generation job id, status, adopted flag, or review annotation in the slot. Those belong to `generation-meta`, not to the plan.

## 4. Choose the route

One route per slot. Route is a plan for how the slot will be filled, **not a generation command**: choosing `generate` does not start a paid job, and the normal generation approval still applies.

| route | Means | Use it when | Draft reference |
|---|---|---|---|
| `shoot` | Record new footage. | The honest shot exists only if someone goes and captures it, and that is feasible. | `planning/drafts/<slot-id>.shoot.md` — shot brief: framing, movement, duration, audio, location. |
| `import` | Use existing footage or stills. | A file already owned or already shot shows the beat; no new capture is needed. | `planning/drafts/<slot-id>.import.md` — candidate folders, source ranges, rights notes. |
| `author` | Write the part as code. | Text, data, geometry, or motion must be exact and deterministic: title cards, charts, HTML parts, 3D scenes, worlds. | `planning/drafts/<slot-id>.author.md` — brief and the authoring skill (`author-overlay` / `author-scene3d` / `author-world`). |
| `generate` | Generate with AI (image, video, voice). | No footage exists and shooting is impossible or too expensive, or a synthetic image is the point. Use image → video where the first frame matters. | `planning/frames/<slot-id>.json` — generation-meta draft (prompt, model, aspect, inputs). Paid or external generation needs the declaration and approval in [approvals-and-generation.md](approvals-and-generation.md). |
| `external` | Make it in software outside AKARI, then bring the render back. | The needed tool is external (for example a Blender bake or an NLE composite) and a rendered file is the deliverable. | `planning/drafts/<slot-id>.external.md` — export conditions: duration, resolution, fps, alpha, audio, color. |
| `undecided` | Purpose only; decide the method later. | The structure is settled but the method genuinely cannot be chosen yet. | `planning/drafts/<slot-id>.undecided.md` is optional. Do not guess a paid route to fill this in. |

How to assign:

1. Prefer the method that makes the beat **true and cheap**: existing owned material (`import`) before new capture (`shoot`), exact code (`author`) before generation when the content is text or data.
2. Use `generate` when the image does not exist and cannot be captured, and say what the generated material must contain. When a still is the input to a video slot, make the still its own `image` slot and connect it with `depends`.
3. Use `external` only for a real external step; do not use it as a synonym for "hard". The draft must state the export conditions so the returned file can be dropped into the slot.
4. Use `undecided` rather than inventing a route. `verify-edit` passes, but `render-cut` refuses to export unfilled slots; that is the intended reminder.
5. If one beat needs both a shot and a code overlay, make two slots on two tracks. Do not mix routes in one slot.

## 5. Drafts and dependencies

Drafts are file references, never inline prose in `edit.json`.

- `shoot` / `import` / `author` / `external`: write the brief at `planning/drafts/<slot-id>.<route>.md` and point `slot.drafts.<route>.ref` at it. A brief should say what enters, the constraints, and how the result will be judged.
- `generate`: write the generation-meta draft at `planning/frames/<slot-id>.json` and point `slot.drafts.generate.ref` at it. Keep prompt, model, aspect, and input references there. This is a draft, not a job record; do not copy job ids or failure states into it.
- A missing draft is a lint warning (`v2.slot-draft-missing`). Create the drafts in the same planning session or drop the reference until the draft exists; do not leave dangling paths.

Dependencies describe what must exist before this slot can be filled:

```json
"depends": [{ "slot": "slot-keyvisual", "as": "first_frame" }]
```

- `first_frame`: the dependency's filled image/video is the first frame of this generated video.
- `last_frame`: continue from the dependency's last frame.
- `reference`: use the dependency for look, continuity, or a style reference, not as a literal frame.
- A dependency must point at a slot in the same `edit.json`. Self-dependency and cycles are lint errors. Do not also repeat the same path in `notes`; the edge is the instruction.
- Fill the dependency first. Do not start a paid video generation whose first frame is still an empty slot.

## 6. Script lines

`planning/script.json` is the script panel's SSOT for planned beats and memos; captions are separate.

- Add one `kind: "plan"` line per slot, with `slot` set to the item id, `at` and `duration` in **seconds** (script contract), and `text` taken from the slot intent.
- Memo rows may also carry `slot` when the note belongs to a slot; `export-nle` turns memo rows into markers named `memo[<slot>]:<text>`.
- `validate-script` checks the shape only; `verify-edit` reports a dangling `lines[].slot` as the warning `script.slot-ref`.
- Do not write captions as planned lines. Caption intervals are built later from measured speech into `captions.json`.

Example:

```json
{ "id": "p-slot-solution", "kind": "plan", "at": 9, "duration": 3, "text": "Product in use", "slot": "slot-solution" }
```

## 7. Generate the skeleton and validate

The skill ships a small generator for the dialogue result: it writes the slot leaves into `edit.json` and writes one plan line per slot into `planning/script.json`.

```sh
node <resolved-plan-edit-skill>/bin/scaffold-slots.mjs planning/slot-plan.json --project <project-root>
```

The input is the settled dialogue result:

```json
{
  "output": { "width": 1920, "height": 1080, "fps": 30 },
  "slots": [
    { "id": "slot-hook", "lane": "visual", "track": "v-main", "at": 0, "duration": 90,
      "intent": "Open with the claim", "expects": { "kind": "video" }, "route": "shoot" }
  ],
  "scriptLines": [
    { "id": "m-01", "kind": "memo", "at": 2, "text": "Cut to the shop sign." }
  ]
}
```

- `slots[]` uses the fields in §3. `lane` is required; `track` is optional (defaults to `v-slots` / `a-slots`). Items with the same `track` share a track, and visual tracks are written before audio tracks.
- `scriptLines[]` is optional; the generator appends those memo/plan rows after the per-slot rows.
- The generator refuses to overwrite an existing `edit.json` or `script.json` unless `--force` is passed. Use `--no-script` when the project does not keep a script.
- Writing the file is not completion. Validate it:

```sh
node packages/edit-lint/bin/edit-lint.mjs <project-root>
node packages/schemas/validate-script.mjs <project-root>/planning/script.json
node packages/render-cut/bin/render-cut.mjs <project-root> --plan-only
```

- `verify-edit` must **PASS**. The expected warning is `v2.slot-unfilled` (one row for the remaining empty slots), and `v2.export-engine` is informational. Any other warning or error means the skeleton is wrong; fix it before presenting the timeline.
- `validate-script` must print `OK`.
- `render-cut --plan-only` prints the planned export without encoding and without refusing on empty slots. To see the placeholder cards as a video storyboard, use `render-cut <project> --storyboard`; without `--storyboard`, a normal export refuses while empty slots remain (§7 of the placeholder contract).
- Once the human confirms the skeleton, record the settled structure in `decision-log.md` and show the timeline / script panel entry point from [verify-edit/preview.md](../verify-edit/preview.md).

## 8. Filling later

This leaf stops at the skeleton. Filling is the route's own skill, and every fill goes through `bindSlot` on the same item: the id, track, and duration do not change.

- `import` / `shoot` material: place the media item (or a still, directly as a visual media clip) and bind it.
- `generate`: [generate-image](../generate-image/SKILL.md) for stills, [generate-video](../generate-video/SKILL.md) for clips (its `still.md` / `video.md` leaves), [generate-narration](../generate-narration/SKILL.md) for voice.
- `author`: [author-overlay](../author-overlay/SKILL.md), [author-scene3d](../author-scene3d/SKILL.md), or [author-world](../author-world/SKILL.md).
- `external`: bring the render back and bind it like imported material.

When the slot is filled, the `slot` field remains (route, intent, notes, drafts) so the beat can be remade or revised. A normal media item with `<path>.meta.json` beside it is still valid for a finished text card or still; it does not have to keep `source.kind: "slot"` once it is truly finished.

## Common mistakes

- Writing `plan.json` or keeping a second provisional timeline outside `edit.json`.
- Leaving gaps in the structure instead of covering the whole duration with slots.
- Adding caption placeholders to the timeline or script.
- Putting `[video]` / `[image]` / `[audio]` at the end of `name` instead of setting `slot.expects.kind`.
- Writing `at` / `duration` in seconds instead of integer frames.
- Over-constraining `expects` so usable material would be rejected.
- Choosing `generate` silently for paid work, or starting generation before the asset-plan and execution approval.
- Pointing `depends` at a missing slot, at itself, or in a cycle.
- Leaving dangling `drafts` references and accepting the `v2.slot-draft-missing` warning.
- Treating `v2.slot-unfilled` as an error, or treating `--plan-only` as a real export.
