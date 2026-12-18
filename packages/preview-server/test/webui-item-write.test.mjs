import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { apiReadError, editSaveErrorMessage } from '../public/preview-format.js';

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

function createHarness({ reject = false } = {}) {
  const calls = [];
  const writeErrorBanner = { hidden: true };
  const writeErrorMessage = { textContent: '' };
  const previewMessage = { hidden: true, title: '', style: {} };
  const previewMessageText = { textContent: '' };
  const windowObj = { __AKARI_PREVIEW_MESSAGES__: undefined, akari: {} };
  const context = vm.createContext({
    fetch: async (url, opts = {}) => {
      calls.push({
        url,
        method: opts.method || 'GET',
        body: opts.body ? JSON.parse(opts.body) : undefined,
        headers: opts.headers,
      });
      if (reject) {
        return {
          ok: false,
          status: 422,
          json: async () => ({
            error: 'Lint failed',
            findings: [{ severity: 'error', message: '保存できない変更です' }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
    apiReadError,
    editSaveErrorMessage,
    isOutputMode: false,
    outputTime: 2.5,
    writeErrorBanner,
    writeErrorMessage,
    previewMessage,
    previewMessageText,
    showHint: () => {},
    window: windowObj,
  });
  vm.runInContext([
    extractFunction(appSource, 'showMessage'),
    extractFunction(appSource, 'formatPreviewSavePrefix'),
    extractFunction(appSource, 'showWriteError'),
    extractFunction(appSource, 'clearWriteError'),
    extractFunction(appSource, 'assertPreviewWritable'),
    extractFunction(appSource, 'currentItemWritePlayhead'),
    // 保存の応答を編集履歴へ積む部分（操作 ID の付与と応答の記録）
    'let historyUndoStack = []; let historyRedoStack = []; let historyHashes = null; let historyEpoch = 0; let historyTail = Promise.resolve(); const historyOwnOps = new Set(); let historyOpSerial = 0;',
    ...['HISTORY_UNTRACKED_HINT', 'HISTORY_PARTIAL_HINT', 'HISTORY_FAILED_HINT']
      .map(name => appSource.match(new RegExp(`^const ${name} = [^\\n]*;$`, 'mu'))[0]),
    extractFunction(appSource, 'newHistoryOpId'),
    extractFunction(appSource, 'recordHistorySave'),
    extractFunction(appSource, 'withHistoryOp'),
    extractFunction(appSource, 'resetHistoryStacks'),
    extractFunction(appSource, 'validHistoryHashes'),
    extractFunction(appSource, 'snapshotMatchesHashes'),
    extractFunction(appSource, 'recordHistoryResponse'),
    extractFunction(appSource, 'queueHistoryOperation'),
    extractFunction(appSource, 'verifyWriteConflict'),
    extractFunction(appSource, 'historyWriteFetch'),
    extractFunction(appSource, 'historyTrackedFetch'),
    extractFunction(appSource, 'postItemWrite'),
    extractFunction(appSource, 'translateItemWriteError'),
    extractFunction(appSource, 'overlayWriteViaPut'),
    extractFunction(appSource, 'overlayWriteBatchViaApi'),
    // ロック中の追加映像を書き込まない検査（選択データのグループの親子をたどる）
    'let selectionData = { overlays: [], tree: [], lockedIds: [] };',
    extractFunction(appSource, 'isLockedPreviewId'),
    extractFunction(appSource, 'layerWriteViaPut'),
    extractFunction(appSource, 'deleteOverlayViaPut'),
  ].join('\n'), context);
  return { context, calls, writeErrorBanner, writeErrorMessage, windowObj };
}

test('動く部品の移動・params・text・html・位置リセットはすべて項目 API を通る', async () => {
  const h = createHarness();
  for (const patch of [
    { transform: { x: 10, y: 20 } },
    { params: { label: 'after' } },
    { text: '新しい本文' },
    { html: '<div class="x">変更後</div>' },
    { transform: null },
  ]) {
    await vm.runInContext(
      `overlayWriteViaPut('edit.json', 'ov-1', ${JSON.stringify(patch)}, ${JSON.stringify(patch.html ? `sha256:${'0'.repeat(64)}` : undefined)})`,
      h.context,
    );
  }
  assert.equal(h.calls.length, 5);
  assert.match(h.calls[3].headers['x-akari-expected-fragment-hash'], /^sha256:[a-f0-9]{64}$/u);
  for (const call of h.calls) {
    assert.equal(call.url, '/api/item-write');
    assert.equal(call.method, 'POST');
    assert.equal(call.body.kind, 'overlay');
    assert.equal(call.body.itemId, 'ov-1');
    assert.equal(call.body.playheadSeconds, 2.5);
  }
  assert.deepEqual(h.calls.map((call) => call.body.patch), [
    { transform: { x: 10, y: 20 } },
    { params: { label: 'after' } },
    { text: '新しい本文' },
    { html: '<div class="x">変更後</div>' },
    { transform: null },
  ]);
  assert.equal(h.calls.some((call) => call.url === '/api/summary' || call.url === '/api/overlay-html'
    || call.url === '/api/edit.json'), false);
  assert.equal(h.windowObj.akari.engine, undefined);
  assert.match(appSource,
    /window\.akari\.engine = \{\s*overlayWrite: overlayWriteViaPut, overlayWriteBatch: overlayWriteBatchViaApi, queueWrite: queueHistoryOperation,\s*\}/u);
});

test('複数選択の一括書き込みは 1 回の batch API で送る', async () => {
  const h = createHarness();
  await vm.runInContext(`overlayWriteBatchViaApi([
    { overlayId: 'ov-1', patch: { transform: { x: 10, y: 20 } } },
    { overlayId: 'ov-2', patch: { transform: { scale: 1.5 } } },
  ])`, h.context);
  assert.equal(h.calls.length, 1);
  const [call] = h.calls;
  assert.equal(call.url, '/api/item-write-batch');
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.body, {
    writes: [
      { kind: 'overlay', itemId: 'ov-1', patch: { transform: { x: 10, y: 20 } }, playheadSeconds: 2.5 },
      { kind: 'overlay', itemId: 'ov-2', patch: { transform: { scale: 1.5 } }, playheadSeconds: 2.5 },
    ],
  });
  assert.equal(call.url.endsWith('/api/edit.json'), false);
  assert.equal(h.writeErrorBanner.hidden, true);
});

test('追加映像の移動・クロップ・パースと削除も項目 API を通る', async () => {
  const h = createHarness();
  await vm.runInContext(`layerWriteViaPut('layer-1', { transform: { x: 4, y: 5 } })`, h.context);
  await vm.runInContext(`layerWriteViaPut('layer-1', { crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.6 } })`, h.context);
  await vm.runInContext(`layerWriteViaPut('layer-1', { perspective: null })`, h.context);
  await vm.runInContext(`deleteOverlayViaPut('ov-1')`, h.context);
  assert.deepEqual(h.calls.map((call) => [call.url, call.method, call.body.kind, call.body.itemId,
    Boolean(call.body.delete)]), [
    ['/api/item-write', 'POST', 'layer', 'layer-1', false],
    ['/api/item-write', 'POST', 'layer', 'layer-1', false],
    ['/api/item-write', 'POST', 'layer', 'layer-1', false],
    ['/api/item-write', 'POST', 'overlay', 'ov-1', true],
  ]);
  assert.deepEqual(h.calls[2].body.patch, { perspective: null });
  assert.equal(h.calls.some((call) => call.url === '/api/summary' || call.url === '/api/edit.json'), false);
});

test('項目 API の保存失敗は通知帯に出て reject し、既存のカット編集は全体 PUT のまま', async () => {
  const h = createHarness({ reject: true });
  await assert.rejects(
    () => vm.runInContext("overlayWriteViaPut('edit.json', 'ov-1', { transform: { x: 1 } })", h.context),
    /保存できない変更です/u,
  );
  assert.equal(h.writeErrorBanner.hidden, false);
  assert.match(h.writeErrorMessage.textContent, /保存できない変更です/u);
  await assert.rejects(
    () => vm.runInContext("overlayWriteBatchViaApi([{ overlayId: 'ov-1', patch: { transform: { x: 1 } } }])", h.context),
    /保存できない変更です/u,
  );
  assert.match(extractFunction(appSource, 'putPreviewProjection'), /historyTrackedFetch\('\/api\/edit\.json',/u);
  for (const name of ['addCutAt', 'moveCut', 'deleteCut']) {
    assert.match(extractFunction(appSource, name), /putPreviewProjection\(/u, `${name} は全体 PUT を残す`);
  }
});
