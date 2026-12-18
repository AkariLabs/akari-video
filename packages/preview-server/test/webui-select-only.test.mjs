import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { fmtRange } from '../public/preview-format.js';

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

test('編集 OFF でも選択中の動く部品・追加映像の情報文字列を返し、未選択なら null を返す', () => {
  const compute = vm.runInNewContext(
    `(${extractFunction(appSource, 'computeSelectionHintText')})`,
    { fmtRange },
  );
  // 編集 OFF・未選択: 何も出さない
  assert.equal(compute({ editMode: false, overlayId: null, overlay: null, layerId: null, layer: null, totalDuration: 30 }), null);
  // 編集 OFF・動く部品を選択中: 対象の情報（ID・時間帯）を出し、誤解を招く編集キー案内ではなく編集ボタン案内を出す
  const offOverlay = compute({
    editMode: false,
    overlayId: 'ov-title',
    overlay: { id: 'ov-title', start: 2, duration: 5 },
    layerId: null,
    layer: null,
    totalDuration: 30,
  });
  assert.match(offOverlay, /選択中: ov-title/);
  assert.match(offOverlay, /0:02\.0〜0:07\.0/);
  assert.doesNotMatch(offOverlay, /Delete キーで削除/);

  // 編集 OFF・追加映像を選択中: 追加映像の情報を出す
  const offLayer = compute({
    editMode: false,
    overlayId: null,
    overlay: null,
    layerId: 'l-broll',
    layer: { id: 'l-broll', t: 1.5, duration: 4 },
    totalDuration: 30,
  });
  assert.match(offLayer, /選択中: l-broll/);
  assert.match(offLayer, /0:01\.5〜0:05\.5/);
});

test('起動直後（編集 OFF）は interaction を readOnly:true で有効化し、0 / Delete キーや追加映像ドラッグの書き込みを止める', async () => {
  const interactionCalls = [];
  let putCalls = 0;
  const editHint = { hidden: true, textContent: '', style: { opacity: '0' } };
  const context = vm.createContext({
    // カット情報のポップアップと FX の操作は編集の切り替えに追従する（ここでは閉じた状態）
    cutInfoPopup: { hidden: true },
    cutFx: { update() {} },
    fmtRange,
    clearTimeout,
    setTimeout: () => 1,
    isOutputMode: false,
    editMode: false,
    penActive: false,
    editHintTimer: 0,
    lastSelectionShown: null,
    selectedLayerId: null,
    cropModeActive: false,
    perspectivePanelOpen: false,
    summary: { overlays: [{ id: 'ov-1', start: 0, duration: 5 }], layers: [] },
    totalDuration: 20,
    editToggle: { setAttribute() {} },
    penToggle: { setAttribute() {} },
    penCanvas: { style: {} },
    zoomLayer: { style: {} },
    stage: { style: {}, querySelectorAll: () => [] },
    penCurrentStroke: null,
    penFadingStrokes: [],
    spawnPendingPenSparkles: () => {},
    ensurePenLoop: () => {},
    setCropMode: () => {},
    setPerspectivePanelOpen: () => {},
    setLayerSelected: () => {},
    updateLayerSelectBox: () => {},
    overlayWriteViaPut: async () => { putCalls += 1; },
    deleteOverlayViaPut: async () => { putCalls += 1; },
    window: {
      akari: {
        interaction: {
          setEnabled: (...args) => interactionCalls.push(args),
          clearSelection: () => {},
          applyOverlayHitPolicy: () => {},
          syncOverlayHitRegion: () => {},
        },
      },
    },
    document: {
      body: { style: {} },
      getElementById: id => (id === 'edit-hint' ? editHint : null),
      querySelector: sel => (sel === '[data-akari-interaction-selected]' ? { dataset: { overlayId: 'ov-1' } } : null),
    },
  });

  vm.runInContext([
    extractFunction(appSource, 'computePreviewToolModeState'),
    extractFunction(appSource, 'computeSelectionHintText'),
    extractFunction(appSource, 'penEnable'),
    extractFunction(appSource, 'showHint'),
    extractFunction(appSource, 'updateSelectionHint'),
    extractFunction(appSource, 'applyToolMode'),
    extractFunction(appSource, 'setEditMode'),
    extractFunction(appSource, 'canModifyPreviewItems'),
    'let selectionData = { overlays: [], tree: [], lockedIds: [] };',
    extractFunction(appSource, 'isLockedPreviewId'),
    extractFunction(appSource, 'resetSelectedOverlayTransform'),
    extractFunction(appSource, 'deleteSelectedOverlay'),
  ].join('\n'), context);

  vm.runInContext('setEditMode(false)', context);
  // 編集 OFF では setEnabled(true, { readOnly: true }) が呼ばれ、選択そのものは閉じない
  assert.equal(interactionCalls.length, 1);
  assert.equal(interactionCalls[0][0], true);
  assert.equal(interactionCalls[0][1]?.readOnly, true);

  // 編集 OFF で選択されている状態で 0 / Delete を呼んでも書き込まない
  await vm.runInContext('resetSelectedOverlayTransform()', context);
  await vm.runInContext('deleteSelectedOverlay()', context);
  assert.equal(putCalls, 0);

  // 追加映像のドラッグ経路も canModifyPreviewItems() で保護されていること
  assert.match(appSource, /setLayerSelected\(el\.dataset\.layerId\);\s*if \(!canModifyPreviewItems\(\)\) return;/u);
});
