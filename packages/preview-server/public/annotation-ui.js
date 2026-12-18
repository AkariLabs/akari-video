import {
  annotationFrameAt,
  annotationSourceRange,
  annotationOutputTime,
  annotationRenderItems,
  annotationStatusAction,
  buildAnnotationRequest,
  composePreviewAnnotationPacket,
  formatAnnotationClock,
  normalizePenPoints,
  normalizeReviewPoint,
  penShapeFromPoints,
} from './annotations.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatPercent(value) {
  return `${Number(value).toFixed(3)}%`;
}

export function createAnnotationController(options = {}) {
  const elements = options.elements ?? {};
  const doc = options.documentImpl ?? (typeof document !== 'undefined' ? document : null);
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  const t = options.t ?? ((key) => key);
  const outputMode = Boolean(options.isOutputMode);
  const apiReadError = options.apiReadError ?? (async (res, label) => `${label}: HTTP ${res.status}`);

  let annotations = [];
  let selectedId = null;
  let tool = null;
  let draft = null;
  let noteMode = null;
  let noteAnnotationId = null;
  let rangeStartFrame = null;
  let busy = false;
  let lastMarksTime = null;

  function showError(error) {
    const message = error instanceof Error ? error.message : String(error ?? '');
    if (typeof options.showWriteError === 'function') options.showWriteError(error instanceof Error ? error : new Error(message));
  }

  function clearError() {
    if (typeof options.clearWriteError === 'function') options.clearWriteError();
  }

  function showHint(text) {
    if (typeof options.showHint === 'function') options.showHint(text);
  }

  function getSegments() {
    return typeof options.getSegments === 'function' ? options.getSegments() : [];
  }

  function getOutputTime() {
    return typeof options.getOutputTime === 'function' ? options.getOutputTime() : 0;
  }

  function getDuration() {
    if (typeof options.getDuration === 'function') return options.getDuration();
    const segments = getSegments();
    return segments.reduce((max, segment) => Math.max(max, Number(segment?.outEnd) || 0), 0);
  }

  function translateOr(key, fallback) {
    const value = t(key);
    return value === key ? fallback : value;
  }

  function currentFrame() {
    const outputTime = getOutputTime();
    const frame = annotationFrameAt(getSegments(), outputTime);
    return frame.sourceT === null ? { ...frame, sourceT: frame.timelineT } : frame;
  }

  function baseMark(frame, markTool) {
    return {
      tool: markTool,
      time: frame.timelineT,
      sourceT: frame.sourceT,
      cutIndex: frame.cutIndex ?? null,
      ...(frame.src ? { src: frame.src } : {}),
      source: typeof options.getSource === 'function' ? options.getSource() : 'edit.json',
      sourceLabel: typeof options.getSourceLabel === 'function' ? options.getSourceLabel() : '',
      text: '',
    };
  }

  function statusLabel(status) {
    return t(`preview.previewAnnotations.status.${status}`) === `preview.previewAnnotations.status.${status}`
      ? status : t(`preview.previewAnnotations.status.${status}`);
  }

  function toolLabel(markTool) {
    return t(`preview.previewAnnotations.tool.${markTool}`);
  }

  function noteMetaText(mark) {
    const end = mark.tool === 'range' && Number.isFinite(mark.timeEnd)
      ? `〜${formatAnnotationClock(mark.timeEnd)}` : '';
    return `${toolLabel(mark.tool)} ・ ${formatAnnotationClock(mark.time)}${end}`;
  }

  function applyLabels() {
    if (elements.memo && 'placeholder' in elements.memo) {
      elements.memo.placeholder = t('preview.previewAnnotations.ui.memoPlaceholder');
    }
    if (elements.listEmpty) elements.listEmpty.textContent = t('preview.previewAnnotations.ui.empty');
    if (elements.openCopyButton) elements.openCopyButton.textContent = t('preview.previewAnnotations.ui.copyOpen');
    if (elements.rangeStartButton) elements.rangeStartButton.textContent = t('preview.previewAnnotations.ui.rangeStart');
    if (elements.rangeEndButton) elements.rangeEndButton.textContent = t('preview.previewAnnotations.ui.rangeEnd');
  }

  function renderHint() {
    if (!elements.hint) return;
    if (outputMode || !tool) {
      elements.hint.hidden = true;
      elements.hint.textContent = '';
      return;
    }
    elements.hint.hidden = false;
    elements.hint.textContent = t(`preview.previewAnnotations.hint.${tool}`);
  }

  function updateRangeUi() {
    if (elements.rangeControls) elements.rangeControls.hidden = tool !== 'range';
    if (!elements.rangeHint) return;
    if (tool !== 'range' || !rangeStartFrame) {
      elements.rangeHint.textContent = '';
      return;
    }
    elements.rangeHint.textContent = t('preview.previewAnnotations.ui.rangeStartAt', {
      time: formatAnnotationClock(rangeStartFrame.timelineT),
    });
  }

  function renderList() {
    if (!elements.list) return;
    const openCount = annotations.filter(annotation => annotation?.status === 'open').length;
    if (elements.openCopyButton) elements.openCopyButton.disabled = openCount === 0;
    if (elements.listEmpty) elements.listEmpty.hidden = annotations.length > 0;
    const rows = annotations.map(annotation => {
      const id = annotation?.id;
      if (typeof id !== 'string') return '';
      const mark = annotation;
      const range = Array.isArray(mark.sourceRange) && mark.sourceRange.length === 2
        ? `${formatAnnotationClock(mark.sourceRange[0])}〜${formatAnnotationClock(mark.sourceRange[1])}`
        : formatAnnotationClock(mark.sourceT);
      const next = annotationStatusAction(mark.status);
      const statusActionLabel = next === 'addressed'
        ? t('preview.previewAnnotations.ui.markAddressed')
        : next === 'resolved' ? t('preview.previewAnnotations.ui.markResolved') : '';
      const text = typeof mark.text === 'string' && mark.text.trim()
        ? mark.text : t('preview.previewAnnotations.ui.noMemo');
      const responseText = mark.response && typeof mark.response.summary === 'string' && mark.response.summary.trim()
        ? t('annotations.reviewPanelWidget.text.correspondence', {
            action: mark.response.action === 'edited'
              ? t('annotations.reviewPanelWidget.response.edited')
              : t('annotations.reviewPanelWidget.response.skipped'),
            summary: mark.response.summary.trim(),
          })
        : '';
      return `<article class="annotation-row${selectedId === id ? ' is-selected' : ''}" data-annotation-row="${escapeHtml(id)}">`
        + `<button type="button" class="annotation-row-main" data-annotation-select="${escapeHtml(id)}">`
        + `<span class="annotation-row-id">${escapeHtml(id)}</span>`
        + `<span class="annotation-status annotation-status-${escapeHtml(mark.status)}">${escapeHtml(statusLabel(mark.status))}</span>`
        + `<span class="annotation-row-time">${escapeHtml(range)}</span>`
        + `<span class="annotation-row-text">${escapeHtml(text)}</span>`
        + (responseText ? `<span class="annotation-row-response">${escapeHtml(responseText)}</span>` : '')
        + '</button>'
        + '<span class="annotation-row-actions">'
        + `<button type="button" class="annotation-row-action" data-annotation-copy="${escapeHtml(id)}">${escapeHtml(t('preview.previewAnnotations.ui.copy'))}</button>`
        + (next ? `<button type="button" class="annotation-row-action" data-annotation-status="${escapeHtml(next)}" data-annotation-target="${escapeHtml(id)}">${escapeHtml(statusActionLabel)}</button>` : '')
        + `<button type="button" class="annotation-row-action" data-annotation-delete="${escapeHtml(id)}">${escapeHtml(t('preview.previewAnnotations.ui.delete'))}</button>`
        + '</span></article>';
    }).join('');
    elements.list.innerHTML = rows;
  }

  function renderMarks() {
    if (outputMode) return;
    const outputTime = getOutputTime();
    const items = annotationRenderItems({
      annotations,
      draft,
      segments: getSegments(),
      outputTime,
      selectedId,
    });
    if (elements.marks) {
      const shapes = items.map(item => {
        const classes = ['annotation-mark', `annotation-${item.tool}`];
        if (item.draft) classes.push('is-draft');
        if (item.selected) classes.push('is-selected');
        if (item.active) classes.push('is-active');
        const markId = escapeHtml(item.id);
        if (item.tool === 'pen' && Array.isArray(item.points) && item.points.length >= 2) {
          const points = item.points.map(point => `${(Number(point[0]) * 100).toFixed(3)},${(Number(point[1]) * 100).toFixed(3)}`).join(' ');
          return `<polyline class="${classes.join(' ')}" data-annotation-mark="${markId}" points="${points}" />`;
        }
        if (item.tool === 'pin' && item.shape) {
          const cx = (Number(item.shape.x) * 100).toFixed(3);
          const cy = (Number(item.shape.y) * 100).toFixed(3);
          const rect = item.box && (item.box.w > 0.04 || item.box.h > 0.04)
            ? `<rect class="${classes.join(' ')} is-box" data-annotation-mark="${markId}" x="${(item.box.x * 100).toFixed(3)}" y="${(item.box.y * 100).toFixed(3)}" width="${(item.box.w * 100).toFixed(3)}" height="${(item.box.h * 100).toFixed(3)}" />`
            : '';
          return `${rect}<g class="${classes.join(' ')}" data-annotation-mark="${markId}">`
            + `<circle cx="${cx}" cy="${cy}" r="1.4" /><line x1="${cx}" y1="${cy}" x2="${cx}" y2="${(Number(cy) + 4).toFixed(3)}" />`
            + '</g>';
        }
        if (item.tool === 'range') {
          return `<line class="${classes.join(' ')}" data-annotation-mark="${markId}" x1="0" y1="97" x2="100" y2="97" />`;
        }
        return '';
      }).join('');
      elements.marks.innerHTML = shapes;
    }
    if (elements.badges) {
      const badges = items.map((item, index) => {
        const classes = ['annotation-badge', `annotation-badge-${item.tool}`];
        if (item.draft) classes.push('is-draft');
        if (item.selected) classes.push('is-selected');
        if (item.active) classes.push('is-active');
        if (item.tool === 'range') {
          const label = `${t('preview.previewAnnotations.tool.range')} ${formatAnnotationClock(item.outputStart)}〜${formatAnnotationClock(item.outputEnd)}`;
          return `<span class="${classes.join(' ')} annotation-range-badge" data-annotation-badge="${escapeHtml(item.id)}">${escapeHtml(label)}</span>`;
        }
        let left = 50;
        let top = 50;
        if (item.tool === 'pen' && Array.isArray(item.points) && item.points.length) {
          left = Number(item.points[0][0]) * 100;
          top = Number(item.points[0][1]) * 100;
        } else if (item.shape) {
          left = Number(item.shape.x) * 100;
          top = Number(item.shape.y) * 100;
        }
        return `<span class="${classes.join(' ')}" data-annotation-badge="${escapeHtml(item.id)}" style="left:${formatPercent(left)};top:${formatPercent(top)}">${index + 1}</span>`;
      }).join('');
      elements.badges.innerHTML = badges;
    }
    if (elements.seekMarks) {
      const duration = getDuration() || 1;
      const seek = items.map(item => {
        if (!Number.isFinite(item.outputStart)) return '';
        if (item.tool === 'range' && Number.isFinite(item.outputEnd)) {
          const left = Math.max(0, Math.min(100, item.outputStart / duration * 100));
          const width = Math.max(0.5, Math.min(100 - left, (item.outputEnd - item.outputStart) / duration * 100));
          return `<span class="annotation-seek-band" data-annotation-seek="${escapeHtml(item.id)}" style="left:${left.toFixed(3)}%;width:${width.toFixed(3)}%"></span>`;
        }
        const left = Math.max(0, Math.min(100, item.outputStart / duration * 100));
        return `<span class="annotation-seek-dot" data-annotation-seek="${escapeHtml(item.id)}" style="left:${left.toFixed(3)}%"></span>`;
      }).join('');
      elements.seekMarks.innerHTML = seek;
    }
    lastMarksTime = outputTime;
  }

  function recomputeSeekMarks() {
    renderMarks();
  }

  function openDraftNote() {
    noteMode = 'draft';
    noteAnnotationId = null;
    if (elements.note) elements.note.hidden = false;
    if (elements.memo) {
      elements.memo.readOnly = false;
      elements.memo.value = draft?.text ?? '';
      elements.memo.focus?.();
    }
    if (elements.noteMeta) elements.noteMeta.textContent = draft ? noteMetaText(draft) : '';
    if (elements.confirmButton) elements.confirmButton.textContent = t('preview.previewAnnotations.ui.confirm');
    if (elements.cancelButton) elements.cancelButton.textContent = t('preview.previewAnnotations.ui.cancelDraft');
    renderList();
  }

  function openSavedNote(annotation) {
    noteMode = 'saved';
    noteAnnotationId = annotation.id;
    if (elements.note) elements.note.hidden = false;
    if (elements.memo) {
      elements.memo.readOnly = false;
      elements.memo.value = typeof annotation.text === 'string' ? annotation.text : '';
      elements.memo.focus?.();
    }
    if (elements.noteMeta) {
      elements.noteMeta.textContent = `${annotation.id} ・ ${statusLabel(annotation.status)} ・ ${formatAnnotationClock(annotation.sourceT)}`;
    }
    if (elements.confirmButton) elements.confirmButton.textContent = t('preview.previewAnnotations.ui.save');
    if (elements.cancelButton) elements.cancelButton.textContent = t('preview.previewAnnotations.ui.close');
    renderList();
  }

  function closeNote() {
    noteMode = null;
    noteAnnotationId = null;
    if (elements.note) elements.note.hidden = true;
    if (elements.memo) elements.memo.value = '';
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    if (elements.confirmButton) elements.confirmButton.disabled = nextBusy;
  }

  function applyAnnotationUpdate(updated) {
    if (!updated || typeof updated.id !== 'string') return;
    annotations = annotations.map(annotation => annotation?.id === updated.id ? updated : annotation);
  }

  async function loadAnnotations() {
    if (outputMode) return [];
    try {
      const res = await fetchImpl('/api/annotations');
      if (!res.ok) {
        throw new Error(await apiReadError(res, t('preview.previewAnnotations.ui.loadLabel')));
      }
      const data = await res.json();
      annotations = Array.isArray(data?.annotations) ? data.annotations : [];
      if (selectedId && !annotations.some(annotation => annotation?.id === selectedId)) {
        selectedId = null;
        if (noteMode === 'saved') closeNote();
      }
      renderList();
      renderMarks();
      return annotations;
    } catch (error) {
      showError(error);
      return [];
    }
  }

  async function refreshAnnotations() {
    return loadAnnotations();
  }

  function beginPenDraft(points, frame = currentFrame()) {
    const normalized = normalizePenPoints(points);
    if (!normalized.length || !frame || !Number.isFinite(frame.sourceT)) return null;
    draft = {
      ...baseMark(frame, 'pen'),
      points: normalized,
      shape: penShapeFromPoints(normalized.map(([x, y]) => ({ x, y }))),
    };
    openDraftNote();
    renderMarks();
    return draft;
  }

  function beginPinDraft(point, frame = currentFrame()) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)
      || !frame || !Number.isFinite(frame.sourceT)) return null;
    draft = {
      ...baseMark(frame, 'pin'),
      shape: { x: Math.max(0, Math.min(1, point.x)), y: Math.max(0, Math.min(1, point.y)) },
    };
    openDraftNote();
    renderMarks();
    return draft;
  }

  function beginRangeDraft(startFrame, endFrame) {
    const range = annotationSourceRange(getSegments(), startFrame, endFrame);
    if (!range) {
      if (startFrame && endFrame && startFrame.sourceT !== endFrame.sourceT) {
        showHint(translateOr('preview.previewAnnotations.ui.rangeNoSource',
          '範囲の始まりが素材の無いところ（つなぎ目の隙間）にあるため、範囲の注釈を作れません'));
      }
      return null;
    }
    const { sourceRange } = range;
    const anchor = range.clipped ? range.frame : startFrame;
    draft = {
      ...baseMark(anchor, 'range'),
      timeEnd: range.clipped ? range.outputEnd : endFrame.timelineT,
      sourceRange,
    };
    if (range.clipped) {
      showHint(translateOr('preview.previewAnnotations.ui.rangeClippedToSource',
        '範囲が別の素材にまたがるため、開始側の素材の終わりまでにしました'));
    }
    tool = null;
    rangeStartFrame = null;
    updateRangeUi();
    renderHint();
    if (typeof options.requestToolMode === 'function') options.requestToolMode('none');
    openDraftNote();
    renderMarks();
    return draft;
  }

  function setToolMode(mode) {
    const nextTool = mode === 'pen' || mode === 'pin' || mode === 'range' ? mode : null;
    if (nextTool !== tool) {
      if (draft) cancelDraft();
      if (noteMode === 'saved') {
        closeNote();
        renderList();
      }
    }
    tool = nextTool;
    if (tool === 'range') {
      rangeStartFrame = currentFrame();
      updateRangeUi();
    } else if (tool !== 'range') {
      rangeStartFrame = null;
      updateRangeUi();
    }
    renderHint();
    renderList();
  }

  function setRangeStart() {
    rangeStartFrame = currentFrame();
    updateRangeUi();
    return rangeStartFrame;
  }

  function completeRangeAtCurrent() {
    const endFrame = currentFrame();
    const startFrame = rangeStartFrame;
    if (!startFrame) {
      rangeStartFrame = endFrame;
      updateRangeUi();
      return null;
    }
    if (startFrame.sourceT === endFrame.sourceT) return null;
    return beginRangeDraft(startFrame, endFrame);
  }

  function cancelDraft() {
    if (!draft) return;
    draft = null;
    if (noteMode === 'draft') closeNote();
    renderList();
    renderMarks();
  }

  async function confirmDraft() {
    if (outputMode || busy || !draft) return false;
    const text = elements.memo ? String(elements.memo.value ?? '') : (draft.text ?? '');
    draft.text = text;
    if (!text.trim() && draft.tool !== 'pen') {
      showError(new Error(t('preview.previewAnnotations.ui.memoRequired')));
      return false;
    }
    let request;
    try {
      request = buildAnnotationRequest(draft);
    } catch (error) {
      showError(error);
      return false;
    }
    setBusy(true);
    try {
      const res = await fetchImpl('/api/annotations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      if (!res.ok) throw new Error(await apiReadError(res, t('preview.previewAnnotations.ui.saveLabel')));
      const data = await res.json();
      const annotation = data?.annotation;
      if (!annotation || typeof annotation.id !== 'string') throw new Error('Invalid annotation response');
      if (!annotations.some(existing => existing?.id === annotation.id)) {
        annotations = [...annotations, annotation];
      }
      draft = null;
      selectedId = annotation.id;
      closeNote();
      clearError();
      renderList();
      renderMarks();
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveSavedMemo() {
    if (outputMode || busy || noteMode !== 'saved' || !noteAnnotationId) return false;
    const annotation = annotations.find(item => item?.id === noteAnnotationId);
    if (!annotation) return false;
    const text = elements.memo ? String(elements.memo.value ?? '') : '';
    if (!text.trim() && !(Array.isArray(annotation.strokes) && annotation.strokes.length > 0)) {
      showError(new Error(t('preview.previewAnnotations.ui.memoRequired')));
      return false;
    }
    setBusy(true);
    try {
      const res = await fetchImpl(`/api/annotations/${encodeURIComponent(noteAnnotationId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) throw new Error(await apiReadError(res, t('preview.previewAnnotations.ui.saveLabel')));
      const data = await res.json();
      const updated = data?.annotation ?? { ...annotation, text };
      applyAnnotationUpdate(updated);
      if (elements.noteMeta && noteAnnotationId) {
        elements.noteMeta.textContent = `${updated.id} ・ ${statusLabel(updated.status)} ・ ${formatAnnotationClock(updated.sourceT)}`;
      }
      clearError();
      renderList();
      renderMarks();
      showHint(t('preview.previewAnnotations.ui.saved'));
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function changeStatus(id, status) {
    if (outputMode || busy) return false;
    const annotation = annotations.find(item => item?.id === id);
    if (!annotation || !status) return false;
    setBusy(true);
    try {
      const res = await fetchImpl(`/api/annotations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(await apiReadError(res, t('preview.previewAnnotations.ui.saveLabel')));
      const data = await res.json();
      const updated = data?.annotation ?? { ...annotation, status };
      applyAnnotationUpdate(updated);
      if (noteMode === 'saved' && noteAnnotationId === id && elements.noteMeta) {
        elements.noteMeta.textContent = `${updated.id} ・ ${statusLabel(updated.status)} ・ ${formatAnnotationClock(updated.sourceT)}`;
      }
      clearError();
      renderList();
      renderMarks();
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function deleteAnnotationById(id) {
    if (outputMode || busy) return false;
    setBusy(true);
    try {
      const res = await fetchImpl(`/api/annotations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await apiReadError(res, t('preview.previewAnnotations.ui.delete')));
      annotations = annotations.filter(item => item?.id !== id);
      if (selectedId === id) selectedId = null;
      if (noteMode === 'saved' && noteAnnotationId === id) closeNote();
      clearError();
      renderList();
      renderMarks();
      return true;
    } catch (error) {
      showError(error);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function selectAnnotation(id) {
    const annotation = annotations.find(item => item?.id === id);
    if (!annotation) return false;
    if (draft) draft = null;
    selectedId = id;
    if (typeof options.onSelectAnnotation === 'function') options.onSelectAnnotation(annotation);
    const output = annotationOutputTime(getSegments(), annotation);
    if (output !== null && Number.isFinite(output)) {
      if (typeof options.pause === 'function') options.pause();
      if (typeof options.seekTo === 'function') options.seekTo(output);
    }
    openSavedNote(annotation);
    renderMarks();
    return true;
  }

  async function writeClipboard(text) {
    if (typeof options.writeClipboard === 'function') {
      await options.writeClipboard(text);
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw new Error(t('preview.previewAnnotations.ui.clipboardUnavailable'));
  }

  async function copyPrompt(ids) {
    const requested = Array.isArray(ids) ? ids : ids ? [ids] : [];
    const targets = requested.map(id => annotations.find(item => item?.id === id)).filter(Boolean);
    if (!targets.length) return false;
    const text = composePreviewAnnotationPacket(targets, t);
    if (!text) return false;
    try {
      await writeClipboard(text);
      clearError();
      showHint(t('preview.previewAnnotations.ui.copied'));
      return true;
    } catch (error) {
      showError(error);
      return false;
    }
  }

  async function copyOpen() {
    const open = annotations.filter(item => item?.status === 'open');
    if (!open.length) return false;
    return copyPrompt(open.map(item => item.id));
  }

  function handleEscape() {
    if (noteMode === 'draft') {
      cancelDraft();
      return;
    }
    if (noteMode === 'saved') {
      closeNote();
      renderList();
      return;
    }
    if (tool && typeof options.requestToolMode === 'function') options.requestToolMode('none');
  }

  function handleMemoKeydown(event) {
    if (!event) return;
    const composing = Boolean(event.isComposing) || event.keyCode === 229;
    if (event.key === 'Escape') {
      if (composing) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      handleEscape();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      if (composing) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      if (noteMode === 'draft') void confirmDraft();
      else if (noteMode === 'saved') void saveSavedMemo();
    }
  }

  function handleKeydown(event) {
    if (!event || event.isComposing || event.keyCode === 229) return;
    const editing = typeof options.isTextEditingTarget === 'function'
      ? options.isTextEditingTarget(event.target) : false;
    if (event.key !== 'Escape') return;
    if (editing) return;
    if (noteMode) {
      event.preventDefault?.();
      event.stopPropagation?.();
      handleEscape();
      return;
    }
    if (tool) {
      event.preventDefault?.();
      event.stopPropagation?.();
      if (typeof options.requestToolMode === 'function') options.requestToolMode('none');
    }
  }

  function handleListClick(event) {
    const target = event?.target;
    if (!target || typeof target.closest !== 'function') return;
    const copy = target.closest('[data-annotation-copy]');
    if (copy) {
      void copyPrompt(copy.getAttribute('data-annotation-copy'));
      return;
    }
    const remove = target.closest('[data-annotation-delete]');
    if (remove) {
      void deleteAnnotationById(remove.getAttribute('data-annotation-delete'));
      return;
    }
    const statusButton = target.closest('[data-annotation-status]');
    if (statusButton) {
      void changeStatus(statusButton.getAttribute('data-annotation-target'), statusButton.getAttribute('data-annotation-status'));
      return;
    }
    const select = target.closest('[data-annotation-select]');
    if (select) selectAnnotation(select.getAttribute('data-annotation-select'));
  }

  function handleListKeydown(event) {
    if (!event || (event.key !== 'Enter' && event.key !== ' ')) return;
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    const select = target.closest('[data-annotation-select]');
    if (!select) return;
    event.preventDefault?.();
    selectAnnotation(select.getAttribute('data-annotation-select'));
  }

  function init() {
    applyLabels();
    if (elements.memo) elements.memo.addEventListener('keydown', handleMemoKeydown);
    if (elements.confirmButton) {
      elements.confirmButton.addEventListener('click', () => {
        if (noteMode === 'draft') void confirmDraft();
        else if (noteMode === 'saved') void saveSavedMemo();
      });
    }
    if (elements.cancelButton) {
      elements.cancelButton.addEventListener('click', () => {
        if (noteMode === 'draft') cancelDraft();
        else if (noteMode === 'saved') { closeNote(); renderList(); }
      });
    }
    if (elements.openCopyButton) {
      elements.openCopyButton.addEventListener('click', () => void copyOpen());
    }
    if (elements.rangeStartButton) {
      elements.rangeStartButton.addEventListener('click', () => setRangeStart());
    }
    if (elements.rangeEndButton) {
      elements.rangeEndButton.addEventListener('click', () => { completeRangeAtCurrent(); });
    }
    if (elements.list) {
      elements.list.addEventListener('click', handleListClick);
      elements.list.addEventListener('keydown', handleListKeydown);
    }
    updateRangeUi();
    renderHint();
    renderList();
  }

  function onTimeUpdate(outputTime) {
    if (outputMode) return;
    if (lastMarksTime === null || Math.abs(lastMarksTime - outputTime) >= 0.25) {
      renderMarks();
    }
  }

  function getState() {
    return {
      tool,
      draft,
      noteMode,
      noteAnnotationId,
      selectedId,
      annotations,
      rangeStartFrame,
      busy,
    };
  }

  function getRenderItems() {
    return annotationRenderItems({
      annotations,
      draft,
      segments: getSegments(),
      outputTime: getOutputTime(),
      selectedId,
    });
  }

  return {
    init,
    loadAnnotations,
    refreshAnnotations,
    setToolMode,
    beginPenDraft,
    beginPinDraft,
    beginRangeDraft,
    setRangeStart,
    completeRangeAtCurrent,
    cancelDraft,
    confirmDraft,
    saveSavedMemo,
    changeStatus,
    deleteAnnotationById,
    selectAnnotation,
    copyPrompt,
    copyOpen,
    handleMemoKeydown,
    handleKeydown,
    onTimeUpdate,
    renderMarks,
    renderList,
    getState,
    getRenderItems,
    applyLabels,
  };
}
