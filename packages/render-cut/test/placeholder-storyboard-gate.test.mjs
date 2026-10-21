import { after } from 'node:test';
import { setLanguage } from '../../i18n/index.mjs';

setLanguage('ja');
after(() => setLanguage(undefined));

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  RefusalError,
  collectStoryboardSlots,
  parseArguments,
  renderProject,
  resolveStoryboardGate,
  runCli,
} from "../src/render-cut.mjs";

const OVERLAY = '<div style="position:absolute;inset:0;background:#fff"></div>\n';

function editWithSlots(slots = []) {
  return {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [
      {
        id: "visual",
        lane: "visual",
        items: [
          { id: "bg", at: 0, duration: 120, source: { kind: "html", path: "overlays/bg.html" } },
          ...slots,
        ],
      },
    ],
  };
}

function slot(id, extra = {}) {
  return {
    id,
    at: 0,
    duration: 60,
    source: { kind: "slot" },
    slot: { expects: { kind: "video" } },
    ...extra,
  };
}

async function createProject(edit) {
  const root = await mkdtemp(join(tmpdir(), "render-cut-storyboard-"));
  await mkdir(join(root, ".akari"), { recursive: true });
  await mkdir(join(root, "overlays"), { recursive: true });
  await writeFile(join(root, "overlays", "bg.html"), OVERLAY);
  await writeFile(join(root, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`);
  await writeFile(join(root, ".akari", "lint.json"), `${JSON.stringify({ verdict: "pass" })}\n`);
  return root;
}

test("--storyboard parses as a boolean and appears in the usage", async () => {
  assert.equal(parseArguments(["project"]).storyboard, false);
  assert.equal(parseArguments(["project", "--storyboard"]).storyboard, true);
  const lines = [];
  const exit = await runCli(["--help"], { log: (line) => lines.push(line), error: (line) => lines.push(line) });
  assert.equal(exit, 0);
  assert.match(lines.join("\n"), /--storyboard/u);
});

test("collectStoryboardSlots counts empty and draft slots, nested items included", () => {
  const edit = editWithSlots([
    slot("slot-empty"),
    slot("slot-draft", { source: { kind: "slot", standin: "assets/standin.png" } }),
    slot("slot-locked", { locked: true }),
    {
      id: "group",
      at: 0,
      duration: 60,
      source: { kind: "group" },
      items: [slot("slot-nested")],
    },
    { id: "media", at: 0, duration: 30, source: { kind: "media", src: "a", in: 0, out: 1 } },
  ]);
  assert.deepEqual(collectStoryboardSlots(edit), [
    { id: "slot-empty", state: "empty", kind: "video", track: "visual" },
    { id: "slot-draft", state: "draft", kind: "video", track: "visual" },
    { id: "slot-nested", state: "empty", kind: "video", track: "visual" },
  ]);
});

test("resolveStoryboardGate refuses by default, warns under --plan-only, and passes with --storyboard", () => {
  const slots = [{ id: "slot-a" }, { id: "slot-b" }];
  const refused = resolveStoryboardGate(slots, {});
  assert.equal(refused.warning, null);
  assert.match(refused.refusal, /空の仮枠が 2 件/u);
  assert.match(refused.refusal, /slot-a, slot-b/u);
  assert.match(refused.refusal, /--storyboard/u);

  const planOnly = resolveStoryboardGate(slots, { planOnly: true });
  assert.equal(planOnly.refusal, null);
  assert.match(planOnly.warning, /空の仮枠が 2 件/u);

  assert.deepEqual(resolveStoryboardGate(slots, { storyboard: true }), { refusal: null, warning: null });
  assert.deepEqual(resolveStoryboardGate([], {}), { refusal: null, warning: null });
});

test("an unfilled slot refuses the export before the render starts and names the id", async () => {
  const root = await createProject(editWithSlots([slot("slot-closeup")]));
  try {
    await assert.rejects(
      renderProject(root, { engine: "osr" }, { log() {}, error() {} }),
      (error) => error instanceof RefusalError
        && error.exitCode === 2
        && /空の仮枠が 1 件/u.test(error.message)
        && /slot-closeup/u.test(error.message)
        && /--storyboard/u.test(error.message),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("--plan-only warns instead of refusing", async () => {
  const root = await createProject(editWithSlots([slot("slot-closeup")]));
  try {
    const state = await renderProject(root, { engine: "osr", planOnly: true }, { log() {}, error() {} });
    assert.ok(state.warnings.some((warning) => /空の仮枠が 1 件/u.test(warning)), JSON.stringify(state.warnings));
    assert.equal(state.provenance.storyboard, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("--storyboard records the slot provenance and still renders the placeholder cards", async () => {
  const root = await createProject(editWithSlots([
    slot("slot-closeup"),
    slot("slot-audio", { source: { kind: "slot", standin: "assets/standin.png" }, slot: { expects: { kind: "audio" } } }),
  ]));
  try {
    const state = await renderProject(
      root,
      { engine: "osr", planOnly: true, storyboard: true },
      { log() {}, error() {} },
    );
    assert.deepEqual(state.provenance.storyboard, {
      slots: [
        { id: "slot-closeup", state: "empty", kind: "video", track: "visual" },
        { id: "slot-audio", state: "draft", kind: "audio", track: "visual" },
      ],
    });
    assert.ok(!state.warnings.some((warning) => /空の仮枠/u.test(warning)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("--storyboard without unfilled slots records an empty slot list and does not change the plan", async () => {
  const root = await createProject(editWithSlots());
  try {
    const state = await renderProject(
      root,
      { engine: "osr", planOnly: true, storyboard: true },
      { log() {}, error() {} },
    );
    assert.deepEqual(state.provenance.storyboard, { slots: [] });
    assert.ok(!state.warnings.some((warning) => /空の仮枠/u.test(warning)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
