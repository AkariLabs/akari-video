// プレビューの選択枠で動かした仮枠カードの frame が、slot.frame だけを書き換える（Station 8-q）。
//   npm run build && node --test test/slot-frame-write.test.mjs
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
const { slotPanelPatch, SlotFieldError } = require('../lib/common/slot-panel.js');
const { updateTreeV2Item } = require('../lib/common/edit-v2-mutations.js');
const { locateSwapItem } = require('../lib/common/material-replacement.js');
const { readInternalEdit } = editStore;

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));
const expanded = buildTimelineTreeRows(readInternalEdit(fixture()).tracks, { includeAllItems: true });
const findItem = (doc, id) => doc.tracks.flatMap(track => track.items).find(item => item.id === id);

const widgetSource = readSourceFile('widget');
const parsed = ts.createSourceFile('widget.ts', widgetSource.text, ts.ScriptTarget.Latest, true);
const widgetClass = parsed.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(parsed) === 'AkariAnnotationsWidget');
const member = widgetClass.members.find(node => node.name?.getText(parsed) === 'handleSlotFrameWrite');
assert.ok(member, 'handleSlotFrameWrite exists');
const code = ts.transpileModule(`class Host { ${member.getText(parsed)} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;

// 保存は文書への当てはめまでを本物にし、commitEditMutation だけを差し替える。
function host(overrides = {}) {
  const document = fixture();
  const state = { commits: [], notices: [], locked: [], hidden: 0, document };
  const instance = vm.runInNewContext(`${code}; new Host()`, {
    findSlotTreeRow, slotPanelPatch, SlotFieldError, updateTreeV2Item, locateSwapItem,
    t: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key
  });
  Object.assign(instance, {
    expandedTimelineTreeRows: expanded,
    canHandlePlaybackTick: editUri => editUri === 'file:///fixture/edit.json',
    trackIdOfItem: itemId => findSlotTreeRow(expanded, itemId)?.trackId,
    isTrackLocked: trackId => trackId === state.lockedTrack,
    showLockedTrack: trackId => state.locked.push(trackId),
    rawKeyframeItem: itemId => findItem(state.document, itemId),
    commitEditMutation: async (label, mutate) => {
      state.commits.push(label);
      state.document = mutate(structuredClone(state.document));
    },
    hideNotice: () => { state.hidden += 1; },
    showNotice: message => state.notices.push(message),
    errorMessage: error => String(error?.message ?? error),
    ...overrides
  });
  return { instance, state };
}
const uri = 'file:///fixture/edit.json';

test('frame は slot.frame だけを書き換え、ほかの slot 欄・source・尺・他の item は動かさない', async () => {
  const { instance, state } = host();
  const before = fixture();
  await instance.handleSlotFrameWrite(uri, 'slot-2', { x: 0.3, y: 0.25, w: 0.5, h: 0.45 });
  assert.deepEqual(state.commits, ['annotations.slotPanel.text.movePlaceholderFrame']);
  assert.deepEqual(findItem(state.document, 'slot-2').slot,
    { route: 'generate', expects: { kind: 'video' }, frame: { x: 0.3, y: 0.25, w: 0.5, h: 0.45 } });
  const strip = doc => { const copy = structuredClone(doc); delete findItem(copy, 'slot-2').slot.frame; return copy; };
  assert.deepEqual(strip(state.document), strip(before));
  assert.deepEqual(state.notices, []);
  assert.equal(state.hidden, 1);
});

test('別の編集ファイル・仮枠でない id・未知の id では何も書かない', async () => {
  const { instance, state } = host();
  const frame = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 };
  await instance.handleSlotFrameWrite('file:///other/edit.json', 'slot-1', frame);
  await instance.handleSlotFrameWrite(uri, 'main', frame);
  await instance.handleSlotFrameWrite(uri, 'o-01', frame);
  await instance.handleSlotFrameWrite(uri, 'missing', frame);
  assert.deepEqual(state.commits, []);
  assert.deepEqual(state.document, fixture());
});

test('ロックされた段の仮枠は書かず、ロックの通知を出す', async () => {
  const { instance, state } = host();
  state.lockedTrack = 'v1';
  await instance.handleSlotFrameWrite(uri, 'slot-1', { x: 0.2, y: 0.2, w: 0.5, h: 0.5 });
  assert.deepEqual(state.commits, []);
  assert.deepEqual(state.locked, ['v1']);
  assert.deepEqual(state.document, fixture());
  // ほかの段は書ける。
  await instance.handleSlotFrameWrite(uri, 'slot-2', { x: 0.2, y: 0.2, w: 0.5, h: 0.5 });
  assert.equal(state.commits.length, 1);
});

test('所見7: パッチは commit に渡された文書の slot から作る（待っている間の slot 欄の更新を巻き戻さない）', async () => {
  const { instance, state } = host();
  // ハンドラが読んだ時点の slot は古い。commit キューで待つ間に、別の更新が intent と drafts を書いた。
  const stale = structuredClone(findItem(state.document, 'slot-2'));
  instance.rawKeyframeItem = () => stale;
  instance.commitEditMutation = async (label, mutate) => {
    state.commits.push(label);
    findItem(state.document, 'slot-2').slot.intent = '寄りで見せる';
    findItem(state.document, 'slot-2').slot.drafts = { generate: { ref: '.akari/generation/slot-2.inputs.json' } };
    state.document = mutate(structuredClone(state.document));
  };
  await instance.handleSlotFrameWrite(uri, 'slot-2', { x: 0.3, y: 0.25, w: 0.5, h: 0.45 });
  assert.deepEqual(findItem(state.document, 'slot-2').slot, {
    route: 'generate', expects: { kind: 'video' }, frame: { x: 0.3, y: 0.25, w: 0.5, h: 0.45 },
    intent: '寄りで見せる', drafts: { generate: { ref: '.akari/generation/slot-2.inputs.json' } }
  });
});

test('所見7: 待っている間に仮枠が消えたなら、何も書き換えず通知する', async () => {
  const { instance, state } = host();
  instance.commitEditMutation = async (label, mutate) => {
    state.commits.push(label);
    state.document = mutate(structuredClone({ ...state.document, tracks: state.document.tracks.map(track =>
      ({ ...track, items: track.items.filter(item => item.id !== 'slot-2') })) }));
  };
  await instance.handleSlotFrameWrite(uri, 'slot-2', { x: 0.3, y: 0.25, w: 0.5, h: 0.45 });
  assert.equal(state.notices.length, 1);
  assert.deepEqual(state.document, fixture(), '文書は元のまま');
});

test('出力の外にはみ出す frame は slotPanelPatch が弾き、文書は変わらずエラーを通知する', async () => {
  const { instance, state } = host();
  await instance.handleSlotFrameWrite(uri, 'slot-1', { x: 0.8, y: 0.1, w: 0.5, h: 0.4 });
  assert.deepEqual(state.document, fixture());
  assert.equal(state.notices.length, 1);
  assert.match(state.notices[0], /annotations\.slotPanel\.message\.invalidFrame/u);
});

test('書き込みの失敗は通知にして、例外を外へ出さない', async () => {
  const { instance, state } = host({ commitEditMutation: async () => { throw new Error('disk full'); } });
  await instance.handleSlotFrameWrite(uri, 'slot-1', { x: 0.2, y: 0.2, w: 0.5, h: 0.5 });
  assert.equal(state.notices.length, 1);
  assert.match(state.notices[0], /disk full/u);
});

test('contribution は akari.preview.slotFrameWrite を widget の handleSlotFrameWrite へ渡す', () => {
  const contribution = readFileSync(new URL('../src/browser/akari-annotations-contribution.ts', import.meta.url), 'utf8');
  assert.match(contribution, /const PREVIEW_SLOT_FRAME_WRITE_EVENT = 'akari\.preview\.slotFrameWrite';/u);
  assert.match(contribution, /addEventListener\(PREVIEW_SLOT_FRAME_WRITE_EVENT, onSlotFrameWrite\)/u);
  assert.match(contribution, /this\.timelineWidget\?\.handleSlotFrameWrite\(request\.editUri, request\.itemId, frame\)/u);
  const preview = readFileSync(new URL('../../akari-preview/src/browser/preview-host-constants.ts', import.meta.url), 'utf8');
  assert.match(preview, /export const PREVIEW_SLOT_FRAME_WRITE_EVENT = 'akari\.preview\.slotFrameWrite';/u);
});
