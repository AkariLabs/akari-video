import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { generateCaptionOverlays } from "../../render-cut/src/captions.mjs";
import { typewriterDurations, typewriterStepTiming } from "../../render-cut/src/caption-typewriter.mjs";
import { evaluateGpuEligibility } from "../src/eligibility.mjs";
import { inlineFragmentScripts } from "../src/inline-fragment-scripts.mjs";
import { buildGpuPage } from '../src/page-builder.mjs';

// このファイルは dom-isolated の従来動作（R1）を固定する。既定は無効なので、
// フラグ有効時の分類をここで見る。既定側は dom-isolated-optin.test.mjs が持つ。
const previousDomIsolated = process.env.AKARI_GPU_DOM_ISOLATED;
process.env.AKARI_GPU_DOM_ISOLATED = "1";
test.after(() => {
  if (previousDomIsolated === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
  else process.env.AKARI_GPU_DOM_ISOLATED = previousDomIsolated;
});

const require = createRequire(import.meta.url);
const { applyCaptionStylePresets, planCaptionLookMigration, TEXTSTYLE_CATALOG } = require("../../edit-store/lib/index.js");

test('GPU page eligibility keeps migrated and remaining emphasis words identical', () => {
  const edit = { output: { width: 640, height: 360, fps: 30 }, cuts: [], overlays: [] };
  const root = { captions: [{ id: 'c-0001', src: 'main', start: 1, end: 2, text: '赤青',
    words: [{ text: '赤', start: 1, end: 1.5 }, { text: '青', start: 1.5, end: 2 }],
    runs: [{ from: 0, to: 1, style: { color: '#ff0000', scale: 1.4 } }] }],
  emphasis_words: [
    { id: 'e-0001', src: 'main', word: '赤', t_start: 1, t_end: 1.5,
      emotion: 'surprise', style_hint: 'one-char-bang' },
    { id: 'e-0002', src: 'main', word: '青', t_start: 1.5, t_end: 2,
      emotion: 'emphasis', style_hint: 'color-only' },
  ] };
  const migrated = planCaptionLookMigration(root, TEXTSTYLE_CATALOG).next;
  const decide = captions => buildGpuPage({ edit, captions, overlays: [], duration: 2,
    frameEngineBundle: '', pageRuntime: '', slotParamsRuntime: '',
    itemKeyframesRuntime: '', itemMotionRuntime: '' }).eligibility;
  const before = decide(root);
  const after = decide(migrated);
  assert.deepEqual(after.entries, before.entries);
  assert.deepEqual(after.summary, before.summary);
});

function evaluate(overlays, captions = [], extra = {}) {
  return evaluateGpuEligibility({ edit: { overlays, output: {} }, captions, ...extra });
}

test('region filter layers remain GPU eligible', () => {
  const result = evaluateGpuEligibility({
    edit: { output:{}, overlays:[], layers:[{ id:'region', kind:'filter', t:0, duration:1, filter:{type:'invert'} }] },
    captions:[],
  });
  assert.equal(result.eligible, true);
  assert.equal(result.summary.unsupported, 0);
});

test("static HTML is same and eligible", () => {
  const result = evaluate([{ id: "static", html: "<div>hello</div>" }]);
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "same");
  assert.deepEqual(result.summary, { same: 1, three: 0, dom: 0, degraded: 0, unsupported: 0 });
});

test('GPU accepts bundled stack faces and rejects unavailable caption fonts with a reason', () => {
  for (const font_family of ["'Noto Serif JP', serif", 'Noto Serif JP, serif', "'Noto Serif JP'"]) {
    const bundled = evaluate([], [{ id: 'c-serif', text: '字幕', text_style: { font_family } }]);
    assert.equal(bundled.eligible, true, font_family);
  }
  assert.equal(evaluate([], [{ id: 'c-alias', text: '字幕', text_style: { font_family: 'AKARI Noto Sans JP' } }]).eligible, true);
  const missing = evaluate([], [{ id: 'c-missing', text: '字幕', text_style: { font_family: 'Nonexistent Font, serif' } }]);
  assert.equal(missing.eligible, false);
  assert.equal(missing.entries[0].reason, 'caption-font-unavailable:Nonexistent Font');
});

test('rich caption looks use the shared caption raster for cue and inherited styles', () => {
  for (const [key, value] of [
    ['stroke_inner', { color: '#ffffff', width_px: 3 }],
    ['fill_gradient', { colors: ['#fb923c', '#8b5cf6'], angle_deg: 90 }],
    ['extrude', { depth_px: 8, color: '#a16207', angle_deg: 135 }],
  ]) {
    for (const inherited of [false, true]) {
      const cue = { id: 'rich', start: 0, end: 1, text: 'x',
        ...(inherited ? {} : { text_style: { [key]: value } }) };
      const result = evaluateGpuEligibility({ edit: { overlays: [], output: {} },
        captions: [cue], ...(inherited ? { defaultTextStyle: { [key]: value } } : {}) });
      assert.equal(result.eligible, true, `${key} inherited=${inherited}`);
      assert.equal(result.entries[0].classification, 'same');
    }
  }
});

// 2026-10-22-static-depth-relax: inline style の**静的**な depth transform は degraded ではなく
// DOM 層（条件 css-3d-transform）で描く（Station 0 実測: 矩形 MAD 0.13 / 0.22）。ここで
// eligible: false を固定していたのは意図して変えた期待値。時間で変わる深度は従来どおり degraded。
test("depth transforms in CSS animations degrade while static inline depth uses the DOM layer", () => {
  for (const transform of ["perspective(500px) rotateY(30deg)", "rotateX(10deg)", "translateZ(2px)", "translate3d(1px,2px,3px)", "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,2,1)"]) {
    const html = `<style>@keyframes turn{to{transform:${transform}}}</style><div style="animation:turn 2s both">Neutral</div>`;
    assert.equal(evaluate([{ id: "depth", html }]).entries[0].classification, "degraded", transform);
    const inline = evaluate([{ id: "inline", html: `<div style="transform:${transform}">Neutral</div>` }]);
    assert.equal(inline.entries[0].classification, "dom", transform);
    assert.ok(inline.entries[0].conditions.includes("css-3d-transform"), transform);
  }
  assert.equal(evaluate([{ id: "preserve", html: '<div style="transform-style:preserve-3d">Neutral</div>' }]).entries[0].classification, "dom");
  const item = evaluate([{ id: "item", html: '<div>Neutral</div>', keyframes: [{ transform: "translateZ(2px)" }] }]);
  assert.equal(item.entries[0].classification, "degraded");
  assert.ok(item.entries[0].conditions.includes("css-3d-transform"));
  assert.equal(evaluate([{ id: "flat", html: '<style>@keyframes move{to{transform:translate3d(10px,20px,0) translateZ(0)}}</style><div style="animation:move 2s both">Neutral</div>' }]).eligible, true);
});

test("WAAPI keyframe arguments degrade for depth but static CSS geometry keeps its old route", () => {
  const waapi = evaluate([{ id: "waapi", html: '<div>Neutral</div><script>document.querySelector("div").animate([{transform:"rotateY(30deg)"}], {duration:1000})</script>' }]);
  assert.equal(waapi.entries[0].classification, "degraded");
  assert.equal(waapi.entries[0].reason, "css-3d-transform");
  const timingOnly = evaluate([{ id: "timing", html: '<div>Neutral</div><script>document.querySelector("div").animate([{opacity:0},{opacity:1}], {id:"rotateY(30deg)"})</script>' }]);
  assert.notEqual(timingOnly.entries[0].reason, "css-3d-transform");
  for (const declaration of ["transform:rotateX(20deg)", "transform-style:preserve-3d"]) {
    const staticRule = evaluate([{ id: "static", html: `<style>.x{${declaration}}</style><div class="x">Neutral</div>` }]);
    assert.equal(staticRule.entries[0].classification, "dom", declaration);
    assert.equal(staticRule.entries[0].reason, "dom-layer-draw-element", declaration);
  }
});

test("a single declarative 3D scene is eligible", () => {
  const html = '<script type="application/json" data-akari-3d-scene>{"model":"x.glb"}</script>';
  const result = evaluate([{ id: "three", html }]);
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "three");
});

test("the product 3D fragment may contain its render canvas", () => {
  const html = '<div style="position:absolute;inset:0"><canvas style="width:100%;height:100%"></canvas><div data-akari-3d-fallback></div><script type="application/json" data-akari-3d-scene>{"model":"assets/visible-cube.glb"}</script></div>';
  const result = evaluate([{ id: "scene-3d", html }]);
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "three");
  assert.deepEqual(result.entries[0].conditions, ["three-or-canvas-runtime"]);
});

test("the product 3D fragment samples CSS animation on its canvas ancestor chain", () => {
  const html = '<div><style>canvas{animation:spin 1s linear}@keyframes spin{to{transform:rotate(1turn)}}</style><canvas></canvas><script data-akari-3d-scene type="application/json">{}</script></div>';
  const result = evaluate([{ id: "animated-3d", html }]);
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "three");
  assert.equal(result.entries[0].reason, "three-scene-entrance-sampled");
  assert.ok(result.entries[0].conditions.includes("animation-timing"));
});

test("3D rejects video and any script besides its one JSON declaration", () => {
  for (const html of [
    '<canvas></canvas><video></video><script type="application/json" data-akari-3d-scene>{}</script>',
    '<canvas></canvas><script type="application/json" data-akari-3d-scene>{}</script><script type="application/json">{}</script>',
    '<canvas></canvas><script type="application/json" data-akari-3d-scene>{}</script><script>tick()</script>',
  ]) {
    const result = evaluate([{ id: "invalid-3d", html }]);
    assert.equal(result.entries[0].classification, "degraded");
  }
});

test("declarative dynamic overlays use the DOM layer while external overlays remain degraded", () => {
  const result = evaluate([
    { id: "animated", html: "<style>.x{animation: a 1s}</style>" },
    { id: "external", html: '<img src="https://example.invalid/x.png">' },
  ]);
  assert.equal(result.eligible, false);
  assert.equal(result.summary.dom, 1);
  assert.equal(result.summary.degraded, 1);
  assert.equal(result.entries[0].classification, "dom");
  assert.equal(result.entries[0].reason, "dom-layer-draw-element");
  assert.ok(result.entries[0].conditions.includes("animation-timing"));
  assert.ok(result.entries[1].conditions.includes("absolute-external-url"));
});

test("a script tag mentioned only in an HTML comment does not degrade CSS animation", () => {
  const html = "<!-- <script> none </script> --><style>.x{animation:fade 1s linear}@keyframes fade{to{opacity:1}}</style><div class=\"x\"></div>";
  const result = evaluate([{ id: "commented-script", html }]);
  assert.equal(result.entries[0].classification, "dom");
  assert.equal(result.entries[0].reason, "dom-layer-draw-element");
  assert.deepEqual(result.entries[0].conditions, ["animation-timing"]);
});

test("canvas and 3D markers mentioned only in HTML comments do not affect eligibility", () => {
  const html = "<div>static</div><!-- <canvas></canvas> data-akari-3d-scene -->";
  const result = evaluate([{ id: "commented-runtime", html }]);
  assert.equal(result.entries[0].classification, "same");
  assert.deepEqual(result.entries[0].conditions, []);
});

test("animation timing and advanced CSS are eligible separately and together", () => {
  const result = evaluate([
    { id: "animation", html: "<style>.x{transition:opacity 1s}</style>" },
    { id: "advanced", html: "<style>.x{backdrop-filter:blur(4px)}</style>" },
    { id: "both", html: "<style>.x{animation:a 1s;filter:blur(1px)}@keyframes a{}</style>" },
    { id: "property", html: "<style>@property --x{syntax:'<number>';inherits:false;initial-value:0}</style>" },
  ]);
  assert.equal(result.eligible, true);
  assert.deepEqual(result.entries.map((value) => value.classification), ["dom", "dom", "dom", "dom"]);
  assert.deepEqual(result.entries[2].conditions, ["animation-timing", "advanced-css"]);
});

test("DOM layer hard blockers fail closed with stable reasons", () => {
  const fixtures = [
    ["embedded-context", "<iframe></iframe>"],
    ["css-3d-backface-hidden", "<style>.x{perspective:10px}.y{backface-visibility:hidden}</style>"],
    ["media-element", "<video></video>"],
    ["media-element", "<audio></audio>"],
  ];
  for (const [condition, html] of fixtures) {
    const result = evaluate([{ id: condition, html }]);
    assert.equal(result.entries[0].classification, "degraded", html);
    assert.ok(result.entries[0].conditions.includes(condition), html);
  }
});

test("inline self-driving clocks and plain scripts use the isolated DOM layer", () => {
  const fixtures = [
    ["self-driving-clock", "<script>requestAnimationFrame(step)</script>", "dom-isolated-virtual-clock"],
    ["self-driving-clock", "<script>setTimeout(step, 1)</script>", "dom-isolated-virtual-clock"],
    ["self-driving-clock", "<script>setInterval(step, 1)</script>", "dom-isolated-virtual-clock"],
    ["self-driving-clock", "<script>Date.now()</script>", "dom-isolated-virtual-clock"],
    ["self-driving-clock", "<script>performance.now()</script>", "dom-isolated-virtual-clock"],
    ["script-runtime", "<script>tick()</script>", "dom-isolated-inline-script"],
    ["three-or-canvas-runtime", "<canvas></canvas>", "dom-isolated-plain-canvas"],
    ["three-or-canvas-runtime", "<canvas></canvas><script>draw()</script>", "dom-isolated-inline-script"],
  ];
  for (const [condition, html, reason] of fixtures) {
    const result = evaluate([{ id: condition, html }]);
    assert.equal(result.entries[0].classification, "dom-isolated", html);
    assert.equal(result.entries[0].reason, reason, html);
    assert.ok(result.entries[0].conditions.includes(condition), html);
    assert.equal(result.eligible, true, html);
    assert.equal(result.summary.dom, 1, html);
  }
  const withCss = evaluate([{ id: "clock-css", html: "<style>.x{animation:fade 1s}</style><script>requestAnimationFrame(step)</script>" }]);
  assert.equal(withCss.entries[0].classification, "dom-isolated");
  assert.deepEqual(withCss.entries[0].conditions, ["self-driving-clock", "script-runtime", "animation-timing"]);
  // r2 の fixture（clock-css-mix）と同じ形: @keyframes で動く箱 + その外で rAF が描くカウンタ。
  const clockCssMix = `<style>@keyframes vc-slide{from{transform:translateX(0)}to{transform:translateX(1400px)}}.vc-slide{animation:vc-slide 1s linear both}</style><div id="css-box" class="vc-slide"></div><div id="css-count">css 0</div><script>(() => { const count = document.getElementById('css-count'); let frames = 0; const loop = (timestamp) => { frames += 1; count.textContent = 'css ' + frames + ' @ ' + Math.round(timestamp) + 'ms'; requestAnimationFrame(loop); }; requestAnimationFrame(loop); })();</script>`;
  const mix = evaluate([{ id: "clock-css-mix", html: clockCssMix }]);
  assert.equal(mix.entries[0].classification, "dom-isolated");
  assert.equal(mix.entries[0].reason, "dom-isolated-virtual-clock");
  assert.ok(mix.entries[0].conditions.includes("animation-timing"));
  assert.equal(mix.eligible, true);
});

test("script src stays fail-closed instead of entering the isolated DOM layer", () => {
  const external = evaluate([{ id: "external-script", html: '<script src="https://example.invalid/x.js"></script>' }]);
  assert.equal(external.entries[0].classification, "degraded");
  assert.ok(external.entries[0].conditions.includes("absolute-external-url"));
  for (const src of ["./x.js", "overlays/x.js", "file:///project/x.js", "data:text/javascript,void(0)"]) {
    const result = evaluate([{ id: "script-src", html: `<script src="${src}"></script>` }]);
    assert.equal(result.entries[0].classification, "degraded", src);
    assert.ok(result.entries[0].conditions.includes("script-runtime"), src);
  }
  const jsonOnly = evaluate([{ id: "json", html: '<script type="application/json">{"a":1}</script>' }]);
  assert.equal(jsonOnly.entries[0].classification, "same");
  assert.deepEqual(jsonOnly.entries[0].conditions, []);
  const inlineWithVideo = evaluate([{ id: "video-script", html: "<video></video><script>tick()</script>" }]);
  assert.equal(inlineWithVideo.entries[0].classification, "degraded");
});

test("inlining a project-relative script src changes the classification to dom-isolated", async () => {
  const root = await mkdtemp(join(tmpdir(), "akari-eligibility-inline-"));
  try {
    await mkdir(join(root, "overlays", "lib"), { recursive: true });
    await writeFile(join(root, "overlays", "lib", "clock.js"),
      "requestAnimationFrame(() => { document.body.dataset.tick = '1'; });\n");
    const html = '<div class="clock"></div>\n<script src="lib/clock.js"></script>';
    // 取り込み前は hasSource のまま = 従来どおり degraded。
    const raw = evaluate([{ id: "relative-script", html }]);
    assert.equal(raw.entries[0].classification, "degraded");
    assert.deepEqual(raw.entries[0].conditions, ["script-runtime"]);
    // 同じ関数・同じ htmlPath で取り込むと、インライン script として dom-isolated になる。
    const inlined = inlineFragmentScripts(html, {
      projectRoot: root,
      htmlPath: "overlays/clock.fragment",
      overlayId: "relative-script",
    });
    assert.equal(inlined.inlined.length, 1);
    const result = evaluate([{ id: "relative-script", html: inlined.html }]);
    assert.equal(result.entries[0].classification, "dom-isolated");
    assert.equal(result.entries[0].reason, "dom-isolated-virtual-clock");
    assert.deepEqual(result.entries[0].conditions, ["self-driving-clock", "script-runtime"]);
    assert.equal(result.eligible, true);
    // 取り込めない src は関数を通しても degraded のまま。
    for (const src of ["https://example.invalid/x.js", "//example.invalid/x.js",
      "file:///project/x.js", "data:text/javascript,void(0)"]) {
      const external = inlineFragmentScripts(`<script src="${src}"></script>`, {
        projectRoot: root,
        htmlPath: "overlays/clock.fragment",
        overlayId: "relative-script",
      });
      assert.equal(external.inlined.length, 0, src);
      assert.equal(evaluate([{ id: "external", html: external.html }]).entries[0].classification, "degraded", src);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test("only srcdoc iframes use the DOM layer while every other embedded context stays degraded", () => {
  const sameOrigin = [
    '<iframe srcdoc="&lt;p&gt;hello&lt;/p&gt;"></iframe>',
    "<iframe srcdoc='&lt;p&gt;hello&lt;/p&gt;'></iframe>",
  ];
  for (const html of sameOrigin) {
    const result = evaluate([{ id: "iframe", html }]);
    assert.equal(result.entries[0].classification, "dom", html);
    assert.equal(result.entries[0].reason, "dom-layer-draw-element", html);
    assert.ok(result.entries[0].conditions.includes("embedded-context-same-origin"), html);
    assert.ok(!result.entries[0].conditions.includes("embedded-context"), html);
  }
  for (const html of [
    '<iframe src="overlays/inner.html"></iframe>',
    '<iframe src="./overlays/inner.html"></iframe>',
    '<iframe src="file:///project/overlays/inner.html"></iframe>',
    '<iframe src="https://example.invalid/inner.html"></iframe>',
    '<iframe src="//example.invalid/inner.html"></iframe>',
    '<iframe></iframe>',
    '<object data="x.html"></object>',
    '<embed src="x.html">',
    '<iframe srcdoc="&lt;p&gt;ok&lt;/p&gt;"></iframe><object data="x"></object>',
  ]) {
    const result = evaluate([{ id: "embedded", html }]);
    assert.equal(result.entries[0].classification, "degraded", html);
    assert.ok(result.entries[0].conditions.includes("embedded-context"), html);
  }
});

test("same-origin iframe with CSS animation still lands on the DOM layer", () => {
  const result = evaluate([{ id: "iframe", html: '<style>.x{animation:fade 1s}</style><iframe srcdoc="&lt;p&gt;hello&lt;/p&gt;"></iframe>' }]);
  assert.equal(result.entries[0].classification, "dom");
  assert.deepEqual(result.entries[0].conditions, ["embedded-context-same-origin", "animation-timing"]);
});

test("data URI images and fonts no longer raise external-resource conditions", () => {
  const result = evaluate([{ id: "inline", html: '<style>@font-face{font-family:X;src:url(data:font/ttf;base64,AAAA)}.x{background:url("data:image/png;base64,BBBB")}</style><img src="data:image/png;base64,CCCC"><div class="x">t</div>' }]);
  assert.equal(result.eligible, true);
  assert.deepEqual(result.entries[0].conditions, []);
});

test("https images, object, video and backface remain degraded", () => {
  const fixtures = [
    ["absolute-external-url", '<img src="https://example.invalid/x.png">'],
    ["embedded-context", '<object data="x.html"></object>'],
    ["css-3d-backface-hidden", '<style>.x{perspective:10px}.y{backface-visibility:hidden}</style>'],
    ["media-element", "<video></video>"],
  ];
  for (const [condition, html] of fixtures) {
    const result = evaluate([{ id: condition, html }]);
    assert.equal(result.entries[0].classification, "degraded", html);
    assert.ok(result.entries[0].conditions.includes(condition), html);
  }
  assert.equal(evaluate([{ id: "canvas", html: "<canvas></canvas>" }]).entries[0].classification, "dom-isolated");
});

test("3D mixed with another runtime condition is ineligible", () => {
  const html = '<script type="application/json" data-akari-3d-scene>{}</script><style>.x{transition:all 1s}</style>';
  const result = evaluate([{ id: "mixed", html }]);
  assert.equal(result.entries[0].classification, "degraded");
});

test("v2 word styles are native while plain words remain a caption sprite", () => {
  const word = { text: "x", start: 0, end: 1 };
  const captions = ["karaoke", "pop", "reveal", "reveal-word"].map((style) => ({
    id: style, start: 0, end: 1, text: "x", style, words: [word],
  }));
  captions.push({ id: "plain", start: 0, end: 1, text: "x", words: [word] });
  const result = evaluate([], captions);
  assert.equal(result.eligible, true);
  assert.deepEqual(result.entries.map((entry) => entry.reason), [
    "words-native", "words-native", "words-native", "words-native", "caption-sprite",
  ]);
});

test('word tiles with a run plate or shadow use the OSR path', () => {
  for (const look of [{ background: { color: '#ffffff' } }, { glow: { color: '#ffffff' } }]) {
    const result = evaluate([], [{ id: 'rich', start: 0, end: 1, text: 'x', style: 'reveal',
      words: [{ text: 'x', start: 0, end: 1 }], runs: [{ from: 0, to: 1, look }] }]);
    assert.equal(result.eligible, false);
    assert.equal(result.entries[0].reason, 'caption-run-plate-words-native');
  }
});

test('typewriter with run effects uses OSR in either direction', () => {
  for (const slot of ['in', 'out']) for (const look of [
    { background: { color: '#ffffff' } }, { glow: { color: '#ffffff' } },
    { shadow: { color: '#ffffff' } },
  ]) {
    const result = evaluate([], [{ id: 'tw', start: 0, end: 1, text: 'x',
      text_style: { animation: { [slot]: { id: 'typewriter' } } },
      runs: [{ from: 0, to: 1, look }] }]);
    assert.equal(result.eligible, false);
    assert.equal(result.entries[0].reason, 'caption-run-effects-typewriter');
  }
});

test('explicit zero run effects keep word and typewriter captions on GPU', () => {
  const zero = { color: '#ff3355', stroke: { width_px: 0 },
    shadow: { color: '#000000', opacity: 0 }, glow: { color: '#000000', density: 0 } };
  const cases = [
    { row: { style: 'karaoke', words: [{ text: 'x', start: 0, end: 1 }] },
      look: zero, reason: 'words-native' },
    { row: { style: 'karaoke', words: [{ text: 'x', start: 0, end: 1 }] },
      look: { ...zero, background: { color: '#ffffff', opacity: 0 } }, reason: 'words-native' },
    { row: { style: 'karaoke', words: [{ text: 'x', start: 0, end: 1 }] },
      look: { ...zero, background: { color: '#ffffff' } }, reason: 'caption-run-plate-words-native' },
    { row: { text_style: { animation: { in: { id: 'typewriter' } } } },
      look: zero, reason: 'caption-sprite' },
    { row: { text_style: { animation: { in: { id: 'typewriter' } } } },
      look: { ...zero, shadow: { color: '#000000', opacity: 0.9 } },
      reason: 'caption-run-effects-typewriter' },
  ];
  for (const { row, look, reason } of cases) {
    const result = evaluate([], [{ id: 'run', start: 0, end: 1, text: 'x', ...row,
      runs: [{ id: 'r-0001', from: 0, to: 1, look }] }]);
    assert.equal(result.entries[0].reason, reason);
  }
});

test('GPU page builder agrees with direct eligibility for typewriter run effects', () => {
  const edit = { output: { width: 640, height: 360, fps: 30 }, cuts: [], overlays: [] };
  const captions = { captions: [{ id: 'c-0001', start: 0, end: 2, text: 'AB',
    text_style: { animation: { in: { id: 'typewriter' } } },
    runs: [{ id: 'r-0001', from: 0, to: 1,
      look: { background: { color: '#ffd948', padding_px: 8 } } }] }] };
  const direct = evaluateGpuEligibility({ edit, captions });
  const page = buildGpuPage({ edit, captions, overlays: [], duration: 2,
    frameEngineBundle: '', pageRuntime: '', slotParamsRuntime: '',
    itemKeyframesRuntime: '', itemMotionRuntime: '' });
  assert.equal(direct.entries[0].reason, 'caption-run-effects-typewriter');
  assert.equal(page.eligibility.entries[0].reason, direct.entries[0].reason);
});

test('gradient with an outline ignores run effect declarations for GPU eligibility', () => {
  const row = { id: 'grad', start: 0, end: 1, text: 'AB',
    text_style: { fill_gradient: { colors: ['#ffee00', '#ff2200'], angle_deg: 90 },
      stroke: { color: '#000000', width_px: 3 } } };
  const withEffects = evaluate([], [{ ...row, runs: [{ from: 0, to: 1,
    look: { background: { color: '#ffd948' }, glow: { color: '#00e5ff' } } }] }]);
  const withoutEffects = evaluate([], [{ ...row, runs: [{ from: 0, to: 1,
    look: {} }] }]);
  assert.deepEqual(withEffects.entries, withoutEffects.entries);
});

test("unknown word style and unknown caption motion fail closed", () => {
  const result = evaluate([], [
    { id: "style", start: 0, end: 1, text: "x", style: "future" },
    { id: "motion", start: 0, end: 1, text: "x", text_style: { animation: { in: { id: "future" } } } },
  ]);
  assert.equal(result.eligible, false);
  assert.deepEqual(result.entries.map((entry) => entry.reason), [
    "caption-style-unsupported:future", "caption-motion-future-unsupported",
  ]);
});

test("malformed emphasis is ignored like captions.mjs normalization", () => {
  const result = evaluate([], [{ id: "caption", start: 0, end: 1, text: "x" }], {
    emphasisWords: [{ text: "x" }],
  });
  assert.equal(result.eligible, true);
  assert.deepEqual(result.entries.map((entry) => entry.reason), ["caption-sprite"]);
});

test("karaoke mixed with one-char-bang emphasis fails closed", () => {
  const result = evaluate([], [{
    id: "mixed", start: 0, end: 2, text: "xy", style: "karaoke",
    words: [{ text: "x", start: 0, end: 1 }, { text: "y", start: 1, end: 2 }],
  }], { emphasisWords: [{ id: "e-0001", t_start: 0, t_end: 1, word: "x", emotion: "pain" }] });
  assert.equal(result.eligible, false);
  assert.equal(result.entries[0].reason, "words-native-color-and-geometry-mixed");
});

test("portrait promotion agrees with the canonical caption DOM output", () => {
  const cue = {
    id: "c-0001", start: 0, end: 2, text: "これは十分に長い縦長字幕です",
    words: [{ text: "これは十分に長い縦長字幕です", start: 0, end: 2 }],
  };
  const output = { width: 1080, height: 1920 };
  const eligibility = evaluateGpuEligibility({ edit: { overlays: [], output }, captions: [cue] });
  const [overlay] = generateCaptionOverlays([cue], [], { output });
  assert.equal(eligibility.entries[0].reason, "words-native");
  assert.match(overlay.html, /akari-caption__reveal-group/u);
});

test("supported caption motion remains eligible", () => {
  const result = evaluate([], [{ id: "caption", text_style: { animation: { in: { id: "zoom-pop" } } } }]);
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "same");
});

test("GPU eligibility は style_preset 参照と値焼き込みを同じ分類にする", () => {
  const record = { id: "caption", start: 0, end: 1, text: "x" };
  for (const [id, preset] of Object.entries(TEXTSTYLE_CATALOG)) {
    const referenced = applyCaptionStylePresets([{ ...record, style_preset: id }], TEXTSTYLE_CATALOG).root;
    const byReference = evaluateGpuEligibility({ edit: { overlays: [], output: {} }, captions: referenced });
    const burned = evaluateGpuEligibility({
      edit: { overlays: [], output: {} },
      captions: [{ ...record, text_style: preset.style }],
    });
    assert.deepEqual(byReference.entries, burned.entries, id);
    assert.deepEqual(byReference.summary, burned.summary, id);
  }
});

test("per-cue animation merges slots over the default style", () => {
  const result = evaluate([], [{ id: "caption", text_style: { animation: { in: { id: "fade-up" } } } }], {
    defaultTextStyle: { animation: { loop: { id: "wipe-right" } } },
  });
  assert.equal(result.eligible, true);
  assert.equal(result.entries[0].classification, "same");
});

test('文字送りは GPU で受け付ける', () => {
  const result = evaluate([], [{ id: 'caption', text_style: { animation: { in: { id: 'typewriter' } } } }]);
  assert.equal(result.eligible, true);
});

test('gradient with typewriter stays ineligible while the reference draws no ink', () => {
  const result = evaluate([], [{ id: 'caption', text_style: {
    animation: { in: { id: 'typewriter' } },
    fill_gradient: { colors: ['#fb923c', '#8b5cf6'], angle_deg: 90 },
  } }]);
  assert.equal(result.eligible, false);
  assert.equal(result.entries[0].reason, 'caption-typewriter-gradient-osr-empty');
});

test('typewriter delays divide entrance and exit equally by grapheme', () => {
  const second = typewriterStepTiming(4, 1, .6, .4, 2);
  const fourth = typewriterStepTiming(4, 3, .6, .4, 2);
  assert.ok(Math.abs(second.inDelay - .3) < 1e-12);
  assert.ok(Math.abs(second.outDelay - 1.7) < 1e-12);
  assert.ok(Math.abs(fourth.inDelay - .6) < 1e-12);
  assert.ok(Math.abs(fourth.outDelay - 1.9) < 1e-12);
});

test('typewriter duration clamping is shared with the reference HTML', () => {
  assert.deepEqual(typewriterDurations({ in: { id: 'typewriter' }, out: { id: 'typewriter' } }, .3),
    { enterDuration: .3, exitDuration: .3 });
  assert.deepEqual(typewriterDurations({ in: { id: 'typewriter', duration_sec: .2 },
    out: { id: 'typewriter', duration_sec: .9 } }, .4),
  { enterDuration: .2, exitDuration: .4 });
  assert.deepEqual(typewriterDurations({}, 0), { enterDuration: .05, exitDuration: .05 });
});

test("flat translate3d/translateZ and same-document url(#) references stay eligible (#33, #34)", () => {
  const same = [
    ["translate3d-zero", "<style>.x{transform:translate3d(1px,2px,0)}</style>"],
    ["translate3d-zero-px", "<style>.x{transform:translate3d(1px, 2px, 0px)}</style>"],
    ["translate3d-negative-zero", "<style>.x{transform:translate3d(1px,2px,-0.0em)}</style>"],
    ["translateZ-zero", "<style>.x{transform:translateZ(0)}</style>"],
    ["translate3d-var-xy", "<style>.x{transform:translate3d(var(--x, 10px), var(--y), 0)}</style>"],
    ["translate3d-calc-x", "<style>.x{transform:translate3d(calc(1px + 2px), 0, 0px)}</style>"],
    ["fragment-url", "<style>.x{background:url(#grad)}</style>"],
    ["inline-no-semicolon", '<span style="background: var(--tsukui, #F2B441)"></span>'
      + '<svg><defs><linearGradient id="land"></linearGradient></defs><path fill="url(#land)"/></svg>'],
  ];
  for (const [id, html] of same) {
    const result = evaluate([{ id, html }]);
    assert.equal(result.entries[0].classification, "same", html);
    assert.deepEqual(result.entries[0].conditions, [], html);
  }
  // 入場アニメーションの keyframes 内の flat translate3d は DOM 層のまま（3D 条件が付かない）
  const keyframes = evaluate([{ id: "keyframes", html: "<style>@keyframes a{from{transform:translate3d(0,0,0)}to{transform:TRANSLATE3D(0, -20px, 0)}}</style>" }]);
  assert.equal(keyframes.entries[0].classification, "dom");
  assert.deepEqual(keyframes.entries[0].conditions, ["animation-timing"]);
  const geometry = [
    ["css-3d-transform", "<style>.x{transform:translate3d(1px,2px,3px)}</style>"],
    ["css-3d-transform", "<style>.x{transform:translate3d(1px,2px,var(--z))}</style>"],
    ["css-3d-transform", "<style>.x{transform:translate3d(1px,2px)}</style>"],
    ["css-3d-transform", "<style>.x{transform:translate3d(var(--x), 0, var(--z))}</style>"],
    ["css-3d-transform", "<style>.x{transform:translate3d(calc(1px + 2px), 0, calc(0px + 1px))}</style>"],
    ["css-3d-transform", "<style>.x{transform:translateZ(var(--z, 0))}</style>"],
    ["css-3d-transform", "<style>.x{transform:translate3d(1px, 2px, 0</style>"],
    ["css-3d-transform", "<style>.x{transform:translateZ(2px)}</style>"],
  ];
  for (const [condition, html] of geometry) {
    const result = evaluate([{ id: condition, html }]);
    assert.equal(result.entries[0].classification, "dom", html);
    assert.ok(result.entries[0].conditions.includes(condition), html);
  }
  const degraded = [
    ["background-image-external-resource", "<style>.x{background-image: url(foo.png)}</style>"],
    ["background-image-external-resource", "<div style=\"background: url('assets/bg.png')\"></div>"],
  ];
  for (const [condition, html] of degraded) {
    const result = evaluate([{ id: condition, html }]);
    assert.equal(result.entries[0].classification, "degraded", html);
    assert.ok(result.entries[0].conditions.includes(condition), html);
  }
});

// ---- ランタイム宣言の取りこぼし防止（issue: GPU 書き出しが world overlay のランタイムを走らせない）----
import { runtimes as overlayRuntimes } from "../../overlay-runtime/runtimes.mjs";

test("world overlay（data-akari-world-scene）は GPU 適格にならず degraded に落ちる", () => {
  const html = '<div class="akari-world"><script type="application/json" data-akari-world-scene>{"worlds":[]}</script></div>';
  const result = evaluate([{ id: "world", html }]);
  assert.equal(result.eligible, false);
  assert.equal(result.entries[0].classification, "degraded");
  assert.match(result.entries[0].reason, /world-runtime/u);
});

test("glass overlay（data-akari-glass-scene）も同じく degraded", () => {
  const html = '<div data-akari-glass><script type="application/json" data-akari-glass-scene>{"backdrop":"x.png"}</script></div>';
  const result = evaluate([{ id: "glass", html }]);
  assert.equal(result.eligible, false);
  assert.match(result.entries[0].reason, /glass-runtime/u);
});

test("runtimes.mjs の全ランタイム宣言が条件表に乗っている（マニフェスト drift ガード）", () => {
  // DOM は宣言を持たない（declaration: "default"）ので、この guard の対象外。
  assert.ok(overlayRuntimes.some((entry) => entry.id === "dom" && entry.declaration === "default"));
  for (const entry of overlayRuntimes) {
    if (entry.declaration === "default") continue;
    const html = `<div><script type="application/json" ${entry.declaration.attr}>{}</script></div>`;
    const result = evaluate([{ id: entry.id, html }]);
    const { classification } = result.entries[0];
    assert.notEqual(classification, "same", `${entry.id}: 静止スプライト扱いになっている`);
    assert.notEqual(classification, "dom", `${entry.id}: DOM 層扱いになっている`);
  }
});

// 図形アイテムはインライン SVG（xmlns="http://www.w3.org/2000/svg"）へ降下する。名前空間宣言は
// 取得されない識別子なので absolute-external-url に数えず、実際の外部参照だけを拒否し続ける。
const { shapeMarkup, shapeSourceFromPreset } = require("../../edit-store/lib/index.js");

function shapeVariants() {
  const rows = readFileSync(new URL("../../../presets/shapes/index.jsonl", import.meta.url), "utf8")
    .trimEnd().split("\n").map((line) => JSON.parse(line));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const variants = rows.map((row) => ({ id: row.id, source: shapeSourceFromPreset(row, byId) }));
  const gradient = { type: "linear", angle: 45, stops: [{ offset: 0, color: "#ff0000" }, { offset: 1, color: "#0000ff80" }] };
  for (const style of ["ellipse", "rounded", "rect", "jagged", "burst", "cloud", "wobble"]) {
    for (const tail of ["point", "dots", "none"]) {
      for (const dash of ["solid", "dash", "dot"]) {
        variants.push({ id: `bubble-${style}-${tail}-${dash}`, source: { kind: "shape", shape: "bubble", params: { style, tail, dash } } });
      }
    }
  }
  for (const cap of ["none", "triangle", "chevron", "bar", "square", "circle", "diamond"]) {
    variants.push({ id: `line-${cap}`, source: { kind: "shape", shape: "line", params: { startCap: cap, endCap: cap, startCapFilled: false, dash: "dash", lineCap: "round" } } });
  }
  for (const shape of ["rect", "rounded-rect", "ellipse", "line", "arrow", "speech-bubble"]) {
    variants.push({ id: `legacy-${shape}`, source: { kind: "shape", shape, params: { stroke: "#000000", strokeWidth: 4 } } });
    variants.push({ id: `gradient-${shape}`, source: { kind: "shape", shape, params: { fill: gradient, stroke: { ...gradient, type: "radial" }, strokeWidth: 6, dash: "dot" } } });
  }
  return variants;
}

test("shape items (every preset, bubble style, tail, dash, cap, gradient) stay static sprites despite xmlns", () => {
  const variants = shapeVariants();
  assert.ok(variants.length > 300);
  for (const { id, source } of variants) {
    const html = shapeMarkup(source, id, 1280, { scale: 1.5 });
    assert.match(html, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
    const result = evaluate([{ id, html }]);
    assert.equal(result.eligible, true, `${id}: ${result.entries[0].reason}`);
    assert.equal(result.entries[0].classification, "same", id);
    assert.deepEqual(result.entries[0].conditions, [], id);
  }
});

test("namespace declarations are ignored but real external references in the same SVG are refused", () => {
  const ns = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const eligible = evaluate([
    { id: "svg", html: `<svg ${ns} width="10" height="10"><path d="M0 0L10 10" fill="url(#g)"/></svg>` },
    { id: "xhtml", html: '<div xmlns="http://www.w3.org/1999/xhtml">static</div>' },
    { id: "single", html: "<svg xmlns='http://www.w3.org/2000/svg'\n  xmlns:inkscape='http://www.inkscape.org/namespaces/inkscape'></svg>" },
  ]);
  assert.equal(eligible.eligible, true);
  assert.deepEqual(eligible.entries.map((value) => value.conditions), [[], [], []]);
  for (const html of [
    `<svg ${ns}><image href="https://example.invalid/x.png"/></svg>`,
    `<svg ${ns}><image xlink:href="http://example.invalid/x.png"/></svg>`,
    `<svg ${ns}><use href="file:///etc/x.svg#a"/></svg>`,
    `<svg ${ns}><rect style="fill:url(https://example.invalid/p.svg#p)"/></svg>`,
    `<svg ${ns} xml:base="https://example.invalid/"><image href="x.png"/></svg>`,
    '<div><a href="https://example.invalid/">link</a></div>',
    '<p>see http://example.invalid/</p>',
    // タグの外に書かれた xmlns= は宣言ではないので外さない。
    '<p>xmlns="https://example.invalid/x"</p>',
    // 値に空白や <> を含むものは名前空間 URI ではないので外さない（中の URL を隠させない）。
    '<div title=\' xmlns="</div><img src=https://example.invalid/x.png>"\'></div>',
    '<svg xmlns="http://example.invalid/ https://example.invalid/x"></svg>',
  ]) {
    const result = evaluate([{ id: "external", html }]);
    assert.equal(result.eligible, false, html);
    assert.equal(result.entries[0].classification, "degraded", html);
    assert.ok(result.entries[0].conditions.includes("absolute-external-url"), html);
  }
});

import { withoutImageDataUriPayloads } from "../src/eligibility.mjs";

test("image data URI payload URLs do not disqualify static overlays", () => {
  const cases = [
    `<div class="t"><style>.t .a { --m: url('data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="10" height="10"%3E%3C/svg%3E'); }</style><div class="a"></div></div>`,
    `<style>.a{--m:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E")}</style>`,
    `<style>.a{--m:url(data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E)}</style>`,
    `<style>.a{--m:URL( 'DATA:IMAGE/SVG+XML,%3Csvg xmlns="http://www.w3.org/2000/svg"%3E%3C/svg%3E' )}</style>`,
    `<div style="--m:url('data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E')"></div>`,
    `<img src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3C/svg%3E">`,
    `<svg xmlns="http://www.w3.org/2000/svg"><image href='data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"%3E%3C/svg%3E'/></svg>`,
    String.raw`<style>.a{--m:url('data:image/svg+xml,%3Ctext%3Eit\'s http://x%3C/text%3E')}</style>`,
  ];
  for (const html of cases) {
    const result = evaluate([{ id: "image-data", html }]);
    assert.equal(result.eligible, true, html);
    assert.deepEqual(result.entries[0].conditions, [], html);
  }
});

test("external URLs outside image data URI payloads remain disqualifying", () => {
  const cases = [
    `url('data:image/svg+xml,%3Csvg%3E%3C/svg%3E'), url(https://example.invalid/x.png)`,
    `url('data:text/css,@import url(https://example.invalid/a.css)')`,
    `<a href="data:text/html,<img src=https://example.invalid/x.png>">`,
    `<div style="--m:url('data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E"></div>`,
    `<p>data:image/svg+xml,https://example.invalid/</p>`,
    `<div title="data:image/png,https://example.invalid/x"></div>`,
    `<div style="background:url(&quot;data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E&quot;)"></div>`,
  ];
  for (const html of cases) {
    const result = evaluate([{ id: "external", html }]);
    assert.ok(result.entries[0].conditions.includes("absolute-external-url"), html);
  }
});

test("image data URI stripping returns the same string when no eligible context exists", () => {
  const html = `<p>data:image/svg+xml,https://example.invalid/</p>`;
  assert.strictEqual(withoutImageDataUriPayloads(html), html);
});

test("unterminated image data URI values never hide later external URLs", () => {
  const cases = [
    `<div style="--m:url('data:image/png,AAAA"></div><svg><image href="https://example.invalid/x.png"/></svg><p title='x'>t</p>`,
    `<style>.a{--m:url('data:image/png,AAAA</style><svg><image href="https://example.invalid/x.png"/></svg><p title='x'>t</p>`,
    `<style>.a{--m:url('data:image/png,AAAA\n);content:url(https://example.invalid/x.png);--z:'}</style>`,
    `<div style="background:url(data:image/png,AAA" x="https://example.invalid/x.png" y=)"></div>`,
  ];
  for (const html of cases) {
    const result = evaluate([{ id: "external-after-image-data", html }]);
    assert.ok(result.entries[0].conditions.includes("absolute-external-url"), html);
  }
});

// 契約 §15: 能力プローブが「この版は 0 度で backface を落とす」と実測したときだけ
// css-3d-backface-hidden を DOM 層の条件として扱う。未知なら従来どおり degraded。
const BACKFACE_FRAGMENT = `<style>
  .bc { position: absolute; inset: 0; width: 640px; height: 360px; perspective: 900px; }
  .bc .flip { position: absolute; left: 80px; top: 80px; width: 320px; height: 160px; transform-style: preserve-3d; transform: rotateY(0deg); }
  .bc .face { position: absolute; inset: 0; backface-visibility: hidden; background: #dc2626; }
  .bc .back { background: #16a34a; transform: rotateY(180deg); }
</style><div class="bc"><div class="flip"><div class="face"></div><div class="face back"></div></div></div>`;

test("capabilities gate css-3d-backface-hidden for the DOM layer", () => {
  const unknown = evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }]).entries[0];
  assert.equal(unknown.classification, "degraded");
  assert.equal(unknown.reason, "css-3d-transform, css-3d-backface-hidden");
  assert.equal(unknown.capabilityUsed, undefined);

  const measuredFalse = evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }], [], {
    capabilities: { backfaceHidden: false },
  }).entries[0];
  assert.equal(measuredFalse.classification, "degraded");
  assert.equal(measuredFalse.capabilityUsed, undefined);

  const measuredTrue = evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }], [], {
    capabilities: { backfaceHidden: true },
  });
  assert.equal(measuredTrue.entries[0].classification, "dom");
  assert.equal(measuredTrue.entries[0].reason, "dom-layer-draw-element");
  assert.deepEqual(measuredTrue.entries[0].capabilityUsed, ["backfaceHidden"]);
  assert.equal(measuredTrue.eligible, true);
});

test("backface capability does not relax other dynamic conditions", () => {
  const html = `${BACKFACE_FRAGMENT}<video></video>`;
  const result = evaluate([{ id: "bc", html }], [], { capabilities: { backfaceHidden: true } });
  assert.equal(result.entries[0].classification, "degraded");
  assert.ok(result.entries[0].conditions.includes("media-element"));
  assert.equal(result.entries[0].capabilityUsed, undefined);
});

test("child process page build follows the cached capabilities bootstrap", async () => {
  const { setProcessGpuCapabilities } = await import("../src/eligibility.mjs");
  try {
    setProcessGpuCapabilities({ backfaceHidden: true });
    const inherited = evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }]).entries[0];
    assert.equal(inherited.classification, "dom");
    assert.deepEqual(inherited.capabilityUsed, ["backfaceHidden"]);
    // 明示 null は「未知」でプロセスの既定値を上書きする（render-cut のキャッシュ無し）。
    const explicit = evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }], [], { capabilities: null }).entries[0];
    assert.equal(explicit.classification, "degraded");
  } finally {
    setProcessGpuCapabilities(null);
  }
  assert.equal(evaluate([{ id: "bc", html: BACKFACE_FRAGMENT }]).entries[0].classification, "degraded");
});

// 契約 §15.3: capabilities.video === true の版だけ media-element を DOM 層の条件として扱う。
// false / 未知は従来どおり degraded（= ベイク）。外部 URL の video は対象外のまま。
const VIDEO_FRAGMENT = `<video src="../assets/part.mp4" autoplay muted loop playsinline
  style="display:block;width:100%;height:100%;object-fit:cover"></video>`;

test("capabilities gate media-element for the DOM layer (video)", () => {
  const unknown = evaluate([{ id: "v", html: VIDEO_FRAGMENT }]).entries[0];
  assert.equal(unknown.classification, "degraded");
  assert.equal(unknown.reason, "media-element");
  assert.deepEqual(unknown.conditions, ["media-element"]);
  assert.equal(unknown.capabilityUsed, undefined);

  const measuredFalse = evaluate([{ id: "v", html: VIDEO_FRAGMENT }], [], {
    capabilities: { video: false },
  }).entries[0];
  assert.equal(measuredFalse.classification, "degraded");
  assert.equal(measuredFalse.reason, "media-element");
  assert.equal(measuredFalse.capabilityUsed, undefined);

  const measuredTrue = evaluate([{ id: "v", html: VIDEO_FRAGMENT }], [], {
    capabilities: { video: true },
  });
  assert.equal(measuredTrue.entries[0].classification, "dom");
  assert.equal(measuredTrue.entries[0].reason, "dom-layer-draw-element");
  assert.deepEqual(measuredTrue.entries[0].capabilityUsed, ["video"]);
  assert.equal(measuredTrue.eligible, true);
});

test("video capability composes with backface and does not relax external URLs", () => {
  const both = evaluate([{ id: "bcv", html: `${BACKFACE_FRAGMENT}${VIDEO_FRAGMENT}` }], [], {
    capabilities: { backfaceHidden: true, video: true },
  }).entries[0];
  assert.equal(both.classification, "dom");
  assert.deepEqual(both.capabilityUsed, ["backfaceHidden", "video"]);

  const external = evaluate([{
    id: "vext",
    html: `<video src="https://example.invalid/part.mp4" muted autoplay loop></video>`,
  }], [], { capabilities: { video: true } }).entries[0];
  assert.equal(external.classification, "degraded");
  assert.ok(external.conditions.includes("media-element"));
  assert.ok(external.conditions.includes("absolute-external-url"));
  assert.equal(external.capabilityUsed, undefined);
});

// 契約 §15.3: 部品ベイク後の再判定（part-bake-select の reevaluateAfterBake）は capabilities を
// 引数で渡さず、焼いた断片を除いた新しい配列で同じ断片を通す。ここで能力が失われると、45 の
// video-part が bake 後に degraded へ戻り GPU が OSR へ落ちる（Station 6-b の実機で観測）。
test("after-bake reevaluation keeps the measured video capability for the same fragment", async () => {
  const { reevaluateAfterBake } = await import("../../render-cut/src/part-bake-select.mjs");
  const edit = {
    output: {},
    overlays: [
      { id: "css3d-backface", html: BACKFACE_FRAGMENT },
      { id: "video-part", html: VIDEO_FRAGMENT },
    ],
  };
  const before = evaluateGpuEligibility({ edit, capabilities: { video: true } });
  assert.equal(before.entries.find((entry) => entry.id === "video-part").classification, "dom");
  assert.equal(before.eligible, false);

  const after = reevaluateAfterBake({ edit, bakedIds: ["css3d-backface"] });
  const video = after.entries.find((entry) => entry.id === "video-part");
  assert.equal(video.classification, "dom");
  assert.equal(video.reason, "dom-layer-draw-element");
  assert.deepEqual(video.capabilityUsed, ["video"]);
  assert.equal(after.eligible, true);
  assert.equal(after.entries.some((entry) => entry.id === "css3d-backface"), false);

  // 断片が違えば覚えた能力は使わない（別の書き出し・別のテストへ漏れない）。
  const other = evaluate([{ id: "video-part-other", html: VIDEO_FRAGMENT }]).entries[0];
  assert.equal(other.classification, "degraded");
  assert.equal(other.reason, "media-element");
});
