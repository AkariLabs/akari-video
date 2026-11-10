import assert from 'node:assert/strict';
import test from 'node:test';
import { previewBootstrapScript } from '../lib/browser/preview-script-bootstrap.js';
import { hostAdapterScript } from '../lib/browser/preview-script-host-adapter.js';
import { launchBrowser } from '../../../../../packages/overlay-runtime/test-harness/fixtures/browser.mjs';

const bootstrap = previewBootstrapScript();
const selectStart = bootstrap.indexOf('const slotSelectBox =');
const selectEnd = bootstrap.indexOf('const releasePreviewSelection', selectStart);
const domStart = bootstrap.indexOf('const slotCardProjectionFn =');
const domEnd = bootstrap.indexOf('// ㉓ 本編ビデオ', domStart);
assert.ok(selectStart >= 0 && selectEnd > selectStart && domStart > selectEnd && domEnd > domStart,
  'selection and DOM projection blocks exist in the preview script');
const selectBlock = bootstrap.slice(selectStart, selectEnd);
const domBlock = bootstrap.slice(domStart, domEnd);

const handles = ['nw', 'ne', 'sw', 'se']
  .map(kind => `<div class="akari-slot-handle akari-slot-handle-${kind}" data-akari-handle="${kind}"></div>`).join('');

// 構造だけ写した fixture: 出力 1920x1080 を表示 0.5 倍で見せ、client px = 出力 px の半分。
async function setup(t) {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="preview-stage"><div id="overlay-stage"></div></div>'
    + `<div id="slot-select-box">${handles}</div>`);
  await page.evaluate(() => {
    const output = { width: 1920, height: 1080 };
    const cards = [{ id: 'slot-a', name: 'Alpha', at: 3, duration: 4, track: 0, frame: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }];
    window.state = { position: 3.5, reported: [], writes: [], gestures: [], cards, output };
    window.akari = {
      frameEngineClock: {
        placeholderCards: () => ({ cards, tracks: [{ id: 'v1' }], time: window.state.position, output }),
        placeholderCardAt: () => undefined,
        placeholderSelection: id => {
          const card = cards.find(c => c.id === id);
          const f = card.frame;
          return { id, box: { x: f.x * 1920, y: f.y * 1080, w: f.w * 1920, h: f.h * 1080 } };
        }
      },
      interaction: { stageLocalPoint: (x, y) => ({ x: x * 2, y: y * 2 }) },
      computeOutputFrameRect: () => ({ x: 0, y: 0 }),
      stageScale: () => 0.5,
      reportSlotSelection: id => window.state.reported.push(id),
      reportSlotFrameWrite: (id, frame) => window.state.writes.push({ id, frame: { ...frame } }),
      reportGesture: phase => window.state.gestures.push(phase)
    };
  });
  await page.addScriptTag({ content: `const previewStage = document.getElementById('preview-stage');
    const stage = document.getElementById('overlay-stage');
    const t = key => key;
    const CLICK_THRESHOLD_PX = 4;
    let selectionDragActive = false;
    const zForTrack = () => 1, zForItem = (id, z) => z;
    let summary = { overlays: [], layers: [] };
    const hiddenTracks = new Set();
    let selectedLayerId = null, cutSelected = false, selectedCaptionId = null, activeCaptionEdit = null;
    const wrapper = document.getElementById('preview-stage');
    let penModeActive = false, rectModeActive = false, cropModeActive = false, perspectivePanelOpen = false;
    let dropSlotSelectionHook = null;
    const commitCaptionEdit = () => {}, deselectCaption = () => {}, selectLayer = () => {}, deselectCut = () => {};
    ${selectBlock}
    ${domBlock}
    window.hooks = { updateSlotCards, updateSlotSelectBox, selectSlotCard, activeDrag: () => selectionDragActive };` });
  await page.evaluate(() => { window.hooks.selectSlotCard('slot-a'); });
  return page;
}
const fire = (page, target, type, init) => page.evaluate(({ target, type, init }) => {
  const el = target === 'window' ? window : document.querySelector(target);
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, ...init }));
}, { target, type, init });
const press = (page, target, x, y, init) => fire(page, target, 'pointerdown', { clientX: x, clientY: y, ...init });
const moveTo = (page, x, y) => fire(page, 'window', 'pointermove', { clientX: x, clientY: y });
const release = (page, x, y) => fire(page, 'window', 'pointerup', { clientX: x, clientY: y });
const read = page => page.evaluate(() => {
  const box = document.getElementById('slot-select-box');
  const card = document.querySelector('[data-akari-slot-id]');
  return {
    box: [box.style.left, box.style.top, box.style.width, box.style.height],
    card: [card.style.left, card.style.top, card.style.width, card.style.height],
    writes: window.state.writes, gestures: window.state.gestures, active: window.hooks.activeDrag()
  };
});
const START = ['240px', '135px', '480px', '270px']; // frame .25/.25/.5/.5 -> output 480,270,960,540 -> client x0.5
const CARD_START = ['480px', '270px', '960px', '540px'];

test('the selection box has a body and four corner handles that start a drag', async t => {
  const page = await setup(t);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#slot-select-box [data-akari-handle]')]
    .map(el => el.dataset.akariHandle)), ['nw', 'ne', 'sw', 'se']);
  assert.deepEqual((await read(page)).box, START);
});

test('dragging the body moves the card and box live and writes once on release', async t => {
  const page = await setup(t);
  await press(page, '#slot-select-box', 100, 100);
  assert.equal((await read(page)).active, true);
  await moveTo(page, 124, 118);
  // client 24,18 -> output 48,36 -> frame +0.025, +0.0333
  const mid = await read(page);
  assert.deepEqual(mid.card, ['528px', '305.964px', '960px', '540px']);
  assert.deepEqual(mid.box, ['264px', '152.982px', '480px', '270px']);
  assert.deepEqual(mid.writes, []);
  await moveTo(page, 148, 136);
  await release(page, 148, 136);
  const done = await read(page);
  assert.deepEqual(done.writes, [{ id: 'slot-a', frame: { x: 0.3, y: 0.3167, w: 0.5, h: 0.5 } }]);
  assert.deepEqual(done.gestures, ['begin', 'end']);
  assert.equal(done.active, false);
});

test('a corner handle resizes with the opposite corner fixed', async t => {
  const page = await setup(t);
  await press(page, '.akari-slot-handle-se', 400, 300);
  await moveTo(page, 496, 354); // output +192, +108 -> +0.1, +0.1
  await release(page, 496, 354);
  const done = await read(page);
  assert.deepEqual(done.writes, [{ id: 'slot-a', frame: { x: 0.25, y: 0.25, w: 0.6, h: 0.6 } }]);
  const page2 = await setup(t);
  await press(page2, '.akari-slot-handle-nw', 240, 135);
  await moveTo(page2, 144, 81);
  await release(page2, 144, 81);
  assert.deepEqual((await read(page2)).writes, [{ id: 'slot-a', frame: { x: 0.15, y: 0.15, w: 0.6, h: 0.6 } }]);
});

test('pointercancel and Escape restore the card and write nothing', async t => {
  const page = await setup(t);
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 200, 200);
  assert.notDeepEqual((await read(page)).card, CARD_START);
  await fire(page, 'window', 'pointercancel', {});
  let state = await read(page);
  assert.deepEqual([state.card, state.box, state.writes, state.active], [CARD_START, START, [], false]);
  assert.deepEqual(state.gestures, ['begin', 'end']);
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 200, 200);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await release(page, 200, 200);
  state = await read(page);
  assert.deepEqual([state.card, state.box, state.writes, state.active], [CARD_START, START, [], false]);
});

test('a press that barely moves is not a drag and writes nothing', async t => {
  const page = await setup(t);
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 102, 101);
  await release(page, 102, 101);
  const state = await read(page);
  assert.deepEqual([state.card, state.writes], [CARD_START, []]);
});

test('other buttons and presses on the card are ignored; a second drag cannot start mid-drag', async t => {
  const page = await setup(t);
  await press(page, '#slot-select-box', 100, 100, { button: 2 });
  assert.equal((await read(page)).active, false);
  await press(page, '#slot-select-box', 100, 100);
  await press(page, '.akari-slot-handle-se', 400, 300);
  await moveTo(page, 148, 136);
  await release(page, 148, 136);
  const state = await read(page);
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].frame.w, 0.5);
  assert.deepEqual(state.gestures, ['begin', 'end']);
});

test('the dropped position stays on screen until the saved frame comes back', async t => {
  const page = await setup(t);
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 148, 100);
  await release(page, 148, 100);
  // 書き込みはまだ戻っていない: 更新が走っても離した位置のまま。
  await page.evaluate(() => window.hooks.updateSlotSelectBox());
  assert.deepEqual((await read(page)).card, ['576px', '270px', '960px', '540px']);
  // edit が更新されて同じ frame が戻ったら、通常の投影に任せる。
  await page.evaluate(() => { window.state.cards[0].frame = { x: 0.3, y: 0.25, w: 0.5, h: 0.5 }; window.hooks.updateSlotSelectBox(); });
  assert.deepEqual((await read(page)).card, ['576px', '270px', '960px', '540px']);
  await page.evaluate(() => { window.state.cards[0].frame = { x: 0.4, y: 0.25, w: 0.5, h: 0.5 }; window.hooks.updateSlotSelectBox(); });
  assert.deepEqual((await read(page)).card, ['768px', '270px', '960px', '540px']);
});

test('host adapter posts the slot frame write channel', async t => {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div></div>');
  await page.evaluate(() => { window.akari = {}; window.messages = []; });
  const script = hostAdapterScript();
  const from = script.indexOf('window.akari.reportSlotFrameWrite =');
  const to = script.indexOf('window.akari.reportCaptionSelection =', from);
  assert.ok(from >= 0 && to > from);
  await page.addScriptTag({ content: `const vscode = { postMessage: message => window.messages.push(message) };
    ${script.slice(from, to)}
    window.akari.reportSlotFrameWrite('slot-1', { x: 0.1, y: 0.2, w: 0.5, h: 0.4 });` });
  assert.deepEqual(await page.evaluate(() => window.messages), [
    { type: 'akari-preview-slot-frame-write', itemId: 'slot-1', frame: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 } }]);
});

test('a drag that ends where it started (clamped at the edge) writes nothing', async t => {
  const page = await setup(t);
  await page.evaluate(() => { window.state.cards[0].frame = { x: 0.5, y: 0.25, w: 0.5, h: 0.5 }; window.hooks.updateSlotSelectBox(); });
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 400, 100);
  await release(page, 400, 100);
  const state = await read(page);
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.gestures, ['begin', 'end']);
});
