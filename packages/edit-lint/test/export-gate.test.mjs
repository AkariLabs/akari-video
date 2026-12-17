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
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { lintProject } from "../src/edit-lint.mjs";
import { formatExportGateLine } from "../src/lint/export-gate.mjs";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(packageRoot, "bin", "edit-lint.mjs");

const PLAIN_HTML = '<div style="position:absolute;inset:0;background:#fff"></div>';
const VIDEO_HTML = '<div style="position:absolute;inset:0"><video autoplay muted loop playsinline></video></div>';
const EXTERNAL_HTML = '<div style="position:absolute;inset:0"><img src="https://example.invalid/x.png"></div>';
// backface の作者側の回避（表裏を別要素・90 度で visibility）を案内する対象。
const BACKFACE_HTML = '<div style="position:absolute;inset:0"><style>@keyframes flip{from{transform:rotateY(0deg)}to{transform:rotateY(180deg)}}</style><div style="position:absolute;inset:0;perspective:900px"><div style="position:absolute;inset:0;transform-style:preserve-3d;animation:flip 4s linear both"><div style="position:absolute;inset:0;backface-visibility:hidden;background:#dc2626">FRONT</div><div style="position:absolute;inset:0;backface-visibility:hidden;background:#16a34a;transform:rotateY(180deg)">BACK</div></div></div></div>';
// インライン script + CSS animation。既定では iframe 隔離にせず部品ベイクの候補になる。
const SCRIPT_HTML = '<div class="x" style="position:absolute;inset:0"><style>@keyframes pop{from{opacity:0}to{opacity:1}}</style><div style="animation:pop 1s linear both">A</div><script>document.body.dataset.ready="1"</script></div>';

function baseEdit(overlay = null, captions = false, look = null) {
  const tracks = [];
  if (overlay) {
    tracks.push({
      id: "visual",
      lane: "visual",
      items: [{ id: overlay.id, at: 0, duration: 30, source: { kind: "html", path: "overlays/part.html" } }],
    });
  }
  if (captions) {
    tracks.push({
      id: "captions",
      lane: "visual",
      items: [{
        id: "captions",
        at: 0,
        duration: 30,
        source: { kind: "captions", path: "captions.json" },
        items: [],
      }],
    });
  }
  return {
    version: 2,
    output: { width: 320, height: 180, fps: 30, ...(look === null ? {} : { look }) },
    sources: [],
    tracks,
  };
}

async function createProject({ overlay = null, html = PLAIN_HTML, captions = false, look = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), "edit-lint-export-gate-"));
  await mkdir(join(root, ".akari"), { recursive: true });
  await mkdir(join(root, "overlays"), { recursive: true });
  await writeFile(join(root, "edit.json"), `${JSON.stringify(baseEdit(overlay, captions, look), null, 2)}\n`);
  if (overlay) await writeFile(join(root, "overlays", "part.html"), html);
  if (captions) {
    await writeFile(join(root, "captions.json"), `${JSON.stringify([
      {
        id: "c-0001",
        start: 0,
        end: 1,
        text: "字幕",
        speaker: null,
        sourceRef: null,
        edited: false,
        text_style: { font_family: "Definitely Missing Font" },
      },
    ], null, 2)}\n`);
  }
  return root;
}

function run(project, args = [], env = {}, { headlessLinux = false } = {}) {
  const childEnv = { ...process.env, AKARI_EXPORT_LINUX_DISPLAY: "none", ...env };
  const preload = [];
  if (headlessLinux) {
    for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "AKARI_EXPORT_LINUX_DISPLAY"]) delete childEnv[name];
    preload.push("--import", 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})');
  }
  return spawnSync(process.execPath, [...preload, cliPath, project, ...args], {
    encoding: "utf8",
    env: childEnv,
  });
}

function parseJson(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`stdout is not JSON:\n${result.stdout}\n${result.stderr}`);
  }
}

function exportFindings(result) {
  return result.findings.filter((finding) => finding.check.startsWith("v2.export-"));
}

// 部品ベイクは AKARI_GPU_PART_BAKE=1 のときだけ有効（契約 2026-08-28 §14）。
const BAKE_ENV = { AKARI_GPU_PART_BAKE: "1" };
const BAKE_OFF_ENV = { AKARI_GPU_PART_BAKE: "" };

test("headless Linux lint selects OSR and retains GPU part diagnostics", async (t) => {
  for (const [projectOptions, id, check, candidates] of [
    [{ overlay: { id: "plain" } }, "plain", "v2.export-engine", []],
    [{ overlay: { id: "clip" }, html: VIDEO_HTML }, "clip", "v2.export-part-degraded", ["clip"]],
    [{ overlay: { id: "remote" }, html: EXTERNAL_HTML }, "remote", "v2.export-part-degraded", []],
    [{ captions: true }, "c-0001", "v2.export-part-unsupported", []],
  ]) {
    await t.test(id, async (part) => {
      const project = await createProject(projectOptions);
      part.after(() => rm(project, { recursive: true, force: true }));
      const args = ["--json", "--no-reports"];
      const env = { AKARI_LANG: "ja", ...BAKE_ENV };
      const display = parseJson(run(project, args, env));
      const headless = parseJson(run(project, args, env, { headlessLinux: true }));
      const { exportGate } = headless;
      assert.equal(headless.verdict, display.verdict);
      assert.equal(exportGate.engine, "osr");
      assert.equal(exportGate.engineReason, "linux-headless");
      assert.equal(exportGate.line, "engine: osr（理由: linux-headless）");
      assert.deepEqual(exportGate.summary, display.exportGate.summary);
      assert.deepEqual(exportGate.bake, display.exportGate.bake);
      assert.deepEqual(exportGate.bake.candidates, candidates);
      assert.deepEqual(exportGate.gpuRefusal, display.exportGate.gpuRefusal);
      assert.deepEqual(exportGate.entries.map(({ outcome, ...entry }) => entry),
        display.exportGate.entries.map(({ outcome, ...entry }) => entry));
      assert.deepEqual(exportFindings(headless).map((finding) => finding.check),
        exportFindings(display).map((finding) => finding.check));
      assert.ok(exportFindings(headless).some((finding) => finding.check === check));
      if (candidates.length > 0) {
        assert.equal(exportGate.entries[0].outcome, "osr");
        const finding = exportFindings(headless).find((finding) => finding.check === check);
        assert.equal(finding.details.outcome, "osr");
        assert.match(finding.message, /全体 OSR/u);
      }
    });
  }
});

test("engine gpu: eligible project gets one info prediction and no verdict change", async () => {
  const project = await createProject({ overlay: { id: "plain" } });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja" }));
    assert.equal(result.verdict, "pass");
    assert.deepEqual(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.bake.candidates, []);
    assert.deepEqual(result.exportGate.entries.map((entry) => entry.id), ["plain"]);
    const engine = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(engine.severity, "info");
    assert.equal(engine.message, "engine: gpu");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("engine gpu (bake): a degraded overlay that can be baked is predicted as gpu + bake", async () => {
  const project = await createProject({ overlay: { id: "clip" }, html: VIDEO_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_ENV }));
    assert.equal(result.verdict, "pass");
    assert.equal(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.bake.candidates, ["clip"]);
    const line = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(line.message, "engine: gpu（ベイク 1 件: clip）");
    const degraded = exportFindings(result).find((finding) => finding.check === "v2.export-part-degraded");
    assert.equal(degraded.severity, "warning");
    assert.match(degraded.message, /overlay clip: degraded/u);
    assert.match(degraded.message, /ベイクで GPU 続行/u);
    assert.equal(degraded.details.outcome, "bake");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("AKARI_GPU_PART_BAKE=1 + DOM_ISOLATED unset: an inline-script fragment is predicted as bake, not dom-isolated", async () => {
  const project = await createProject({ overlay: { id: "scripted" }, html: SCRIPT_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_ENV }));
    assert.equal(result.verdict, "pass");
    assert.equal(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.bake.candidates, ["scripted"]);
    const line = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(line.message, "engine: gpu（ベイク 1 件: scripted）");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("AKARI_GPU_DOM_ISOLATED=1: the same fragment predicts gpu without bake", async () => {
  const project = await createProject({ overlay: { id: "scripted" }, html: SCRIPT_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", AKARI_GPU_DOM_ISOLATED: "1", ...BAKE_ENV }));
    assert.equal(result.verdict, "pass");
    assert.equal(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.bake.candidates, []);
    const line = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(line.message, "engine: gpu");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("backface: the fix names the 90-degree visibility workaround (verdict stays bake)", async () => {
  const project = await createProject({ overlay: { id: "flip" }, html: BACKFACE_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_ENV }));
    assert.equal(result.verdict, "pass");
    assert.deepEqual(result.exportGate.bake.candidates, ["flip"]);
    const degraded = exportFindings(result).find((finding) => finding.check === "v2.export-part-degraded");
    assert.deepEqual(degraded.details.conditions, ["css-3d-transform", "css-3d-backface-hidden", "animation-timing"]);
    assert.match(degraded.message, /表と裏を別要素にして 90 度で visibility を切り替える/u);
    assert.match(degraded.message, /backface-visibility を使わずに DOM 層で直接描ける/u);
    assert.equal(degraded.details.outcome, "bake");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("an active output LUT blocks the bake prediction and names bake-lut-conflict", async () => {
  const project = await createProject({
    overlay: { id: "clip" },
    html: VIDEO_HTML,
    look: { lut: "film-warm", intensity: 1 },
  });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_ENV }));
    assert.equal(result.verdict, "pass");
    assert.equal(result.exportGate.engine, "osr");
    assert.deepEqual(result.exportGate.bake.candidates, []);
    assert.match(result.exportGate.line, /bake-lut-conflict/u);
    const degraded = exportFindings(result).find((finding) => finding.check === "v2.export-part-degraded");
    assert.equal(degraded.details.outcome, "osr");
    assert.match(degraded.message, /bake-lut-conflict/u);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("engine osr: an external URL blocks the bake and the whole export falls back", async () => {
  const project = await createProject({ overlay: { id: "remote" }, html: EXTERNAL_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_ENV }));
    assert.equal(result.exportGate.engine, "osr");
    assert.deepEqual(result.exportGate.bake.candidates, []);
    assert.deepEqual(result.exportGate.bake.blocked.map((entry) => entry.id), ["remote"]);
    const line = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(line.message, "engine: osr（理由: 外部 URL remote）");
    const degraded = exportFindings(result).find((finding) => finding.check === "v2.export-part-degraded");
    assert.match(degraded.message, /全体 OSR に落ちる（外部 URL remote）/u);
    assert.equal(degraded.details.outcome, "osr");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("engine gpu refusal: unsupported caption warns and names --engine gpu refusal", async () => {
  const project = await createProject({ captions: true });
  try {
    const result = parseJson(run(project, ["--json", "--engine", "gpu"], { AKARI_LANG: "ja" }));
    assert.equal(result.exportGate.requested, "gpu");
    assert.equal(result.exportGate.engine, "gpu");
    assert.deepEqual(result.exportGate.gpuRefusal.ids, ["c-0001"]);
    const line = exportFindings(result).find((finding) => finding.check === "v2.export-engine");
    assert.equal(line.message, "engine: gpu（--engine gpu は拒否: unsupported c-0001）");
    const unsupported = exportFindings(result).find((finding) => finding.check === "v2.export-part-unsupported");
    assert.equal(unsupported.severity, "warning");
    assert.match(unsupported.message, /--engine gpu は拒否。auto は OSR/u);
    assert.equal(unsupported.details.outcome, "gpu-refused");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("auto + unsupported predicts osr while still warning about the gpu refusal", async () => {
  const project = await createProject({ captions: true });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "en" }));
    assert.equal(result.exportGate.requested, "auto");
    assert.equal(result.exportGate.engine, "osr");
    assert.match(result.exportGate.line, /^engine: osr \(reason: unsupported c-0001\)$/u);
    const unsupported = exportFindings(result).find((finding) => finding.check === "v2.export-part-unsupported");
    assert.match(unsupported.message, /--engine gpu is refused; auto uses OSR/u);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("default: a bake-target overlay predicts whole OSR with part-bake-disabled (no bake)", async () => {
  const project = await createProject({ overlay: { id: "clip" }, html: VIDEO_HTML });
  try {
    const result = parseJson(run(project, ["--json"], { AKARI_LANG: "ja", ...BAKE_OFF_ENV }));
    assert.equal(result.verdict, "pass");
    assert.equal(result.exportGate.engine, "osr");
    assert.deepEqual(result.exportGate.bake.candidates, []);
    assert.deepEqual(result.exportGate.bake.blocked.map((entry) => ({ id: entry.id, reason: entry.reason })), [
      { id: "clip", reason: "part-bake-disabled" },
    ]);
    assert.equal(result.exportGate.line, "engine: osr（理由: overlay clip: part-bake-disabled）");
    const degraded = exportFindings(result).find((finding) => finding.check === "v2.export-part-degraded");
    assert.equal(degraded.severity, "warning");
    assert.match(degraded.message, /全体 OSR に落ちる（part-bake-disabled）/u);
    assert.equal(degraded.details.outcome, "osr");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("--json carries one exportGate object and the CLI prints the prediction line last", async () => {
  const project = await createProject({ overlay: { id: "clip" }, html: VIDEO_HTML });
  try {
    const executed = run(project, [], { AKARI_LANG: "ja", ...BAKE_ENV });
    assert.equal(executed.status, 0, executed.stderr);
    const lines = executed.stdout.trimEnd().split(/\r?\n/u);
    assert.equal(lines.at(-1), "engine: gpu（ベイク 1 件: clip）");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("report has one export preview section with a per-part table", async () => {
  const project = await createProject({ overlay: { id: "clip" }, html: VIDEO_HTML });
  try {
    const executed = run(project, [], { AKARI_LANG: "ja", ...BAKE_ENV });
    assert.equal(executed.status, 0, executed.stderr);
    const report = await readFile(join(project, ".akari", "reports", "edit-lint-report.html"), "utf8");
    assert.match(report, /書き出しの予告/u);
    assert.match(report, /engine: gpu（ベイク 1 件: clip）/u);
    assert.match(report, /overlay:clip/u);
    assert.match(report, /ベイクで GPU 続行/u);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("the library path stays silent without an injected gate", async () => {
  const project = await createProject({ overlay: { id: "clip" }, html: VIDEO_HTML });
  try {
    const result = await lintProject(project, { writeReports: false });
    assert.equal(result.verdict, "pass");
    assert.equal(exportFindings(result).length, 0);
    assert.equal(result.exportGate, undefined);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("formatExportGateLine keeps the four prediction shapes", () => {
  assert.equal(formatExportGateLine({ engine: "gpu", bake: { candidates: [] }, gpuRefusal: null }), "engine: gpu");
  assert.equal(
    formatExportGateLine({ engine: "gpu", bake: { candidates: ["a", "b"] }, gpuRefusal: null }),
    "engine: gpu（ベイク 2 件: a, b）",
  );
  assert.equal(
    formatExportGateLine({
      engine: "osr",
      bake: { blocked: [{ id: "x", kind: "overlay", reason: "absolute-external-url", conditions: [{ condition: "absolute-external-url" }] }] },
    }),
    "engine: osr（理由: 外部 URL x）",
  );
  assert.equal(
    formatExportGateLine({ engine: "gpu", gpuRefusal: { ids: ["c"] }, bake: { candidates: [] } }),
    "engine: gpu（--engine gpu は拒否: unsupported c）",
  );
});
