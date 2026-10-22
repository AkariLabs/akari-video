// 部品ランタイム契約 v0 の証明:
// (1) 条件表は runtimes.mjs の宣言から組み立てられ、移行前の集合と一致する
// (2) 新しいランタイムを表に足すだけで eligibility と page-builder が通る
//     （eligibility.mjs / page-runtime.js は編集しない）
import assert from "node:assert/strict";
import test from "node:test";

import {
  browserManifest, runtimes, runtimeTable, withRuntimes,
} from "../../overlay-runtime/runtimes.mjs";
import { noopEntry, withNoopRuntime } from "../../overlay-runtime/test-harness/fixtures/noop-entry.mjs";
import { withNoopAsyncRuntime } from "../../overlay-runtime/test-harness/fixtures/noop-async-entry.mjs";
import { buildConditionTables, evaluateGpuEligibility } from "../src/eligibility.mjs";
import { buildGpuPage } from "../src/page-builder.mjs";

const noopHtml = '<div><script type="application/json" data-akari-noop-scene>{}</script></div>';

test("every runtime entry declares capabilities / accepts / ready", () => {
  for (const entry of runtimes) {
    assert.equal(typeof entry.id, "string", "id");
    assert.ok(entry.declaration === "default" || typeof entry.declaration?.attr === "string", `${entry.id}: declaration`);
    assert.equal(entry.capabilities?.alpha, "premultiplied", `${entry.id}: alpha`);
    assert.equal(entry.capabilities?.readback, "none", `${entry.id}: readback`);
    assert.equal(entry.capabilities?.audio, "none", `${entry.id}: audio`);
    assert.ok(["bitwise", "tolerance"].includes(entry.capabilities?.determinism), `${entry.id}: determinism`);
    assert.ok(["declared-box", "stage"].includes(entry.capabilities?.size), `${entry.id}: size`);
    assert.ok(entry.capabilities?.time === "continuous"
      || (Array.isArray(entry.capabilities?.time?.fps) && entry.capabilities.time.fps.length === 2), `${entry.id}: time`);
    assert.equal(typeof entry.accepts, "function", `${entry.id}: accepts`);
    assert.ok(["sync", "async"].includes(entry.ready), `${entry.id}: ready`);
  }
});

test("the DOM layer is the default entry and declares the migrated condition sets", () => {
  const dom = runtimes.find((entry) => entry.id === "dom");
  assert.ok(dom);
  assert.equal(dom.declaration, "default");
  assert.deepEqual(dom.scripts, []);
  assert.deepEqual(dom.capabilities, {
    alpha: "premultiplied", readback: "none", audio: "none",
    determinism: "tolerance", size: "stage", time: "continuous",
  });
  const manifest = browserManifest().runtimes.find((entry) => entry.id === "dom");
  assert.equal(manifest.selector, ":not(*)");
  assert.deepEqual(manifest.scripts, []);
  // 能力 true のときだけ layer に加わる条件は表の宣言として持つ（契約 §15.3）。
  // 集合そのもの（domLayerConditions）は能力に依存しない基底のまま。
  assert.deepEqual(dom.conditions.capabilityLayer, {
    backfaceHidden: ["css-3d-backface-hidden"],
    video: ["media-element"],
  });
});

test("buildConditionTables reproduces the pre-migration condition tables exactly", () => {
  const table = buildConditionTables();
  assert.deepEqual(table.overlayConditions.map(([name]) => name), [
    "absolute-external-url",
    "font-face-external-resource",
    "image-external-resource",
    "background-image-external-resource",
    "embedded-context-same-origin",
    "embedded-context",
    "css-3d-transform",
    "css-3d-backface-hidden",
    "self-driving-clock",
    "media-element",
    "vgpu-runtime",
    "three-or-canvas-runtime",
    "script-runtime",
    "animation-timing",
    "advanced-css",
    "glass-runtime",
    "world-runtime",
  ]);
  assert.deepEqual([...table.domLayerConditions], [
    "embedded-context-same-origin", "css-3d-transform", "animation-timing", "advanced-css",
  ]);
  assert.deepEqual([...table.isolatedConditions], [
    "embedded-context-same-origin", "css-3d-transform", "animation-timing", "advanced-css",
    "self-driving-clock", "script-runtime", "three-or-canvas-runtime",
  ]);
  assert.deepEqual([...table.isolatedSignals], ["self-driving-clock", "script-runtime", "three-or-canvas-runtime"]);
  assert.deepEqual([...table.sampledConditions], ["three-or-canvas-runtime", "animation-timing"]);
  assert.deepEqual([...table.compositeConditions], [
    "three-or-canvas-runtime", "animation-timing", "css-3d-transform", "advanced-css",
  ]);
});

test("a new runtime needs only a table entry: eligibility and page-builder see noop", () => {
  const before = [...runtimes];
  try {
    withRuntimes(withNoopRuntime());
    // (a) eligibility: noop のエントリとして返る（same / dom ではない）
    const eligibility = evaluateGpuEligibility({
      edit: { output: { width: 320, height: 180, fps: 30 }, overlays: [{ id: "n", html: noopHtml, start: 0, duration: 1 }] },
    });
    assert.equal(eligibility.entries[0].classification, "noop");
    assert.equal(eligibility.entries[0].reason, "noop-scene");

    // (b) page-builder: manifest に noop が載り、専用の sprite 枠に入る
    const built = buildGpuPage({
      edit: { output: { width: 320, height: 180, fps: 30 }, overlays: [{ id: "n", html: noopHtml, start: 0, duration: 1 }] },
      overlays: [{ id: "n", html: noopHtml, start: 0, duration: 1 }],
      captions: [], projectRoot: "/unused", duration: 1,
      frameEngineBundle: "", pageRuntime: "",
    });
    assert.ok(built.manifest.runtimes.includes("noop"));
    assert.equal(built.spriteManifest.runtimeParts.noop.length, 1);
    assert.equal(built.spriteManifest.runtimeParts.noop[0].id, "n");
    assert.ok(built.runtimeTable.some((entry) => entry.id === "noop"));
    // 表の script もマニフェストに載る（ブラウザに配るのは 1 枚だけ）
    const manifest = browserManifest().runtimes.find((entry) => entry.id === "noop");
    assert.equal(manifest.scripts.length, 1);
    assert.match(manifest.selector, /data-akari-noop-scene/u);
  } finally {
    withRuntimes(before);
  }
  assert.equal(runtimes.some((entry) => entry.id === "noop"), false);
});

test("runtimeTable is JSON-serializable and names hooks instead of functions", () => {
  const table = runtimeTable();
  assert.deepEqual(JSON.parse(JSON.stringify(table)), table);
  const three = table.find((entry) => entry.id === "three");
  assert.equal(three.hooks.mount, "mountThree");
  // three は mount の後 inspect の ready を待つ（契約 §3 規律 4）。
  assert.equal(three.ready, "async");
  assert.equal(three.browserGlobal, "threeRuntime");
  assert.equal(three.capabilities.determinism, "tolerance");
  const dom = table.find((entry) => entry.id === "dom");
  assert.equal(dom.declarationAttr, null);
  assert.equal(dom.ready, "sync");
  // DOM 層と vgpu は ready 概念を持たない（従来どおり sync）。
  assert.equal(table.find((entry) => entry.id === "vgpu").ready, "sync");
  assert.equal(table.find((entry) => entry.id === "glass").ready, "sync");
  assert.equal(noopEntry.hooks, undefined);
});

test("browserManifest carries ready and capabilities for the preview host", () => {
  const manifest = browserManifest();
  for (const [index, entry] of manifest.runtimes.entries()) {
    assert.equal(entry.ready, runtimes[index].ready ?? "sync", `${entry.id}: ready`);
    assert.deepEqual(entry.capabilities, runtimes[index].capabilities, `${entry.id}: capabilities`);
  }
  const three = manifest.runtimes.find((entry) => entry.id === "three");
  assert.equal(three.ready, "async");
  assert.equal(three.browserGlobal, "threeRuntime");
});

test("a ready: async test runtime gets runtimeParts and the overlay sheet without page-runtime branches", () => {
  const before = [...runtimes];
  const html = '<div><script type="application/json" data-akari-noop-async-scene>{}</script></div>';
  try {
    withRuntimes(withNoopAsyncRuntime());
    const built = buildGpuPage({
      edit: { output: { width: 320, height: 180, fps: 30 }, overlays: [{ id: "n", html, start: 0, duration: 1 }] },
      overlays: [{ id: "n", html, start: 0, duration: 1 }],
      captions: [], projectRoot: "/unused", duration: 1,
      frameEngineBundle: "", pageRuntime: "",
    });
    assert.equal(built.eligibility.entries[0].classification, "noopAsync");
    assert.equal(built.spriteManifest.runtimeParts.noopAsync.length, 1);
    assert.ok(built.runtimeTable.some((entry) => entry.id === "noopAsync" && entry.ready === "async"));
    // 断片は overlay sheet に載る。host フックを持たないランタイムは旧来の ready 待ちを
    // 使わないので宣言は抜き、スクリプトは頁へ直接差し込む（待ちは page-runtime の 1 か所）。
    assert.doesNotMatch(built.overlaySheetHtml, /<script type="application\/json"[^>]*data-akari-noop-async-scene/u);
    assert.match(built.overlaySheetHtml, /data-overlay-id="n"/u);
    assert.ok(built.overlaySheetHtml.includes("window.akari.noopAsyncRuntime"));
    assert.match(built.html, /id="akari-overlays"/u);
    const manifest = browserManifest().runtimes.find((entry) => entry.id === "noopAsync");
    assert.equal(manifest.ready, "async");
    assert.equal(manifest.browserGlobal, "noopAsyncRuntime");
  } finally {
    withRuntimes(before);
  }
  assert.equal(runtimes.some((entry) => entry.id === "noopAsync"), false);
});
