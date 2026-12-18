import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { apiReadError } from '../public/preview-format.js';

const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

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

const stackOf = (h, name) => JSON.parse(vm.runInContext(`JSON.stringify(${name})`, h.context));

function createHistoryHarness({ isOutputMode = false, editMode = true, failRestore = () => false, saveResponse } = {}) {
  const calls = [];
  const restores = [];
  const hints = [];
  const generations = new Map();
  let serial = 100;
  let current = '0'.repeat(64);
  const historyHashes = () => ({ 'edit.json': `sha256:${current}`, 'captions.json': 'none' });
  const snapshot = id => {
    generations.set(id, current);
    return { id, sha256: { 'edit.json': current } };
  };
  const context = vm.createContext({
    fetch: async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url === '/api/edit-history/restore') {
        const { id, expectedHashes } = JSON.parse(opts.body);
        assert.deepEqual(expectedHashes, historyHashes());
        if (failRestore(id)) return Response.json({ error: '復元できません' }, { status: 422 });
        restores.push(id);
        const saved = snapshot(`r${++serial}`);
        current = generations.get(id);
        return Response.json({ ok: true, restored: { id }, snapshot: saved, historyHashes: historyHashes() });
      }
      if (url === '/api/item-write' || url === '/api/caption-write') {
        const overrides = saveResponse?.(JSON.parse(opts.body));
        const saved = snapshot(overrides?.snapshot?.id ?? `s${++serial}`);
        current = serial.toString(16).padStart(64, '0');
        return Response.json({ ok: true, changed: true, history: 'recorded', ...overrides,
          snapshot: overrides?.snapshot === null ? null : saved, historyHashes: historyHashes() });
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
    hints,
    editMode,
    apiReadError,
    performance: { now: () => 1000 },
    isOutputMode,
    NON_TEXT_INPUT_TYPES: ['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image'],
    writeErrorBanner: { hidden: true },
    writeErrorMessage: { textContent: '' },
    window: { __AKARI_PREVIEW_MESSAGES__: undefined },
    showHint: text => { hints.push(text); },
  });
  vm.runInContext([
    'let historyUndoStack = []; let historyRedoStack = []; let historyHashes = null; let historyEpoch = 0; let historyTail = Promise.resolve();',
    'const historyOwnOps = new Set(); let historyOpSerial = 0;',
    extractFunction(appSource, 'canModifyPreviewItems'),
    appSource.slice(appSource.indexOf('function resolveHistoryShortcut('), appSource.indexOf('// メッセージカードはクリック')),
    extractFunction(appSource, 'formatPreviewSavePrefix'),
    extractFunction(appSource, 'showWriteError'),
  ].join('\n'), context);
  return { context, calls, restores, hints };
}

function save(h) {
  return vm.runInContext(`historyTrackedFetch('/api/item-write', { method: 'POST', body: '{}' })`, h.context);
}

test('Ctrl/Cmd+Z は履歴の復元へつながり、Shift+Ctrl/Cmd+Z でやり直し、連続操作でも往復できる', async () => {
  const h = createHistoryHarness();
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  await save(h);
  await save(h);
  for (const direction of ['Undo', 'Undo', 'Redo', 'Redo', 'Undo', 'Undo']) {
    assert.equal(await vm.runInContext(`performHistory${direction}()`, h.context), true);
  }
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.deepEqual(h.restores, ['s102', 's101', 'r104', 'r103', 'r106', 'r105']);
  assert.equal(h.calls.filter(c => c.url === '/api/edit-history').length, 0);
  assert.ok(h.calls.filter(c => c.url === '/api/edit-history/restore')
    .every(c => JSON.parse(c.opts.body).expectedHashes && c.opts.method === 'POST'));
});

test('履歴が空・やり直し先が無い・出力モードのときは何もしない', async () => {
  const empty = createHistoryHarness({ entries: [] });
  assert.equal(await vm.runInContext('performHistoryUndo()', empty.context), false);
  assert.deepEqual(empty.restores, []);
  assert.equal(await vm.runInContext('performHistoryRedo()', empty.context), false);
  assert.deepEqual(empty.restores, []);

  const output = createHistoryHarness({ entries: ['h1'], isOutputMode: true });
  assert.equal(await vm.runInContext('performHistoryUndo()', output.context), false);
  assert.equal(await vm.runInContext('performHistoryRedo()', output.context), false);
  assert.equal(output.calls.length, 0, '出力モードの閲覧専用では履歴 API を呼ばない');
});

test('文字入力中（input・textarea・contenteditable）は Ctrl/Cmd+Z を奪わない', async () => {
  const h = createHistoryHarness({ entries: ['h1'] });
  const cases = [
    { tagName: 'INPUT', type: 'text' },
    { tagName: 'TEXTAREA' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'SPAN', closest: (sel) => (sel === '[contenteditable="true"]' ? {} : null) },
  ];
  for (const target of cases) {
    let prevented = false;
    const handled = vm.runInContext(
      '(event) => handlePreviewHistoryShortcut(event)',
      h.context,
    )({ code: 'KeyZ', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target, preventDefault() { prevented = true; } });
    assert.equal(handled, false, `${target.tagName} では扱わない`);
    assert.equal(prevented, false);
  }
  // 非テキスト input（range）は奪ってよい
  await save(h);
  const range = { tagName: 'INPUT', type: 'range' };
  let prevented = false;
  const handled = vm.runInContext(
    '(event) => handlePreviewHistoryShortcut(event)',
    h.context,
  )({ code: 'KeyZ', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target: range, preventDefault() { prevented = true; } });
  assert.equal(handled, true);
  assert.equal(prevented, true);
  await Promise.resolve();
  assert.ok(h.calls.some(c => c.url === '/api/edit-history/restore'), '非テキスト input では履歴 API へ進む');
});

test('app.js の keydown は KeyZ を handlePreviewHistoryShortcut へ渡し、入力要素を先に除外する', () => {
  assert.match(appSource, /case 'KeyZ':\s*handlePreviewHistoryShortcut\(e\);\s*break;/u);
  assert.match(appSource, /isTextEditingTarget\(e\.target\)/u);
});

test('保存の応答を基準に積み、新しい保存でやり直し側を捨てる（自分の通知では捨てず、ほかの通知では捨てる）', async () => {
  const h = createHistoryHarness();
  await save(h);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['r102']);
  await save(h);
  const sent = h.calls.at(-1).opts.headers['x-akari-op-id'];
  assert.match(sent, /^op-[A-Za-z0-9_-]+$/u);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), []);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s103']);
  vm.runInContext(`noteHistoryBroadcast({ type: 'reload', opId: ${JSON.stringify(sent)} })`, h.context);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s103']);
  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), false);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['s101', 's103']);
  vm.runInContext(`noteHistoryBroadcast({ type: 'captions-reload', opId: 'op-other-tab' })`, h.context);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), []);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.equal(h.calls.filter(c => c.url === '/api/edit-history').length, 0);
});

test('復元に失敗しても取り出した世代を失わない', async () => {
  let fail = true;
  const h = createHistoryHarness({ failRestore: () => fail });
  await save(h);
  await save(h);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s101', 's102'], '先頭の s102 を戻しておく');
  fail = false;
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['s102']);
  fail = true;
  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), false);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['r103'], 'やり直しの世代も失わない');
});

test('断片 HTML だけの保存は積まずに案内し、退避に失敗した保存は履歴の端にする', async () => {
  let next = { ok: true, changed: true, snapshot: null, history: 'untracked' };
  const h = createHistoryHarness({ saveResponse: () => next });
  await save(h);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), []);
  assert.match(h.hints.at(-1), /元に戻す/u);
  next = { ok: true, changed: true, snapshot: { id: 's-partial' }, history: 'partial' };
  await save(h);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s-partial']);
  next = { ok: true, changed: true, snapshot: null, history: 'failed' };
  await save(h);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), [], '退避できなかった保存より前へ戻さない');
  vm.runInContext(`noteHistoryBroadcast({ type: 'reload' })`, h.context);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.equal(h.calls.filter(c => c.url === '/api/edit-history').length, 0);
  next = { ok: true, changed: false };
  vm.runInContext(`historyRedoStack = ['keep']`, h.context);
  await save(h);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['keep']);
});
