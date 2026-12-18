import fs from 'node:fs';
import path from 'node:path';
import { readInternalEdit, toAnchorCaptions } from '../../edit-store/lib/index.js';
import { migrateEditToV2 } from '../../edit-store/lib/migrate/index.js';
import { resolveDeclaredProjectInput } from '../../render-cut/src/render-inputs.mjs';
import { getLanguage, t } from '../../i18n/index.mjs';
import {
  buildPreviewSelectionTree,
  previewElementSelectionFields,
  previewSelectionLockedIds,
} from '../../overlay-runtime/src/selection-data.mjs';

function readFragmentText(projectRoot, reference, label) {
  if (typeof reference !== 'string' || reference.trimStart().startsWith('<')) return reference;
  try {
    const absolute = projectRoot
      ? resolveDeclaredProjectInput(projectRoot, reference, label)
      : reference;
    return fs.readFileSync(absolute, 'utf8');
  } catch {
    return reference;
  }
}

function internalForSelection(raw, editText, { captions, hasCaptions } = {}) {
  const readOptions = {
    hasCaptions: Boolean(hasCaptions || (Array.isArray(raw?.captions) && raw.captions.length > 0)),
    ...(captions !== undefined ? { captions } : {}),
  };
  if (raw?.version === 2) return { doc: raw, internal: readInternalEdit(editText, readOptions) };
  const migrated = migrateEditToV2(raw, { hasCaptions: readOptions.hasCaptions });
  if (!migrated.ok) return { doc: raw, internal: undefined };
  return { doc: migrated.doc, internal: readInternalEdit(migrated.doc, readOptions) };
}

/**
 * Web UI へ渡す選択用データ（アプリ版のプレビュー要約と同じ規則）。
 * 描画用の互換要約とは別に、要素選択の可否・要素別情報・選択用の木・ロック中の ID を返す。
 */
export function buildPreviewSelectionPayload(editText, { projectRoot, captions } = {}) {
  const raw = JSON.parse(editText);
  const hasExternalCaptions = Array.isArray(captions) && captions.length > 0;
  const { doc, internal } = internalForSelection(raw, editText, {
    captions,
    hasCaptions: hasExternalCaptions,
  });
  if (!internal) return { overlays: [], tree: [], lockedIds: previewSelectionLockedIds(doc) };

  const cache = new Map();
  const readHtml = (reference, item) => {
    const key = String(reference ?? '');
    if (!cache.has(key)) {
      cache.set(key, readFragmentText(projectRoot, key, `selection:${String(item?.id ?? key)}`));
    }
    return cache.get(key);
  };
  const tree = buildPreviewSelectionTree(internal, {
    readHtml,
    rawVersion: raw?.version,
    defaultGroupLabel: t('preview.previewWindow.placeholder.defaultCanvasNameEmptyState', {}, getLanguage()),
  });
  const overlays = [];
  const visit = (item) => {
    if (item?.source?.kind === 'html') {
      const fields = previewElementSelectionFields(item.source, readHtml(item.source.html, item));
      if (fields) overlays.push({ id: String(item.id), ...fields });
    }
    for (const child of item?.children ?? []) visit(child);
  };
  for (const track of internal.tracks) {
    for (const item of track.items ?? []) visit(item);
  }
  return { overlays, tree, lockedIds: previewSelectionLockedIds(doc) };
}

export function readPreviewSelection(projectRoot, { editFile, captionsFile } = {}) {
  const editPath = editFile ?? path.join(projectRoot, 'edit.json');
  if (!fs.existsSync(editPath)) {
    const error = new Error(`${path.basename(editPath)} not found`);
    error.code = 'ENOENT';
    throw error;
  }
  const editText = fs.readFileSync(editPath, 'utf8');
  let captions;
  const declaredCaptions = captionsFile ?? path.join(projectRoot, 'captions.json');
  try {
    if (fs.existsSync(declaredCaptions)) {
      const parsed = JSON.parse(fs.readFileSync(declaredCaptions, 'utf8'));
      const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.captions) ? parsed.captions : [];
      captions = toAnchorCaptions(rows);
    }
  } catch {
    captions = undefined;
  }
  return buildPreviewSelectionPayload(editText, { projectRoot, captions });
}

