import { after } from "node:test";
import { setLanguage } from "../../i18n/index.mjs";

const previousAkariLang = process.env.AKARI_LANG;
process.env.AKARI_LANG = "ja";
setLanguage("ja");
after(() => {
  setLanguage(undefined);
  if (previousAkariLang === undefined) delete process.env.AKARI_LANG;
  else process.env.AKARI_LANG = previousAkariLang;
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { lintProject } from "../src/edit-lint.mjs";
import { formatExportGateLine } from "../src/lint/export-gate.mjs";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(packageRoot, "bin", "edit-lint.mjs");

function baseEdit(withSlot = true) {
  return {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [
        { id: "bg", at: 0, duration: 60, source: { kind: "html", path: "overlays/bg.html" } },
        ...(withSlot ? [{
          id: "slot-closeup",
          name: "商品の寄り [video]",
          at: 60,
          duration: 60,
          source: { kind: "slot" },
          slot: { expects: { kind: "video" }, intent: "手触りが伝わる寄り" },
        }] : []),
      ],
    }],
  };
}

function scriptWithSlots(...slots) {
  return {
    version: 0,
    kind: "akari-script",
    lines: [
      { id: "p-hook", kind: "plan", at: 0, duration: 3, text: "つかみ" },
      ...slots.map((slot, index) => ({ id: `m-0${index + 1}`, kind: "memo", at: 1 + index, text: `メモ${index + 1}`, ...(slot ? { slot } : {}) })),
    ],
  };
}

async function createProject(edit, script) {
  const root = await mkdtemp(join(tmpdir(), "edit-lint-script-slot-"));
  await mkdir(join(root, ".akari"), { recursive: true });
  await mkdir(join(root, "overlays"), { recursive: true });
  await mkdir(join(root, "planning"), { recursive: true });
  await writeFile(join(root, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`);
  await writeFile(join(root, "overlays", "bg.html"), '<div style="position:absolute;inset:0;background:#fff"></div>\n');
  if (script !== undefined) await writeFile(join(root, "planning", "script.json"), `${JSON.stringify(script, null, 2)}\n`);
  return root;
}

test("script.slot-ref warns only when the slot item is missing from edit.json", async () => {
  const project = await createProject(baseEdit(), scriptWithSlots("slot-closeup", "slot-missing", null));
  try {
    const result = await lintProject(project, { writeReports: false });
    const refs = result.findings.filter((finding) => finding.check === "script.slot-ref");
    assert.equal(refs.length, 1, JSON.stringify(result.findings));
    assert.equal(refs[0].severity, "warning");
    assert.match(refs[0].message, /m-02/u);
    assert.match(refs[0].message, /slot-missing/u);
    assert.equal(refs[0].path, "planning/script.json#lines[2].slot");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("script.json without slot refs and without the file both stay quiet", async () => {
  for (const script of [scriptWithSlots("slot-closeup"), undefined]) {
    const project = await createProject(baseEdit(), script);
    try {
      const result = await lintProject(project, { writeReports: false });
      assert.equal(result.findings.filter((finding) => finding.check === "script.slot-ref").length, 0);
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }
});

test("the export prediction appends the unfilled slot count without changing the verdict", async () => {
  const project = await createProject(baseEdit(), scriptWithSlots("slot-closeup"));
  try {
    const executed = spawnSync(process.execPath, [cliPath, project, "--json"], {
      encoding: "utf8",
      env: { ...process.env, AKARI_LANG: "ja" },
    });
    const result = JSON.parse(executed.stdout);
    assert.equal(result.verdict, "pass");
    const prediction = result.findings.find((finding) => finding.check === "v2.export-engine");
    assert.equal(prediction.severity, "info");
    assert.match(prediction.message, /— 空の仮枠 1 件（--storyboard が要る）$/u);
    assert.equal(result.exportGate.slots.length, 1);
    assert.equal(result.exportGate.slots[0].id, "slot-closeup");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("formatExportGateLine leaves projects without slots byte-identical", () => {
  const gate = { engine: "gpu", gpuRefusal: null, bake: { candidates: [] } };
  assert.equal(formatExportGateLine(gate), "engine: gpu");
  assert.equal(formatExportGateLine({ ...gate, slots: [] }), "engine: gpu");
});
