import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import esbuild from 'esbuild';
import { buildTimelineMap, outputToSource } from '../../edit-store/lib/timeline-map.js';
import { setLanguage } from '../../i18n/index.mjs';
import { createAnnotationController } from '../public/annotation-ui.js';
import {
  annotationFrameAt,
  annotationOutputRange,
  annotationOutputTime,
  annotationRenderItems,
  buildAnnotationRequest,
  composeBatchAnnotationHandoff,
  composePreviewAnnotationPacket,
  composeSingleAnnotationHandoff,
  createAnnotationTranslator,
  normalizePenPoints,
  normalizeReviewPoint,
} from '../public/annotations.js';
import { fmtRange } from '../public/preview-format.js';
import { validatePreviewAnnotationRequest } from '../src/annotations.mjs';
import { annotationCatalog } from '../src/preview-index.mjs';

const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const appHandoffFlowPath = fileURLToPath(new URL(
  '../../../apps/shell/extensions/akari-annotations/src/common/annotation-handoff-flow.ts',
  import.meta.url,
));
const appBatchHandoffPath = fileURLToPath(new URL(
  '../../../apps/shell/extensions/akari-annotations/src/common/batch-annotation-handoff.ts',
  import.meta.url,
));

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

let appHandoffModulePromise;
async function loadAppHandoffModule() {
  if (!appHandoffModulePromise) {
    appHandoffModulePromise = (async () => {
      const built = await esbuild.build({
        stdin: {
          contents: `export { composeSingleAnnotationHandoff } from ${JSON.stringify(appHandoffFlowPath)};\n`
            + `export { composeBatchAnnotationHandoff } from ${JSON.stringify(appBatchHandoffPath)};\n`,
          resolveDir: path.dirname(appHandoffFlowPath),
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        external: ['@akari-video/i18n'],
        write: false,
      });
      const i18nUrl = new URL('../../i18n/index.mjs', import.meta.url).href;
      const code = built.outputFiles[0].text.replaceAll('@akari-video/i18n', i18nUrl);
      return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
    })();
  }
  return appHandoffModulePromise;
}

function makeElement(tagName = 'DIV') {
  const listeners = new Map();
  const attrs = new Map();
  return {
    tagName,
    hidden: false,
    disabled: false,
    readOnly: false,
    value: '',
    placeholder: '',
    textContent: '',
    innerHTML: '',
    style: {},
    focused: false,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    click(extra = {}) {
      this.dispatch('click', {
        target: extra.target ?? this,
        preventDefault() {},
        stopPropagation() {},
        ...extra,
      });
    },
    focus() {
      this.focused = true;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    closest() {
      return null;
    },
  };
}

function makeTargetWithClosest(attrMap) {
  return {
    getAttribute(k) {
      return attrMap[k] ?? null;
    },
    closest(selector) {
      const m = /^\[([a-z0-9-]+)\]$/i.exec(selector);
      if (m && Object.prototype.hasOwnProperty.call(attrMap, m[1])) return this;
      return null;
    },
  };
}

function createControllerHarness({
  segments = [
    { index: 0, isGap: false, src: 's1', inSec: 10, outSec: 16, speed: 2, outStart: 0, outEnd: 3 },
    { index: -1, isGap: true, outStart: 3, outEnd: 4 },
    { index: 1, isGap: false, src: 's2', inSec: 2, outSec: 8, speed: 1, outStart: 4, outEnd: 10 },
  ],
  initialAnnotations = [],
  isOutputMode = false,
  language = 'ja',
} = {}) {
  const catalog = annotationCatalog(language);
  const t = createAnnotationTranslator(catalog, language);
  const elements = {
    note: Object.assign(makeElement('DIV'), { hidden: true }),
    noteMeta: makeElement('SPAN'),
    memo: makeElement('TEXTAREA'),
    confirmButton: makeElement('BUTTON'),
    cancelButton: makeElement('BUTTON'),
    list: makeElement('DIV'),
    listEmpty: Object.assign(makeElement('DIV'), { hidden: true }),
    openCopyButton: Object.assign(makeElement('BUTTON'), { disabled: true }),
    rangeControls: Object.assign(makeElement('SPAN'), { hidden: true }),
    rangeStartButton: makeElement('BUTTON'),
    rangeEndButton: makeElement('BUTTON'),
    rangeHint: makeElement('SPAN'),
    hint: Object.assign(makeElement('SPAN'), { hidden: true }),
    marks: makeElement('G'),
    badges: makeElement('DIV'),
    seekMarks: makeElement('DIV'),
  };

  let outputTime = 1;
  let pausedCount = 0;
  let selectionClearedCount = 0;
  let currentToolMode = 'none';
  const errors = [];
  const hints = [];
  const clipboardWrites = [];
  const apiCalls = [];
  let stored = structuredClone(initialAnnotations);
  let nextNum = stored.length + 1;

  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    apiCalls.push({ method, url, body });
    if (method === 'GET' && url === '/api/annotations') {
      return { ok: true, status: 200, json: async () => ({ annotations: structuredClone(stored) }) };
    }
    if (method === 'POST' && url === '/api/annotations') {
      const fields = validatePreviewAnnotationRequest(body);
      const created = {
        id: `a-${String(nextNum++).padStart(4, '0')}`,
        createdAt: '2026-12-18T00:00:00.000Z',
        ...fields,
      };
      stored.push(created);
      return { ok: true, status: 200, json: async () => ({ ok: true, id: created.id, annotation: structuredClone(created) }) };
    }
    const patchMatch = /^\/api\/annotations\/([^/]+)$/.exec(url);
    if (patchMatch && method === 'PATCH') {
      const id = decodeURIComponent(patchMatch[1]);
      const idx = stored.findIndex(item => item.id === id);
      if (idx < 0) return { ok: false, status: 404, json: async () => ({ error: 'not found' }) };
      stored[idx] = {
        ...stored[idx],
        ...(body.text !== undefined ? { text: body.text } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      };
      return { ok: true, status: 200, json: async () => ({ ok: true, annotation: structuredClone(stored[idx]), changed: true }) };
    }
    if (patchMatch && method === 'DELETE') {
      const id = decodeURIComponent(patchMatch[1]);
      stored = stored.filter(item => item.id !== id);
      return { ok: true, status: 200, json: async () => ({ ok: true, deleted: true }) };
    }
    return { ok: false, status: 500, json: async () => ({ error: 'unexpected route' }) };
  };

  const controller = createAnnotationController({
    elements,
    isOutputMode,
    fetchImpl,
    t,
    isTextEditingTarget: target => target?.tagName === 'TEXTAREA' || target?.tagName === 'INPUT',
    showWriteError: err => errors.push(err.message),
    clearWriteError: () => {},
    showHint: msg => hints.push(msg),
    getSegments: () => segments,
    getOutputTime: () => outputTime,
    getDuration: () => 10,
    getSource: () => 'edit.json',
    getSourceLabel: () => t('preview.chatReview.ui.editingPreviewLabel'),
    seekTo: nextTime => { outputTime = nextTime; },
    pause: () => { pausedCount += 1; },
    onSelectAnnotation: () => { selectionClearedCount += 1; },
    requestToolMode: mode => {
      currentToolMode = mode;
      controller.setToolMode(mode === 'pen' || mode === 'pin' || mode === 'range' ? mode : null);
    },
    writeClipboard: async text => { clipboardWrites.push(text); },
  });
  controller.init();

  return {
    controller,
    elements,
    t,
    errors,
    hints,
    clipboardWrites,
    apiCalls,
    getStored: () => stored,
    getOutputTime: () => outputTime,
    setOutputTime: next => { outputTime = next; },
    getPausedCount: () => pausedCount,
    getSelectionClearedCount: () => selectionClearedCount,
    getToolMode: () => currentToolMode,
  };
}

test('座標 → 注釈データ（時刻・素材・対象）の組み立てと edit-store timeline-map との写像一致', () => {
  const cuts = [
    { src: 's1', in: 10, out: 16, speed: 2 },
    { src: 's2', in: 2, out: 8, speed: 1, at: 4 },
  ];
  const timeline = buildTimelineMap(cuts, { fps: 30 });
  const webSegments = timeline.segments.map(seg => seg.kind === 'gap'
    ? { index: -1, isGap: true, outStart: seg.outStart, outEnd: seg.outEnd }
    : {
        index: seg.cutIndex,
        isGap: false,
        src: seg.src,
        inSec: seg.in,
        outSec: seg.out,
        speed: seg.speed,
        outStart: seg.outStart,
        outEnd: seg.outEnd,
      });

  // Cut 0 (speed 2): output 1.25s → source 12.5s (s1, cutIndex 0)
  const frame0 = annotationFrameAt(webSegments, 1.25);
  const kernel0 = outputToSource(timeline.segments, 1.25);
  assert.equal(frame0.sourceT, 12.5);
  assert.equal(frame0.sourceT, kernel0.sourceT);
  assert.equal(frame0.cutIndex, 0);
  assert.equal(frame0.src, 's1');

  // Gap (3..4s): sourceT is null
  const gapFrame = annotationFrameAt(webSegments, 3.5);
  assert.equal(gapFrame.sourceT, null);
  assert.equal(gapFrame.cutIndex, null);

  // Cut 1 (s2, at 4..10s): output 6.5s → source 4.5s (s2, cutIndex 1)
  const frame1 = annotationFrameAt(webSegments, 6.5);
  const kernel1 = outputToSource(timeline.segments, 6.5);
  assert.equal(frame1.sourceT, 4.5);
  assert.equal(frame1.sourceT, kernel1.sourceT);
  assert.equal(frame1.cutIndex, 1);
  assert.equal(frame1.src, 's2');

  // 座標の正規化とクランプ・点列の間引き
  const pt = normalizeReviewPoint(250, -20, { left: 100, top: 50, width: 200, height: 100 });
  assert.deepEqual(pt, { x: 0.75, y: 0 });
  const singleClickPoints = normalizePenPoints([[0.4, 0.5]]);
  assert.equal(singleClickPoints.length, 2);
  const densePoints = normalizePenPoints(Array.from({ length: 240 }, (_, i) => [i / 239, 0.5]));
  assert.equal(densePoints.length, 100);
  assert.deepEqual(densePoints[0], [0, 0.5]);
  assert.deepEqual(densePoints[99], [1, 0.5]);

  // ピン・線・範囲それぞれのリクエスト組み立て → サーバー検証後のレコード形
  const pinReq = buildAnnotationRequest({
    tool: 'pin', time: 1.25, sourceT: frame0.sourceT, cutIndex: frame0.cutIndex, src: frame0.src,
    shape: pt, text: '右上を調整',
  });
  const pinRecord = validatePreviewAnnotationRequest(pinReq);
  assert.equal(pinRecord.src, 's1');
  assert.equal(pinRecord.sourceT, 12.5);
  assert.equal(pinRecord.targetKind, 'region');
  assert.deepEqual(pinRecord.region, { box: [0.74, 0, 0.02, 0.02] });
  assert.equal(pinRecord.strokes, null);

  const penReq = buildAnnotationRequest({
    tool: 'pen', time: 6.5, sourceT: frame1.sourceT, cutIndex: frame1.cutIndex, src: frame1.src,
    points: [[0.2, 0.3], [0.6, 0.7]], text: '矢印の位置',
  });
  const penRecord = validatePreviewAnnotationRequest(penReq);
  assert.equal(penRecord.src, 's2');
  assert.equal(penRecord.sourceT, 4.5);
  assert.equal(penRecord.targetKind, 'region');
  assert.equal(penRecord.region, null);
  assert.deepEqual(penRecord.strokes, [{
    tool: 'pen',
    space: 'content-rect',
    frame: { sourceT: 4.5, cutIndex: 1 },
    points: [[0.2, 0.3], [0.6, 0.7]],
  }]);

  const rangeReq = buildAnnotationRequest({
    tool: 'range', time: 4.5, timeEnd: 7.5, sourceT: 2.5, sourceRange: [2.5, 5.5], src: 's2',
    text: 'この区間を詰める',
  });
  const rangeRecord = validatePreviewAnnotationRequest(rangeReq);
  assert.equal(rangeRecord.src, 's2');
  assert.equal(rangeRecord.sourceT, 2.5);
  assert.deepEqual(rangeRecord.sourceRange, [2.5, 5.5]);
  assert.equal(rangeRecord.targetKind, 'range');

  // 逆写像（素材時刻 → 出力時刻）も複数ソースの src を区別して正しいカット位置へ戻る
  assert.equal(annotationOutputTime(webSegments, { src: 's1', sourceT: 12.5 }), 1.25);
  assert.equal(annotationOutputTime(webSegments, { src: 's2', sourceT: 4.5 }), 6.5);
  const projectedRange = annotationOutputRange(webSegments, { src: 's2', sourceT: 2.5, sourceRange: [2.5, 5.5] });
  assert.equal(projectedRange.start, 4.5);
  assert.ok(Math.abs(projectedRange.end - 7.5) < 1e-4);
});

test('道具の排他（edit / pen / pin / range / none）と出力プレビューでの非表示・無効化', async () => {
  const editToggle = makeElement('BUTTON');
  const penToggle = makeElement('BUTTON');
  const pinToggle = makeElement('BUTTON');
  const rangeToggle = makeElement('BUTTON');
  const editHint = Object.assign(makeElement('DIV'), { hidden: true });
  const stage = { style: { pointerEvents: 'none' }, querySelectorAll: () => [] };
  const zoomLayer = { style: { cursor: '' } };
  const penCanvas = { style: { pointerEvents: 'none' } };
  const interactionCalls = [];
  const toolControllerCalls = [];

  function runModeHarness(isOutputMode) {
    interactionCalls.length = 0;
    toolControllerCalls.length = 0;
    const context = vm.createContext({
      // カット情報のポップアップと FX の操作は編集の切り替えに追従する（ここでは閉じた状態）
      cutInfoPopup: { hidden: true },
      cutFx: { update() {} },
      fmtRange,
      clearTimeout,
      setTimeout: () => 1,
      performance: { now: () => 100 },
      isOutputMode,
      summary: { overlays: [], layers: [] },
      totalDuration: 10,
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
      window: {
        akari: {
          interaction: {
            setEnabled: (...args) => interactionCalls.push(['setEnabled', ...args]),
            applyOverlayHitPolicy: () => {},
            syncOverlayHitRegion: () => {},
          },
          annotationController: {
            setToolMode: mode => toolControllerCalls.push(mode),
          },
        },
      },
      document: {
        body: { style: { cursor: '' } },
        getElementById: id => {
          if (id === 'edit-hint') return editHint;
          if (id === 'pen-toggle') return penToggle;
          if (id === 'annotation-pin-toggle') return pinToggle;
          if (id === 'annotation-range-toggle') return rangeToggle;
          return null;
        },
        querySelector: () => null,
      },
    });
    vm.runInContext([
      'let editMode = false; let penActive = false; let editHintTimer = 0; let lastSelectionShown = null;',
      extractFunction(appSource, 'canModifyPreviewItems'),
      extractFunction(appSource, 'computePreviewToolModeState'),
      extractFunction(appSource, 'computeSelectionHintText'),
      extractFunction(appSource, 'penEnable'),
      extractFunction(appSource, 'showHint'),
      extractFunction(appSource, 'updateSelectionHint'),
      extractFunction(appSource, 'applyToolMode'),
    ].join('\n'), context);
    return context;
  }

  const ctx = runModeHarness(false);
  const assertPressed = expected => {
    assert.equal(editToggle.getAttribute('aria-pressed'), String(expected === 'edit'));
    assert.equal(penToggle.getAttribute('aria-pressed'), String(expected === 'pen'));
    assert.equal(pinToggle.getAttribute('aria-pressed'), String(expected === 'pin'));
    assert.equal(rangeToggle.getAttribute('aria-pressed'), String(expected === 'range'));
  };

  vm.runInContext("applyToolMode('edit')", ctx);
  assertPressed('edit');
  assert.equal(zoomLayer.style.cursor, '');
  assert.equal(toolControllerCalls.at(-1), null);
  assert.deepEqual(JSON.parse(JSON.stringify(interactionCalls.at(-1))), ['setEnabled', true, { readOnly: false }]);

  vm.runInContext("applyToolMode('pin')", ctx);
  assertPressed('pin');
  assert.equal(zoomLayer.style.cursor, 'crosshair');
  assert.equal(penCanvas.style.pointerEvents, 'auto');
  assert.equal(toolControllerCalls.at(-1), 'pin');
  assert.deepEqual(JSON.parse(JSON.stringify(interactionCalls.at(-1))), ['setEnabled', false]);

  vm.runInContext("applyToolMode('pen')", ctx);
  assertPressed('pen');
  assert.equal(toolControllerCalls.at(-1), 'pen');

  vm.runInContext("applyToolMode('range')", ctx);
  assertPressed('range');
  assert.equal(toolControllerCalls.at(-1), 'range');

  vm.runInContext("applyToolMode('edit')", ctx);
  assertPressed('edit');
  assert.equal(zoomLayer.style.cursor, '');
  assert.equal(penCanvas.style.pointerEvents, 'none');
  assert.equal(toolControllerCalls.at(-1), null);
  assert.deepEqual(JSON.parse(JSON.stringify(interactionCalls.at(-1))), ['setEnabled', true, { readOnly: false }]);

  // 出力モード（/?mode=output）ではどの注釈ツールも有効にならない
  const outCtx = runModeHarness(true);
  for (const m of ['pen', 'pin', 'range', 'edit']) {
    vm.runInContext(`applyToolMode('${m}')`, outCtx);
    assertPressed('none');
    assert.equal(zoomLayer.style.cursor, '');
  }

  const outController = createControllerHarness({ isOutputMode: true });
  await outController.controller.loadAnnotations();
  assert.equal(outController.apiCalls.length, 0);
});

test('メモの確定（Enter / ボタン）と取り消し（Escape / ボタン / 道具切替）および文字入力中のキー保護', async () => {
  const h = createControllerHarness();
  await h.controller.loadAnnotations();
  assert.equal(h.elements.listEmpty.hidden, false);

  // 1. ピンを置いてメモ未入力で確定しようとするとエラーになり、下書きは消えない
  h.setOutputTime(1); // cut 0, speed 2 → sourceT 12
  h.controller.setToolMode('pin');
  h.controller.beginPinDraft({ x: 0.4, y: 0.6 });
  assert.equal(h.elements.note.hidden, false);
  const emptyOk = await h.controller.confirmDraft();
  assert.equal(emptyOk, false);
  assert.equal(h.errors.length, 1);
  assert.notEqual(h.controller.getState().draft, null);

  // 2. 下書きに途中まで文字を入力しても Escape を押せば保存せず取り消され、画面のマークも消える
  h.elements.memo.value = '書きかけで取り消すメモ';
  h.elements.memo.dispatch('keydown', {
    key: 'Escape',
    isComposing: false,
    keyCode: 27,
    preventDefault() {},
    stopPropagation() {},
  });
  assert.equal(h.controller.getState().draft, null);
  assert.equal(h.elements.note.hidden, true);
  assert.equal(h.getStored().length, 0);
  assert.equal(h.elements.marks.innerHTML, '');

  // 3. IME 変換中の Enter / Escape や Shift+Enter では確定・取り消ししない
  h.controller.beginPinDraft({ x: 0.5, y: 0.5 });
  h.elements.memo.value = '変換中';
  h.elements.memo.dispatch('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  h.elements.memo.dispatch('keydown', { key: 'Escape', isComposing: false, keyCode: 229 });
  h.elements.memo.dispatch('keydown', { key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13 });
  assert.notEqual(h.controller.getState().draft, null);
  assert.equal(h.getStored().length, 0);

  // 4. 通常の Enter で確定すると POST /api/annotations が呼ばれ open として保存される
  h.elements.memo.value = 'テロップを少し上へ';
  let prevented = false;
  h.elements.memo.dispatch('keydown', {
    key: 'Enter',
    shiftKey: false,
    isComposing: false,
    keyCode: 13,
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(prevented, true);
  assert.equal(h.getStored().length, 1);
  assert.equal(h.getStored()[0].id, 'a-0001');
  assert.equal(h.getStored()[0].status, 'open');
  assert.equal(h.getStored()[0].sourceT, 12);
  assert.equal(h.getStored()[0].src, 's1');
  assert.equal(h.controller.getState().draft, null);
  assert.equal(h.elements.note.hidden, true);

  // 5. 線の下書きを描いたまま別の道具へ切り替えると未確定の線は消える
  h.controller.setToolMode('pen');
  h.controller.beginPenDraft([[0.1, 0.2], [0.4, 0.5]]);
  assert.match(h.elements.marks.innerHTML, /is-draft/);
  h.controller.setToolMode('pin');
  assert.equal(h.controller.getState().draft, null);
  assert.doesNotMatch(h.elements.marks.innerHTML, /is-draft/);

  // 6. メモ欄（TEXTAREA）入力中は app.js の isTextEditingTarget が true になり再生ショートカットを奪わない
  const isTextEditingTarget = vm.runInNewContext(
    `const NON_TEXT_INPUT_TYPES = ['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image']; (${extractFunction(appSource, 'isTextEditingTarget')})`,
  );
  assert.equal(isTextEditingTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextEditingTarget({ tagName: 'INPUT', type: 'range' }), false);
});

test('一覧からの選択で時刻移動と線・ピン・範囲の再表示、メモ更新、状態遷移、削除が通る', async () => {
  const h = createControllerHarness({
    initialAnnotations: [
      {
        id: 'a-0001', createdAt: '2026-12-18T00:00:00.000Z', src: 's1', sourceT: 14, sourceRange: null,
        timelineT: null, target: null, targetKind: 'region', region: null,
        strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 14, cutIndex: 0 }, points: [[0.1, 0.2], [0.7, 0.8]] }],
        refs: null, insertPosition: null, intent: null, text: '線の注釈', input: 'typed',
        audio: null, transcript: null, session: null, poses: null, status: 'open', response: null,
      },
      {
        id: 'a-0002', createdAt: '2026-12-18T00:01:00.000Z', src: 's2', sourceT: 5, sourceRange: null,
        timelineT: null, target: null, targetKind: 'region', region: { box: [0.29, 0.49, 0.02, 0.02] },
        strokes: null, refs: null, insertPosition: null, intent: null, text: 'ピンの注釈', input: 'typed',
        audio: null, transcript: null, session: null, poses: null, status: 'open', response: null,
      },
      {
        id: 'a-0003', createdAt: '2026-12-18T00:02:00.000Z', src: 's2', sourceT: 3, sourceRange: [3, 6],
        timelineT: null, target: null, targetKind: 'range', region: null,
        strokes: null, refs: null, insertPosition: null, intent: null, text: '範囲の注釈', input: 'typed',
        audio: null, transcript: null, session: null, poses: null, status: 'addressed',
        response: { action: 'edited', summary: '無音を詰めました', respondedAt: '2026-12-18T00:05:00.000Z' },
      },
    ],
  });
  await h.controller.loadAnnotations();
  assert.match(h.elements.list.innerHTML, /a-0001/);
  assert.match(h.elements.list.innerHTML, /a-0002/);
  assert.match(h.elements.list.innerHTML, /無音を詰めました/);

  // 遠くの時刻（9.5s）にいても、一覧で a-0001（s1, sourceT=14 → output=2.0s）を選ぶと一時停止・シークして線が再表示される
  h.setOutputTime(9.5);
  h.elements.list.click({ target: makeTargetWithClosest({ 'data-annotation-select': 'a-0001' }) });
  assert.equal(h.getOutputTime(), 2);
  assert.equal(h.getPausedCount(), 1);
  assert.equal(h.getSelectionClearedCount(), 1);
  assert.match(h.elements.marks.innerHTML, /polyline[^>]*data-annotation-mark="a-0001"/);
  assert.match(h.elements.marks.innerHTML, /annotation-pen is-selected is-active/);

  // a-0002（s2, sourceT=5 → output=7.0s）を選ぶとピンが再表示され、メモを編集して保存できる
  h.elements.list.click({ target: makeTargetWithClosest({ 'data-annotation-select': 'a-0002' }) });
  assert.equal(h.getOutputTime(), 7);
  assert.match(h.elements.marks.innerHTML, /annotation-pin is-selected is-active/);
  assert.equal(h.elements.memo.value, 'ピンの注釈');
  h.elements.memo.value = 'ピンの注釈（更新）';
  const savedOk = await h.controller.saveSavedMemo();
  assert.equal(savedOk, true);
  assert.equal(h.getStored().find(a => a.id === 'a-0002').text, 'ピンの注釈（更新）');

  // a-0003（s2, sourceRange=[3,6] → outputStart=5.0s）を選ぶと範囲マークが再表示される
  h.elements.list.click({ target: makeTargetWithClosest({ 'data-annotation-select': 'a-0003' }) });
  assert.equal(h.getOutputTime(), 5);
  assert.match(h.elements.marks.innerHTML, /annotation-range is-selected is-active/);
  const activeItems = annotationRenderItems({
    annotations: h.getStored(),
    segments: [
      { index: 0, isGap: false, src: 's1', inSec: 10, outSec: 16, speed: 2, outStart: 0, outEnd: 3 },
      { index: 1, isGap: false, src: 's2', inSec: 2, outSec: 8, speed: 1, outStart: 4, outEnd: 10 },
    ],
    outputTime: 5,
    selectedId: 'a-0003',
  });
  assert.equal(activeItems.find(i => i.id === 'a-0003').active, true);

  // 状態を open → addressed（対応済みにする）、addressed → resolved（確認済みにする）へ進める
  await h.controller.changeStatus('a-0001', 'addressed');
  assert.equal(h.getStored().find(a => a.id === 'a-0001').status, 'addressed');
  await h.controller.changeStatus('a-0003', 'resolved');
  assert.equal(h.getStored().find(a => a.id === 'a-0003').status, 'resolved');

  // 指示文のコピー（単体と未対応一括）
  await h.controller.copyPrompt('a-0002');
  assert.match(h.clipboardWrites.at(-1), /a-0002/);
  assert.match(h.clipboardWrites.at(-1), /ピンの注釈（更新）/);
  await h.controller.copyOpen();
  assert.match(h.clipboardWrites.at(-1), /a-0002/);
  assert.doesNotMatch(h.clipboardWrites.at(-1), /a-0001/);

  // 削除すると一覧・マーク・シークバーから消える
  await h.controller.deleteAnnotationById('a-0002');
  assert.deepEqual(h.getStored().map(a => a.id), ['a-0001', 'a-0003']);
  assert.doesNotMatch(h.elements.list.innerHTML, /a-0002/);
});

test('指示文の組み立て（単体・一括・日英・全形状・target）がアプリ版の実コードと完全一致する', async () => {
  const appHandoff = await loadAppHandoffModule();
  const base = {
    createdAt: '2026-12-18T00:00:00.000Z',
    src: 's1',
    sourceT: 65.4,
    sourceRange: null,
    timelineT: null,
    target: null,
    targetKind: 'instant',
    region: null,
    strokes: null,
    refs: null,
    insertPosition: null,
    intent: null,
    text: 'ここを直す',
    input: 'typed',
    audio: null,
    transcript: null,
    session: null,
    poses: null,
    status: 'open',
    response: null,
  };
  const samples = [
    { ...base, id: 'a-0001' },
    { ...base, id: 'a-0002', sourceT: 5.2, sourceRange: [5.2, 67.7], targetKind: 'range', text: '冗長な区間をカット' },
    { ...base, id: 'a-0003', targetKind: 'region', region: { box: [0.64, 0.39, 0.02, 0.02] }, text: 'ピンの位置に注目' },
    {
      ...base,
      id: 'a-0004',
      targetKind: 'region',
      strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 65.4, cutIndex: 0 }, points: [[0.15, 0.8], [0.82, 0.2]] }],
      text: '右上へ動かす',
    },
    {
      ...base,
      id: 'a-0005',
      targetKind: 'region',
      strokes: [
        {
          tool: 'pen',
          space: 'content-rect',
          frame: { sourceT: 65.4, cutIndex: 0 },
          points: [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7], [0.31, 0.31]],
        },
        {
          tool: 'pen',
          space: 'content-rect',
          frame: { sourceT: 65.4, cutIndex: 0 },
          points: [[0.1, 0.1], [0.2, 0.2]],
        },
      ],
      text: '囲んだ範囲\n2行目のメモ',
    },
    {
      ...base,
      id: 'a-0006',
      targetKind: 'region',
      strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 10, cutIndex: 0 }, points: [[0.2, 0.5], [0.8, 0.5]] }],
      text: '   ',
    },
    { ...base, id: 'a-0007', target: 'cut:0', text: 'カット対象付き' },
    { ...base, id: 'a-0008', target: 'ui:timeline:cut:2', text: 'UI カット対象' },
    { ...base, id: 'a-0009', sourceT: null, target: 'doc:reports/analysis.html#summary', text: '文書ブロック注釈' },
  ];

  try {
    for (const lang of ['ja', 'en']) {
      setLanguage(lang);
      const webT = createAnnotationTranslator(annotationCatalog(lang), lang);
      for (const sample of samples) {
        const expectedSingle = appHandoff.composeSingleAnnotationHandoff(sample);
        const actualSingle = composeSingleAnnotationHandoff(sample, webT);
        assert.equal(actualSingle, expectedSingle, `single mismatch (${lang}, ${sample.id})`);
        assert.equal(composePreviewAnnotationPacket([sample], webT), expectedSingle);
      }
      const expectedBatch = appHandoff.composeBatchAnnotationHandoff(samples);
      const actualBatch = composeBatchAnnotationHandoff(samples, webT);
      assert.equal(actualBatch, expectedBatch, `batch mismatch (${lang})`);
      assert.equal(composePreviewAnnotationPacket(samples, webT), expectedBatch);
    }
  } finally {
    setLanguage(undefined);
  }
});
