// 「＋ 仮枠」で置く空の仮枠（contract-2026-10-21-placeholder-v1.md §10）の純関数。
// 既存の plan-slot-swap.test.mjs と同じく、ビルド済みの lib を読む。
//   npm run build && node --test test/slot-creation.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  SLOT_DEFAULT_DURATION_SECONDS, SLOT_MENU_ENTRIES, SLOT_ROUTE_VALUES, buildSlotItem, insertSlotItem,
  menuRouteForMenuItemId, newSlotCommandId, newSlotMenuItemId, nextSlotItemId, parseNewSlotRequest, planSlotTrack,
  slotMenuEntry
} = require('../lib/common/slot-creation.js');

const doc = (tracks) => ({ version: 2, output: { fps: 30 }, sources: [], tracks });

test('メニューはモックの 5 列で、列ごとに expects.kind が決まる', () => {
  assert.deepEqual(SLOT_MENU_ENTRIES.map(entry => [entry.route, entry.expectsKind ?? null]), [
    ['shoot', 'video'], ['author', 'part'], ['generate', 'video'], ['external', 'video'], ['undecided', null]
  ]);
  assert.deepEqual(SLOT_MENU_ENTRIES.map(entry => entry.labelKey), [
    'annotations.slotPanel.label.routeShoot', 'annotations.slotPanel.label.routeAuthor',
    'annotations.slotPanel.label.routeGenerate', 'annotations.slotPanel.label.routeExternal',
    'annotations.slotPanel.label.routeUndecided'
  ]);
  // import は既存の route 語彙なのでコマンド一覧には出さないが、route の値としては通る。
  assert.equal(slotMenuEntry('import'), undefined);
  assert.ok(SLOT_ROUTE_VALUES.includes('import'));
});

test('コマンド id と右クリックメニューの id は同じ語尾から復元できる', () => {
  for (const entry of SLOT_MENU_ENTRIES) {
    assert.equal(newSlotCommandId(entry.route), `akari.timeline.newSlot.${entry.route}`);
    assert.equal(menuRouteForMenuItemId(newSlotMenuItemId(entry.route)), entry.route);
  }
  assert.equal(menuRouteForMenuItemId('delete'), undefined);
  assert.equal(menuRouteForMenuItemId('new-slot-import'), undefined);
});

test('引数は route を必須にし、単位の狂った値は落とす', () => {
  assert.deepEqual(parseNewSlotRequest({ route: 'generate', t: 2.5, durationSeconds: 4, trackId: 'v2' }),
    { route: 'generate', t: 2.5, durationSeconds: 4, trackId: 'v2' });
  assert.deepEqual(parseNewSlotRequest({ route: 'undecided' }), { route: 'undecided' });
  assert.equal(parseNewSlotRequest({ route: 'nope' }), undefined);
  assert.equal(parseNewSlotRequest(undefined), undefined);
  assert.equal(parseNewSlotRequest({ route: 'shoot', t: -1, durationSeconds: 0 }).t, undefined);
  assert.equal(parseNewSlotRequest({ route: 'shoot', expectsKind: 'image' }).expectsKind, 'image');
});

test('空の仮枠は source.kind: "slot" と slot 欄だけを書き、素材には触らない', () => {
  const item = buildSlotItem({ route: 'generate', id: 'slot-1', at: 60, duration: 120, name: '仮枠' });
  assert.deepEqual(item, {
    id: 'slot-1', name: '仮枠', at: 60, duration: 120,
    source: { kind: 'slot' },
    slot: { route: 'generate', expects: { kind: 'video' } }
  });
  // 未定は expects を持たない（§1.1: 作り方が未定なら種類も決めない）。
  assert.deepEqual(buildSlotItem({ route: 'undecided', id: 'slot-2', at: 0, duration: 30 }).slot, { route: 'undecided' });
  // コードで書く = part（HTML / 3D を受ける）。
  assert.equal(buildSlotItem({ route: 'author', id: 'slot-3', at: 0, duration: 30 }).slot.expects.kind, 'part');
  // メニューの列より細かい種類（AI で作る → 画像）は引数が優先。
  assert.equal(buildSlotItem({ route: 'generate', id: 's', at: 0, duration: 1, expectsKind: 'image' })
    .slot.expects.kind, 'image');
  // 目的は前後の空白を落とし、空なら書かない。
  assert.equal(buildSlotItem({ route: 'shoot', id: 's', at: 0, duration: 1, intent: ' 寄り ' }).slot.intent, '寄り');
  assert.equal('intent' in buildSlotItem({ route: 'shoot', id: 's', at: 0, duration: 1, intent: ' ' }).slot, false);
  assert.equal(buildSlotItem({ route: 'shoot', id: 's', at: -3, duration: 0 }).duration, 1);
});

test('id は slot-<n> の空き番', () => {
  const value = doc([{ id: 'v1', lane: 'visual', items: [{ id: 'slot-1', at: 0, duration: 1 }, { id: 'slot-3', at: 9, duration: 1 }] }]);
  assert.equal(nextSlotItemId(value), 'slot-2');
  assert.equal(nextSlotItemId(doc([{ id: 'v1', lane: 'visual', items: [] }])), 'slot-1');
});

test('置く段: 希望の段が空いていればそこへ、無ければいちばん上の空いている映像の段', () => {
  const tracks = [
    { id: 'v1', lane: 'visual', items: [] },
    { id: 'v2', lane: 'visual', items: [{ id: 'a', at: 0, duration: 90 }] },
    { id: 'a1', lane: 'audio', items: [] }
  ];
  const range = { at: 100, duration: 150 };
  assert.deepEqual(planSlotTrack(tracks, range, new Set(), 'v1'), { trackId: 'v1' });
  assert.deepEqual(planSlotTrack(tracks, range, new Set()), { trackId: 'v2' });
  // 希望の段がロック中なら、空いているいちばん上の段。
  assert.deepEqual(planSlotTrack(tracks, range, new Set(['v1']), 'v1'), { trackId: 'v2' });
  // 範囲が重なる段は避けて新しい段を足す（v2 の上 = index 2）。
  assert.deepEqual(planSlotTrack(tracks, { at: 30, duration: 150 }, new Set(), 'v1'), { trackId: 'v1' });
  assert.deepEqual(planSlotTrack([{ id: 'v1', lane: 'visual', items: [{ id: 'a', at: 0, duration: 90 }] }],
    { at: 30, duration: 150 }), { insertIndex: 1 });
  assert.deepEqual(planSlotTrack([], range), { insertIndex: 0 });
});

test('insertSlotItem は空の仮枠を段へ入れ、重なるときは新しい段を作る', () => {
  const value = doc([
    { id: 'v1', lane: 'visual', items: [{ id: 'clip', at: 0, duration: 90 }] },
    { id: 'a1', lane: 'audio', items: [] }
  ]);
  const item = buildSlotItem({ route: 'shoot', id: 'slot-1', at: 120, duration: 150 });
  const placed = insertSlotItem(value, item);
  assert.equal(placed.createdTrack, false);
  assert.equal(placed.trackId, 'v1');
  assert.deepEqual(placed.doc.tracks[0].items.map(entry => entry.id), ['clip', 'slot-1']);
  assert.equal(placed.doc.tracks[0].items[1].source.kind, 'slot');
  // 元の文書は変わらない（純関数）。
  assert.equal(value.tracks[0].items.length, 1);

  const overlapping = insertSlotItem(doc([{ id: 'v1', lane: 'visual', items: [{ id: 'clip', at: 0, duration: 90 }] }]),
    buildSlotItem({ route: 'shoot', id: 'slot-1', at: 30, duration: 60 }));
  assert.equal(overlapping.createdTrack, true);
  assert.equal(overlapping.doc.tracks.length, 2);
  assert.equal(overlapping.doc.tracks[1].items[0].id, 'slot-1');
  assert.equal(overlapping.doc.tracks[1].lane, 'visual');
});

test('既定の尺は 5 秒（画像素材を置くときと同じ）', () => {
  assert.equal(SLOT_DEFAULT_DURATION_SECONDS, 5);
});

test('新しい段には trackName が付き、空いている同名の段があればそこへ置く', () => {
  const name = '仮枠';
  const blocked = [{ id: 'v1', lane: 'visual', items: [{ id: 'clip', at: 0, duration: 90 }] }];
  const created = insertSlotItem(doc(blocked), buildSlotItem({ route: 'undecided', id: 'slot-1', at: 30, duration: 60 }),
    { trackName: name });
  assert.equal(created.createdTrack, true);
  assert.equal(created.doc.tracks[1].name, name);
  assert.equal(created.doc.tracks[1].lane, 'visual');
  // 名前を渡さなければ従来どおり名前なし。
  const unnamed = insertSlotItem(doc(blocked), buildSlotItem({ route: 'undecided', id: 'slot-1', at: 30, duration: 60 }));
  assert.equal('name' in unnamed.doc.tracks[1], false);

  // 先に「仮枠」段があり空いていれば、最上段が別にあってもそこへ置く。
  const withNamed = doc([
    { id: 'v1', lane: 'visual', name, items: [{ id: 'slot-1', at: 0, duration: 60 }] },
    { id: 'v2', lane: 'visual', items: [] }
  ]);
  const reused = insertSlotItem(withNamed, buildSlotItem({ route: 'undecided', id: 'slot-2', at: 120, duration: 60 }),
    { trackName: name });
  assert.equal(reused.createdTrack, false);
  assert.equal(reused.trackId, 'v1');
  assert.equal(reused.doc.tracks.length, 2);

  // 重なるなら新しい段「仮枠」（v1 の上 = index 1、v2 の前）。
  const overlap = insertSlotItem(withNamed, buildSlotItem({ route: 'undecided', id: 'slot-2', at: 30, duration: 60 }),
    { trackName: name });
  assert.equal(overlap.trackId, 'v2');
  // v2 が空いているので v2 に入る（名前の段が埋まっていても最上段の空きは従来規則）。
  assert.equal(overlap.createdTrack, false);

  const bothBusy = doc([
    { id: 'v1', lane: 'visual', name, items: [{ id: 'slot-1', at: 0, duration: 90 }] },
    { id: 'v2', lane: 'visual', items: [{ id: 'clip', at: 0, duration: 90 }] }
  ]);
  const fresh = insertSlotItem(bothBusy, buildSlotItem({ route: 'undecided', id: 'slot-2', at: 30, duration: 60 }),
    { trackName: name });
  assert.equal(fresh.createdTrack, true);
  assert.equal(fresh.doc.tracks[2].name, name);

  // 名前の段がロックされていれば使わない。
  const locked = insertSlotItem(withNamed, buildSlotItem({ route: 'undecided', id: 'slot-2', at: 120, duration: 60 }),
    { trackName: name, lockedTrackIds: new Set(['v1']) });
  assert.equal(locked.trackId, 'v2');
});

test('i18n: 新しい段の名前と通知の文言が ja / en にある', async () => {
  const { readFileSync } = await import('node:fs');
  const read = lang => JSON.parse(readFileSync(new URL(`../../../../../packages/i18n/locales/${lang}/annotations.json`, import.meta.url), 'utf8'));
  const ja = read('ja'); const en = read('en');
  assert.equal(ja['annotations.slotPanel.text.newTrackName'], '仮枠');
  assert.equal(en['annotations.slotPanel.text.newTrackName'], 'Placeholders');
  assert.equal(ja['annotations.slotPanel.text.placedPlaceholder'], '仮枠を置きました（{track}）');
  assert.equal(ja['annotations.slotPanel.text.placedOnANewTrack'], '新しい段「{track}」に仮枠を置きました');
  assert.match(en['annotations.slotPanel.text.placedPlaceholder'], /\{track\}/);
  assert.match(en['annotations.slotPanel.text.placedOnANewTrack'], /\{track\}/);
});
