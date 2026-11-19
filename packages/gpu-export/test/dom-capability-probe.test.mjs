import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

import {
  DOM_PROBE_COLORS,
  DOM_PROBE_COVERAGE_THRESHOLD,
  DOM_PROBE_LAYOUT_ATTRIBUTES,
  DOM_PROBE_REGION,
  DOM_PROBE_REGIONS,
  DOM_PROBE_SIZE,
  DOM_PROBE_VIDEO_BASE64,
  buildBackfaceDiffRgba,
  buildDomCapabilityProbeHtml,
  classifyFace,
  countColorPixels,
  decodeCapturedBitmap,
  decodeProbePng,
  domCapabilityProbeDataUrl,
  encodeProbeRegionPng,
  selectLayoutAttribute,
  summarizeProbeCapabilities,
} from "../src/dom-capability-probe.js";

const FIXTURE_ROOT = join(import.meta.dirname, "fixtures", "dom-capability");

function solidRgba(width, height, color, { alpha = 255 } = {}) {
  const rgba = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < rgba.length; offset += 4) {
    rgba[offset] = color[0];
    rgba[offset + 1] = color[1];
    rgba[offset + 2] = color[2];
    rgba[offset + 3] = alpha;
  }
  return rgba;
}

function paintRegion(rgba, width, region, color) {
  for (let y = region.y; y < region.y + region.height; y += 1) {
    for (let x = region.x; x < region.x + region.width; x += 1) {
      const offset = (y * width + x) * 4;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = 255;
    }
  }
}

test("pixel coverage thresholds are coverage of the measured region", () => {
  const width = 8;
  const rgba = solidRgba(width, 8, [0, 0, 0]);
  const region = { x: 0, y: 0, width: 8, height: 8 };
  paintRegion(rgba, width, { x: 0, y: 0, width: 8, height: 7 }, DOM_PROBE_COLORS.solid);
  const partial = countColorPixels(rgba, { width, height: 8, region, color: DOM_PROBE_COLORS.solid });
  assert.equal(partial.count, 56);
  assert.equal(partial.total, 64);
  assert.equal(Number(partial.coverage.toFixed(4)), 0.875);
  assert.ok(partial.coverage < DOM_PROBE_COVERAGE_THRESHOLD);
  paintRegion(rgba, width, { x: 0, y: 7, width: 8, height: 1 }, DOM_PROBE_COLORS.solid);
  assert.equal(countColorPixels(rgba, { width, height: 8, region, color: DOM_PROBE_COLORS.solid }).coverage, 1);
});

test("pixel coverage honours the capture scale factor", () => {
  const width = 16;
  const rgba = solidRgba(width, 16, [0, 0, 0]);
  paintRegion(rgba, width, { x: 0, y: 0, width: 16, height: 16 }, DOM_PROBE_COLORS.solid);
  const full = countColorPixels(rgba, {
    width, height: 16, scale: 2,
    region: { x: 0, y: 0, width: 8, height: 8 }, color: DOM_PROBE_COLORS.solid,
  });
  assert.equal(full.count, 256);
  assert.equal(full.total, 256);
});

test("classifyFace uses front/back colors with the 20% area rule", () => {
  const width = 100;
  const height = 100;
  const region = { x: 0, y: 0, width: 100, height: 100 };
  const front = solidRgba(width, height, DOM_PROBE_COLORS.front);
  assert.equal(classifyFace(front, { width, height, region }).face, "front");
  const back = solidRgba(width, height, DOM_PROBE_COLORS.back);
  assert.equal(classifyFace(back, { width, height, region }).face, "back");
  const neither = solidRgba(width, height, [0, 0, 0]);
  assert.equal(classifyFace(neither, { width, height, region }).face, "neither");
  // 15% ずつ（< 20%）は both にならない。25% ずつなら both。
  const small = solidRgba(width, height, [0, 0, 0]);
  paintRegion(small, width, { x: 0, y: 0, width: 50, height: 15 }, DOM_PROBE_COLORS.front);
  paintRegion(small, width, { x: 0, y: 15, width: 50, height: 15 }, DOM_PROBE_COLORS.back);
  assert.equal(classifyFace(small, { width, height, region }).face, "neither");
  const both = solidRgba(width, height, [0, 0, 0]);
  paintRegion(both, width, { x: 0, y: 0, width: 50, height: 50 }, DOM_PROBE_COLORS.front);
  paintRegion(both, width, { x: 0, y: 50, width: 50, height: 50 }, DOM_PROBE_COLORS.back);
  assert.equal(classifyFace(both, { width, height, region }).face, "both");
});

test("classifyFace accepts tolerance 24 but not a different hue", () => {
  const width = 40;
  const height = 40;
  const region = { x: 0, y: 0, width, height };
  const nearby = solidRgba(width, height, DOM_PROBE_COLORS.front.map((value) => value + 20));
  assert.equal(classifyFace(nearby, { width, height, region, back: [22, 163, 74] }).face, "front");
  const far = solidRgba(width, height, DOM_PROBE_COLORS.front.map((value) => value + 40));
  assert.equal(classifyFace(far, { width, height, region, back: [22, 163, 74] }).face, "neither");
});

test("layout attribute selection is layoutsubtree then drawable then null", () => {
  assert.deepEqual([...DOM_PROBE_LAYOUT_ATTRIBUTES], ["layoutsubtree", "drawable"]);
  assert.equal(selectLayoutAttribute({ layoutSubtree: 1, drawable: 1 }), "layoutsubtree");
  assert.equal(selectLayoutAttribute({ layoutSubtree: 0.2, drawable: 1 }), "drawable");
  assert.equal(selectLayoutAttribute({ layoutSubtree: 0, drawable: 0 }), null);
  assert.equal(selectLayoutAttribute({ layoutSubtree: 0.899, drawable: 0.899 }), null);
});

test("capability summary only claims drawElementImage when a candidate renders", () => {
  const base = { api: { layoutSubtree: true, drawable: true }, requestPaint: false, settlePolicy: "sync-layout" };
  assert.equal(summarizeProbeCapabilities({ ...base, layoutSubtree: 1, drawable: 0 }).drawElementImage, true);
  assert.equal(summarizeProbeCapabilities({ ...base, layoutSubtree: 0, drawable: 0 }).drawElementImage, false);
  const probe = summarizeProbeCapabilities({
    ...base,
    layoutSubtree: 1,
    drawable: 0,
    face: { face: "back" },
    videoCoverage: 0,
    probeMs: 12.6,
    electron: "39.8.7",
    chromium: "142.0.7444.265",
  });
  assert.deepEqual(
    { ...probe, probeMs: undefined },
    {
      drawElementImage: true,
      layoutAttribute: "layoutsubtree",
      backfaceHidden: false,
      video: false,
      requestPaint: false,
      settlePolicy: "sync-layout",
      chromium: "142.0.7444.265",
      electron: "39.8.7",
      probeMs: undefined,
    },
  );
  assert.equal(probe.probeMs, 13);
  assert.equal(summarizeProbeCapabilities({ ...base, layoutSubtree: 1, videoCoverage: 0.5 }).video, true);
  assert.equal(summarizeProbeCapabilities({ ...base, layoutSubtree: 1, videoCoverage: 0.49 }).video, false);
});

test("probe page measures both attributes and the backface card fills its region", () => {
  const html = buildDomCapabilityProbeHtml();
  assert.match(html, /layoutsubtree/u);
  assert.match(html, /content="drawable"/u);
  assert.match(html, /backface-visibility:hidden/u);
  assert.match(html, /data:video\/mp4;base64,/u);
  // phase1 の draw() が失敗しても state.errors.* の代入で TypeError にならない（E9）。
  assert.match(html, /errors: \{\}/u);
  assert.match(html, new RegExp(`width:${DOM_PROBE_SIZE}px`, "u"));
  assert.deepEqual(DOM_PROBE_REGIONS.backface, { x: 0, y: DOM_PROBE_REGION, width: DOM_PROBE_REGION, height: DOM_PROBE_REGION });
  const url = domCapabilityProbeDataUrl();
  assert.match(url, /^data:text\/html;base64,/u);
  assert.ok(Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString("utf8").includes("__akariDomProbeState"));
});

test("embedded probe video matches the committed fixture", async () => {
  const fixture = await readFile(join(FIXTURE_ROOT, "probe-video.mp4"));
  assert.equal(Buffer.from(DOM_PROBE_VIDEO_BASE64, "base64").length, fixture.length);
  assert.deepEqual(Buffer.from(DOM_PROBE_VIDEO_BASE64, "base64"), fixture);
});

test("captured bitmap decodes BGRA to top-down RGBA", () => {
  const bitmap = Buffer.from([3, 2, 1, 255, 6, 5, 4, 128]);
  const decoded = decodeCapturedBitmap({ getSize: () => ({ width: 1, height: 2 }), toBitmap: () => bitmap });
  assert.equal(decoded.width, 1);
  assert.equal(decoded.height, 2);
  assert.deepEqual([...decoded.rgba], [1, 2, 3, 255, 4, 5, 6, 128]);
  assert.throws(() => decodeCapturedBitmap({ getSize: () => ({ width: 3, height: 1 }), toBitmap: () => bitmap }), /expected 12/u);
});

test("region PNG crops with row stride equal to the region width and reads back", () => {
  const width = 8;
  const height = 8;
  const rgba = solidRgba(width, height, [0, 0, 0]);
  const region = { x: 2, y: 3, width: 4, height: 2 };
  paintRegion(rgba, width, region, DOM_PROBE_COLORS.front);
  const encoded = encodeProbeRegionPng(rgba, { width, height, region });
  assert.equal(encoded.width, 4);
  assert.equal(encoded.height, 2);
  const decoded = decodeProbePng(encoded.png);
  assert.equal(decoded.width, 4);
  assert.equal(decoded.height, 2);
  assert.equal(decoded.rgb.length, 4 * 2 * 3);
  for (let offset = 0; offset < decoded.rgb.length; offset += 3) {
    assert.deepEqual([...decoded.rgb.subarray(offset, offset + 3)], DOM_PROBE_COLORS.front);
  }
});

test("backface diff PNG counts pixels that differ from the expected front", () => {
  const width = 10;
  const height = 10;
  const region = { x: 0, y: 0, width, height };
  const back = solidRgba(width, height, DOM_PROBE_COLORS.back);
  const diff = buildBackfaceDiffRgba(back, { width, height, region, expected: DOM_PROBE_COLORS.front });
  assert.equal(diff.total, 100);
  assert.equal(diff.differing, 100);
  const png = encodeProbeRegionPng(diff.rgba, { width, height, region }).png;
  assert.ok(png.length <= 100 * 1024);
  const front = solidRgba(width, height, DOM_PROBE_COLORS.front);
  assert.equal(buildBackfaceDiffRgba(front, { width, height, region, expected: DOM_PROBE_COLORS.front }).differing, 0);
});

test("page-runtime reads the probed layout attribute instead of hardcoding layoutsubtree", async () => {
  const source = await readFile(join(import.meta.dirname, "..", "src", "page-runtime.js"), "utf8");
  assert.match(source, /this\.capabilities = config\.domCapabilities \?\? null/u);
  assert.match(source, /const layoutAttribute = domLayerLayoutAttribute\(this\.config,/u);
  assert.match(source, /domLayerLayoutAttribute, vgpuDrawState/u);
  assert.match(source, /if \(layoutAttribute === "drawable"\) host\.setAttribute\("content", "drawable"\)/u);
  assert.match(source, /\(dom-layer-unavailable\)/u);
  // 既存の作法: vm で page-runtime を読み、公開した内部関数が生きていることを確かめる。
  const window = { __AKARI_GPU_CONFIG__: {}, AkariFrameEngine: null, akariGpu: null };
  class FakeMessageChannel {
    constructor() {
      this.port1 = {};
      this.port2 = { postMessage() {} };
    }
  }
  vm.runInNewContext(source, { window, MessageChannel: FakeMessageChannel, console, setTimeout, clearTimeout, performance });
  const internals = window.__akariGpuDomInternals;
  assert.equal(typeof internals.chooseSettlePolicy, "function");
  // 属性の選択は probe の結果だけで決まり、どちらも駄目なら fail-closed。
  assert.equal(internals.domLayerLayoutAttribute({ domCapabilities: { layoutAttribute: "layoutsubtree" } }), "layoutsubtree");
  assert.equal(internals.domLayerLayoutAttribute({ domCapabilities: { layoutAttribute: "drawable" } }), "drawable");
  for (const config of [{ domCapabilities: { layoutAttribute: null } }, { domCapabilities: null }, {}]) {
    assert.throws(() => internals.domLayerLayoutAttribute(config, "overlay-x"), /dom-layer-unavailable.*overlay-x/u);
  }
});
