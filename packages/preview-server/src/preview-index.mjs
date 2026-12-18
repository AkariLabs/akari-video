import { getLanguage, t } from '../../i18n/index.mjs';

// Web UI の注釈まわりで使う文言。クライアントはキーを直接 t() できないため、
// 現在の言語のカタログ値を1回だけ HTML へ注入する。
const ANNOTATION_CATALOG_KEYS = [
  'preview.previewAnnotations.ui.panelTitle',
  'preview.previewAnnotations.ui.empty',
  'preview.previewAnnotations.ui.memoPlaceholder',
  'preview.previewAnnotations.ui.confirm',
  'preview.previewAnnotations.ui.cancelDraft',
  'preview.previewAnnotations.ui.save',
  'preview.previewAnnotations.ui.close',
  'preview.previewAnnotations.ui.delete',
  'preview.previewAnnotations.ui.copy',
  'preview.previewAnnotations.ui.copyOpen',
  'preview.previewAnnotations.ui.rangeStart',
  'preview.previewAnnotations.ui.rangeEnd',
  'preview.previewAnnotations.ui.rangeStartAt',
  'preview.previewAnnotations.ui.markAddressed',
  'preview.previewAnnotations.ui.markResolved',
  'preview.previewAnnotations.ui.noMemo',
  'preview.previewAnnotations.ui.loadLabel',
  'preview.previewAnnotations.ui.saveLabel',
  'preview.previewAnnotations.ui.memoRequired',
  'preview.previewAnnotations.ui.saved',
  'preview.previewAnnotations.ui.copied',
  'preview.previewAnnotations.ui.clipboardUnavailable',
  'preview.previewAnnotations.status.open',
  'preview.previewAnnotations.status.addressed',
  'preview.previewAnnotations.status.resolved',
  'preview.previewAnnotations.tool.pen',
  'preview.previewAnnotations.tool.pin',
  'preview.previewAnnotations.tool.range',
  'preview.previewAnnotations.tool.instant',
  'preview.previewAnnotations.hint.pen',
  'preview.previewAnnotations.hint.pin',
  'preview.previewAnnotations.hint.range',
  'preview.chatReview.ui.editingPreviewLabel',
  'annotationscommon.annotationPosition.text.center',
  'annotationscommon.penStrokes.text.present',
  'annotationscommon.penStrokes.text.enclosure',
  'annotationscommon.penStrokes.text.open',
  'annotationscommon.penStrokes.text.more_one',
  'annotationscommon.penStrokes.text.more_other',
  'annotationscommon.penStrokes.text.direction.right',
  'annotationscommon.penStrokes.text.direction.upRight',
  'annotationscommon.penStrokes.text.direction.up',
  'annotationscommon.penStrokes.text.direction.upLeft',
  'annotationscommon.penStrokes.text.direction.left',
  'annotationscommon.penStrokes.text.direction.downLeft',
  'annotationscommon.penStrokes.text.direction.down',
  'annotationscommon.penStrokes.text.direction.downRight',
  'annotationscommon.annotationPacket.text.documentImage',
  'annotationscommon.annotationPacket.text.target',
  'annotationscommon.annotationPacket.text.noBody',
  'annotationscommon.annotationPacket.text.prompt',
  'annotationscommon.batchHandoff.text.heading_one',
  'annotationscommon.batchHandoff.text.heading_other',
  'annotations.reviewPanelWidget.response.edited',
  'annotations.reviewPanelWidget.response.skipped',
  'annotations.reviewPanelWidget.text.correspondence',
];

export function annotationCatalog(language = getLanguage()) {
  return Object.fromEntries(ANNOTATION_CATALOG_KEYS.map(key => [key, t(key, {}, language)]));
}


const CAPTION_CATALOG_KEYS = [
  'preview.captionSelect.hint.selected',
  'preview.captionSelect.hint.editOn',
  'preview.captionSelect.hint.editOff',
  'preview.captionSelect.hint.output',
  'preview.captionSelect.hint.markup',
  'preview.captionSelect.hint.split',
  'preview.captionSelect.hint.editing',
  'preview.captionSelect.error.notFound',
  'preview.captionSelect.error.writeFailed',
  'preview.captionSelect.error.sourceUnavailable',
  'preview.webUi.lock.self',
  'preview.webUi.lock.parent',
  'preview.webUi.lock.child',
  'preview.webUi.lock.background',
  'preview.webUi.write.conflict',
];

export function captionCatalog(language = getLanguage()) {
  return Object.fromEntries(CAPTION_CATALOG_KEYS.map(key => [key, t(key, {}, language)]));
}

const TOOLBAR_CATALOG_KEYS = {
  timeline: 'preview.webUi.toolbar.timeline',
  edit: 'preview.webUi.toolbar.edit',
  output: 'preview.outputPreview.window.outputPreviewLabel',
  skipBack: 'preview.previewWindow.transport.skipBackLabel',
  frameBack: 'preview.previewWindow.transport.frameBackLabel',
  play: 'preview.previewWindow.transport.playAction',
  pause: 'preview.previewWindow.status.pauseAction',
  frameForward: 'preview.previewWindow.transport.frameForwardLabel',
  skipForward: 'preview.previewWindow.transport.skipForwardLabel',
  zoom: 'preview.previewWindow.transport.zoomAction',
  zoomLevel: 'preview.previewWindow.transport.zoomLevelAction',
  fullscreen: 'preview.previewWindow.transport.fullscreenLabel',
  pin: 'preview.previewAnnotations.tool.pin',
  pen: 'preview.previewAnnotations.tool.pen',
  range: 'preview.previewAnnotations.tool.range',
  record: 'preview.webUi.toolbar.record',
  indicator: 'preview.webUi.toolbar.indicator',
  more: 'preview.webUi.toolbar.more',
};

export function renderPreviewIndex(html) {
  const language = getLanguage();
  const messages = {
    longGop: t('render.frameEngine.warning.longGop', {}, language),
    placeholderCard: { defaultName: t('preview.previewWindow.placeholderCard.defaultName'),
      replaceHint: t('preview.previewWindow.placeholderCard.replaceHint') },
    language,
    annotationCatalog: annotationCatalog(language),
    captionCatalog: captionCatalog(language),
    toolbarCatalog: Object.fromEntries(Object.entries(TOOLBAR_CATALOG_KEYS)
      .map(([name, key]) => [name, t(key, {}, language)])),
  };
  const serialized = JSON.stringify(messages).replaceAll('<', '\\u003c');
  return html.replace('<!-- AKARI_PREVIEW_MESSAGES -->',
    `<script>window.__AKARI_PREVIEW_MESSAGES__=${serialized};</script>`);
}
