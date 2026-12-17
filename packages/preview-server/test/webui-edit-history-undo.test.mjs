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

function createHistoryHarness({ entries = [], isOutputMode = false } = {}) {
  const calls = [];
  const restores = [];
  let serial = 100;
  const context = vm.createContext({
    fetch: async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url === '/api/edit-history') {
        return { ok: true, status: 200, json: async () => ({ entries: entries.map(id => ({ id, name: id })) }) };
      }
      if (url === '/api/edit-history/restore') {
        const id = JSON.parse(opts.body).id;
        restores.push(id);
        serial += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, restored: { id }, snapshot: { id: `r${serial}` } }) };
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
    apiReadError,
    performance: { now: () => 1000 },
    isOutputMode,
    NON_TEXT_INPUT_TYPES: ['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image'],
    writeErrorBanner: { hidden: true },
    writeErrorMessage: { textContent: '' },
    window: { __AKARI_PREVIEW_MESSAGES__: undefined },
    showHint: () => {},
  });
  vm.runInContext([
    'let historyUndoStack = []; let historyRedoStack = []; let historyActionDepth = 0; let historyOwnRestoreAt = -Infinity; let historyInitialized = false;',
    extractFunction(appSource, 'formatPreviewSavePrefix'),
    extractFunction(appSource, 'showWriteError'),
    extractFunction(appSource, 'clearWriteError'),
    extractFunction(appSource, 'resolveHistoryShortcut'),
    extractFunction(appSource, 'isTextEditingTarget'),
    extractFunction(appSource, 'resetHistoryStacks'),
    extractFunction(appSource, 'fetchEditHistory'),
    extractFunction(appSource, 'restoreHistoryEntry'),
    extractFunction(appSource, 'performHistoryUndo'),
    extractFunction(appSource, 'performHistoryRedo'),
    extractFunction(appSource, 'handlePreviewHistoryShortcut'),
  ].join('\n'), context);
  return { context, calls, restores };
}

test('Ctrl/Cmd+Z は履歴の復元へつながり、Shift+Ctrl/Cmd+Z でやり直し、連続操作でも往復できる', async () => {
  const h = createHistoryHarness({ entries: ['h2', 'h1'] });
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h2']);

  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h2', 'h1']);

  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), true);
  assert.deepEqual(h.restores, ['h2', 'h1', 'r102']);

  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), true);
  assert.deepEqual(h.restores, ['h2', 'h1', 'r102', 'r101']);

  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h2', 'h1', 'r102', 'r101', 'r104']);
  // もう一段戻る（やり直しで積んだ開始時点の状態）
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h2', 'h1', 'r102', 'r101', 'r104', 'r103']);
  // これ以上戻せないときは何もしない（やり直し側へ誤って進まない）
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.deepEqual(h.restores, ['h2', 'h1', 'r102', 'r101', 'r104', 'r103']);
  assert.equal(h.calls.filter(c => c.url === '/api/edit-history').length, 1, '一覧は最初の 1 回だけ取得する');
  assert.ok(h.calls.filter(c => c.url === '/api/edit-history/restore')
    .every(c => JSON.parse(c.opts.body) && c.opts.method === 'POST'));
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
  const range = { tagName: 'INPUT', type: 'range' };
  let prevented = false;
  const handled = vm.runInContext(
    '(event) => handlePreviewHistoryShortcut(event)',
    h.context,
  )({ code: 'KeyZ', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target: range, preventDefault() { prevented = true; } });
  assert.equal(handled, true);
  assert.equal(prevented, true);
  await Promise.resolve();
  assert.ok(h.calls.some(c => c.url === '/api/edit-history'), '非テキスト input では履歴 API へ進む');
});

test('app.js の keydown は KeyZ を handlePreviewHistoryShortcut へ渡し、入力要素を先に除外する', () => {
  assert.match(appSource, /case 'KeyZ':\s*handlePreviewHistoryShortcut\(e\);\s*break;/u);
  assert.match(appSource, /isTextEditingTarget\(e\.target\)/u);
});
