// 本番の treeItemSnapshot（widget の実メソッド）を、文書だけ本物にして動かす共有部品。
// テストが手書きのスナップショットを使い、本番のビルダーと食い違うことを防ぐ。
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { readSourceFile } from './widget-source.mjs';
import { treeItemOutputStart } from '../../lib/browser/inspector/tree-item-output-start.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const widget = readSourceFile('widget');
const parsed = ts.createSourceFile('widget.ts', widget.text, ts.ScriptTarget.Latest, true);
const widgetClass = parsed.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(parsed) === 'AkariAnnotationsWidget');
const member = widgetClass.members.find(node => node.name?.getText(parsed) === 'treeItemSnapshot');
if (!member) throw new Error('treeItemSnapshot exists');
const code = ts.transpileModule(`class Host { ${member.getText(parsed)} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;

export const slotFixture = () => JSON.parse(readFileSync(new URL('../fixtures/slot-top-level/edit.json', import.meta.url), 'utf8'));
export const findFixtureItem = (doc, id) => doc.tracks.flatMap(track => track.items).find(item => item.id === id);

export function realSnapshot(doc, id) {
  const host = vm.runInNewContext(`${code}; new Host()`, {
    readInspectorAdjustSnapshot: () => ({}),
    maskSourceOptionsForSources: () => [],
    treeItemOutputStart
  });
  Object.assign(host, {
    expandedTimelineTreeRows: [], editDocument: doc, fps: 30, sourceMap: new Map(),
    frameAt: seconds => Math.round(seconds * 30),
    rawKeyframeItem: itemId => findFixtureItem(doc, itemId),
    trackDisplayNameForItem: () => 'Overlays'
  });
  const raw = findFixtureItem(doc, id);
  return host.treeItemSnapshot({ kind: 'item', id, itemKind: 'item', trackId: 'v2' }, raw);
}
