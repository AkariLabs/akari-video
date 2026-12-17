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

function extractConst(source, name) {
  const match = source.match(new RegExp(`^const ${name} = [^\\n]*;$`, 'mu'));
  assert.ok(match, `${name} が public/app.js に見つからない`);
  return match[0];
}

function createHistoryHarness({ entries = [], isOutputMode = false, editMode = true, failRestore = () => false, saveResponse } = {}) {
  const calls = [];
  const restores = [];
  const hints = [];
  let serial = 100;
  const context = vm.createContext({
    fetch: async (url, opts = {}) => {
      calls.push({ url, opts });
      if (url === '/api/edit-history') {
        return { ok: true, status: 200, json: async () => ({ entries: entries.map(id => ({ id, name: id })) }) };
      }
      if (url === '/api/edit-history/restore') {
        const id = JSON.parse(opts.body).id;
        if (failRestore(id)) {
          return { ok: false, status: 422, headers: { get: () => 'application/json' }, json: async () => ({ error: '復元できません' }), text: async () => '{"error":"復元できません"}' };
        }
        restores.push(id);
        serial += 1;
        return { ok: true, status: 200, json: async () => ({ ok: true, restored: { id }, snapshot: { id: `r${serial}` } }) };
      }
      if (url === '/api/item-write' || url === '/api/caption-write') {
        const body = saveResponse?.(JSON.parse(opts.body)) ?? { ok: true, changed: true, snapshot: { id: `s${++serial}` }, history: 'recorded' };
        const response = { ok: true, status: 200, json: async () => body };
        response.clone = () => response;
        return response;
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
    showHint: (text) => { hints.push(text); },
  });
  vm.runInContext([
    'let historyUndoStack = []; let historyRedoStack = []; let historyInitialized = false;',
    'const historyOwnOps = new Set(); let historyOpSerial = 0; let historyBusy = false;',
    extractConst(appSource, 'HISTORY_UNTRACKED_HINT'),
    extractConst(appSource, 'HISTORY_PARTIAL_HINT'),
    extractConst(appSource, 'HISTORY_FAILED_HINT'),
    extractConst(appSource, 'HISTORY_UNDO_HINT'),
    extractConst(appSource, 'HISTORY_REDO_HINT'),
    extractFunction(appSource, 'canModifyPreviewItems'),
    extractFunction(appSource, 'newHistoryOpId'),
    extractFunction(appSource, 'isOwnHistoryBroadcast'),
    extractFunction(appSource, 'noteHistoryBroadcast'),
    extractFunction(appSource, 'recordHistorySave'),
    extractFunction(appSource, 'withHistoryOp'),
    extractFunction(appSource, 'recordHistoryResponse'),
    extractFunction(appSource, 'historyTrackedFetch'),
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
  return { context, calls, restores, hints };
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

test('保存の応答を基準に積み、新しい保存でやり直し側を捨てる（自分の通知では捨てず、ほかの通知では捨てる）', async () => {
  const h = createHistoryHarness({ entries: ['h1'] });
  const save = () => vm.runInContext(`historyTrackedFetch('/api/item-write', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })`, h.context);
  // 最初の 1 手は一覧の先頭から
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h1']);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['r101']);
  // 新しい保存: やり直し側を捨て、応答のスナップショットを積む
  await save();
  const sent = h.calls.at(-1).opts.headers['x-akari-op-id'];
  assert.match(sent, /^op-[A-Za-z0-9_-]+$/u, '書き込みに操作 ID を付ける');
  assert.deepEqual(stackOf(h, 'historyRedoStack'), []);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s102']);
  // 自分の通知ではスタックを捨てない
  vm.runInContext(`noteHistoryBroadcast({ type: 'reload', opId: ${JSON.stringify(sent)} })`, h.context);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s102']);
  // やり直しは何もしない
  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), false);
  // 戻すと保存の応答の世代へ
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h1', 's102']);
  // ほかのタブ・外部の変更の通知（操作 ID なし・知らない ID）はスタックを捨てる
  vm.runInContext(`noteHistoryBroadcast({ type: 'captions-reload', opId: 'op-other-tab' })`, h.context);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), []);
  assert.equal(vm.runInContext('historyInitialized', h.context), false);
});

test('復元に失敗しても取り出した世代を失わない', async () => {
  let fail = true;
  const h = createHistoryHarness({ entries: ['h2', 'h1'], failRestore: () => fail });
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['h1', 'h2'], '先頭の h2 を戻しておく');
  fail = false;
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  assert.deepEqual(h.restores, ['h2']);
  fail = true;
  assert.equal(await vm.runInContext('performHistoryRedo()', h.context), false);
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['r101'], 'やり直しの世代も失わない');
});

test('断片 HTML だけの保存は積まずに案内し、退避に失敗した保存は履歴の端にする', async () => {
  let next = { ok: true, changed: true, snapshot: null, history: 'untracked' };
  const h = createHistoryHarness({ entries: ['h1'], saveResponse: () => next });
  const save = () => vm.runInContext(`historyTrackedFetch('/api/item-write', { method: 'POST', headers: {}, body: '{}' })`, h.context);
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), true);
  await save();
  assert.deepEqual(stackOf(h, 'historyUndoStack'), []);
  assert.equal(vm.runInContext('historyInitialized', h.context), true);
  assert.match(h.hints.at(-1), /元に戻す/u);
  next = { ok: true, changed: true, snapshot: { id: 's-partial' }, history: 'partial' };
  await save();
  assert.deepEqual(stackOf(h, 'historyUndoStack'), ['s-partial']);
  next = { ok: true, changed: true, snapshot: null, history: 'failed' };
  await save();
  assert.deepEqual(stackOf(h, 'historyUndoStack'), [], '退避できなかった保存より前へ戻さない');
  assert.equal(await vm.runInContext('performHistoryUndo()', h.context), false);
  assert.equal(h.calls.filter(c => c.url === '/api/edit-history').length, 1, '一覧から取り直して保存を巻き戻さない');
  // 変更なしの応答は何も変えない
  next = { ok: true, changed: false };
  vm.runInContext(`historyRedoStack = ['keep']`, h.context);
  await save();
  assert.deepEqual(stackOf(h, 'historyRedoStack'), ['keep']);
});
