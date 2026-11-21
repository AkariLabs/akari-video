// `dom-isolated`（同一オリジン iframe + 仮想時計）は既定で無効（契約 2026-08-28 §9.1）。
// 無効時は分岐点（567dbf132）と同じ degraded（理由 = 条件名の列）に戻り、部品ベイクの候補になる。
// 環境変数 AKARI_GPU_DOM_ISOLATED=1 のときだけ isolated に分類する（R1 の従来動作）。
import assert from "node:assert/strict";
import test from "node:test";

import { evaluateGpuEligibility } from "../src/eligibility.mjs";

const SCRIPT_AND_ANIMATION = '<div class="x" style="position:absolute;inset:0">'
  + '<style>@keyframes pop{from{opacity:0}to{opacity:1}}</style>'
  + '<div style="animation:pop 1s linear both">A</div>'
  + '<script>document.body.dataset.ready="1"</script></div>';
const CANVAS_AND_SCRIPT = '<canvas width="64" height="64"></canvas><script>draw()</script>';

function evaluate(html) {
  return evaluateGpuEligibility({
    edit: {
      output: { width: 320, height: 180, fps: 30 },
      overlays: [{ id: "frag", html, start: 0, duration: 1 }],
    },
  });
}

function withFlag(value, run) {
  const previous = process.env.AKARI_GPU_DOM_ISOLATED;
  if (value === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
  else process.env.AKARI_GPU_DOM_ISOLATED = value;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
    else process.env.AKARI_GPU_DOM_ISOLATED = previous;
  }
}

test("既定ではインライン script の断片を dom-isolated にせず、分岐点の理由で degraded にする", () => {
  const result = withFlag(undefined, () => evaluate(SCRIPT_AND_ANIMATION));
  const entry = result.entries[0];
  assert.equal(entry.classification, "degraded");
  // 分岐点の classify は DOM 層の条件集合に入らない名前をそのまま理由にする。
  assert.equal(entry.reason, "script-runtime, animation-timing");
  assert.equal(result.eligible, false);
  assert.equal(result.summary["dom-isolated"], undefined);
});

test("既定では canvas + script も three-sampled-condition の degraded に戻る", () => {
  const result = withFlag(undefined, () => evaluate(CANVAS_AND_SCRIPT));
  const entry = result.entries[0];
  assert.equal(entry.classification, "degraded");
  assert.equal(entry.reason, "three-sampled-condition:script-runtime");
});

test("AKARI_GPU_DOM_ISOLATED=1 のときだけ従来どおり dom-isolated にする", () => {
  const script = withFlag("1", () => evaluate(SCRIPT_AND_ANIMATION)).entries[0];
  assert.equal(script.classification, "dom-isolated");
  assert.equal(script.reason, "dom-isolated-inline-script");
  const canvas = withFlag("1", () => evaluate(CANVAS_AND_SCRIPT)).entries[0];
  assert.equal(canvas.classification, "dom-isolated");
  assert.equal(canvas.reason, "dom-isolated-inline-script");
});

test("フラグは 1 のときだけ有効（0 / true / yes は既定のまま）", () => {
  for (const value of ["0", "true", "yes", ""]) {
    const entry = withFlag(value, () => evaluate(SCRIPT_AND_ANIMATION)).entries[0];
    assert.equal(entry.classification, "degraded", `AKARI_GPU_DOM_ISOLATED=${value}`);
    assert.equal(entry.reason, "script-runtime, animation-timing");
  }
});
