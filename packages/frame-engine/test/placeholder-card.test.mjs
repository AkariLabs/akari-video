import assert from 'node:assert/strict';
import test from 'node:test';
import { buildResolvedTimelinePlan, collectPlanPlaceholderCards, placeholderCardMetrics, placeholderCardBox, placeholderCardAt,
  evaluationPlanFromResolvedTimeline } from '../dist/index.js';

const group = (id, name, at, duration, items = [], intent = name) => ({
  id, name, at, duration, source: { kind: 'group', canvas: { origin: 'plan', intent } }, items
});
const output = { width: 1920, height: 1080, colorSpace: 'bt709-limited' };
const placeholderText = { defaultName: 'Placeholder', replaceHint: 'Add media to replace' };
const at = (timeline, second, sources = new Map()) =>
  evaluationPlanFromResolvedTimeline(timeline, second * 1e6, sources, output);

test('card text scales with the short side in portrait and landscape', () => {
  const portrait = placeholderCardMetrics(1080, 1920);
  const landscape = placeholderCardMetrics(1920, 1080);
  for (const metrics of [portrait, landscape]) {
    assert.ok(metrics.titleSize >= 90);
    assert.ok(metrics.hintSize >= 34);
    assert.ok(metrics.hintBottomY + metrics.hintSize / 2 <
      (metrics === portrait ? 1920 : 1080) - metrics.inset);
  }
  for (const size of ['titleSize', 'intentSize', 'hintSize']) {
    assert.equal(portrait[size], landscape[size]);
  }
});

test('planned card follows the earliest back track and changes with time', () => {
  const tracks = [
    { id: 'visual', lane: 'visual', items: [
      group('hook', 'Hook', 0, 90), group('body', 'Recording', 90, 990),
      group('end', 'Reaction', 1080, 270)] },
    { id: 'playbook-placeholders-audio', lane: 'visual', items: [group('sound', 'Sound', 0, 1350)] },
    { id: 'front', lane: 'visual', items: [group('front', 'Front', 0, 1350)] },
  ];
  const cards = collectPlanPlaceholderCards(tracks, 30);
  const timeline = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText });
  assert.equal(timeline.totalDuration, 45);
  for (const [time, id] of [[0, 'hook'], [2, 'hook'], [10, 'body'], [30, 'body'], [44, 'end']]) {
    assert.equal(at(timeline, time).base[0]?.id, `placeholder:${id}`);
  }
  assert.equal(at(timeline, 45).base.length, 0);
});

test('overlapping cards on one track select the earlier start regardless of declaration order', () => {
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', items: [
    group('later', 'Later', 30, 150), group('earlier', 'Earlier', 0, 180)
  ] }], 30);
  const timeline = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText });
  assert.equal(at(timeline, 2).base[0]?.id, 'placeholder:earlier');
});

test('rendered media or image suppresses the backdrop at that time', () => {
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual',
    items: [group('slot', 'Slot', 0, 300)] }], 30);
  const source = { decode: async () => { throw new Error('unused'); } };
  const image = { load: async () => { throw new Error('unused'); }, destroy() {} };
  const sources = new Map([['clip.mp4', source], ['photo.png', image]]);
  const video = buildResolvedTimelinePlan([{ id: 'video', src: 'clip.mp4', in: 0, out: 2, at: 3 }],
    { fps: 30, placeholders: cards, placeholderText });
  assert.equal(at(video, 2, sources).base[0]?.id, 'placeholder:slot');
  assert.equal(at(video, 4, sources).base.some(layer => layer.id === 'placeholder:slot'), false);
  const still = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText,
    layers: [{ id: 'photo', kind: 'baked', src: 'photo.png', t: 6, duration: 2 }] });
  assert.equal(at(still, 7, sources).base.some(layer => layer.id === 'placeholder:slot'), false);
  const filtered = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText,
    layers: [{ id: 'filter', kind: 'filter', t: 8, duration: 1, filter: { type: 'invert' } }] });
  assert.equal(at(filtered, 8.5).base.some(layer => layer.id === 'placeholder:slot'), false);
});

test('a group with a drawable descendant has no placeholder', () => {
  const photo = { id: 'photo', at: 0, duration: 30,
    source: { kind: 'media', src: 'photo.png', in: 0, out: 1 } };
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual',
    items: [group('slot', 'Slot', 0, 300, [photo])] }], 30);
  assert.deepEqual(cards, []);
  const nested = group('outer', 'Outer', 0, 300, [group('inner', 'Inner', 30, 90, [photo])]);
  assert.deepEqual(collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', items: [nested] }], 30), []);
  const hiddenPhoto = { ...photo, hidden: true };
  assert.equal(collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual',
    items: [group('slot', 'Slot', 0, 300, [hiddenPhoto])] }], 30).length, 1);
  assert.deepEqual(collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', hidden: true,
    items: [group('slot', 'Slot', 0, 300)] }], 30), []);
});

test('placeholder v1 slot leaves become the same placeholder plan as plan canvases', () => {
  const slot = (id, item) => ({ id, name: id, at: item.at, duration: item.duration, source: { kind: 'slot' }, ...item });
  const tracks = [
    { id: 'visual', lane: 'visual', items: [
      slot('empty', { at: 0, duration: 60, slot: { intent: '手触り', frame: { x: 0.1, y: 0.2, w: 0.4, h: 0.4 } } }),
      { id: 'draft', name: 'Draft', at: 60, duration: 60, source: { kind: 'slot', standin: 'assets/a.png' }, slot: { intent: '下書き' } },
      { id: 'held', name: 'Held', at: 120, duration: 60, source: { kind: 'slot' }, slot: {}, hidden: true },
    ] },
    { id: 'group-track', lane: 'visual', items: [group('plan', 'Plan', 0, 180)] },
  ];
  const cards = collectPlanPlaceholderCards(tracks, 30);
  assert.deepEqual(cards.map(card => card.id), ['empty', 'draft', 'plan']);
  assert.deepEqual(cards[0].frame, { x: 0.1, y: 0.2, w: 0.4, h: 0.4 });
  assert.equal(cards[0].intent, '手触り');
  assert.equal(cards[1].standin, 'assets/a.png');
  const timeline = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText });
  assert.equal(at(timeline, 1).base[0]?.id, 'placeholder:empty');
  assert.equal(at(timeline, 2.5).base[0]?.id, 'placeholder:draft');
  assert.equal(at(timeline, 4.5).base[0]?.id, 'placeholder:plan');
});

test('slot card with a frame still renders the existing full-frame card when no frame is declared', () => {
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', items: [
    { id: 'slot', name: 'Slot', at: 0, duration: 30, source: { kind: 'slot' }, slot: { intent: 'x' } },
  ] }], 30);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].frame, undefined);
  const timeline = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText });
  assert.equal(timeline.totalDuration, 1);
  assert.equal(at(timeline, 0.5).base[0]?.id, 'placeholder:slot');
});

test('slot transition_out plans the card → next cut boundary and evaluates it', () => {
  const slot = (id, atFrames, duration, extra = {}) => ({
    id, name: id, at: atFrames, duration,
    source: { kind: 'slot', ...(extra.transition ? { transition_out: extra.transition } : {}) },
    ...(extra.slot ? { slot: extra.slot } : {}),
  });
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', items: [
    slot('slot-a', 0, 60, { transition: { type: 'dissolve', duration: 0.5 }, slot: { intent: 'A' } }),
  ] }], 30);
  assert.deepEqual(cards[0].transition_out, { type: 'dissolve', duration: 0.5 });
  const source = { decode: async () => { throw new Error('unused'); } };
  const sources = new Map([['clip.mp4', source]]);
  // 次のカットは頭に 1 秒の余り（in: 1）を持つ = center の窓が素材の余りで制限されない。
  const cuts = [{ id: 'cut-b', src: 'clip.mp4', in: 1, out: 3, at: 2 }];
  const timeline = buildResolvedTimelinePlan(cuts, { fps: 30, placeholders: cards, placeholderText });
  assert.equal(timeline.placeholderTransitions.length, 1);
  const [window] = timeline.placeholderTransitions;
  assert.deepEqual(window.successor, { kind: 'cut', index: 0 });
  assert.equal(Math.round(window.start * 1000) / 1000, 1.75);
  assert.equal(Math.round(window.end * 1000) / 1000, 2.25);
  // 窓の外は従来どおり（カードだけ / 次のカットだけ）
  assert.deepEqual(at(timeline, 1.5, sources).base.map(layer => layer.id), ['placeholder:slot-a']);
  assert.equal(at(timeline, 2.5, sources).base[0]?.id, 'cut-0');
  // 窓の中はカード → 次のカットを重ね、進行度を返す
  const during = at(timeline, 2.0, sources);
  assert.deepEqual(during.base.map(layer => layer.id), ['placeholder:slot-a', 'cut-0']);
  assert.equal(during.transition.type, 'dissolve');
  assert.equal(Math.round(during.transition.progress * 1000) / 1000, 0.5);
  assert.equal(at(timeline, 1.9, sources).transition.progress < 0.5, true);
});

test('slot transition_out also joins two placeholder cards', () => {
  const cards = collectPlanPlaceholderCards([{ id: 'visual', lane: 'visual', items: [
    { id: 'a', name: 'A', at: 0, duration: 30, source: { kind: 'slot', transition_out: { type: 'fade', duration: 0.4 } } },
    { id: 'b', name: 'B', at: 30, duration: 30, source: { kind: 'slot' } },
  ] }], 30);
  const timeline = buildResolvedTimelinePlan([], { fps: 30, placeholders: cards, placeholderText });
  assert.equal(timeline.placeholderTransitions.length, 1);
  assert.deepEqual(timeline.placeholderTransitions[0].successor, { kind: 'placeholder', id: 'b' });
  const during = at(timeline, 1.0);
  assert.deepEqual(during.base.map(layer => layer.id), ['placeholder:a', 'placeholder:b']);
  assert.equal(during.transition.type, 'fade');
});

const card = (id, at, duration, track, frame) => ({ id, name: id, at, duration, track, ...(frame ? { frame } : {}) });
const size = { width: 1920, height: 1080 };

test('card box follows frame ratios and falls back to the full output', () => {
  assert.deepEqual(placeholderCardBox(card('a', 0, 1, 0, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }), 1920, 1080),
    { x: 480, y: 540, w: 960, h: 270 });
  assert.deepEqual(placeholderCardBox(card('a', 0, 1, 0), 1920, 1080), { x: 0, y: 0, w: 1920, h: 1080 });
});

test('card hit test respects the frame box and time window', () => {
  const framed = card('framed', 1, 2, 0, { x: 0.25, y: 0.5, w: 0.5, h: 0.25 });
  assert.equal(placeholderCardAt([framed], 1.5, { x: 600, y: 600 }, size)?.id, 'framed');
  assert.equal(placeholderCardAt([framed], 1.5, { x: 100, y: 600 }, size), undefined);
  assert.equal(placeholderCardAt([framed], 0.5, { x: 600, y: 600 }, size), undefined);
  assert.equal(placeholderCardAt([framed], 3, { x: 600, y: 600 }, size), undefined);
  assert.equal(placeholderCardAt([card('full', 0, 5, 0)], 4, { x: 1900, y: 1070 }, size)?.id, 'full');
});

test('card hit test picks the card the plan actually draws', () => {
  const back = card('back', 0, 10, 0);
  const front = card('front', 0, 10, 1);
  const early = card('early', 0, 10, 1);
  const late = card('late', 5, 10, 1);
  const point = { x: 10, y: 10 };
  assert.equal(placeholderCardAt([front, back], 2, point, size)?.id, 'back');
  assert.equal(placeholderCardAt([late, early], 6, point, size)?.id, 'early');
  const small = card('small', 0, 10, 0, { x: 0, y: 0, w: 0.1, h: 0.1 });
  assert.equal(placeholderCardAt([small, front], 2, { x: 1000, y: 500 }, size), undefined);
});
