// 最上位の仮枠（slot の葉）が木行になり、幾何が付く（Station 8-j）。
// 実際の edit.json を readInternalEdit → 木行モデル → 幾何 → チップ入力まで通す。
//   npm run build && node --test test/slot-top-level-row.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';

import editStore from '@akari-video/edit-store';
import {
  applyTimelineCollapsedRows, buildTimelineTreeRows, rowsByTrack, visibleTimelineTreeRows
} from '../lib/browser/timeline/timeline-tree-model.js';
import { timelineCanvasRowGeometry, timelineTrackHeight } from '../lib/browser/timeline/timeline-canvas-row-layout.js';

const require = createRequire(import.meta.url);
const { slotChip } = require('../lib/common/slot-panel.js');
const { readInternalEdit } = editStore;

const raw = JSON.parse(readFileSync(new URL('./fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));
const internal = readInternalEdit(raw);
// ウィジェットと同じ流れ: 全 item 索引 → 折りたたみ適用 → 通常表示のヘッダ行。
const expanded = buildTimelineTreeRows(internal.tracks, { includeAllItems: true });
const visible = visibleTimelineTreeRows(applyTimelineCollapsedRows(expanded, new Set()));

test('最上位の仮枠は内部で placeholder になり、木行が 2 件できる', () => {
  const slots = visible.filter(row => row.sourceKind === 'placeholder');
  assert.deepEqual(slots.map(row => [row.id, row.trackId, row.depth, row.hasChildren, row.itemKind]), [
    ['slot-1', 'v1', 0, false, 'item'],
    ['slot-2', 'v2', 0, false, 'item']
  ]);
  assert.deepEqual(slots.map(row => [row.at, row.duration]), [[3, 2], [1, 1.5]]);
});

test('最上位の media / html は木行にならず、互換ビュー経路のまま（二重描画なし）', () => {
  assert.deepEqual(visible.map(row => row.id), ['slot-1', 'slot-2']);
  assert.equal(visible.filter(row => row.sourceKind === 'media' || row.sourceKind === 'html').length, 0);
  // 全 item 索引には居る（フォーカス・選択の索引）が、通常表示には出ない。
  assert.ok(expanded.some(row => row.id === 'main'));
  const header = buildTimelineTreeRows(internal.tracks);
  assert.deepEqual(header.map(row => row.id), ['slot-1', 'slot-2']);
});

test('トラックごとの行から幾何が両方に付く', () => {
  const byTrack = rowsByTrack(visible);
  const all = new Map();
  for (const [trackId, rows] of byTrack) {
    const geometry = timelineCanvasRowGeometry(rows, 24, 18, 2, () => 0, 24);
    for (const [id, value] of geometry.rows) all.set(id, value);
    assert.equal(geometry.requiredHeight, 0, trackId);
  }
  assert.deepEqual([...all.keys()].sort(), ['slot-1', 'slot-2']);
  for (const value of all.values()) {
    assert.ok(value.height > 0);
    assert.equal(value.top, 0);
  }
});

test('最上位の仮枠は段の本来の行に乗り、段の高さを増やさない', () => {
  for (const [, rows] of rowsByTrack(visible)) {
    const geometry = timelineCanvasRowGeometry(rows, 24, 18, 2, () => 0, 24);
    assert.equal(geometry.requiredHeight, 0);
    assert.equal(timelineTrackHeight(24, geometry), 24);
    for (const value of geometry.rows.values()) assert.equal(value.height, 22);
  }
});

test('グループと並ぶ段: 見出しは従来の位置、最上位の仮枠は 0', () => {
  const rows = [
    { id: 'slot-a', sourceKind: 'placeholder' },
    { id: 'g', sourceKind: 'group' },
    { id: 'child', sourceKind: 'placeholder', parentId: 'g' }
  ];
  const geometry = timelineCanvasRowGeometry(rows, 24, 18, 2, () => 0, 24);
  assert.equal(geometry.rows.get('slot-a').top, 0);
  assert.equal(geometry.rows.get('g').top, 24);
  assert.equal(geometry.rows.get('child').top, 42);
  assert.equal(geometry.requiredHeight, 66);
});

test('最上位の仮枠のプロパティ行だけ段の下に足される', () => {
  const rows = [{ id: 'slot-a', sourceKind: 'placeholder' }];
  const geometry = timelineCanvasRowGeometry(rows, 24, 18, 2, id => id === 'slot-a' ? 2 : 0, 24);
  assert.equal(geometry.rows.get('slot-a').top, 0);
  assert.deepEqual(geometry.rows.get('slot-a').propertyTops, [24, 48]);
  assert.equal(geometry.requiredHeight, 72);
  assert.equal(timelineTrackHeight(24, geometry), 72);
});

test('チップの入力（route / state）が出る', () => {
  const rawItems = new Map(raw.tracks.flatMap(track => track.items.map(item => [item.id, item])));
  const one = slotChip(rawItems.get('slot-1'));
  const two = slotChip(rawItems.get('slot-2'));
  assert.equal(one.isSlot, true);
  assert.equal(one.route, 'undecided');
  assert.equal(one.state, 'empty');
  assert.equal(two.route, 'generate');
  assert.equal(two.state, 'empty');
  assert.equal(slotChip(rawItems.get('main')).isSlot, false);
});

test('グループの子の仮枠は従来どおり、親の下の行として残る', () => {
  const nested = structuredClone(raw);
  nested.tracks[0].items.push({
    id: 'g-1', at: 150, duration: 60, source: { kind: 'group' },
    items: [{ id: 'slot-3', at: 0, duration: 30, source: { kind: 'slot' }, slot: { route: 'shoot' } }]
  });
  const rows = visibleTimelineTreeRows(applyTimelineCollapsedRows(
    buildTimelineTreeRows(readInternalEdit(nested).tracks, { includeAllItems: true }), new Set()));
  assert.deepEqual(rows.map(row => [row.id, row.depth, row.parentId ?? null]), [
    ['slot-1', 0, null], ['g-1', 0, null], ['slot-3', 1, 'g-1'], ['slot-2', 0, null]
  ]);
});
