---
name: harvest-playbook
description: "Harvest a finished AKARI Video project's workflow into planning/playbook.md and planning/playbook.json, grouping media by role and leaving external media as empty placeholders. Use when asked to save a project's way of working as a reusable playbook.（旧名: record-playbook）"
---

# Record a playbook

> **Language**: Respond in the user's language — conversation, questions, approval prompts, and the reports and records you write follow the language the user writes in.

## Hard rules

1. A playbook is a document and inventory, not an automatic execution engine. Follow `docs/contract-2026-10-15-playbook-v0.md`.
2. Read `edit.json` through a script, following `docs/guides/edit-json-access.md`. Do not read the entire file into agent context. Never copy source media, source paths, or the original edit into the playbook.
3. Group sources by their role. Sum the duration hints for sources serving the same role. For `own` and `site` material, write an empty placeholder without a sample. Do not put `own` or `site` items in `parts`.
4. Ask the person once for `name`, `category`, and `license` only. Use `CC0-1.0` as the proposed license. Do not ask for each step, role, setting, or part. Fill uncertain wording with `要確認` and refine it from observed evidence.
5. Keep the Markdown headings, including `## 内訳` after `## 必要な素材（仮枠）`, and the JSON schema in sync. For an existing playbook, increment `playbookVersion`. Use atomic writes.
6. The depth 2 role aggregation above is unchanged. To save the **structure** of a finished project instead (tracks, empty slots, settings, dependencies, reusable parts, reuse notes), use the template mode below. A template is `depth: 3` with `template`; see `docs/contract-2026-10-16-template-v0.md` §8.

## Template mode (skeleton extraction)

Use it when the request is to reuse a project as a skeleton: "save this as a template", "start the next one from this", "keep the layout and leave the footage empty".

1. Run `node skills/harvest-playbook/bin/record-playbook.mjs <project-root> --template --id <playbook-id> --name <name> --category <category> [--out <playbooks-dir>] [--license <license>] [--license-own <license>] [--keep-user-notes]`. The default output is `~/.akari/playbooks/<id>/`; `--out` is a playbooks directory (the template is written to `<out>/<id>/`). It never overwrites an existing template. From a scaffolded project, use `.claude/skills/harvest-playbook/bin/record-playbook.mjs`.
2. The helper decides keep / replace / parameterize per element. Media items become empty slot leaves with `slot.frame` / `fit` / `on_*` / `look` / `slot.audio_defaults` / `depends` kept. Recipes (`slot.drafts[].ref`) are bundled under `template/drafts/` with workflow state such as job ids, failure status, and adoption stripped, and their inputs become `slot.depends`. Code parts (html / three / vgpu) keep their content with their files bundled under `template/media/`. `locked`, review annotations, and non-plan notes are not inherited; `--keep-user-notes` keeps `by: "user"` notes.
3. Read the `FINDINGS:` lines the helper prints. They list parameterization candidates (literal text in code parts), site references that were turned into slots, dangling references, and transitions that had to be dropped (a slot leaf cannot carry `source.transition_out`). Mention them to the person; the helper never rewrites the wording automatically.
4. Start the next project from the result with `akari new --from <playbook-id>` (or `akari playbook apply` on an existing project). It copies the tracks, creates the empty slot leaves, renumbers colliding ids (recording the original in `slot.from`), and rewrites `depends` / `link` / `template.slots[].item` through the same mapping. Then fill the slots with the usual skills.
5. Re-check the written template with `node packages/schemas/validate-playbook.mjs <out>/<id>/playbook.json` when the repository checkout is available, and report the placeholder count, the bundled files, and the reuse notes on one screen.

## Procedure

1. Inspect `decisions.json`, the documents in `planning/`, and report types in `.akari/reports/` for the steps and human checkpoints. If the steps cannot be recovered, use four defaults: place media, confirm script, refine cut, export. Mark uncertain `what` text `要確認`.
2. Extract aspect and fps from `edit.json`, and target duration from `.akari/intake.json` (`target.duration_s`), falling back to the used timeline length when no target is set. Caption style/position, default transition, and audio roles currently have no project-level default consumed when new work is created. Preserve those planning values from an existing `planning/playbook.json` when recording an applied playbook; otherwise infer transition from used cuts and audio roles from item gains where possible. Record settings as values to start the next project, not as a copy of every cut.
3. Examine `edit.json` sources and available `analysis.json` tags or speaker observations to name placeholder roles. Use `.akari/asset-references.json` and `.akari/style-usage.json` to identify reusable parts and licenses. Keep only `builtin`, `lab`, and `ai` parts. Check used skills and recipe `requires` for required tools and skills. Derive `beats` from plan lines in `planning/script.json` when present; otherwise use chapter headings in captions or `planning/plan.md` together with visual cut boundaries. Write the `## 内訳` table in `playbook.md`.
4. Run `node skills/harvest-playbook/bin/record-playbook.mjs <project-root> --name <name> --category <category> [--license <license>]` from a repository checkout, or use `.claude/skills/harvest-playbook/bin/record-playbook.mjs` from a scaffolded project. The helper writes deterministic structure and `要確認` defaults. If a video exists in `exports/`, it uses `ffmpeg` and `ffprobe` from PATH to extract 3–5 representative PNG frames into `planning/playbook-preview/frames/` and records relative paths in `preview.frames`. `AKARI_FFMPEG` and `AKARI_FFPROBE` can override those commands. If no export or tool is available, or extraction fails, the helper warns and the outcome section says to record again after export. It clears old PNG frames before each extraction. You may review and replace frame choices while keeping 3–5 frames, the playbook aspect ratio, and a maximum long edge of 640 px. Refine the step wording and role names in both files where evidence supports better names; preserve role grouping and validate after editing with `node packages/schemas/validate-playbook.mjs <project-root>/planning/playbook.json` when the repository checkout is available.
5. Show the playbook and preview frames to the person, then run `node skills/harvest-playbook/bin/record-playbook.mjs <project-root> --install` if they want the reviewed files copied to their local shelf at `~/.akari/playbooks/<id>/`. This standalone install does not record again, so reviewed frame choices survive. The helper changes preview paths to `preview/frames/0N.png` in the shelf copy and replaces an existing copy only when `playbookVersion` is higher.
6. Summarize the flow, placeholder count, part count, and required tools on one screen.
