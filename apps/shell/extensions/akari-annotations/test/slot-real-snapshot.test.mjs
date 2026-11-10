// 本番の treeItemSnapshot（widget の実メソッド）が作る仮枠のスナップショットで、
// 生成の identity と standin 表示が働くこと（レビュー所見 1）。手書きの snapshot を使わない。
//   npm run build && node --test test/slot-real-snapshot.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { readSourceFile } from './helpers/widget-source.mjs';
import { slotGenerationIdentity } from '../lib/common/slot-generation.js';
import { slotPanelModel } from '../lib/common/slot-panel.js';
import { treeItemOutputStart } from '../lib/browser/inspector/tree-item-output-start.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const widget = readSourceFile('widget');
const parsed = ts.createSourceFile('widget.ts', widget.text, ts.ScriptTarget.Latest, true);
const widgetClass = parsed.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(parsed) === 'AkariAnnotationsWidget');
const member = widgetClass.members.find(node => node.name?.getText(parsed) === 'treeItemSnapshot');
assert.ok(member, 'treeItemSnapshot exists');
const code = ts.transpileModule(`class Host { ${member.getText(parsed)} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));
const findItem = (doc, id) => doc.tracks.flatMap(track => track.items).find(item => item.id === id);

/** 実物の treeItemSnapshot を、文書だけ本物にして動かす。 */
function realSnapshot(doc, id) {
  const host = vm.runInNewContext(`${code}; new Host()`, {
    readInspectorAdjustSnapshot: () => ({}),
    maskSourceOptionsForSources: () => [],
    treeItemOutputStart
  });
  Object.assign(host, {
    expandedTimelineTreeRows: [], editDocument: doc, fps: 30, sourceMap: new Map(),
    frameAt: seconds => Math.round(seconds * 30),
    rawKeyframeItem: itemId => findItem(doc, itemId),
    trackDisplayNameForItem: () => 'Overlays'
  });
  const raw = findItem(doc, id);
  return host.treeItemSnapshot({ kind: 'item', id, itemKind: 'item', trackId: 'v2' }, raw);
}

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
