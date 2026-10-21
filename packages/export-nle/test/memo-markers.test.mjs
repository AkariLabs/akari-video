import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { baseTimelineDuration, memoMarkerLabel, normalizeEdit, readScriptMemos } from "../src/edit-model.mjs";
import { buildFcpxml } from "../src/fcpxml.mjs";
import { buildXmeml } from "../src/xmeml.mjs";
import { frameDuration } from "../src/time.mjs";

const edit = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [{ id: "main", path: "main.mp4", proxy: null }],
  tracks: [{
    id: "visual",
    lane: "visual",
    items: [
      { id: "c1", at: 0, duration: 150, source: { kind: "media", src: "main", in: 0, out: 5 } },
      { id: "c2", at: 150, duration: 150, source: { kind: "media", src: "main", in: 5, out: 10 } },
    ],
  }],
};

function context(model) {
  return {
    durations: new Map([["main.mp4", 20]]),
    frameDur: frameDuration(model.output.fps),
    totalDuration: baseTimelineDuration(model),
  };
}

async function projectWithScript(script) {
  const root = await mkdtemp(join(tmpdir(), "export-nle-notes-"));
  if (script !== undefined) {
    await mkdir(join(root, "planning"), { recursive: true });
    await writeFile(join(root, "planning", "script.json"), `${JSON.stringify(script, null, 2)}\n`);
  }
  return root;
}

const script = {
  version: 0,
  kind: "akari-script",
  lines: [
    { id: "p-hook", kind: "plan", at: 0, duration: 3, text: "つかみ" },
    { id: "m-01", kind: "memo", at: 2, text: "ここで図解" },
    { id: "m-02", kind: "memo", at: 7, text: "寄りに切替", slot: "slot-closeup" },
    { id: "m-03", kind: "memo", at: 20, text: "カット範囲外" },
  ],
};

test("readScriptMemos reads only memo lines and keeps the optional slot", async () => {
  const root = await projectWithScript(script);
  try {
    assert.deepEqual(readScriptMemos(root), [
      { id: "m-01", at: 2, text: "ここで図解" },
      { id: "m-02", at: 7, text: "寄りに切替", slot: "slot-closeup" },
      { id: "m-03", at: 20, text: "カット範囲外" },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a project without script.json has no memos", async () => {
  const root = await projectWithScript(undefined);
  try {
    assert.deepEqual(readScriptMemos(root), []);
    const model = normalizeEdit(edit, root);
    assert.deepEqual(model.memos, []);
    const xmeml = buildXmeml(model, context(model));
    const fcpxml = buildFcpxml(model, context(model));
    assert.doesNotMatch(xmeml.xml, /memo:/u);
    assert.doesNotMatch(fcpxml.xml, /memo:/u);
    assert.ok(!xmeml.dropped.some((entry) => entry.field.startsWith("script:")));
    assert.ok(!fcpxml.dropped.some((entry) => entry.field.startsWith("script:")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("xmeml writes memo lines as sequence markers and drops out-of-cut memos", async () => {
  const root = await projectWithScript(script);
  try {
    const model = normalizeEdit(edit, root);
    const { xml, dropped } = buildXmeml(model, context(model));
    assert.match(xml, /<name>memo:ここで図解<\/name>/u);
    assert.match(xml, /<name>memo\[slot-closeup\]:寄りに切替<\/name>/u);
    assert.match(xml, /<name>memo:ここで図解<\/name>[\s\S]*?<in>60<\/in>/u);
    assert.ok(!xml.includes("カット範囲外"));
    assert.deepEqual(
      dropped.filter((entry) => entry.field.startsWith("script:")).map((entry) => entry.field),
      ["script:m-03"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fcpxml attaches memo markers to the containing clip and drops out-of-cut memos", async () => {
  const root = await projectWithScript(script);
  try {
    const model = normalizeEdit(edit, root);
    const { xml, dropped } = buildFcpxml(model, context(model));
    assert.match(xml, /value="memo:ここで図解"/u);
    assert.match(xml, /value="memo\[slot-closeup\]:寄りに切替"/u);
    // 2 秒は最初のクリップ内のローカル時間 2 秒 = 60/30s。
    assert.match(xml, /start="2s" duration="1\/30s" value="memo:ここで図解"/u);
    // 7 秒は 2 本目のクリップ内のローカル時間 7 秒 = 210/30s。
    assert.match(xml, /start="7s" duration="1\/30s" value="memo\[slot-closeup\]:寄りに切替"/u);
    assert.ok(!xml.includes("カット範囲外"));
    assert.deepEqual(
      dropped.filter((entry) => entry.field.startsWith("script:")).map((entry) => entry.field),
      ["script:m-03"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("memoMarkerLabel uses the slot form only when a slot is declared", () => {
  assert.equal(memoMarkerLabel({ text: "plain" }), "memo:plain");
  assert.equal(memoMarkerLabel({ text: "slotted", slot: "slot-a" }), "memo[slot-a]:slotted");
});
