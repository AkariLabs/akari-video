import { setLanguage } from '@akari-video/i18n';
import { after } from 'node:test';
setLanguage('ja');
after(() => setLanguage(undefined));
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readInternalEdit } from '@akari-video/edit-store';
import { buildPreviewSelectionTree, isPreviewElementSelectionSource } from '../../../../../packages/overlay-runtime/src/selection-data.mjs';
import { readAllSourceText } from '../../akari-annotations/test/helpers/widget-source.mjs';
import { readHandlerSource } from './helpers/handler-source.mjs';

const handler = readHandlerSource();
const start = handler.indexOf('// BEGIN preview selection tree');
const end = handler.indexOf('// END preview selection tree', start);
assert.ok(start > 0 && end > start);
const treeSource = handler.slice(start, end);
const here = fileURLToPath(new URL('.', import.meta.url));
const fixtureRoot = resolve(here, '../../../../../packages/render-cut/test/fixtures/object-tree-html-bag');

function fixtureInternal() {
  const internal = readInternalEdit(readFileSync(join(fixtureRoot, 'edit.json'), 'utf8'));
  const readHtml = reference => reference.trimStart().startsWith('<')
    ? reference : readFileSync(join(fixtureRoot, reference), 'utf8');
  return { internal, readHtml };
}

test('app summary delegates selection tree and element eligibility to the shared module', () => {
  assert.match(treeSource, /buildPreviewSelectionTree\(internal,/u);
  assert.match(treeSource, /readHtml: reference => overlayHtml\.get\(reference\) \?\? reference/u);
  assert.match(handler, /isPreviewElementSelectionSource\(item\.source, html\)/u);
  assert.doesNotMatch(handler, /isElementSelectionFileReference\(/u);
});

test('shared selection tree retains group ancestors, bag identities and composed transforms', () => {
  const { internal, readHtml } = fixtureInternal();
  const tree = buildPreviewSelectionTree(internal, { readHtml, rawVersion: 2, defaultGroupLabel: 'キャンバス' });
  assert.deepEqual(tree.map(node => [node.id, node.parentId, node.kind]), [
    ['s01', null, 'bag'], ['s01#A', 's01', 'leaf'], ['s01.B', 's01', 'leaf'],
    ['g1', null, 'group'], ['g1.first', 'g1', 'leaf'], ['g1.second', 'g1', 'leaf'],
    ['plain', null, 'leaf'], ['s01.C', null, 'leaf']
  ]);
  const group = tree.find(node => node.id === 'g1');
  assert.equal(group.label, 'キャンバス');
  assert.deepEqual(group.transform, { x: 100, y: 50, scale: 2, rotate: 90 });
  assert.deepEqual(tree.find(node => node.id === 'g1.first').transform,
    { x: 90, y: 70, scale: 1, rotate: 75 });
});

test('空のキャンバスも選択の木に残り、プレビューだけに意図を示す', () => {
  const internal = readInternalEdit(JSON.stringify({
    version: 2,
    output: { width: 640, height: 360, fps: 30 },
    sources: [],
    tracks: [{ id: 'v1', lane: 'visual', items: [{
      id: 'empty', at: 1, duration: 2, source: { kind: 'group', canvas: { intent: '見出しを置く', origin: 'user', durationMode: 'fixed' } }
    }] }]
  }));
  const tree = buildPreviewSelectionTree(internal, { rawVersion: 2, defaultGroupLabel: 'キャンバス' });
  assert.deepEqual(tree, [{
    id: 'empty', parentId: null, kind: 'group', label: 'キャンバス',
    transform: { x: 0, y: 0, scale: 1, rotate: 0 }, at: 1 / 30, duration: 2 / 30,
    localTransform: undefined, motion: undefined, keyframes: undefined, opacity: undefined,
    emptyCanvas: { at: 1 / 30, duration: 2 / 30, intent: '見出しを置く' }
  }]);
  assert.match(handler, /dataSet|dataset\.akariUi = 'preview-empty-canvas'/u);
  assert.match(handler, /emptyCanvasHint\.textContent = active\.emptyCanvas\.intent \|\| active\.label/u);
  assert.match(handler, /value\?\.role === 'background' \? \{ role: 'background' as const \}/u);
  assert.match(handler, /projectPreviewCaptionRows\(internal, loadedCaptions\.captions, excludedCaptionIds\)/u);
  assert.match(handler, /projectPreviewCaptionRows\(widget\.akariPreviewCaptionAnimatorInternal, loaded\.captions,/u);
  assert.match(handler, /if \(summary\.itemStackZ\) return;[\s\S]*canvasCaptionZPlanFn/u);
  const tick = handler.slice(handler.indexOf('const tick = (immediatePlaybackTick = false) =>'),
    handler.indexOf('const runTickGuarded =', handler.indexOf('const tick = (immediatePlaybackTick = false) =>')));
  assert.doesNotMatch(tick, /updateEmptyCanvasHint/u);
  assert.match(handler, /window\.akari\.updateEmptyCanvasHint\?\.\(time\)/u);
  assert.ok((handler.match(/window\.akari\.updateEmptyCanvasHint\?\.\(outputTime\)/gu) ?? []).length >= 4);
});

test('legacy summaries and v2 without groups/bags have an empty selection tree', () => {
  const { internal, readHtml } = fixtureInternal();
  assert.deepEqual(buildPreviewSelectionTree(internal, { readHtml, rawVersion: 1 }), []);
  const simple = readInternalEdit(JSON.stringify({
    version: 2, output: { width: 640, height: 360, fps: 30 }, sources: [],
    tracks: [{ id: 'v1', lane: 'visual', items: [
      { id: 'plain', at: 0, duration: 1, source: { kind: 'html', path: 'overlays/plain.html' } }
    ] }]
  }));
  assert.deepEqual(buildPreviewSelectionTree(simple, { rawVersion: 2, readHtml: () => '<div></div>' }), []);
});

test('selection-floor and optional scopeId use the existing one-way notification paths', () => {
  assert.match(handler, /scopeId\?: string \| null/u);
  assert.match(handler, /message\.scopeId === undefined \|\| message\.scopeId === null \|\| typeof message\.scopeId === 'string'/u);
  assert.match(handler, /'akari\.timeline\.selectionFloor'[\s\S]*?type: 'akari-preview-selection-floor', scopeId: detail\.scopeId/u);
  assert.match(handler, /message\.type === 'akari-preview-selection-floor'[\s\S]*?setSelectionFloor\(message\.scopeId\)/u);
  assert.match(handler, /data-akari-ui="preview-scope-breadcrumb"/u);
  const widget = readAllSourceText();
  assert.match(widget, /this\.focusScope = scope;\s*this\.dispatchPreviewEvent\('akari\.timeline\.selectionFloor', \{ scopeId: scope\.rootId \}\)/u);
});

test('element selection eligibility matches file references without parts', () => {
  assert.equal(isPreviewElementSelectionSource({ html: 'overlays/plain.html' }, '<div class="plain">plain</div>'), true);
  assert.equal(isPreviewElementSelectionSource({ html: '<div class="plain">plain</div>' }, '<div class="plain">plain</div>'), false);
  assert.equal(isPreviewElementSelectionSource({ html: 'overlays/plain.html', part: 'A' }, '<div class="plain">plain</div>'), false);
  assert.equal(isPreviewElementSelectionSource({ html: 'overlays/card.html' }, '<div data-akari-part="A"></div>'), false);
});

test('all-scanned bags expose lazy bag/part nodes without mutating renderer transforms', () => {
  const internal = readInternalEdit(JSON.stringify({
    version: 2, output: { width: 640, height: 360, fps: 30 }, sources: [],
    tracks: [{ id: 'v1', lane: 'visual', items: [
      { id: 'bag', at: 0, duration: 2, source: { kind: 'html', path: 'overlays/card.html' } }
    ] }]
  }));
  const html = '<div data-akari-part="A">A</div><div data-akari-part="B">B</div>';
  const tree = buildPreviewSelectionTree(internal, {
    rawVersion: 2, readHtml: () => html, defaultGroupLabel: 'キャンバス'
  });
  assert.deepEqual(tree.map(node => [node.id, node.parentId, node.kind, node.lazy]),
    [['bag', null, 'bag', true], ['bag#A', 'bag', 'leaf', true], ['bag#B', 'bag', 'leaf', true]]);
});
