// 本番のスナップショットビルダー（widget の実メソッド treeItemSnapshot）が作る仮枠のスナップショットで、
// 生成の identity と standin 表示が働くこと（レビュー所見 1）。手書きの snapshot を使わない。
//   npm run build && node --test test/slot-real-snapshot.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { slotGenerationIdentity } from '../lib/common/slot-generation.js';
import { slotPanelModel } from '../lib/common/slot-panel.js';
import { findFixtureItem as findItem, realSnapshot, slotFixture as fixture } from './helpers/real-slot-snapshot.mjs';

test('本番のスナップショットでも、空で route=generate の仮枠は生成の identity を持つ', () => {
  const snapshot = realSnapshot(fixture(), 'slot-2');
  assert.equal(snapshot.sourceKind, 'slot');
  assert.deepEqual(slotGenerationIdentity(snapshot),
    { key: 'slot:slot-2', itemId: 'slot-2', sourcePath: '', duration: 1.5 });
});

test('埋まった仮枠・他の route・他の種類の item は identity を持たない', () => {
  const filled = fixture();
  Object.assign(findItem(filled, 'slot-2'), { source: { kind: 'media', src: 'main', in: 0, out: 1 } });
  assert.equal(slotGenerationIdentity(realSnapshot(filled, 'slot-2')), undefined);
  assert.equal(slotGenerationIdentity(realSnapshot(fixture(), 'slot-1')), undefined, 'route=undecided');
  assert.equal(slotGenerationIdentity(realSnapshot(fixture(), 'o-01')), undefined, 'html');
});

test('本番のスナップショットから standin が読め、下書きの状態が出る', () => {
  const doc = fixture();
  findItem(doc, 'slot-2').source.standin = 'assets/standin.png';
  const snapshot = realSnapshot(doc, 'slot-2');
  const model = slotPanelModel({ source: snapshot.source, locked: false, slot: snapshot.slot });
  assert.equal(model.standin, 'assets/standin.png');
  assert.equal(model.state, 'draft');
  assert.equal(slotPanelModel({ source: realSnapshot(fixture(), 'slot-2').source, slot: {} }).state, 'empty');
});
