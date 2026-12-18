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

function createWriteErrorHarness(fetchImpl, messages = undefined) {
  const writeErrorBanner = { hidden: true };
  const writeErrorMessage = { textContent: '' };
  const previewMessage = { hidden: true, title: '', style: {} };
  const previewMessageText = { textContent: '' };
  const windowObj = {
    __AKARI_PREVIEW_MESSAGES__: messages,
    akari: {},
  };

  const context = vm.createContext({
    fetch: fetchImpl,
    apiReadError,
    editSaveErrorMessage,
    editForPut,
    isOutputMode: false,
    api: {
      summary: '/api/summary',
      edit: '/api/edit.json',
    },
    writeErrorBanner,
    writeErrorMessage,
    previewMessage,
    previewMessageText,
    showHint: () => {},
    window: windowObj,
  });

  const code = [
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
  ].join('\n');
  vm.runInContext(code, context);

  return {
    context,
    writeErrorBanner,
    writeErrorMessage,
    previewMessage,
    windowObj,
  };
}

test('動く部品（overlayWriteViaPut）の保存失敗は例外を維持しつつ非遮蔽の通知帯に理由を出し、次の成功で閉じる', async () => {
  let putStatus = 422;
  const h = createWriteErrorHarness(async (url, opts) => {
    if (url === '/api/item-write' && opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (body.itemId === 'missing') {
        return { ok: false, status: 404, json: async () => ({ error: 'アイテムが見つかりません: missing' }) };
      }
      if (body.patch?.html) {
        return { ok: false, status: 422, json: async () => ({ error: '構造の変更は保存できません' }) };
      }
      if (putStatus !== 200) {
        return {
          ok: false,
          status: putStatus,
          json: async () => ({
            error: 'Lint failed',
            findings: [
              { severity: 'warning', message: '参考警告' },
              { severity: 'error', message: 'transform.scale が許容範囲外です' },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  // 1. transform 保存の 422 失敗: 通知帯に error finding が出て、全面カードは閉じたままで reject する
  await assert.rejects(
    () => vm.runInContext("overlayWriteViaPut('edit.json', 'ov-1', { transform: { x: 10, y: 20 } })", h.context),
    /transform\.scale が許容範囲外です/u,
  );
  assert.equal(h.previewMessage.hidden, true, '全面メッセージカードで映像を覆わない');
  assert.equal(h.writeErrorBanner.hidden, false, '非遮蔽の通知帯が表示される');
  assert.match(h.writeErrorMessage.textContent, /transform\.scale が許容範囲外です/u);
  assert.doesNotMatch(h.writeErrorMessage.textContent, /参考警告/u);

  // 2. 次の正常保存で通知帯が閉じる
  putStatus = 200;
  await vm.runInContext("overlayWriteViaPut('edit.json', 'ov-1', { transform: { x: 12, y: 24 } })", h.context);
  assert.equal(h.writeErrorBanner.hidden, true, '正常保存で通知帯が閉じる');

  // 3. 文字編集の 422 失敗も通知帯に表示される
  await assert.rejects(
    () => vm.runInContext(`overlayWriteViaPut('edit.json', 'ov-1', { html: '<div>bad</div>' }, 'sha256:${'0'.repeat(64)}')`, h.context),
    /構造の変更は保存できません/u,
  );
  assert.equal(h.writeErrorBanner.hidden, false);
  assert.match(h.writeErrorMessage.textContent, /構造の変更は保存できません/u);

  // 4. 対象未発見時の文言に技術語「オーバーレイ」を出さず「動く部品」を使う
  await assert.rejects(
    () => vm.runInContext("overlayWriteViaPut('edit.json', 'missing', { transform: { x: 0 } })", h.context),
    /動く部品が見つかりません/u,
  );
  assert.doesNotMatch(h.writeErrorMessage.textContent, /オーバーレイ/u);
});

test('追加映像（layerWriteViaPut）と削除（deleteOverlayViaPut）の失敗も全面カードではなく通知帯に表示する', async () => {
  const h = createWriteErrorHarness(async (url, opts) => {
    if (url === '/api/item-write' && opts?.method === 'POST') {
      const body = JSON.parse(opts.body);
      if (body.delete) {
        return { ok: false, status: 404, json: async () => ({ error: 'アイテムが見つかりません: missing' }) };
      }
      return {
        ok: false,
        status: 422,
        json: async () => ({
          error: 'Lint failed',
          findings: [{ severity: 'error', message: 'クロップ範囲が最小値を下回っています' }],
        }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  }, { couldNotSaveError: 'Could not save' });

  await assert.rejects(
    () => vm.runInContext("layerWriteViaPut('layer-1', { transform: { x: 40, y: 10 } })", h.context),
    /クロップ範囲が最小値を下回っています/u,
  );
  assert.equal(h.previewMessage.hidden, true);
  assert.equal(h.writeErrorBanner.hidden, false);
  assert.match(h.writeErrorMessage.textContent, /クロップ範囲が最小値を下回っています/u);

  // 空エラー時は i18n 注入メッセージ（couldNotSaveError）へフォールバックする
  vm.runInContext("showWriteError('')", h.context);
  assert.equal(h.writeErrorMessage.textContent, 'Could not save');

  await assert.rejects(
    () => vm.runInContext("deleteOverlayViaPut('missing')", h.context),
    /動く部品が見つかりません/u,
  );
  assert.doesNotMatch(h.writeErrorMessage.textContent, /オーバーレイ/u);
});

test('app.js は window.akari.showWriteError を配線し、追加映像のドラッグ/クロップ/パース保存失敗で全面 showMessage を呼ばない', () => {
  assert.match(appSource, /window\.akari\.showWriteError\s*=\s*showWriteError/u);
  const perspectiveFn = extractFunction(appSource, 'commitLayerPerspective');
  assert.doesNotMatch(perspectiveFn, /showMessage\(/u);
  assert.match(perspectiveFn, /showWriteError\(/u);
});
