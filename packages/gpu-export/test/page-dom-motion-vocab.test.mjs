// I4: 断片のモーション語彙（var(--ease-*) / var(--anim-duration-*)）。
// OSR は語彙を参照するシートにだけ motion-vocab.css を埋め込む（rasterize.mjs）。
// GPU の DOM 層（iframe でない `dom`）も同じ条件で語彙を供給しないと、同じ断片でも
// animation 宣言が無効になり、OSR と絵が食い違う。ここではページ HTML の生成だけを見る。
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { buildGpuPage } from "../src/page-builder.mjs";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const projectRoot = join(packageRoot, "..", "..");
const edit = { version: 1, sources: [], cuts: [], output: { width: 320, height: 180, fps: 30 } };

// 静的な depth transform + CSS animation（DOM 層で描く形）。
const MOTION_DOM = '<style>@keyframes enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}</style>'
  + '<div style="position:absolute;inset:0;transform:translateZ(40px)"><div style="animation:enter 1s var(--ease-smooth) both">A</div></div>';
const PLAIN_DOM = '<div style="position:absolute;inset:0;transform:translateZ(40px)"><div>A</div></div>';
// 断片側は `var(--anim-easing)` だけを参照し、語彙の実体（--ease-smooth）は source.vars の値にある。
// OSR は vars を container の style へ書いた後の nodes を検査するので拾えるが、GPU は html だけを
// 見ていたため語彙が供給されず animation 宣言が無効になっていた（Astra 5 回目 B1）。
const VARS_MOTION_DOM = '<style>@keyframes enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}</style>'
  + '<div style="position:absolute;inset:0;transform:translateZ(40px)"><div style="animation:enter 1s var(--anim-easing) both">A</div></div>';

function build(html, vars = undefined) {
  const overlay = { id: "motion", html, start: 0, duration: 1, ...(vars ? { vars } : {}) };
  return buildGpuPage({
    edit: { ...edit, overlays: [overlay] },
    projectRoot,
    duration: 1,
    width: 320,
    height: 180,
    overlays: [overlay],
  });
}

test("DOM 層の断片がモーション語彙を参照するとき、GPU ページへ同じ定義を埋め込む", () => {
  const built = build(MOTION_DOM);
  assert.equal(built.eligibility.entries[0].classification, "dom");
  assert.match(built.html, /--ease-smooth:\s*cubic-bezier\(0\.38, 0, 0\.1, 1\.1\)/u);
  assert.match(built.html, /--anim-duration-telop:\s*500ms/u);
});

test("モーション語彙を参照しない断片のページは語彙を足さない（既存バイトを変えない）", () => {
  const built = build(PLAIN_DOM);
  assert.equal(built.eligibility.entries[0].classification, "dom");
  assert.doesNotMatch(built.html, /--ease-smooth:/u);
});

test("source.vars の値がモーション語彙を参照するときも GPU ページへ埋め込む", () => {
  const built = build(VARS_MOTION_DOM, { "--anim-easing": "var(--ease-smooth)" });
  assert.equal(built.eligibility.entries[0].classification, "dom");
  assert.match(built.html, /--ease-smooth:\s*cubic-bezier\(0\.38, 0, 0\.1, 1\.1\)/u);
});

test("source.vars が語彙を参照しないなら語彙を足さない", () => {
  const built = build(VARS_MOTION_DOM, { "--anim-easing": "linear" });
  assert.equal(built.eligibility.entries[0].classification, "dom");
  assert.doesNotMatch(built.html, /--ease-smooth:/u);
});
