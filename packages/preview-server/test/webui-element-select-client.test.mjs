import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fmtRange } from '../public/preview-format.js';
import { applySelectionPayload, selectionLockedIds } from '../public/selection-data.js';

const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const indexSource = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

function extractFunction(source, name) {
  let at = source.indexOf(`async function ${name}(`);
  if (at === -1) at = source.indexOf(`function ${name}(`);
  assert.notEqual(at, -1, `${name} が public/app.js に見つからない`);
  const paramOpen = source.indexOf('(', at);
  let paramDepth = 0;
  let open = -1;
  for (let i = paramOpen; i < source.length; i += 1) {
    if (source[i] === '(') paramDepth += 1;
    else if (source[i] === ')') {
      paramDepth -= 1;
      if (paramDepth === 0) {
        open = source.indexOf('{', i);
        break;
      }
    }
  }
  assert.notEqual(open, -1, `${name} の関数本体の開始が見つからない`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  assert.fail(`${name} の関数本体を閉じられない`);
}

test('選択用データは summary の描画用データを壊さず要素選択の項目だけを合成する', () => {
  const summary = {
    overlays: [
      { id: 'plain', html: '<div></div>', start: 0, duration: 2 },
      { id: 'part', html: '<div></div>', start: 0, duration: 2, elementSelection: true, elements: { stale: { style: {} } } },
    ],
  };
  const result = applySelectionPayload(summary, {
    tree: [{ id: 'plain', kind: 'leaf', parentId: null, label: 'plain', transform: {} }],
    overlays: [
      { id: 'plain', elementSelection: true, elements: { '.plain[0]': { style: { translate: '1px 2px' } } } },
    ],
    lockedIds: ['plain', 3],
  });
  assert.equal(result, summary);
  assert.deepEqual(summary.tree, [{ id: 'plain', kind: 'leaf', parentId: null, label: 'plain', transform: {} }]);
  assert.equal(summary.overlays[0].elementSelection, true);
  assert.deepEqual(summary.overlays[0].elements, { '.plain[0]': { style: { translate: '1px 2px' } } });
  assert.equal(summary.overlays[1].elementSelection, undefined);
  assert.equal(summary.overlays[1].elements, undefined);
  assert.deepEqual(selectionLockedIds({ lockedIds: ['plain', 3] }), ['plain', '3']);
  assert.deepEqual(selectionLockedIds(null), []);
});

test('案内文は要素選択・グループ選択・ロック中の状態を区別する', () => {
  const compute = vm.runInNewContext(
    `(${extractFunction(appSource, 'computeSelectionHintText')})`,
    { fmtRange },
  );
  const element = compute({
    editMode: true,
    overlayId: 'overlay-edit',
    overlay: { id: 'overlay-edit', start: 0, duration: 2 },
    elementFocus: { overlayId: 'overlay-edit', ref: '.plain[0]', tag: 'div', label: 'plain' },
    totalDuration: 10,
  });
  assert.match(element, /overlay-edit の要素 plain（\.plain\[0\]）/u);
  assert.match(element, /親: overlay-edit/u);
  assert.match(element, /Esc で部品へ戻る/u);

  const group = compute({
    editMode: true,
    overlayId: 'group-main',
    overlay: { id: 'group-main', start: 0, duration: 2 },
    node: { id: 'group-main', parentId: 'outer', kind: 'group', label: 'メイングループ' },
    parent: { id: 'outer', label: '外側' },
    totalDuration: 10,
  });
  assert.match(group, /グループ メイングループ（group-main）/u);
  assert.match(group, /親: 外側（outer）/u);

  const locked = compute({
    editMode: true,
    overlayId: 'overlay-locked',
    overlay: { id: 'overlay-locked', start: 0, duration: 2 },
    locked: true,
    totalDuration: 10,
  });
  assert.match(locked, /ロック中・移動不可/u);

  const readOnlyElement = compute({
    editMode: false,
    overlayId: 'overlay-edit',
    overlay: { id: 'overlay-edit', start: 0, duration: 2 },
    elementFocus: { overlayId: 'overlay-edit', ref: '.plain[0]', tag: 'div', label: 'plain' },
    totalDuration: 10,
  });
  assert.match(readOnlyElement, /編集ボタンを ON にすると移動できます/u);
  assert.doesNotMatch(readOnlyElement, /Esc で部品へ戻る/u);
});

test('画面は handle-geometry を操作ランタイムより先に読み、selection API を通常・出力で切り替える', () => {
  const geometryAt = indexSource.indexOf('/handle-geometry.bundle.js');
  const interactionAt = indexSource.indexOf('/overlay-interaction.bundle.js');
  assert.ok(geometryAt > 0 && interactionAt > 0 && geometryAt < interactionAt);
  assert.match(appSource, /selection: isOutputMode \? '\/api\/output\/selection' : '\/api\/selection'/u);
  assert.match(appSource, /akari-preview-scope-selection', \(\) => updateSelectionHint\(\)/u);
  assert.match(appSource, /applySelectionState\(selectionPayload, summary\)/u);
});
