import assert from 'node:assert/strict';
import test from 'node:test';
import { previewBootstrapScript } from '../lib/browser/preview-script-bootstrap.js';
import { frameEngineBootstrapScript } from '../lib/browser/preview-script-frame-engine-bootstrap.js';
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

// 構造だけ写した fixture: 最下段 bg に全面 html、photos と v1 に仮枠。
async function setup(t) {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<div id="preview-stage"><div id="overlay-stage">'
    + '<div data-overlay-id="bg-html" style="z-index:0"></div></div></div><div id="slot-select-box"></div>');
  await page.evaluate(() => {
    const output = { width: 1920, height: 1080 };
    const tracks = [{ id: 'bg' }, { id: 'photos' }, { id: 'v1' }];
    const cards = [
      { id: 'slot-a', name: 'Alpha', intent: 'opening', at: 3, duration: 4, track: 2, frame: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } },
      { id: 'slot-b', name: '', at: 5, duration: 4, track: 1 }
    ];
    window.state = { position: 3.5, reported: [], activated: [] };
    window.akari = {
      frameEngineClock: {
        placeholderCards: () => ({ cards, tracks, time: window.state.position, output }),
        placeholderCardAt: () => ({ id: 'canvas-card' }),
        placeholderSelection: id => {
          const card = cards.find(c => c.id === id && window.state.position >= c.at
            && window.state.position < c.at + c.duration);
          return card ? { id: card.id, box: { x: 0, y: 0, w: 10, h: 10 } } : undefined;
        }
      },
      interaction: { stageLocalPoint: (x, y) => ({ x, y }) },
      computeOutputFrameRect: () => ({ x: 0, y: 0 }),
      stageScale: () => 0.5,
      reportSlotSelection: id => window.state.reported.push(id)
    };
  });
  await page.addScriptTag({ content: `const previewStage = document.getElementById('preview-stage');
    const stage = document.getElementById('overlay-stage');
    const t = key => key.endsWith('defaultName') ? 'DEFAULT' : 'HINT';
    const trackZ = { bg: 0, photos: 1, v1: 2 };
    const zForTrack = id => trackZ[id];
    const zForItem = (id, z) => z;
    let summary = { overlays: [{ id: 'bg-html', trackId: 'bg', track: 0 }], layers: [],
      placeholderTrackScopes: { bg: { scope: 'overlays', ref: 0 }, photos: { scope: 'overlays', ref: 1 }, v1: { scope: 'overlays', ref: 2 } } };
    const hiddenTracksByScope = { cuts: new Set(), layers: new Set(), audio: new Set() };
    const allTracksHiddenByScope = { cuts: false, layers: false, audio: false };
    const hiddenTracks = new Set();
    let selectedLayerId = null, cutSelected = false, selectedCaptionId = null, activeCaptionEdit = null;
    const wrapper = document.getElementById('preview-stage');
    let penModeActive = false, rectModeActive = false, cropModeActive = false, perspectivePanelOpen = false;
    let dropSlotSelectionHook = null, selectionDragActive = false;
    const commitCaptionEdit = () => {}, deselectCaption = () => {}, selectLayer = () => {}, deselectCut = () => {};
    ${selectBlock}
    ${domBlock}
    window.hooks = { updateSlotCards, updateSlotSelectBox, selectSlotCard, isSelectionReleaseTarget,
      hide: track => hiddenTracks.add(track), setSummary: value => { summary = value; } };` });
  return page;
}
const cardsInStage = page => page.evaluate(() => [...document.querySelectorAll('#overlay-stage > [data-akari-slot-id]')]
  .map(el => ({ id: el.dataset.akariSlotId, track: el.dataset.akariTrackId, z: Number(el.style.zIndex),
    left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height,
    name: el.children[0].textContent, intent: el.children[1].textContent, selected: el.classList.contains('is-selected'),
    display: el.style.display, borderWidth: el.style.borderWidth })));

test('a slot card is a DOM element above the full-frame html background of the lowest track', async t => {
  const page = await setup(t);
  await page.evaluate(() => window.hooks.updateSlotCards());
  const [card, ...rest] = await cardsInStage(page);
  assert.equal(rest.length, 0);
  assert.deepEqual(card, { id: 'slot-a', track: 'v1', z: 2, left: '480px', top: '270px', width: '960px', height: '540px',
    name: 'Alpha', intent: 'opening', selected: false, display: '', borderWidth: '4px' });
  const htmlZ = await page.evaluate(() => Number(document.querySelector('[data-overlay-id]').style.zIndex));
  assert.ok(card.z > htmlZ);
});

test('cards enter and leave with the playhead, two at once, full frame without a frame box', async t => {
  const page = await setup(t);
  await page.evaluate(() => { window.state.position = 6; window.hooks.updateSlotCards(); });
  const both = await cardsInStage(page);
  assert.deepEqual(both.map(c => c.id).sort(), ['slot-a', 'slot-b']);
  const full = both.find(c => c.id === 'slot-b');
  assert.deepEqual([full.left, full.top, full.width, full.height, full.name, full.z], ['0px', '0px', '1920px', '1080px', 'DEFAULT', 1]);
  await page.evaluate(() => { window.state.position = 8; window.hooks.updateSlotCards(); });
  assert.deepEqual((await cardsInStage(page)).map(c => c.id), ['slot-b']);
  await page.evaluate(() => { window.state.position = 20; window.hooks.updateSlotCards(); });
  assert.deepEqual(await cardsInStage(page), []);
});

test('a card on a track hidden in the preview is removed', async t => {
  const page = await setup(t);
  await page.evaluate(() => { window.hooks.hide(2); window.hooks.updateSlotCards(); });
  assert.deepEqual(await cardsInStage(page), []);
});

test('pointerdown with the left button selects the card, other buttons do not', async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    window.hooks.updateSlotCards();
    const el = document.querySelector('[data-akari-slot-id]');
    el.dispatchEvent(new PointerEvent('pointerdown', { button: 2, bubbles: true }));
    el.dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true }));
  });
  assert.deepEqual(await page.evaluate(() => window.state.reported), ['slot-a']);
  const [card] = await cardsInStage(page);
  assert.equal(card.selected, true);
});

test('the selection box shows over a DOM card, whose own border stays thin, and a click on it is not a blank click', async t => {
  const page = await setup(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  const read = () => page.evaluate(() => ({
    box: document.getElementById('slot-select-box').classList.contains('is-active'),
    release: document.querySelector('[data-akari-slot-id]')
      ? window.hooks.isSelectionReleaseTarget({ target: document.querySelector('[data-akari-slot-id]') }) : null }));
  assert.deepEqual(await read(), { box: true, release: false });
  assert.equal((await cardsInStage(page))[0].borderWidth, '4px');
  // カードが居ない時刻では枠も消える。canvas の当たり判定は使わない（プレビューは DOM 投影だけが正本）。
  await page.evaluate(() => { window.state.position = 20; window.hooks.updateSlotSelectBox(); });
  assert.deepEqual(await read(), { box: false, release: null });
});

test('the frame-engine plan only gets placeholderText when the DOM projection is explicitly off', () => {
  const script = frameEngineBootstrapScript();
  const from = script.indexOf('const placeholderPlanOptions =');
  const to = script.indexOf('const clampPreviewPlaybackRateFn', from);
  assert.ok(from >= 0 && to > from);
  const options = new Function('window', 't', `${script.slice(from, to)}; return placeholderPlanOptions;`);
  const t = key => key;
  assert.deepEqual(options({ akari: {} }, t)(), {});
  assert.deepEqual(options({ akari: { slotCardDomProjection: true } }, t)(), {});
  assert.deepEqual(Object.keys(options({ akari: { slotCardDomProjection: false } }, t)().placeholderText).sort(),
    ['defaultName', 'replaceHint']);
  // 二つの計画組み立て（初回 / 更新）が同じ関数を通る。placeholders 自体は当たり判定のため渡し続ける。
  assert.equal(script.split('...placeholderPlanOptions()').length - 1, 2);
  assert.equal(script.split('placeholders: engine.collectPlanPlaceholderCards(').length - 1, 2);
  assert.equal(script.includes('placeholderText: { defaultName'), true); // 無効時の定義 1 箇所だけ
  assert.equal(script.split('placeholderText: { defaultName').length - 1, 1);
});
