import {
  applyCaptionTextEdit,
  captionEditNotices,
  captionStyleFitsFrame,
  TEXTSTYLE_CATALOG,
  updateCaptionFieldsInSourceWithReport,
} from '../../edit-store/lib/index.js';
import { t } from '../../i18n/index.mjs';

/** captions.json の array ルート / { captions: [...] } ルートを同じ配列として扱う。 */
function captionList(root) {
  const list = Array.isArray(root)
    ? root
    : root && typeof root === 'object' && Array.isArray(root.captions)
      ? root.captions
      : undefined;
  if (!list) {
    throw new Error(t('preview.captionEditor.validation.invalidCaptionsJsonFormatExpectedArrayObjectCaptionsError'));
  }
  return list;
}

function captionIndex(list, captionId) {
  const index = list.findIndex(value =>
    !!value && typeof value === 'object' && !Array.isArray(value) && value.id === captionId
  );
  if (index < 0) {
    const error = new Error(t('preview.captionEditor.validation.plateCaptionNotFoundError', { p1: captionId }));
    error.status = 404;
    throw error;
  }
  return index;
}

function captionStyle(caption) {
  const current = caption.text_style;
  return current && typeof current === 'object' && !Array.isArray(current) ? current : {};
}

function captionObjectRoot(source) {
  const parsed = JSON.parse(source);
  if (Array.isArray(parsed)) return { captions: parsed };
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.captions)) {
    throw new Error(t('preview.captionEditor.validation.invalidCaptionsJsonFormatExpectedArrayObjectCaptionsError'));
  }
  return parsed;
}

function defaultTextStyle(root) {
  const current = root.default_text_style;
  const style = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
  root.default_text_style = style;
  return style;
}

const round4 = value => Math.round(value * 10_000) / 10_000;

/** Keep frame-width plates centered even when a caller supplies a visual left edge. */
export function frameFitCuePosition(root, caption, value) {
  const document = root && typeof root === 'object' ? root : {};
  const cue = caption && typeof caption === 'object' ? caption : {};
  const preset = typeof cue.style_preset === 'string' ? TEXTSTYLE_CATALOG[cue.style_preset]?.style : undefined;
  const cueStyle = cue.text_style && typeof cue.text_style === 'object' ? cue.text_style : undefined;
  const background = Object.assign({}, ...[document.default_text_style, preset, cueStyle].map(style =>
    style && typeof style === 'object' && 'background' in style
      && style.background && typeof style.background === 'object' ? style.background : {}));
  if (!captionStyleFitsFrame({ background })) return value;
  return { anchor: `${value.anchor[0]}c`, position: { y: value.position.y } };
}

function applyTransform(root, captionIds, patch) {
  const list = captionList(root);
  for (const captionId of new Set(captionIds)) {
    const caption = list[captionIndex(list, captionId)];
    const style = captionStyle(caption);
    if (patch.scale !== undefined) {
      if (patch.scale === 1) delete style.scale;
      else style.scale = patch.scale;
    }
    if (patch.rotate !== undefined) {
      if (patch.rotate === 0) delete style.rotate;
      else style.rotate = patch.rotate;
    }
    if (patch.wrapWidthPct !== undefined) style.wrap_width_pct = patch.wrapWidthPct;
    if (patch.backgroundPaddingPx === 0) {
      const background = style.background && typeof style.background === 'object'
        && !Array.isArray(style.background) ? style.background : {};
      style.background = { ...background, padding_px: 0 };
    }
    if (Object.keys(style).length === 0) delete caption.text_style;
    else caption.text_style = style;
  }
}

function applyCuePosition(root, cuePosition) {
  const list = captionList(root);
  const caption = list[captionIndex(list, cuePosition.captionId)];
  const style = captionStyle(caption);
  const position = frameFitCuePosition(root, caption, cuePosition.value);
  style.text_anchor = position.anchor;
  style.position = position.position.x === undefined
    ? { y: position.position.y }
    : { x: position.position.x, y: position.position.y };
  delete style.zone;
  caption.text_style = style;
}

export function updateCaptionTransformSource(source, captionIds, patch) {
  const root = JSON.parse(source);
  applyTransform(root, captionIds, patch);
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionPlateTransformSource(source, captionIds, patch, cuePosition) {
  const root = JSON.parse(source);
  applyTransform(root, captionIds, patch);
  if (cuePosition) applyCuePosition(root, cuePosition);
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionGroupPositionSource(source, value) {
  const root = captionObjectRoot(source);
  const style = defaultTextStyle(root);
  const position = frameFitCuePosition(root, undefined, value);
  style.text_anchor = position.anchor;
  style.position = position.position.x === undefined
    ? { y: position.position.y }
    : { x: position.position.x, y: position.position.y };
  delete style.zone;
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionCuePositionSource(source, captionId, value) {
  const root = JSON.parse(source);
  const list = captionList(root);
  const caption = list[captionIndex(list, captionId)];
  const currentStyle = caption.text_style && typeof caption.text_style === 'object'
    && !Array.isArray(caption.text_style) ? caption.text_style : {};
  const position = frameFitCuePosition(root, caption, value);
  currentStyle.text_anchor = position.anchor;
  currentStyle.position = position.position.x === undefined
    ? { y: position.position.y }
    : { x: position.position.x, y: position.position.y };
  delete currentStyle.zone;
  caption.text_style = currentStyle;
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionCuePositionsSource(source, positions) {
  const root = JSON.parse(source);
  const list = captionList(root);
  const seen = new Set();
  for (const { captionId, value } of positions) {
    if (seen.has(captionId)) {
      throw new Error(t('preview.captionEditor.validation.duplicateCaptionIdError', { p1: captionId }));
    }
    seen.add(captionId);
    const caption = list[captionIndex(list, captionId)];
    const current = caption.text_style;
    const style = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    const position = frameFitCuePosition(root, caption, value);
    style.text_anchor = position.anchor;
    style.position = position.position.x === undefined
      ? { y: position.position.y }
      : { x: position.position.x, y: position.position.y };
    delete style.zone;
    caption.text_style = style;
  }
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function clearCaptionCuePositionSource(source, captionId) {
  const root = JSON.parse(source);
  const list = captionList(root);
  const caption = list[captionIndex(list, captionId)];
  const currentStyle = caption.text_style && typeof caption.text_style === 'object'
    && !Array.isArray(caption.text_style) ? caption.text_style : undefined;
  if (currentStyle) {
    delete currentStyle.text_anchor;
    delete currentStyle.position;
    if (Object.keys(currentStyle).length === 0) delete caption.text_style;
  }
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function resetCaptionCueGeometrySource(source, captionIds) {
  const root = JSON.parse(source);
  const list = captionList(root);
  for (const id of new Set(captionIds)) {
    const caption = list[captionIndex(list, id)];
    const style = caption.text_style && typeof caption.text_style === 'object'
      && !Array.isArray(caption.text_style) ? caption.text_style : undefined;
    if (!style) continue;
    delete style.text_anchor;
    delete style.position;
    delete style.scale;
    delete style.rotate;
    if (Object.keys(style).length === 0) delete caption.text_style;
  }
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionGroupZoneSource(source, zone) {
  const root = captionObjectRoot(source);
  const style = defaultTextStyle(root);
  style.zone = zone;
  delete style.text_anchor;
  delete style.position;
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function updateCaptionZoneSource(source, captionId, zone) {
  const root = JSON.parse(source);
  const list = captionList(root);
  const caption = list[captionIndex(list, captionId)];
  const currentStyle = caption.text_style && typeof caption.text_style === 'object'
    && !Array.isArray(caption.text_style) ? caption.text_style : {};
  caption.text_style = { ...currentStyle, zone };
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Update one cue's text. Blank text removes that cue because captions.schema forbids blank text. */
export function updateCaptionTextSource(source, captionId, text) {
  const root = JSON.parse(source);
  const list = captionList(root);
  const index = captionIndex(list, captionId);
  const normalizedText = text.normalize('NFC').trim();
  if (normalizedText.length === 0) {
    list.splice(index, 1);
  } else {
    const caption = list[index];
    list[index] = applyCaptionTextEdit(caption, normalizedText).record;
  }
  return `${JSON.stringify(root, undefined, 2)}\n`;
}

/**
 * 文字の変更で表示用の文字（display_text）と、それに載った部分装飾（runs）が消える書き込みを拒否する。
 * 原文（text）と表示文字が違う行で、表示文字を原文として送ると、変更箇所を対応付けられず
 * 共有処理が display_text と runs を黙って削除していた。画面は原文と表示文字が違う行の直接編集を
 * 止めているが、ここでも拒否する（画面の検査だけに頼らない）。行の削除（空文字）は対象外。
 */
export function assertCaptionTextEditKeepsDisplay(source, captionId, text) {
  const normalizedText = typeof text === 'string' ? text.normalize('NFC').trim() : '';
  if (!normalizedText) return;
  const list = captionList(JSON.parse(source));
  const caption = list[captionIndex(list, captionId)];
  if (typeof caption?.display_text !== 'string') return;
  const next = applyCaptionTextEdit(caption, normalizedText).record;
  if (typeof next.display_text === 'string') return;
  const runs = Array.isArray(caption.runs) && caption.runs.length > 0;
  const error = new Error(runs
    ? 'この字幕は表示用の文字と部分装飾を持つため、この変更では表示用の文字と装飾が消えます。原文（台本）側で直してください'
    : 'この字幕は表示用の文字を持つため、この変更では表示用の文字が消えます。原文（台本）側で直してください');
  error.status = 422;
  throw error;
}

/** Return the same notices the desktop preview reports after a text edit. */
export function captionTextEditNotices(source, captionId, text) {
  const normalizedText = typeof text === 'string' ? text.normalize('NFC').trim() : '';
  if (!normalizedText) return [];
  try {
    const report = updateCaptionFieldsInSourceWithReport(source, captionId, { text: normalizedText });
    const root = JSON.parse(source);
    const list = Array.isArray(root) ? root : root?.captions;
    const caption = Array.isArray(list) ? list.find(item => item?.id === captionId) : undefined;
    return captionEditNotices(report, caption?.display_text ?? caption?.text ?? '');
  } catch {
    return [];
  }
}

export const CAPTION_ZONES = [
  'top-left', 'top', 'top-right',
  'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
];

const ANCHORS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function validateCuePosition(value, label = 'cuePosition') {
  if (!isRecord(value) || !ANCHORS.includes(value.anchor) || !isRecord(value.position)
      || !finiteNumber(value.position.y)
      || (value.position.x !== undefined && !finiteNumber(value.position.x))) {
    const error = new Error(`${label} が不正です`);
    error.status = 400;
    throw error;
  }
  return { anchor: value.anchor, position: {
    ...(value.position.x === undefined ? {} : { x: value.position.x }),
    y: value.position.y,
  } };
}

function validateCaptionId(value, label = 'captionId') {
  if (typeof value !== 'string' || !value.trim()) {
    const error = new Error(`${label} が必要です`);
    error.status = 400;
    throw error;
  }
  return value;
}

/**
 * Apply one preview caption write request to the current captions.json source.
 * Returns the exact candidate bytes and an operation label for the history entry.
 */
export function applyCaptionWrite(source, request) {
  if (!isRecord(request)) {
    const error = new Error('字幕の書き込みリクエストが不正です');
    error.status = 400;
    throw error;
  }
  const captionId = validateCaptionId(request.captionId);
  const patch = request.patch;
  if (!isRecord(patch) || Object.keys(patch).length === 0) {
    const error = new Error('変更内容が必要です');
    error.status = 400;
    throw error;
  }
  const unknown = Object.keys(patch).filter(key => ![
    'text', 'plateTransform', 'cuePosition', 'cuePositions', 'cueGeometryReset',
    'cuePositionReset', 'groupPosition', 'groupZone', 'zone',
  ].includes(key));
  if (unknown.length > 0) {
    const error = new Error(`この操作では変更できない項目です: ${unknown.join(', ')}`);
    error.status = 400;
    throw error;
  }
  // 1 回の書き込みは 1 つの操作だけ。複数を併記すると先に判定した操作だけを適用して
  // 成功を返していた（例: text と cuePosition の併記で位置が黙って捨てられる）。
  const operations = Object.keys(patch);
  if (operations.length > 1) {
    const error = new Error(`字幕の変更は 1 回に 1 つの操作だけ指定できます: ${operations.join(', ')}`);
    error.status = 400;
    throw error;
  }
  if ('text' in patch) {
    if (typeof patch.text !== 'string') {
      const error = new Error('text は文字列である必要があります');
      error.status = 400;
      throw error;
    }
    assertCaptionTextEditKeepsDisplay(source, captionId, patch.text);
    const candidate = updateCaptionTextSource(source, captionId, patch.text);
    return {
      candidate,
      labelKey: 'preview.captionEditor.history.editCaptionTextLabel',
      notices: captionTextEditNotices(source, captionId, patch.text),
      removed: patch.text.trim().length === 0,
    };
  }
  if ('plateTransform' in patch) {
    const transform = patch.plateTransform;
    if (!isRecord(transform) || !Array.isArray(transform.captionIds)
        || transform.captionIds.length === 0
        || transform.captionIds.some(id => typeof id !== 'string' || !id)) {
      const error = new Error('plateTransform の対象が不正です');
      error.status = 400;
      throw error;
    }
    const transformPatch = {};
    if (transform.scale !== undefined) {
      if (!finiteNumber(transform.scale) || transform.scale < 0.4 || transform.scale > 3) {
        const error = new Error(t('preview.captionEditor.validation.captionSizeMustFiniteNumberError'));
        error.status = 400;
        throw error;
      }
      transformPatch.scale = transform.scale;
    }
    if (transform.rotate !== undefined) {
      if (!finiteNumber(transform.rotate) || transform.rotate < -180 || transform.rotate > 180) {
        const error = new Error(t('preview.captionEditor.validation.captionPositionMustFiniteNumberZeroHundredError'));
        error.status = 400;
        throw error;
      }
      transformPatch.rotate = transform.rotate;
    }
    if (transform.wrapWidthPct !== undefined) {
      if (!finiteNumber(transform.wrapWidthPct) || transform.wrapWidthPct <= 0 || transform.wrapWidthPct > 100) {
        const error = new Error(t('preview.captionEditor.validation.invalidWrapWidthDimensionsError'));
        error.status = 400;
        throw error;
      }
      transformPatch.wrapWidthPct = transform.wrapWidthPct;
    }
    if (transform.backgroundPaddingPx !== undefined) {
      if (transform.backgroundPaddingPx !== 0) {
        const error = new Error('backgroundPaddingPx が不正です');
        error.status = 400;
        throw error;
      }
      transformPatch.backgroundPaddingPx = 0;
    }
    if (Object.keys(transformPatch).length === 0 && !transform.cuePosition) {
      const error = new Error('変更内容が空です');
      error.status = 400;
      throw error;
    }
    let cuePosition;
    if (transform.cuePosition !== undefined) {
      if (!isRecord(transform.cuePosition)
          || validateCaptionId(transform.cuePosition.captionId, 'cuePosition.captionId') !== captionId
          || !transform.captionIds.includes(transform.cuePosition.captionId)) {
        const error = new Error('cuePosition の対象が不正です');
        error.status = 400;
        throw error;
      }
      cuePosition = {
        captionId: transform.cuePosition.captionId,
        value: validateCuePosition(transform.cuePosition.value),
      };
    }
    const candidate = updateCaptionPlateTransformSource(source, transform.captionIds, transformPatch, cuePosition);
    return {
      candidate,
      labelKey: transform.wrapWidthPct === undefined
        ? 'preview.captionEditor.history.resizeRotateCaptionLabel'
        : 'preview.outputPreview.window.changeTextWrapWidthAction',
      notices: [],
      removed: false,
    };
  }
  if ('cuePosition' in patch) {
    const value = validateCuePosition(patch.cuePosition);
    return {
      candidate: updateCaptionCuePositionSource(source, captionId, value),
      labelKey: 'preview.captionEditor.history.moveCaptionAction',
      notices: [],
      removed: false,
    };
  }
  if ('cuePositions' in patch) {
    if (!Array.isArray(patch.cuePositions) || patch.cuePositions.length === 0) {
      const error = new Error('cuePositions が不正です');
      error.status = 400;
      throw error;
    }
    const positions = patch.cuePositions.map(entry => ({
      captionId: validateCaptionId(entry?.captionId, 'cuePositions.captionId'),
      value: validateCuePosition(entry?.value, 'cuePositions.value'),
    }));
    return {
      candidate: updateCaptionCuePositionsSource(source, positions),
      labelKey: 'preview.captionEditor.history.moveCaptionAction',
      notices: [],
      removed: false,
    };
  }
  if ('cueGeometryReset' in patch) {
    const ids = patch.cueGeometryReset?.captionIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.some(id => typeof id !== 'string' || !id)) {
      const error = new Error('cueGeometryReset の対象が不正です');
      error.status = 400;
      throw error;
    }
    return {
      candidate: resetCaptionCueGeometrySource(source, ids),
      labelKey: 'preview.captionEditor.history.resetCaptionPositionAction',
      notices: [],
      removed: false,
    };
  }
  if ('cuePositionReset' in patch) {
    return {
      candidate: clearCaptionCuePositionSource(source, captionId),
      labelKey: 'preview.captionEditor.history.resetCaptionPositionAction',
      notices: [],
      removed: false,
    };
  }
  if ('groupPosition' in patch) {
    const value = validateCuePosition(patch.groupPosition, 'groupPosition');
    return {
      candidate: updateCaptionGroupPositionSource(source, value),
      labelKey: 'preview.captionEditor.history.moveCaptionAction',
      notices: [],
      removed: false,
    };
  }
  if ('groupZone' in patch) {
    if (!CAPTION_ZONES.includes(patch.groupZone)) {
      const error = new Error(t('preview.outputPreview.notification.invalidZoneError', { zone: patch.groupZone }));
      error.status = 400;
      throw error;
    }
    return {
      candidate: updateCaptionGroupZoneSource(source, patch.groupZone),
      labelKey: 'preview.outputPreview.window.changeCaptionPlacementAction',
      notices: [],
      removed: false,
    };
  }
  if (!CAPTION_ZONES.includes(patch.zone ?? 'bottom')) {
    const error = new Error(t('preview.outputPreview.notification.invalidZoneError', { zone: patch.zone }));
    error.status = 400;
    throw error;
  }
  return {
    candidate: updateCaptionZoneSource(source, captionId, patch.zone ?? 'bottom'),
    labelKey: 'preview.outputPreview.window.changeCaptionPlacementAction',
    notices: [],
    removed: false,
  };
}

export function captionWriteLabel(patch) {
  if (!isRecord(patch)) return t('preview.captionEditor.history.editCaptionTextLabel');
  if ('cueGeometryReset' in patch || 'cuePositionReset' in patch) {
    return t('preview.captionEditor.history.resetCaptionPositionAction');
  }
  if ('plateTransform' in patch) {
    return patch.plateTransform?.wrapWidthPct === undefined
      ? t('preview.captionEditor.history.resizeRotateCaptionLabel')
      : t('preview.outputPreview.window.changeTextWrapWidthAction');
  }
  if ('cuePosition' in patch || 'cuePositions' in patch || 'groupPosition' in patch) {
    return t('preview.captionEditor.history.moveCaptionAction');
  }
  if ('text' in patch) return t('preview.captionEditor.history.editCaptionTextLabel');
  return t('preview.outputPreview.window.changeCaptionPlacementAction');
}
