import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { previewBootstrapScript } from '../lib/browser/preview-script-bootstrap.js';
import { hostAdapterScript } from '../lib/browser/preview-script-host-adapter.js';
import { launchBrowser } from '../../../../../packages/overlay-runtime/test-harness/fixtures/browser.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '../../../..');
const engineBundle = readFileSync(join(root, 'packages/frame-engine/generated/frame-engine.iife.js'), 'utf8');
const bootstrap = previewBootstrapScript();
const start = bootstrap.indexOf('const slotSelectBox =');
const end = bootstrap.indexOf('const isSelectionReleaseTarget', start);
assert.ok(start >= 0 && end > start, 'slot selection block exists in the preview script');
const block = bootstrap.slice(start, end);

async function setup(t) {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="preview-stage"><span id="child"></span></div><div id="caption-plate"></div><div id="slot-select-box"></div>');
  await page.addScriptTag({ content: engineBundle });
  await page.evaluate(() => {
    const engine = window.AkariFrameEngine;
    const output = { width: 1920, height: 1080 };
    const cards = [
      { id: 'slot-1', name: 'Slot 1', at: 3, duration: 2, track: 0, frame: { x: 0.1, y: 0.1, w: 0.5, h: 0.4 } },
      { id: 'full', name: 'Full', at: 10, duration: 2, track: 0 }
    ];
    window.state = { position: 3.5, reported: [] };
    window.akari = {
      frameEngineClock: {
        placeholderCardAt: point => {
          const card = engine.placeholderCardAt(cards, window.state.position, point, output);
          return card ? { id: card.id } : undefined;
        },
        placeholderSelection: id => {
          const card = cards.find(c => c.id === id && window.state.position >= c.at
            && window.state.position < c.at + c.duration);
          return card ? { id: card.id, box: engine.placeholderCardBox(card, output.width, output.height) } : undefined;
        }
      },
      // 出力 px = クライアント px を 2 倍（表示は半分の縮尺）。
      interaction: { stageLocalPoint: (x, y) => ({ x: x * 2, y: y * 2 }) },
      computeOutputFrameRect: () => ({ x: 10, y: 20 }),
      stageScale: () => 0.5,
      reportSlotSelection: itemId => window.state.reported.push(itemId)
    };
  });
  await page.addScriptTag({ content: `const previewStage = document.getElementById('preview-stage');
    let selectedLayerId = null, cutSelected = false, selectedCaptionId = null;
    ${block}
    window.hooks = { slotCardAtEvent, updateSlotSelectBox, selectSlotCard,
      setLayer: value => { selectedLayerId = value; } };` });
  return page;
}
const click = (page, x, y, target = '#preview-stage') => page.evaluate(({ x, y, target }) =>
  window.hooks.slotCardAtEvent({ clientX: x, clientY: y, target: document.querySelector(target) }), { x, y, target });

test('card hit follows stage coordinates and playhead time', async t => {
  const page = await setup(t);
  assert.deepEqual(await click(page, 200, 150), { id: 'slot-1' });
  assert.deepEqual(await click(page, 200, 150, '#child'), { id: 'slot-1' });
  assert.equal(await click(page, 900, 500), undefined);
  assert.equal(await click(page, 200, 150, '#caption-plate'), undefined);
  await page.evaluate(() => { window.state.position = 6; });
  assert.equal(await click(page, 200, 150), undefined);
  await page.evaluate(() => { window.state.position = 10.5; });
  assert.deepEqual(await click(page, 900, 500), { id: 'full' });
});

test('selecting a card reports it once, draws the dashed box, and clears when the card leaves', async t => {
  const page = await setup(t);
  const read = () => page.evaluate(() => {
    const box = document.getElementById('slot-select-box');
    return { active: box.classList.contains('is-active'), left: box.style.left, top: box.style.top,
      width: box.style.width, height: box.style.height, reported: window.state.reported.slice() };
  });
  await page.evaluate(() => { window.hooks.selectSlotCard('slot-1'); window.hooks.selectSlotCard('slot-1'); });
  // box = frame 0.1/0.1/0.5/0.4 of 1920x1080 -> 192,108,960,432 output px; screen = 10 + x*0.5, 20 + y*0.5
  assert.deepEqual(await read(), { active: true, left: '106px', top: '74px', width: '480px', height: '216px', reported: ['slot-1'] });
  await page.evaluate(() => { window.state.position = 6; window.hooks.updateSlotSelectBox(); });
  assert.equal((await read()).active, false);
  await page.evaluate(() => { window.state.position = 3.5; window.hooks.updateSlotSelectBox(); });
  assert.equal((await read()).active, true);
  await page.evaluate(() => window.hooks.selectSlotCard(null));
  const cleared = await read();
  assert.equal(cleared.active, false);
  assert.deepEqual(cleared.reported, ['slot-1', null]);
});

test('selecting another target drops the card box without reporting', async t => {
  const page = await setup(t);
  await page.evaluate(() => window.hooks.selectSlotCard('slot-1'));
  await page.evaluate(() => { window.hooks.setLayer('layer-1'); window.hooks.updateSlotSelectBox(); });
  const state = await page.evaluate(() => ({
    active: document.getElementById('slot-select-box').classList.contains('is-active'),
    reported: window.state.reported.slice() }));
  assert.deepEqual(state, { active: false, reported: ['slot-1'] });
});

test('host adapter posts the slot channel and clears the remembered primary selection', async t => {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div></div>');
  await page.evaluate(() => { window.akari = {}; window.messages = []; });
  const script = hostAdapterScript();
  const from = script.indexOf('window.akari.reportSlotSelection =');
  const to = script.indexOf('window.akari.reportCaptionSelection =', from);
  assert.ok(from >= 0 && to > from);
  await page.addScriptTag({ content: `let selectedPrimary = { kind: 'cut', id: 'c' };
    const vscode = { postMessage: message => window.messages.push(message) };
    ${script.slice(from, to)}
    window.akari.reportSlotSelection('slot-1'); window.akari.reportSlotSelection(null);
    window.primary = selectedPrimary;` });
  assert.deepEqual(await page.evaluate(() => ({ messages: window.messages, primary: window.primary })), {
    messages: [{ type: 'akari-preview-slot-selected', itemId: 'slot-1' },
      { type: 'akari-preview-slot-selected', itemId: null }],
    primary: null
  });
});
