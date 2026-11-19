// 仮枠の右パネルの 4 段（contract-2026-10-21-placeholder-v1.md §10）。
// 目的とメモ → 作り方（route ごとの下書き欄）→ 入ったら効く設定 → 依存。書き込みは既存の item-field の作法。
import './helpers/ja-language.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { TREE_ITEM_SECTIONS } from '../lib/browser/inspector/sections/tree-item-sections.js';
import { assignSectionToTab } from '../lib/browser/inspector/tab-model.js';

const slot = (extra = {}) => ({
  route: 'generate', expects: { kind: 'video' }, intent: '手触りが伝わる寄り',
  notes: [{ id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' }],
  drafts: { generate: { ref: 'drafts/gen.json' }, shoot: { ref: 'drafts/shoot.md' } },
  frame: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 }, fit: 'cover',
  ...extra
});

const snapshot = (overrides = {}) => ({
  kind: 'item', id: 'slot-1', itemKind: 'item', trackId: 'v1',
  outputStart: 4, playheadSeconds: 5, duration: 4, durationFrames: 120,
  sourceKind: 'slot', source: { kind: 'slot' }, slot: slot(),
  trackName: '映像', clipName: '仮枠', ...overrides
});

const sectionsOf = (overrides = {}, writes = []) => {
  const write = async request => { writes.push(request); return { ok: true }; };
  return TREE_ITEM_SECTIONS(snapshot(overrides), write);
};

test('4 段は 目的とメモ → 作り方 → 入ったら効く設定 → 依存 の順で、ホームタブの先頭に出る', () => {
  const ids = sectionsOf({ slot: slot({ depends: [{ slot: 'slot-hands', as: 'first_frame' }] }) })
    .map(section => section.id);
  assert.deepEqual(ids.slice(0, 4), ['slot-purpose', 'slot-route', 'slot-settings', 'slot-depends']);
  const labels = sectionsOf().map(section => [section.id, section.label]);
  assert.deepEqual(labels.slice(0, 3), [
    ['slot-purpose', '目的とメモ'], ['slot-route', '作り方と下書き'], ['slot-settings', '入ったら効く設定']
  ]);
  for (const id of ['slot-purpose', 'slot-route', 'slot-settings', 'slot-depends']) {
    assert.equal(assignSectionToTab('item', id), 'edit');
  }
});

test('slot 欄を持たない item には 4 段を出さない', () => {
  assert.equal(sectionsOf({ slot: undefined }).some(section => section.id.startsWith('slot')), false);
});

test('目的とメモ: 状態は導出値、目的とメモは slot 欄へ書き戻る', async () => {
  const writes = [];
  const purpose = sectionsOf({}, writes).find(section => section.id === 'slot-purpose');
  const byName = name => purpose.fields.find(field => field.name === name);
  assert.equal(byName('slot-state').label, '状態');
  assert.equal(byName('slot-state').getValue(), '空');
  assert.equal(byName('slot-intent').getValue(), '手触りが伝わる寄り');
  assert.equal(byName('slot-intent').inputKind, 'text');
  await byName('slot-intent').write(undefined, 'ゆっくり回り込む寄り');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.intent', value: 'ゆっくり回り込む寄り' });

  const note = byName('slot-note-n1');
  assert.equal(note.label, 'メモ（企画）');
  await note.write(undefined, '右側の余白に寄せる');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.notes', value: [
    { id: 'n1', by: 'plan', text: '右側の余白に寄せる' }
  ] });
  await note.reset();
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.notes', value: [] });

  // 「メモを足す」は空の本文で 1 行足す（本文はパネルの入力欄で書く）。
  await byName('slot-note-add').action();
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.notes', value: [
    { id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' }, { id: 'n2', by: 'user', text: '' }
  ] });
});

test('作り方: route の切り替えと、その作り方の下書き欄だけを出す', async () => {
  const writes = [];
  const route = sectionsOf({}, writes).find(section => section.id === 'slot-route');
  const byName = name => route.fields.find(field => field.name === name);
  const routeField = byName('slot-route');
  assert.deepEqual(routeField.options, ['shoot', 'import', 'author', 'generate', 'external', 'undecided']);
  assert.deepEqual(routeField.options.map(option => routeField.optionLabels[option]),
    ['撮る・手持ち', '手持ちの素材', 'コードで書く', 'AI で作る', '外のソフト', '未定']);
  await routeField.write(undefined, 'author');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.route', value: 'author' });

  // 下書きの欄は作り方を選ぶとその route の欄に切り替わり、他の route の下書きは消さない。
  assert.ok(byName('slot-draft-generate'));
  assert.equal(byName('slot-draft-author'), undefined);
  await byName('slot-draft-generate').write(undefined, 'drafts/gen2.json');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.drafts', value: {
    generate: { ref: 'drafts/gen2.json' }, shoot: { ref: 'drafts/shoot.md' }
  } });
  assert.equal(byName('slot-draft-generate').label, '生成の下書き');
  assert.equal(sectionsOf({ slot: slot({ route: 'shoot' }) }).find(section => section.id === 'slot-route')
    .fields.find(field => field.name === 'slot-draft-shoot').label, '撮影指示（下書き）');

  // 受ける種類は名前末尾より優先する欄（§1.3）。外すと null で消す。
  await byName('slot-expects-kind').write(undefined, 'part');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.expects.kind', value: 'part' });
  await byName('slot-expects-kind').write(undefined, '');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.expects.kind', value: null });
});

test('入ったら効く設定: 位置と大きさ・収め方・音・LUT・音の初期値を slot 欄へ', async () => {
  const writes = [];
  const settings = sectionsOf({}, writes).find(section => section.id === 'slot-settings');
  const byName = name => settings.fields.find(field => field.name === name);
  assert.equal(byName('slot-frame-x').getValue(), '20');
  assert.equal(byName('slot-frame-w').getValue(), '60');
  await byName('slot-frame-w').write(undefined, '40');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.frame', value: { x: 0.2, y: 0.1, w: 0.4, h: 0.6 } });
  await byName('slot-frame-h').reset();
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.frame', value: null });

  assert.equal(byName('slot-fit').getValue(), 'cover');
  await byName('slot-fit').write(undefined, 'contain');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.fit', value: 'contain' });
  await byName('slot-on-audio').write(undefined, 'split-speech');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.on_audio', value: 'split-speech' });
  await byName('slot-on-short').write(undefined, 'freeze');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.on_short', value: 'freeze' });
  await byName('slot-on-long').write(undefined, 'trim_start');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.on_long', value: 'trim_start' });
  await byName('slot-look').write(undefined, 'presets/looks/warm.json');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.look', value: 'presets/looks/warm.json' });
  await byName('slot-audio-gain').write(undefined, '-18');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.audio_defaults', value: { gain_db: -18 } });
});

test('依存: 相手の仮枠と使い方を編集でき、行を消すと depends から抜ける', async () => {
  const writes = [];
  const depends = sectionsOf({ slot: slot({ depends: [{ slot: 'slot-hands', as: 'first_frame' }] }) }, writes)
    .find(section => section.id === 'slot-depends');
  assert.equal(depends.label, '依存');
  const byName = name => depends.fields.find(field => field.name === name);
  assert.equal(byName('slot-depend-0-slot').getValue(), 'slot-hands');
  await byName('slot-depend-0-as').write(undefined, 'reference');
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.depends',
    value: [{ slot: 'slot-hands', as: 'reference' }] });
  await byName('slot-depend-0-as').reset();
  assert.deepEqual(writes.at(-1), { kind: 'item-field', id: 'slot-1', path: 'slot.depends', value: [] });
});

test('埋まった後も同じ 4 段を出し、状態は「埋まった」になる', () => {
  const sections = sectionsOf({ sourceKind: 'media', source: { kind: 'media', src: 'src-1' } });
  assert.deepEqual(sections.slice(0, 3).map(section => section.id),
    ['slot-purpose', 'slot-route', 'slot-settings']);
  assert.equal(sections[0].fields.find(field => field.name === 'slot-state').getValue(), '埋まった');
});
