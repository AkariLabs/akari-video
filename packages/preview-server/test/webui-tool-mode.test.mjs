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

function createToolModeHarness({ overlays = [], layers = [], totalDuration = 30, isOutputMode = false } = {}) {
  const makeButton = () => ({
    attrs: { 'aria-pressed': 'false' },
    listeners: {},
    hidden: false,
    disabled: false,
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { this.listeners.click?.(); },
  });
  const editToggle = makeButton();
  const penToggle = makeButton();
  const editHint = { hidden: true, textContent: '', style: { opacity: '0' } };
  const stage = {
    style: { pointerEvents: 'none' },
    querySelectorAll: () => [],
  };
  const zoomLayer = { style: { cursor: '' } };
  const penCanvas = { style: { pointerEvents: 'none' } };
  let selectedOverlayEl = null;
  const interactionCalls = [];
  const interaction = {
    setEnabled: (...args) => interactionCalls.push(['setEnabled', ...args]),
    clearSelection: () => {
      interactionCalls.push(['clearSelection']);
      selectedOverlayEl = null;
    },
    applyOverlayHitPolicy: el => interactionCalls.push(['applyOverlayHitPolicy', el]),
    syncOverlayHitRegion: el => interactionCalls.push(['syncOverlayHitRegion', el]),
  };
  const context = vm.createContext({
    // カット情報のポップアップと FX の操作は編集の切り替えに追従する（ここでは閉じた状態）
    cutInfoPopup: { hidden: true },
    cutFx: { update() {} },
    fmtRange,
    clearTimeout,
    setTimeout: () => 1,
    performance: { now: () => 100 },
    isOutputMode,
    summary: { overlays, layers },
    totalDuration,
    selectedLayerId: null,
    cropModeActive: false,
    perspectivePanelOpen: false,
    setCropMode: () => {},
    setPerspectivePanelOpen: () => {},
    setLayerSelected: () => {},
    updateLayerSelectBox: () => {},
    editToggle,
    penToggle,
    stage,
    zoomLayer,
    penCanvas,
    penCurrentStroke: null,
    penFadingStrokes: [],
    spawnPendingPenSparkles: () => {},
    ensurePenLoop: () => {},
    window: { akari: { interaction } },
    document: {
      body: { style: { cursor: '' } },
      getElementById: id => (id === 'edit-hint' ? editHint : id === 'pen-toggle' ? penToggle : null),
      querySelector: sel => (sel === '[data-akari-interaction-selected]' ? selectedOverlayEl : null),
      addEventListener: () => {},
    },
  });

  const code = [
    'let editMode = false; let penActive = false; let editHintTimer = 0; let lastSelectionShown = null;',
    extractFunction(appSource, 'canModifyPreviewItems'),
    extractFunction(appSource, 'computePreviewToolModeState'),
    extractFunction(appSource, 'computeSelectionHintText'),
    extractFunction(appSource, 'penEnable'),
    extractFunction(appSource, 'showHint'),
    extractFunction(appSource, 'isLockedPreviewId'),
    extractFunction(appSource, 'updateSelectionHint'),
    extractFunction(appSource, 'applyToolMode'),
    extractFunction(appSource, 'setEditMode'),
    "penToggle.addEventListener('click', () => { applyToolMode(penActive ? 'none' : 'pen'); });",
    "editToggle.addEventListener('click', () => { applyToolMode(editMode ? 'none' : 'edit'); });",
  ].join('\n');
  vm.runInContext(code, context);
  return {
    context,
    editToggle,
    penToggle,
    editHint,
    stage,
    zoomLayer,
    penCanvas,
    interactionCalls,
    setSelectedOverlayId(id) {
      selectedOverlayEl = id ? { dataset: { overlayId: id } } : null;
    },
  };
}

test('computePreviewToolModeState はペン・編集の排他状態とカーソルを一意に決める', () => {
  const rawFn = vm.runInNewContext(`(${extractFunction(appSource, 'computePreviewToolModeState')})`);
  const fn = (...args) => ({ ...rawFn(...args) });
  assert.deepEqual(fn('none'), {
    mode: 'none', editMode: false, penActive: false,
    editPressed: 'false', penPressed: 'false', cursor: '', penPointerEvents: 'none',
  });
  assert.deepEqual(fn('pen'), {
    mode: 'pen', editMode: false, penActive: true,
    editPressed: 'false', penPressed: 'true', cursor: 'crosshair', penPointerEvents: 'auto',
  });
  assert.deepEqual(fn('edit'), {
    mode: 'edit', editMode: true, penActive: false,
    editPressed: 'true', penPressed: 'false', cursor: '', penPointerEvents: 'none',
  });
  assert.equal(fn('edit', { readOnly: true }).mode, 'none');
});

test('初回編集 ON で案内が表示され、ペン → 編集の切替で aria-pressed と crosshair が残らない', () => {
  const h = createToolModeHarness();
  vm.runInContext('setEditMode(false)', h.context);
  assert.equal(h.editHint.hidden, true);

  // 初回に編集を ON にした瞬間、案内が出る
  h.editToggle.click();
  assert.equal(h.editToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(h.penToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(h.editHint.hidden, false);
  assert.equal(h.editHint.textContent, '編集モード: 素材をクリックで選択');

  // 編集 → ペンへ切り替え: 編集ボタンと案内が閉じ、crosshair になる
  h.penToggle.click();
  assert.equal(h.penToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(h.editToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(h.zoomLayer.style.cursor, 'crosshair');
  assert.equal(h.context.document.body.style.cursor, 'crosshair');
  assert.equal(h.editHint.hidden, true);

  // ペン → 編集へ切り替え: ペンの aria-pressed と crosshair が両方解除され、再び案内が出る
  h.editToggle.click();
  assert.equal(h.penToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(h.editToggle.getAttribute('aria-pressed'), 'true');
  assert.equal(h.zoomLayer.style.cursor, '');
  assert.equal(h.context.document.body.style.cursor, '');
  assert.equal(h.penCanvas.style.pointerEvents, 'none');
  assert.equal(h.editHint.hidden, false);
  assert.equal(h.editHint.textContent, '編集モード: 素材をクリックで選択');

  // ペン ON → ペン OFF 単体でも zoomLayer の crosshair が残らない
  h.penToggle.click();
  assert.equal(h.zoomLayer.style.cursor, 'crosshair');
  h.penToggle.click();
  assert.equal(h.penToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(h.zoomLayer.style.cursor, '');
  assert.equal(h.context.document.body.style.cursor, '');
});

test('app.js の penToggle / editToggle は 1 か所の applyToolMode 経由で状態を更新する', () => {
  assert.match(appSource, /penToggle\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*applyToolMode\(/u);
  assert.match(appSource, /editToggle\.addEventListener\('click',\s*\(\)\s*=>\s*\{\s*applyToolMode\(/u);
});
