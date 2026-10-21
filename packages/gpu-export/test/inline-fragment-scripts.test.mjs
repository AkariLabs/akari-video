import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  MAX_INLINE_SCRIPT_BYTES,
  inlineFragmentScripts,
} from "../src/inline-fragment-scripts.mjs";

// 相対 `<script src>` の取り込みは、判定（eligibility）と描画（page-builder）が同じ関数・
// 同じ htmlPath を通すための唯一の規則。ここでは取り込める形と、fail-closed のまま残す形を固定する。
test("project-relative classic scripts are inlined and every other src stays untouched", async () => {
  const root = await mkdtemp(join(tmpdir(), "akari-inline-scripts-"));
  try {
    await mkdir(join(root, "overlays", "lib"), { recursive: true });
    await mkdir(join(root, "shared"), { recursive: true });
    await writeFile(join(root, "overlays", "lib", "relative.js"), "window.relative = true;\n");
    await writeFile(join(root, "overlays", "dot.js"), "window.dot = true;\n");
    await writeFile(join(root, "shared", "parent.js"), "window.parentFile = true;\n");
    await writeFile(join(root, "overlays", "lib", "attrs.js"), "window.attrs = true;\n");
    await writeFile(join(root, "overlays", "lib", "escape.js"), 'window.escape = "</script>";\n');
    await writeFile(join(root, "overlays", "lib", "large.js"), Buffer.alloc(MAX_INLINE_SCRIPT_BYTES + 1, 0x20));

    const html = [
      '<script src="lib/relative.js"></script>',
      '<script src="./dot.js"></script>',
      '<script src="../shared/parent.js"></script>',
      '<script src="lib/attrs.js" data-keep="yes" type="text/javascript" defer async nonce="abc" crossorigin="anonymous"></script>',
      '<script src="lib/escape.js"></script>',
      '<script src="https://example.invalid/x.js"></script>',
      '<script src="//example.invalid/x.js"></script>',
      '<script src="file:///project/x.js"></script>',
      '<script src="data:text/javascript,void(0)"></script>',
      '<script type="module" src="lib/relative.js"></script>',
      '<script type="application/json" src="lib/relative.js"></script>',
      '<script src="../../outside.js"></script>',
      '<script src="lib/missing.js"></script>',
      '<script src="lib/large.js"></script>',
      '<script src=""></script>',
      "<script>window.inline = true;</script>",
    ].join("\n");

    const result = inlineFragmentScripts(html, {
      projectRoot: root,
      htmlPath: "overlays/main.fragment",
      overlayId: "fragment",
    });

    assert.deepEqual(result.inlined, [
      { src: "lib/relative.js", bytes: Buffer.byteLength("window.relative = true;\n") },
      { src: "./dot.js", bytes: Buffer.byteLength("window.dot = true;\n") },
      { src: "../shared/parent.js", bytes: Buffer.byteLength("window.parentFile = true;\n") },
      { src: "lib/attrs.js", bytes: Buffer.byteLength("window.attrs = true;\n") },
      { src: "lib/escape.js", bytes: Buffer.byteLength('window.escape = "</script>";\n') },
    ]);
    assert.deepEqual(result.skipped, [
      { src: "https://example.invalid/x.js", reason: "absolute-url" },
      { src: "//example.invalid/x.js", reason: "protocol-relative-url" },
      { src: "file:///project/x.js", reason: "absolute-url" },
      { src: "data:text/javascript,void(0)", reason: "absolute-url" },
      { src: "lib/relative.js", reason: "non-classic-type" },
      { src: "lib/relative.js", reason: "non-classic-type" },
      { src: "../../outside.js", reason: "outside-project-root" },
      { src: "lib/missing.js", reason: "missing" },
      { src: "lib/large.js", reason: "too-large" },
      { src: "", reason: "empty-src" },
    ]);

    assert.match(result.html, /<script>window\.relative = true;\n<\/script>/u);
    assert.match(result.html, /<script>window\.dot = true;\n<\/script>/u);
    assert.match(result.html, /<script>window\.parentFile = true;\n<\/script>/u);
    // src / type / defer / async だけを捨て、それ以外の属性は生のまま残す。
    assert.match(result.html,
      /<script data-keep="yes" nonce="abc" crossorigin="anonymous">window\.attrs = true;\n<\/script>/u);
    // 本文の `</script` は `<\/script` にする（文字列・正規表現としては同じ意味）。
    assert.ok(result.html.includes('<script>window.escape = "<\\/script>";\n</script>'));
    assert.ok(!result.html.includes('window.escape = "</script>"'));
    // 取り込めない script は 1 バイトも変えない。
    for (const untouched of [
      '<script src="https://example.invalid/x.js"></script>',
      '<script src="//example.invalid/x.js"></script>',
      '<script src="file:///project/x.js"></script>',
      '<script src="data:text/javascript,void(0)"></script>',
      '<script type="module" src="lib/relative.js"></script>',
      '<script type="application/json" src="lib/relative.js"></script>',
      '<script src="../../outside.js"></script>',
      '<script src="lib/missing.js"></script>',
      '<script src="lib/large.js"></script>',
      '<script src=""></script>',
      "<script>window.inline = true;</script>",
    ]) assert.ok(result.html.includes(untouched), untouched);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("script-looking text in comments and raw text elements is not inlined", async () => {
  const root = await mkdtemp(join(tmpdir(), "akari-inline-scripts-raw-"));
  try {
    await mkdir(join(root, "overlays"), { recursive: true });
    await writeFile(join(root, "overlays", "x.js"), "window.x = true;\n");
    const html = [
      '<!-- <script src="x.js"></script> -->',
      '<style>.x::before{content:"<script src=\\"x.js\\"></script>"}</style>',
      '<textarea><script src="x.js"></script></textarea>',
      '<title><script src="x.js"></script></title>',
      '<script src="x.js"></script>',
    ].join("\n");
    const result = inlineFragmentScripts(html, {
      projectRoot: root,
      htmlPath: "overlays/main.fragment",
      overlayId: "fragment",
    });
    assert.deepEqual(result.inlined, [{ src: "x.js", bytes: Buffer.byteLength("window.x = true;\n") }]);
    assert.deepEqual(result.skipped, []);
    assert.equal(result.html.match(/<script>window\.x = true;\n<\/script>/gu)?.length, 1);
    assert.equal(result.html.match(/<script src="x\.js"><\/script>/gu)?.length, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("without a project root or htmlPath nothing is inlined", async () => {
  const html = '<script src="x.js"></script>';
  assert.deepEqual(inlineFragmentScripts(html, {}).inlined, []);
  assert.deepEqual(inlineFragmentScripts(html, { projectRoot: "/nonexistent", htmlPath: "a.html" }).skipped,
    [{ src: "x.js", reason: "project-root-unavailable" }]);
  const noPath = inlineFragmentScripts(html, { projectRoot: process.cwd() });
  assert.equal(noPath.html, html);
  assert.deepEqual(noPath.skipped, [{ src: "x.js", reason: "html-path-unavailable" }]);
});
