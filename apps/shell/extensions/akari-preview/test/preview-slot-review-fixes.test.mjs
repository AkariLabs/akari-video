// 仮枠 v1 のレビュー所見（プレビュー側）を、実際の更新経路・ハンドラの順序で固定する。
// 小さな部品 fixture ではなく、preview-script-bootstrap の本物のブロックと classifyPreviewModelUpdate の実物を通す。
import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPreviewModelUpdate } from '../lib/common/preview-model-diff.js';
import { setupSlotPreview, readState, press, moveTo, release, fire, bootstrap } from './helpers/slot-preview-harness.mjs';

const frames = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const cardSel = id => `[data-akari-slot-id="${id}"]`;
const settle = page => page.evaluate(frames);

test('所見2: ズーム 105% 超でもカードを押して選べ、空白ではパンが始まる', async t => {
  const page = await setupSlotPreview(t, { zoom: 2 });
  await page.evaluate(() => window.hooks.updateSlotCards());
  await press(page, cardSel('slot-a'), 600, 300);
  let state = await readState(page);
  assert.deepEqual([state.reported, state.selected], [['slot-a'], 'slot-a']);
  assert.equal(await page.evaluate(() => window.hooks.panState().drag), null);
  // 選択枠そのもの（本体）を押してもパンに奪われない。
  await press(page, '#slot-select-box', 600, 300);
  assert.equal(await page.evaluate(() => window.hooks.panState().drag), null);
  assert.equal((await readState(page)).active, true);
  await release(page, 600, 300);
  // 何も無い所ではパンが始まる（直接操作の除外が広がりすぎていない）。
  await press(page, '#preview-stage', 20, 20);
  assert.notEqual(await page.evaluate(() => window.hooks.panState().drag), null);
});

test('所見3: 仮枠しか居ない非表示の段のカードは出ず、選択枠も宙に残らない', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  let state = await readState(page);
  assert.deepEqual([state.cards.map(c => c.id).sort(), state.boxActive], [['slot-a', 'slot-b'], true]);
  // slot-a は v1（layers の ref 1）。この段には overlay も layer も無い。
  await page.evaluate(() => { window.hooks.hideScope('layers', 1); window.hooks.updateSlotSelectBox(); });
  state = await readState(page);
  assert.deepEqual([state.cards.map(c => c.id), state.boxActive], [['slot-b'], false]);
  // 全段の一括非表示、overlay 名前空間の非表示も効く。
  await page.evaluate(() => window.hooks.hideAll('layers'));
  await page.evaluate(() => window.hooks.updateSlotCards());
  assert.deepEqual((await readState(page)).cards, []);
  const other = await setupSlotPreview(t);
  await other.evaluate(() => { window.hooks.hide(0); window.hooks.setSummary({}); window.hooks.updateSlotCards(); });
  assert.deepEqual((await readState(other)).cards.map(c => c.id).sort(), ['slot-a', 'slot-b']);
  const bgCard = await setupSlotPreview(t);
  await bgCard.evaluate(() => { window.state.cards[0].track = 0; window.hooks.hide(0); window.hooks.updateSlotCards(); });
  assert.deepEqual((await readState(bgCard)).cards.map(c => c.id), ['slot-b']);
});

test('所見3: canvas の当たり判定には頼らない（カードの無い所を押しても選ばれない）', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.akari.frameEngineClock.placeholderCardAt = () => ({ id: 'slot-a' });
    window.hooks.hideScope('layers', 1); window.hooks.updateSlotCards(); });
  await press(page, '#preview-stage', 300, 200);
  await release(page, 300, 200);
  assert.deepEqual((await readState(page)).reported, []);
});

for (const [name, enter] of [
  ['layer を選ぶ', () => window.hooks.selectLayer('layer-1')],
  ['cut を選ぶ', () => window.hooks.selectCut()],
  ['字幕を選ぶ', () => window.hooks.selectCaption('cap-1')],
  ['overlay を選ぶ', () => { window.hooks.setSelectedOverlay('ov-1'); window.hooks.reportOverlaySelectionChange(true); }]
]) {
  test(`所見4: ${name}と、次の tick を待たずにカードの選択と枠が外れる`, async t => {
    const page = await setupSlotPreview(t);
    await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
    assert.equal((await readState(page)).boxActive, true);
    await page.evaluate(enter);
    // updateSlotSelectBox / updateTransport を呼ばずに読む = 実運用の入口だけを通った直後。
    const state = await readState(page);
    assert.deepEqual([state.selected, state.boxActive, state.cards.some(c => c.selected)], [null, false, false]);
    // 外れた後に同じカードを押し直すと、ホストへ再送される。
    await press(page, cardSel('slot-a'), 600, 300);
    assert.deepEqual((await readState(page)).reported, ['slot-a', 'slot-a']);
  });
}

test('所見4: 選択中のカードを押し直しても、別の選択へ動いたホストへ再送される', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => window.hooks.updateSlotCards());
  await press(page, cardSel('slot-a'), 600, 300);
  await press(page, cardSel('slot-a'), 600, 300);
  assert.deepEqual((await readState(page)).reported, ['slot-a', 'slot-a']);
});

test('所見4: layer を外す呼び出し（カード選択の中で使う）はカードの選択を外さない', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectLayer('layer-1'); });
  await press(page, cardSel('slot-a'), 600, 300);
  const state = await readState(page);
  assert.deepEqual([state.selected, state.boxActive], ['slot-a', true]);
  assert.equal(await page.evaluate(() => { window.hooks.selectLayer(null, { report: false });
    window.hooks.selectCaption(null, { report: false }); return window.hooks.selected(); }), 'slot-a');
});

test('所見6: 一時停止中のリサイズでも枠と線幅が表示倍率に追従する', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  let state = await readState(page);
  assert.deepEqual([state.box[2], state.cards.find(c => c.id === 'slot-a').borderWidth], ['480px', '4px']);
  // tick は走らせず、表示倍率とラッパーの大きさだけが変わる。
  await page.evaluate(() => { window.state.scale = 1; document.getElementById('preview-wrapper').style.width = '1200px'; });
  await settle(page);
  state = await readState(page);
  assert.deepEqual([state.box[2], state.cards.find(c => c.id === 'slot-a').borderWidth], ['960px', '2px']);
});

test('所見7: 増分更新ではエンジンの時間線が替わってから投影と選択枠を描く', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  // 実際の差分判定を通す: frame だけが変わる更新は増分で、再構築しない。
  const edit = frame => ({ sourceUris: [], assetUris: [], overlayUris: [], output: { width: 1920, height: 1080, fps: 30 },
    overlayRuntimeAssets: [], summary: { placeholderTracks: [{ id: 'v1', items: [{ id: 'slot-a',
      source: { kind: 'slot', slot: { frame } } }] }] } });
  assert.equal(classifyPreviewModelUpdate(edit({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }),
    edit({ x: 0.4, y: 0.25, w: 0.5, h: 0.5 })), 'incremental');
  await page.evaluate(() => {
    const next = { cards: window.state.cards.map(c => c.id === 'slot-a' ? { ...c, frame: { x: 0.4, y: 0.25, w: 0.5, h: 0.5 } } : c),
      tracks: window.state.tracks };
    window.pendingRefresh = window.hooks.refreshSlotsAfterModelUpdate(window.akari.frameEngineClock.updateModel(next));
  });
  // エンジンが await から戻る前: 古い位置のまま。
  let state = await readState(page);
  assert.equal(state.cards.find(c => c.id === 'slot-a').left, '480px');
  await page.evaluate(async () => { window.state.pendingUpdates.shift()(); await window.pendingRefresh; });
  state = await readState(page);
  assert.deepEqual([state.cards.find(c => c.id === 'slot-a').left, state.box[0]], ['768px', '384px']);
});

test('所見7: 離した直後の 2 回目のドラッグは、エンジンが古い間も保留中の位置を基準にする', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 148, 100);
  await release(page, 148, 100); // output +96px = +0.05 → x 0.3。エンジンはまだ 0.25 のまま
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 124, 100);
  await release(page, 124, 100); // さらに +48px = +0.025
  const writes = (await readState(page)).writes;
  assert.deepEqual(writes.map(w => w.frame.x), [0.3, 0.325]);
});

test('所見9: ペン・矩形・クロップ中はカードの押下も枠のドラッグも始まらない', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => window.hooks.updateSlotCards());
  for (const set of ['setPen', 'setRect', 'setCrop']) {
    await page.evaluate(name => window.hooks[name](true), set);
    await press(page, cardSel('slot-a'), 600, 300);
    assert.deepEqual((await readState(page)).reported, [], set);
    await page.evaluate(name => { window.hooks[name](false); }, set);
  }
  await press(page, cardSel('slot-a'), 600, 300);
  await page.evaluate(() => window.hooks.setPen(true));
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 200, 200);
  await release(page, 200, 200);
  const state = await readState(page);
  assert.deepEqual([state.writes, state.gestures, state.active], [[], [], false]);
});

test('所見10: 元の位置へ戻したドラッグは、frame が小数 5 桁でも書き込まない', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.state.cards[0].frame = { x: 0.12346, y: 0.25, w: 0.5, h: 0.5 };
    window.hooks.updateSlotCards(); window.hooks.selectSlotCard('slot-a'); });
  await press(page, '#slot-select-box', 100, 100);
  await moveTo(page, 200, 100);
  await moveTo(page, 100, 100);
  await release(page, 100, 100);
  const state = await readState(page);
  assert.deepEqual([state.writes, state.gestures], [[], ['begin', 'end']]);
});

test('standin（静止画）は cover で敷かれ、URL が無ければ従来の意図カードのまま', async t => {
  const page = await setupSlotPreview(t);
  await page.evaluate(() => { window.state.cards[0].standin = 'assets/standin.png';
    window.hooks.setSummary({ slotStandinUrls: { 'assets/standin.png': 'http://127.0.0.1:1/s.png' } });
    window.hooks.updateSlotCards(); });
  let cards = (await readState(page)).cards;
  const withImage = cards.find(c => c.id === 'slot-a');
  assert.deepEqual([withImage.standin, withImage.bg.includes('http://127.0.0.1:1/s.png')], [true, true]);
  assert.equal(await page.evaluate(() => document.querySelector('[data-akari-slot-id="slot-a"]').style.backgroundSize), 'cover');
  assert.equal(cards.find(c => c.id === 'slot-b').standin, false);
  await page.evaluate(() => { window.hooks.setSummary({ slotStandinUrls: {} }); window.hooks.updateSlotCards(); });
  cards = (await readState(page)).cards;
  assert.deepEqual([cards.find(c => c.id === 'slot-a').standin, cards.find(c => c.id === 'slot-a').bg], [false, '']);
});

test('配線: webview の select-slot メッセージはホストへ返さず選択を戻す', () => {
  const branch = bootstrap.indexOf("message.type === 'akari-preview-select-slot'");
  assert.ok(branch > 0);
  assert.match(bootstrap.slice(branch, branch + 400), /selectSlotCard\(message\.itemId, \{ report: false \}\)/u);
  assert.match(bootstrap, /if \(typeof refreshSlotsAfterModelUpdate === 'function'\) void refreshSlotsAfterModelUpdate\(renderedModel\)/u);
  assert.match(bootstrap, /slot: \(\) => updateSlotSelectBox\(\)/u);
});
