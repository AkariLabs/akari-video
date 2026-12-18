import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { apiReadError, editSaveErrorMessage } from '../public/preview-format.js';
import { editForPut } from '../public/transition-write-guard.js';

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

test('出力モードではペン・編集のどちらも有効にならず、閲覧専用の状態になる', () => {
  const compute = vm.runInNewContext(`(${extractFunction(appSource, 'computePreviewToolModeState')})`);
  assert.equal(compute('edit', { readOnly: true }).mode, 'none');
  assert.equal(compute('pen', { readOnly: true }).mode, 'none');
  assert.equal(compute('edit', { readOnly: true }).cursor, '');
  assert.equal(compute('pen', { readOnly: true }).penPointerEvents, 'none');
  // 既定（通常モード）は従来どおり
  assert.equal(compute('edit').mode, 'edit');
  assert.equal(compute('pen').mode, 'pen');
});

test('出力モードの初期化で編集・ペンボタンを閉じ、保存関数は fetch 前に拒否する', async () => {
  const branch = appSource.match(/document\.title = 'AKARI Video Preview \(出力\)';([\s\S]*?)\} else \{/u)?.[1] ?? '';
  assert.match(branch, /editToggle\.hidden\s*=\s*true/u);
  assert.match(branch, /penToggle\.hidden\s*=\s*true/u);
  assert.match(branch, /reviewRecordBtn\.hidden\s*=\s*true/u);

  let fetchCalls = 0;
  const writeErrorBanner = { hidden: true };
  const writeErrorMessage = { textContent: '' };
  const context = vm.createContext({
    fetch: async () => { fetchCalls += 1; throw new Error('出力モードで fetch してはいけない'); },
    apiReadError,
    editSaveErrorMessage,
    editForPut,
    isOutputMode: true,
    api: { summary: '/api/summary', edit: '/api/edit.json' },
    writeErrorBanner,
    writeErrorMessage,
    window: { __AKARI_PREVIEW_MESSAGES__: undefined, akari: {} },
    showHint: () => {},
  });
  vm.runInContext([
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

  for (const call of [
    "overlayWriteViaPut('edit.json', 'ov-1', { transform: { x: 1, y: 2 } })",
    "overlayWriteBatchViaApi([{ overlayId: 'ov-1', patch: { transform: { x: 1, y: 2 } } }, { overlayId: 'ov-2', patch: { transform: { x: 1, y: 2 } } }])",
    "layerWriteViaPut('layer-1', { transform: { x: 1, y: 2 } })",
    "deleteOverlayViaPut('ov-1')",
  ]) {
    await assert.rejects(() => vm.runInContext(call, context), /閲覧専用/u);
    assert.equal(fetchCalls, 0);
    assert.equal(writeErrorBanner.hidden, false);
    assert.match(writeErrorMessage.textContent, /閲覧専用/u);
  }
});

test('出力モードではカット編集の保存経路も閉じている', () => {
  const guard = "if (isOutputMode) { showWriteError('出力プレビューは閲覧専用です'); return; }";
  assert.ok(extractFunction(appSource, 'addCutAt').includes(guard));
  assert.ok(extractFunction(appSource, 'moveCut').includes(guard));
  assert.ok(extractFunction(appSource, 'deleteCut').includes(guard));
});
