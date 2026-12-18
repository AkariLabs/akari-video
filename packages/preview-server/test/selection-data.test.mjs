import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import esbuild from 'esbuild';
import { readInternalEdit } from '../../edit-store/lib/index.js';
import { buildPreviewSelectionPayload } from '../src/selection-data.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const appPreviewPartsPath = path.resolve(packageRoot, '..', '..',
  'apps', 'shell', 'extensions', 'akari-preview', 'src', 'common', 'preview-parts.ts');
const appContextBarEditPath = path.resolve(packageRoot, '..', '..',
  'apps', 'shell', 'extensions', 'akari-annotations', 'src', 'common', 'context-bar-edit.ts');

let previewPartsPromise;
let contextBarEditPromise;
function loadBundledAppModule(entryPoint, cacheKey) {
  if (cacheKey === 'parts' && previewPartsPromise) return previewPartsPromise;
  if (cacheKey === 'context' && contextBarEditPromise) return contextBarEditPromise;
  const promise = (async () => {
    const built = await esbuild.build({
      entryPoints: [entryPoint],
      bundle: true,
      format: 'esm',
      platform: 'node',
      write: false,
    });
    const code = built.outputFiles[0].text;
    return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
  })();
  if (cacheKey === 'parts') previewPartsPromise = promise;
  else contextBarEditPromise = promise;
  return promise;
}

function readHtmlFor(root) {
  const cache = new Map();
  return reference => {
    if (reference.trimStart().startsWith('<')) return reference;
    if (!cache.has(reference)) {
      try { cache.set(reference, readFileSync(path.join(root, reference), 'utf8')); }
      catch { cache.set(reference, reference); }
    }
    return cache.get(reference);
  };
}

test('Web の選択用データはアプリ版の共有モジュールと同じ入力から同じ出力になる', async () => {
  const [appParts, appContext] = await Promise.all([
    loadBundledAppModule(appPreviewPartsPath, 'parts'),
    loadBundledAppModule(appContextBarEditPath, 'context'),
  ]);
  const editText = readFileSync(path.join(fixtureRoot, 'edit.json'), 'utf8');
  const raw = JSON.parse(editText);
  const payload = buildPreviewSelectionPayload(editText, { projectRoot: fixtureRoot });

  const internal = readInternalEdit(raw);
  const readHtml = readHtmlFor(fixtureRoot);
  const defaultGroupLabel = 'キャンバス';
  assert.deepEqual(payload.tree, appParts.buildPreviewSelectionTree(internal, {
    readHtml,
    rawVersion: raw.version,
    defaultGroupLabel,
  }));
  assert.deepEqual(payload.lockedIds, appContext.lockedItemIds(raw));

  const byId = new Map(payload.overlays.map(entry => [entry.id, entry]));
  assert.deepEqual([...byId.keys()], ['overlay-edit']);
  assert.deepEqual(byId.get('overlay-edit'), { id: 'overlay-edit', elementSelection: true, elements: {} });
  assert.equal(byId.has('bag'), false);
  assert.equal(byId.has('bag.B'), false);
  assert.equal(appParts.isPreviewElementSelectionSource(
    { html: 'overlays/plain.html' }, '<div class="plain">plain</div>',
  ), true);
  assert.equal(appParts.isPreviewElementSelectionSource(
    { html: 'overlays/card.html' }, '<div data-akari-part="A">A</div>',
  ), false);
  assert.deepEqual(payload.tree.map(node => [node.id, node.parentId, node.kind]), [
    ['bag', null, 'bag'], ['bag#A', 'bag', 'leaf'], ['bag.B', 'bag', 'leaf'],
    ['overlay-edit', null, 'leaf'],
  ]);
  assert.deepEqual(payload.lockedIds, ['layer-edit']);
});

test('グループ・分割部品・インライン HTML・ロックを同じ規則で分類する', () => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'akari-selection-data-'));
  try {
    writeFileSync(path.join(project, 'plain.html'),
      '<div class="label" id="title">Title</div>');
    writeFileSync(path.join(project, 'bag.html'),
      '<div data-akari-part="A">A</div><div data-akari-part="B">B</div>');
    writeFileSync(path.join(project, 'edit.json'), JSON.stringify({
      version: 2,
      output: { width: 640, height: 360, fps: 30 },
      sources: [],
      tracks: [{
        id: 'v1',
        lane: 'visual',
        items: [
          {
            id: 'group-a', at: 0, duration: 2, name: '見出し', locked: true,
            transform: { x: 10, y: 20 }, source: { kind: 'group' },
            items: [
              {
                id: 'plain-a', at: 0, duration: 2,
                source: { kind: 'html', path: 'plain.html',
                  elements: { '.label[0]': { style: { translate: '3px 4px' } } } },
              },
              {
                id: 'inline-a', at: 0, duration: 2,
                source: { kind: 'html', path: '<div id="inline">inline</div>' },
              },
            ],
          },
          { id: 'bag-a', at: 0, duration: 2, source: { kind: 'html', path: 'bag.html' } },
          { id: 'bag-b', at: 0, duration: 2, source: { kind: 'html', path: 'bag.html', part: 'B' } },
          { id: 'locked-leaf', at: 0, duration: 2, locked: true,
            source: { kind: 'html', path: 'plain.html' } },
        ],
      }],
    }, null, 2));
    const payload = buildPreviewSelectionPayload(
      readFileSync(path.join(project, 'edit.json'), 'utf8'), { projectRoot: project },
    );
    assert.deepEqual(payload.overlays.map(entry => entry.id), ['plain-a', 'locked-leaf']);
    assert.deepEqual(payload.overlays[0].elements, { '.label[0]': { style: { translate: '3px 4px' } } });
    assert.deepEqual(payload.lockedIds, ['group-a', 'locked-leaf']);
    const nodes = payload.tree.map(node => [node.id, node.parentId, node.kind]);
    assert.deepEqual(nodes.slice(0, 5), [
      ['group-a', null, 'group'], ['plain-a', 'group-a', 'leaf'],
      ['inline-a', 'group-a', 'leaf'], ['bag-a', null, 'bag'], ['bag-a#A', 'bag-a', 'leaf'],
    ]);
    assert.ok(nodes.some(([id]) => id === 'bag-a#B'));
    assert.ok(nodes.some(([id]) => id === 'locked-leaf'));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('legacy 射影では選択の木を空に保ち、選択用データは既存の互換要約を変えない', () => {
  const project = mkdtempSync(path.join(os.tmpdir(), 'akari-selection-legacy-'));
  try {
    writeFileSync(path.join(project, 'plain.html'), '<div class="plain">plain</div>');
    const legacy = {
      version: 1,
      output: { width: 320, height: 180, fps: 30 },
      sources: [{ id: 'main', path: 'source.mp4' }],
      cuts: [{ src: 'main', in: 0, out: 2, at: 0 }],
      layers: [],
      overlays: [{ id: 'legacy-overlay', html: 'plain.html', start: 0, duration: 2 }],
    };
    writeFileSync(path.join(project, 'edit.json'), JSON.stringify(legacy));
    const payload = buildPreviewSelectionPayload(JSON.stringify(legacy), { projectRoot: project });
    assert.deepEqual(payload.tree, []);
    assert.deepEqual(payload.overlays.map(entry => entry.id), ['legacy-overlay']);
    assert.deepEqual(payload.lockedIds, []);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
