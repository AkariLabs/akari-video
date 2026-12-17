import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateExportGate, predictExportEngine, prepareExportInputs } from "../src/export-gate.mjs";
import { assertGpuEligibility } from "../src/cli-arguments.mjs";

const OUTPUT = { width: 320, height: 180, fps: 30 };

function envWithBake(enabled) {
  const env = { ...process.env, AKARI_EXPORT_LINUX_DISPLAY: "none" };
  if (enabled) env.AKARI_GPU_PART_BAKE = "1";
  else delete env.AKARI_GPU_PART_BAKE;
  return env;
}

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

test("predictExportEngine uses the Linux display mode and retains static eligibility", async (t) => {
  const root = await createProject({ "overlays/plain.html": "<div>overlay</div>" });
  t.after(() => rm(root, { recursive: true, force: true }));
  const edit = editWithOverlay("plain", "overlays/plain.html");
  for (const [platform, env, engine, expected] of [
    ["linux", {}, "auto", "osr"],
    ["linux", { DISPLAY: ":1", AKARI_EXPORT_LINUX_DISPLAY: "headless" }, "auto", "osr"],
    ["linux", {}, "gpu", "gpu"],
    ["linux", { DISPLAY: ":1" }, "auto", "gpu"],
    ["linux", { WAYLAND_DISPLAY: "wayland-0" }, "auto", "gpu"],
    ["linux", { AKARI_EXPORT_LINUX_DISPLAY: "none" }, "auto", "gpu"],
    ["linux", { AKARI_EXPORT_LINUX_DISPLAY: "xvfb" }, "auto", "gpu"],
    ["darwin", { AKARI_EXPORT_LINUX_DISPLAY: "headless" }, "auto", "gpu"],
    ["win32", { AKARI_EXPORT_LINUX_DISPLAY: "headless" }, "auto", "gpu"],
  ]) {
    const gate = await predictExportEngine({
      projectRoot: root, edit, platform, env, engine,
      resolveLauncher: async () => null,
    });
    assert.equal(gate.engine, expected, JSON.stringify({ platform, env, engine }));
    assert.equal(gate.engineReason, expected === "osr" ? "linux-headless" : null);
    assert.deepEqual(gate.eligibility.entries.map((entry) => entry.id), ["plain"]);
    assert.deepEqual(gate.bake.candidates, []);
  }
});

test("headless Linux diagnoses part bake candidates and skips their preparation during export", async (t) => {
  const projectRoot = await createProject({ "overlays/clip.html": "<div><video></video></div>" });
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const edit = editWithOverlay("clip", "overlays/clip.html");
  const env = { AKARI_GPU_PART_BAKE: "1" };
  const inputs = await prepareExportInputs({ projectRoot, edit, env });
  const args = { projectRoot, edit, env, platform: "linux" };
  const gate = await predictExportEngine({ ...args, resolveLauncher: async () => null });
  assert.equal(gate.engine, "osr");
  assert.deepEqual(gate.bake.candidates, ["clip"]);

  let launcherCalls = 0;
  const runtime = await evaluateExportGate({
    ...args,
    ...inputs,
    resolveLauncher: async () => { launcherCalls += 1; return null; },
  });
  assert.equal(runtime.engine, "osr");
  assert.equal(runtime.engineReason, "linux-headless");
  assert.equal(runtime.eligibility, null);
  assert.deepEqual(runtime.bakeSelection.candidates, []);
  assert.equal(launcherCalls, 0);
});

test("predictExportEngine: eligible html predicts gpu without bake", async () => {
  const root = await createProject({
    "overlays/plain.html": '<div style="position:absolute;inset:0;background:#fff"></div>',
  });
  try {
    const edit = editWithOverlay("plain", "overlays/plain.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(false) });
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
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "gpu");
    assert.equal(gate.eligibility.eligible, false);
    assert.deepEqual(gate.bake.candidates, ["video-part"]);
    assert.equal(gate.bake.details[0].conditions.includes("media-element"), true);
    assert.equal(gate.effectiveEligibility.eligible, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const SCRIPT_HTML = '<div class="x" style="position:absolute;inset:0">'
  + '<style>@keyframes pop{from{opacity:0}to{opacity:1}}</style>'
  + '<div style="animation:pop 1s linear both">A</div>'
  + '<script>document.body.dataset.ready="1"</script></div>';

test("predictExportEngine: an inline-script fragment is baked by default (not dom-isolated)", async () => {
  const root = await createProject({ "overlays/scripted.html": SCRIPT_HTML });
  const previous = process.env.AKARI_GPU_DOM_ISOLATED;
  delete process.env.AKARI_GPU_DOM_ISOLATED;
  try {
    const edit = editWithOverlay("scripted", "overlays/scripted.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "gpu");
    assert.equal(gate.eligibility.eligible, false);
    assert.equal(gate.eligibility.entries[0].classification, "degraded");
    assert.equal(gate.eligibility.entries[0].reason, "script-runtime, animation-timing");
    assert.deepEqual(gate.bake.candidates, ["scripted"]);
    assert.equal(gate.effectiveEligibility.eligible, true);
  } finally {
    if (previous === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
    else process.env.AKARI_GPU_DOM_ISOLATED = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: AKARI_GPU_DOM_ISOLATED=1 keeps the same fragment dom-isolated", async () => {
  const root = await createProject({ "overlays/scripted.html": SCRIPT_HTML });
  const previous = process.env.AKARI_GPU_DOM_ISOLATED;
  process.env.AKARI_GPU_DOM_ISOLATED = "1";
  try {
    const edit = editWithOverlay("scripted", "overlays/scripted.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "gpu");
    assert.equal(gate.eligibility.eligible, true);
    assert.equal(gate.eligibility.entries[0].classification, "dom-isolated");
    assert.deepEqual(gate.bake.candidates, []);
  } finally {
    if (previous === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
    else process.env.AKARI_GPU_DOM_ISOLATED = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: an active output LUT blocks baking and predicts osr with bake-lut-conflict", async () => {
  const root = await createProject({ "overlays/scripted.html": SCRIPT_HTML });
  try {
    const base = editWithOverlay("scripted", "overlays/scripted.html");
    const edit = { ...base, output: { ...OUTPUT, look: { lut: "film-warm", intensity: 1 } } };
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "osr");
    assert.deepEqual(gate.bake.candidates, []);
    assert.equal(gate.bake.reasonCode, "bake-lut-conflict");
    assert.match(gate.bake.reason, /bake-lut-conflict/u);
    assert.deepEqual(gate.bake.excluded.map(({ id, reason }) => ({ id, reason })), [
      { id: "scripted", reason: "bake-lut-conflict" },
    ]);
    assert.deepEqual(gate.bake.blocked.map((entry) => ({ id: entry.id, cause: entry.cause, reason: entry.reason })), [
      { id: "scripted", cause: "lut", reason: "bake-lut-conflict" },
    ]);
    assert.equal(gate.effectiveEligibility.eligible, false);

    const zero = { ...base, output: { ...OUTPUT, look: { lut: "film-warm", intensity: 0 } } };
    const zeroGate = await predictExportEngine({ projectRoot: root, edit: zero, editText: "{}", env: envWithBake(true) });
    assert.equal(zeroGate.engine, "gpu");
    assert.deepEqual(zeroGate.bake.candidates, ["scripted"]);
    assert.equal(zeroGate.bake.reasonCode ?? null, null);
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
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "osr");
    assert.deepEqual(gate.bake.candidates, []);
    assert.deepEqual(gate.bake.blocked.map((entry) => entry.id), ["remote"]);
    assert.equal(gate.bake.blocked[0].cause, "condition");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: a degraded fragment nested in a group predicts osr and is not baked", async () => {
  const root = await createProject({
    "overlays/board.html": '<div style="position:absolute;inset:0;background:#fff"></div>',
    "overlays/frag.html": '<div style="position:absolute;inset:0;backface-visibility:hidden;transform:rotateY(20deg);transform-style:preserve-3d"></div>',
  });
  try {
    const edit = {
      version: 2,
      output: { ...OUTPUT },
      sources: [],
      tracks: [
        { id: "v", lane: "visual", items: [
          { id: "board", at: 0, duration: 1, source: { kind: "html", path: "overlays/board.html" } },
        ] },
        { id: "group-track", lane: "visual", items: [
          { id: "grp", at: 0, duration: 1, source: { kind: "group" }, items: [
            { id: "frag", at: 0, duration: 1, source: { kind: "html", path: "overlays/frag.html" } },
          ] },
        ] },
      ],
      // edit-lint の予告と同じ形: overlays にはトラック直下の html しか積まれない。
      overlays: [{ id: "board", html: "overlays/board.html", start: 0, duration: 1 }],
    };
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "osr");
    assert.ok(gate.eligibility.entries.some((entry) => entry.id === "frag" && entry.classification === "degraded"));
    assert.deepEqual(gate.bake.candidates, []);
    assert.deepEqual(gate.bake.excluded.map(({ id, reason }) => ({ id, reason })), [
      { id: "frag", reason: "nested-in-group" },
    ]);
    assert.equal(gate.effectiveEligibility.eligible, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("predictExportEngine: a fragment in front of an earlier HTML sibling is not baked", async () => {
  const root = await createProject({
    "overlays/a.html": '<div style="position:absolute;inset:0;background:#fff"></div>',
    "overlays/frag.html": '<div style="position:absolute;inset:0;backface-visibility:hidden;transform:rotateY(20deg);transform-style:preserve-3d"></div>',
  });
  try {
    const base = {
      version: 2,
      output: { ...OUTPUT },
      sources: [],
      overlays: [
        { id: "html-a", html: "overlays/a.html", start: 0, duration: 1 },
        { id: "frag", html: "overlays/frag.html", start: 0, duration: 1 },
      ],
    };
    const crossed = {
      ...base,
      tracks: [{ id: "v", lane: "visual", items: [
        { id: "html-a", at: 0, duration: 1, source: { kind: "html", path: "overlays/a.html" } },
        { id: "frag", at: 0, duration: 1, source: { kind: "html", path: "overlays/frag.html" } },
      ] }],
    };
    const gate = await predictExportEngine({ projectRoot: root, edit: crossed, editText: "{}", env: envWithBake(true) });
    assert.equal(gate.engine, "osr");
    assert.deepEqual(gate.bake.candidates, []);
    assert.deepEqual(gate.bake.excluded.map(({ id, reason }) => ({ id, reason })), [
      { id: "frag", reason: "overlay-order" },
    ]);

    // 焼く断片が先（背面）なら、後ろの HTML は焼いた後も前面のまま。
    const safe = {
      ...base,
      overlays: [
        { id: "frag", html: "overlays/frag.html", start: 0, duration: 1 },
        { id: "html-a", html: "overlays/a.html", start: 0, duration: 1 },
      ],
      tracks: [{ id: "v", lane: "visual", items: [
        { id: "frag", at: 0, duration: 1, source: { kind: "html", path: "overlays/frag.html" } },
        { id: "html-a", at: 0, duration: 1, source: { kind: "html", path: "overlays/a.html" } },
      ] }],
    };
    const baked = await predictExportEngine({ projectRoot: root, edit: safe, editText: "{}", env: envWithBake(true) });
    assert.equal(baked.engine, "gpu");
    assert.deepEqual(baked.bake.candidates, ["frag"]);
    assert.deepEqual(baked.bake.excluded, []);
    assert.equal(baked.effectiveEligibility.eligible, true);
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

// K1: フラグ無しではベイク候補を返さず、--engine auto は全体 OSR に落ちる。
// 予告と実行（assertGpuEligibility）も同じ判定を読む。
test("predictExportEngine: part bake is disabled by default and predicts whole OSR", async () => {
  const root = await createProject({
    "overlays/video.html": '<div style="position:absolute;inset:0"><video autoplay muted loop playsinline></video></div>',
  });
  try {
    const edit = editWithOverlay("video-part", "overlays/video.html");
    const gate = await predictExportEngine({ projectRoot: root, edit, editText: "{}", env: envWithBake(false) });
    assert.equal(gate.engine, "osr");
    assert.deepEqual(gate.bake.candidates, []);
    assert.equal(gate.bake.reasonCode, "part-bake-disabled");
    assert.match(gate.bake.reason, /AKARI_GPU_PART_BAKE/u);
    assert.deepEqual(gate.bake.blocked.map((entry) => ({ id: entry.id, cause: entry.cause, reason: entry.reason })), [
      { id: "video-part", cause: "disabled", reason: "part-bake-disabled" },
    ]);
    assert.equal(gate.bake.details.length, 0);
    assert.equal(gate.effectiveEligibility.eligible, false);

    // --engine gpu を明示したときは beta.5 と同じく拒否する（同じ eligibility を読む）。
    const explicit = await predictExportEngine({
      projectRoot: root,
      edit,
      editText: "{}",
      engine: "gpu",
      env: envWithBake(false),
    });
    assert.equal(explicit.engine, "gpu");
    assert.deepEqual(explicit.bake.candidates, []);
    assert.equal(explicit.bake.reasonCode, "part-bake-disabled");
    assert.throws(
      () => assertGpuEligibility("gpu", explicit.effectiveEligibility),
      (error) => error.message === "GPU export is ineligible: overlay:video-part:media-element",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
