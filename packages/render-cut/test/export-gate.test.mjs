import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { predictExportEngine } from "../src/export-gate.mjs";

const OUTPUT = { width: 320, height: 180, fps: 30 };

function editWithOverlay(id, htmlPath) {
  return {
    version: 2,
    output: { ...OUTPUT },
    sources: [],
    tracks: [],
    cuts: [],
    audio: {},
    overlays: [{ id, html: htmlPath, start: 0, duration: 1 }],
  };
}

async function createProject(files) {
  const root = await mkdtemp(join(tmpdir(), "render-cut-export-gate-"));
  await mkdir(join(root, ".akari"), { recursive: true });
  await mkdir(join(root, "overlays"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(root, name), content);
  }
  return root;
}

test("predictExportEngine: eligible html predicts gpu without bake", async () => {
  const root = await createProject({
    "overlays/plain.html": '<div style="position:absolute;inset:0;background:#fff"></div>',
  });
  try {
    const edit = editWithOverlay("plain", "overlays/plain.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}" });
    assert.equal(gate.engine, "gpu");
    assert.equal(gate.eligibility.eligible, true);
    assert.deepEqual(gate.bake.candidates, []);
    assert.equal(gate.gpuRefusal, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: a baked-only degraded overlay predicts gpu + bake ids", async () => {
  const root = await createProject({
    "overlays/video.html": '<div style="position:absolute;inset:0"><video autoplay muted loop playsinline></video></div>',
  });
  try {
    const edit = editWithOverlay("video-part", "overlays/video.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}" });
    assert.equal(gate.engine, "gpu");
    assert.equal(gate.eligibility.eligible, false);
    assert.deepEqual(gate.bake.candidates, ["video-part"]);
    assert.equal(gate.bake.details[0].conditions.includes("media-element"), true);
    assert.equal(gate.effectiveEligibility.eligible, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: an external URL blocks the bake and predicts osr", async () => {
  const root = await createProject({
    "overlays/external.html": '<div style="position:absolute;inset:0"><img src="https://example.invalid/x.png"></div>',
  });
  try {
    const edit = editWithOverlay("remote", "overlays/external.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}" });
    assert.equal(gate.engine, "osr");
    assert.deepEqual(gate.bake.candidates, []);
    assert.deepEqual(gate.bake.blocked.map((entry) => entry.id), ["remote"]);
    assert.equal(gate.bake.blocked[0].cause, "condition");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: an unsupported caption predicts osr and a gpu refusal", async () => {
  const files = {
    "captions.json": `${JSON.stringify([
      {
        id: "c-0001",
        start: 0,
        end: 1,
        text: "caption",
        speaker: null,
        sourceRef: null,
        edited: false,
        text_style: { font_family: "Definitely Missing Font" },
      },
    ], null, 2)}\n`,
  };
  const root = await createProject(files);
  try {
    const edit = { version: 2, output: { ...OUTPUT }, sources: [], tracks: [], cuts: [], audio: {}, overlays: [] };
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", engine: "gpu" });
    assert.equal(gate.engine, "gpu");
    assert.deepEqual(gate.gpuRefusal.ids, ["c-0001"]);
    assert.equal(gate.eligibility.entries[0].classification, "unsupported");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
