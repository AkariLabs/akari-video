// 削除した仮枠の id を再利用すると、古い下書き・候補を引き継ぐ（レビュー所見 4）。
// 採った方式: 下書き（.akari/generation/<id>.*）や候補（assets/generated/candidates/<id>/）が
// 残っている id は、新しい仮枠に割り当てない。Undo は同じ id を戻すので下書きも付いてくる。
//   npm run build && node --test test/slot-id-reuse.test.mjs
import './helpers/ja-language.mjs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

import { readSourceFile } from './helpers/widget-source.mjs';
import { generationLeftoverItemIds } from '../lib/common/slot-generation.js';
import { nextSlotItemId } from '../lib/common/slot-creation.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const doc = items => ({ version: 2, output: { fps: 30, width: 1920, height: 1080 }, sources: [],
  tracks: [{ id: 'v1', lane: 'visual', items }] });

test('nextSlotItemId: 文書内の id に加え、予約された id も飛ばす', () => {
  const value = doc([{ id: 'slot-1', at: 0, duration: 1, source: { kind: 'slot' } }]);
  assert.equal(nextSlotItemId(value), 'slot-2');
  assert.equal(nextSlotItemId(value, new Set(['slot-2', 'slot-3'])), 'slot-4');
  assert.equal(nextSlotItemId(doc([]), ['slot-1']), 'slot-2');
});

test('generationLeftoverItemIds: 生成フォルダのファイル名と候補フォルダ名から id を集める', () => {
  const ids = generationLeftoverItemIds(
    ['slot-2.inputs.json', 'slot-2.compare.meta.json', 'c4.inputs.json', 'notes.txt', 'x.tmp'],
    ['slot-5', 'slot-5', 'cut-1']);
  assert.deepEqual([...ids].sort(), ['c4', 'cut-1', 'slot-2', 'slot-5']);
  assert.deepEqual([...generationLeftoverItemIds([], [])], []);
});

// widget の実メソッド: 残骸のある id を予約として返す。
const widget = readSourceFile('widget');
const parsed = ts.createSourceFile('widget.ts', widget.text, ts.ScriptTarget.Latest, true);
const widgetClass = parsed.statements.filter(ts.isClassDeclaration)
  .find(node => node.name?.getText(parsed) === 'AkariAnnotationsWidget');
const member = widgetClass.members.find(node => node.name?.getText(parsed) === 'generationLeftoverIds');
test('widget.generationLeftoverIds: 実際の置き場を見て予約 id を返し、読めなくても投げない', async () => {
  assert.ok(member, 'generationLeftoverIds exists');
  const code = ts.transpileModule(`class Host { ${member.getText(parsed)} }`,
    { compilerOptions: { target: ts.ScriptTarget.ES2021 } }).outputText;
  const Host = vm.runInNewContext(`${code}; Host`, { generationLeftoverItemIds });
  const dir = names => ({ children: names.map(name => ({ resource: { path: { base: name } } })) });
  const host = new Host();
  host.location = { root: { resolve: path => path } };
  host.fileService = { resolve: async uri => {
    if (uri === '.akari/generation') return dir(['slot-1.inputs.json']);
    if (uri === 'assets/generated/candidates') return dir(['slot-3']);
    throw new Error('ENOENT');
  } };
  assert.deepEqual([...await host.generationLeftoverIds()].sort(), ['slot-1', 'slot-3']);
  host.fileService = { resolve: async () => { throw new Error('ENOENT'); } };
  assert.deepEqual([...await host.generationLeftoverIds()], []);
});
