// 既定で `dom-isolated` を無効にした結果、インライン script の断片が部品ベイクの候補に入り、
// 焼いた後の再判定で eligible になること（契約 2026-08-28 §9.1 / §14）。
import assert from "node:assert/strict";
import test from "node:test";

import { evaluateGpuEligibility } from "../../gpu-export/src/eligibility.mjs";
import { reevaluateAfterBake, selectBakeCandidates } from "../src/part-bake-select.mjs";

const SCRIPT_AND_ANIMATION = '<div class="x" style="position:absolute;inset:0">'
  + '<style>@keyframes pop{from{opacity:0}to{opacity:1}}</style>'
  + '<div style="animation:pop 1s linear both">A</div>'
  + '<script>document.body.dataset.ready="1"</script></div>';

function editFor(id) {
  return {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [{ id, at: 0, duration: 30, source: { kind: "html", path: `overlays/${id}.html` } }],
    }],
    overlays: [{ id, html: SCRIPT_AND_ANIMATION, start: 0, duration: 1 }],
  };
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

test("DOM_ISOLATED 既定 + AKARI_GPU_PART_BAKE=1: script 断片は degraded としてベイク候補に入り、焼いた後の再判定は eligible", () => {
  const edit = editFor("scripted");
  const eligibility = withFlag(undefined, () => evaluateGpuEligibility({ edit }));
  assert.equal(eligibility.eligible, false);
  assert.equal(eligibility.entries[0].classification, "degraded");
  assert.equal(eligibility.entries[0].reason, "script-runtime, animation-timing");
  const selection = selectBakeCandidates({ eligibility, overlays: edit.overlays, edit, env: { AKARI_GPU_PART_BAKE: "1" } });
  assert.deepEqual(selection.candidates.map(({ overlay }) => overlay.id), ["scripted"]);
  const disabled = selectBakeCandidates({ eligibility, overlays: edit.overlays, edit, env: {} });
  assert.deepEqual(disabled.candidates, []);
  assert.equal(disabled.reasonCode, "part-bake-disabled");
  assert.equal(selection.reason, null);
  const after = withFlag(undefined, () => reevaluateAfterBake({ edit, captions: [], bakedIds: ["scripted"] }));
  assert.equal(after.eligible, true);
});

test("フラグ有効: script 断片は dom-isolated のまま（ベイク候補にしない）", () => {
  const edit = editFor("scripted");
  const eligibility = withFlag("1", () => evaluateGpuEligibility({ edit }));
  assert.equal(eligibility.eligible, true);
  assert.equal(eligibility.entries[0].classification, "dom-isolated");
  assert.deepEqual(selectBakeCandidates({ eligibility, overlays: edit.overlays, edit, env: { AKARI_GPU_PART_BAKE: "1" } }).candidates, []);
});
