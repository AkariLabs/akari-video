// AKARI Video Preview — full-featured client

// タイムライン写像（source↔output）の正本は packages/edit-store/src/timeline-map.ts
// （パリティ契約 §2.1/§2.2。書き込み側 SSOT computeCutTrackSegments と同じ意味論）。
import {
  buildTimelineMap,
  computeDuckEnvelope,
  captionClockDomainOf,
  computeDuckIntervals,
  computeTransitionVisual,
  evaluateEnvelopeDb,
  expandCaptionDisplayFragments,
  findActiveCaptions,
  mergeCaptionLineTextStyles,
  normalizeCaptionClock,
  outputToSource,
  resolveCaptionLineStyleVars,
  captionOutlineRuntime,
  TRANSITION_BY_ID,
  transitionProgressAt,
} from '/edit-kernel.bundle.js';
// ペンの視覚正本は packages/pen-visuals（パリティ契約 §2.8）。定数も描画コードも共有する。
import {
  PEN_TUNING,
  createSparkleSprite,
  drawPenStroke,
} from '/pen-visuals.bundle.js';
import { replaceCaptionStyleVariables, applyRichCaptionLayers } from '/caption-style.js';
// cuts[].framing / cuts[].freeze のプレビュー再現（contract-2026-08-02-preview-parity.md §2.4.2/2.4.3）。
import { checkCutFreezeCrossing, computeCutFramingVisual } from '/framing-visual.js';
import { composeCutVisualStyle } from '/cut-transform-visual.js';
// layers[].perspective（corner-pin パース変形）のプレビュー再現（contract-2026-08-02-preview-parity.md §2.4.4）。
import { computeLayerPerspectiveVisual } from '/layer-perspective-visual.js';
// layers[].crop の錨補正（contract-2026-08-02-preview-parity.md §2.4.1・2026-08-06 crop-handle-anchor-fix）。
import { cropAnchorCorrectedTransform } from '/layer-crop-anchor.js';
// layers[].keyframes（transform/crop/perspective のアニメーション。contract-2026-08-09-transform-keyframes-v0.md）。
import { computeLayerKeyframesVisual } from '/layer-keyframes-visual.js';
import { interpolateKeyframes as interpolateTransformKeyframes } from '/keyframes.mjs';
// 同一ページに載る断片のクラス名・@keyframes 名の衝突を、後の断片だけ接尾辞で退避する
// （書き出しの render-cut / gpu-export と同じ純関数。2 実装にしない）。
import { scopeFragmentCss } from '/fragment-css-scope.mjs';
import { createCutFxController } from '/cut-fx.js';
import { markLayerUnplayable, syncLayerLazyLoad } from '/layer-lazy-load.js';
// layers[] の再生元を宣言済み proxy へ解決する（不具合メモ 第15項。再生用コピーの src だけ
// 差し替える。構図の基準は frame-engine-client.ts が宣言する原本の論理寸法なので、ここでは
// 倍率を触らない = 第10項）。
import { preparePreviewLayerProxies } from '/preview-layer-proxies.mjs';
import { ensureMediaPlaying } from '/media-playback-resume.js';
import { syncMediaCurrentTime } from '/media-time-sync.js';
import {
  createAudioDeClickController,
  transitionApproximationGain,
  waitForMediaSeekCompletion,
} from '/audio-declick.js';
import { createScrubAudioController } from '/audio-scrub.js';
import { editForPut, escapeTransitionOptionAttribute, transitionTypeOptions } from '/transition-write-guard.js';
import { relocateCutIndex } from '/cut-write-guard.js';
import { dbToGain, resolveSfxWindow, scheduleSfxAt } from '/audio-clip.js';
import { createTransitionVisualApplicator } from '/transition-visual.js';
import { computeAdjustCssVisual } from '/edit-kernel.bundle.js';
import {
  groupWordsIntoLines,
  isPortraitOutput,
  captionLineBudget,
  captionLineBudgetFor,
  defaultCaptionFontSize,
  splitCaptionLines,
  groupWordsIntoDisplayLines,
} from '/caption-line-layout.js';
import { isImageLayer, layerPlaybackPath, getVideoSource, isStillImageCutSegment } from '/layer-source.js';
import { outputSizePx, cropOf, layerIntrinsicSize, perspectiveOf, layerRectForVideoRect, CROP_MIN, clampCrop, layerTransformOf, layerPerspectiveNow, perspectivePresetCorners } from '/layer-geometry.js';
import { collectExcludedCaptionIds, filterCaptionRootByExcludedIds, normalizeWords, findMatchingEmphasis, resolveEmphasisStyle, renderRevealGroupsMarkup, getActiveCaptions } from '/caption-markup.js';
import { editSaveErrorMessage, resolveMediaUrl, overlaySignature, fmtRange, apiReadError, normalizeVgpuPreviewScale } from '/preview-format.js';
import {
  annotationFrameAt,
  createAnnotationTranslator,
} from '/annotations.js';
import { createAnnotationController } from '/annotation-ui.js';
import { clipLookForCut, sourceEffectsForCut, layerChromaEffects } from '/video-fx-source.js';
import { engineRenderTime, transitionAudioBoundaries, snapToCut } from '/timeline-read.js';
import { applySelectionPayload, selectionLockedIds } from '/selection-data.js';
import { createCaptionSelectController } from '/caption-select.js';
import { setToolbarLabel, setupTransportToolbar } from '/transport-toolbar.js';

captionOutlineRuntime().install(document);
const toolbarMessages = window.__AKARI_PREVIEW_MESSAGES__?.toolbarCatalog ?? {};

const SETTINGS_KEY = 'akari-preview-settings';
function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}
function saveSettings(partial) {
  const s = loadSettings();
  Object.assign(s, partial);
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch {}
}
const savedSettings = loadSettings();

const isOutputMode = new URLSearchParams(location.search).get('mode') === 'output';
// frame-engine が製品プレビューの既定。明示 off は従来 DOM プレビューをバイト等価で保つ。
const frameEngineEnabled = new URLSearchParams(location.search).get('frameEngine') !== '0';
const api = {
  timeline: isOutputMode ? '/api/output/timeline' : '/api/timeline',
  summary: isOutputMode ? '/api/output/summary' : '/api/summary',
  selection: isOutputMode ? '/api/output/selection' : '/api/selection',
  edit: '/api/edit.json',
  audioPriority: '/api/preview-audio/priority',
  captions: isOutputMode ? '/api/output/captions.json' : '/api/captions.json',
};

const video = document.getElementById('preview-video');
const transitionVideo = document.getElementById('transition-video');
// cuts[] の静止画ソース区間用（docs/contract-2026-08-12-still-image-cut-source-v0.md）。
// video/img は常に両方 DOM に存在し続ける（video を作り直さない — MediaElementAudioSourceNode は
// 生成元の要素に紐付くため、要素を差し替えると音声グラフが壊れる）。表示は display の出し分けのみ。
const img = document.getElementById('preview-image');
const playToggle = document.getElementById('play-toggle');
const frameBack = document.getElementById('frame-back');
const frameForward = document.getElementById('frame-forward');
const skipBack = document.getElementById('skip-back');
const skipForward = document.getElementById('skip-forward');
const seek = document.getElementById('seek');
const timeLabel = document.getElementById('time-label');
const audioStatus = document.getElementById('audio-status');
const zoomToggle = document.getElementById('zoom-toggle');
const zoomPopup = document.getElementById('zoom-popup');
const zoomSlider = document.getElementById('zoom-slider');
const zoomValue = document.getElementById('zoom-value');
const fullscreenToggle = document.getElementById('fullscreen-toggle');
const waveformToggle = document.getElementById('waveform-toggle');
const waveformRow = document.querySelector('.transport-waveform');
const waveformCanvas = document.getElementById('waveform-canvas');
const waveformPlayhead = document.querySelector('.transport-waveform-playhead');
const trackCanvases = {
  bgm: document.querySelector('.waveform-track-canvas[data-track="bgm"]'),
  narration: document.querySelector('.waveform-track-canvas[data-track="narration"]'),
  sfx: document.querySelector('.waveform-track-canvas[data-track="sfx"]'),
};
const stage = document.getElementById('overlay-stage');
const cutFxLayer = document.getElementById('cut-fx-layer');
const captionPlate = document.getElementById('caption-plate');
const transitionPlate = document.getElementById('transition-plate');
const transitionFallbackLabel = document.getElementById('transition-fallback-label');
const previewPane = document.querySelector('.preview-pane');
const wrapper = document.getElementById('preview-wrapper');
const zoomLayer = document.getElementById('zoom-layer');
const previewStage = document.getElementById('preview-stage');
const previewMessage = document.getElementById('preview-message');
const previewMessageText = document.getElementById('preview-message-text');
const editToggle = document.getElementById('edit-toggle');
const layerContainer = document.getElementById('layer-container');
const penCanvas = document.getElementById('pen-canvas');
const loadingIndicator = document.getElementById('loading-indicator');
const shortcutHelp = document.getElementById('shortcut-help');
const minimap = document.getElementById('zoom-minimap');
const minimapVideo = document.getElementById('minimap-video');
const minimapViewport = document.getElementById('zoom-minimap-viewport');
const indicatorBtn = document.getElementById('indicator-toggle');
const indicatorPopup = document.getElementById('indicator-popup');
const reviewRecordBtn = document.getElementById('review-record-btn');
const reviewTimer = document.getElementById('review-timer');
const reviewRecordingBadge = document.getElementById('review-recording-badge');
const reviewRecordingBadgeTime = document.getElementById('review-recording-badge-time');
const writeErrorBanner = document.getElementById('write-error-banner');
const writeErrorMessage = document.getElementById('write-error-message');
const writeErrorDismiss = document.getElementById('write-error-dismiss');
const annotationPanel = document.getElementById('annotation-panel');
const annotationPanelTitle = document.getElementById('annotation-panel-title');
const annotationPinToggle = document.getElementById('annotation-pin-toggle');
const annotationRangeToggle = document.getElementById('annotation-range-toggle');
const annotationMemo = document.getElementById('annotation-memo');

const transitionApplicator = createTransitionVisualApplicator({
  stage: previewStage,
  incomingElement: transitionVideo,
  plate: transitionPlate,
  fallbackLabel: transitionFallbackLabel,
  rerender: () => updateTransitions(),
});

const TRACK_COLORS = { bgm: '#4da3ff', narration: '#ffd94a', sfx: '#ff798c' };

const playIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const pauseIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zm6 0h4v14h-4z"/></svg>';
const fullscreenIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5v2H6v3zm11-5h5v5h-2V6h-3zm3 11h2v5h-5v-2h3zM9 18v2H4v-5h2v3z"/></svg>';
const restoreIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4V7h3V4zm6 0h2v3h3v2h-5zM4 15h5v5H7v-3H4zm16 0v2h-3v3h-2v-5z"/></svg>';

let summary = null;
const summaryHashes = new WeakMap();
let selectionData = { overlays: [], tree: [], lockedIds: [] };
let timelineData = null;
let isPlaying = false;
let outputTime = 0;
let fps = 30;
let segments = [];
let timelineMap = { segments: [], totalDuration: 0, transitionWindows: [], transitionPlates: [] };
let totalDuration = 0;
let zoom = 1;
let pan = { x: 0, y: 0 };
// cuts[].freeze の一時停止ホールド（近似実装。尺は伸ばさない — contract-2026-08-02-preview-parity.md §2.4.3）。
let freezeHoldUntilMs = 0;
let freezeHoldConsumedForCutIndex = null;
let drag = null;

let editMode = false;
// 編集ヒント（プレビューを覆わない小さな通知）の状態。setEditMode が module 先頭付近から
// 呼ばれるため、宣言はここに置く（後方で let 宣言すると TDZ で落ちる）。
let editHintTimer = 0;
let lastSelectionShown = null;

let audioCtx = null;
let baseAudioSource = null;
let baseAudioTransitionGain = null;
let baseAudioDeClickGain = null;
let baseAudioDeClick = null;
let bgmNode = null;
let scrubAudio = null;
let sfxNodes = [];
let narrationNodes = [];

let waveformPeaks = null;
let waveformDuration = 0;
let reviewSession = null;
let reviewRecorder = null;
let reviewStream = null;
let reviewRecStart = 0;
let reviewTimerRAF = 0;
let reviewEvents = [];
let reviewStartEditHash = null;
let reviewStopState = null;
let historyUndoStack = [];
let historyRedoStack = [];
let historyHashes = null;
let historyEpoch = 0;
let historyTail = Promise.resolve();
// この画面が送った書き込み・復元の操作 ID。サーバーは保存・復元の通知に同じ ID を載せて返すので、
// 自分の操作の通知と、ほかのタブ・外部の変更の通知を ID で区別する（時間の窓では区別しない）。
const historyOwnOps = new Set();
let historyOpSerial = 0;
let trackWaveforms = { bgm: null, narration: null, sfx: null };
let captionsData = null;
let captionSelect = null;
let frameEnginePreview = null;
let audioRefreshTimer = null;
let audioRefreshInFlight = false;
let audioRefreshNeeded = false;
let frameEngineRequestedTime = 0;
const cutFx = createCutFxController(() => ({ summary, segment: getActiveSegment(outputTime), outputTime }), {
  writeFetch: (url, init) => historyTrackedFetch(url, init),
  onConflict: error => showWriteError(error),
  canModify: () => canModifyPreviewItems(),
});
let captionsResolvedTimeline = false;
let captionStylesInjected = false;
// 字幕時計: 表示判定に使う cue は全件「出力秒」。shell と同じ共有カーネル normalizeCaptionClock
// （packages/edit-store/src/caption-clock.ts）で source 秒の cue を cut map で射影する
// （contract-2026-08-02-preview-parity §2.8。以前は source 秒で判定していて、削除区間をまたぐ cue の
// 分割と gap 内の出力秒 cue が shell と食い違っていた — task/2026-09-02-preview-perf）。
// caption-layout/v1（resolved timeline）は既に出力秒なのでそのまま。
let captionsOutputClock = [];
function refreshCaptionClock() {
  const caps = getActiveCaptions(summary, captionsData);
  if (captionsResolvedTimeline || !caps.length) {
    captionsOutputClock = caps;
    return;
  }
  const segs = Array.isArray(timelineMap?.segments) ? timelineMap.segments : [];
  captionsOutputClock = normalizeCaptionClock(
    caps.map(cue => ({ ...cue, ...captionClockDomainOf(cue) })),
    segs
  );
}

function applyCaptionApiPayload(body) {
  captionsResolvedTimeline = !Array.isArray(body) && body?.schema === 'caption-layout/v1';
  const rawCaptions = Array.isArray(body) ? body : (body?.captions ?? []);
  captionsData = captionsResolvedTimeline ? rawCaptions : expandCaptionDisplayFragments(rawCaptions);
  // legacy object ルートの既定スタイルは captions API から届くため、字幕描画が参照する
  // summary へ同居させる。display_policy 経路は解決済み style_vars を持つので対象外。
  if (!captionsResolvedTimeline && body && typeof body === 'object'
    && Object.prototype.hasOwnProperty.call(body, 'default_text_style')) {
    const hashes = summaryHashes.get(summary);
    summary = { ...summary, default_text_style: body.default_text_style };
    if (hashes) summaryHashes.set(summary, hashes);
  }
  refreshCaptionClock();
}

let lastCaptionDisplayFallbackCode = null;
function captionDisplayFallbackCode(message, status) {
  const code = String(message ?? '').match(/\b([A-Z][A-Z0-9_]{2,})\b/)?.[1];
  return code ?? `HTTP_${status}`;
}
async function loadCaptionApiPayload() {
  const response = await fetch(api.captions).catch(() => new Response(null, { status: 404 }));
  if (response.ok) {
    const body = await response.json();
    lastCaptionDisplayFallbackCode = null;
    return body;
  }
  let errorMessage = '';
  try { errorMessage = (await response.json())?.error ?? ''; } catch {}
  const fallbackPath = isOutputMode ? '/captions.output.json' : '/captions.json';
  const fallback = await fetch(fallbackPath).catch(() => new Response(null, { status: 404 }));
  if (!fallback.ok) return null;
  let body;
  try { body = await fallback.json(); } catch { return null; }
  const code = captionDisplayFallbackCode(errorMessage, response.status);
  if (lastCaptionDisplayFallbackCode !== code) {
    console.warn(`字幕の表示設定を解決できないため、設定を無視して表示しています: ${code}`);
  }
  lastCaptionDisplayFallbackCode = code;
  return body;
}

async function fetchSelectionPayload() {
  try {
    const response = await fetch(api.selection);
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

function applySelectionState(payload, target = summary) {
  selectionData = payload && typeof payload === 'object'
    ? payload : { overlays: [], tree: [], lockedIds: [] };
  if (target) applySelectionPayload(target, selectionData);
  window.akari = window.akari || {};
  window.akari.lockedIds = new Set(selectionLockedIds(selectionData));
  window.akari.capabilities = { ...(window.akari.capabilities || {}), elementSelection: true };
}

// All geometry/capture paths await the exact repository-owned variable font.
// The unique family name makes a system-installed Noto unable to satisfy check().
let captionFontsReady = false;
window.__akariCaptionFontReady = (async () => {
  await document.fonts.load('600 82px "AKARI Noto Sans JP"');
  await document.fonts.load('600 82px "AKARI Noto Sans"', 'English captions');
  await document.fonts.ready;
  if (!document.fonts.check('600 82px "AKARI Noto Sans JP"')) {
    throw new Error('AKARI caption font did not load');
  }
  if (!document.fonts.check('600 82px "AKARI Noto Sans"', 'English captions')) {
    throw new Error('AKARI English caption font did not load');
  }
  return true;
})();

// B-roll layer videos
let layerVideos = [];

// LUT / chroma-key are drawn by the repository-owned video FX rail. These stay empty for
// projects without declarations, so ordinary previews allocate no canvas/WebGL context and
// perform no extra per-frame work.
let videoFxRails = [];
let baseVideoFxRail = null;
let transitionVideoFxRail = null;
let stillVideoFxRail = null;
const videoFxRailMeta = new Map();
const videoFxFailedIndicators = new Set();

// Pen annotation
let penPoints = [];
let penActive = false;
let penStrokeFrame = null;
let annotationController = null;

function setupAnnotationUi() {
  const messages = window.__AKARI_PREVIEW_MESSAGES__;
  const t = createAnnotationTranslator(messages?.annotationCatalog, messages?.language || 'ja');
  annotationController = createAnnotationController({
    elements: {
      note: document.getElementById('annotation-note'),
      noteMeta: document.getElementById('annotation-note-meta'),
      memo: annotationMemo,
      confirmButton: document.getElementById('annotation-confirm'),
      cancelButton: document.getElementById('annotation-cancel'),
      list: document.getElementById('annotation-list'),
      listEmpty: document.getElementById('annotation-list-empty'),
      openCopyButton: document.getElementById('annotation-copy-open'),
      rangeControls: document.getElementById('annotation-range-controls'),
      rangeStartButton: document.getElementById('annotation-range-start'),
      rangeEndButton: document.getElementById('annotation-range-end'),
      rangeHint: document.getElementById('annotation-range-hint'),
      hint: document.getElementById('annotation-hint'),
      marks: document.getElementById('annotation-marks'),
      badges: document.getElementById('annotation-badges'),
      seekMarks: document.getElementById('annotation-seek-marks'),
    },
    documentImpl: document,
    isOutputMode,
    apiReadError,
    t,
    isTextEditingTarget,
    showWriteError,
    clearWriteError,
    showHint,
    getSegments: () => segments,
    getOutputTime: () => outputTime,
    getDuration: () => totalDuration,
    getSource: () => 'edit.json',
    getSourceLabel: () => t('preview.chatReview.ui.editingPreviewLabel'),
    seekTo,
    pause,
    onSelectAnnotation: () => {
      window.akari?.interaction?.clearSelection?.();
      if (selectedLayerId !== null) setLayerSelected(null);
    },
    requestToolMode: mode => applyToolMode(mode),
    writeClipboard: async text => {
      if (!navigator.clipboard?.writeText) throw new Error(t('preview.previewAnnotations.ui.clipboardUnavailable'));
      await navigator.clipboard.writeText(text);
    },
  });
  annotationController.init();
  if (annotationPanel) annotationPanel.setAttribute('aria-label', t('preview.previewAnnotations.ui.panelTitle'));
  if (annotationPanelTitle) annotationPanelTitle.textContent = t('preview.previewAnnotations.ui.panelTitle');
  window.akari = window.akari || {};
  window.akari.annotationController = annotationController;
  document.addEventListener('keydown', event => annotationController?.handleKeydown(event), true);
  void annotationController.loadAnnotations();
}

// WebSocket for timeline sync
let ws = null;
let wsTickInterval = null;

async function init() {
  try {
    const frameEngineModule = frameEngineEnabled
      ? (async () => await import('/frame-engine.bundle.js'))() : null;
    // Observe early failures while fetches run; awaiting the original promise still reports them.
    frameEngineModule?.catch(() => {});
    window.__akariCaptionFontReady?.catch(() => {});
    const [timelineRes, editRes, captionsBody, selectionPayload] = await Promise.all([
      fetch(api.timeline),
      fetch(api.summary),
      loadCaptionApiPayload(),
      fetchSelectionPayload(),
    ]);
    if (!timelineRes.ok) throw new Error(await apiReadError(timelineRes, 'timeline'));
    if (!editRes.ok) throw new Error(await apiReadError(editRes, 'summary'));
    timelineData = await timelineRes.json();
    summary = await readPreviewSummary(editRes);
    applySelectionState(selectionPayload, summary);
    if (captionsBody !== null) applyCaptionApiPayload(captionsBody);
    else captionsData = [];
    fps = timelineData.fps || 30;
    if (summary?.overlays?.some(o => Array.isArray(o?.keyframes))) {
      await ensureItemKeyframesRuntime();
    }
    if ([...(summary?.overlays ?? []), ...(summary?.layers ?? []), ...(summary?.cuts ?? [])]
      .some(o => Array.isArray(o?.keyframes) || o?.motion || o?.motionSource)) {
      await ensureItemMotionRuntime();
    }
    if (frameEngineEnabled) previewStage.dataset.frameEngineActive = 'true';

    buildSegments();
    if (!frameEngineEnabled && summary?.cuts?.length > 0) {
      // 先頭カットが静止画ソースのときは <img> を初期表示にする（0秒地点で <video> に
      // その src を割り当てても再生できないだけで実害は無いが、表示の出し分けを合わせておく）。
      const seg0 = getActiveSegment(0);
      if (seg0 && isStillImageCutSegment(timelineData, seg0)) {
        showStillImageForSegment(seg0);
      } else {
        showVideoBase();
        video.src = getVideoSource(timelineData, 0);
      }
    }
    updateStageScale();
    setupLayers();
    setupPenCanvas();
    initPenSprites();
    if (!frameEngineEnabled) setupAudioGraph();
    // 波形パネルは既定で hidden。開いた時（下の Restore settings / トグル）に初めて組む。
    // 無条件に組むと、閉じたままのパネルのために全音源をもう 1 周ダウンロードしていた。
    scheduleTransitions();
    if (!frameEngineEnabled) setupMinimap();

    window.akari = window.akari || {};
    window.akari.runtime = createOverlayRuntime();
    if (window.akari.runtime.mount) window.akari.runtime.mount(summary);
    // shell と同じ契約: 論理出力 px → 表示 px の倍率（interaction の異常系退避 / selftest 用）
    window.akari.stageScale = () => frameScale;
    const os = summary?.output || {};
    window.akari.outputSize = () => ({ width: os.width || 1280, height: os.height || 720 });
    // overlay-interaction.bundle.js（packages/overlay-runtime 正本）はスクリプト読込時に
    // 自己初期化する。書き込みブリッジ（engine.overlayWrite / overlayWriteBatch）と出力サイズ参照
    // （state.summary.output）だけこちらが供給する。editPath はサーバ側 projectRoot 直下
    // 固定のため名目値でよい（項目書き込み API に届く）。
    window.akari.state = { editPath: 'edit.json', summary };
    window.akari.showWriteError = showWriteError;
window.akari.fragmentHashFor = container => container.dataset.akariFragmentHash;
window.akari.reportFragmentConflict = () => showWriteError(previewConflictError());
window.akari.onFragmentEditFinished = finishFragmentReload;
window.akari.showMovementBlocker = blocker => showHint(movementBlockerMessage(blocker), 2600);
    window.akari.engine = {
      overlayWrite: overlayWriteViaPut, overlayWriteBatch: overlayWriteBatchViaApi, queueWrite: queueOverlayWrite,
    };
    if (!frameEngineEnabled) setupVideoFx();

    if (frameEngineEnabled) {
      const { createFrameEnginePreview } = await frameEngineModule;
      // 追加映像（layers[]）も宣言済み proxy で再生する（不具合メモ 第15項）。編集・書き戻しに使う
      // summary は触らず、engine へ渡す再生用コピーにだけ反映する。
      const playbackEdit = await preparePreviewLayerProxies(summary);
      frameEnginePreview = await createFrameEnginePreview({ edit: playbackEdit, timelineData, stage: previewStage, fps });
      applyFrameEngineSnapshot();
      window.akariFrameEngine = frameEnginePreview;
      updateAudioStatus();
      // Generation can finish while runtime creation is still waiting for video metadata.
      if (audioRefreshNeeded || frameEnginePreview.audioDebug().supply.pendingSidecar.length > 0) {
        requestAudioRefresh();
      }
      // 終端位置ではなく最後の有効フレームを要求する（第16項。engineRenderTime の注記参照）。
      outputTime = frameEnginePreview.seek(engineRenderTime(totalDuration, fps, outputTime));
    }
    await window.__akariCaptionFontReady;
    captionFontsReady = true;
    if (frameEngineEnabled) {
      updateCaption();
      syncCaptionAnimations();
      updateOverlays();
      syncLayers(outputTime);
    }

    // Restore settings
    if (savedSettings.zoom && savedSettings.zoom >= ZOOM_MIN && savedSettings.zoom <= ZOOM_MAX) {
      zoom = savedSettings.zoom; updateZoom();
    }
    if (savedSettings.waveformVisible) {
      waveformVisible = true; waveformRow.hidden = false;
      waveformToggle.setAttribute('aria-pressed', 'true');
    }
    // 波形はパネルが開いている時だけ組む。init 完走前にトグルされていた場合
    // （データが揃っておらず空振りしている）も、ここで拾い直す。
    if (waveformVisible) setupWaveform();

    setupAnnotationUi();
    captionSelect = createCaptionSelectController({
      document,
      window,
      layer: captionPlate,
      wrapper,
      stage: previewStage,
      getOutputSize: () => outputSizePx(summary),
      getPlates: () => [...captionRows.values()].flatMap(row => {
        if (!row.caption) return [];
        const id = row.caption.source_cue_id || row.caption.sourceCueId || row.caption.id;
        if (!id) return [];
        return [{
          plate: row.plate,
          caption: row.caption,
          sourceId: id,
          index: captionIndexForCue(row.caption),
        }];
      }),
      getCaptionStyle: captionStyleForEdit,
      canModify: () => canModifyPreviewItems(),
      isOutputMode: () => isOutputMode,
      isDrawingTool: () => Boolean(window.akari?.annotationTool),
      onSelect: () => {
        if (selectedLayerId !== null) setLayerSelected(null);
        window.akari?.interaction?.clearSelection?.();
      },
      onSelectionChange: () => updateSelectionHint(),
      showHint,
      showWriteError,
      clearWriteError,
      isForeignControlAt: (x, y) => Boolean(layerControlAt(x, y)),
      fetch: (url, init) => (url === '/api/caption-write' ? historyTrackedFetch(url, init) : fetch(url, init)),
      refreshCaptions: refreshCaptionsFromServer,
      pauseForEdit: () => { if (isPlaying) pause(); },
    });
    window.akari = window.akari || {};
    window.akari.captionSelect = captionSelect;
    // 起動時点で編集モードは OFF。素材の選択・ドラッグを止めた状態から始める
    // （ここで呼ぶのは interaction バンドルの初期化後を保証するため）。
    setEditMode(false);

    showMessage(null);
  } catch (e) {
    showMessage(e.message);
  }
}

function applyFrameEngineSnapshot() {
  const snapshot = frameEnginePreview?.snapshot();
  if (!snapshot) return;
  totalDuration = snapshot.totalDuration;
  segments = snapshot.segments.map(segment => ({
    ...segment,
    ...(summary?.cuts?.[segment.index]?.src ? { src: summary.cuts[segment.index].src } : {}),
  }));
  seek.max = totalDuration;
  outputTime = engineRenderTime(totalDuration, fps, outputTime);
  frameEngineRequestedTime = outputTime;
  seek.value = outputTime;
  updateTimeLabel();
  updateSeekVisual();
}

const AUDIO_PRIORITY_DEBOUNCE_MS = 300;
const AUDIO_PRIORITY_INTERVAL_MS = 10_000;
let audioPriorityTimer;
function requestAudioPriority(t) {
  clearTimeout(audioPriorityTimer);
  if (!frameEngineEnabled || frameEnginePreview?.audioDebug().supply?.phase !== 'preparing') return;
  audioPriorityTimer = setTimeout(() => {
    if (frameEnginePreview?.audioDebug().supply?.phase !== 'preparing') return;
    fetch(api.audioPriority, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ t }),
    }).catch(error => console.debug('[preview] audio priority failed', error));
  }, AUDIO_PRIORITY_DEBOUNCE_MS);
}
if (frameEngineEnabled) setInterval(() => {
  if (isPlaying) requestAudioPriority(outputTime);
}, AUDIO_PRIORITY_INTERVAL_MS);

function updateAudioStatus() {
  if (!audioStatus) return;
  const supply = frameEngineEnabled ? frameEnginePreview?.audioDebug().supply : null;
  let message = '';
  if (supply?.phase === 'degraded') {
    message = `一部の音声を再生できません: ${supply.failed.join(', ')}`;
  } else if (supply?.gate?.holding) {
    message = `音声を待っています（${(supply.gate.heldMs / 1000).toFixed(1)} 秒）`;
  } else if (supply?.phase === 'preparing') {
    const ready = supply.ready.filter(key => supply.required.includes(key)).length;
    message = `音声を準備中 ${ready}/${supply.required.length}`;
  }
  if (audioStatus.textContent !== message) audioStatus.textContent = message;
  audioStatus.hidden = !message;
}

function requestAudioRefresh() {
  if (!frameEngineEnabled) return;
  audioRefreshNeeded = true;
  clearTimeout(audioRefreshTimer);
  audioRefreshTimer = setTimeout(refreshAudioSummary, 150);
}

async function refreshAudioSummary() {
  audioRefreshTimer = null;
  if (!frameEnginePreview || audioRefreshInFlight || !audioRefreshNeeded) return;
  audioRefreshNeeded = false;
  audioRefreshInFlight = true;
  const previous = summary;
  try {
    const response = await fetch(api.summary);
    if (!response.ok) throw new Error(await apiReadError(response, 'summary'));
    const next = await readPreviewSummary(response);
    if (summary !== previous) {
      audioRefreshNeeded = true;
      return;
    }
    summary = next;
    applySelectionState(selectionData, summary);
    window.akari.state.summary = summary;
    frameEnginePreview?.updateAudio(summary);
  } catch (error) {
    console.warn('[preview] audio summary refresh failed', error);
  } finally {
    audioRefreshInFlight = false;
    updateAudioStatus();
    if (audioRefreshNeeded) requestAudioRefresh();
  }
}

if (frameEngineEnabled) setInterval(updateAudioStatus, 250);

// --- P1-2: ステージ座標系をビデオ枠（出力フレーム矩形）に一致させる ---
// 正本は shell の updateStageScale（akari-preview-open-handler.ts）。stage / layer-container を
// 論理サイズ = 出力 px（overlay/layer の px 座標・字幕の px 指定が render-cut と同じ意味になる）
// にし、transform: scale(frameScale) で preview-stage の出力フレーム矩形へ写像する。
// preview-stage はペイン内へ output 比で fit し、その外側はペインの台紙色のまま残す。
let frameScale = 1;
// Web UI は px + clientWidth 実測を正本にする。wrapper（ペイン content box 全面）へ
// output 比を contain した寸法を preview-stage に与える。
function applyPreviewStageSize() {
  const os = outputSizePx(summary);
  const boxW = wrapper.clientWidth;
  const boxH = wrapper.clientHeight;
  if (!(boxW > 0) || !(boxH > 0)) {
    previewStage.style.width = '0px';
    previewStage.style.height = '0px';
    return;
  }
  const fit = Math.min(boxW / os.width, boxH / os.height);
  previewStage.style.width = `${os.width * fit}px`;
  previewStage.style.height = `${os.height * fit}px`;
}
// ミニマップ箱の縦横比も出力サイズへ追従させる（shell zoomMinimap と同じ式:
// akari-preview-open-handler.ts の aspectRatio>=1 分岐。基準辺 120px は従来の横長既定
// 120x67.5 を保つ値 — 16:9 では従来どおり 120x67.5 のまま、回帰なし）。
function applyMinimapAspectRatio() {
  const os = outputSizePx(summary);
  const ratio = os.width / os.height;
  const base = 120;
  minimap.style.width = `${ratio >= 1 ? base : base * ratio}px`;
  minimap.style.height = `${ratio >= 1 ? base / ratio : base}px`;
}
function computeOutputFrameRect() {
  return { x: 0, y: 0, width: previewStage.clientWidth, height: previewStage.clientHeight };
}
function updateStageScale() {
  applyPreviewStageSize();
  applyMinimapAspectRatio();
  const os = outputSizePx(summary);
  const rect = computeOutputFrameRect();
  const next = rect.width / os.width;
  frameScale = Number.isFinite(next) && next > 0 ? next : 1;
  for (const el of [stage, layerContainer, cutFxLayer]) {
    el.style.left = `${rect.x}px`;
    el.style.top = `${rect.y}px`;
    el.style.width = `${os.width}px`;
    el.style.height = `${os.height}px`;
    el.style.transformOrigin = '0 0';
    el.style.transform = `scale(${frameScale})`;
    // 断片の vw/vh 系単位の解決先（viewport-units.js）。ステージの論理サイズ = 出力サイズを
    // 変数として置き、書き出し（出力サイズちょうどの viewport）と同じ意味にする。
    window.akari?.viewportUnits?.applyStageVariables(el, os);
  }
  // 出力フレームの境界線。ペインが出力比より横長／縦長だと周囲が黒帯になり、断片の背景が
  // 「途中で黒く切れている」ように見える（実機報告 2026-08-07 — 実際はレターボックス）。
  // どこまでが書き出される範囲なのかを常に示す。線は transform で縮むぶんを打ち消しておく。
  stage.style.outline = `${(1 / (frameScale || 1)).toFixed(3)}px solid rgba(255,255,255,0.16)`;
  stage.style.outlineOffset = '0';
  globalThis.window?.akari?.captionSelect?.refresh?.();
}
updateStageScale();
new ResizeObserver(() => {
  updateStageScale();
  setupPenCanvas();
  pan = clampPan(pan);
  updateZoom();
}).observe(previewPane);

// clip.src はルート相対（/assets/foo.mp4）だが video.src は常に絶対 URL を返すため、
// 生の文字列比較では必ず不一致になり毎フレーム再代入 → 動画がロードし直され続ける
// （読み込み中スピナーが出っぱなし・実質再生不能）。解決後の URL で比較する。
function isSameVideoSource(el, src) {
  if (!src) return true;
  try {
    return el.src === new URL(src, document.baseURI).href;
  } catch {
    return el.src === src;
  }
}
function setVideoSourceIfChanged(el, src) {
  if (src && !isSameVideoSource(el, src)) el.src = src;
}

// 静止画区間へ入る: <video> は止めて隠す（音声グラフ(MediaElementAudioSourceNode)へ古い映像の
// 音が漏れないように、src はそのまま残して pause するだけ -- 要素は作り直さない）。<img> の
// src は画像なので currentTime 相当のシークは不要、一度セットしたら区間内は据え置きでよい。
function showStillImageForSegment(seg) {
  video.pause();
  video.style.display = 'none';
  const src = getVideoSource(timelineData, seg.index);
  setVideoSourceIfChanged(img, src);
  // '' の代入はインライン宣言を消すだけで、index.html のスタイルシート既定
  // `#preview-image { display: none; }` を打ち消さない（#preview-video 側は CSS に
  // display 指定が無いため '' で戻せる、という非対称に注意）。実機バグ報告
  // preview-server-still-image-never-shown（2026-08-17）の是正。
  img.style.display = 'block';
}
function showVideoBase() {
  img.style.display = 'none';
  video.style.display = '';
}

// --- Segments ---
function buildSegments() {
  if (!summary?.cuts) return;
  // 写像の構築は共有カーネル（timeline-map）に委譲し、ここでは既存 UI が使う
  // 旧フィールド名（index / inSec / outSec / speed / durationSec / isGap）へ写す。
  // outStart / outEnd が正で、トランジション重なり時は隣接 src が出力時間上重なる。
  // summary の公開 shape は renderer と同じ snake_case。共有 kernel の型付き表示 model へ渡す
  // 境界でだけ transitionOut に写し、summary 自体には camelCase を混在させない。
  const kernelCuts = summary.cuts.map(cut => ({
    ...cut,
    ...(cut.transition_out !== undefined ? { transitionOut: cut.transition_out } : {}),
  }));
  const built = buildTimelineMap(kernelCuts, { trackZ: track => track, fps });
  timelineMap = built;
  refreshCaptionClock();
  segments = built.segments.map(s => s.kind === 'gap'
    ? { index: -1, isGap: true, durationSec: s.outEnd - s.outStart, outStart: s.outStart, outEnd: s.outEnd }
    : {
        index: s.cutIndex, isGap: false, inSec: s.in, outSec: s.out, speed: s.speed || 1,
        ...(summary.cuts[s.cutIndex]?.src ? { src: summary.cuts[s.cutIndex].src } : {}),
        durationSec: s.outEnd - s.outStart, outStart: s.outStart, outEnd: s.outEnd, track: s.track ?? 0,
        // framing / freeze は再生時の見た目情報で写像には関与しないため、共有カーネルの
        // segment には無い。元 cuts から補う（contract-2026-08-02-preview-parity.md §2.4.2/2.4.3）。
        framing: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].framing : undefined,
        freeze: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].freeze : undefined,
        transform: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].transform : undefined,
        opacity: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].opacity : undefined,
        keyframes: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].keyframes : undefined,
        motion: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].motion : undefined,
        motionSource: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].motionSource : undefined,
        motionParents: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].motionParents : undefined,
        adjust: summary.cuts[s.cutIndex] ? summary.cuts[s.cutIndex].adjust : undefined,
      });
  // HTML-only compositions still have a clock: clamping to the empty cut map freezes all keyframes.
  totalDuration = (summary.overlays ?? []).reduce((end, overlay) => {
    const start = Number(overlay.start), duration = Number(overlay.duration);
    return Number.isFinite(start) && Number.isFinite(duration) && duration > 0 && overlay.enabled !== false
      ? Math.max(end, start + duration) : end;
  }, built.totalDuration);
  seek.max = totalDuration;
  updateTimeLabel();
  updateSeekVisual();
  // 初回描画・編集後の再読み込みのどちらでも framing を反映する（このタイミングは playbackLoop
  // が回っていないことがあるため個別に呼ぶ必要がある）。
  applyCutFramingVisual();
  cutFx.update();
}

// --- B-roll layers ---

// レイヤー1件の位置・サイズ・pivot・変形・切り抜きを一括で書く単一の正本（2026-08-06
// web-layer-placement-parity）。shell の updateStageScale レイヤーループと同じ中心基準へ統一
// した: 箱は「クロップ矩形の中心を (outputWidth/2+x, outputHeight/2+y) に置く」
// （left/top = outputSize/2+x,y・width/height = videoWidth/Height×scale）。以前は「要素の
// 自然位置 + translate(x,y) scale(s)」という Web 独自の基準だった（crop 導入前からの既知差分
// として contract §2.4.1 に記載されていたもの。shell/render-cut と数値が一致しない原因だった
// というオーナー実機報告を受けて解消した）。setupLayers の初期描画・loadedmetadata・ドラッグ
// 移動・クロップハンドル・パースパネルの全呼び出し元がこの一本だけを経由する（以前は 2 箇所が
// 個別に `translate() scale() rotate()` を書いており、perspective 追加時にどちらか一方だけ
// 書き換えて drift する危険があった）。crop→scale→perspective→rotate→opacity→overlay の適用順
// （render-cut/src/layers.mjs）どおり、matrix3d は innermost（最右）に追記する。perspective の
// 箱はクロップ矩形の描画済み（scale 込み）px サイズ -- scale はもはや別関数ではなく箱サイズへ
// 焼き込むため、shell と同じ box 単位になった（layer-perspective-visual.js のコメント参照）。
function applyLayerLayout(el, x, y, scale, rotate) {
  const os = outputSizePx(summary);
  const scaleX = Number(el.dataset.layerScaleX) || scale;
  const scaleY = Number(el.dataset.layerScaleY) || scale;
  el.style.left = `${os.width / 2 + x}px`;
  el.style.top = `${os.height / 2 + y}px`;
  const crop = cropOf(el);
  const pivotXPct = (crop.x + crop.w / 2) * 100;
  const pivotYPct = (crop.y + crop.h / 2) * 100;
  el.style.transformOrigin = `${pivotXPct}% ${pivotYPct}%`;
  el.style.clipPath = (crop.x > 0 || crop.y > 0 || crop.w < 1 || crop.h < 1)
    ? `inset(${crop.y * 100}% ${Math.max(0, (1 - crop.x - crop.w)) * 100}% ${Math.max(0, (1 - crop.y - crop.h)) * 100}% ${crop.x * 100}%)`
    : '';
  let transform = `translate(-${pivotXPct}%, -${pivotYPct}%) rotate(${rotate}deg)`;
  const intrinsic = layerIntrinsicSize(el);
  if (intrinsic.width > 0 && intrinsic.height > 0) {
    el.style.width = `${intrinsic.width * scaleX}px`;
    el.style.height = `${intrinsic.height * scaleY}px`;
    const boxWidthPx = crop.w * intrinsic.width * scaleX;
    const boxHeightPx = crop.h * intrinsic.height * scaleY;
    const visual = computeLayerPerspectiveVisual(perspectiveOf(el), boxWidthPx, boxHeightPx);
    if (visual) transform += ` ${visual.transformFunction}`;
  }
  el.style.transform = transform;
}

function setupLayers() {
  const layers = summary?.layers ?? [];
  for (const [index, layer] of layers.entries()) {
    if (layer.kind === 'filter') {
      if (frameEngineEnabled) continue;
      const el = document.createElement('div');
      el.dataset.layerId = String(layer.id);
      el.dataset.layerKind = 'filter';
      el.style.position = 'absolute';
      el.style.inset = '0';
      el.style.pointerEvents = 'none';
      const type = layer.filter?.type;
      if (type === 'invert') el.style.backdropFilter = 'invert(1)';
      if (type === 'saturation') el.style.backdropFilter = `saturate(${Number(layer.filter.value) || 0})`;
      setAdjustBaseFilter(el, layer.adjust);
      el.style.display = 'none';
      layerContainer.appendChild(el);
      layerVideos.push({ el, layer, index, visible: false, loaded: true, isFilter: true });
      continue;
    }
    if (!layer.src) continue;
    const layerIsImage = isImageLayer(layer);
    const el = document.createElement(layerIsImage ? 'img' : 'video');
    if (layerIsImage) {
      // 画像レイヤー（司令塔裁定3）: <video> 固有の
      // videoWidth/videoHeight/readyState/paused/play/pause/load を <img> インスタンス自身に薄い
      // ファサードとして生やし、以降の配置・crop・アルファ実測・遅延ロード（layer-lazy-load.js）
      // などの既存コード（video 用に書かれたレール）を無改修のまま乗せる。videoWidth/
      // videoHeight/readyState は都度評価する getter にする（ロード完了前後で値が変わる、
      // video の同名プロパティと同じ性質）。
      Object.defineProperty(el, 'videoWidth', { get: () => el.naturalWidth });
      Object.defineProperty(el, 'videoHeight', { get: () => el.naturalHeight });
      Object.defineProperty(el, 'readyState', {
        get: () => (el.complete && el.naturalWidth > 0) ? HTMLMediaElement.HAVE_ENOUGH_DATA : 0,
      });
      // index.html の `#layer-container video { position: absolute; object-fit: contain; }`
      // 相当を img にもインラインで適用する（video は既存 CSS ルールのままで無改修 --
      // index.html はこのタスクの所有ファイルではないため、img 分だけここで直接補う）。
      el.style.position = 'absolute';
      el.style.objectFit = 'contain';
      // 静止画に「再生中」は無い: syncLayers() の play()/pause() 呼び出しを無害な no-op として
      // 吸収する。load() は releaseLayerMedia()（layer-lazy-load.js）が呼ぶため同様に no-op。
      el.paused = true;
      el.play = () => Promise.resolve();
      el.pause = () => {};
      el.load = () => {};
      // video の 'loadedmetadata'（サイズ確定）と 'loadeddata'（updateLayerSelectBox の再試行
      // リスナー）を img の 'load' 1本から合成発火する。
      el.addEventListener('load', () => {
        el.dispatchEvent(new Event('loadedmetadata'));
        el.dispatchEvent(new Event('loadeddata'));
      });
    } else {
      el.preload = 'none';
      el.muted = true;
      el.playsInline = true;
      el.crossOrigin = 'anonymous';
    }
    // サイドカーが無い案件（--no-preview-proxy で焼いた等）は 404 で error になる。
    // その場合だけ非表示にして知らせる（黒板で映像を覆わないため）
    el.addEventListener('error', () => {
      const lv = layerVideos.find(x => x.el === el);
      // src 解放後に遅れて届く中断イベントは 404 扱いしない。実ロード中の失敗だけを
      // 恒久 unplayable にし、その場で解放して以後の先読みでも再試行しない。
      if (!lv?.loaded) return;
      const failedSrc = el.currentSrc || el.src;
      markLayerUnplayable(lv);
      lv.visible = false;
      el.style.display = 'none';
      console.warn('[preview] レイヤーを再生できません（プレビュー用サイドカーを確認）', layer.id, failedSrc);
    });
    // 一時停止中は syncLayers がシーク時にしか走らない。読み込みがそれより遅いと
    // 「窓の中なのに出ない」まま次の操作まで固まるので、メタデータ到着で貼り直す
    el.addEventListener('loadedmetadata', () => syncLayers(outputTime));
    el.dataset.layerId = layer.id;
    el.style.display = 'none';
    el.style.opacity = String(layer.opacity ?? 1);
    if (layer.blend) el.style.mixBlendMode = layer.blend;
    if (!frameEngineEnabled) {
      const adjustVisual = computeAdjustCssVisual(layer.adjust);
      if (adjustVisual) {
        el.dataset.akariAdjustFilter = adjustVisual.filter;
        el.style.filter = adjustVisual.filter;
      }
    }
    el.dataset.layerX = layer.transform?.x || 0;
    el.dataset.layerY = layer.transform?.y || 0;
    el.dataset.layerScale = layer.transform?.scale || 1;
    if (layer.transform?.scaleX !== undefined) el.dataset.layerScaleX = String(layer.transform.scaleX);
    if (layer.transform?.scaleY !== undefined) el.dataset.layerScaleY = String(layer.transform.scaleY);
    el.dataset.layerRotate = layer.transform?.rotate || 0;
    const crop = layer.crop;
    const cropW = crop && Number.isFinite(crop.w) && crop.w > 0 ? crop.w : 1;
    const cropH = crop && Number.isFinite(crop.h) && crop.h > 0 ? crop.h : 1;
    el.dataset.layerCropX = String(crop && Number.isFinite(crop.x) ? crop.x : 0);
    el.dataset.layerCropY = String(crop && Number.isFinite(crop.y) ? crop.y : 0);
    el.dataset.layerCropW = String(cropW);
    el.dataset.layerCropH = String(cropH);
    const perspectiveCorners = layer.perspective && Array.isArray(layer.perspective.corners) ? layer.perspective.corners : null;
    if (perspectiveCorners) el.dataset.layerPerspectiveCorners = JSON.stringify(perspectiveCorners);
    // width/height と perspective の箱サイズは videoWidth/Height を要するため、メタデータ到着
    // （loadedmetadata）のたびに必ず呼び直す -- 初期呼び出しはメタデータ未着で left/top/
    // transform-origin/clip-path だけが決まる（display:none のため見た目に影響しない）。
    const relayout = () => applyLayerLayout(
      el, Number(el.dataset.layerX) || 0, Number(el.dataset.layerY) || 0,
      Number(el.dataset.layerScale) || 1, Number(el.dataset.layerRotate) || 0,
    );
    relayout();
    el.addEventListener('loadedmetadata', relayout);
    // elementsFromPoint のヒット対象にする（実際の当たり判定は wrapper の capture 側）
    el.style.pointerEvents = 'auto';
    el.style.cursor = 'move';
    // 編集適用の再構築（要素作り直し）をまたいで選択を保つ
    if (selectedLayerId !== null && layer.id === selectedLayerId) el.classList.add('layer-selected');
    layerContainer.appendChild(el);
    layerVideos.push({ el, layer, index, visible: false, loaded: false });
  }
  // 起動時は seekTo/playbackLoop がまだ走っていないため、0 秒付近の先読みをここで始める。
  syncLayers(outputTime);
}

function noteVideoFxFailure(effects) {
  if (effects?.look) videoFxFailedIndicators.add('LUT');
  if (effects?.chromaKey) videoFxFailedIndicators.add('クロマキー');
  if (!indicatorPopup.hidden) renderIndicators();
}

function mountVideoFxRail(media, role, initialEffects) {
  try {
    const testOptions = window.__akariVideoFxTestOptions ?? {};
    const rail = window.AkariVideoFx.createRail({
      media,
      role,
      forceFailure: Boolean(testOptions.forceFailure),
      forceWebGl1: Boolean(testOptions.forceWebGl1),
      onStateChange: event => {
        if (event.status === 'failed') {
          noteVideoFxFailure(videoFxRailMeta.get(event.rail)?.effects ?? initialEffects);
        } else if (event.status === 'ready') {
          renderVideoFx(outputTime);
        }
      },
    });
    // createRail inserts immediately. Keep unconfigured or not-yet-decodable media from exposing
    // the canvas's intrinsic 300x150 surface before the first successful render synchronizes style.
    rail.canvas.style.display = 'none';
    videoFxRailMeta.set(rail, { effects: initialEffects ?? {}, key: null });
    videoFxRails.push(rail);
    return rail;
  } catch (error) {
    console.warn('[preview] video FX rail unavailable; continuing native playback', role, error);
    noteVideoFxFailure(initialEffects);
    return null;
  }
}

function configureVideoFxRail(rail, key, effects) {
  if (!rail) return;
  const meta = videoFxRailMeta.get(rail);
  if (!meta || meta.key === key) return;
  meta.key = key;
  meta.effects = effects;
  void rail.configure(effects);
}

function disposeVideoFx() {
  for (const rail of videoFxRails) rail.dispose();
  videoFxRails = [];
  videoFxRailMeta.clear();
  baseVideoFxRail = null;
  transitionVideoFxRail = null;
  stillVideoFxRail = null;
  for (const entry of layerVideos) entry.fxRail = null;
}

function setupVideoFx() {
  disposeVideoFx();
  videoFxFailedIndicators.clear();
  const config = summary?.videoFx;
  const sourceEffects = Object.values(config?.sources ?? {});
  const firstClipLook = (summary?.cuts ?? []).map((_cut, index) => clipLookForCut(summary, index)).find(Boolean) ?? null;
  const hasBaseVideoFx = Boolean(firstClipLook || config?.look || sourceEffects.length > 0);
  const representativeEffects = hasBaseVideoFx ? {
    ...(firstClipLook || config?.look ? { look: firstClipLook || config.look } : {}),
    ...(sourceEffects[0] ? { chromaKey: sourceEffects[0] } : {}),
  } : null;

  if (hasBaseVideoFx) {
    baseVideoFxRail = mountVideoFxRail(video, 'source', representativeEffects);
    transitionVideoFxRail = mountVideoFxRail(transitionVideo, 'transition', representativeEffects);
    stillVideoFxRail = mountVideoFxRail(img, 'still', representativeEffects);
  }
  for (const entry of layerVideos) {
    const effects = entry.isFilter ? null : layerChromaEffects(entry.layer);
    entry.fxRail = effects
      ? mountVideoFxRail(entry.el, `layer:${entry.layer.id}`, effects) : null;
    if (entry.fxRail) {
      configureVideoFxRail(entry.fxRail, `layer:${entry.layer.id}`, effects);
      for (const eventName of ['loadeddata', 'loadedmetadata', 'seeked', 'load']) {
        entry.el.addEventListener(eventName, () => renderVideoFx(outputTime));
      }
    }
  }

  window.akari.videoFx = Object.freeze({
    rails: videoFxRails,
    inspect: () => videoFxRails.map(rail => rail.inspect()),
  });
  if (!indicatorPopup.hidden) renderIndicators();
  renderVideoFx(outputTime);
}

function renderVideoFx(timelineTime) {
  if (!videoFxRails.length) return;
  const segment = getActiveSegment(timelineTime);
  const baseEffects = segment?.index >= 0 ? sourceEffectsForCut(summary, segment.index) : {};
  const baseKey = `base:${segment?.index ?? 'gap'}`;
  configureVideoFxRail(baseVideoFxRail, baseKey, baseEffects);
  configureVideoFxRail(stillVideoFxRail, `${baseKey}:still`,
    segment?.index >= 0 ? sourceEffectsForCut(summary, segment.index, false) : {});
  baseVideoFxRail?.render(timelineTime);
  stillVideoFxRail?.render(timelineTime);

  const transitionWindow = (timelineMap.transitionWindows ?? [])
    .find(candidate => timelineTime >= candidate.start && timelineTime < candidate.end);
  const incomingCutIndex = transitionWindow?.incoming?.cutIndex;
  const transitionEffects = incomingCutIndex >= 0 ? sourceEffectsForCut(summary, incomingCutIndex) : {};
  configureVideoFxRail(transitionVideoFxRail, `transition:${incomingCutIndex ?? 'none'}`, transitionEffects);
  transitionVideoFxRail?.render(timelineTime);

  for (const entry of layerVideos) entry.fxRail?.render(timelineTime);
}

for (const media of [video, transitionVideo, img]) {
  for (const eventName of ['loadeddata', 'loadedmetadata', 'seeked', 'load']) {
    media.addEventListener(eventName, () => renderVideoFx(outputTime));
  }
}

function syncLayers(t) {
  for (const lv of layerVideos) {
    const l = lv.layer;
    if (lv.isFilter) {
      const shouldShow = t >= (l.t ?? 0) && t < (l.t ?? 0) + (l.duration ?? 0);
      lv.el.style.display = shouldShow ? 'block' : 'none';
      lv.visible = shouldShow;
      continue;
    }
    syncLayerLazyLoad(lv, t, () => resolveMediaUrl(layerPlaybackPath(l)), {
      mediaIdle: frameEngineEnabled,
    });
    const inTimeWindow = t >= (l.t ?? 0) && t < (l.t ?? 0) + (l.duration ?? 0);
    // メタデータ前に出すと最初のフレームが黒板になるので、読めてから出す（shell と同じ規約）
    const shouldShow = frameEngineEnabled ? inTimeWindow : lv.loaded && !lv.unplayable
      && lv.el.readyState >= HTMLMediaElement.HAVE_METADATA && inTimeWindow;
    if (shouldShow !== lv.visible) {
      lv.el.style.display = shouldShow ? 'block' : 'none';
      lv.visible = shouldShow;
      if (!frameEngineEnabled && !shouldShow && !lv.el.paused) lv.el.pause();
      if (selectedLayerId !== null && lv.layer.id === selectedLayerId) {
        if (shouldShow) lv.opaqueBox = frameEngineEnabled ? null : undefined; // 表示時点で枠を更新する
        updateLayerSelectBox();
      }
    }
    if (shouldShow) {
      const localT = t - (l.t ?? 0);
      // layers[].keyframes（transform/crop/perspective のアニメーション。
      // contract-2026-08-09-transform-keyframes-v0.md）: dataset を書き換えてから
      // applyLayerLayout を呼び直す -- crop pivot / clip-path / matrix3d の描画コードは
      // 既存のものをそのまま再利用する。keyframes の無いレイヤー（大多数）は
      // Array.isArray チェックで弾かれ、コストが増えない。
      if (Array.isArray(l.keyframes) && l.keyframes.length >= 2) {
        const resolved = computeLayerKeyframesVisual(l.keyframes, localT);
        if (resolved) {
          if (resolved.transform) {
            lv.el.dataset.layerX = String(resolved.transform.x);
            lv.el.dataset.layerY = String(resolved.transform.y);
            const axes = interpolateTransformKeyframes(l.keyframes, localT, { statics: l.transform ?? {} });
            lv.el.dataset.layerScale = String(resolved.transform.scale);
            if (axes.scaleX !== undefined) lv.el.dataset.layerScaleX = String(axes.scaleX);
            else delete lv.el.dataset.layerScaleX;
            if (axes.scaleY !== undefined) lv.el.dataset.layerScaleY = String(axes.scaleY);
            else delete lv.el.dataset.layerScaleY;
            lv.el.dataset.layerRotate = String(resolved.transform.rotate);
          }
          if (resolved.crop) {
            lv.el.dataset.layerCropX = String(resolved.crop.x);
            lv.el.dataset.layerCropY = String(resolved.crop.y);
            lv.el.dataset.layerCropW = String(resolved.crop.w);
            lv.el.dataset.layerCropH = String(resolved.crop.h);
          }
          if (resolved.perspective) {
            lv.el.dataset.layerPerspectiveCorners = JSON.stringify(resolved.perspective.corners);
          }
          if (resolved.transform || resolved.crop || resolved.perspective) {
            applyLayerLayout(
              lv.el, Number(lv.el.dataset.layerX) || 0, Number(lv.el.dataset.layerY) || 0,
              Number(lv.el.dataset.layerScale) || 1, Number(lv.el.dataset.layerRotate) || 0,
            );
          }
        }
      }
      if (l.motion || l.motionSource || Array.isArray(l.keyframes)) {
        const state = window.akari.itemMotion.evaluateOverlayMotion({ ...l, start: l.t,
          keyframeUnit: 'seconds' }, t, fps);
        lv.el.dataset.layerX = String(state.x);
        lv.el.dataset.layerY = String(state.y);
        lv.el.dataset.layerScale = String(state.scale);
        lv.el.dataset.layerScaleX = String(state.scaleX);
        lv.el.dataset.layerScaleY = String(state.scaleY);
        lv.el.dataset.layerRotate = String(state.rotate);
        lv.el.style.opacity = String(state.opacity);
        lv.el.style.clipPath = window.akari.itemMotion.motionRevealCss(state);
        applyLayerLayout(lv.el, state.x, state.y, state.scale, state.rotate);
      }
      // 再生中は下地と同じデッドバンドを使う。複数・高負荷のレイヤーほど小刻みな補正が
      // デコードを圧迫するため、フレーム精度よりシーク完了を優先する。一時停止中は目標が
      // 動かないので従来どおり精密に合わせる。
      if (!frameEngineEnabled) {
        const tolerance = isPlaying ? SYNC_DEADBAND_SEC : 0.001;
        if (!lv.el.seeking) syncMediaCurrentTime(lv.el, localT, tolerance);
        if (isPlaying && lv.el.paused) void lv.el.play().catch(() => undefined);
        else if (!isPlaying && !lv.el.paused) lv.el.pause();
      }
    }
  }
}

// --- レイヤー（ベイクテロップ / B-roll）のクリック選択 + ドラッグ移動 ---
// shell の CF-select と同じ書き込み契約: 確定（pointerup）時のみ layers[].transform へ
// merge して PUT（サーバ側 lint ゲート）。ベイクテロップの文字はベイク済み映像のため
// プレビューでは編集できない（ATF を直して再ベイク）— ここで提供するのは移動のみ。
// リサイズ / 回転ハンドルは未実装（shell のみ）。
let selectedLayerId = null;

// 選択枠。ベイクテロップは全面サイズの透明動画なので、要素の箱ではなく
// アルファ実測した不透明領域（コンテンツ）へフィットさせる
const layerSelectBox = document.createElement('div');
layerSelectBox.id = 'layer-select-box';
layerSelectBox.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:1000;';
const layerSelectRect = document.createElement('div');
layerSelectRect.style.cssText = 'position:absolute;border:2px solid #4da3ff;box-shadow:0 0 0 1px rgba(0,0,0,0.35);border-radius:2px;';
layerSelectBox.appendChild(layerSelectRect);

const layerAlphaCanvas = document.createElement('canvas');
function layerAlphaCtx() {
  return layerAlphaCanvas.getContext('2d', { willReadFrequently: true });
}

// 現フレームの不透明ピクセルのバウンディングボックス（要素ローカル論理 px）。
// 縮小キャンバスで走査するので誤差は数 px。全透明・未ロードは null（= 全体にフォールバック）
function measureLayerOpaqueBox(el) {
  try {
    const { width: vw, height: vh } = layerIntrinsicSize(el);
    if (!(vw > 0 && vh > 0) || el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null;
    const shrink = Math.min(1, 320 / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * shrink));
    const h = Math.max(1, Math.round(vh * shrink));
    layerAlphaCanvas.width = w;
    layerAlphaCanvas.height = h;
    const ctx = layerAlphaCtx();
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(el, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] > 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    const sx = el.offsetWidth / w;
    const sy = el.offsetHeight / h;
    const pad = 3;
    return {
      x: minX * sx - pad,
      y: minY * sy - pad,
      w: (maxX - minX + 1) * sx + pad * 2,
      h: (maxY - minY + 1) * sy + pad * 2,
    };
  } catch {
    return null;
  }
}

// クリック地点のアルファ値（0-255）。透明部分のクリックを素通しさせるための当たり判定。
// transform（translate/scale/rotate・origin はクロップ矩形の中心 — crop 無しなら要素中心と一致）
// の逆写像で要素ローカルへ戻す
function layerLocalPointAt(el, clientX, clientY) {
  try {
    const contRect = layerContainer.getBoundingClientRect();
    if (!(contRect.width > 0) || !(layerContainer.offsetWidth > 0)) return null;
    const viewScale = contRect.width / layerContainer.offsetWidth; // frameScale × zoom
    const px = (clientX - contRect.left) / viewScale;
    const py = (clientY - contRect.top) / viewScale;
    const crop = cropOf(el);
    const cx = el.offsetLeft + (crop.x + crop.w / 2) * el.offsetWidth;
    const cy = el.offsetTop + (crop.y + crop.h / 2) * el.offsetHeight;
    const computed = getComputedStyle(el).transform;
    const m = computed && computed !== 'none' ? new DOMMatrix(computed) : new DOMMatrix();
    const p = m.inverse().transformPoint(new DOMPoint(px - cx, py - cy));
    const lx = p.x + cx - el.offsetLeft;
    const ly = p.y + cy - el.offsetTop;
    return { x: lx, y: ly };
  } catch {
    return null;
  }
}

function layerGeometryHitAt(el, clientX, clientY) {
  const point = layerLocalPointAt(el, clientX, clientY);
  if (!point || !(el.offsetWidth > 0) || !(el.offsetHeight > 0)) return false;
  const crop = cropOf(el);
  return point.x >= crop.x * el.offsetWidth
    && point.x < (crop.x + crop.w) * el.offsetWidth
    && point.y >= crop.y * el.offsetHeight
    && point.y < (crop.y + crop.h) * el.offsetHeight;
}

function layerAlphaAt(el, clientX, clientY) {
  try {
    const { width: vw, height: vh } = layerIntrinsicSize(el);
    if (!(vw > 0 && vh > 0) || el.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return 255;
    const point = layerLocalPointAt(el, clientX, clientY);
    if (!point) return 255;
    const { x: lx, y: ly } = point;
    if (lx < 0 || ly < 0 || lx >= el.offsetWidth || ly >= el.offsetHeight) return 0;
    const vx = Math.min(vw - 1, Math.floor(lx * vw / el.offsetWidth));
    const vy = Math.min(vh - 1, Math.floor(ly * vh / el.offsetHeight));
    layerAlphaCanvas.width = 1;
    layerAlphaCanvas.height = 1;
    const ctx = layerAlphaCtx();
    ctx.clearRect(0, 0, 1, 1);
    ctx.drawImage(el, vx, vy, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[3];
  } catch {
    return 255; // 計測できない環境では従来どおり要素の箱で当てる
  }
}

function updateLayerSelectBox() {
  if (!layerSelectBox.parentElement) layerContainer.appendChild(layerSelectBox);
  const lv = layerVideos.find(v => selectedLayerId !== null && v.layer.id === selectedLayerId);
  if (!lv || lv.el.style.display === 'none') {
    layerSelectBox.style.display = 'none';
    positionLayerCropToggle(null);
    positionLayerPerspectiveToggle(null);
    return;
  }
  const el = lv.el;
  if (frameEngineEnabled) {
    const intrinsic = layerIntrinsicSize(el);
    if (!(intrinsic.width > 0 && intrinsic.height > 0)) {
      layerSelectBox.style.display = 'none';
      positionLayerCropToggle(null);
      positionLayerPerspectiveToggle(null);
      return;
    }
    lv.opaqueBox = null;
  }
  // undefined = 未計測。フレーム未着ならまだ測れない — 全面フォールバック枠を
  // 一瞬見せず（移動確定後の再構築でチラつく実害）、フレーム到着後に測ってから出す
  if (lv.opaqueBox === undefined) {
    if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
      lv.opaqueBox = measureLayerOpaqueBox(el);
    } else {
      layerSelectBox.style.display = 'none';
      el.addEventListener('loadeddata', () => updateLayerSelectBox(), { once: true });
      return;
    }
  }
  layerSelectBox.style.display = 'block';
  layerSelectBox.style.left = `${el.offsetLeft}px`;
  layerSelectBox.style.top = `${el.offsetTop}px`;
  layerSelectBox.style.width = `${el.offsetWidth}px`;
  layerSelectBox.style.height = `${el.offsetHeight}px`;
  layerSelectBox.style.transform = el.style.transform || '';
  // ㉔ pivot はクロップ矩形の中心（crop 無しなら 50%/50% = 従来どおり）— el 自身の
  // transform-origin（applyLayerLayout が設定）をそのまま流用する。
  layerSelectBox.style.transformOrigin = el.style.transformOrigin || '50% 50%';
  const naturalBox = lv.opaqueBox ?? { x: 0, y: 0, w: el.offsetWidth, h: el.offsetHeight };
  // クロップ窓（要素ローカル px = videoWidth/Height×scale。applyLayerLayout が width/height に
  // scale を焼き込むため el.offsetWidth はネイティブ px と一致しない — measureLayerOpaqueBox /
  // layerAlphaAt も el.offsetWidth 相対の比率で換算しており、この関数と単位が揃っているので
  // そのまま交差計算できる）と不透明領域の交差 = 実際に見えている範囲。
  const crop = cropOf(el);
  const cropBoxPx = {
    x: crop.x * el.offsetWidth, y: crop.y * el.offsetHeight,
    w: crop.w * el.offsetWidth, h: crop.h * el.offsetHeight,
  };
  const ix0 = Math.max(naturalBox.x, cropBoxPx.x);
  const iy0 = Math.max(naturalBox.y, cropBoxPx.y);
  const ix1 = Math.min(naturalBox.x + naturalBox.w, cropBoxPx.x + cropBoxPx.w);
  const iy1 = Math.min(naturalBox.y + naturalBox.h, cropBoxPx.y + cropBoxPx.h);
  const r = (ix1 > ix0 && iy1 > iy0) ? { x: ix0, y: iy0, w: ix1 - ix0, h: iy1 - iy0 } : cropBoxPx;
  layerSelectRect.style.left = `${r.x}px`;
  layerSelectRect.style.top = `${r.y}px`;
  layerSelectRect.style.width = `${r.w}px`;
  layerSelectRect.style.height = `${r.h}px`;
  const layerModifiable = canModifyLayer(el.dataset.layerId);
  layerSelectRect.style.borderStyle = layerModifiable ? 'solid' : 'dashed';
  if (layerModifiable) {
    positionLayerCropToggle(el);
    positionLayerPerspectiveToggle(el);
    layerPerspectiveToggle.style.borderColor = layerPerspectiveNow(el) ? '#ffb84d' : '#4da3ff';
  } else {
    positionLayerCropToggle(null);
    positionLayerPerspectiveToggle(null);
  }
}

function setLayerSelected(id) {
  if (id !== null) {
    globalThis.window?.akari?.captionSelect?.clearSelection?.();
    window.akari?.interaction?.clearSelection?.();
  }
  if (cropModeActive) setCropMode(false);
  if (perspectivePanelOpen) setPerspectivePanelOpen(false);
  activePerspectivePreset = null;
  for (const button of layerPerspectivePresetButtons) {
    button.style.background = 'rgba(255,255,255,0.06)';
    button.style.color = '#cfe6ff';
  }
  selectedLayerId = id;
  for (const lv of layerVideos) {
    const on = id !== null && lv.layer.id === id;
    lv.el.classList.toggle('layer-selected', on);
    if (on) lv.opaqueBox = undefined; // 選択時点のフレームで測り直す（updateLayerSelectBox が遅延計測）
  }
  updateLayerSelectBox();
  updateSelectionHint();
}

// --- ㉔ クロップモード（2026-08-06 オーナー裁定: shell/Web 両面）---
// 移動と操作が衝突しないための排他モード切替。8 方向ハンドルで layers[].crop
// （0..1 正規化・ソースフレーム相対）を編集し、確定（pointerup）時のみ書き戻す。
let cropModeActive = false;
// 画面クライアント座標 → ソースフレーム正規化座標（0..1）の逆写像。layerRectForVideoRect の逆
// （shell の layerVideoPointForPivot と同型）。pivotFrac はソースフレーム正規化座標（クロップ
// ハンドルは常に全面中心 {0.5,0.5} を使う -- shell と同じ規約。呼び出し元 fullPivot 参照）。
function fractionForClient(el, transform, pivotFrac, clientX, clientY) {
  const contRect = layerContainer.getBoundingClientRect();
  if (!(contRect.width > 0)) return null;
  const viewScale = contRect.width / layerContainer.offsetWidth;
  const px = (clientX - contRect.left) / viewScale;
  const py = (clientY - contRect.top) / viewScale;
  const os = outputSizePx(summary);
  const { width: vw, height: vh } = layerIntrinsicSize(el);
  if (!(vw > 0 && vh > 0)) return null;
  const pivotPx = { x: pivotFrac.x * vw, y: pivotFrac.y * vh };
  const dx = px - (os.width / 2 + transform.x);
  const dy = py - (os.height / 2 + transform.y);
  const rad = -transform.rotate * Math.PI / 180;
  const rx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ry = dx * Math.sin(rad) + dy * Math.cos(rad);
  const lx = rx / (transform.scaleX ?? transform.scale ?? 1) + pivotPx.x;
  const ly = ry / (transform.scaleY ?? transform.scale ?? 1) + pivotPx.y;
  return { x: lx / vw, y: ly / vh };
}

const layerCropBox = document.createElement('div');
layerCropBox.id = 'layer-crop-box';
layerCropBox.setAttribute('data-akari-interaction', '1');
layerCropBox.style.cssText = 'position:absolute;pointer-events:none;display:none;z-index:1001;overflow:hidden;outline:1px dashed rgba(255,255,255,0.5);';
const layerCropRect = document.createElement('div');
layerCropRect.style.cssText = 'position:absolute;box-sizing:border-box;outline:1.5px solid #4da3ff;box-shadow:0 0 0 2000px rgba(0,0,0,0.45);pointer-events:none;';
layerCropBox.appendChild(layerCropRect);
const CROP_HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CROP_HANDLE_POS = {
  nw: { top: '0', left: '0', cursor: 'nwse-resize' },
  n: { top: '0', left: '50%', cursor: 'ns-resize' },
  ne: { top: '0', left: '100%', cursor: 'nesw-resize' },
  e: { top: '50%', left: '100%', cursor: 'ew-resize' },
  se: { top: '100%', left: '100%', cursor: 'nwse-resize' },
  s: { top: '100%', left: '50%', cursor: 'ns-resize' },
  sw: { top: '100%', left: '0', cursor: 'nesw-resize' },
  w: { top: '50%', left: '0', cursor: 'ew-resize' },
};
const layerCropHandleElements = CROP_HANDLE_DIRS.map(dir => {
  const h = document.createElement('div');
  const pos = CROP_HANDLE_POS[dir];
  h.dataset.akariCropHandle = dir;
  h.setAttribute('data-akari-interaction', '1');
  h.style.cssText = `position:absolute;width:12px;height:12px;margin:-6px;box-sizing:border-box;border:1.5px solid #4da3ff;border-radius:2px;background:#fff;pointer-events:auto;top:${pos.top};left:${pos.left};cursor:${pos.cursor};`;
  layerCropRect.appendChild(h);
  return h;
});
const layerCropToggle = document.createElement('div');
layerCropToggle.id = 'layer-crop-toggle';
layerCropToggle.title = 'クロップモード切替 (Esc で終了)';
layerCropToggle.textContent = '⛶';
layerCropToggle.setAttribute('data-akari-interaction', '1');
layerCropToggle.style.cssText = 'position:absolute;display:none;width:22px;height:22px;box-sizing:border-box;border-radius:4px;border:1px solid #4da3ff;background:rgba(20,20,20,0.85);color:#cfe6ff;font-size:13px;line-height:20px;text-align:center;cursor:pointer;pointer-events:auto;user-select:none;z-index:1002;';

function positionLayerCropToggle(el) {
  if (!layerCropToggle.parentElement) layerContainer.appendChild(layerCropToggle);
  if (!el) {
    layerCropToggle.style.display = 'none';
    return;
  }
  layerCropToggle.style.display = 'flex';
  layerCropToggle.style.alignItems = 'center';
  layerCropToggle.style.justifyContent = 'center';
  // 箱の上端がキャンバス上端に近いと「箱の外側・上」が画面外へはみ出す。0 未満にはせず、
  // 収まらないときは箱の内側上端へフォールバックする。
  const box = cropModeActive ? layerCropBox : el;
  layerCropToggle.style.left = `${box.offsetLeft + box.offsetWidth + 4}px`;
  layerCropToggle.style.top = `${Math.max(4, box.offsetTop - 26)}px`;
}

function updateLayerCropBox() {
  if (!layerCropBox.parentElement) layerContainer.appendChild(layerCropBox);
  const lv = layerVideos.find(v => selectedLayerId !== null && v.layer.id === selectedLayerId);
  const intrinsic = lv ? layerIntrinsicSize(lv.el) : null;
  if (!cropModeActive || !lv || lv.el.style.display === 'none' || !(intrinsic?.width > 0)) {
    layerCropBox.style.display = 'none';
    return;
  }
  const el = lv.el;
  const transform = layerTransformOf(el);
  const crop = cropOf(el);
  const { width: vw, height: vh } = intrinsic;
  // pivot は実合成と同じ「現在のクロップ矩形の中心」（applyLayerLayout の transform-origin と
  // 同じ値。ネイティブ px 空間）を使う（2026-08-06 crop-handle-anchor-fix 以前は全面中心固定の
  // 近似だったが、それだと錨補正後の transform.x/y と噛み合わず外枠が編集中にドリフトして見える
  // ため、実際の合成 pivot と統一した — shell の updateLayerCropBox と同型の判断）。
  const cropPivot = { x: (crop.x + crop.w / 2) * vw, y: (crop.y + crop.h / 2) * vh };
  const outer = layerRectForVideoRect(summary, transform, { x: 0, y: 0, w: vw, h: vh }, cropPivot);
  const inner = layerRectForVideoRect(summary, transform, { x: crop.x * vw, y: crop.y * vh, w: crop.w * vw, h: crop.h * vh }, cropPivot);
  layerCropBox.style.display = 'block';
  layerCropBox.style.left = `${outer.left}px`;
  layerCropBox.style.top = `${outer.top}px`;
  layerCropBox.style.width = `${outer.width}px`;
  layerCropBox.style.height = `${outer.height}px`;
  layerCropBox.style.transform = `rotate(${transform.rotate}deg)`;
  layerCropRect.style.left = `${inner.left - outer.left}px`;
  layerCropRect.style.top = `${inner.top - outer.top}px`;
  layerCropRect.style.width = `${inner.width}px`;
  layerCropRect.style.height = `${inner.height}px`;
  positionLayerCropToggle(el);
}

function applyLayerCropDataset(el, crop) {
  el.dataset.layerCropX = String(crop.x);
  el.dataset.layerCropY = String(crop.y);
  el.dataset.layerCropW = String(crop.w);
  el.dataset.layerCropH = String(crop.h);
  const t = layerTransformOf(el);
  applyLayerLayout(el, t.x, t.y, t.scale, t.rotate);
}

// ㉗ クロップハンドル操作の錨補正（2026-08-06 crop-handle-anchor-fix）: crop と transform.x/y を
// 同一フレームで一括更新する。crop 単独 → transform 単独の2段更新だと中間フレームで一瞬だけ
// 錨補正前の crop が画面に出てしまうため、必ずこちらを使う（crop/transform 両方のデータセットを
// 先に確定させてから applyLayerLayout を1回だけ呼ぶ -- applyLayerCropDataset を経由すると
// 古い transform で一度レイアウトしてしまうため、ここでは直接書く）。
function applyLayerCropAndTransformDataset(el, crop, transform) {
  el.dataset.layerCropX = String(crop.x);
  el.dataset.layerCropY = String(crop.y);
  el.dataset.layerCropW = String(crop.w);
  el.dataset.layerCropH = String(crop.h);
  el.dataset.layerX = String(transform.x);
  el.dataset.layerY = String(transform.y);
  el.dataset.layerScale = String(transform.scale);
  el.dataset.layerRotate = String(transform.rotate);
  applyLayerLayout(el, transform.x, transform.y, transform.scale, transform.rotate);
}

function setCropMode(active) {
  cropModeActive = !!(active && selectedLayerId !== null && canModifyLayer(selectedLayerId));
  // ㉖ クロップモードとパースパネルは排他（ハンドル/操作の衝突を避ける — shell と同じ設計判断）。
  if (cropModeActive && perspectivePanelOpen) setPerspectivePanelOpen(false);
  layerCropToggle.classList.toggle('is-crop-mode', cropModeActive);
  layerCropToggle.style.background = cropModeActive ? '#4da3ff' : 'rgba(20,20,20,0.85)';
  layerCropToggle.style.color = cropModeActive ? '#0b1a2a' : '#cfe6ff';
  if (cropModeActive) {
    layerSelectBox.style.display = 'none';
    updateLayerCropBox();
  } else {
    layerCropBox.style.display = 'none';
    updateLayerSelectBox();
  }
}
// click ではなく pointerdown+pointerup（setPointerCapture 付き）で拾う — 再生中は毎フレーム
// positionLayerCropToggle が呼ばれてボタンが数 px 動くため、down/up の間にボタンが動くと
// click イベントの合成対象がズレて発火しなくなることがある（実マウス操作で再現・
// 実測確認済み）。ドラッグハンドルと同じ pointer capture 方式にして確実に拾う。
layerCropToggle.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  try { layerCropToggle.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
});
layerCropToggle.addEventListener('pointerup', (e) => {
  e.stopPropagation();
  setCropMode(!cropModeActive);
});
// 編集 ON では #overlay-stage（全面・pointer-events:auto）が追加映像の操作 UI より上にあり、
// さらに字幕の選択は window の capture で座標だけを見て押下を取る。そのため字幕と重なる
// クロップのハンドルや切り替え・パースのボタンへ押下が届かず、字幕が選ばれて動いていた。
// 操作 UI の上の押下は、字幕の選択より先（モジュールの読み込み時に登録する window の capture）に
// 座標で拾って操作 UI へ渡す（操作 UI の上では字幕の当たり判定をしない）。
const LAYER_CONTROL_SELECTOR = '[data-akari-crop-handle], #layer-crop-toggle, #layer-perspective-toggle, [data-akari-perspective-preset], #layer-perspective-angle, #layer-perspective-clear';
function layerControlAt(x, y) {
  for (const el of document.elementsFromPoint(x, y)) {
    const control = el.closest?.(LAYER_CONTROL_SELECTOR);
    if (control) return control;
  }
  return null;
}
window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || penActive || !canModifyPreviewItems()) return;
  if (e.target?.closest?.(LAYER_CONTROL_SELECTOR)) return; // 操作 UI へ直接届いている
  const control = layerControlAt(e.clientX, e.clientY);
  if (!control || control.id === 'layer-perspective-angle') return;
  e.preventDefault();
  e.stopImmediatePropagation();
  control.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, composed: true,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
    pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary,
    button: e.button, buttons: e.buttons,
    shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
  }));
}, true);

// Escape でのクロップモード終了は、既存のグローバル Escape ハンドラ（setLayerSelected(null) を
// 呼ぶ）が setLayerSelected 内の cropModeActive ガード経由で兼ねる（専用リスナーは不要）。

// ㉗ 錨補正（2026-08-06 crop-handle-anchor-fix）: crop の中心が実際の配置基準点
// （applyLayerLayout の transform-origin）なので、crop 変更だけを書き戻すと基準点自体が
// 動いて絵全体がずれる。cropAnchorCorrectedTransform が「ドラッグした辺以外は画面上不動」に
// なる transform.x/y を返し、crop と同一 patch で書く（ドラッグ中のライブ表示も同じ補正を
// 適用 — 確定時だけだと commit 瞬間にジャンプする）。pointer→ソース座標のマッピング
// （computeNext 内の fractionForClient 呼び出し）はドラッグ開始時点の startTransform を最後まで
// 使い続ける（ライブ補正で変わる layerX/layerY を混ぜない）ため、この錨補正の追加はハンドル
// 自体の追従性に影響しない。
for (const handle of layerCropHandleElements) {
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || selectedLayerId === null || !cropModeActive) return;
    const lv = layerVideos.find(v => v.layer.id === selectedLayerId);
    if (!lv) return;
    const el = lv.el;
    const dir = handle.dataset.akariCropHandle;
    const startTransform = layerTransformOf(el);
    const fullPivot = { x: 0.5, y: 0.5 };
    const original = clampCrop(
      Number(el.dataset.layerCropX), Number(el.dataset.layerCropY),
      Number(el.dataset.layerCropW), Number(el.dataset.layerCropH),
    );
    const anchorRight = original.x + original.w;
    const anchorBottom = original.y + original.h;
    event.preventDefault();
    event.stopPropagation();
    const pointerId = event.pointerId;
    const captureTarget = event.currentTarget;
    let moved = false;
    let cancelled = false;
    try { captureTarget.setPointerCapture(pointerId); } catch { /* not capturable */ }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKeyDown, true);
      if (captureTarget.hasPointerCapture && captureTarget.hasPointerCapture(pointerId)) {
        captureTarget.releasePointerCapture(pointerId);
      }
    };
    const computeNext = (moveEvent) => {
      const point = fractionForClient(el, startTransform, fullPivot, moveEvent.clientX, moveEvent.clientY);
      if (!point) return original;
      let nextX = original.x, nextY = original.y, nextRight = anchorRight, nextBottom = anchorBottom;
      if (dir.indexOf('w') >= 0) nextX = Math.min(point.x, anchorRight - CROP_MIN);
      if (dir.indexOf('e') >= 0) nextRight = Math.max(point.x, original.x + CROP_MIN);
      if (dir.indexOf('n') >= 0) nextY = Math.min(point.y, anchorBottom - CROP_MIN);
      if (dir.indexOf('s') >= 0) nextBottom = Math.max(point.y, original.y + CROP_MIN);
      return clampCrop(nextX, nextY, nextRight - nextX, nextBottom - nextY);
    };
    // cropAnchorCorrectedTransform は x/y のみを返す（scale/rotate は補正で動かさない）ため、
    // 書き戻し用の完全な transform には startTransform の scale/rotate を必ずマージする（欠けると
    // dataset に "undefined" が書かれ Number(...)||1 の既定値フォールバックでスケール/回転が
    // 消し飛ぶ -- L1 実機テストで実際に踏んだ回帰）。
    const correctedTransformFor = (nextCrop) => {
      const intrinsic = layerIntrinsicSize(el);
      return {
        ...startTransform,
        ...cropAnchorCorrectedTransform(
          original, nextCrop, startTransform, intrinsic.width, intrinsic.height,
        ),
      };
    };
    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      moved = true;
      const next = computeNext(moveEvent);
      applyLayerCropAndTransformDataset(el, next, correctedTransformFor(next));
      updateLayerCropBox();
    };
    const finish = async () => {
      cleanup();
      if (cancelled) {
        applyLayerCropAndTransformDataset(el, original, startTransform);
        updateLayerCropBox();
        return;
      }
      if (!moved) return;
      const finalCrop = clampCrop(
        Number(el.dataset.layerCropX), Number(el.dataset.layerCropY),
        Number(el.dataset.layerCropW), Number(el.dataset.layerCropH),
      );
      const finalTransform = layerTransformOf(el);
      try {
        await layerWriteViaPut(selectedLayerId, { crop: finalCrop, transform: finalTransform });
      } catch (err) {
        applyLayerCropAndTransformDataset(el, original, startTransform);
        updateLayerCropBox();
        showWriteError(err);
      }
    };
    const onUp = (upEvent) => {
      if (upEvent.pointerId !== undefined && upEvent.pointerId !== pointerId) return;
      void finish();
    };
    const onKeyDown = (keyEvent) => {
      if (keyEvent.key !== 'Escape') return;
      cancelled = true;
      void finish();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKeyDown, true);
  });
}
new ResizeObserver(() => updateLayerCropBox()).observe(wrapper);

// --- ㉖ layers[].perspective（v0）: プリセット(右奥/左奥/上奥/下奥) + 角度ツマミのみ ---
// 4隅の直接ドラッグハンドルは次段（本タスク対象外）。クロップトグルの下に常駐する。
let perspectivePanelOpen = false;
let activePerspectivePreset = null;
const layerPerspectiveToggle = document.createElement('div');
layerPerspectiveToggle.id = 'layer-perspective-toggle';
layerPerspectiveToggle.title = 'パース変形パネル';
layerPerspectiveToggle.textContent = '◈';
layerPerspectiveToggle.setAttribute('data-akari-interaction', '1');
layerPerspectiveToggle.style.cssText = 'position:absolute;display:none;width:22px;height:22px;box-sizing:border-box;border-radius:4px;border:1px solid #4da3ff;background:rgba(20,20,20,0.85);color:#cfe6ff;font-size:13px;line-height:20px;text-align:center;cursor:pointer;pointer-events:auto;user-select:none;z-index:1002;';

const layerPerspectivePanel = document.createElement('div');
layerPerspectivePanel.id = 'layer-perspective-panel';
layerPerspectivePanel.setAttribute('data-akari-interaction', '1');
layerPerspectivePanel.style.cssText = 'position:absolute;display:none;flex-direction:column;gap:6px;padding:8px;width:168px;max-width:calc(100% - 8px);box-sizing:border-box;border-radius:6px;border:1px solid #4da3ff;background:rgba(20,20,20,0.92);color:#cfe6ff;font-size:11px;pointer-events:auto;user-select:none;z-index:1003;';
const perspectivePresetsRow = document.createElement('div');
perspectivePresetsRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px;';
const PERSPECTIVE_PRESETS = [['right', '右奥'], ['left', '左奥'], ['top', '上奥'], ['bottom', '下奥']];
const layerPerspectivePresetButtons = PERSPECTIVE_PRESETS.map(([preset, label]) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.akariPerspectivePreset = preset;
  button.textContent = label;
  button.style.cssText = 'border:1px solid #4da3ff;border-radius:4px;background:rgba(255,255,255,0.06);color:#cfe6ff;font-size:11px;padding:4px 2px;cursor:pointer;';
  perspectivePresetsRow.appendChild(button);
  return button;
});
const perspectiveAngleRow = document.createElement('div');
perspectiveAngleRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
const perspectiveAngleLabel = document.createElement('span');
perspectiveAngleLabel.textContent = '角度';
const layerPerspectiveAngleInput = document.createElement('input');
layerPerspectiveAngleInput.type = 'range';
layerPerspectiveAngleInput.id = 'layer-perspective-angle';
layerPerspectiveAngleInput.min = '0';
layerPerspectiveAngleInput.max = '75';
layerPerspectiveAngleInput.step = '1';
layerPerspectiveAngleInput.value = '30';
layerPerspectiveAngleInput.style.flex = '1';
layerPerspectiveAngleInput.style.minWidth = '0';
const layerPerspectiveAngleValueEl = document.createElement('span');
layerPerspectiveAngleValueEl.textContent = '30°';
perspectiveAngleRow.append(perspectiveAngleLabel, layerPerspectiveAngleInput, layerPerspectiveAngleValueEl);
const layerPerspectiveClearButton = document.createElement('button');
layerPerspectiveClearButton.type = 'button';
layerPerspectiveClearButton.id = 'layer-perspective-clear';
layerPerspectiveClearButton.textContent = 'パースを解除';
layerPerspectiveClearButton.style.cssText = 'align-self:flex-end;border:none;background:none;color:#ff8a8a;font-size:11px;cursor:pointer;padding:2px 4px;';
layerPerspectivePanel.append(perspectivePresetsRow, perspectiveAngleRow, layerPerspectiveClearButton);

function positionLayerPerspectiveToggle(el) {
  if (!layerPerspectiveToggle.parentElement) layerContainer.appendChild(layerPerspectiveToggle);
  if (!layerPerspectivePanel.parentElement) previewStage.appendChild(layerPerspectivePanel);
  if (!el) {
    layerPerspectiveToggle.style.display = 'none';
    if (perspectivePanelOpen) setPerspectivePanelOpen(false);
    return;
  }
  layerPerspectiveToggle.style.display = 'flex';
  layerPerspectiveToggle.style.alignItems = 'center';
  layerPerspectiveToggle.style.justifyContent = 'center';
  const box = cropModeActive ? layerCropBox : el;
  layerPerspectiveToggle.style.left = `${box.offsetLeft + box.offsetWidth + 4}px`;
  layerPerspectiveToggle.style.top = `${Math.max(4, box.offsetTop - 26) + 26 + 4}px`;
  if (perspectivePanelOpen) {
    const left = Math.min(parseFloat(layerPerspectiveToggle.style.left),
      previewStage.clientWidth - layerPerspectivePanel.offsetWidth - 4);
    const top = Math.min(parseFloat(layerPerspectiveToggle.style.top) + 30,
      previewStage.clientHeight - layerPerspectivePanel.offsetHeight - 4);
    layerPerspectivePanel.style.left = `${Math.max(0, left)}px`;
    layerPerspectivePanel.style.top = `${Math.max(0, top)}px`;
  }
}

function applyLayerPerspectiveNow(el, corners) {
  if (corners) el.dataset.layerPerspectiveCorners = JSON.stringify(corners);
  else delete el.dataset.layerPerspectiveCorners;
  layerPerspectiveToggle.style.borderColor = corners ? '#ffb84d' : '#4da3ff';
  const transform = layerTransformOf(el);
  applyLayerLayout(el, transform.x, transform.y, transform.scale, transform.rotate);
}

async function commitLayerPerspective(el, corners) {
  const original = layerPerspectiveNow(el);
  applyLayerPerspectiveNow(el, corners);
  try {
    await layerWriteViaPut(el.dataset.layerId, { perspective: corners ? { corners } : null });
  } catch (err) {
    applyLayerPerspectiveNow(el, original);
    showWriteError(err);
  }
}

function setPerspectivePanelOpen(open) {
  perspectivePanelOpen = !!(open && selectedLayerId !== null && canModifyLayer(selectedLayerId));
  layerPerspectiveToggle.style.background = perspectivePanelOpen ? '#4da3ff' : 'rgba(20,20,20,0.85)';
  layerPerspectiveToggle.style.color = perspectivePanelOpen ? '#0b1a2a' : '#cfe6ff';
  layerPerspectivePanel.style.display = perspectivePanelOpen ? 'flex' : 'none';
  if (perspectivePanelOpen) {
    if (cropModeActive) setCropMode(false);
    updateLayerSelectBox();
  }
}
layerPerspectiveToggle.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  try { layerPerspectiveToggle.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
});
layerPerspectiveToggle.addEventListener('pointerup', (e) => {
  e.stopPropagation();
  setPerspectivePanelOpen(!perspectivePanelOpen);
});
for (const button of layerPerspectivePresetButtons) {
  button.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try { button.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  });
  button.addEventListener('pointerup', (e) => {
    e.stopPropagation();
    if (selectedLayerId === null) return;
    const lv = layerVideos.find(v => v.layer.id === selectedLayerId);
    if (!lv) return;
    const preset = button.dataset.akariPerspectivePreset;
    activePerspectivePreset = preset;
    for (const other of layerPerspectivePresetButtons) {
      other.style.background = other === button ? '#4da3ff' : 'rgba(255,255,255,0.06)';
      other.style.color = other === button ? '#0b1a2a' : '#cfe6ff';
    }
    void commitLayerPerspective(lv.el, perspectivePresetCorners(preset, layerPerspectiveAngleInput.value));
  });
}
layerPerspectiveAngleInput.addEventListener('input', () => {
  layerPerspectiveAngleValueEl.textContent = `${layerPerspectiveAngleInput.value}°`;
  if (!activePerspectivePreset || selectedLayerId === null) return;
  const lv = layerVideos.find(v => v.layer.id === selectedLayerId);
  if (!lv) return;
  // ライブプレビューのみ（書き戻しはしない）— 既存の crop ハンドルと同じ「確定時のみ書き戻す」規律。
  applyLayerPerspectiveNow(lv.el, perspectivePresetCorners(activePerspectivePreset, layerPerspectiveAngleInput.value));
});
layerPerspectiveAngleInput.addEventListener('change', () => {
  if (!activePerspectivePreset || selectedLayerId === null) return;
  const lv = layerVideos.find(v => v.layer.id === selectedLayerId);
  if (!lv) return;
  void commitLayerPerspective(lv.el, perspectivePresetCorners(activePerspectivePreset, layerPerspectiveAngleInput.value));
});
layerPerspectiveClearButton.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  try { layerPerspectiveClearButton.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
});
layerPerspectiveClearButton.addEventListener('pointerup', (e) => {
  e.stopPropagation();
  if (selectedLayerId === null) return;
  const lv = layerVideos.find(v => v.layer.id === selectedLayerId);
  if (!lv) return;
  activePerspectivePreset = null;
  for (const button of layerPerspectivePresetButtons) {
    button.style.background = 'rgba(255,255,255,0.06)';
    button.style.color = '#cfe6ff';
  }
  void commitLayerPerspective(lv.el, null);
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && perspectivePanelOpen) setPerspectivePanelOpen(false);
});

// zoom 込みの実効倍率（表示 px / 論理出力 px）。frameScale 直参照だと zoom>1 でずれる
function layerEffectiveScale() {
  const os = outputSizePx(summary);
  const rect = layerContainer.getBoundingClientRect();
  return rect.width > 0 ? rect.width / os.width : 1;
}

function assertPreviewWritable() {
  if (isOutputMode) throw new Error('出力プレビューは閲覧専用のため保存できません');
}
function currentItemWritePlayhead() {
  return typeof outputTime === 'number' && Number.isFinite(outputTime) ? outputTime : undefined;
}
async function postItemWrite(path, payload, fragmentHash, queued = false) {
  const write = queued ? historyWriteFetch : historyTrackedFetch;
  const res = await write(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json',
      ...(fragmentHash ? { 'x-akari-expected-fragment-hash': fragmentHash } : {}) },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const error = new Error(await editSaveErrorMessage(res));
    error.status = res.status;
    throw error;
  }
  try { return await res.json(); } catch { return { ok: true }; }
}
function translateItemWriteError(err, { label, id, action = '保存' }) {
  if (err?.conflict) return err;
  if (err?.status === 404) return new Error(`${label}が見つかりません: ${id}`);
  const detail = err instanceof Error ? err.message : String(err ?? '');
  return new Error(`${label}の${action}に失敗しました: ${detail}`);
}
async function layerWriteViaPut(layerId, patch) {
  try {
    assertPreviewWritable();
    if (isLockedPreviewId(layerId)) throw new Error('ロック中のため変更できません');
    const playhead = currentItemWritePlayhead();
    await postItemWrite('/api/item-write', {
      kind: 'layer',
      itemId: String(layerId),
      patch: patch && typeof patch === 'object' ? { ...patch } : {},
      ...(playhead !== undefined ? { playheadSeconds: playhead } : {}),
    });
    clearWriteError();
  } catch (err) {
    const translated = translateItemWriteError(err, { label: '追加映像', id: String(layerId), action: '保存' });
    showWriteError(translated);
    throw translated;
  }
}

// 編集モード ON では #overlay-stage（pointer-events:auto・全面）がクリックを受けるため、
// レイヤー実体へのリスナーでは届かない。shell（CF-select）と同じく elementsFromPoint で
// スタックを貫通して当てる。断片・選択枠・字幕プレートが上にあるときはそちらを優先する
function findLayerHit(e) {
  for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
    if (el.hasAttribute && el.hasAttribute('data-akari-interaction')) return null; // 選択枠・ハンドル
    if (el.closest && el.closest('[data-overlay-id]')) return null; // 断片優先
    if (el.closest && el.closest('#caption-plate')) return null;
    if ((el.tagName === 'VIDEO' || el.tagName === 'IMG') && el.dataset && el.dataset.layerId && el.style.display !== 'none') {
      // 全面サイズの透明動画（ベイクテロップ）は箱で当てると画面全部が当たりになる。
      // legacy 面はアルファを実測する。engine 面は下の幾何判定へ一本化する。
      if (!frameEngineEnabled && layerAlphaAt(el, e.clientX, e.clientY) > 16) return el;
      continue;
    }
  }
  // engine 面では legacy media は visibility:hidden だが、選択・ドラッグ用の幾何は同じ DOM に残す。
  // メタデータ未着の video は CSS 既定の 300x150 を持つため、実寸が取れた層だけを DOM 上位から
  // 素直に当てる。全面 alpha を優先すると、その上にある静止画を永久に選べなくなる。
  if (frameEngineEnabled) {
    for (const lv of [...layerVideos].reverse()) {
      if (lv.isFilter || lv.el.style.display === 'none') continue;
      const intrinsic = layerIntrinsicSize(lv.el);
      if (!(intrinsic.width > 0 && intrinsic.height > 0)) continue;
      if (layerGeometryHitAt(lv.el, e.clientX, e.clientY)) return lv.el;
    }
  }
  return null;
}

wrapper.addEventListener('pointerdown', (e) => {
  // ㉔ クロップモード中は移動と操作が衝突しないよう本編ボディのドラッグ選択/移動を止める
  // （ハンドル/トグルは別要素の専用リスナーが処理する。Esc/トグルクリックで抜けるまで無効）。
  if (penActive || e.button !== 0 || cropModeActive) return;
  // インタラクション UI 自体（選択枠・ハンドル・クロップトグル）へのクリックは、findLayerHit が
  // レイヤー本体ではないため null を返す — それを「背景クリック」と誤認して選択解除しないよう、
  // このキャプチャフェーズの時点で先に弾く（このリスナーは true=capture のため、トグル自身の
  // pointerdown ハンドラより先に実行される）。
  if (e.target && e.target.closest && e.target.closest('[data-akari-interaction]')) return;
  const el = findLayerHit(e);
  if (!el) {
    if (selectedLayerId !== null) setLayerSelected(null);
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  setLayerSelected(el.dataset.layerId);
  if (!canModifyPreviewItems()) return;
  const blocker = window.akari?.interaction?.lockBlocker?.(el.dataset.layerId);
  if (blocker) {
    showHint(movementBlockerMessage(blocker));
    layerSelectBox.animate([{ outline: '2px solid #ffb45d' }, { outline: '2px solid transparent' }], 650);
    return;
  }
  if (isLockedPreviewId(el.dataset.layerId)) return;
  const scale = layerEffectiveScale();
  const startX = e.clientX;
  const startY = e.clientY;
  const baseX = Number(el.dataset.layerX) || 0;
  const baseY = Number(el.dataset.layerY) || 0;
  const baseScale = Number(el.dataset.layerScale) || 1;
  const baseRotate = Number(el.dataset.layerRotate) || 0;
  let moved = false;
  const apply = (x, y) => {
    applyLayerLayout(el, x, y, baseScale, baseRotate);
  };
  const detach = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
  };
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) >= 3) moved = true;
    if (moved) {
      apply(baseX + (ev.clientX - startX) / scale, baseY + (ev.clientY - startY) / scale);
      updateLayerSelectBox();
    }
  };
  const onUp = async (ev) => {
    detach();
    if (!moved) return; // 動かしていなければクリック = 選択のみ
    const x = baseX + (ev.clientX - startX) / scale;
    const y = baseY + (ev.clientY - startY) / scale;
    el.dataset.layerX = String(x);
    el.dataset.layerY = String(y);
    try {
      await layerWriteViaPut(el.dataset.layerId, { transform: { x, y } });
    } catch (err) {
      el.dataset.layerX = String(baseX);
      el.dataset.layerY = String(baseY);
      apply(baseX, baseY);
      updateLayerSelectBox();
      showWriteError(err);
    }
  };
  const onCancel = () => {
    detach();
    apply(baseX, baseY);
    updateLayerSelectBox();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}, true);

// --- Pen annotation canvas ---
function setupPenCanvas() {
  // DPR クランプは shell と同じ正本値（PEN_TUNING.maxDevicePixelRatio）に従う。
  // 裏バッファは表示 px（出力フレーム矩形）基準 — CSS サイズは論理ステージの 100% で、
  // stage の scale(frameScale) を経て正味 dpr 密度になる（P1-2）。
  const dpr = Math.min(devicePixelRatio || 1, PEN_TUNING.maxDevicePixelRatio);
  const rect = computeOutputFrameRect();
  penCanvas.width = Math.max(1, Math.round(rect.width * dpr));
  penCanvas.height = Math.max(1, Math.round(rect.height * dpr));
  penCanvas.style.width = '100%';
  penCanvas.style.height = '100%';
}
let penCtx = penCanvas.getContext('2d');
let penCurrentStroke = null;
let penFadingStrokes = [];
let penSparkles = [];
let penSparkleSprite = null;
let penAnimHandle = 0;

// PEN_TUNING / 描画プリミティブは pen-visuals.bundle.js（単一正本）から import する。

function spawnPenSparkles(point) {
  const w = penCanvas.width, h = penCanvas.height;
  for (let i = 0; i < PEN_TUNING.sparklesPerSegment; i++) {
    if (Math.random() >= PEN_TUNING.sparkleProbability) continue;
    if (penSparkles.length >= PEN_TUNING.sparkleMaxPoolSize) penSparkles.shift();
    const angle = Math.random() * Math.PI * 2;
    const jitter = Math.random() * PEN_TUNING.sparkleJitterPx;
    penSparkles.push({
      x: point.x * w + Math.cos(angle) * jitter,
      y: point.y * h + Math.sin(angle) * jitter,
      bornAt: performance.now(),
      lifetimeMs: PEN_TUNING.sparkleLifetimeMs * (0.6 + Math.random() * 0.8),
      size: PEN_TUNING.sparkleMinSizePx + Math.random() * (PEN_TUNING.sparkleMaxSizePx - PEN_TUNING.sparkleMinSizePx),
      phase: Math.random() * Math.PI * 2
    });
  }
}

function drawPenSparkles(ctx, timestamp) {
  if (!penSparkles.length) return;
  const alive = [];
  ctx.save();
  for (const s of penSparkles) {
    const age = timestamp - s.bornAt;
    if (age >= s.lifetimeMs) continue;
    const fade = 1 - age / s.lifetimeMs;
    const twinkle = 0.6 + 0.4 * Math.sin((timestamp / 1000) * PEN_TUNING.sparkleTwinkleHz * Math.PI * 2 + s.phase);
    ctx.globalAlpha = Math.max(0, Math.min(1, fade * twinkle));
    const size = s.size * (0.7 + 0.3 * fade);
    ctx.drawImage(penSparkleSprite, s.x - size / 2, s.y - size / 2, size, size);
    alive.push(s);
  }
  ctx.restore();
  penSparkles = alive;
}

function penFadeAlpha(fading, timestamp) {
  const now = timestamp || performance.now();
  return Math.max(0, Math.min(1, 1 - (now - fading.fadeStartedAt) / PEN_TUNING.fadeDurationMs));
}

function penRecomposite(timestamp) {
  const w = penCanvas.width, h = penCanvas.height;
  if (!(w > 0) || !(h > 0)) return;
  penCtx.clearRect(0, 0, w, h);
  for (const fading of penFadingStrokes) {
    penCtx.globalAlpha = penFadeAlpha(fading, timestamp);
    paintPenStroke(fading);
  }
  penCtx.globalAlpha = 1;
  if (penCurrentStroke) paintPenStroke(penCurrentStroke);
  drawPenSparkles(penCtx, timestamp || performance.now());
}

function paintPenStroke(stroke) {
  const pts = stroke.points;
  drawPenStroke(penCtx, pts.map(point => [point.x, point.y]), penCanvas.width, penCanvas.height);
}

function spawnPendingPenSparkles(stroke) {
  const pts = stroke.points;
  let i = stroke.drawnIndex || 0;
  while (i < pts.length - 1) {
    spawnPenSparkles(pts[i + 1]);
    i++;
  }
  stroke.drawnIndex = i;
}

function penTick(timestamp) {
  if (penCurrentStroke) spawnPendingPenSparkles(penCurrentStroke);
  penFadingStrokes = penFadingStrokes.filter(f => penFadeAlpha(f, timestamp) > 0);
  penRecomposite(timestamp);
  const stillActive = penCurrentStroke !== null || penFadingStrokes.length > 0 || penSparkles.length > 0;
  penAnimHandle = stillActive ? requestAnimationFrame(penTick) : 0;
}

function ensurePenLoop() {
  if (!penAnimHandle) penAnimHandle = requestAnimationFrame(penTick);
}

function initPenSprites() {
  if (!penSparkleSprite) penSparkleSprite = createSparkleSprite(Math.max(48, PEN_TUNING.sparkleSpritePx * 3));
}

// Pointer event handling for pen drawing
function getPenPoint(e) {
  // ビデオ枠（= 論理ステージの表示矩形）基準で正規化する。ペイン全体（zoomLayer）基準だと
  // レターボックス時に描画位置がずれる（P1-2）。getBoundingClientRect はズーム変換も織り込む
  const rect = stage.getBoundingClientRect();
  return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
}
function currentAnnotationFrame() {
  const frame = annotationFrameAt(segments, outputTime);
  if (frame.sourceT === null) return { ...frame, sourceT: frame.timelineT };
  return frame;
}
function clearPenCanvas() {
  penSparkles = [];
  penFadingStrokes = [];
  if (penCtx) penCtx.clearRect(0, 0, penCanvas.width, penCanvas.height);
}
function onPenPointerDown(e) {
  if (!penActive || e.button !== 0) return;
  const pt = getPenPoint(e);
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) return;
  const tool = window.akari?.annotationTool || 'pen';
  if (tool === 'pin') {
    if (isPlaying) pause();
    annotationController?.beginPinDraft(pt, currentAnnotationFrame());
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (tool === 'range') {
    const state = annotationController?.getState?.();
    if (state?.rangeStartFrame) annotationController.completeRangeAtCurrent();
    else annotationController?.setRangeStart();
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (isPlaying) pause();
  penStrokeFrame = currentAnnotationFrame();
  penCurrentStroke = { points: [pt], drawnIndex: 0 };
  e.preventDefault();
  e.stopPropagation();
}
function onPenPointerMove(e) {
  if (!penActive || !penCurrentStroke) return;
  penCurrentStroke.points.push(getPenPoint(e));
  ensurePenLoop();
  e.preventDefault();
  e.stopPropagation();
}
function onPenPointerUp(e) {
  if (!penCurrentStroke) return;
  const stroke = penCurrentStroke;
  penCurrentStroke = null;
  if (e?.type === 'pointerup') {
    const end = getPenPoint(e);
    const last = stroke.points[stroke.points.length - 1];
    if (Number.isFinite(end.x) && Number.isFinite(end.y)
      && (!last || end.x !== last.x || end.y !== last.y)) {
      stroke.points.push(end);
    }
  }
  const frame = penStrokeFrame || currentAnnotationFrame();
  penStrokeFrame = null;
  clearPenCanvas();
  annotationController?.beginPenDraft(stroke.points.map(point => [point.x, point.y]), frame);
  e.preventDefault();
  e.stopPropagation();
}

function penEnable(enabled) {
  penActive = enabled;
  penCanvas.style.pointerEvents = enabled ? 'auto' : 'none';
  document.body.style.cursor = enabled ? 'crosshair' : '';
  if (!enabled && !penCurrentStroke) return;
  if (!enabled && penCurrentStroke) {
    spawnPendingPenSparkles(penCurrentStroke);
    penCurrentStroke.fadeStartedAt = performance.now();
    penFadingStrokes.push(penCurrentStroke);
    penCurrentStroke = null;
    ensurePenLoop();
  }
}

// --- Minimap ---
function setupMinimap() {
  if (!summary?.cuts?.length) return;
  minimapVideo.src = video.src;
}
function updateMinimap() {
  if (zoom <= 1) { minimap.hidden = true; return; }
  minimap.hidden = false;
  const paneRect = previewPane.getBoundingClientRect();
  const stageRect = previewStage.getBoundingClientRect();
  if (!(stageRect.width > 0) || !(stageRect.height > 0)) return;
  const clampRatio = value => Math.max(0, Math.min(1, value));
  const left = clampRatio((paneRect.left - stageRect.left) / stageRect.width);
  const top = clampRatio((paneRect.top - stageRect.top) / stageRect.height);
  const right = clampRatio((paneRect.right - stageRect.left) / stageRect.width);
  const bottom = clampRatio((paneRect.bottom - stageRect.top) / stageRect.height);
  minimapViewport.style.left = `${left * 100}%`;
  minimapViewport.style.top = `${top * 100}%`;
  minimapViewport.style.width = `${(right - left) * 100}%`;
  minimapViewport.style.height = `${(bottom - top) * 100}%`;
}

// --- Audio graph ---
function setupAudioGraph() {
  if (!audioCtx) {
    try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  }

  // MediaElementSource は同じ <video> に 1 回だけ生成できる。soft reload でも AudioContext と
  // この経路は閉じずに保持し、タイムライン依存の BGM / narration / SFX だけを組み直す。
  if (!baseAudioSource) {
    try {
      baseAudioSource = audioCtx.createMediaElementSource(video);
      baseAudioTransitionGain = audioCtx.createGain();
      baseAudioDeClickGain = audioCtx.createGain();
      baseAudioSource.connect(baseAudioTransitionGain);
      baseAudioTransitionGain.connect(baseAudioDeClickGain);
      baseAudioDeClickGain.connect(audioCtx.destination);
      baseAudioDeClick = createAudioDeClickController({ audioContext: audioCtx, gainNode: baseAudioDeClickGain });

      // video.volume / video.muted は MediaElementAudioSourceNode の入力へ反映されるため、
      // 音量 UI が media element を操作する従来の契約は二重ゲインにせず、そのまま維持する。
      window.akari = window.akari || {};
      window.akari.baseAudioDebug = {
        context: audioCtx,
        mediaSource: baseAudioSource,
        outputNode: baseAudioDeClickGain,
      };
      scrubAudio = createScrubAudioController({
        audioContext: audioCtx,
        video,
        getBgm: () => ({ node: bgmNode, spec: summary?.audio?.bgm }),
      });
      const flag = new URLSearchParams(location.search).get('scrubAudio');
      if (flag === '0') scrubAudio.enabled = false;
      else if (flag === '1') scrubAudio.enabled = true;
      window.akari.scrubAudio = scrubAudio;
    } catch (error) {
      console.warn('[preview] base audio graph setup failed', error);
    }
  }

  const scrubSources = [...new Set(segments
    .filter(seg => !seg.isGap && seg.index >= 0 && !isStillImageCutSegment(timelineData, seg))
    .map(seg => getVideoSource(timelineData, seg.index))
    .filter(Boolean))];
  void scrubAudio?.prepare(scrubSources);

  const audio = summary?.audio;
  if (!audio) return;
  if (audio.bgm) {
    const bgmUrl = audio.bgm.src || resolveMediaUrl(audio.bgm.path);
    if (bgmUrl) {
      const gain = audioCtx.createGain();
      gain.gain.value = dbToGain(audio.bgm.gain_db ?? 0);
      gain.connect(audioCtx.destination);
      bgmNode = gain;
      loadAudioBuffer(bgmUrl).then((buf) => {
        if (!buf || bgmNode !== gain) return;
        // ソースはここでは作らない。BufferSource は start 後に位置を動かせないので、
        // 「今の outputTime に対応する位置」で毎回作り直す（restartBgm）。
        bgmNode._buffer = buf;
        if (isPlaying) restartBgm(outputTime);
      });
    }
  }
  if (Array.isArray(audio.narration)) {
    for (const n of audio.narration) {
      const nUrl = n.src || resolveMediaUrl(n.path);
      if (!nUrl) continue;
      const gain = audioCtx.createGain();
      gain.gain.value = dbToGain(n.gain_db ?? 0);
      gain.connect(audioCtx.destination);
      const node = { gain, src: nUrl, t: n.t ?? 0 };
      narrationNodes.push(node);
      loadAudioBuffer(nUrl).then((buf) => { node._buffer = buf; });
    }
  }
  if (Array.isArray(audio.sfx)) {
    for (const s of audio.sfx) {
      const sUrl = s.src || resolveMediaUrl(s.path);
      if (!sUrl) continue;
      const gain = audioCtx.createGain();
      gain.gain.value = dbToGain(s.gain_db ?? 0);
      gain.connect(audioCtx.destination);
      // fade_in/fade_out (audio-clip-fades, 2026-08-18): edit.json spells these snake_case
      // (distinct from audio.bgm.fadeIn/fadeOut's camelCase) -- see docs/contract-2026-07-25-r6-
      // audio-tracks-and-trim.md §2 addendum. Read straight off the raw `s` item, matching how
      // this function reads every other raw sfx field.
      const node = {
        gain, src: sUrl, t: s.t ?? 0, gain_db: s.gain_db,
        fadeIn: s.fade_in, fadeOut: s.fade_out,
        keyframes: s.keyframes, ducking: s.ducking,
        duck_db: s.duck_db, duck_attack: s.duck_attack, duck_release: s.duck_release,
      };
      sfxNodes.push(node);
      loadAudioBuffer(sUrl).then((buf) => {
        node._buffer = buf;
        if (!buf) return;
        Object.assign(node, resolveSfxWindow(s, buf.duration));
      });
    }
  }
  window.akari = window.akari || {};
  const audioDebug = {};
  Object.defineProperties(audioDebug, {
    bgmNode: { get: () => bgmNode },
    sfxNodes: { get: () => sfxNodes },
  });
  window.akari.audioDebug = audioDebug;
}
function teardownTimelineAudioGraph() {
  if (bgmNode?._source) {
    try { bgmNode._source.stop(); } catch { /* already stopped */ }
  }
  if (bgmNode) try { bgmNode.disconnect(); } catch { /* already detached */ }
  for (const node of [...narrationNodes, ...sfxNodes]) {
    if (node._source) try { node._source.stop(); } catch { /* already stopped */ }
    try { node.gain.disconnect(); } catch { /* already detached */ }
  }
  bgmNode = null;
  narrationNodes = [];
  sfxNodes = [];
}

function updateBaseAudioTransition(t) {
  if (!audioCtx || !baseAudioTransitionGain) return;
  const target = transitionApproximationGain(t, transitionAudioBoundaries(timelineMap));
  const param = baseAudioTransitionGain.gain;
  const now = audioCtx.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  // rAF の段階変化自体が新しいクリックにならないよう、短い補間で目標へ追従する。
  param.linearRampToValueAtTime(target, now + 0.004);
}

function requestBaseVideoSeek(src, target) {
  const apply = () => {
    const sourceChanged = !isSameVideoSource(video, src);
    let expectedSource = src;
    try { expectedSource = new URL(src, document.baseURI).href; } catch { /* use src as-is */ }
    // Listeners must exist before src/currentTime is assigned: local files can
    // complete quickly enough for loadeddata/seeked to race subsequent setup.
    const ready = waitForMediaSeekCompletion({
      mediaElement: video,
      sourceChanged,
      target,
      expectedSource,
    });
    setVideoSourceIfChanged(video, src);
    video.currentTime = target;
    if (isPlaying) ensureMediaPlaying(video, true);
    else finishPausingPlayback();
    return ready;
  };
  if (!baseAudioDeClick) { apply(); return true; }
  return baseAudioDeClick.request(apply);
}

function syncBaseVideoTime(src, target, tolerance) {
  const sourceChanged = !isSameVideoSource(video, src);
  if (!sourceChanged && (video.seeking || Math.abs(video.currentTime - target) <= tolerance)) return false;
  return requestBaseVideoSeek(src, target);
}

// 効果音は「同じファイルを何十回も差し込む」使い方が普通で、差し込み 1 件ごとに
// fetch + decode すると回数ぶんの重複ロードになる（実測 fieldtest/2026-08-03-akari-video-beat-pv:
// 差し込み 159 件 / ユニーク 37 本 = 68.5MB のところ 17.1MB で足りる）。この重複が
// <video> のレンジ要求とコネクションを食い合い、読み込み中スピナーが点きっぱなしになる。
// URL 単位で 1 回に畳む。AudioBuffer は複数の BufferSource から同時に使ってよい（仕様）ので
// 差し込みごとに別バッファを持つ必要はなく、デコード済み PCM のメモリも 1/4 以下になる。
// キーに sampleRate を混ぜる: 通常の soft reload は MediaElementSource を守るため AudioContext を
// 保持するが、将来 context の作り直し経路が加わっても、decodeAudioData が context のレートへ
// リサンプルするという条件をキャッシュキーから失わないようにする。
const audioBufferCache = new Map(); // `${sampleRate}|${url}` -> Promise<AudioBuffer | null>
// 同時 fetch の上限。HTTP/1.1 の同一オリジン 6 本を音声で埋めると <video> の
// バッファリングが待たされて waiting → スピナーになるため、必ず空きを残す。
const AUDIO_FETCH_CONCURRENCY = 3;
let audioFetchActive = 0;
const audioFetchQueue = [];
function withAudioFetchSlot(task) {
  return new Promise((resolve) => {
    const run = async () => {
      audioFetchActive++;
      let out = null;
      try { out = await task(); } catch { out = null; }
      audioFetchActive--;
      const next = audioFetchQueue.shift();
      if (next) next();
      resolve(out);
    };
    if (audioFetchActive < AUDIO_FETCH_CONCURRENCY) run();
    else audioFetchQueue.push(run);
  });
}
async function decodeAudioFrom(url, expectedSampleRate = null) {
  const r = await fetch(url);
  if (!r.ok) return null;
  const bytes = await r.arrayBuffer();
  // 順番待ちの間にホットリロードで context が差し替わっていることがある。閉じた context の
  // decodeAudioData は InvalidStateError で落ちるので、実行時点で生きているものを使う。
  const ctx = audioCtx;
  if (!ctx || ctx.state === 'closed') return null;
  if (expectedSampleRate !== null && ctx.sampleRate !== expectedSampleRate) return null;
  return await ctx.decodeAudioData(bytes);
}
// 再生に使うバッファ（BGM / ナレーション / 効果音）。保持して使い回す。
function loadAudioBuffer(url) {
  if (!audioCtx || !url) return Promise.resolve(null);
  const rate = audioCtx.sampleRate;
  const key = `${rate}|${url}`;
  let p = audioBufferCache.get(key);
  if (!p) {
    p = withAudioFetchSlot(() => decodeAudioFrom(url, rate)).then((buf) => {
      // 失敗をキャッシュすると以後ずっと無音のままになる。取り直せるよう捨てる
      if (!buf) audioBufferCache.delete(key);
      return buf;
    });
    audioBufferCache.set(key, p);
  }
  return p;
}
// BGM を「今の出力時刻に対応する位置」で鳴らし直す。
// AudioBufferSourceNode は start 後に再生位置を動かせないため、シークのたびに作り直すしかない。
// 旧実装は play() で一度だけ offset 無しの start() を撃ち、以後シークしても何もしなかったので、
// 0:00 から通しで再生した時だけ偶然合っていて、ジャンプすると必ずズレていた（実機報告 2026-08-07）。
function restartBgm(t) {
  if (!audioCtx || !bgmNode) return;
  if (bgmNode._source) {
    try { bgmNode._source.stop(); } catch { /* 未 start / 既 stop */ }
    try { bgmNode._source.disconnect(); } catch { /* already detached */ }
    bgmNode._source = null;
  }
  const buf = bgmNode._buffer;
  if (!buf || !isPlaying) return;
  const bgm = summary?.audio?.bgm || {};
  // t: タイムライン上の開始秒 / in: 素材内の開始オフセット（波形側と同じ読み方）
  const startAt = Number.isFinite(Number(bgm.t)) && Number(bgm.t) > 0 ? Number(bgm.t) : 0;
  const sourceIn = Number.isFinite(Number(bgm.in)) && Number(bgm.in) > 0 ? Number(bgm.in) : 0;
  if (t < startAt) return;
  const loop = bgm.loop !== false;
  const dur = buf.duration;
  if (!(dur > 0)) return;
  let offset = sourceIn + (t - startAt);
  if (loop) offset %= dur;
  else if (offset >= dur) return;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.loop = loop;
  src.connect(bgmNode);
  src.start(0, Math.max(0, offset));
  bgmNode._source = src;
}

// シーク先の音に組み替える。ナレーション / 効果音は syncAudio が
// 「鳴っていないなら t に応じた offset で鳴らす」ので、鳴りっぱなしのソースを畳んで再武装させる。
function resyncAudioAfterSeek(t) {
  if (!audioCtx) return;
  for (const n of [...narrationNodes, ...sfxNodes]) {
    if (n._source) { try { n._source.stop(); } catch { /* noop */ } n._source = null; }
  }
  restartBgm(t);
}

function syncAudio(t) {
  if (!audioCtx) return;
  const audio = summary?.audio;
  const duckKeys = Array.isArray(audio?.duck_keys) ? audio.duck_keys : ['narration', 'speech'];
  const duckIntervals = duckKeys.includes('narration') ? computeDuckIntervals(narrationNodes
    .filter(n => n._buffer)
    .map(n => ({ t: n.t, durationSec: n._buffer.duration }))) : [];
  if (isPlaying) for (const n of narrationNodes) {
    if (!n._buffer) continue;
    const should = t >= n.t && t < n.t + n._buffer.duration;
    if (should && (!n._source || n._source._ended)) {
      if (n._source) try { n._source.stop(); } catch {}
      const src = audioCtx.createBufferSource();
      src.buffer = n._buffer; src.connect(n.gain);
      src.start(0, Math.max(0, t - n.t));
      src._ended = false; src.onended = () => { src._ended = true; };
      n._source = src;
    }
  }
  if (isPlaying) for (const s of sfxNodes) {
    if (!s._buffer) continue;
    const clipDuration = s.effectiveDuration ?? 0;
    const should = clipDuration > 0 && t >= s.t && t < s.t + clipDuration;
    if (should && (!s._source || s._source._ended)) {
      if (s._source) try { s._source.stop(); } catch {}
      const src = audioCtx.createBufferSource();
      src.buffer = s._buffer; src.connect(s.gain);
      const schedule = scheduleSfxAt(s, t);
      s._lastSchedule = schedule;
      src.start(schedule.when, schedule.offset, schedule.duration);
      src._ended = false; src.onended = () => { src._ended = true; };
      s._source = src;
    }
    if (should) {
      // sfx fade_in/fade_out (audio-clip-fades, 2026-08-18): same per-tick multiplier shape as
      // BGM's fadeIn/fadeOut below, computed against this clip's own [t, t+clipDuration) window.
      // fade は decoded buffer 全体ではなく、in/out trim 後の実効窓を基準にする。
      const sfxFadeIn = Number.isFinite(s.fadeIn) && s.fadeIn > 0 ? Math.min(s.fadeIn, clipDuration / 2) : 0;
      const sfxFadeOut = Number.isFinite(s.fadeOut) && s.fadeOut > 0 ? Math.min(s.fadeOut, clipDuration / 2) : 0;
      const localT = t - s.t;
      let sfxFadeMul = 1;
      if (sfxFadeIn > 0 && localT < sfxFadeIn) sfxFadeMul = Math.min(sfxFadeMul, localT / sfxFadeIn);
      if (sfxFadeOut > 0 && localT > clipDuration - sfxFadeOut) sfxFadeMul = Math.min(sfxFadeMul, (clipDuration - localT) / sfxFadeOut);
      const envelopeDb = audioEnvelopeDb(s, s.t, clipDuration, localT, duckIntervals);
      s.gain.gain.value = dbToGain((s.gain_db ?? 0) + envelopeDb) * sfxFadeMul;
    }
  }
  // BGM ducking + fade in/out
  if (bgmNode) {
    const envelopeDb = audioEnvelopeDb(audio?.bgm, 0, totalDuration, t, duckIntervals);
    const fadeIn = Number.isFinite(audio?.bgm?.fadeIn) && audio.bgm.fadeIn > 0 ? Math.min(audio.bgm.fadeIn, totalDuration / 2) : 0;
    const fadeOut = Number.isFinite(audio?.bgm?.fadeOut) && audio.bgm.fadeOut > 0 ? Math.min(audio.bgm.fadeOut, totalDuration / 2) : 0;
    let fadeMul = 1;
    if (fadeIn > 0 && t < fadeIn) fadeMul = Math.min(fadeMul, t / fadeIn);
    if (fadeOut > 0 && t > totalDuration - fadeOut) fadeMul = Math.min(fadeMul, (totalDuration - t) / fadeOut);
    const baseGain = dbToGain(audio?.bgm?.gain_db ?? 0);
    const targetGain = baseGain * Math.pow(10, envelopeDb / 20) * fadeMul;
    bgmNode.gain.value = targetGain;
  }
}

function audioEnvelopeDb(item, clipStartSec, clipDurationSec, localSec, duckIntervals) {
  if (!item) return 0;
  const keyframes = Array.isArray(item.keyframes) ? item.keyframes.flatMap(point =>
    point && Number.isFinite(point.t) && Number.isFinite(point.gain_db)
      ? [{ t: point.t, gainDb: point.gain_db, ...(typeof point.easing === 'string' ? { easing: point.easing } : {}) }]
      : []) : [];
  const duck = item.ducking === true ? computeDuckEnvelope(duckIntervals, {
    duckDb: item.duck_db,
    attackSec: item.duck_attack,
    releaseSec: item.duck_release,
    clipStartSec,
    clipDurationSec,
  }) : [];
  return evaluateEnvelopeDb(keyframes, localSec) + evaluateEnvelopeDb(duck, localSec);
}

// --- Waveform ---
// 波形は「同じ URL・同じ本数」なら結果が変わらない。パネルを開き直すたびに
// 全効果音を落とし直していた（実測 159 リクエスト/回）ので、ピークを URL 単位で覚える。
const peaksCache = new Map(); // `${url}|${numPeaks}` -> { peaks, duration }
// retain: 再生にも使う音（BGM / ナレーション / 効果音）は audioBufferCache と同じ
// デコード済みバッファを共有する。false のときは波形専用（本編動画）なので、
// 巨大な PCM を抱え続けないようピーク算出後に捨てる。
async function computePeaks(url, numPeaks, { retain = true } = {}) {
  if (!url || !audioCtx) return null;
  const key = `${url}|${numPeaks || 200}`;
  const hit = peaksCache.get(key);
  // 呼び出し側は戻り値に t / color を書き込むため、キャッシュ実体は渡さず毎回包み直す
  if (hit) return { peaks: hit.peaks, duration: hit.duration };
  try {
    const buf = retain
      ? await loadAudioBuffer(url)
      : await withAudioFetchSlot(() => decodeAudioFrom(url));
    if (!buf) return null;
    const ch = buf.getChannelData(0);
    const pn = Math.min(numPeaks || 200, ch.length);
    const spp = Math.max(1, Math.floor(ch.length / pn));
    const peaks = [];
    for (let i = 0; i < pn; i++) {
      let max = 0;
      for (let j = 0; j < spp && i * spp + j < ch.length; j++) max = Math.max(max, Math.abs(ch[i * spp + j]));
      peaks.push(max);
    }
    peaksCache.set(key, { peaks, duration: buf.duration });
    return { peaks, duration: buf.duration };
  } catch { return null; }
}
// パネルを素早く開閉すると多重に走って同じ URL を並行で取りに行くため、実行中は 1 本に畳む
let waveformSetupInFlight = null;
function setupWaveform() {
  if (waveformSetupInFlight) return waveformSetupInFlight;
  waveformSetupInFlight = buildWaveform()
    .catch((e) => { console.warn('[preview] waveform build failed', e); })
    .finally(() => { waveformSetupInFlight = null; });
  return waveformSetupInFlight;
}
async function buildWaveform() {
  // init 完走前にパネルを開かれると timelineData がまだ null。ここで空振りしても、
  // init の末尾が「開いていれば組み直す」ので取りこぼさない。
  if (!timelineData?.clips?.length || !audioCtx) return;
  waveformCanvas.width = waveformCanvas.clientWidth * devicePixelRatio;
  waveformCanvas.height = waveformCanvas.clientHeight * devicePixelRatio;
  const main = await computePeaks(timelineData.clips[0].src, 400, { retain: false });
  if (main) { waveformPeaks = main.peaks; waveformDuration = main.duration; }
  trackWaveforms = { bgm: null, narration: null, sfx: null };
  const audio = summary?.audio;
  const bgmUrl = audio?.bgm?.src || resolveMediaUrl(audio?.bgm?.path);
  if (bgmUrl) {
    const t = await computePeaks(bgmUrl, 200);
    if (t) { t.color = TRACK_COLORS.bgm; t.t = audio.bgm.t ?? 0; trackWaveforms.bgm = t; }
  }
  if (Array.isArray(audio?.narration)) {
    const all = [];
    for (const n of audio.narration) {
      const nUrl = n.src || resolveMediaUrl(n.path);
      if (!nUrl) continue;
      const t = await computePeaks(nUrl, 80);
      if (t) { t.t = n.t ?? 0; all.push(t); }
    }
    if (all.length) trackWaveforms.narration = { segments: all, color: TRACK_COLORS.narration };
  }
  if (Array.isArray(audio?.sfx)) {
    const all = [];
    for (const s of audio.sfx) {
      const sUrl = s.src || resolveMediaUrl(s.path);
      if (!sUrl) continue;
      const t = await computePeaks(sUrl, 60);
      if (t) { t.t = s.t ?? 0; all.push(t); }
    }
    if (all.length) trackWaveforms.sfx = { segments: all, color: TRACK_COLORS.sfx };
  }
  for (const [name, canvas] of Object.entries(trackCanvases)) {
    if (!canvas) continue;
    const track = trackWaveforms[name];
    const tr = canvas.closest('.waveform-track');
    if (track) {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
      if (tr) tr.hidden = false;
    } else {
      if (tr) tr.hidden = true;
    }
  }
  drawWaveform(0);
  drawTrackWaveforms(0);
}
function drawTrackWaveforms(ratio) {
  for (const [name, canvas] of Object.entries(trackCanvases)) {
    if (!canvas || !canvas.width) continue;
    const track = trackWaveforms[name];
    if (!track) continue;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (track.segments) {
      for (const seg of track.segments) {
        if (!seg.peaks) continue;
        const sx = ((seg.t ?? 0) / totalDuration) * w;
        const sw = (seg.duration / totalDuration) * w;
        ctx.fillStyle = track.color;
        for (let i = 0; i < seg.peaks.length; i++) {
          const bH = Math.max(1, seg.peaks[i] * (h - 4));
          ctx.fillRect(sx + (i / seg.peaks.length) * sw, (h - bH) / 2, Math.max(1, sw / seg.peaks.length - 0.5), bH);
        }
      }
    } else if (track.peaks) {
      const sx = ((track.t ?? 0) / totalDuration) * w;
      const sw = (track.duration / totalDuration) * w;
      const barW = sw / track.peaks.length;
      ctx.fillStyle = track.color;
      for (let i = 0; i < track.peaks.length; i++) {
        const bH = Math.max(1, track.peaks[i] * (h - 4));
        ctx.fillRect(sx + i * barW, (h - bH) / 2, Math.max(1, barW - 0.5), bH);
      }
    }
    if (ratio > 0) { ctx.fillStyle = 'rgba(255,255,255,0.5)'; ctx.fillRect(ratio * w - 0.5, 0, 1, h); }
  }
}
function drawWaveform(ratio) {
  const ctx = waveformCanvas.getContext('2d');
  const w = waveformCanvas.width, h = waveformCanvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!waveformPeaks) return;
  const barW = w / waveformPeaks.length, mid = h / 2;
  ctx.fillStyle = '#888';
  for (let i = 0; i < waveformPeaks.length; i++) {
    const bH = Math.max(1, waveformPeaks[i] * (h - 4));
    ctx.fillRect(i * barW, mid - bH / 2, Math.max(1, barW - 0.5), bH);
  }
  if (ratio > 0) { ctx.fillStyle = '#fff'; ctx.fillRect(ratio * w - 0.5, 0, 1, h); }
}

// Waveform click-to-seek
waveformCanvas.addEventListener('pointerdown', (e) => {
  if (!waveformPeaks || totalDuration <= 0) return;
  const rect = waveformCanvas.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const w = isPlaying; if (w) pause();
  seekTo(ratio * totalDuration);
});

function scheduleTransitions() { transitionPlate.style.transition = 'none'; }

function getVideoTimeForOutput(t) {
  // gap 上は -1（呼び出し側の vt >= 0 ガードで video シークを抑止）。
  const mapped = outputToSource(sharedSegmentsView(), t);
  return mapped.sourceT === null ? -1 : mapped.sourceT;
}
function getActiveSegment(t) {
  const mapped = outputToSource(sharedSegmentsView(), t);
  if (!mapped.segment) return null;
  return segments[sharedSegmentsView().indexOf(mapped.segment)] ?? null;
}
// outputToSource（共有カーネル）が期待する形へ、旧フィールドの segments から復元する。
let _sharedView = { source: null, view: [] };
function sharedSegmentsView() {
  if (_sharedView.source === segments) return _sharedView.view;
  _sharedView = {
    source: segments,
    view: segments.map(seg => seg.isGap
      ? { kind: 'gap', outStart: seg.outStart, outEnd: seg.outEnd, cutIndex: null }
      : {
          kind: 'src', outStart: seg.outStart, outEnd: seg.outEnd, cutIndex: seg.index,
          in: seg.inSec, out: seg.outSec, speed: seg.speed
        })
  };
  return _sharedView.view;
}

// cuts[].transform/opacity は render-cut が既に適用しており、プレビューにも必要。framing は
// 左上基準、transform の scale/rotate は中央基準なので cut-transform-visual.js で合成する。
function playedCutLocalSeconds(seg) {
  if (!seg || seg.isGap) return 0;
  // 静止画区間は video.currentTime を進めない（画像はシークしないため）ので、代わりに
  // マスタークロック outputTime からカット内経過秒を直接出す。
  if (isStillImageCutSegment(timelineData, seg)) return outputTime - seg.outStart;
  const speed = seg.speed > 0 ? seg.speed : 1;
  return ((video.currentTime || 0) - seg.inSec) / speed;
}
function clearAdjustBaseFilter(element) {
  if (frameEngineEnabled || !element) return;
  if (Object.prototype.hasOwnProperty.call(element.dataset, 'akariAdjustFilter')) {
    delete element.dataset.akariAdjustFilter;
    element.style.filter = '';
  }
}
function setAdjustBaseFilter(element, adjust) {
  if (frameEngineEnabled || !element) return;
  const visual = computeAdjustCssVisual(adjust);
  if (!visual) return;
  element.dataset.akariAdjustFilter = visual.filter;
  element.style.filter = visual.filter;
}
function applyCutFramingVisual() {
  const seg = getActiveSegment(outputTime);
  const cut = seg && !seg.isGap ? seg : null;
  const framingVisual = computeCutFramingVisual(cut ? cut.framing : null, playedCutLocalSeconds(seg));
  const os = outputSizePx(summary);
  const motionState = cut && (cut.motion || cut.motionSource || Array.isArray(cut.keyframes))
    ? window.akari.itemMotion.evaluateOverlayMotion({ ...cut, start: cut.outStart,
      duration: cut.durationSec, keyframeUnit: 'seconds' }, outputTime, fps) : null;
  const composed = composeCutVisualStyle({
    framingVisual,
    transform: motionState ? { x: motionState.x, y: motionState.y, scale: motionState.scale,
      scaleX: motionState.scaleX, scaleY: motionState.scaleY, rotate: motionState.rotate }
      : cut ? cut.transform : null,
    opacity: motionState ? motionState.opacity : cut ? cut.opacity : null,
    outputWidth: os.width,
    outputHeight: os.height,
  });
  // 現在表示中のほう（video/img）にだけ適用しても見た目は変わらないが、切替の瞬間に古いスタイルが
  // 一瞬見えることがないよう両方へ同じ値を書く（隠れている側のスタイルは無害）。
  for (const el of [video, img]) {
    el.style.transformOrigin = composed.transformOrigin;
    el.style.transform = composed.transform;
    el.style.opacity = composed.opacity;
    el.style.clipPath = motionState ? window.akari.itemMotion.motionRevealCss(motionState) : '';
    clearAdjustBaseFilter(el);
    setAdjustBaseFilter(el, cut?.adjust);
  }
}

// cuts[].freeze の一時停止ホールド（近似実装。尺は伸ばさない -- contract-2026-08-02-preview-parity.md
// §2.4.3）。pause()/play() の既存一時停止・再開ロジックを直接呼ばず、isPlaying/playToggle UI や
// logReviewEvent には触れない小さなサブセットとして独立させている（フリーズはユーザー操作ではない）。
function pauseAllPlaybackForFreeze() {
  video.pause();
  for (const n of [...narrationNodes, ...sfxNodes]) {
    if (n._source) { try { n._source.stop(); } catch {} n._source = null; }
  }
  if (audioCtx?.state === 'running') audioCtx.suspend();
  for (const lv of layerVideos) if (!lv.isFilter) lv.el.pause();
}
function resumeAllPlaybackForFreeze() {
  // 静止画区間では <video> を再生してはいけない（隠れているだけで、再生すると古いカットの
  // 音声が MediaElementAudioSourceNode 経由で漏れる）。
  if (video.paused && !isStillImageCutSegment(timelineData, getActiveSegment(outputTime))) video.play();
  if (audioCtx?.state === 'suspended') audioCtx.resume();
  for (const lv of layerVideos) if (lv.visible && !lv.isFilter) lv.el.play();
}

function seekTo(t) {
  cutInfoPopup.hidden = true;
  // フリーズホールドはシーク（=カットが変わりうる操作）で必ず打ち切る（contract-2026-08-02-preview-
  // parity.md §2.4.3）。古い holdSeconds タイマーが新しい位置の再生を誤って一時停止させるのを防ぐ。
  freezeHoldUntilMs = 0;
  freezeHoldConsumedForCutIndex = null;
  const prev = outputTime;
  outputTime = Math.max(0, Math.min(t, totalDuration));
  if (Math.abs(outputTime - prev) > 0.05) logReviewEvent('seek', { from: +prev.toFixed(3), to: +outputTime.toFixed(3) });
  if (frameEngineEnabled) {
    // 終端へのシーク（End キー・シークバー右端・波形の末尾クリック・再構築後の位置復元）も
    // 最後の有効フレームへ揃える（第16項。engineRenderTime の注記参照）。
    frameEngineRequestedTime = engineRenderTime(totalDuration, fps, outputTime);
    outputTime = frameEnginePreview?.seek(frameEngineRequestedTime) ?? frameEngineRequestedTime;
    updateAudioStatus();
    requestAudioPriority(outputTime);
    seek.value = outputTime;
    updateTimeLabel();
    updateStatusBar();
    updateCaption();
    syncCaptionAnimations();
    updateOverlays();
    syncLayers(outputTime);
    updateLayerSelectBox();
    return;
  }
  const vt = getVideoTimeForOutput(outputTime);
  if (vt >= 0) {
    const seg = getActiveSegment(outputTime);
    if (seg && seg.index >= 0) {
      video.playbackRate = seg.speed > 0 ? seg.speed : 1;
      if (isStillImageCutSegment(timelineData, seg)) {
        // 静止画には currentTime シークの概念が無い。src を合わせて表示を切り替えるだけでよい。
        showStillImageForSegment(seg);
      } else {
        // 音量をゼロへランプしてから source/currentTime を変え、切替後に戻す。ユーザー操作の
        // シークもカット境界と同じ経路を通すことで、不連続なサンプルを直接 destination へ出さない。
        showVideoBase();
        const src = getVideoSource(timelineData, seg.index);
        requestBaseVideoSeek(src, vt);
        scrubAudio?.onSeek({ outputTime, sourceTime: vt, src, isPlaying });
      }
    }
  }
  seek.value = outputTime;
  updateTimeLabel();
  updateStatusBar();
  updateCaption();
  syncCaptionAnimations();
  updateOverlays();
  applyCutFramingVisual();
  // 一時停止中のシークでもトランジション帯を反映する（P2-1）
  updateTransitions();
  // 音はシーク先へ組み替える（BGM は作り直し、ナレーション / 効果音は再武装）。
  // これを挟まないと、鳴っている音が古い位置のまま流れ続けてズレる
  resyncAudioAfterSeek(outputTime);
  syncAudio(outputTime);
  syncLayers(outputTime);
  renderVideoFx(outputTime);
  cutFx.update();
}

function play() {
  if (isPlaying || (frameEngineEnabled ? totalDuration <= 0 : !segments.length)) return;
  scrubAudio?.stop();
  logReviewEvent('play');
  isPlaying = true;
  lastWallMs = 0;
  if (frameEngineEnabled) {
    playToggle.innerHTML = pauseIcon;
    updateAudioStatus();
    setToolbarLabel(playToggle, toolbarMessages.pause);
    requestAnimationFrame(playbackLoop);
    return;
  }
  if (audioCtx?.state === 'suspended') audioCtx.resume();
  // 静止画区間の開始位置から再生を始めるときは <video> を動かさない（隠れたまま古い映像の
  // 音声が漏れるのを防ぐ -- resumeAllPlaybackForFreeze と同じ理由）。
  const onStillImage = isStillImageCutSegment(timelineData, getActiveSegment(outputTime));
  const active = getActiveSegment(outputTime);
  if (active && !active.isGap) video.playbackRate = active.speed > 0 ? active.speed : 1;
  if (!onStillImage && baseAudioDeClick?.pending) {
    baseAudioDeClick.request(() => ensureMediaPlaying(video, isPlaying));
  }
  // 再生開始位置の BGM を組む（一時停止からの再開も含め、必ず今の outputTime に合わせる）
  restartBgm(outputTime);
  syncAudio(outputTime);
  if (!onStillImage) video.play();
  for (const lv of layerVideos) if (lv.visible && !lv.isFilter) lv.el.play();
  playToggle.innerHTML = pauseIcon;
  setToolbarLabel(playToggle, toolbarMessages.pause);
  requestAnimationFrame(playbackLoop);
}

function finishPausingPlayback() {
  if (!frameEngineEnabled) video.pause();
  for (const n of [...narrationNodes, ...sfxNodes]) {
    if (n._source) { try { n._source.stop(); } catch {} n._source = null; }
  }
  if (audioCtx?.state === 'running') {
    if (scrubAudio?.active) scrubAudio.onPlaybackPaused();
    else audioCtx.suspend();
  }
  if (!frameEngineEnabled) {
    transitionVideo.pause();
    for (const lv of layerVideos) if (!lv.isFilter) lv.el.pause();
  }
}

function pause() {
  if (!isPlaying) return;
  logReviewEvent('pause');
  // 手動一時停止はフリーズホールドを打ち切る（保留中タイマーを引きずったまま次の再開で
  // 誤って再一時停止しない -- contract-2026-08-02-preview-parity.md §2.4.3）。
  freezeHoldUntilMs = 0;
  isPlaying = false;
  // 再生中のシーク操作は pause() → seekTo() の順で来る。ここでも同じ 12ms ランプを
  // 予約し、直後の seekTo が pending action を「シークしてから停止」へ更新できるようにする。
  if (baseAudioDeClick && audioCtx?.state === 'running' && !video.paused) {
    baseAudioDeClick.request(finishPausingPlayback);
  } else {
    finishPausingPlayback();
  }
  playToggle.innerHTML = playIcon;
  setToolbarLabel(playToggle, toolbarMessages.play);
}

let lastWallMs = 0;
// 壁時計で進める出力時刻と <video> の再生位置の許容ズレ。シーク 1 回の遅延より
// 広く取らないと補正が自己増殖する（下の playbackLoop の注記参照）。
const SYNC_DEADBAND_SEC = 0.35;
function playbackLoop() {
  if (!isPlaying) return;
  const now = performance.now();
  if (frameEngineEnabled) {
    const dt = lastWallMs > 0 ? (now - lastWallMs) / 1000 : 0;
    lastWallMs = now;
    frameEngineRequestedTime += dt;
    // 停止判定は素の壁時計で行う（尺は変えない）。描画要求だけを最後の有効フレームへ丸める
    // -- renderPlayback は `Math.round(sec * fps)` で要求フレームを決めるため、丸めずに渡すと
    // 末尾の半フレーム手前（158681.5）で終端フレームを要求し、追加映像だけが消える（第16項）。
    if (frameEngineRequestedTime >= totalDuration) { outputTime = engineRenderTime(totalDuration, fps, totalDuration); pause(); return; }
    const frameEngineRenderTime = engineRenderTime(totalDuration, fps, frameEngineRequestedTime);
    outputTime = frameEnginePreview?.renderPlayback(frameEngineRenderTime) ?? frameEngineRenderTime;
    // 音声の最初の窓が揃うまでは絵の時計も開始位置に留める（frame-engine 側のゲート）。
    const held = frameEnginePreview?.heldStartSec() ?? null;
    if (held !== null) {
      frameEngineRequestedTime = held;
      outputTime = held;
    }
    seek.value = outputTime;
    updateTimeLabel();
    updateStatusBar();
    updateOverlays();
    updateCaption();
    syncCaptionAnimations();
    syncLayers(outputTime);
    updateLayerSelectBox();
    const tickNow = performance.now();
    if (tickNow - wsTickLast > 200) { sendWsTick(); wsTickLast = tickNow; }
    requestAnimationFrame(playbackLoop);
    return;
  }
  // cuts[].freeze の一時停止ホールド中（近似実装。尺は伸ばさない -- contract-2026-08-02-preview-
  // parity.md §2.4.3）: outputTime を進めず video/audio を実時間で止めたまま rAF だけ生かす。
  // lastWallMs を毎フレーム更新しておくことで、ホールドが明けた直後の dt がホールド全体の
  // 長さを含んでしまう（=明けた瞬間に outputTime が一気に進む）のを防ぐ。
  if (freezeHoldUntilMs > 0) {
    if (now < freezeHoldUntilMs) {
      lastWallMs = now;
      requestAnimationFrame(playbackLoop);
      return;
    }
    freezeHoldUntilMs = 0;
    resumeAllPlaybackForFreeze();
  }
  const dt = lastWallMs > 0 ? (now - lastWallMs) / 1000 : 0;
  lastWallMs = now;
  outputTime += dt;
  if (outputTime >= totalDuration) { outputTime = totalDuration; pause(); return; }
  const target = getVideoTimeForOutput(outputTime);
  const seg = getActiveSegment(outputTime);
  if (target >= 0 && seg && seg.index >= 0) {
    video.playbackRate = seg.speed > 0 ? seg.speed : 1;
    if (isStillImageCutSegment(timelineData, seg)) {
      // 静止画には currentTime シークも play() 復帰も無い。表示の出し分けだけでよい。
      showStillImageForSegment(seg);
    } else {
      showVideoBase();
      // ズレ補正は「シーク中でない」かつ「シーク遅延より大きくズレた」ときだけ。
      // 旧実装（閾値 0.1・シーク中も発行）は、1 回のシーク遅延がそのまま次フレームの
      // ズレになって再びしきい値を超えるため補正が自己増殖し、シーク暴走（実測 10 回/秒・
      // readyState 1 のまま・waiting でスピナー点灯・カクつき）を起こしていた。
      // 補正が必要な場合は 12ms で下地音声をゼロへ落としてから source/currentTime を切り替える。
      syncBaseVideoTime(getVideoSource(timelineData, seg.index), target, SYNC_DEADBAND_SEC);
      // src の差し替えで paused に戻った場合も、時刻を合わせてから再生を復帰する。
      // 読み込み直後の play() が失敗しても、再生中だけ次フレームで再試行される。
      ensureMediaPlaying(video, isPlaying);
    }
    if (seg.index !== freezeHoldConsumedForCutIndex) {
      const freezeCheck = checkCutFreezeCrossing(seg.freeze, playedCutLocalSeconds(seg));
      if (freezeCheck.shouldHold) {
        freezeHoldConsumedForCutIndex = seg.index;
        freezeHoldUntilMs = performance.now() + freezeCheck.holdSeconds * 1000;
        pauseAllPlaybackForFreeze();
      }
    }
  }
  applyCutFramingVisual();
  cutFx.update();
  seek.value = outputTime;
  updateTimeLabel();
  updateStatusBar();
  updateOverlays();
  updateWaveformPlayhead();
  updateCaption();
  syncCaptionAnimations();
  updateTransitions();
  updateMinimap();
  syncAudio(outputTime);
  syncLayers(outputTime);
  renderVideoFx(outputTime);
  const tickNow = performance.now();
  if (tickNow - wsTickLast > 200) { sendWsTick(); wsTickLast = tickNow; }
  requestAnimationFrame(playbackLoop);
}

function updateWaveformPlayhead() {
  if (!waveformPeaks || totalDuration <= 0) return;
  const r = outputTime / totalDuration;
  drawWaveform(r);
  drawTrackWaveforms(r);
  waveformPlayhead.style.left = `${r * 100}%`;
  for (const canvas of Object.values(trackCanvases)) {
    if (!canvas) continue;
    const ph = canvas.parentElement?.querySelector('.transport-waveform-playhead');
    if (ph) ph.style.left = `${r * 100}%`;
  }
}

function updateTransitions() {
  updateBaseAudioTransition(outputTime);
  const window = (timelineMap.transitionWindows ?? [])
    .find(candidate => outputTime >= candidate.start && outputTime < candidate.end);
  if (!window) {
    transitionApplicator.reset();
    transitionVideo.pause();
    return;
  }

  const p = transitionProgressAt(window, outputTime);
  const incoming = window.incoming;
  setVideoSourceIfChanged(transitionVideo, getVideoSource(timelineData, incoming.cutIndex));
  transitionVideo.playbackRate = incoming.speed > 0 ? incoming.speed : 1;
  const target = (incoming.in ?? 0) + (outputTime - incoming.outStart) * transitionVideo.playbackRate;
  syncMediaCurrentTime(transitionVideo, target, isPlaying ? SYNC_DEADBAND_SEC : 0.001);
  transitionVideo.style.display = 'block';
  const definition = TRANSITION_BY_ID[window.type];
  const visual = computeTransitionVisual(
    definition?.previewKind || 'fallback',
    p,
    definition?.labelJa || String(window.type),
  );
  const outgoingSegment = getActiveSegment(outputTime);
  const outgoingElement = isStillImageCutSegment(timelineData, outgoingSegment) ? img : video;
  const outgoingCut = outgoingSegment && !outgoingSegment.isGap
    ? summary?.cuts?.[outgoingSegment.index] ?? null : null;
  const os = outputSizePx(summary);
  const outgoingFramingVisual = computeCutFramingVisual(
    outgoingSegment?.framing,
    playedCutLocalSeconds(outgoingSegment),
  );
  const outgoingComposed = composeCutVisualStyle({
    framingVisual: outgoingFramingVisual,
    transform: outgoingSegment?.transform,
    opacity: outgoingSegment?.opacity,
    outputWidth: os.width,
    outputHeight: os.height,
  });
  const incomingCut = summary?.cuts?.[incoming.cutIndex] ?? null;
  const incomingLocalTime = Math.max(0, outputTime - window.start);
  const incomingFramingVisual = computeCutFramingVisual(incomingCut?.framing, incomingLocalTime);
  const incomingComposed = composeCutVisualStyle({
    framingVisual: incomingFramingVisual,
    transform: incomingCut?.transform,
    opacity: incomingCut?.opacity,
    outputWidth: os.width,
    outputHeight: os.height,
  });
  clearAdjustBaseFilter(outgoingElement);
  clearAdjustBaseFilter(transitionVideo);
  setAdjustBaseFilter(outgoingElement, outgoingCut?.adjust);
  setAdjustBaseFilter(transitionVideo, incomingCut?.adjust);
  const outgoingTransitionFilter = visual.engine === 'directional-blur'
    ? 'url(#akari-transition-hblur)'
    : (visual.outgoingFilter === 'none' ? '' : visual.outgoingFilter);
  const incomingTransitionFilter = visual.engine === 'directional-blur'
    ? 'url(#akari-transition-hblur)'
    : visual.engine === 'noise-dissolve'
      ? 'url(#akari-transition-dissolve)'
      : (visual.incomingFilter === 'none' ? '' : visual.incomingFilter);
  const outgoingFilter = !frameEngineEnabled
    ? computeAdjustCssVisual(outgoingCut?.adjust, outgoingTransitionFilter)?.filter ?? ''
    : undefined;
  const incomingFilter = !frameEngineEnabled
    ? computeAdjustCssVisual(incomingCut?.adjust, incomingTransitionFilter)?.filter ?? ''
    : undefined;
  transitionApplicator.apply({
    visual,
    type: window.type,
    outgoingElement,
    outgoingBaseTransform: outgoingComposed.transform,
    incomingBaseTransform: incomingComposed.transform,
    incomingTransformOrigin: incomingComposed.transformOrigin,
    outgoingBaseOpacity: Number.isFinite(Number.parseFloat(outgoingComposed.opacity))
      ? Number.parseFloat(outgoingComposed.opacity) : 1,
    incomingBaseOpacity: Number.isFinite(Number.parseFloat(incomingComposed.opacity))
      ? Number.parseFloat(incomingComposed.opacity) : 1,
    outgoingZ: 0,
    incomingZ: 1,
    outgoingFilter,
    incomingFilter,
    width: os.width,
    height: os.height,
  });
  if (isPlaying) ensureMediaPlaying(transitionVideo, true);
}

const fm = (sec) => { const m = Math.floor(sec / 60), s = sec % 60; return `${m}:${s.toFixed(2).padStart(5, '0')}`; };
function updateTimeLabel() {
  timeLabel.textContent = `${fm(outputTime)} / ${fm(totalDuration)}`;
}
function updateStatusBar() {
  const el = document.getElementById('status-info');
  if (!el) return;
  const seg = getActiveSegment(outputTime);
  const parts = [fm(outputTime)];
  if (seg && !seg.isGap && seg.index >= 0) parts.push(`カット #${seg.index + 1}`);
  if (zoom !== 1) parts.push(`${Math.round(zoom * 100)}%`);
  el.textContent = parts.join(' · ');
  const bar = el.parentElement;
  if (!bar._shown) { bar._shown = true; bar.style.opacity = '1'; setTimeout(() => { bar.style.opacity = '0'; bar._shown = false; }, 3000); }
}

// --- Cut segment visual on seek bar ---
const seekVisual = document.getElementById('seek-visual');
const cutInfoPopup = document.getElementById('cut-info-popup');
const cutInfoContent = document.getElementById('cut-info-content');
const CUT_COLORS = ['#4da3ff', '#ff6b6b', '#51cf66', '#ffd43b', '#cc5de8', '#20c997', '#ff922b', '#748ffc'];
function updateSeekVisual() {
  if (!segments.length || totalDuration <= 0) { seekVisual.style.display = 'none'; return; }
  seekVisual.style.display = 'flex';
  let html = '';
  let prevEnd = 0;
  for (const seg of segments) {
    // トランジション重なり分は先行カットの帯に含める（帯の合計幅を 100% に保つ）。
    const width = Math.max(0, seg.outEnd - Math.max(seg.outStart, prevEnd));
    prevEnd = Math.max(prevEnd, seg.outEnd);
    const pct = (width / totalDuration * 100);
    if (seg.isGap) {
      html += `<div style="width:${pct}%;background:#333"></div>`;
    } else {
      const color = CUT_COLORS[seg.index % CUT_COLORS.length];
      html += `<div style="width:${pct}%;background:${color};flex-shrink:0" data-cut-index="${seg.index}"></div>`;
    }
  }
  seekVisual.innerHTML = html;
}

let selectedCutIndex = -1;
let cutDraftAfterConflict = null;
let selectedCutAcc = 0;

async function readPreviewSummary(response) {
  const value = await response.json();
  summaryHashes.set(value, {
    edit: response.headers.get('x-akari-edit-hash'),
    captions: response.headers.get('x-akari-captions-hash'),
  });
  return value;
}

function putPreviewProjection(value, baseline) {
  const hashes = summaryHashes.get(baseline);
  if (!hashes?.edit || !hashes.captions) throw previewConflictError();
  return historyTrackedFetch('/api/edit.json', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-akari-preview-projection': '1',
      'x-akari-expected-edit-hash': hashes.edit,
      'x-akari-expected-captions-hash': hashes.captions,
    },
    body: JSON.stringify(editForPut(value)),
  });
}

async function reloadSummary() {
  const res = await fetch(api.summary);
  if (!res.ok) throw new Error(await apiReadError(res, 'summary'));
  summary = await readPreviewSummary(res);
  applySelectionState(selectionData, summary);
  updateStageScale();
  return summary;
}

// --- P2-7: 編集適用の差分化 ---
// 編集適用（PUT / file watch → WS reload）のたびに location.reload すると再生位置・
// 再生状態・ズーム・編集モードが毎回失われる。ページは再読込せず、変わり得るデータ
// （timeline / summary / captions）だけ再取得して組み直す。オーバーレイ選択だけは
// DOM が入れ替わるため解除する。失敗時は従来どおり全リロードへフォールバック
let softReloadTail = Promise.resolve();
let deferredFragmentReload = null;
function deferReloadWhileEditing(changedPaths, overlayIds) {
  if (!window.akari?.interaction?.editingFragment) return false;
  deferredFragmentReload = {
    changedPaths: [...new Set([...(deferredFragmentReload?.changedPaths ?? []), ...changedPaths])],
    overlayIds: [...new Set([...(deferredFragmentReload?.overlayIds ?? []), ...overlayIds])],
  };
  return true;
}
function finishFragmentReload() {
  const pending = deferredFragmentReload;
  deferredFragmentReload = null;
  if (pending) requestSoftReload(pending.changedPaths, pending.overlayIds);
}
function requestSoftReload(changedPaths = [], overlayIds = []) {
  softReloadTail = softReloadTail.then(() => applySoftReload(changedPaths, overlayIds)).catch((err) => {
    console.warn('[preview] soft reload failed; falling back to full reload', err);
    location.reload();
  });
}

async function applySoftReload(changedPaths = [], overlayIds = []) {
  if (deferReloadWhileEditing(changedPaths, overlayIds)) return;
  const keep = { t: outputTime, playing: isPlaying };
  const signatureBefore = overlaySignature(summary);
  if (isPlaying) pause();

  const [timelineRes, editRes, captionsBody, selectionPayload] = await Promise.all([
    fetch(api.timeline),
    fetch(api.summary),
    loadCaptionApiPayload(),
    fetchSelectionPayload(),
  ]);
  if (!timelineRes.ok || !editRes.ok) {
    throw new Error(`reload fetch failed (timeline=${timelineRes.status}, summary=${editRes.status})`);
  }
  const nextTimeline = await timelineRes.json();
  const nextSummary = await readPreviewSummary(editRes);
  if (deferReloadWhileEditing(changedPaths, overlayIds)) {
    if (keep.playing) play();
    return;
  }
  timelineData = nextTimeline;
  summary = nextSummary;
  applySelectionState(selectionPayload ?? selectionData, summary);
  window.akari?.threeRuntime?.invalidateAssets?.(changedPaths);
  if (captionsBody !== null) {
    applyCaptionApiPayload(captionsBody);
  } else {
    captionsData = [];
    captionsResolvedTimeline = false;
    refreshCaptionClock();
  }
  globalThis.window?.akari?.captionSelect?.invalidateSourceCache?.();
  globalThis.window?.akari?.captionSelect?.refresh?.();
  fps = timelineData.fps || 30;
  if (summary?.overlays?.some(o => Array.isArray(o?.keyframes))) {
    await ensureItemKeyframesRuntime();
  }
  if ([...(summary?.overlays ?? []), ...(summary?.layers ?? []), ...(summary?.cuts ?? [])]
    .some(o => Array.isArray(o?.keyframes) || o?.motion || o?.motionSource)) {
    await ensureItemMotionRuntime();
  }

  if (frameEngineEnabled) {
    // 再構築も再生用コピー（layers[] の proxy 解決済み）を渡す。第15項。
    await frameEnginePreview.rebuild(await preparePreviewLayerProxies(summary), timelineData, fps);
    applyFrameEngineSnapshot();
    updateStageScale();
    setupPenCanvas();
    if (overlaySignature(summary) === signatureBefore) {
      window.akari.runtime?.applyProps?.(summary);
      await window.akari.runtime?.refreshChanged?.(changedPaths, overlayIds);
    } else {
      window.akari.interaction?.clearSelection?.();
      window.akari.runtime?.mount?.(summary);
    }
    window.akari.state = { editPath: 'edit.json', summary };
    restoreCutConflictDraft();
    for (const lv of layerVideos) lv.el.remove();
    layerVideos = [];
    setupLayers();
    seekTo(Math.min(keep.t, totalDuration));
    annotationController?.renderMarks();
    if (keep.playing) play();
    return;
  }

  buildSegments();
  updateStageScale();

  // B-roll レイヤーを組み直し
  disposeVideoFx();
  for (const lv of layerVideos) lv.el.remove();
  layerVideos = [];
  setupLayers();
  if (!frameEngineEnabled) setupVideoFx();

  // MediaElementSource は 1 要素 1 回のため AudioContext / 下地経路は保持し、編集内容に
  // 依存する BGM・ナレーション・効果音のノードだけを組み直す。
  teardownTimelineAudioGraph();
  setupAudioGraph();

  // オーバーレイ: 顔ぶれが同じなら作り直さず位置と見た目だけ貼り直す
  // （ドラッグのたびに全部作り直すと画面がチラつき、選択も毎回外れる）
  if (overlaySignature(summary) === signatureBefore) {
    window.akari.runtime?.applyProps?.(summary);
    await window.akari.runtime?.refreshChanged?.(changedPaths, overlayIds);
  } else {
    window.akari.interaction?.clearSelection?.();
    if (window.akari.runtime?.mount) window.akari.runtime.mount(summary);
  }
  window.akari.state = { editPath: 'edit.json', summary };

  cutInfoPopup.hidden = true;
  restoreCutConflictDraft();
  for (const row of captionRows.values()) row.caption = null;

  // 再生位置と状態を復元（新しい総尺にクランプ）
  seekTo(Math.min(keep.t, totalDuration));
  annotationController?.renderMarks();
  if (keep.playing) play();
}

function showCutInfoAt(t) {
  const seg = getActiveSegment(t);
  if (seg) {
    selectedCutIndex = seg.isGap ? -1 : seg.index;
    selectedCutAcc = seg.outStart;
    renderCutInfoContent(seg);
    cutInfoPopup.hidden = false;
    // 素材の選択フレームは document.body 直下の position:fixed / z-index 最大で、
    // ハンドルだけ pointer-events:auto。ポップアップ（z-index 20）に重なるとクリックを
    // 全部そちらが取ってしまい、ボタンが押せなくなる（実機報告 2026-08-07）。
    // カットを編集している間は素材の選択を解いて、重なり自体を無くす。
    window.akari?.interaction?.clearSelection?.();
    return;
  }
  cutInfoPopup.hidden = true;
  selectedCutIndex = -1;
}

// ポップアップから抜ける道を用意する（Escape / 外側クリック）。
// ✕ は「カットを削除」であって閉じるボタンではないため、閉じ方が「閉じる」ボタン 1 つしか
// 無く、そこが押せない状況に陥ると詰んでいた。
function closeCutInfo() {
  cutInfoPopup.hidden = true;
  selectedCutIndex = -1;
}
document.addEventListener('pointerdown', (e) => {
  if (cutInfoPopup.hidden) return;
  if (cutInfoPopup.contains(e.target) || e.target === seek) return;
  closeCutInfo();
}, true);

// 編集 OFF は「選べるだけ」。カットの情報は見られるが、値の入力・適用・追加・移動・削除はできない
// （canModifyPreviewItems と同じ規則）。編集を切り替えたら開いているポップアップにも反映する。
const CUT_EDIT_CONTROL_IDS = [
  'cut-inp-in', 'cut-inp-out', 'cut-inp-speed', 'cut-inp-at', 'cut-inp-to-type', 'cut-inp-to-dur',
  'cut-apply-btn', 'cut-add-before-btn', 'cut-add-after-btn', 'cut-move-up-btn', 'cut-move-down-btn', 'cut-delete-btn',
];
function keepCutConflictDraft() {
  if (cutInfoPopup.hidden) return;
  const id = summary?.cuts?.[selectedCutIndex]?.id;
  if (id == null) return;
  const values = Object.fromEntries(CUT_EDIT_CONTROL_IDS.map(key => [key, document.getElementById(key)?.value])
    .filter(([key, value]) => key.startsWith('cut-inp-') && value !== undefined));
  cutDraftAfterConflict = { id, values };
}
function restoreCutConflictDraft() {
  const draft = cutDraftAfterConflict;
  cutDraftAfterConflict = null;
  if (!draft) return;
  const index = summary?.cuts?.findIndex(cut => cut.id === draft.id);
  const segment = segments.find(seg => !seg.isGap && seg.index === index);
  if (!segment) return;
  selectedCutIndex = index;
  renderCutInfoContent(segment);
  for (const [key, value] of Object.entries(draft.values)) {
    const control = document.getElementById(key);
    if (control) control.value = value;
  }
  cutInfoPopup.hidden = false;
}

function syncCutInfoEditable() {
  const editable = canModifyPreviewItems();
  for (const id of CUT_EDIT_CONTROL_IDS) {
    const control = document.getElementById(id);
    if (!control) continue;
    // 数値欄は読み取り専用（フォーカスと選択はできる）、選択肢とボタンは押せなくする
    if (control.tagName === 'INPUT') control.readOnly = !editable;
    else control.disabled = !editable;
    control.style.opacity = editable ? '' : '0.45';
    control.style.cursor = editable ? '' : 'not-allowed';
  }
  let note = document.getElementById('cut-readonly-note');
  if (!editable && !note && cutInfoContent) {
    note = document.createElement('div');
    note.id = 'cut-readonly-note';
    note.style.cssText = 'color:#aaa;font-size:11px;margin-top:6px';
    note.textContent = isOutputMode ? '出力プレビューは閲覧専用です' : '変更するには編集ボタンを ON にしてください';
    cutInfoContent.appendChild(note);
  } else if (editable && note) {
    note.remove();
  }
}
function canModifyCuts() {
  if (canModifyPreviewItems()) return true;
  showHint(isOutputMode ? '出力プレビューは閲覧専用です' : 'カットを変えるには編集ボタンを ON にしてください');
  return false;
}

function renderCutInfoContent(seg) {
  if (seg.isGap) {
    cutInfoContent.innerHTML = '<div style="margin-bottom:8px"><b>ギャップ</b><br><span style="color:#888">' + seg.durationSec.toFixed(2) + 's</span></div>';
    return;
  }
  const cut = summary?.cuts?.[seg.index];
  if (!cut) { cutInfoContent.innerHTML = '<div>不明なカット</div>'; return; }
  const srcName = cut.src ? cut.src.split('/').pop() : 'メイン';
  const inVal = seg.inSec.toFixed(2);
  const outVal = seg.outSec.toFixed(2);
  const speedVal = seg.speed.toFixed(2);
  const toType = cut.transition_out?.type || '';
  const toDur = cut.transition_out?.duration !== undefined ? cut.transition_out.duration.toFixed(2) : '';
  const atVal = cut.at !== undefined ? String(cut.at) : '';
  cutInfoContent.innerHTML = `
    <div style="margin-bottom:6px"><b>カット #${seg.index + 1}</b> <span style="color:#888">${esc(srcName)}</span></div>
    <div style="display:flex;gap:8px;margin-bottom:6px">
      <label style="flex:1;color:#888;font-size:11px">IN <input id="cut-inp-in" type="number" step="0.01" value="${inVal}" style="width:100%;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px"></label>
      <label style="flex:1;color:#888;font-size:11px">OUT <input id="cut-inp-out" type="number" step="0.01" value="${outVal}" style="width:100%;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px"></label>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:4px">
      <label style="flex:1;color:#888;font-size:11px">速度 <input id="cut-inp-speed" type="number" step="0.01" min="0.01" value="${speedVal}" style="width:100%;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px"></label>
      <label style="flex:0;color:#888;font-size:11px">絶対位置 <input id="cut-inp-at" type="number" step="0.01" value="${atVal}" placeholder="" style="width:80px;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px"></label>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:6px">
      <label style="flex:1;color:#888;font-size:11px">OUT トランジション
        <select id="cut-inp-to-type" style="width:100%;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px">
          <option value="">なし</option>
          ${transitionTypeOptions(toType).map(type => `<option value="${escapeTransitionOptionAttribute(type)}"${toType === type ? ' selected' : ''}>${esc(type)}</option>`).join('')}
     </select>
        <input id="cut-inp-to-dur" type="number" step="0.01" min="0" value="${toDur}" placeholder="秒" style="width:100%;background:#303030;color:#fff;border:1px solid #505050;border-radius:3px;padding:2px 4px;font-size:12px;margin-top:2px">
      </label>
    </div>
    <div style="display:flex;gap:6px">
      <button id="cut-apply-btn" style="flex:1;background:#4da3ff;color:#fff;border:none;border-radius:3px;padding:4px 8px;cursor:pointer;font-size:12px">適用</button>
      <button id="cut-close-btn" style="flex:0;background:#505050;color:#fff;border:none;border-radius:3px;padding:4px 8px;cursor:pointer;font-size:12px">閉じる</button>
    </div>
    <div style="display:flex;gap:6px;margin-top:6px;border-top:1px solid #505050;padding-top:6px">
      <button id="cut-add-before-btn" style="flex:1;background:#303030;color:#aaa;border:1px solid #505050;border-radius:3px;padding:3px 6px;cursor:pointer;font-size:11px">＋前に追加</button>
      <button id="cut-add-after-btn" style="flex:1;background:#303030;color:#aaa;border:1px solid #505050;border-radius:3px;padding:3px 6px;cursor:pointer;font-size:11px">＋後に追加</button>
      <button id="cut-move-up-btn" style="flex:0;background:#303030;color:#aaa;border:1px solid #505050;border-radius:3px;padding:3px 6px;cursor:pointer;font-size:11px">▲</button>
      <button id="cut-move-down-btn" style="flex:0;background:#303030;color:#aaa;border:1px solid #505050;border-radius:3px;padding:3px 6px;cursor:pointer;font-size:11px">▼</button>
      <button id="cut-delete-btn" style="flex:0;background:#6b2020;color:#fff;border:1px solid #8b3030;border-radius:3px;padding:3px 6px;cursor:pointer;font-size:11px">✕</button>
    </div>`;
  syncCutInfoEditable();
  document.getElementById('cut-close-btn').addEventListener('click', () => { cutInfoPopup.hidden = true; });
  document.getElementById('cut-add-before-btn').addEventListener('click', () => addCutAt(selectedCutIndex, 'before'));
  document.getElementById('cut-add-after-btn').addEventListener('click', () => addCutAt(selectedCutIndex, 'after'));
  document.getElementById('cut-move-up-btn').addEventListener('click', () => moveCut(selectedCutIndex, -1));
  document.getElementById('cut-move-down-btn').addEventListener('click', () => moveCut(selectedCutIndex, 1));
  document.getElementById('cut-delete-btn').addEventListener('click', () => deleteCut(selectedCutIndex));
  document.getElementById('cut-apply-btn').addEventListener('click', async () => {
    if (selectedCutIndex < 0) return;
    if (isOutputMode) { showWriteError('出力プレビューは閲覧専用です'); return; }
    if (!canModifyCuts()) return;
    const inVal = Number(document.getElementById('cut-inp-in').value);
    const outVal = Number(document.getElementById('cut-inp-out').value);
    const speedVal = Number(document.getElementById('cut-inp-speed').value);
    const atVal = document.getElementById('cut-inp-at').value;
    const toType = document.getElementById('cut-inp-to-type').value;
    const toDur = Number(document.getElementById('cut-inp-to-dur').value);
    if (!Number.isFinite(inVal) || !Number.isFinite(outVal) || !Number.isFinite(speedVal) || speedVal <= 0) return;
    let target;
    try { target = await refreshedCutTarget(selectedCutIndex); }
    catch (e) { showWriteError(e); return; }
    if (!target) return;
    const { baseline, index: cutIndex } = target;
    const newCuts = [...(baseline?.cuts || [])];
    const cut = newCuts[cutIndex];
    if (!cut) return;
    newCuts[cutIndex] = {
      ...cut,
      in: inVal, out: outVal, speed: speedVal,
      at: atVal ? Number(atVal) : undefined,
      transition_out: toType ? { ...cut.transition_out, type: toType,
        duration: Number.isFinite(toDur) && toDur > 0 ? toDur : 0.3 } : undefined,
    };
    try {
      const res = await putPreviewProjection({ ...baseline, cuts: newCuts }, baseline);
      if (res.ok) {
        clearWriteError();
        buildSegments();
        seekTo(outputTime);
      } else {
        showWriteError(await editSaveErrorMessage(res));
      }
    } catch (e) { showWriteError(e); }
  });
}

/**
 * クリップ系の書き戻しは、送信前に現在の状態を取り直す。
 * 以前はタブが持つ summary のキャッシュをそのまま送っていたため、その間に他の書き手
 * （アプリのタイムライン・CLI）が足した item が射影から抜け落ち、書き戻し側の
 * 「射影に無い既存 item は消す」規則で無言の削除になりえた（issue #69 の調査で判明）。
 * オーバーレイ・レイヤー系は以前から送信前に取り直しているので、作法をそちらへ揃える。
 *
 * 取り直した cuts[] では対象の位置が変わりうるので、id があれば id で、無ければ
 * 件数が一致することを条件に index で指し直す。指し直せないときは中断して表示を作り直す。
 */
async function refreshedCutTarget(index) {
  const previousCuts = summary?.cuts;
  const baseline = await reloadSummary();
  const relocated = relocateCutIndex(previousCuts, index, baseline.cuts);
  const formValues = cut => [cut.src, cut.in, cut.out, cut.speed ?? 1, cut.at,
    cut.transition_out?.type, cut.transition_out?.duration];
  if (relocated >= 0
      && JSON.stringify(formValues(previousCuts[index])) === JSON.stringify(formValues(baseline.cuts[relocated]))) {
    return { index: relocated, baseline };
  }
  showWriteError(previewConflictError());
  return null;
}

// lint 契約（cuts.overlap / 最小尺 0.15s / 実尺内）を満たす空き source 区間を探す（P2-6:
// 旧実装は隣接カットと source 範囲が重なる {in: ref.out, out: ref.out+1} を作り 422 になっていた）
function findFreeSourceRange(cuts, fromSec, direction) {
  const MIN = 0.15;
  const want = 1;
  const materialEnd = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  const used = cuts.map(c => [Number(c.in) || 0, Number(c.out) || 0]).sort((a, b) => a[0] - b[0]);
  if (direction > 0) {
    let start = Math.max(0, fromSec);
    for (let guard = 0; guard <= used.length; guard++) {
      const hit = used.find(([a, b]) => a < start + MIN && b > start);
      if (!hit) break;
      start = hit[1];
    }
    const end = Math.min(start + want, materialEnd, ...used.filter(([a]) => a >= start + MIN).map(([a]) => a));
    return end - start >= MIN ? { in: start, out: end } : null;
  }
  let end = fromSec;
  for (let guard = 0; guard <= used.length; guard++) {
    const hit = used.find(([a, b]) => a < end && b > end - MIN);
    if (!hit) break;
    end = hit[0];
  }
  const start = Math.max(0, end - want, ...used.filter(([, b]) => b <= end - MIN).map(([, b]) => b));
  return end - start >= MIN && end <= materialEnd ? { in: start, out: end } : null;
}

async function addCutAt(index, where) {
  if (isOutputMode) { showWriteError('出力プレビューは閲覧専用です'); return; }
  if (!canModifyCuts()) return;
  if (!Array.isArray(summary?.cuts) || index < 0) return;
  let refreshed;
  try { refreshed = await refreshedCutTarget(index); }
  catch (e) { showWriteError(e); return; }
  if (!refreshed) return;
  const { baseline } = refreshed;
  index = refreshed.index;
  const cuts = baseline.cuts;
  if (!Array.isArray(cuts)) return;
  const ref = cuts[index];
  if (!ref) return;
  const newCut = where === 'before'
    ? findFreeSourceRange(cuts, ref.in, -1)
    : findFreeSourceRange(cuts, ref.out, 1);
  if (!newCut) {
    showWriteError('追加できる空き区間が素材内にありません。');
    return;
  }
  const idx = where === 'before' ? index : index + 1;
  const newCuts = [...cuts.slice(0, idx), newCut, ...cuts.slice(idx)];
  const res = await putPreviewProjection({ ...baseline, cuts: newCuts }, baseline)
    .catch(error => { showWriteError(error); return null; });
  if (!res) return;
  if (res.ok) {
    clearWriteError();
    buildSegments();
    seekTo(outputTime);
  } else {
    showWriteError(await editSaveErrorMessage(res));
  }
}

async function moveCut(index, dir) {
  if (isOutputMode) { showWriteError('出力プレビューは閲覧専用です'); return; }
  if (!canModifyCuts()) return;
  if (!Array.isArray(summary?.cuts) || index < 0) return;
  let refreshed;
  try { refreshed = await refreshedCutTarget(index); }
  catch (e) { showWriteError(e); return; }
  if (!refreshed) return;
  const { baseline } = refreshed;
  index = refreshed.index;
  const cuts = baseline.cuts;
  if (!Array.isArray(cuts)) return;
  const target = index + dir;
  if (target < 0 || target >= cuts.length) return;
  const newCuts = [...cuts];
  [newCuts[index], newCuts[target]] = [newCuts[target], newCuts[index]];
  const res = await putPreviewProjection({ ...baseline, cuts: newCuts }, baseline)
    .catch(error => { showWriteError(error); return null; });
  if (!res) return;
  if (res.ok) {
    clearWriteError();
    buildSegments();
    seekTo(outputTime);
  } else {
    showWriteError(await editSaveErrorMessage(res));
  }
}

async function deleteCut(index) {
  if (isOutputMode) { showWriteError('出力プレビューは閲覧専用です'); return; }
  if (!canModifyCuts()) return;
  if (!Array.isArray(summary?.cuts) || index < 0) return;
  let refreshed;
  try { refreshed = await refreshedCutTarget(index); }
  catch (e) { showWriteError(e); return; }
  if (!refreshed) return;
  const { baseline } = refreshed;
  index = refreshed.index;
  const cuts = baseline.cuts;
  if (!Array.isArray(cuts) || cuts.length <= 1) return;
  const newCuts = [...cuts.slice(0, index), ...cuts.slice(index + 1)];
  const res = await putPreviewProjection({ ...baseline, cuts: newCuts }, baseline)
    .catch(error => { showWriteError(error); return null; });
  if (!res) return;
  if (res.ok) {
    clearWriteError();
    buildSegments();
    seekTo(outputTime);
  } else {
    showWriteError(await editSaveErrorMessage(res));
  }
}

playToggle.addEventListener('click', () => isPlaying ? pause() : play());
frameBack.addEventListener('click', () => { pause(); seekTo(outputTime - 1 / fps); });
frameForward.addEventListener('click', () => { pause(); seekTo(outputTime + 1 / fps); });
skipBack.addEventListener('click', () => { pause(); seekTo(outputTime - 10); });
skipForward.addEventListener('click', () => { pause(); seekTo(outputTime + 10); });
seek.addEventListener('input', () => {
  const t = Number(seek.value);
  const w = isPlaying; if (w) pause();
  seekTo(t);
  if (w) play();
});
// カット情報はダブルクリックでだけ開く。
// 旧実装は「ドラッグを伴わないクリック」で開いていたが、シークバーをクリックして位置を
// 飛ばすのは最も普通の操作なので、位置を変えるたびに毎回開いてしまっていた（実機報告 2026-08-07）。
// 単クリック = 移動だけ / ダブルクリック = そのカットの情報、と分ける。
// （seek-visual は pointer-events:none でクリックを受けられないため range 側で受ける）
seek.title = 'ドラッグ / クリックで移動・ダブルクリックでカット情報';
seek.addEventListener('dblclick', () => { showCutInfoAt(Number(seek.value)); });

// 文字入力を受ける input 型だけ素通しする（シェルの isEditable と同じ判定）。
// INPUT を無差別に除外すると、シークバー（type=range）をクリックした後フォーカスが
// そこに残り、Space の再生トグルが飲まれる（実機報告: 効かない時がある）
const NON_TEXT_INPUT_TYPES = ['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image'];
document.addEventListener('keydown', (e) => {
  if (e.target?.tagName === 'SELECT' || isTextEditingTarget(e.target)) return;
  if (e.code === 'Space' && e.target?.closest?.('#toolbar-more, #toolbar-overflow button')) return;
  if (e.target === zoomSlider && zoomSlider.closest('#toolbar-overflow')
      && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.code)) return;
  // 断片のダブルクリック編集中（contenteditable）は文字入力とカーソル操作が優先。
  // ここを抜けないと ← → が「1 コマ戻す/送る」に取られてキャレットが動かず、
  // Space も再生トグルになって空白が打てない
  if (e.target?.isContentEditable || (e.target?.closest && e.target.closest('[contenteditable="true"]'))) return;
  switch (e.code) {
    case 'Space': e.preventDefault(); isPlaying ? pause() : play(); break;
    case 'ArrowLeft': e.preventDefault(); pause(); seekTo(outputTime - 1 / fps); break;
    case 'ArrowRight': e.preventDefault(); pause(); seekTo(outputTime + 1 / fps); break;
    case 'ArrowUp': e.preventDefault(); pause(); seekTo(outputTime - 10); break;
    case 'ArrowDown': e.preventDefault(); pause(); seekTo(outputTime + 10); break;
    case 'Home': e.preventDefault(); seekTo(0); break;
    case 'End': e.preventDefault(); seekTo(totalDuration); break;
    case 'Comma': e.preventDefault(); pause(); seekTo(snapToCut(segments, outputTime, -1)); break;
    case 'Period': e.preventDefault(); pause(); seekTo(snapToCut(segments, outputTime, 1)); break;
    case 'Slash': if (!e.shiftKey) { e.preventDefault(); shortcutHelp.hidden = !shortcutHelp.hidden; } break;
    case 'Escape': shortcutHelp.hidden = true; setLayerSelected(null); closeCutInfo(); break;
    case 'Digit0': e.preventDefault(); resetSelectedOverlayTransform(); break;
    case 'Delete':
    case 'Backspace': e.preventDefault(); deleteSelectedOverlay(); break;
    case 'KeyZ': handlePreviewHistoryShortcut(e); break;
  }
});
// スピナーは「本当に待たされている時」だけ出す。waiting はカット跨ぎやシークで日常的に
// 一瞬立つため、素直に反映すると点滅が読み込み中の体感を実際より重くする
// （実測 beat-pv: 13 回の点灯のうち 12 回が 400ms 未満）。立ち上がりだけ遅らせ、消すのは即座に。
const LOADING_SPINNER_DELAY_MS = 400;
let loadingSpinnerTimer = 0;
function showLoading() {
  if (loadingSpinnerTimer || loadingIndicator.style.display === 'block') return;
  loadingSpinnerTimer = setTimeout(() => {
    loadingSpinnerTimer = 0;
    loadingIndicator.style.display = 'block';
  }, LOADING_SPINNER_DELAY_MS);
}
function hideLoading() {
  if (loadingSpinnerTimer) { clearTimeout(loadingSpinnerTimer); loadingSpinnerTimer = 0; }
  loadingIndicator.style.display = 'none';
}
video.addEventListener('loadstart', showLoading);
video.addEventListener('canplay', hideLoading);
video.addEventListener('waiting', showLoading);
video.addEventListener('playing', hideLoading);
// シーク完了で待ちは解消している。seeked を拾わないと、一時停止中のシークでは
// playing が来ないためスピナーが出たまま残る
video.addEventListener('seeked', hideLoading);
video.addEventListener('error', hideLoading);

// --- Pen mode ---
const penToggle = document.getElementById('pen-toggle');
penToggle.addEventListener('click', () => {
  applyToolMode(window.akari?.annotationTool === 'pen' ? 'none' : 'pen');
});
annotationPinToggle?.addEventListener('click', () => {
  applyToolMode(window.akari?.annotationTool === 'pin' ? 'none' : 'pin');
});
annotationRangeToggle?.addEventListener('click', () => {
  applyToolMode(window.akari?.annotationTool === 'range' ? 'none' : 'range');
});
// Pointer events for pen drawing on zoomLayer
zoomLayer.addEventListener('pointerdown', onPenPointerDown);
zoomLayer.addEventListener('pointermove', onPenPointerMove);
zoomLayer.addEventListener('pointerup', onPenPointerUp);
zoomLayer.addEventListener('pointerleave', onPenPointerUp);

// --- Edit mode（オーバーレイのドラッグ編集のみ。レイヤー/字幕スタイルの編集は shell 側の担当） ---
function computePreviewToolModeState(mode, options = {}) {
  const requested = mode === 'edit' || mode === 'pen' || mode === 'pin' || mode === 'range' ? mode : 'none';
  const activeMode = options.readOnly ? 'none' : requested;
  const nextEdit = activeMode === 'edit';
  const nextDrawing = activeMode === 'pen' || activeMode === 'pin' || activeMode === 'range';
  return {
    mode: activeMode,
    editMode: nextEdit,
    penActive: nextDrawing,
    editPressed: String(nextEdit),
    penPressed: String(activeMode === 'pen'),
    cursor: nextDrawing ? 'crosshair' : '',
    penPointerEvents: nextDrawing ? 'auto' : 'none',
  };
}

function canModifyPreviewItems() {
  return Boolean(editMode && !isOutputMode);
}
// edit.json の locked（とロックしたグループの中）は「選べるが変えられない」。
function isLockedPreviewId(id) {
  if (id === null || id === undefined) return false;
  if (window.akari?.interaction?.lockBlocker) return Boolean(window.akari.interaction.lockBlocker(id));
  const locked = window.akari?.lockedIds;
  if (!locked?.has) return false;
  const tree = Array.isArray(selectionData?.tree) ? selectionData.tree : [];
  const seen = new Set();
  for (let current = String(id); current && !seen.has(current);) {
    if (locked.has(current)) return true;
    seen.add(current);
    current = tree.find(node => node?.id === current)?.parentId ?? null;
  }
  return false;
}
function canModifyLayer(id) {
  return canModifyPreviewItems() && !isLockedPreviewId(id);
}

function applyToolMode(mode) {
  const next = computePreviewToolModeState(mode, { readOnly: isOutputMode });
  editMode = next.editMode;
  window.akari = window.akari || {};
  window.akari.editMode = editMode;
  const annotationTool = next.mode === 'pen' || next.mode === 'pin' || next.mode === 'range' ? next.mode : null;
  window.akari.annotationTool = annotationTool;
  editToggle.setAttribute('aria-pressed', next.editPressed);
  penToggle.setAttribute('aria-pressed', next.penPressed);
  const pinToggle = document.getElementById('annotation-pin-toggle');
  const rangeToggle = document.getElementById('annotation-range-toggle');
  if (pinToggle) pinToggle.setAttribute('aria-pressed', String(next.mode === 'pin'));
  if (rangeToggle) rangeToggle.setAttribute('aria-pressed', String(next.mode === 'range'));
  penEnable(next.penActive);
  zoomLayer.style.cursor = next.cursor;
  document.body.style.cursor = next.cursor;
  window.akari.annotationController?.setToolMode?.(annotationTool);
  globalThis.window?.akari?.captionSelect?.setDrawingToolActive?.(next.penActive);
  // ペン中以外はクリック選択で対象の情報を見られるようにする。編集 OFF のあいだは
  // interaction 側を readOnly: true にし、誤ドラッグや意図しない書き込みは従来どおり防ぐ。
  stage.style.pointerEvents = 'auto';
  if (next.penActive) {
    window.akari?.interaction?.setEnabled?.(false);
    if (selectedLayerId !== null) setLayerSelected(null);
  } else {
    const editable = canModifyPreviewItems();
    window.akari?.interaction?.setEnabled?.(true, { readOnly: !editable });
    for (const el of stage.querySelectorAll('[data-overlay-id][data-akari-active]')) {
      window.akari.interaction?.applyOverlayHitPolicy?.(el);
      window.akari.interaction?.syncOverlayHitRegion?.(el);
    }
    if (!editable) {
      if (cropModeActive) setCropMode(false);
      if (perspectivePanelOpen) setPerspectivePanelOpen(false);
    }
    updateLayerSelectBox();
  }
  if (!cutInfoPopup.hidden) syncCutInfoEditable();
  cutFx.update?.();
  updateSelectionHint();
}

function setEditMode(next) {
  applyToolMode(next ? 'edit' : 'none');
}
editToggle.addEventListener('click', () => {
  applyToolMode(editMode ? 'none' : 'edit');
});
// 選択は interaction 側で変わるので、ポインタ操作のたびに見に行く（差分があるときだけ描く）
for (const type of ['pointerup', 'click']) {
  document.addEventListener(type, () => {
    if (selectedLayerId !== null && document.querySelector('[data-akari-interaction-selected]')) {
      setLayerSelected(null);
      return;
    }
    updateSelectionHint();
  });
}
window.addEventListener('akari-preview-scope-selection', () => updateSelectionHint());
// --- Indicator popup ---
indicatorBtn.addEventListener('click', () => {
  const h = indicatorPopup.hidden;
  indicatorPopup.hidden = !h;
  indicatorBtn.setAttribute('aria-pressed', String(!h));
  indicatorBtn.setAttribute('aria-expanded', String(h));
  // h = 「閉じていた」= これから開く時に描画する（P2-8: 判定が反転していて開くと空白だった）
  if (h) renderIndicators();
});
function renderIndicators() {
  const declared = Array.isArray(summary?.indicators) ? summary.indicators : [];
  const approximation = frameEngineEnabled ? ['プレビューは近似・最終音声は書き出しで確認'] : [];
  const adjustApproximation = !frameEngineEnabled && [
    ...(summary?.cuts ?? []),
    ...(summary?.layers ?? []),
    ...(summary?.filters ?? []),
  ].some(item => computeAdjustCssVisual(item?.adjust)?.hasApproximation === true)
    ? ['色調整は近似表示'] : [];
  const clipLutReplacement = !frameEngineEnabled && summary?.videoFx?.look
    && (summary?.cuts ?? []).some(cut =>
      typeof summary?.adjustLutCubeTexts?.[String(cut?.id)] === 'string')
    ? ['clip LUT はグローバル LUT を置換'] : [];
  const ind = [...new Set([
    ...declared,
    ...videoFxFailedIndicators,
    ...approximation,
    ...adjustApproximation,
    ...clipLutReplacement,
  ])];
  if (!Array.isArray(ind) || !ind.length) {
    indicatorPopup.innerHTML = '<div class="indicator-item"><span class="val">指標なし</span></div>';
    return;
  }
  indicatorPopup.innerHTML = ind.map(i => `<div class="indicator-item"><span class="key">${esc(i)}</span></div>`).join('');
}

// --- Waveform toggle ---
let waveformVisible = false;
waveformToggle.addEventListener('click', () => {
  waveformVisible = !waveformVisible;
  waveformRow.hidden = !waveformVisible;
  waveformToggle.setAttribute('aria-pressed', String(waveformVisible));
  saveSettings({ waveformVisible });
  if (waveformVisible) setupWaveform();
});

// --- Zoom ---
const ZOOM_MIN = 0.25, ZOOM_MAX = 8;
function panLimits() {
  return {
    x: Math.max(0, (previewStage.clientWidth * zoom - previewPane.clientWidth) / 2),
    y: Math.max(0, (previewStage.clientHeight * zoom - previewPane.clientHeight) / 2),
  };
}
function clampPan(value) {
  const limits = panLimits();
  return {
    x: Math.max(-limits.x, Math.min(limits.x, value.x)),
    y: Math.max(-limits.y, Math.min(limits.y, value.y)),
  };
}
function updateZoom() {
  pan = clampPan(pan);
  zoomLayer.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
  zoomValue.textContent = `${Math.round(zoom * 100)}%`;
  zoomSlider.value = Math.log2(zoom / ZOOM_MIN) / Math.log2(ZOOM_MAX / ZOOM_MIN);
  previewPane.classList.toggle('is-draggable', zoom > 1);
  if (zoom <= 1) previewPane.classList.remove('is-dragging');
  updateMinimap();
  globalThis.window?.akari?.captionSelect?.refresh?.();
}
zoomToggle.addEventListener('click', () => { const o = !zoomPopup.hidden; zoomPopup.hidden = o; zoomToggle.setAttribute('aria-expanded', String(!o)); });
zoomSlider.addEventListener('input', () => { zoom = ZOOM_MIN * Math.pow(ZOOM_MAX / ZOOM_MIN, Number(zoomSlider.value)); pan = { x: 0, y: 0 }; updateZoom(); saveSettings({ zoom }); });
document.querySelectorAll('.zoom-preset[data-zoom]').forEach(btn => {
  btn.addEventListener('click', () => { zoom = Number(btn.dataset.zoom); pan = { x: 0, y: 0 }; updateZoom(); zoomPopup.hidden = true; zoomToggle.setAttribute('aria-expanded', 'false'); saveSettings({ zoom }); });
});
previewPane.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom + (e.deltaY > 0 ? -0.1 : 0.1) * zoom));
  pan = { x: 0, y: 0 }; updateZoom();
}, { passive: false });
function isDirectManipulationTarget(e) {
  const target = e.target;
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-overlay-id], [data-akari-interaction], #caption-plate')) return true;
  return Boolean(findLayerHit(e));
}
// overlay-interaction は document capture で pointer 系を受ける。previewPane capture では
// document 側が先に断片ドラッグを開始してしまうため、パンだけはその外側の window capture で
// 判定し、開始したポインタ列を document へ到達させない。
window.addEventListener('pointerdown', (e) => {
  // ペン使用中はパンでポインタを奪わない（P2-3: ズーム中に注釈が描けなかった）
  if (zoom <= 1 || penActive || e.button !== 0 || !previewPane.contains(e.target)) return;
  // preventDefault() は click 合成も止めるため、操作可能な UI はパン判定より先に素通しする。
  if (e.target.closest('button, [role="button"], input, textarea, select, a[href]')) return;
  // 選択・ドラッグ・ダブルクリック編集を優先する。操作面から明示的にパンする時だけ Alt を使う。
  if (!e.altKey && isDirectManipulationTarget(e)) return;
  e.preventDefault();
  e.stopPropagation();
  drag = { startX: e.clientX - pan.x, startY: e.clientY - pan.y };
  drag.pointerId = e.pointerId;
  previewPane.setPointerCapture(e.pointerId);
  previewPane.classList.add('is-dragging');
}, true);
window.addEventListener('pointermove', (e) => {
  if (!drag || drag.pointerId !== e.pointerId) return;
  e.preventDefault();
  e.stopPropagation();
  pan = clampPan({ x: e.clientX - drag.startX, y: e.clientY - drag.startY });
  updateZoom();
}, true);
function finishPan(e) {
  if (!drag || drag.pointerId !== e.pointerId) return;
  e.preventDefault();
  e.stopPropagation();
  drag = null;
  previewPane.classList.remove('is-dragging');
  if (previewPane.hasPointerCapture(e.pointerId)) previewPane.releasePointerCapture(e.pointerId);
}
window.addEventListener('pointerup', finishPan, true);
window.addEventListener('pointercancel', finishPan, true);
fullscreenToggle.addEventListener('click', () => {
  if (document.fullscreenElement) { document.exitFullscreen(); fullscreenToggle.innerHTML = fullscreenIcon; fullscreenToggle.setAttribute('aria-pressed', 'false'); }
  else { previewPane.requestFullscreen(); fullscreenToggle.innerHTML = restoreIcon; fullscreenToggle.setAttribute('aria-pressed', 'true'); }
});

// --- Declarative runtime loading ---
const runtimeScriptLoads = new Map();
function loadRuntimeScript(src) {
  if (!runtimeScriptLoads.has(src)) runtimeScriptLoads.set(src, new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = src; el.async = false;
    el.onload = resolve;
    el.onerror = () => { runtimeScriptLoads.delete(src); el.remove(); reject(new Error(`${src} を読み込めませんでした`)); };
    document.head.appendChild(el);
  }));
  return runtimeScriptLoads.get(src);
}
let runtimeManifestReady;
// 書き出しと同じ判断材料（/runtimes.json の ready）で待つ。待ち方（poll と上限）は
// page-runtime と同じ意味にし、上限は契約の既定 30 秒。
const RUNTIME_READY_TIMEOUT_MS = 30000;
const RUNTIME_READY_POLL_MS = 10;
async function waitForRuntimeReady(entry, runtime, rec) {
  const overlayId = String(rec.el.dataset.overlayId ?? 'unknown');
  const started = performance.now();
  while (true) {
    const inspected = runtime.inspect(rec.el);
    if (inspected?.status === 'ready') return;
    if (inspected?.status === 'error') {
      console.warn(`[preview] runtime ${entry.id} overlay ${overlayId} failed to initialize`, inspected.error?.message ?? '');
      return;
    }
    if (performance.now() - started >= RUNTIME_READY_TIMEOUT_MS) {
      console.warn(`[preview] runtime ${entry.id} overlay ${overlayId} did not become ready within ${RUNTIME_READY_TIMEOUT_MS}ms`);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, RUNTIME_READY_POLL_MS));
  }
}
async function ensureRuntimes(overlays) {
  runtimeManifestReady ??= fetch('/runtimes.json').then(response => {
    if (!response.ok) throw new Error('runtime manifest could not be loaded');
    return response.json();
  }).catch(error => { runtimeManifestReady = null; throw error; });
  const manifest = await runtimeManifestReady;
  for (const entry of manifest.runtimes) {
    const matching = overlays.filter(rec => rec.el.querySelector(entry.selector));
    if (!matching.length) continue;
    for (const rec of matching) {
      if (entry.fragmentBaseAttribute && rec.fragmentUrl) rec.el.setAttribute(entry.fragmentBaseAttribute, rec.fragmentUrl);
    }
    await loadRuntimeScript(manifest.registry);
    const descriptors = matching.flatMap(rec => [...rec.el.querySelectorAll(entry.selector)].map(node => JSON.parse(node.textContent)));
    for (const script of entry.scripts) {
      if (!script.when || descriptors.some(d => Array.isArray(d?.[script.when.nonEmptyArray]) && d[script.when.nonEmptyArray].length)) await loadRuntimeScript(script.url);
    }
    window.akari?.[entry.browserGlobal]?.configure?.(entry.id === 'three'
      ? { ...(entry.options ?? {}), previewDiagnostics: true } : (entry.options ?? {}));
    for (const rec of matching) rec.runtimeIds.add(entry.id);
  }
}
let itemKeyframesRuntimeReady;
function ensureItemKeyframesRuntime() {
  if (!itemKeyframesRuntimeReady) {
    itemKeyframesRuntimeReady = import('/keyframes.mjs').then(() => {
      if (typeof window.akari?.keyframes?.interpolateKeyframes !== 'function') {
        throw new Error('item keyframes runtime did not initialize');
      }
      return true;
    });
  }
  return itemKeyframesRuntimeReady;
}
let itemMotionRuntimeReady;
function ensureItemMotionRuntime() {
  if (!itemMotionRuntimeReady) {
    itemMotionRuntimeReady = import('/item-motion.js').then(() => {
      if (typeof window.akari?.itemMotion?.evaluateOverlayMotion !== 'function') {
        throw new Error('item motion runtime did not initialize');
      }
      return true;
    });
  }
  return itemMotionRuntimeReady;
}
// プレビューの描画バッファ上限（長辺 px）。書き出しには渡さないので最終品質は不変。
// プレビューは「位置と動きを掴む」用途なので等倍で描く必要がない。
const PREVIEW_3D_MAX_RENDER_SIZE = 720;
let previewVgpuScale = 0.5;
previewVgpuScale = normalizeVgpuPreviewScale(savedSettings.vgpuPreviewScale);
const vgpuScalePresets = document.querySelectorAll('#zoom-popup .vgpu-scale-preset');
function syncVgpuScalePresets() {
  vgpuScalePresets.forEach(btn => {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.vgpuScale) === previewVgpuScale));
  });
}
syncVgpuScalePresets();
vgpuScalePresets.forEach(btn => {
  btn.addEventListener('click', () => {
    previewVgpuScale = normalizeVgpuPreviewScale(Number(btn.dataset.vgpuScale));
    syncVgpuScalePresets();
    saveSettings({ vgpuPreviewScale: previewVgpuScale });
    if (!isPlaying) updateOverlays();
  });
});

// --- Overlay runtime ---
function createOverlayRuntime() {
  const overlays = [];
  let mountGeneration = 0;
  function unmount() {
    mountGeneration++;
    for (const o of overlays) {
      for (const runtime of window.akari?.runtimes?.forContainer(o.el) ?? []) runtime.dispose(o.el);
    }
    stage.querySelectorAll('[data-overlay-id]').forEach(el => el.remove());
    overlays.length = 0;
  }
  // 断片の vw/vh 系単位をステージ基準へ（viewport-units.js。shell の overlay-runtime と同じ）。
  // プレビューはステージを scale() で縮めるため、素の vw はウィンドウ幅基準となり書き出しとずれる。
  function applyViewportUnits(el) {
    window.akari?.viewportUnits?.applyAll(el);
  }
  // 断片 HTML の流し込み。params + data-akari-slot の差し込み（/slot-params.js —
  // shell の runtimeJavaScript・render-cut の rasterize と同じ唯一の注入実装）と、
  // data-mirror="text" 層の aria-hidden（overlay-runtime.js の mount と同じ）をここで揃える
  // （task/2026-09-02-preview-perf: パリティ。以前は placeholder 文字がそのまま出ていた）。
  function setOverlayFragmentHtml(container, html, params) {
    const template = document.createElement('template');
    template.innerHTML = html || '';
    const rendered = window.akari?.slotParams?.renderTextSlots?.(template.content, params);
    container.replaceChildren(rendered ?? template.content.cloneNode(true));
    for (const mirror of container.querySelectorAll('[data-mirror="text"]')) {
      mirror.setAttribute('aria-hidden', 'true');
    }
  }
  // 表の ready: "async" のランタイムは、最初の描画前に書き出しと同じ inspect().status を待つ。
  // 判断材料は /runtimes.json の ready ただ 1 つ（entry ごとの分岐は持たない）。
  async function mountDeclaredRuntimes() {
    const manifest = await runtimeManifestReady;
    if (!manifest) return;
    for (const entry of manifest.runtimes) {
      if (entry.ready !== 'async' || !entry.browserGlobal) continue;
      const runtime = window.akari?.[entry.browserGlobal];
      if (!runtime || typeof runtime.inspect !== 'function' || typeof runtime.render !== 'function') {
        console.warn(`[preview] runtime ${entry.id} is ready: "async" but has no inspect(); not waiting`);
        continue;
      }
      for (const rec of overlays) {
        if (!rec.runtimeIds.has(entry.id)) continue;
        runtime.render(rec.el, 0, {syncVideos:true, maxRenderSize: PREVIEW_3D_MAX_RENDER_SIZE, previewScale: previewVgpuScale, fps: rec.fps || fps || 30});
        await waitForRuntimeReady(entry, runtime, rec);
        // 「待ってから描けた」ことをテストと診断が観測できる印（描画の可否には使わない）。
        rec.el.dataset.akariRuntimeReady = 'true';
      }
    }
  }
  function mount(s) {
    unmount();
    if (!Array.isArray(s?.overlays)) return;
    const generation = mountGeneration;
    // 断片の実体を先に全部そろえる。衝突名の退避は「同じページに載る断片」全体を
    // edit.json の順で見ないと決まらない（ファイル参照の断片も同じ規則に揃える）。
    const specs = s.overlays.map((o, index) => {
      const rawHtml = typeof o.html === 'string' ? o.html : '';
      return { o, index, rawHtml, needsFetch: Boolean(rawHtml && !rawHtml.trimStart().startsWith('<')) };
    });
    const loads = specs.map(spec => spec.needsFetch
      ? fetch(resolveMediaUrl(spec.rawHtml)).then(r => (r.ok ? r.text() : '')).catch(() => '')
      : Promise.resolve(spec.rawHtml));
    void Promise.all(loads).then(async (sources) => {
      if (generation !== mountGeneration) return;
      const scoped = scopeFragmentCss(specs.map((spec, index) => ({
        id: String(spec.o.id),
        html: sources[index] || '',
      })));
      const frag = document.createDocumentFragment();
      for (let index = 0; index < specs.length; index += 1) {
        const { o } = specs[index];
        const rawHtml = specs[index].rawHtml;
        const sourceHtml = sources[index] || '';
        const scopedHtml = scoped[index]?.html ?? sourceHtml;
        const c = document.createElement('div');
        c.dataset.overlayId = String(o.id);
        const fragmentHash = s.fragmentHashes?.[c.dataset.overlayId];
        if (typeof fragmentHash === 'string') c.dataset.akariFragmentHash = fragmentHash;
        c.dataset.start = String(o.start);
        c.dataset.duration = String(o.duration);
        if (o.role !== undefined && o.role !== null) c.dataset.role = String(o.role);
        c.style.cssText = 'position:absolute;inset:0;pointer-events:none;visibility:hidden;touch-action:none;';
        // 2026-08-07 オーナー裁定: role==="background" は
        // ずらせない・必ずフレームを埋める種別。--x/--y/--scale/--rotate を無条件で恒等値へ
        // ロックする（transform も vars 経由の抜け道も無視する。overlay-runtime.js の mount・
        // render-cut の rasterize.mjs の renderOverlayNode と同じロック）。
        const isBackground = o.role === 'background';
        const t = o.transform || {};
        c.style.setProperty('--x', isBackground ? '0px' : `${t.x||0}px`);
        c.style.setProperty('--y', isBackground ? '0px' : `${t.y||0}px`);
        c.style.setProperty('--scale', isBackground ? '1' : String(t.scale||1));
        for (const [key, css] of [['scaleX', '--scale-x'], ['scaleY', '--scale-y']]) {
          if (t[key] !== undefined) c.style.setProperty(css, String(t[key]));
          else c.style.removeProperty(css);
        }
        c.style.setProperty('--rotate', isBackground ? '0deg' : `${t.rotate||0}deg`);
        c.style.transform = 'translate(var(--x,0px), var(--y,0px)) rotate(var(--rotate,0deg)) scale(var(--scale-x,var(--scale,1)),var(--scale-y,var(--scale,1)))';
        if (o.vars && typeof o.vars === 'object') {
          for (const [k, v] of Object.entries(o.vars)) {
            if (k.startsWith('--') && (typeof v === 'string' || typeof v === 'number')) c.style.setProperty(k, String(v));
          }
        }
        if (isBackground) {
          c.style.setProperty('--x', '0px');
          c.style.setProperty('--y', '0px');
          c.style.setProperty('--scale', '1');
          c.style.setProperty('--scale-x', '1');
          c.style.setProperty('--scale-y', '1');
          c.style.setProperty('--rotate', '0deg');
        }
        // html は「< で始まればインライン、それ以外はファイルパス参照」（shell と同一解釈。lint 契約はパス参照が正）
        const rec = {
          el: c,
          start: o.start,
          duration: o.duration,
          visible: false,
          runtimeIds: new Set(),
          params: o.params,
          sourceHtml,
          scopedHtml,
          fragmentUrl: rawHtml && !rawHtml.trimStart().startsWith('<')
            ? new URL(resolveMediaUrl(rawHtml), document.baseURI).href
            : o.htmlPath ? new URL(resolveMediaUrl(o.htmlPath), document.baseURI).href : null,
          hitPolicyPending: false,
          ...((Array.isArray(o.keyframes) || o.motion || o.motionSource) ? {
            keyframes: o.keyframes,
            motion: o.motion,
            motionSource: o.motionSource,
            motionParents: o.motionParents,
            keyframeUnit: o.keyframeUnit,
            fps: Number(s?.output?.fps) || fps || 30,
            statics: {
              x: isBackground ? 0 : Number(t.x ?? 0),
              y: isBackground ? 0 : Number(t.y ?? 0),
              scale: isBackground ? 1 : Number(t.scale ?? 1),
              ...(!isBackground && t.scaleX !== undefined ? { scaleX: t.scaleX } : {}),
              ...(!isBackground && t.scaleY !== undefined ? { scaleY: t.scaleY } : {}),
              rotate: isBackground ? 0 : Number(t.rotate ?? 0),
              opacity: Number(o.opacity ?? 1),
            },
            isBackground,
          } : {}),
        };
        setOverlayFragmentHtml(c, scopedHtml, o.params);
        applyViewportUnits(c);
        if (specs[index].needsFetch) window.akari.interaction?.invalidateOverlayHitPolicy?.(c);
        frag.appendChild(c);
        overlays.push(rec);
      }
      stage.appendChild(frag);
      await ensureRuntimes([...overlays]);
      if (generation !== mountGeneration) return;
      await mountDeclaredRuntimes();
      if (generation !== mountGeneration) return;
      updateOverlays();
    }).catch(error => console.error("[preview] runtime loading failed", error));
  }
  async function refreshChanged(changedPaths, overlayIds) {
    if (!changedPaths?.some(p => p !== 'edit.json' && p !== 'captions.json')) return;
    const ids = new Set((overlayIds ?? []).map(String));
    const paths = new Set(changedPaths.map(p => String(p).replaceAll('\\', '/')));
    const touched = [];
    for (const rec of overlays) {
      const fragmentPath = rec.fragmentUrl
        ? decodeURIComponent(new URL(rec.fragmentUrl).pathname).replace(/^\/+/, '') : null;
      if (!ids.has(rec.el.dataset.overlayId) && !paths.has(fragmentPath)) continue;
      touched.push(rec);
      // 断片ファイルだけでなく、断片が参照する 3D モデル等の変更でも、その断片の
      // ランタイムは作り直す（ディスク上のアセットを取り直すため）。HTML の差し替えは
      // 下のスコープ再計算で必要になったときだけ行う。
      for (const runtime of window.akari?.runtimes?.forContainer(rec.el) ?? []) runtime.dispose(rec.el);
      rec.runtimeIds.clear();
      const overlay = summary?.overlays?.find(o => String(o.id) === rec.el.dataset.overlayId);
      if (typeof overlay?.html === 'string' && overlay.html.trimStart().startsWith('<')) {
        rec.sourceHtml = overlay.html;
        rec.params = overlay.params;
      }
      if (fragmentPath && paths.has(fragmentPath)) {
        const url = new URL(rec.fragmentUrl);
        url.searchParams.set('akari_preview_rev', String(Date.now()));
        const response = await fetch(url);
        if (!response.ok) throw new Error(`fragment reload failed: ${fragmentPath}`);
        // サーバーが返すのは断片の生ソース。スコープは下で全断片に対して掛け直す。
        rec.sourceHtml = await response.text();
        rec.params = overlay?.params;
      }
      rec._anims = null;
    }
    if (touched.length === 0) return;
    // 断片が 1 つ変わると、衝突相手との関係で他の断片の接尾辞も変わりうる。
    // 変わった断片だけを差し替え、ディスク上の生ソースは保持する。
    const scoped = scopeFragmentCss(overlays.map(rec => ({
      id: rec.el.dataset.overlayId,
      html: rec.sourceHtml ?? '',
    })));
    for (let index = 0; index < overlays.length; index += 1) {
      const rec = overlays[index];
      const nextHtml = scoped[index]?.html ?? rec.sourceHtml ?? '';
      if (nextHtml === rec.scopedHtml) continue;
      setOverlayFragmentHtml(rec.el, nextHtml, rec.params);
      applyViewportUnits(rec.el);
      window.akari.interaction?.invalidateOverlayHitPolicy?.(rec.el);
      rec.scopedHtml = nextHtml;
    }
    // 触れた断片はすべて作り直す（3D のモデル追加・差し替えを次の tick で読み直す）。
    await ensureRuntimes(touched);
    for (const rec of overlays) {
      rec.hitPolicyPending = rec.visible;
      rec._anims = null;
    }
  }
  // 断片の実寸はアニメで毎フレーム変わりうる。外枠のサイズは固定なのでキャッシュ判定が
  // できず、可視中の断片は毎回測り直す（同時に見えている断片は通常 1〜3 枚）。
  function syncHitRegion(el) {
    window.akari.interaction?.syncOverlayHitRegion?.(el);
  }

  function tick(t) {
    for (const o of overlays) {
      const v = o.start <= t && t < o.start + o.duration;
      if (v !== o.visible) {
        o.el.style.visibility = v ? 'visible' : 'hidden';
        // 断片の出入りアニメは `[data-akari-active] .foo { animation: ... }` で宣言する規約
        // （overlay-authoring/telop.md）。shell の overlay-runtime は必ずこの属性を立てる。
        // Web UI は visibility しか切り替えておらず、規約どおりに書かれた断片は
        // base opacity:0 のまま一切アニメせず「何も出ない」状態になっていた。
        o.el.toggleAttribute('data-akari-active', v);
        o.hitPolicyPending = v;
        // ゲート属性の付け外しでアニメの顔ぶれが変わるのでキャッシュを捨てる
        o._anims = null;
        // 見えなくなったら GPU リソースを返す（shell の overlay-runtime と同じ）
        if (!v) for (const runtime of window.akari?.runtimes?.forContainer(o.el) ?? []) runtime.dispose(o.el);
        o.visible = v;
      }
      if (!v) continue;
      const ms = Math.max(0, (t - o.start) * 1000);
      if (o.motion || o.motionSource || Array.isArray(o.keyframes)) {
        const state = window.akari.itemMotion.evaluateOverlayMotion({ ...o, transform: o.statics,
          opacity: o.statics.opacity }, t, o.fps);
        o.el.style.setProperty('--x', o.isBackground ? '0px' : `${state.x}px`);
        o.el.style.setProperty('--y', o.isBackground ? '0px' : `${state.y}px`);
        o.el.style.setProperty('--scale', o.isBackground ? '1' : String(state.scale));
        o.el.style.setProperty('--scale-x', o.isBackground ? '1' : String(state.scaleX));
        o.el.style.setProperty('--scale-y', o.isBackground ? '1' : String(state.scaleY));
        o.el.style.setProperty('--rotate', o.isBackground ? '0deg' : `${state.rotate}deg`);
        o.el.style.setProperty('opacity', String(state.opacity));
        o.el.style.clipPath = window.akari.itemMotion.motionRevealCss(state);
      } else if (Array.isArray(o.keyframes)) {
        const state = window.akari.keyframes.interpolateKeyframes(o.keyframes, ms * o.fps / 1000, {
          statics: o.statics,
        });
        o.el.style.setProperty('--x', o.isBackground ? '0px' : `${state.x}px`);
        o.el.style.setProperty('--y', o.isBackground ? '0px' : `${state.y}px`);
        o.el.style.setProperty('--scale', o.isBackground ? '1' : String(state.scale));
        o.el.style.setProperty('--scale-x', o.isBackground ? '1' : String(state.scaleX ?? state.scale));
        o.el.style.setProperty('--scale-y', o.isBackground ? '1' : String(state.scaleY ?? state.scale));
        o.el.style.setProperty('--rotate', o.isBackground ? '0deg' : `${state.rotate}deg`);
        o.el.style.setProperty('opacity', String(state.opacity));
      }
      // getAnimations({subtree:true}) のコストは「ドキュメント全体に現存する CSS animation の
      // 総数」にほぼ比例する（overlay-runtime.js の注記。実測の地雷）。断片のアニメは
      // `[data-akari-active]` ゲートで宣言する規約なので、可視の間は顔ぶれが変わらない。
      // 毎フレーム引き直さず、可視化時と 250ms ごとだけ引き直す（遅れて生えるものも拾える）。
      //
      // 3D 断片も必ずここを通す。three のシーンは three 側が時刻を持つ（mixer.setTime）が、
      // 断片の **CSS** アニメを進めるのは誰の仕事でもなくなる。以前はこの手前で continue して
      // いたため、3D 宣言を含む断片の CSS アニメが 1 本も同期されず、壁時計で走り切って
      // animation-fill-mode の最終姿勢に張り付いていた（実機報告 2026-09-04: S4 の 3D ステージが
      // 画面中央に残り続ける。仕様は translate3d(142%) = 局所 7 秒まで画面外）。
      // 書き出し（render-cut の rasterize.mjs）は __akariSyncAnimations を 3D コンテナにも
      // 等しく掛けているので、ここで飛ばすとプレビューと書き出しで絵が食い違う。
      const nowMs = performance.now();
      if (!o._anims || nowMs - o._animsAt > 250) {
        o._anims = o.el.getAnimations({ subtree: true });
        o._animsAt = nowMs;
      }
      for (const a of o._anims) { a.pause(); a.currentTime = ms; }
      const runtimes = (window.akari?.runtimes?.forContainer(o.el) ?? []).filter(runtime => o.runtimeIds.has(runtime.id));
      for (const runtime of runtimes) runtime.render(o.el, ms / 1000, {syncVideos: true, maxRenderSize: PREVIEW_3D_MAX_RENDER_SIZE, previewScale: previewVgpuScale, fps: o.fps || fps || 30});
      if (o.hitPolicyPending) {
        window.akari.interaction?.applyOverlayHitPolicy?.(o.el);
        o.hitPolicyPending = false;
      }
      if (runtimes.some(runtime => runtime.premountTick)) continue;
      // ㉑ 当たり判定（clip-path）は断片の実寸に合わせる。ただし可視化時に 1 回だけ測ると、
      // その後アニメで拡大した分がはみ出して**見た目まで切り取られる**（実測: pop 断片が
      // 1.13 倍に育った瞬間、円が角丸四角に切れた）。アニメを進めた後に測り直す。
      // ただし編集モードが OFF のときはステージ自体が pointer-events:none で当たり判定を
      // 一切使わない。毎フレーム getBoundingClientRect を撃つ（＝強制レイアウト）のは
      // 純粋な無駄なので、編集中だけに絞る。
      if (editMode) syncHitRegion(o.el);
    }
  }
  // 断片の顔ぶれ（id / html / 表示窓）が変わっていないときに、位置や見た目だけを
  // 貼り直す。ドラッグ 1 回のたびに 13 枚を作り直すと画面がチラつくため、
  // 再マウントは「構成が変わったとき」だけに絞る。
  function applyProps(s) {
    for (const o of (s?.overlays || [])) {
      const entry = overlays.find(x => x.el.dataset.overlayId === String(o.id));
      if (!entry) continue;
      // mount() と同じロック（transform 無視 + vars 経由の
      // --x/--y/--scale/--rotate 上書きを許さない）。applyProps は再マウント無しで既存要素の
      // 見た目だけを貼り直す経路なので、ここで抜けると別クライアントの書き込みや summary
      // 再取得で背景がずれ得る。
      const isBackground = o.role === 'background';
      const t = o.transform || {};
      entry.el.style.setProperty('--x', isBackground ? '0px' : `${t.x || 0}px`);
      entry.el.style.setProperty('--y', isBackground ? '0px' : `${t.y || 0}px`);
      entry.el.style.setProperty('--scale', isBackground ? '1' : String(t.scale || 1));
      for (const [key, css] of [['scaleX', '--scale-x'], ['scaleY', '--scale-y']]) {
        if (t[key] !== undefined) entry.el.style.setProperty(css, String(t[key]));
        else entry.el.style.removeProperty(css);
      }
      entry.el.style.setProperty('--rotate', isBackground ? '0deg' : `${t.rotate || 0}deg`);
      if (o.vars && typeof o.vars === 'object') {
        for (const [k, v] of Object.entries(o.vars)) {
          if (k.startsWith('--') && (typeof v === 'string' || typeof v === 'number')) {
            entry.el.style.setProperty(k, String(v));
          }
        }
      }
      if (isBackground) {
        entry.el.style.setProperty('--x', '0px');
        entry.el.style.setProperty('--y', '0px');
        entry.el.style.setProperty('--scale', '1');
        entry.el.style.setProperty('--scale-x', '1');
        entry.el.style.setProperty('--scale-y', '1');
        entry.el.style.setProperty('--rotate', '0deg');
      }
      window.akari.interaction?.invalidateOverlayHitPolicy?.(entry.el);
      if (entry.visible) window.akari.interaction?.applyOverlayHitPolicy?.(entry.el);
      if (o.role !== undefined && o.role !== null) entry.el.dataset.role = String(o.role);
      else delete entry.el.dataset.role;
      entry.start = o.start;
      entry.duration = o.duration;
      if (Array.isArray(o.keyframes) || o.motion || o.motionSource) {
        entry.keyframes = o.keyframes;
        entry.motion = o.motion;
        entry.motionSource = o.motionSource;
        entry.motionParents = o.motionParents;
        entry.keyframeUnit = o.keyframeUnit;
        entry.fps = Number(s?.output?.fps) || fps || 30;
        entry.statics = {
          x: isBackground ? 0 : Number(t.x ?? 0),
          y: isBackground ? 0 : Number(t.y ?? 0),
          scale: isBackground ? 1 : Number(t.scale ?? 1),
            ...(!isBackground && t.scaleX !== undefined ? { scaleX: t.scaleX } : {}),
            ...(!isBackground && t.scaleY !== undefined ? { scaleY: t.scaleY } : {}),
          rotate: isBackground ? 0 : Number(t.rotate ?? 0),
          opacity: Number(o.opacity ?? 1),
        };
        entry.isBackground = isBackground;
      } else {
        delete entry.keyframes;
        delete entry.motion;
        delete entry.motionSource;
        delete entry.motionParents;
        delete entry.keyframeUnit;
        delete entry.fps;
        delete entry.statics;
        delete entry.isBackground;
        entry.el.style.removeProperty('opacity');
      }
      entry.el.dataset.start = String(o.start);
      entry.el.dataset.duration = String(o.duration);
    }
  }

  return { mount, tick, unmount, applyProps, refreshChanged };
}
function updateOverlays() { window.akari?.runtime?.tick(outputTime); annotationController?.onTimeUpdate(outputTime); }

// interaction（overlay-runtime 正本）の書き込みブリッジ。shell では engine.overlayWrite /
// engine.overlayWriteBatch が RPC（lint ゲート付き）に相当し、Web UI では対象を指定する
// POST /api/item-write / /api/item-write-batch に落ちる。summary 全体は往復しない。
// プレビューを潰さない通知。showMessage は .message-card = プレビュー全面を覆う板なので、
// 一過性の結果表示に使うと画面が消えたように見える（実機報告 2026-08-07「0 を押したらバグった」）。
// 要素は都度引く（呼ばれるのは選択が変わったときだけなので安い）。
function showHint(text, holdMs = 2600) {
  const editHint = document.getElementById('edit-hint');
  if (!editHint) return;
  if (editHintTimer) { clearTimeout(editHintTimer); editHintTimer = 0; }
  if (holdMs > 0) lastSelectionShown = undefined;
  if (!text) { editHint.hidden = true; editHint.style.opacity = '0'; return; }
  editHint.hidden = false;
  editHint.textContent = text;
  editHint.style.opacity = '1';
  if (holdMs > 0) {
    editHintTimer = setTimeout(() => { editHintTimer = 0; editHint.style.opacity = '0'; }, holdMs);
  }
}
// 何を掴んでいるかを常に出す。断片は画面いっぱいに広がるものが多く、いま見ている場面の
// 部品を掴んだつもりで「動画全体に敷いてある背景」を掴んでいることがある
// （bg-live は 0〜123.6 秒 = 全編。実機報告 2026-08-07「次の背景も同じ量だけ動く」の正体）。
// 選択は可視である限り持ち越されるので、スクラブしても掴んだままになる点も見えるようにする。
function computeSelectionHintText({
  editMode: isEdit,
  isOutputMode: outputOnly = false,
  overlayId,
  overlay,
  layerId = null,
  layer = null,
  totalDuration: total,
  elementFocus = null,
  node = null,
  parent = null,
  locked = false,
  movementBlocker = null,
  caption = null,
}) {
  if (caption) {
    if (caption.editing) {
      const mac = /Mac|iPhone|iPad|iPod/.test(globalThis.navigator?.platform ?? '');
      return captionMessage('preview.captionSelect.hint.editing', { key: mac ? '⌘Enter' : 'Ctrl+Enter' });
    }
    const index = Number.isFinite(caption.index) && caption.index > 0 ? caption.index : 1;
    const range = Number.isFinite(caption.start) && Number.isFinite(caption.end)
      ? `${fmtRange(caption.start)}〜${fmtRange(caption.end)}` : '範囲不明';
    let trailerKey = 'preview.captionSelect.hint.editOn';
    if (outputOnly) trailerKey = 'preview.captionSelect.hint.output';
    else if (caption.editBlocked) trailerKey = caption.editBlockMessageKey === 'preview.captionSelect.error.sourceUnavailable'
      ? caption.editBlockMessageKey : 'preview.captionSelect.hint.markup';
    else if (!isEdit) trailerKey = 'preview.captionSelect.hint.editOff';
    return captionMessage('preview.captionSelect.hint.selected', {
      index, range, text: caption.text ?? '', trailer: captionMessage(trailerKey),
    });
  }
  const lockedTrailer = movementBlocker
    ? `（${movementBlockerMessage(movementBlocker)}）` : '（ロック中・移動不可）';
  if (elementFocus && overlayId) {
    const label = elementFocus.label || elementFocus.ref || '要素';
    const ref = elementFocus.ref ? `（${elementFocus.ref}）` : '';
    const trailer = outputOnly
      ? '（出力プレビュー・閲覧専用）'
      : locked
        ? lockedTrailer
        : !isEdit
          ? '（編集ボタンを ON にすると移動できます）'
          : '（ドラッグで移動 ・ Esc で部品へ戻る）';
    return `選択中: ${overlayId} の要素 ${label}${ref} ・ 親: ${overlayId}${trailer}`;
  }
  if (node && node.kind !== 'leaf') {
    const kindLabel = node.kind === 'group' ? 'グループ' : '部品袋';
    const parentLabel = parent ? `${parent.label ?? parent.id}（${parent.id}）` : 'なし';
    const trailer = outputOnly
      ? '（出力プレビュー・閲覧専用）'
      : locked
        ? lockedTrailer
        : !isEdit
          ? '（編集ボタンを ON にすると移動できます）'
          : '（ドラッグで移動 ・ Enter で中へ）';
    return `選択中: ${kindLabel} ${node.label ?? node.id}（${node.id}） ・ 親: ${parentLabel}${trailer}`;
  }
  if (overlayId) {
    const range = overlay ? `${fmtRange(overlay.start)}〜${fmtRange(overlay.start + overlay.duration)}` : '範囲不明';
    const whole = overlay && total > 0 && overlay.duration >= total * 0.9 ? '（動画ほぼ全編に敷かれています）' : '';
    const parentText = parent ? ` ・ 親: ${parent.label ?? parent.id}（${parent.id}）` : '';
    // 背景（role==="background"）は動かせないので「0 キーで位置を戻す」は意味を持たない。
    // 代わりに「動かせない」ことと Delete での差し替え動線を伝える。
    const trailer = outputOnly
      ? '（出力プレビュー・閲覧専用）'
      : locked
        ? lockedTrailer
        : !isEdit
          ? (overlay?.role === 'background' ? '（背景・移動不可 ・ 編集ボタンで削除可）' : '（編集ボタンを ON にすると移動・削除できます）')
          : (overlay?.role === 'background' ? '（背景・移動不可）・ Delete キーで削除' : '・ 0 キーで位置を戻す ・ Delete キーで削除');
    return `選択中: ${overlayId} ・ ${range}${whole}${parentText}${trailer}`;
  }
  if (layerId) {
    const start = Number(layer?.t ?? layer?.start ?? 0);
    const dur = Number(layer?.duration ?? 0);
    const range = Number.isFinite(start) && dur > 0 ? `${fmtRange(start)}〜${fmtRange(start + dur)}` : '範囲不明';
    const trailer = outputOnly
      ? '（追加映像・閲覧専用）'
      : locked ? lockedTrailer
        : !isEdit
          ? '（追加映像 ・ 編集ボタンを ON にすると移動できます）'
          : '（追加映像・ドラッグで移動）';
    return `選択中: ${layerId} ・ ${range}${trailer}`;
  }
  return isEdit && !outputOnly ? '編集モード: 素材をクリックで選択' : null;
}
function captionMessage(key, params = {}) {
  const catalog = window.__AKARI_PREVIEW_MESSAGES__?.captionCatalog;
  const value = catalog && typeof catalog[key] === 'string' ? catalog[key] : key;
  return value.replace(/\{([a-zA-Z][a-zA-Z0-9]*)\}/g, (match, name) =>
    params[name] === undefined ? match : String(params[name]));
}

function movementBlockerMessage(blocker) {
  return captionMessage(`preview.webUi.lock.${blocker.kind}`, { name: blocker.name });
}

function captionIndexForCue(caption) {
  const id = caption?.source_cue_id || caption?.sourceCueId || caption?.id;
  if (!id) return 0;
  const list = Array.isArray(captionsOutputClock) ? captionsOutputClock : [];
  const index = list.findIndex(item =>
    (item?.source_cue_id || item?.sourceCueId || item?.id) === id);
  return index >= 0 ? index + 1 : 0;
}

function captionStyleForEdit(caption) {
  if (!caption) return {};
  if (captionsResolvedTimeline) {
    return caption.text_style && typeof caption.text_style === 'object' ? caption.text_style : {};
  }
  return mergeCaptionLineTextStyles(summary?.default_text_style, caption.text_style) || {};
}

async function refreshCaptionsFromServer() {
  const [summaryResponse, captionsBody] = await Promise.all([
    fetch(api.summary),
    loadCaptionApiPayload(),
  ]);
  if (summaryResponse.ok) {
    summary = await readPreviewSummary(summaryResponse);
    applySelectionState(selectionData, summary);
    window.akari.state = { editPath: 'edit.json', summary };
  }
  if (captionsBody !== null) {
    applyCaptionApiPayload(captionsBody);
    for (const row of captionRows.values()) row.caption = null;
    updateCaption();
  }
  globalThis.window?.akari?.captionSelect?.invalidateSourceCache?.();
  globalThis.window?.akari?.captionSelect?.refresh?.();
}

function updateSelectionHint() {
  const interaction = window.akari?.interaction;
  const el = document.querySelector('[data-akari-interaction-selected]');
  const interactionId = interaction?.selectedId ?? null;
  const elementFocus = interaction?.elementFocus ?? null;
  const id = interactionId ?? elementFocus?.overlayId ?? el?.dataset?.overlayId ?? null;
  const ov = id ? (summary?.overlays || []).find(o => String(o.id) === String(id)) : null;
  const tree = Array.isArray(summary?.tree) ? summary.tree : [];
  const node = id ? tree.find(candidate => String(candidate.id) === String(id)) ?? null : null;
  const parent = node?.parentId
    ? tree.find(candidate => String(candidate.id) === String(node.parentId)) ?? null : null;
  const blockerId = id ?? selectedLayerId;
  const movementBlocker = interaction?.lockBlocker?.(blockerId)
    ?? (ov?.role === 'background' ? { kind: 'background' } : null);
  const locked = Boolean(movementBlocker && movementBlocker.kind !== 'background')
    || (blockerId != null && isLockedPreviewId(blockerId));
  const layer = !id && selectedLayerId !== null
    ? (summary?.layers || []).find(l => String(l.id) === String(selectedLayerId)) : null;
  const captionInfo = globalThis.window?.akari?.captionSelect?.getSelectionInfo?.() ?? null;
  const nextText = computeSelectionHintText({
    editMode,
    isOutputMode,
    overlayId: id,
    overlay: ov,
    layerId: !id ? selectedLayerId : null,
    layer,
    totalDuration,
    elementFocus,
    node,
    parent,
    locked,
    movementBlocker,
    caption: captionInfo,
  });
  if (nextText === lastSelectionShown) return;
  lastSelectionShown = nextText;
  showHint(nextText, 0);
}

// 選択中の素材を「作者が書いた位置」へ厳密に戻す。
// 作者の位置 = transform を持たない状態なので、目分量で合わせ直す必要はなくキーを消すだけ。
// 動いている断片は目視で元位置を復元できない、という実機の詰みへの答え（2026-08-07）。
async function resetSelectedOverlayTransform() {
  if (!canModifyPreviewItems()) {
    if (!isOutputMode) showHint('位置を戻すには編集ボタンを ON にしてください');
    return;
  }
  const el = document.querySelector('[data-akari-interaction-selected]');
  const id = window.akari?.interaction?.selectedId ?? el?.dataset?.overlayId;
  if (!id) { showHint('位置を戻す素材が選択されていません（編集モードで選んでください）'); return; }
  if (isLockedPreviewId(id)) {
    showHint(`${id} はロック中のため位置を戻せません`);
    return;
  }
  try {
    await overlayWriteViaPut('edit.json', id, { transform: null });
    showHint(`${id} の位置を作者の位置へ戻しました`);
  } catch (e) {
    showWriteError(e);
  }
}

// 選択中の素材を Delete キーで削除する。
// 背景に限らず overlays[] 全般に対する汎用機能 — 背景は「選択はできるが動かせない」種別で、
// 差し替え（別の背景へ切り替える）の唯一の手段が「今の背景を消す」なので必須。
// 消した後は下にあるものがそのまま見える（beat-pv ならベース動画）。lint 警告も出さない
// （2026-08-07 オーナー裁定「消したら黒でよい」）。
async function deleteSelectedOverlay() {
  if (!canModifyPreviewItems()) {
    if (!isOutputMode) showHint('削除するには編集ボタンを ON にしてください');
    return;
  }
  const el = document.querySelector('[data-akari-interaction-selected]');
  const id = window.akari?.interaction?.selectedId ?? el?.dataset?.overlayId;
  if (!id) { showHint('削除する素材が選択されていません（編集モードで選んでください）'); return; }
  if (isLockedPreviewId(id)) {
    showHint(`${id} はロック中のため削除できません`);
    return;
  }
  try {
    await deleteOverlayViaPut(id);
    showHint(`${id} を削除しました`);
  } catch (e) {
    showWriteError(e);
  }
}

async function deleteOverlayViaPut(overlayId) {
  try {
    assertPreviewWritable();
    await postItemWrite('/api/item-write', { kind: 'overlay', itemId: String(overlayId), delete: true });
    clearWriteError();
  } catch (err) {
    const translated = translateItemWriteError(err, { label: '動く部品', id: String(overlayId), action: '削除' });
    showWriteError(translated);
    throw translated;
  }
}

async function overlayWriteViaPut(editPath, overlayId, patch, fragmentHash, queued = false, queuedPlayhead) {
  try {
    assertPreviewWritable();
    const playhead = queued ? queuedPlayhead : currentItemWritePlayhead();
    const normalizedPatch = patch && typeof patch === 'object' ? { ...patch } : {};
    if (normalizedPatch.html !== undefined && !fragmentHash) throw previewConflictError();
    await postItemWrite('/api/item-write', {
      kind: 'overlay',
      itemId: String(overlayId),
      patch: normalizedPatch,
      ...(playhead !== undefined ? { playheadSeconds: playhead } : {}),
    }, fragmentHash, queued);
    clearWriteError();
  } catch (err) {
    const translated = translateItemWriteError(err, { label: '動く部品', id: String(overlayId), action: '保存' });
    showWriteError(translated);
    throw translated;
  }
}

async function overlayWriteBatchViaApi(writes, queued = false, queuedPlayhead) {
  try {
    assertPreviewWritable();
    const list = Array.isArray(writes) ? writes : [];
    if (!list.length) throw new Error('保存する変更がありません');
    const playhead = queued ? queuedPlayhead : currentItemWritePlayhead();
    const commands = list.map((write) => {
      const itemId = write?.overlayId ?? write?.itemId;
      if (typeof itemId !== 'string' || !itemId) throw new Error('動く部品の対象がありません');
      const patch = write?.patch && typeof write.patch === 'object' ? { ...write.patch } : {};
      return {
        kind: 'overlay',
        itemId,
        patch,
        ...(playhead !== undefined ? { playheadSeconds: playhead } : {}),
      };
    });
    await postItemWrite('/api/item-write-batch', { writes: commands }, undefined, queued);
    clearWriteError();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err ?? '');
    const translated = err?.status === 404 ? err : new Error(`動く部品の保存に失敗しました: ${message}`);
    showWriteError(translated);
    throw translated;
  }
}

// 字幕ごとに設定しうる CSS 変数。前の字幕の指定が残ると次の字幕に持ち越されるため
// （実害: top-right の直後に出る既定 bottom の字幕が上段に出ていた）、毎回消してから積む。
const CAPTION_STYLE_VARS = [
  '--caption-color', '--caption-font-size', '--caption-font-family', '--caption-font-weight',
  '--caption-font-style', '--caption-text-decoration', '--caption-letter-spacing',
  '--caption-text-transform', '--caption-writing-mode', '--caption-line-height',
  '--caption-text-shadow', '--caption-stroke', '--caption-webkit-text-stroke', '--caption-paint-order',
  '--caption-fill-gradient', '--caption-fill-clip', '--caption-fill-color', '--caption-fill-filter',
  '--plate-bg', '--plate-radius', '--plate-pad-x', '--plate-pad-y',
  '--plate-block-pad-x', '--plate-block-pad-y',
  '--plate-ext-bg', '--plate-ext-radius', '--plate-ext-width', '--plate-ext-height',
  '--plate-offset-x', '--plate-offset-y', '--plate-block-bg', '--plate-block-radius',
  '--caption-plate-fit', '--caption-wrap-width', '--caption-width', '--caption-plate-margin',
  '--caption-vertical-wrap-height', '--caption-vertical-max-height',
  '--caption-top', '--caption-bottom', '--caption-left', '--caption-right',
  '--caption-translate', '--caption-scale', '--caption-rotate',
  '--caption-justify-content', '--caption-align-items',
  '--caption-line-margin', '--caption-line-max-width', '--caption-line-width', '--caption-text-align'
];

function applyCaptionStyle(caption, captionPlate) {
  for (const name of CAPTION_STYLE_VARS) captionPlate.style.removeProperty(name);
  let vars = {};
  if (captionsResolvedTimeline) {
    vars = caption?.style_vars && typeof caption.style_vars === 'object' ? { ...caption.style_vars } : {};
    if (typeof caption?.text_style?.scale === 'number' && Number.isFinite(caption.text_style.scale)
      && caption.text_style.scale !== 1) vars['--caption-scale'] = String(caption.text_style.scale);
    if (typeof caption?.text_style?.rotate === 'number' && Number.isFinite(caption.text_style.rotate)
      && caption.text_style.rotate !== 0) vars['--caption-rotate'] = `${caption.text_style.rotate}deg`;
    replaceCaptionStyleVariables(captionPlate.style, vars);
    captionPlate.classList.toggle('akari-caption--fill-gradient', Boolean(vars['--caption-fill-gradient']));
    captionPlate.classList.add('akari-caption-resolved', 'akari-caption-styled');
    return;
  }
  const ts = caption?.text_style;
  const dts = summary?.default_text_style;
  const merged = mergeCaptionLineTextStyles(dts, ts);
  vars = resolveCaptionLineStyleVars(merged, summary?.output);
  if (!Object.prototype.hasOwnProperty.call(vars, '--caption-font-size')) {
    vars['--caption-font-size'] = defaultCaptionFontSize(summary) + 'px';
  }
  const scale = merged?.scale;
  const rotate = merged?.rotate;
  if (typeof scale === 'number' && Number.isFinite(scale) && scale !== 1) vars['--caption-scale'] = String(scale);
  if (typeof rotate === 'number' && Number.isFinite(rotate) && rotate !== 0) vars['--caption-rotate'] = `${rotate}deg`;
  replaceCaptionStyleVariables(captionPlate.style, vars);
  captionPlate.classList.toggle('akari-caption--fill-gradient', Boolean(vars['--caption-fill-gradient']));
  captionPlate.classList.toggle('akari-caption-resolved', captionsResolvedTimeline);
  captionPlate.classList.toggle('akari-caption-styled', captionsResolvedTimeline || !!ts || !!dts);
}

function injectCaptionStyles() {
  if (captionStylesInjected) return;
  captionStylesInjected = true;
  const style = document.createElement('style');
  style.textContent = `
@keyframes akari-caption-karaoke-lit {
  from { color: var(--caption-color, #fff); }
  to   { color: var(--caption-highlight-color, #ffd94a); }
}
@keyframes akari-caption-karaoke-wipe { from { clip-path:inset(0 100% 0 0); } to { clip-path:inset(0 0 0 0); } }
@keyframes akari-caption-pop {
  0%   { transform: translateY(0) scale(1); }
  50%  { transform: translateY(-0.08em) scale(1.12); }
  100% { transform: translateY(0) scale(1); }
}
@keyframes akari-caption-reveal-word {
  0% { opacity:0; }
  100% { opacity:1; }
}
@keyframes akari-emphasis-one-char-bang {
  from { opacity: 0; transform: scale(1.6); }
  to   { opacity: 1; transform: scale(1); }
}
@keyframes akari-emphasis-size-pulse {
  0%   { transform: scale(1); }
  50%  { transform: scale(1.25); }
  100% { transform: scale(1); }
}
.akari-caption { position:absolute; inset:0; pointer-events:none; color:var(--caption-color,#fff); -webkit-text-stroke:var(--caption-webkit-text-stroke,var(--caption-stroke,0.14em rgba(0,0,0,.9))); paint-order:var(--caption-paint-order,stroke fill); text-shadow:var(--caption-text-shadow,0 2px 8px rgba(0,0,0,.35)); font-family:var(--caption-font-family,"AKARI Noto Sans JP","Noto Sans JP",sans-serif); font-size:var(--caption-font-size,38px); font-weight:var(--caption-font-weight,700); font-style:var(--caption-font-style,normal); text-decoration:var(--caption-text-decoration,none); letter-spacing:var(--caption-letter-spacing,normal); text-transform:var(--caption-text-transform,none); line-height:var(--caption-word-line-height,var(--caption-line-height,1.42)); writing-mode:var(--caption-writing-mode,horizontal-tb); text-align:center; }
.akari-caption__plate { position:absolute; top:var(--caption-top,auto); translate:var(--caption-translate,none); left:var(--caption-left,0); right:var(--caption-right,0); bottom:var(--caption-bottom,7%); display:flex; flex-direction:column; justify-content:var(--caption-justify-content,flex-start); align-items:var(--caption-align-items,stretch); gap:4px; transform:rotate(var(--caption-rotate,0deg)) scale(var(--caption-scale,1)); transform-origin:center; }
.akari-caption__line { position:relative; isolation:isolate; width:max-content; max-width:var(--caption-line-max-width,92%); margin:var(--caption-line-margin,0 auto); padding:var(--plate-pad-y,0.08em) var(--plate-pad-x,0.42em); border-radius:var(--plate-radius,10px); background:var(--plate-bg,transparent); background-image:var(--caption-fill-gradient,none); -webkit-background-clip:var(--caption-fill-clip,border-box); -webkit-text-fill-color:var(--caption-fill-color,currentColor); text-align:var(--caption-text-align,center); white-space:pre; }
.caption-row-plate.akari-caption--fill-gradient .akari-caption__line { -webkit-text-stroke:0 transparent; text-shadow:none; filter:var(--caption-fill-filter,none); }
.caption-row-plate.akari-caption--fill-gradient .akari-caption__resolved-line { display:inline-block; background-image:var(--caption-fill-gradient,none); -webkit-background-clip:text; -webkit-text-fill-color:transparent; -webkit-text-stroke:0 transparent; text-shadow:none; filter:var(--caption-fill-filter,none); }
.caption-row-plate.akari-caption--fill-gradient .akari-caption__line:has(.akari-caption__tok),
.caption-row-plate.akari-caption--fill-gradient .akari-caption__resolved-line:has(.akari-caption__tok) { background-image:none; -webkit-text-fill-color:currentColor; filter:none; }
.caption-row-plate.akari-caption--fill-gradient .akari-caption__tok { background-image:var(--caption-fill-gradient,none); -webkit-background-clip:text; -webkit-text-fill-color:transparent; -webkit-text-stroke:0 transparent; text-shadow:none; filter:var(--caption-fill-filter,none); }
.akari-caption__line::before { content:""; position:absolute; inset:calc(0px - var(--plate-ext-height,0px)) calc(0px - var(--plate-ext-width,0px)); z-index:-1; border-radius:var(--plate-ext-radius,10px); background:var(--plate-ext-bg,transparent); transform:translate(var(--plate-offset-x,0px),var(--plate-offset-y,0px)); }
.akari-caption__block { display:flex; flex-direction:column; width:max-content; max-width:var(--caption-line-max-width,92%); margin:var(--caption-line-margin,0 auto); gap:var(--plate-gap,4px); padding:var(--plate-pad-y,0.08em) var(--plate-pad-x,0.42em); border-radius:var(--plate-block-radius,10px); background:var(--plate-block-bg,transparent); }
.akari-caption__block .akari-caption__line { width:auto; max-width:none; margin:0; padding:0; border-radius:0; background:transparent; }
.akari-caption--frame-fit .akari-caption__plate { left:4%; right:4%; width:auto; }
.akari-caption--frame-fit .akari-caption__line { box-sizing:border-box; width:100%; max-width:none; margin:0; }
.akari-caption--frame-fit .akari-caption__line::before { left:0; right:0; }
.akari-caption--frame-fit .akari-caption__block { box-sizing:border-box; width:100%; max-width:none; margin:0; }
.caption-row-plate.akari-caption-resolved.akari-caption--frame-fit { left:4%; right:4%; width:auto; box-sizing:border-box; }
.caption-row-plate.akari-caption-resolved.akari-caption--frame-fit .akari-caption__resolved-line { box-sizing:border-box; width:100%; max-width:none; margin:0; background:var(--plate-bg,var(--plate-ext-bg,transparent)); border-radius:var(--plate-radius,var(--plate-ext-radius,0)); }
.akari-caption--reveal .akari-caption__plate { display:grid; }
.akari-caption__reveal-group { grid-area:1 / 1; display:flex; flex-direction:column; gap:4px; opacity:0; animation:akari-caption-reveal var(--akari-reveal-dur,0.2s) var(--akari-reveal-delay,0s) linear both paused; }
@keyframes akari-caption-reveal {
  0% { opacity:0; transform:translateY(0.18em); }
  12% { opacity:1; transform:translateY(0); }
  99.99% { opacity:1; transform:translateY(0); }
  100% { opacity:0; transform:translateY(0); }
}
.akari-caption__tok { display:inline-block; vertical-align:baseline; line-height:1; paint-order:stroke fill; will-change:transform,color; --caption-tok-color:initial;--caption-tok-font-size:initial;--caption-tok-font-family:initial;--caption-tok-font-weight:initial;--caption-tok-font-style:initial;--caption-tok-text-decoration:initial;--caption-tok-letter-spacing:initial;--caption-tok-line-height:initial;--caption-tok-text-transform:initial;--caption-tok-webkit-text-stroke:initial;--caption-tok-paint-order:initial;--caption-tok-text-shadow:initial; }
.akari-caption__tok--preset { color:var(--caption-tok-color,inherit);font-size:var(--caption-tok-font-size,inherit);font-family:var(--caption-tok-font-family,inherit);font-weight:var(--caption-tok-font-weight,inherit);font-style:var(--caption-tok-font-style,inherit);text-decoration:var(--caption-tok-text-decoration,inherit);letter-spacing:var(--caption-tok-letter-spacing,inherit);line-height:var(--caption-tok-line-height,1);text-transform:var(--caption-tok-text-transform,inherit);-webkit-text-stroke:var(--caption-tok-webkit-text-stroke,inherit);paint-order:var(--caption-tok-paint-order,stroke fill);text-shadow:var(--caption-tok-text-shadow,inherit); }
.akari-caption__resolved-line .akari-caption__tok { white-space:pre; }
.akari-caption__tok--karaoke { animation:akari-caption-karaoke-lit var(--akari-tok-dur,0.2s) var(--akari-tok-delay,0s) linear both paused; }
.akari-caption__tok--karaoke-done { color:var(--caption-highlight-color,#ffd94a); }
.akari-caption__tok--karaoke-smooth { position:relative;animation:none; }
.akari-caption__tok--karaoke-smooth::after { content:attr(data-karaoke-text);position:absolute;inset:0;white-space:pre;-webkit-text-stroke:0 transparent;color:var(--caption-highlight-color,#ffd94a);animation:akari-caption-karaoke-wipe var(--akari-tok-dur,0.2s) var(--akari-tok-delay,0s) linear both paused; }
.akari-caption__tok--pop { animation:akari-caption-pop 0.2s var(--akari-tok-delay,0s) ease-out both paused; }
.akari-caption__tok--reveal-word { animation:akari-caption-reveal-word 0.01s var(--akari-tok-delay,0s) linear both paused; }
.akari-caption__tok--emphasis { }
.akari-caption__tok--one-char-bang { color:var(--akari-emphasis-color,var(--caption-color,#fff)); }
.akari-caption__tok--size-pulse { animation:akari-emphasis-size-pulse var(--akari-emphasis-dur,0.2s) var(--akari-emphasis-delay,0s) ease-in-out both paused; color:var(--akari-emphasis-color,var(--caption-color,#fff)); }
.akari-caption__tok--color-accent { color:var(--akari-emphasis-color,var(--caption-color,#fff)); }
.akari-caption__emphasis-char { display:inline-block; opacity:0; animation:akari-emphasis-one-char-bang var(--akari-emphasis-dur,0.1s) var(--akari-emphasis-delay,0s) ease-out both paused; }
`;
  document.head.appendChild(style);
}
function renderStyledToken(word, captionStart, style, karaoke = null, karaokeIndex = 0, measuredTimeline = false) {
  if (word.untimed) return `<span class="akari-caption__tok akari-caption__tok--unlit">${esc(word.text)}</span>`;
  const delay = word.start - captionStart;
  const dur = Math.max(0.01, word.end - word.start);
  const karaokeDelay = seconds => measuredTimeline ? seconds : Math.max(0, seconds);
  if (style === 'karaoke' && karaoke) {
    const chars = [...new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(word.text)].map(part => part.segment);
    const before = Math.max(0, Math.min(chars.length, (karaoke.start_index ?? 0) - karaokeIndex));
    const done = before ? `<span class="akari-caption__tok akari-caption__tok--karaoke-done">${esc(chars.slice(0, before).join(''))}</span>` : '';
    const rest = chars.slice(before);
    if (!rest.length) return done;
    if (karaoke.fill === 'char') return done + rest.map((char, index) =>
      `<span class="akari-caption__tok akari-caption__tok--karaoke" style="--akari-tok-delay:${karaokeDelay(delay + dur * (before + index) / chars.length).toFixed(3)}s;--akari-tok-dur:0s">${esc(char)}</span>`).join('');
    if (karaoke.fill === 'word') return done + `<span class="akari-caption__tok akari-caption__tok--karaoke" style="--akari-tok-delay:${karaokeDelay(delay).toFixed(3)}s;--akari-tok-dur:0s">${esc(rest.join(''))}</span>`;
    if (karaoke.fill === 'smooth') return done + `<span class="akari-caption__tok akari-caption__tok--karaoke-smooth" data-karaoke-text="${esc(rest.join('')).replaceAll('"', '&quot;')}" style="--akari-tok-delay:${karaokeDelay(delay + dur * before / chars.length).toFixed(3)}s;--akari-tok-dur:${(dur * rest.length / chars.length).toFixed(3)}s">${esc(rest.join(''))}</span>`;
    if (before) return done + `<span class="akari-caption__tok akari-caption__tok--karaoke" style="--akari-tok-delay:${karaokeDelay(delay).toFixed(3)}s;--akari-tok-dur:${dur.toFixed(3)}s">${esc(rest.join(''))}</span>`;
  }
  if (style === 'reveal-word') {
    return `<span class="akari-caption__tok akari-caption__tok--reveal-word" style="--akari-tok-delay:${delay}s">${esc(word.text)}</span>`;
  }
  const cls = style === 'pop' ? 'akari-caption__tok--pop' : 'akari-caption__tok--karaoke';
  const vars = style === 'pop'
    ? `--akari-tok-delay:${delay}s`
    : `--akari-tok-delay:${delay}s;--akari-tok-dur:${dur}s`;
  return `<span class="akari-caption__tok ${cls}" style="${vars}">${esc(word.text)}</span>`;
}
function renderEmphasisToken(word, captionStart, emphasis) {
  if (typeof emphasis.style_preset === 'string' && emphasis.style_preset.length > 0) {
    return `<span class="akari-caption__tok akari-caption__tok--emphasis akari-caption__tok--preset" data-emphasis-id="${esc(emphasis.id)}" data-emphasis-preset="${esc(emphasis.style_preset)}">${esc(word.text)}</span>`;
  }
  const estyle = resolveEmphasisStyle(emphasis);
  const overlapStart = Math.max(word.start, emphasis.t_start);
  const overlapEnd = Math.min(word.end, emphasis.t_end);
  const delay = Math.max(0, overlapStart - captionStart);
  const dur = Math.max(0.01, overlapEnd - overlapStart);
  const emotion = ['joy', 'pain', 'surprise', 'anger', 'sadness', 'emphasis'].includes(emphasis.emotion) ? emphasis.emotion : 'emphasis';
  const colorVar = `--akari-emphasis-color:var(--akari-emphasis-${emotion},var(--caption-color,#fff))`;
  if (estyle === 'one-char-bang') {
    const chars = Array.from(word.text);
    const charDur = dur / chars.length;
    const charHtml = chars.map((ch, i) =>
      `<span class="akari-caption__emphasis-char" style="${colorVar};--akari-emphasis-delay:${(delay + charDur * i).toFixed(3)}s;--akari-emphasis-dur:${charDur.toFixed(3)}s">${esc(ch)}</span>`
    ).join('');
    return `<span class="akari-caption__tok akari-caption__tok--emphasis akari-caption__tok--one-char-bang" data-emphasis-id="${esc(emphasis.id)}">${charHtml}</span>`;
  }
  if (estyle === 'size-pulse') {
    return `<span class="akari-caption__tok akari-caption__tok--emphasis akari-caption__tok--size-pulse" data-emphasis-id="${esc(emphasis.id)}" style="${colorVar};--akari-emphasis-delay:${delay}s;--akari-emphasis-dur:${dur}s">${esc(word.text)}</span>`;
  }
  return `<span class="akari-caption__tok akari-caption__tok--emphasis akari-caption__tok--color-accent" data-emphasis-id="${esc(emphasis.id)}" style="${colorVar}">${esc(word.text)}</span>`;
}
function renderResolvedWordTokens(active) {
  const words = Array.isArray(active.words) ? active.words : [];
  const styles = Array.isArray(active.word_styles) ? active.word_styles : [];
  return words.map((word, index) => {
    if (word.untimed) return `<span class="akari-caption__tok akari-caption__tok--unlit">${esc(word.text)}</span>`;
    const style = styles.find(entry => entry.from <= index && index < entry.to);
    if (!style) return `<span class="akari-caption__tok">${esc(word.text)}</span>`;
    const vars = Object.entries(style.style_vars ?? {})
      .filter(([name, value]) => name.startsWith('--') && typeof value === 'string')
      .map(([name, value]) => `${name}:${value};`).join('');
    return `<span class="akari-caption__tok akari-caption__tok--preset" data-emphasis-preset="${esc(style.preset_id)}" style="${esc(vars)}">${esc(word.text)}</span>`;
  }).join('');
}
function renderResolvedKaraokeLines(active, karaoke) {
  const lines = new Map();
  const words = Array.isArray(active.words) ? active.words : [];
  const styles = Array.isArray(active.word_styles) ? active.word_styles : [];
  let graphemeOffset = active.karaoke_offset ?? 0;
  words.forEach((word, index) => {
    const line = Number.isInteger(word.line) ? word.line : 0;
    const preset = styles.find(entry => entry.from <= index && index < entry.to);
    const token = preset
      ? renderResolvedWordTokens({ words: [word], word_styles: [{ ...preset, from: 0, to: 1 }] })
      : renderStyledToken(word, active.start, 'karaoke', karaoke, graphemeOffset, true);
    lines.set(line, (lines.get(line) ?? '') + token);
    graphemeOffset += [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(word.text)].length;
  });
  return [...lines.values()].map(line => `<span class="akari-caption__resolved-line">${line}</span>`).join('');
}
const captionRows = new Map();
function updateCaption() {
  if (!captionFontsReady) return;
  const active = findActiveCaptions(captionsOutputClock, outputTime);
  const keys = new Set(active.map(caption => caption.fragmentKey ?? caption.id));
  for (const [key, row] of captionRows) {
    if (!keys.has(key)) { row.plate.remove(); captionRows.delete(key); }
  }
  for (const caption of active) {
    const key = caption.fragmentKey ?? caption.id;
    let row = captionRows.get(key);
    if (!row) {
      const plate = document.createElement('div');
      plate.id = 'caption-plate-' + encodeURIComponent(key);
      plate.className = 'caption-row-plate';
      row = { plate, caption: null };
      captionRows.set(key, row);
    }
    const index = active.indexOf(caption);
    if (captionPlate.children[index] !== row.plate) {
      captionPlate.insertBefore(row.plate, captionPlate.children[index] || null);
    }
    if (row.caption !== caption) {
      row.caption = caption;
      renderCaptionRow(caption, row.plate);
    }
  }
  globalThis.window?.akari?.captionSelect?.refresh?.();
}
function renderCaptionRow(active, captionPlate) {
  applyCaptionStyle(active, captionPlate);
  const richStyle = captionsResolvedTimeline ? active.text_style
    : mergeCaptionLineTextStyles(summary?.default_text_style, active.text_style);
  const words = normalizeWords(active.words);
  const karaoke = active.text_style?.karaoke || summary?.default_text_style?.karaoke
    ? { ...(summary?.default_text_style?.karaoke ?? {}), ...(active.text_style?.karaoke ?? {}) } : null;
  const karaokeDisplay = active.display_text || active.text || words.map(word => word.text).join('');
  const karaokeOffsets = new Map();
  let karaokeCursor = 0;
  let karaokeFallback = 0;
  for (const word of words) {
    const match = karaokeDisplay.indexOf(word.text, karaokeCursor);
    const index = match >= 0
      ? [...new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(karaokeDisplay.slice(0, match))].length
      : karaokeFallback;
    if (match >= 0) karaokeCursor = match + word.text.length;
    karaokeOffsets.set(word, index);
    karaokeFallback = index + [...new Intl.Segmenter(undefined, { granularity:'grapheme' }).segment(word.text)].length;
  }
  const karaokeIndexFor = word => karaokeOffsets.get(word) ?? 0;
  const emphasisWords = summary?.emphasis_words;
  const hasWords = words.length > 0;
  const hasEmphasis = hasWords && emphasisWords?.length > 0 && words.some(w => findMatchingEmphasis(w, emphasisWords));
  const style = active.style;
  const explicitStyle = (style && ['karaoke', 'pop', 'reveal-word'].includes(style)) ? style : null;
  // reveal（行単位の順送り表示）: 明示指定に加え、縦長では複数行に折り返す無指定字幕を
  // 自動昇格させる（render-cut generateCaptionOverlays と同じ既定）。
  const displayText = active.display_text || active.text || '';
  const wantsReveal = hasWords && (style === 'reveal'
    || (!style && isPortraitOutput(summary)
      && splitCaptionLines(displayText, captionLineBudgetFor(active, summary)).length > 1));
  const wordStyle = explicitStyle ?? (hasEmphasis ? 'emphasis' : null);
  // 座布団 block モード: 行群を 1 枚板ラッパーで包む（shell / render-cut と同じ構造）
  const blockMode = (active.text_style?.background?.mode
    ?? summary?.default_text_style?.background?.mode) === 'block';
  const frameFit = active.style_vars?.['--caption-plate-fit'] === 'frame'
    || (active.text_style?.background?.fit ?? summary?.default_text_style?.background?.fit) === 'frame';
  const frameClass = frameFit ? ' akari-caption--frame-fit' : '';
  captionPlate.classList.toggle('akari-caption--frame-fit', frameFit);
  const wrapPlate = inner => blockMode ? `<div class="akari-caption__block">${inner}</div>` : inner;
  injectCaptionStyles();
  if (captionsResolvedTimeline && active.style === 'karaoke' && active.words?.length) {
    captionPlate.innerHTML = renderResolvedKaraokeLines(active, karaoke);
    applyRichCaptionLayers(captionPlate, richStyle);
    captionPlate.dataset.captionStart = String(active.start);
    return;
  }
  if (captionsResolvedTimeline && active.word_styles?.length && active.words?.length) {
    captionPlate.innerHTML = `<span class="akari-caption__resolved-line">${renderResolvedWordTokens(active)}</span>`;
    applyRichCaptionLayers(captionPlate, richStyle);
    delete captionPlate.dataset.captionStart;
    return;
  }
  if (wantsReveal) {
    const start = Number(active.start) || 0;
    const end = Number(active.end) || (words[words.length - 1]?.end ?? start);
    const lines = groupWordsIntoDisplayLines(words, captionLineBudget(summary));
    captionPlate.innerHTML = `<div class="akari-caption akari-caption--reveal${frameClass}"><div class="akari-caption__plate">${
      wrapPlate(renderRevealGroupsMarkup(lines, start, end, line =>
        line.map(w => {
          const ew = findMatchingEmphasis(w, emphasisWords);
          return ew ? renderEmphasisToken(w, start, ew)
            : `<span class="akari-caption__tok">${esc(w.text)}</span>`;
        }).join('')))
    }</div></div>`;
    captionPlate.dataset.captionStart = String(start);
  } else if (wordStyle && hasWords) {
    const start = Number(active.start) || 0;
    const lines = groupWordsIntoLines(words, captionLineBudget(summary));
    captionPlate.innerHTML = `<div class="akari-caption akari-caption--${wordStyle}${frameClass}"><div class="akari-caption__plate">${
      wrapPlate(lines.map(line => `<p class="akari-caption__line">${
        line.map(w => {
          const ew = findMatchingEmphasis(w, emphasisWords);
          if (style === 'reveal-word') return renderStyledToken(w, start, style);
          return ew ? renderEmphasisToken(w, start, ew) : renderStyledToken(w, start, style, karaoke, karaokeIndexFor(w));
        }).join(' ')
      }</p>`).join(''))
    }</div></div>`;
    captionPlate.dataset.captionStart = String(start);
  } else {
    if (captionsResolvedTimeline) {
      captionPlate.innerHTML = `<span class="akari-caption__resolved-line">${esc(active.text || '')}</span>`;
    } else {
      // 無指定字幕は render-cut のプレーン fragment と同じ静的な行分割で描く
      const lines = splitCaptionLines(displayText, captionLineBudgetFor(active, summary));
      captionPlate.innerHTML = `<div class="akari-caption${frameClass}"><div class="akari-caption__plate">${
        wrapPlate(lines.map(line => `<p class="akari-caption__line">${esc(line)}</p>`).join(''))
      }</div></div>`;
    }
    delete captionPlate.dataset.captionStart;
  }
  applyRichCaptionLayers(captionPlate, richStyle);
}
function syncCaptionAnimations() {
  for (const { plate } of captionRows.values()) {
    const start = Number(plate.dataset.captionStart);
    if (!Number.isFinite(start)) continue;
    const localMs = Math.max(0, (outputTime - start) * 1000);
    for (const animation of plate.getAnimations({ subtree: true })) {
      animation.pause();
      animation.currentTime = localMs;
    }
  }
}
function esc(s) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

// --- 編集履歴の元に戻す / やり直し（Ctrl/Cmd+Z・Shift+Ctrl/Cmd+Z） ---
// Undo only uses snapshots returned for this tab's own operations.
function resolveHistoryShortcut(event) {
  if (!event || event.code !== 'KeyZ' || !(event.ctrlKey || event.metaKey) || event.altKey) return null;
  return event.shiftKey ? 'redo' : 'undo';
}
function isTextEditingTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.tagName === 'TEXTAREA') return true;
  if (target.tagName === 'INPUT' && !NON_TEXT_INPUT_TYPES.includes(target.type)) return true;
  if (target.isContentEditable) return true;
  return Boolean(typeof target.closest === 'function' && target.closest('[contenteditable="true"]'));
}
function resetHistoryStacks() {
  historyUndoStack = [];
  historyRedoStack = [];
  historyHashes = null;
  historyEpoch += 1;
}
function newHistoryOpId() {
  historyOpSerial += 1;
  const id = `op-${Date.now().toString(36)}-${historyOpSerial}-${Math.random().toString(36).slice(2, 8)}`;
  historyOwnOps.add(id);
  if (historyOwnOps.size > 256) historyOwnOps.delete(historyOwnOps.values().next().value);
  return id;
}
function isOwnHistoryBroadcast(message) {
  return typeof message?.opId === 'string' && historyOwnOps.has(message.opId);
}
// 保存・復元の通知を受けたとき: 自分の操作なら応答の側で積むので何もしない。
// ほかのタブや外部（エージェント・アプリ）の変更なら、手元のスタックはもう正しくないので捨てる。
function noteHistoryBroadcast(message) {
  if (isOwnHistoryBroadcast(message)) return;
  resetHistoryStacks();
}
const HISTORY_UNTRACKED_HINT = '部品の中の文字の変更は編集履歴に残らないため、元に戻す（Ctrl/Cmd+Z）では戻りません';
const HISTORY_PARTIAL_HINT = '位置などは元に戻せますが、部品の中の文字の変更は元に戻す（Ctrl/Cmd+Z）では戻りません';
const HISTORY_UNDO_HINT = '編集履歴を 1 つ戻しました（注釈と部品の中の文字の変更は元に戻すの対象外です）';
const HISTORY_REDO_HINT = '編集履歴を 1 つ進めました';
const HISTORY_FAILED_HINT = 'この変更は編集履歴に退避できなかったため、元に戻す（Ctrl/Cmd+Z）ではこれより前へ戻れません';
// 保存の応答（snapshot・history）を基準に履歴を積む。
function snapshotMatchesHashes(snapshot, hashes) {
  return snapshot?.sha256 && Object.entries(hashes).every(([name, hash]) =>
    hash === (snapshot.sha256[name] ? `sha256:${snapshot.sha256[name]}` : 'none'));
}
function validHistoryHashes(hashes) {
  return ['edit.json', 'captions.json'].every(name => typeof hashes?.[name] === 'string'
    && /^(?:none|sha256:[a-f0-9]{64})$/u.test(hashes[name]));
}
function recordHistorySave(result) {
  if (!result || typeof result !== 'object' || result.changed === false) return;
  historyRedoStack = [];
  if (result.history === 'untracked') {
    showHint(HISTORY_UNTRACKED_HINT, 4000);
    return;
  }
  const id = result.snapshot?.id;
  if ((result.history === 'recorded' || result.history === 'partial') && id && validHistoryHashes(result.historyHashes)) {
    if (historyHashes && !snapshotMatchesHashes(result.snapshot, historyHashes)) resetHistoryStacks();
    historyHashes = result.historyHashes;
    historyUndoStack.push(id);
    if (result.history === 'partial') showHint(HISTORY_PARTIAL_HINT, 4000);
    return;
  }
  resetHistoryStacks();
  showHint(HISTORY_FAILED_HINT, 5000);
}
function withHistoryOp(init = {}) {
  return { ...init, headers: { ...(init.headers ?? {}), 'x-akari-op-id': newHistoryOpId() } };
}
function queueHistoryOperation(operation) {
  const result = historyTail.then(operation);
  historyTail = result.catch(() => {});
  return result;
}
function queueOverlayWrite(write) {
  const playhead = currentItemWritePlayhead();
  return queueHistoryOperation(() => write(playhead));
}
function previewConflictError() {
  keepCutConflictDraft();
  resetHistoryStacks();
  requestSoftReload();
  return Object.assign(new Error(captionMessage('preview.webUi.write.conflict')), { conflict: true, status: 409 });
}
async function verifyWriteConflict(response) {
  if (response.status !== 409) return;
  const body = await response.clone().json().catch(() => null);
  if (body?.conflict) throw previewConflictError();
}
async function recordHistoryResponse(response, epoch = historyEpoch) {
  if (!response?.ok) return;
  let body;
  try { body = await response.clone().json(); }
  catch { body = { changed: true }; }
  if (epoch === historyEpoch) recordHistorySave(body);
}
async function historyWriteFetch(url, init = {}) {
  const epoch = historyEpoch;
  const response = await fetch(url, withHistoryOp(init));
  await verifyWriteConflict(response);
  await recordHistoryResponse(response, epoch);
  return response;
}
function historyTrackedFetch(url, init = {}) {
  return queueHistoryOperation(() => historyWriteFetch(url, init));
}
async function restoreHistoryEntry(id, expectedHashes) {
  const res = await fetch('/api/edit-history/restore', withHistoryOp({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, expectedHashes }),
  }));
  await verifyWriteConflict(res);
  if (!res.ok) throw new Error(await apiReadError(res, '編集履歴の復元'));
  return res.json();
}
function performHistoryRestore(direction) {
  return queueHistoryOperation(async () => {
    if (isOutputMode || !canModifyPreviewItems() || !historyHashes) return false;
    const undo = direction === 'undo';
    const from = undo ? historyUndoStack : historyRedoStack;
    const to = undo ? historyRedoStack : historyUndoStack;
    const target = from.at(-1);
    if (!target) return false;
    const epoch = historyEpoch;
    try {
      const result = await restoreHistoryEntry(target, historyHashes);
      if (epoch !== historyEpoch) return true;
      if (result.snapshot?.id && validHistoryHashes(result.historyHashes)) {
        from.pop();
        to.push(result.snapshot.id);
        historyHashes = result.historyHashes;
      } else {
        resetHistoryStacks();
        showHint(HISTORY_FAILED_HINT, 5000);
        return true;
      }
      showHint(undo ? HISTORY_UNDO_HINT : HISTORY_REDO_HINT, undo ? 3500 : 2500);
      return true;
    } catch (error) {
      showWriteError(error);
      return false;
    }
  });
}
function performHistoryUndo() { return performHistoryRestore('undo'); }
function performHistoryRedo() { return performHistoryRestore('redo'); }

function handlePreviewHistoryShortcut(event) {
  const direction = resolveHistoryShortcut(event);
  if (!direction) return false;
  if (isTextEditingTarget(event?.target)) return false;
  if (isOutputMode) return false;
  // 編集 OFF は「選べるだけ」。元に戻す・やり直しも編集 ON のときだけ（ブラウザ既定の動作も止める）
  if (!canModifyPreviewItems()) {
    event.preventDefault?.();
    showHint('元に戻す・やり直しは編集ボタンを ON にしたときだけ使えます');
    return true;
  }
  event.preventDefault?.();
  if (direction === 'undo') void performHistoryUndo();
  else void performHistoryRedo();
  return true;
}

// メッセージカードはクリックか Escape で閉じられる（P2-4: 以前は次の正常保存かリロードまで居座った）
function showMessage(text) {
  if (text) {
    previewMessage.hidden = false;
    previewMessageText.textContent = text;
    previewMessage.title = 'クリックで閉じる';
    previewMessage.style.cursor = 'pointer';
  } else {
    previewMessage.hidden = true;
  }
}
previewMessage.addEventListener('click', () => showMessage(null));
document.addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && !previewMessage.hidden) showMessage(null);
});

// 映像を覆わずに残すエラー通知帯（保存失敗・録音通信失敗）。ユーザーが × で閉じるか、
// 次の正常保存・録音開始まで残す。
function formatPreviewSavePrefix() {
  const raw = window.__AKARI_PREVIEW_MESSAGES__?.couldNotSaveError;
  if (typeof raw === 'string' && raw.trim()) {
    return raw.replace(/:\s*\{0\}\s*$/u, '').trim();
  }
  return '書き込みに失敗しました';
}
function showWriteError(err, prefix = '') {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const detail = raw.trim() || formatPreviewSavePrefix();
  const text = prefix && !detail.startsWith(prefix) ? `${prefix}: ${detail}` : detail;
  if (writeErrorBanner && writeErrorMessage) {
    writeErrorMessage.textContent = text;
    writeErrorBanner.hidden = false;
  } else {
    showHint(text, 6000);
  }
}
function clearWriteError() {
  if (!writeErrorBanner) return;
  writeErrorBanner.hidden = true;
  if (writeErrorMessage) writeErrorMessage.textContent = '';
}
writeErrorDismiss?.addEventListener('click', () => clearWriteError());
window.akari = window.akari || {};
window.akari.showWriteError = showWriteError;
window.akari.fragmentHashFor = container => container.dataset.akariFragmentHash;
window.akari.reportFragmentConflict = () => showWriteError(previewConflictError());
window.akari.onFragmentEditFinished = finishFragmentReload;
window.akari.showMovementBlocker = blocker => showHint(movementBlockerMessage(blocker), 2600);

let wsTickLast = 0;
function connectWs() {
  const p = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${p}//${location.host}`);
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.type === 'scrub-audio-mode' && scrubAudio) {
        scrubAudio.enabled = Boolean(m.enabled);
        return;
      }
      if (m.type === 'preview-audio') {
        if (!frameEngineEnabled) return;
        updateAudioStatus();
        requestAudioRefresh();
        return;
      }
      if (m.type === 'reload') {
        noteHistoryBroadcast(m);
        requestSoftReload(m.changedPaths, m.overlayIds);
        return;
      }
      if (m.type === 'annotations-reload') { void annotationController?.refreshAnnotations(); return; }
      if (m.type === 'captions-reload') {
        noteHistoryBroadcast(m);
        globalThis.window?.akari?.captionSelect?.invalidateSourceCache?.();
        void refreshCaptionsFromServer().catch(() => {});
        return;
      }
      if (m.type === 'seek') { pause(); seekTo(m.time); }
      if (m.type === 'tick') {
        if (m.playing && !isPlaying) { outputTime = m.time; seekTo(m.time); play(); }
        else if (!m.playing && isPlaying) { pause(); }
        else if (Math.abs(outputTime - m.time) > 0.3) { seekTo(m.time); }
      }
    } catch {}
  };
  ws.onclose = () => { ws = null; setTimeout(connectWs, 2000); };
  ws.onerror = () => { if (ws) ws.close(); };
}

function sendWsTick() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'tick', time: outputTime, playing: isPlaying }));
}

// --- Review recording ---
function setReviewRecordingUiActive(active) {
  reviewRecordBtn.classList.toggle('is-recording', active);
  reviewRecordBtn.setAttribute('aria-pressed', String(active));
  reviewTimer.classList.toggle('is-active', active);
  if (reviewRecordingBadge) reviewRecordingBadge.hidden = !active;
  if (active) {
    reviewTimer.textContent = '0:00';
    if (reviewRecordingBadgeTime) reviewRecordingBadgeTime.textContent = '0:00';
  }
}

async function toggleReviewRecording() {
  if (reviewSession) { await stopReviewRecording(); return; }
  clearWriteError();
  try {
    reviewStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    reviewRecorder = new MediaRecorder(reviewStream, { mimeType: 'audio/webm;codecs=opus' });
  } catch {
    reviewStream = null; reviewRecorder = null;
    showWriteError('マイクへのアクセスを許可してください');
    return;
  }
  const startedAt = new Date().toISOString();
  try {
    const r = await fetch('/api/review/start', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        startedAt,
        timelineT: +outputTime.toFixed(3),
        playing: Boolean(isPlaying),
      }),
    });
    if (!r.ok) throw new Error(await apiReadError(r, 'レビュー録音開始'));
    const data = await r.json();
    reviewSession = data.id;
    const snapRes = await fetch('/api/review/' + reviewSession + '/snapshot', { method: 'POST' });
    if (!snapRes.ok) throw new Error(await apiReadError(snapRes, 'スナップショット保存'));
    const snapData = await snapRes.json();
    reviewStartEditHash = snapData?.editHash ?? null;
  } catch (e) {
    reviewStream.getTracks().forEach(t => t.stop());
    reviewStream = null; reviewRecorder = null;
    reviewSession = null; reviewStartEditHash = null;
    showWriteError('レビュー録音の開始に失敗しました: ' + (e?.message || String(e)));
    return;
  }
  reviewRecStart = performance.now();
  setReviewRecordingUiActive(true);
  reviewTimerRAF = requestAnimationFrame(updateReviewTimer);
  const audioChunks = [];
  reviewRecorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunks.push(e.data); };
  reviewRecorder.onstop = async () => {
    cancelAnimationFrame(reviewTimerRAF);
    setReviewRecordingUiActive(false);
    // 停止を押した時点の時刻とイベント列で閉じる（音声の送信・変換の時間や、その間の再生操作を混ぜない）。
    // マイクが切れるなど停止ボタン以外で止まったときは、ここが停止の時点になる。
    const stopped = reviewStopState ?? captureReviewStopState();
    const failures = [];
    try {
      try { await sendReviewAudio(audioChunks, stopped.session); }
      catch (e) { failures.push(e); }
      // 音声の成否と関係なく、イベントと終了は必ず送る（ffmpeg が無い環境でもセッションを閉じる）
      try { await sendReviewEvents(stopped.events, stopped.session); }
      catch (e) { failures.push(e); }
      try { await sendReviewEnd(stopped); }
      catch (e) { failures.push(e); }
      if (failures.length) {
        showWriteError('録音の保存に失敗しました: ' + failures.map(e => e?.message || String(e)).join(' ・ '));
      }
    } finally {
      reviewStream?.getTracks().forEach(t => t.stop());
      reviewStream = null; reviewRecorder = null;
      reviewSession = null;
      reviewEvents = [];
      reviewStartEditHash = null;
      reviewStopState = null;
    }
  };
  reviewRecorder.start();
}
reviewRecordBtn.addEventListener('click', () => { void toggleReviewRecording(); });
reviewRecordBtn.addEventListener('dblclick', async () => {
  if (!reviewSession) return;
  await stopReviewRecording();
});
function captureReviewStopState() {
  reviewStopState = {
    session: reviewSession,
    endedAt: new Date().toISOString(),
    recT: +Math.max(0, (performance.now() - reviewRecStart) / 1000).toFixed(3),
    timelineT: +outputTime.toFixed(3),
    editHash: reviewStartEditHash,
    events: [...reviewEvents],
  };
  return reviewStopState;
}
async function stopReviewRecording() {
  if (reviewRecorder && reviewRecorder.state === 'recording') {
    if (!reviewStopState) captureReviewStopState();
    reviewRecorder.stop();
  }
}
async function sendReviewAudio(chunks, session = reviewSession) {
  if (!chunks.length) return;
  const blob = new Blob(chunks, { type: 'audio/webm' });
  const res = await fetch('/api/review/' + session + '/audio', {
    method: 'POST',
    body: blob,
  });
  if (!res.ok) throw new Error(await apiReadError(res, '録音音声の送信'));
}
async function sendReviewEvents(events = reviewEvents, session = reviewSession) {
  if (!events.length) return;
  const res = await fetch('/api/review/' + session + '/events', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(events),
  });
  if (!res.ok) throw new Error(await apiReadError(res, '録音イベントの送信'));
}
async function sendReviewEnd(stopped = null) {
  const end = stopped ?? {
    session: reviewSession,
    endedAt: new Date().toISOString(),
    editHash: reviewStartEditHash,
    recT: +Math.max(0, (performance.now() - reviewRecStart) / 1000).toFixed(3),
    timelineT: +outputTime.toFixed(3),
  };
  const res = await fetch('/api/review/' + end.session + '/end', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      endedAt: end.endedAt,
      editHash: end.editHash,
      recT: end.recT,
      timelineT: end.timelineT,
    }),
  });
  if (!res.ok) throw new Error(await apiReadError(res, '録音セッションの終了'));
}
function updateReviewTimer() {
  const elapsed = (performance.now() - reviewRecStart) / 1000;
  const m = Math.floor(elapsed / 60);
  const s = Math.floor(elapsed % 60);
  const label = m + ':' + String(s).padStart(2, '0');
  reviewTimer.textContent = label;
  if (reviewRecordingBadgeTime) reviewRecordingBadgeTime.textContent = label;
  reviewTimerRAF = requestAnimationFrame(updateReviewTimer);
}
function logReviewEvent(type, extra) {
  // 停止を押した後（音声の送信・変換中）の操作は録音に入れない
  if (!reviewSession || reviewStopState) return;
  const recT = (performance.now() - reviewRecStart) / 1000;
  reviewEvents.push({ recT: +recT.toFixed(3), type, timelineT: +outputTime.toFixed(3), playing: isPlaying, ...extra });
}

// --- Output preview ---
const outputBtn = document.getElementById('output-preview-btn');
if (isOutputMode) {
  document.title = 'AKARI Video Preview (出力)';
  outputBtn.hidden = true;
  reviewRecordBtn.hidden = true;
  editToggle.hidden = true;
  editToggle.disabled = true;
  penToggle.hidden = true;
  penToggle.disabled = true;
  if (annotationPanel) annotationPanel.hidden = true;
  for (const toggle of [annotationPinToggle, annotationRangeToggle]) {
    if (!toggle) continue;
    toggle.hidden = true;
    toggle.disabled = true;
  }
  const annotationLayer = document.getElementById('annotation-layer');
  if (annotationLayer) annotationLayer.hidden = true;
} else {
  outputBtn.hidden = false;
  outputBtn.addEventListener('click', () => {
    window.open('/?mode=output', 'akari-output-preview', 'width=960,height=600');
  });
}

setupTransportToolbar(toolbarMessages);
init();
connectWs();
