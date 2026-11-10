// 仮枠（slot の葉）を掴んで動かす・両端で尺を変える（Station 8-k）。
// 純関数を値で固定し、patch を実際の edit.json に当てて読み直す。
//   npm run build && node --test test/slot-leaf-drag.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import editStore from '@akari-video/edit-store';
import { canvasChipDropPatch, chipDragStyle, chipDropEdge, chipGrabPlan, chipRestoreStyle, treeRowSupportsDrag } from '../lib/browser/timeline/canvas-chip-drop.js';
import { updateTreeV2Item } from '../lib/common/edit-v2-mutations.js';

const { readInternalEdit } = editStore;
const raw = JSON.parse(readFileSync(new URL('./fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));

test('treeRowSupportsDrag: グループと最上位の仮枠だけ掴める', () => {
  assert.equal(treeRowSupportsDrag({ sourceKind: 'group' }), true);
  assert.equal(treeRowSupportsDrag({ sourceKind: 'group', parentId: 'g0' }), true);
  assert.equal(treeRowSupportsDrag({ sourceKind: 'placeholder' }), true);
  // グループの子の葉は従来も pointerdown が付かない。挙動を変えない。
  assert.equal(treeRowSupportsDrag({ sourceKind: 'placeholder', parentId: 'g0' }), false);
  for (const kind of ['caption', 'media', 'html', 'telop', 'filter']) {
    assert.equal(treeRowSupportsDrag({ sourceKind: kind }), false, kind);
  }
});

test('canvasChipDropPatch: left は at と尺を反対向きに動かし、右端は固定', () => {
  const item = { at: 90, duration: 60 };
  assert.deepEqual(canvasChipDropPatch(item, 20, 'left'), { at: 110, duration: 40 });
  assert.deepEqual(canvasChipDropPatch(item, -30, 'left'), { at: 60, duration: 90 });
  // at が 0 に当たる: -200 でも at=0、尺は at 分だけ伸びる
  assert.deepEqual(canvasChipDropPatch(item, -200, 'left'), { at: 0, duration: 150 });
  // 尺が 1 に当たる
  assert.deepEqual(canvasChipDropPatch(item, 500, 'left'), { at: 149, duration: 1 });
  for (const delta of [-200, -30, 0, 20, 59, 500]) {
    const patch = canvasChipDropPatch(item, delta, 'left');
    assert.equal(patch.at + patch.duration, 150, `右端不動 ${delta}`);
    assert.ok(patch.at >= 0 && patch.duration >= 1);
  }
  assert.deepEqual(item, { at: 90, duration: 60 });
});

test('canvasChipDropPatch: body / right は従来どおり', () => {
  const item = { at: 300, duration: 150 };
  assert.deepEqual(canvasChipDropPatch(item, 300, 'body'), { at: 600 });
  assert.deepEqual(canvasChipDropPatch(item, -999, 'body'), { at: 0 });
  assert.deepEqual(canvasChipDropPatch(item, -60, 'right'), { duration: 90 });
  assert.deepEqual(canvasChipDropPatch(item, -999, 'right'), { duration: 1 });
  assert.throws(() => canvasChipDropPatch(item, 1.5, 'left'));
});

test('chipDropEdge: 右端優先の 3 値と、幅の狭いチップは右端だけ', () => {
  const rect = { left: 100, right: 300 };
  assert.equal(chipDropEdge(rect, 295), 'right');
  assert.equal(chipDropEdge(rect, 105), 'left');
  assert.equal(chipDropEdge(rect, 200), 'body');
  assert.equal(chipDropEdge(rect, 288), 'body');
  assert.equal(chipDropEdge(rect, 112), 'body');
  assert.equal(chipDropEdge(rect, 111), 'left');
  // 幅 20（24 未満）: 左半分でも left にならず、右端 12px だけ right
  const narrow = { left: 100, right: 120 };
  assert.equal(chipDropEdge(narrow, 101), 'body');
  assert.equal(chipDropEdge(narrow, 115), 'right');
  // ちょうど 24: 左右とも取れる（中央は body）
  const edge = { left: 0, right: 24 };
  assert.equal(chipDropEdge(edge, 2), 'left');
  assert.equal(chipDropEdge(edge, 22), 'right');
});

function readSlot(doc, id) {
  const internal = readInternalEdit(doc);
  for (const track of internal.tracks) {
    const found = track.items.find(item => item.id === id);
    if (found) return found;
  }
  throw new Error(`no item ${id}`);
}

test('fixture の slot-1 に patch を当てて読み直す: 位置・尺が動き、route / frame は保たれる', () => {
  const before = readSlot(raw, 'slot-1');
  assert.equal(before.atFrames, 90);
  assert.equal(before.durationFrames, 60);
  assert.equal(before.source.slot.route, 'undecided');
  assert.deepEqual(before.source.slot.frame, { x: 0.1, y: 0.1, w: 0.5, h: 0.4 });
  const item = { at: before.atFrames, duration: before.durationFrames };
  const cases = [
    ['body', 15, { at: 105, duration: 60 }],
    ['right', -10, { at: 90, duration: 50 }],
    ['left', 20, { at: 110, duration: 40 }]
  ];
  for (const [edge, delta, expected] of cases) {
    const patch = canvasChipDropPatch(item, delta, edge);
    const next = updateTreeV2Item(structuredClone(raw), 'slot-1', patch);
    const after = readSlot(next, 'slot-1');
    assert.equal(after.atFrames, expected.at, `${edge} at`);
    assert.equal(after.durationFrames, expected.duration, `${edge} duration`);
    assert.equal(after.source.kind, 'placeholder', `${edge} kind`);
    assert.equal(after.source.slot.route, before.source.slot.route, `${edge} route`);
    assert.deepEqual(after.source.slot.frame, before.source.slot.frame, `${edge} frame`);
    assert.equal(readSlot(next, 'slot-2').atFrames, readSlot(raw, 'slot-2').atFrames, `${edge} 他の枠は不変`);
  }
});

// --- 所見8（オーナー裁定）: グループの左端は元の「移動」。左端の尺変更は仮枠だけ ---------------
test('chipDropEdge: 左端を許さないチップ（グループ）は左端 12px でも body = 移動', () => {
  const rect = { left: 100, right: 300 };
  assert.equal(chipDropEdge(rect, 105, false), 'body');
  assert.equal(chipDropEdge(rect, 111, false), 'body');
  assert.equal(chipDropEdge(rect, 295, false), 'right', '右端の尺変更は従来どおり');
  assert.equal(chipDropEdge(rect, 200, false), 'body');
  assert.equal(chipDropEdge(rect, 105, true), 'left');
  assert.equal(chipDropEdge(rect, 105), 'left', '既定は左端を許す');
});

test('chipGrabPlan: 掴んだ行の種類で端の判定が変わる（グループは右 / 本体、仮枠は左 / 右 / 本体）', () => {
  const rect = { left: 100, right: 300 };
  const grab = (sourceKind, clientX, extra = {}) =>
    chipGrabPlan({ sourceKind, locked: false, button: 0, onButton: false, rect, clientX, ...extra });
  assert.deepEqual(grab('group', 105), { kind: 'drag', edge: 'body', resize: false });
  assert.deepEqual(grab('group', 295), { kind: 'drag', edge: 'right', resize: true });
  assert.deepEqual(grab('group', 200), { kind: 'drag', edge: 'body', resize: false });
  assert.deepEqual(grab('placeholder', 105), { kind: 'drag', edge: 'left', resize: true });
  assert.deepEqual(grab('placeholder', 295), { kind: 'drag', edge: 'right', resize: true });
  assert.deepEqual(grab('placeholder', 200), { kind: 'drag', edge: 'body', resize: false });
});

test('chipGrabPlan: ロック段は掴めず（グループにも効く）、左以外のボタン・内側のボタンは無視', () => {
  const rect = { left: 100, right: 300 };
  const base = { locked: false, button: 0, onButton: false, rect, clientX: 200 };
  for (const sourceKind of ['group', 'placeholder']) {
    assert.deepEqual(chipGrabPlan({ ...base, sourceKind, locked: true }), { kind: 'locked' }, sourceKind);
    assert.deepEqual(chipGrabPlan({ ...base, sourceKind, button: 2 }), { kind: 'ignore' }, sourceKind);
    assert.deepEqual(chipGrabPlan({ ...base, sourceKind, onButton: true }), { kind: 'ignore' }, sourceKind);
  }
});

test('chipDragStyle / chipRestoreStyle: 動かしている間の見た目と、離したあとの復元', () => {
  // 本体: 位置だけ。幅は触らない。
  assert.deepEqual(chipDragStyle('body', 200, 30), { transform: 'translateX(30px)' });
  // 右端: 幅だけ。下限 12px。
  assert.deepEqual(chipDragStyle('right', 200, 30), { width: '230px' });
  assert.deepEqual(chipDragStyle('right', 200, -500), { width: '12px' });
  // 左端: 幅は反対向き、位置は幅の下限まで。
  assert.deepEqual(chipDragStyle('left', 200, 30), { width: '170px', transform: 'translateX(30px)' });
  assert.deepEqual(chipDragStyle('left', 200, 500), { width: '12px', transform: 'translateX(188px)' });
  assert.deepEqual(chipDragStyle('left', 200, -40), { width: '240px', transform: 'translateX(-40px)' });
  // 復元: transform は必ず空に、尺変更（左右の端）は元の幅へ。本体は幅に触らない。
  assert.deepEqual(chipRestoreStyle('body', 200), { transform: '' });
  assert.deepEqual(chipRestoreStyle('right', 200), { transform: '', width: '200px' });
  assert.deepEqual(chipRestoreStyle('left', 200), { transform: '', width: '200px' });
});
