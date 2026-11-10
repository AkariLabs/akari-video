// 仮枠カードのプレビュー側（preview-script-bootstrap）を、実際のスクリプトの該当ブロックを切り出して
// 実ブラウザで動かすための共通の器。部品を寄せ集めた fixture ではなく、次の「本物」を同じ関数として通す:
//   - パンの capture ハンドラ（isDirectManipulationTarget を含む）
//   - 選択ブロック（選択枠・ドラッグ・空白クリックの解除ハンドラ）と DOM 投影ブロック
//   - 選択が変わる入口 4 つ（selectLayer / selectCut / selectCaption / overlay 選択の報告）
// 外側の状態（エンジン・host）だけを小さな模擬にする。
import assert from 'node:assert/strict';
import { previewBootstrapScript } from '../../lib/browser/preview-script-bootstrap.js';
import { launchBrowser } from '../../../../../../packages/overlay-runtime/test-harness/fixtures/browser.mjs';

export const bootstrap = previewBootstrapScript();

const between = (from, to, start = 0) => {
  const a = bootstrap.indexOf(from, start);
  assert.ok(a >= 0, `start marker exists: ${from}`);
  const b = bootstrap.indexOf(to, a);
  assert.ok(b > a, `end marker exists after start: ${to}`);
  return bootstrap.slice(a, b);
};

export const blocks = {
  pan: between('const isDirectManipulationTarget', "previewPane.addEventListener('pointermove'"),
  select: between('const slotSelectBox =', 'new ResizeObserver(() => updateLayerSelectBox()).observe(wrapper);'),
  dom: between('const slotCardProjectionFn =', '// ㉓ 本編ビデオ'),
  selectLayer: between('const selectLayer = (layerId, options) => {', 'const photoBrushMapPoint'),
  selectCut: between('const selectCut = options => {', 'for (const handle of cutHandleElements)'),
  selectCaption: between('const selectCaption = (captionId, options) => {', 'const captionToolTargets'),
  overlayReport: between('let lastReportedOverlayId = null;', "window.addEventListener('akari-preview-scope-selection'")
};

const handles = ['nw', 'ne', 'sw', 'se']
  .map(kind => `<div class="akari-slot-handle akari-slot-handle-${kind}" data-akari-handle="${kind}"></div>`).join('');

// 出力 1920x1080、表示 0.5 倍（client px = 出力 px の半分）。段は bg(0) < photos(1) < v1(2)。
export async function setupSlotPreview(t, options = {}) {
  const browser = await launchBrowser(); t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewportSize?.({ width: 1200, height: 800 });
  await page.setContent(`<div id="preview-pane" style="position:relative;width:1100px;height:700px">
      <div id="preview-wrapper" style="position:relative;width:1000px;height:600px">
        <div id="preview-stage" style="position:relative;width:1000px;height:600px"><div id="overlay-stage"></div></div>
        <div id="slot-select-box">${handles}</div>
      </div>
    </div><div id="caption-plate"></div>`);
  await page.evaluate(() => {
    const output = { width: 1920, height: 1080 };
    const tracks = [{ id: 'bg' }, { id: 'photos' }, { id: 'v1' }];
    const cards = [
      { id: 'slot-a', name: 'Alpha', intent: 'opening', at: 3, duration: 4, track: 2, frame: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } },
      { id: 'slot-b', name: 'Beta', at: 3, duration: 4, track: 1, frame: { x: 0.05, y: 0.05, w: 0.2, h: 0.2 } }
    ];
    const state = { position: 3.5, scale: 0.5, cards, tracks, output, reported: [], writes: [], gestures: [],
      layerReports: [], cutReports: [], captionReports: [], overlayReports: [], pendingUpdates: [] };
    window.state = state;
    window.akari = {
      frameEngineClock: {
        placeholderCards: () => ({ cards: state.cards, tracks: state.tracks, time: state.position, output }),
        placeholderSelection: id => {
          const card = state.cards.find(c => c.id === id && state.position >= c.at && state.position < c.at + c.duration);
          const f = card && (card.frame || { x: 0, y: 0, w: 1, h: 1 });
          return card ? { id, box: { x: f.x * 1920, y: f.y * 1080, w: f.w * 1920, h: f.h * 1080 } } : undefined;
        },
        // エンジンの applyEngineSummary と同じく、時間線は await の後に替わる。
        updateModel: next => new Promise(resolve => state.pendingUpdates.push(() => {
          state.cards = next.cards; state.tracks = next.tracks; resolve();
        }))
      },
      interaction: { stageLocalPoint: (x, y) => ({ x: x * 2, y: y * 2 }), clearSelection: () => {},
        hasSelectionTree: false, selectedId: null, selectedIds: [] },
      computeOutputFrameRect: () => ({ x: 0, y: 0 }),
      stageScale: () => state.scale,
      reportSlotSelection: id => state.reported.push(id),
      reportSlotFrameWrite: (id, frame) => state.writes.push({ id, frame: { ...frame } }),
      reportGesture: phase => state.gestures.push(phase),
      reportLayerSelection: id => state.layerReports.push(id),
      reportCutSelection: id => state.cutReports.push(id),
      reportCaptionSelection: id => state.captionReports.push(id),
      reportOverlaySelection: id => state.overlayReports.push(id),
      syncRunSelection: () => {}
    };
  });
  await page.addScriptTag({ content: `
    const previewPane = document.getElementById('preview-pane');
    const wrapper = document.getElementById('preview-wrapper');
    previewPane.setPointerCapture = () => {};
    const previewStage = document.getElementById('preview-stage');
    const stage = document.getElementById('overlay-stage');
    const t = key => key.endsWith('defaultName') ? 'DEFAULT' : 'HINT';
    const CLICK_THRESHOLD_PX = 4;
    const trackZ = { bg: 0, photos: 1, v1: 2 };
    const zForTrack = id => trackZ[id], zForItem = (id, z) => z;
    let summary = { overlays: [], layers: [], placeholderTrackScopes: ${JSON.stringify(options.scopes ?? {
      bg: { scope: 'overlays', ref: 0 }, photos: { scope: 'layers', ref: 0 }, v1: { scope: 'layers', ref: 1 } })} };
    let hiddenTracks = new Set();
    const hiddenTracksByScope = { cuts: new Set(), layers: new Set(), audio: new Set() };
    const allTracksHiddenByScope = { cuts: false, layers: false, audio: false };
    let zoom = ${options.zoom ?? 1}, pan = { x: 0, y: 0 }, drag = null, suppressClick = false;
    let selectionDragActive = false, penModeActive = false, rectModeActive = false;
    let cropModeActive = false, perspectivePanelOpen = false;
    let dropSlotSelectionHook = null;
    let activeCaptionEdit = null;
    const commitCaptionEdit = () => {};
    let selectedLayerId = null, cutSelected = false, selectedCaptionId = null, selectedCaptionIds = new Set();
    let requestedCutId, requestedOverlayId, applyingOverlaySelection, outputTime = 0;
    let frameEngineMediaIdle = false;
    const findVisualMediaHitAt = () => null;
    const clampPan = value => value, renderZoom = () => {};
    const photoCropTarget = null, setCropMode = () => {}, setPerspectivePanelOpen = () => {};
    let activePerspectivePreset = null;
    const layerPerspectivePresetButtons = [];
    const layerEntries = [{ spec: { id: 'layer-1' } }];
    const findLayerEntry = id => layerEntries.find(entry => entry.spec.id === id);
    const updateLayerSelectBox = () => {}, updateCutSelectBox = () => {}, updateCaptionSelectBox = () => {};
    const ensureCutSourceNaturalSize = () => {};
    const video = { dataset: { akariCutId: 'cut-1' } };
    const cutSelectionVideo = () => video;
    const applyCaptionSelectionAttrs = () => {};
    const captionStylePreview = { selectionChanged: () => {} };
    const overlaySelectionInRange = () => true;
    ${blocks.selectCut}
    ${blocks.selectLayer}
    ${blocks.selectCaption}
    ${blocks.select}
    ${blocks.dom}
    ${blocks.overlayReport}
    ${blocks.pan}
    window.hooks = {
      updateSlotCards, updateSlotSelectBox, selectSlotCard, activateSlotCard,
      refreshSlotsAfterModelUpdate: typeof refreshSlotsAfterModelUpdate === 'function' ? refreshSlotsAfterModelUpdate : undefined,
      selectLayer, selectCut, selectCaption, deselectCaption, reportOverlaySelectionChange,
      isSelectionReleaseTarget, releasePreviewSelection, slotCardHiddenTrackIds,
      hide: track => hiddenTracks.add(track), hideScope: (scope, ref) => hiddenTracksByScope[scope].add(ref),
      hideAll: scope => { allTracksHiddenByScope[scope] = true; },
      setSummary: patch => { summary = { ...summary, ...patch }; },
      selected: () => selectedSlotId, activeDrag: () => selectionDragActive,
      setPen: value => { penModeActive = value; }, setCrop: value => { cropModeActive = value; },
      setRect: value => { rectModeActive = value; },
      panState: () => ({ drag, zoom }),
      setSelectedOverlay: id => { window.akari.interaction.selectedId = id; window.akari.interaction.selectedIds = id ? [id] : [];
        window.akari.interaction.hasSelectionTree = true; }
    };` });
  return page;
}

export const fire = (page, target, type, init) => page.evaluate(({ target, type, init }) => {
  const el = target === 'window' ? window : document.querySelector(target);
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, ...init }));
}, { target, type, init });
export const press = (page, target, x, y, init) => fire(page, target, 'pointerdown', { clientX: x, clientY: y, ...init });
export const moveTo = (page, x, y) => fire(page, 'window', 'pointermove', { clientX: x, clientY: y });
export const release = (page, x, y) => fire(page, 'window', 'pointerup', { clientX: x, clientY: y });

export const readState = page => page.evaluate(() => {
  const box = document.getElementById('slot-select-box');
  return {
    boxActive: box.classList.contains('is-active'),
    box: [box.style.left, box.style.top, box.style.width, box.style.height],
    cards: [...document.querySelectorAll('#overlay-stage > [data-akari-slot-id]')].map(el => ({
      id: el.dataset.akariSlotId, left: el.style.left, top: el.style.top, width: el.style.width,
      height: el.style.height, z: Number(el.style.zIndex), selected: el.classList.contains('is-selected'),
      borderWidth: el.style.borderWidth, bg: el.style.backgroundImage, standin: el.classList.contains('has-standin') })),
    selected: window.hooks.selected(),
    reported: window.state.reported.slice(), writes: window.state.writes.slice(),
    gestures: window.state.gestures.slice(), active: window.hooks.activeDrag()
  };
});
