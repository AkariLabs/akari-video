// プレビューで仮枠カードを選ぶと、タイムラインの同じ葉が選ばれる（Station 8-l）。
//   npm run build && node --test test/slot-preview-select.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import editStore from '@akari-video/edit-store';
import { buildTimelineTreeRows } from '../lib/browser/timeline/timeline-tree-model.js';
import { findSlotTreeRow } from '../lib/browser/timeline/slot-row-lookup.js';
import { readSourceFile } from './helpers/widget-source.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { readInternalEdit } = editStore;

const raw = JSON.parse(readFileSync(new URL('./fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));
const internal = readInternalEdit(raw);
const expanded = buildTimelineTreeRows(internal.tracks, { includeAllItems: true });

test('findSlotTreeRow は placeholder の葉だけを id で引く', () => {
  assert.equal(findSlotTreeRow(expanded, 'slot-1')?.trackId, 'v1');
  assert.equal(findSlotTreeRow(expanded, 'slot-2')?.trackId, 'v2');
  // media / html は同じ全 item 索引にあっても対象外。
  assert.ok(expanded.some(row => row.id === 'main'));
  assert.equal(findSlotTreeRow(expanded, 'main'), undefined);
  assert.equal(findSlotTreeRow(expanded, 'o-01'), undefined);
  assert.equal(findSlotTreeRow(expanded, 'missing'), undefined);
});

// ウィジェットの handleSlotSelection を、本物のソースから取り出してスタブの上で走らせる。
const widgetSource = readSourceFile('widget');
const parsed = ts.createSourceFile('widget.ts', widgetSource.text, ts.ScriptTarget.Latest, true);
const widgetClass = parsed.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(parsed) === 'AkariAnnotationsWidget');
const member = widgetClass.members.find(node => node.name?.getText(parsed) === 'handleSlotSelection');
assert.ok(member, 'handleSlotSelection exists');
const code = ts.transpileModule(`class Host { ${member.getText(parsed)} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;

function host(overrides = {}) {
  const calls = [];
  const instance = vm.runInNewContext(`${code}; new Host()`, {
    findSlotTreeRow,
    selectionLeavesFocus: () => false,
    Date
  });
  Object.assign(instance, {
    expandedTimelineTreeRows: expanded,
    timelineTreeRows: expanded,
    timelineCollapsedIds: new Set(),
    timelineCollapsedState: undefined,
    focusScope: { rootId: null },
    lastBlankPreviewPointerAt: 0,
    selection: undefined,
    canHandlePlaybackTick: editUri => editUri === 'file:///fixture/edit.json',
    previewSelectionAncestorIds: () => [],
    refreshTimelineTreeRows: () => calls.push(['refresh']),
    selectionForTreeRow: row => ({ kind: 'item', id: row.id, itemKind: row.itemKind, trackId: row.trackId }),
    applySelection: (selection, outsideFocus) => { calls.push(['select', selection, outsideFocus]); instance.selection = selection; },
    revealPreviewSelection: () => calls.push(['reveal']),
    publishPrimaryPreviewSelection: selection => calls.push(['publish', selection]),
    ...overrides
  });
  return { instance, calls };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('仮枠カードの選択は、その葉の木行を item として選んで右パネルを開く', () => {
  const { instance, calls } = host();
  instance.handleSlotSelection('file:///fixture/edit.json', 'slot-1');
  assert.deepEqual(plain(calls.filter(call => call[0] !== 'refresh')), [
    ['select', { kind: 'item', id: 'slot-1', itemKind: 'item', trackId: 'v1' }, false],
    ['reveal']
  ]);
});

test('別の編集ファイル・仮枠でない id・未知の id では何も選ばない', () => {
  const { instance, calls } = host();
  instance.handleSlotSelection('file:///other/edit.json', 'slot-1');
  instance.handleSlotSelection('file:///fixture/edit.json', 'main');
  instance.handleSlotSelection('file:///fixture/edit.json', 'missing');
  assert.deepEqual(calls, []);
});

test('null は、いま選んでいるのがその仮枠のときだけ解除する', () => {
  const selected = host();
  selected.instance.selection = { kind: 'item', id: 'slot-2' };
  selected.instance.handleSlotSelection('file:///fixture/edit.json', null);
  assert.deepEqual(selected.calls.map(call => [call[0], call[1], call[2]]), [['select', undefined, false]]);
  const other = host();
  other.instance.selection = { kind: 'item', id: 'o-01' };
  other.instance.handleSlotSelection('file:///fixture/edit.json', null);
  const cut = host();
  cut.instance.selection = { kind: 'cut', index: 0 };
  cut.instance.handleSlotSelection('file:///fixture/edit.json', null);
  assert.deepEqual([other.calls, cut.calls], [[], []]);
});

test('フォーカス中の空クリックは、直前の空クリック待ちを過ぎていれば選択を保つ', () => {
  const { instance, calls } = host({ focusScope: { rootId: 'group-1' } });
  instance.selection = { kind: 'item', id: 'slot-1' };
  instance.handleSlotSelection('file:///fixture/edit.json', null);
  assert.deepEqual(plain(calls), [['publish', { kind: 'item', id: 'slot-1' }]]);
});

test('折りたたまれた親の中の仮枠は、親を開いてから選ぶ', () => {
  const opened = [];
  const { instance, calls } = host({
    previewSelectionAncestorIds: () => ['group-1'],
    timelineCollapsedIds: new Set(['group-1']),
    timelineCollapsedState: { set: (id, value) => opened.push([id, value]) }
  });
  instance.handleSlotSelection('file:///fixture/edit.json', 'slot-1');
  assert.deepEqual(opened, [['group-1', true]]);
  assert.equal(instance.timelineCollapsedIds.has('group-1'), false);
  assert.equal(calls.filter(call => call[0] === 'select').length, 1);
});

test('contribution は akari.preview.slotSelected を widget の handleSlotSelection へ渡す', () => {
  const contribution = readFileSync(new URL('../src/browser/akari-annotations-contribution.ts', import.meta.url), 'utf8');
  assert.match(contribution, /const PREVIEW_SLOT_SELECTED_EVENT = 'akari\.preview\.slotSelected';/u);
  assert.match(contribution, /addEventListener\(PREVIEW_SLOT_SELECTED_EVENT, onSlotSelected\)/u);
  assert.match(contribution, /this\.timelineWidget\?\.handleSlotSelection\(request\.editUri, request\.itemId\)/u);
  assert.match(contribution, /typeof request\.itemId === 'string' \|\| request\.itemId === null/u);
  const preview = readFileSync(new URL('../../akari-preview/src/browser/preview-host-constants.ts', import.meta.url), 'utf8');
  assert.match(preview, /export const PREVIEW_SLOT_SELECTED_EVENT = 'akari\.preview\.slotSelected';/u);
});
