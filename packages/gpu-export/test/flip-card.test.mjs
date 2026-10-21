import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { detectFlipCard } from "../src/flip-card.mjs";
import { evaluateGpuEligibility } from "../src/eligibility.mjs";

const FIXTURE_ROOT = join(import.meta.dirname, "fixtures", "flip-card");

async function fixture(name) {
  return readFile(join(FIXTURE_ROOT, name), "utf8");
}

function classify(html) {
  return evaluateGpuEligibility({
    edit: { output: { width: 480, height: 300, fps: 30 }, overlays: [{ id: "card", html }] },
    captions: [],
  }).entries[0];
}

// B の形の最小 fixture。条ごとの否定を作るときだけ options を差し替える。
function card(options = {}) {
  const spin = options.spin ?? "@keyframes spin { from { transform: rotateY(0deg); } to { transform: rotateY(180deg); } }";
  const frontSwitch = options.frontSwitch ?? "@keyframes front-vis { 0%, 49.999% { visibility: visible; } 50%, 100% { visibility: hidden; } }";
  const backSwitch = options.backSwitch ?? "@keyframes back-vis { 0%, 49.999% { visibility: hidden; } 50%, 100% { visibility: visible; } }";
  const cardStyle = options.cardStyle
    ?? "position:absolute;inset:0;transform-style:preserve-3d;animation:spin 4s linear both;animation-play-state:paused;";
  const frontStyle = options.frontStyle
    ?? "position:absolute;inset:0;background:#dc2626;animation:front-vis 4s linear both;animation-play-state:paused;";
  const backStyle = options.backStyle
    ?? "position:absolute;inset:0;background:#16a34a;transform:rotateY(180deg);animation:back-vis 4s linear both;animation-play-state:paused;";
  const slotStyle = options.slotStyle ?? "position:absolute;left:0;top:0;width:480px;height:300px;perspective:900px;";
  const extra = options.extraCss ?? "";
  const backface = options.backface ? "backface-visibility:hidden;" : "";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;width:480px;height:300px;overflow:hidden}
    ${spin}
    ${frontSwitch}
    ${backSwitch}
    .slot{${slotStyle}}
    .card{${cardStyle}}
    .front{${backface}${frontStyle}}
    .back{${backface}${backStyle}}
    ${extra}
  </style></head><body>
    <div class="slot"><div class="card">${options.frontBody ?? '<div class="front">FRONT</div>'}${
      options.backBody ?? '<div class="back">BACK</div>'}</div></div>
    ${options.body ?? ""}
  </body></html>`;
}

test("lab B fixture (visibility switch) is a flip card", async () => {
  const detection = detectFlipCard(await fixture("b-visibility-switch.html"));
  assert.equal(detection.ok, true);
  assert.equal(detection.cards.length, 1);
  assert.equal(detection.cards[0].axis, "y");
  assert.equal(detection.cards[0].durationSeconds, 4);
  assert.equal(detection.cards[0].switchOffset, 50);
});

test("lab A fixture (backface-visibility) is not a flip card", async () => {
  const detection = detectFlipCard(await fixture("a-backface.html"));
  assert.equal(detection.ok, false);
  assert.equal(detection.reason, "flip-card-backface-present");
});

test("B classifies as dom with flipCard, A stays degraded, 2-b static case is unchanged", async () => {
  const b = classify(await fixture("b-visibility-switch.html"));
  assert.equal(b.classification, "dom");
  assert.equal(b.reason, "dom-layer-draw-element");
  assert.deepEqual(b.flipCard, { cards: 1 });

  const a = classify(await fixture("a-backface.html"));
  assert.equal(a.classification, "degraded");
  assert.ok(a.conditions.includes("css-3d-backface-hidden"));

  const static3d = classify('<style>.x{transform:rotateY(38deg);perspective:900px}</style><div class=x></div>');
  assert.equal(static3d.classification, "dom");
  assert.equal(static3d.flipCard, undefined);
});

test("条 1: backface-visibility anywhere disqualifies the card", async () => {
  assert.equal(detectFlipCard(card({ backface: true })).reason, "flip-card-backface-present");
  const unrelated = card({ extraCss: ".unused{backface-visibility:hidden}" });
  assert.equal(detectFlipCard(unrelated).reason, "flip-card-backface-present");
});

test("条 2: one axis, one rotating wrapper, 0 → 180 only", async () => {
  const twoAxes = detectFlipCard(card({
    spin: "@keyframes spin { from { transform: rotateY(0deg) rotateX(0deg); } to { transform: rotateY(180deg) rotateX(10deg); } }",
  }));
  assert.equal(twoAxes.reason, "flip-card-rotation-not-single-axis");

  const translateZ = detectFlipCard(card({
    spin: "@keyframes spin { from { transform: rotateY(0deg); } 50% { transform: rotateY(90deg) translateZ(10px); } to { transform: rotateY(180deg); } }",
  }));
  assert.equal(translateZ.reason, "flip-card-rotation-not-single-axis");

  const endAt90 = detectFlipCard(card({
    spin: "@keyframes spin { from { transform: rotateY(0deg); } to { transform: rotateY(90deg); } }",
  }));
  assert.equal(endAt90.reason, "flip-card-rotation-end-not-180");

  const translateZOnly = detectFlipCard(card({
    spin: "@keyframes spin { from { transform: translateZ(0px); } to { transform: translateZ(80px); } }",
  }));
  assert.equal(translateZOnly.reason, "flip-card-rotation-not-single-axis");

  const extraWrapper = detectFlipCard(card({
    extraCss: ".other{position:absolute;inset:0;transform-style:preserve-3d;animation:spin 4s linear both}",
    backBody: '<div class="back">BACK</div><div class="other"><div class="front">X</div><div class="back">Y</div></div>',
  }));
  assert.equal(extraWrapper.reason, "flip-card-face-count");
});

test("条 3: faces are direct children with the same rectangle and a 180° back", async () => {
  const differentRect = detectFlipCard(card({
    frontStyle: "position:absolute;left:0;top:0;width:480px;height:300px;background:#dc2626;animation:front-vis 4s linear both;",
    backStyle: "position:absolute;left:10px;top:0;width:470px;height:300px;background:#16a34a;transform:rotateY(180deg);animation:back-vis 4s linear both;",
  }));
  assert.equal(differentRect.reason, "flip-card-face-rect-differs");

  const noBack = detectFlipCard(card({
    backStyle: "position:absolute;inset:0;background:#16a34a;animation:back-vis 4s linear both;",
  }));
  assert.equal(noBack.reason, "flip-card-back-missing");

  const nestedFace = detectFlipCard(card({
    frontBody: '<div class="front"><span>FRONT</span></div>',
  }));
  assert.equal(nestedFace.reason, "flip-card-face-nested-element");
});

test("条 4: the switch is discrete at the 90° crossing", async () => {
  const linearOpacity = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { from { opacity: 1; } to { opacity: 0; } }",
    backSwitch: "@keyframes back-vis { from { opacity: 0; } to { opacity: 1; } }",
  }));
  assert.equal(linearOpacity.reason, "flip-card-face-opacity-linear");

  const steppedVisibility = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { 0% { visibility: visible; animation-timing-function: steps(1, end); } 50% { visibility: hidden; } }",
    backSwitch: "@keyframes back-vis { 0% { visibility: hidden; animation-timing-function: steps(1, end); } 50% { visibility: visible; } }",
  }));
  assert.equal(steppedVisibility.ok, true);

  const steppedOpacity = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { 0% { opacity: 1; animation-timing-function: steps(1, end); } 50% { opacity: 0; } }",
    backSwitch: "@keyframes back-vis { 0% { opacity: 0; animation-timing-function: steps(1, end); } 50% { opacity: 1; } }",
  }));
  assert.equal(steppedOpacity.ok, true);

  // steps は「切り替え直前のキーフレーム」に付いているときだけ効く。50% 側に付けても
  // 0 → 50% の補間は線形のままなので、opacity としては不可。
  const stepsOnWrongBlock = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { 0% { opacity: 1; } 50% { opacity: 0; animation-timing-function: steps(1, end); } 100% { opacity: 0; } }",
    backSwitch: "@keyframes back-vis { 0% { opacity: 0; } 50% { opacity: 1; animation-timing-function: steps(1, end); } 100% { opacity: 1; } }",
  }));
  assert.equal(stepsOnWrongBlock.reason, "flip-card-face-opacity-linear");

  const bothAtStart = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { from { visibility: visible; } to { visibility: hidden; } }",
    backSwitch: "@keyframes back-vis { from { visibility: hidden; } to { visibility: visible; } }",
  }));
  assert.equal(bothAtStart.reason, "flip-card-face-switch-not-discrete");

  const wrongDirection = detectFlipCard(card({
    frontSwitch: "@keyframes front-vis { 0%, 49.999% { visibility: hidden; } 50%, 100% { visibility: visible; } }",
    backSwitch: "@keyframes back-vis { 0%, 49.999% { visibility: visible; } 50%, 100% { visibility: hidden; } }",
  }));
  assert.equal(wrongDirection.reason, "flip-card-face-switch-direction");
});

test("条 5: opaque faces and no blend/filter", async () => {
  const transparent = detectFlipCard(card({
    frontStyle: "position:absolute;inset:0;background:rgba(220,38,38,0.5);animation:front-vis 4s linear both;",
  }));
  assert.equal(transparent.reason, "flip-card-face-transparent");

  const transparentHex = detectFlipCard(card({
    backStyle: "position:absolute;inset:0;background:#16a34a80;transform:rotateY(180deg);animation:back-vis 4s linear both;",
  }));
  assert.equal(transparentHex.reason, "flip-card-face-transparent");

  const filtered = detectFlipCard(card({ extraCss: ".front{filter:blur(2px)}" }));
  assert.equal(filtered.reason, "flip-card-face-effect");
});

test("条 6: preserve-3d on the wrapper and perspective on the ancestor", async () => {
  const noPreserve = detectFlipCard(card({
    cardStyle: "position:absolute;inset:0;animation:spin 4s linear both;animation-play-state:paused;",
  }));
  assert.equal(noPreserve.reason, "flip-card-wrapper-preserve-3d");

  const noPerspective = detectFlipCard(card({
    slotStyle: "position:absolute;left:0;top:0;width:480px;height:300px;",
  }));
  assert.equal(noPerspective.reason, "flip-card-perspective-missing");

  const perspectiveOnWrapper = detectFlipCard(card({
    cardStyle: "position:absolute;inset:0;perspective:900px;transform-style:preserve-3d;animation:spin 4s linear both;",
  }));
  assert.equal(perspectiveOnWrapper.reason, "flip-card-perspective-on-wrapper");

  const nestedPreserve = detectFlipCard(card({
    slotStyle: "position:absolute;left:0;top:0;width:480px;height:300px;perspective:900px;transform-style:preserve-3d;",
  }));
  assert.equal(nestedPreserve.reason, "flip-card-nested-preserve-3d");
});

test("条 7: no script / self-driving clock changes visibility", () => {
  assert.equal(detectFlipCard(card({ body: "<script>document.querySelector('.front').style.visibility='hidden'</script>" })).reason,
    "flip-card-script-runtime");
  assert.equal(detectFlipCard(card({ body: "<script>requestAnimationFrame(()=>{})</script>" })).reason,
    "flip-card-script-runtime");
  assert.equal(detectFlipCard(card({ extraCss: ".front{animation-play-state:running}", body: "<script type=\"application/json\">{}</script>" })).ok,
    true);
});

test("条 8: no other degraded condition at the same time", () => {
  assert.equal(detectFlipCard(card({ body: "<video src=\"data:video/mp4;base64,AA==\" muted></video>" })).reason,
    "flip-card-media-element:video");
  assert.equal(detectFlipCard(card({ body: "<div style=\"position:absolute;width:10px;height:10px;background:url(https://example.com/a.png)\"></div>" })).reason,
    "flip-card-external-reference:css:url");
  assert.equal(detectFlipCard(card({ body: "<img src=\"https://example.com/a.png\">" })).reason,
    "flip-card-external-reference:img:src");
  assert.equal(detectFlipCard(card({
    extraCss: ".other{position:absolute;inset:0;transform:rotateY(38deg)}",
    body: '<div class="other"></div>',
  })).reason, "flip-card-other-depth-transform");
});

test("C (2D scaleX) has no 3D wrapper", async () => {
  const c = await fixture("b-visibility-switch.html")
    .then(() => `<style>.slot{position:absolute;width:480px;height:300px;perspective:900px}.card{position:absolute;inset:0;animation:squash 4s linear both}
      .front,.back{position:absolute;inset:0;background:#dc2626}
      @keyframes squash{from{transform:scaleX(1)}50%{transform:scaleX(0)}to{transform:scaleX(-1)}}</style>
      <div class="slot"><div class="card"><div class="front">F</div><div class="back">B</div></div></div>`);
  assert.equal(detectFlipCard(c).reason, "flip-card-wrapper-missing");
  assert.equal(classify(c).classification, "dom");
});
