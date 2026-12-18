import fs from 'node:fs';
import {
  resolvePreviewItemWrite,
  resolvePreviewItemWriteBatch,
} from '../../edit-store/lib/edit-v2-item-write.js';
import { serializeEdit } from '../../edit-store/lib/canonical.js';
import { readInternalEdit } from '../../edit-store/lib/index.js';
import { replaceFragmentReference } from '../../overlay-runtime/src/fragment-source-write.mjs';
import { resolveElementAddresses, scanHtmlParts } from '../../overlay-runtime/src/parts.mjs';
import { resolveDeclaredProjectInput } from '../../render-cut/src/render-inputs.mjs';
import { prepareOverlayFragmentWrite } from './fragment-write.mjs';

const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const stringifyEdit = (value) => `${JSON.stringify(value, undefined, 2)}\n`;

function failure(message, status = 422) {
  const error = new Error(message);
  error.status = status;
  return error;
}

const PATCH_KEYS = {
  overlay: new Set(['transform', 'vars', 'varsAt', 'html', 'text', 'params', 'xyKeyframes', 'element', 'duplicate']),
  layer: new Set(['transform', 'crop', 'perspective', 'xyKeyframes']),
  cut: new Set(['transform', 'crop', 'xyKeyframes']),
};

const ELEMENT_STYLE_KEYS = new Set([
  'translate', 'rotate', 'width', 'height', 'box-sizing',
  'min-width', 'min-height', 'max-width', 'max-height',
  'flex', 'display',
]);
const NUMBER_PX = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)px$/u;
const NUMBER_DEG = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)deg$/u;
const TRANSLATE = /^\s*[+-]?(?:\d+(?:\.\d+)?|\.\d+)px\s+[+-]?(?:\d+(?:\.\d+)?|\.\d+)px\s*$/u;

function assertElementStyleAllowed(element) {
  if (!isRecord(element) || !isRecord(element.style) || Object.keys(element.style).length === 0) {
    throw failure('内部要素の style が不正です');
  }
  for (const [name, value] of Object.entries(element.style)) {
    if (!ELEMENT_STYLE_KEYS.has(name)) {
      throw failure(`内部要素の style は許可された項目だけ指定できます: ${name}`);
    }
    if (value === null || value === '') continue;
    const valid = typeof value === 'string' && (
      (name === 'translate' && TRANSLATE.test(value))
      || (name === 'rotate' && NUMBER_DEG.test(value))
      || (['width', 'height'].includes(name) && NUMBER_PX.test(value) && Number.parseFloat(value) >= 4)
      || (['min-width', 'min-height'].includes(name) && value === '0px')
      || (['max-width', 'max-height'].includes(name) && value === 'none')
      || (name === 'display' && value === 'inline-block')
      || (name === 'box-sizing' && value === 'border-box')
      || (name === 'flex' && value === '0 0 auto')
    );
    if (!valid) throw failure(`内部要素の style の値が不正です: ${name}`);
  }
}

function validateDuplicateTransform(transform) {
  if (!isRecord(transform) || Object.keys(transform).length === 0) {
    throw failure('複製には transform が必要です');
  }
  for (const [key, value] of Object.entries(transform)) {
    if (!['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotate'].includes(key) || !Number.isFinite(value)) {
      throw failure(`複製の transform が不正です: ${key}`);
    }
  }
}

/** 単一の対象指定書き込みリクエストを正規化する。 */
export function normalizeItemWriteCommand(raw, { batch = false } = {}) {
  if (!isRecord(raw)) throw failure('書き込みリクエストが不正です', 400);
  const kind = raw.kind ?? (raw.layerId !== undefined ? 'layer' : 'overlay');
  if (!['overlay', 'layer', 'cut'].includes(kind)) throw failure('対象の種類が不正です', 400);
  if (raw.delete !== undefined && typeof raw.delete !== 'boolean') {
    throw failure('delete は真偽値である必要があります', 400);
  }
  const itemId = raw.itemId ?? raw.overlayId ?? raw.layerId ?? raw.id;
  if (itemId !== undefined && typeof itemId !== 'string') {
    throw failure('対象 ID は文字列である必要があります', 400);
  }
  if (typeof itemId === 'string' && !itemId) throw failure('対象 ID が必要です', 400);
  if (raw.legacyIndex !== undefined && (!Number.isInteger(raw.legacyIndex) || raw.legacyIndex < 0)) {
    throw failure('カットの位置が不正です', 400);
  }
  if (kind === 'cut') {
    if (!itemId && raw.legacyIndex === undefined) throw failure('対象 ID が必要です', 400);
  } else if (!itemId) {
    throw failure('対象 ID が必要です', 400);
  }
  if (raw.playheadSeconds !== undefined && !Number.isFinite(raw.playheadSeconds)) {
    throw failure('再生位置が不正です', 400);
  }
  const base = {
    kind,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(raw.legacyIndex !== undefined ? { legacyIndex: raw.legacyIndex } : {}),
    ...(raw.playheadSeconds !== undefined ? { playheadSeconds: raw.playheadSeconds } : {}),
  };
  const patchDelete = isRecord(raw.patch)
    && raw.patch.delete === true
    && Object.keys(raw.patch).every((key) => key === 'delete');
  if (raw.delete === true || patchDelete) {
    if (raw.delete === true && raw.patch !== undefined) throw failure('削除と変更内容は同時に指定できません', 400);
    if (batch) throw failure('一括では削除できません');
    if (kind === 'cut') throw failure('カットの削除は対応していません');
    return { ...base, delete: true, patch: {} };
  }
  if (!isRecord(raw.patch)) throw failure('変更内容が必要です', 400);
  const patch = { ...raw.patch };
  const keys = Object.keys(patch);
  if (keys.length === 0) throw failure('変更内容が空です', 400);
  for (const key of keys) {
    if (!PATCH_KEYS[kind].has(key)) throw failure(`この対象では変更できない項目です: ${key}`);
  }
  // 内部要素の書き戻しは単独の操作。transform: null（位置リセット）などを併記すると、
  // 正規化で取り除かれた項目が後段の排他検査をすり抜け、部品全体の transform まで消していた。
  if ('element' in patch && keys.length > 1) {
    const extra = keys.filter((key) => key !== 'element');
    throw failure(`内部要素の変更はほかの項目と同時に指定できません: ${extra.join(', ')}`, 400);
  }
  if (patch.duplicate !== undefined && typeof patch.duplicate !== 'boolean') {
    throw failure('duplicate は真偽値である必要があります', 400);
  }
  if ('vars' in patch && !isRecord(patch.vars)) throw failure('vars の指定が不正です');
  if ('varsAt' in patch && !isRecord(patch.varsAt)) throw failure('varsAt の指定が不正です');
  if ('params' in patch && !isRecord(patch.params)) throw failure('params の指定が不正です');
  if ('text' in patch && typeof patch.text !== 'string') throw failure('text は文字列である必要があります');
  if ('html' in patch && typeof patch.html !== 'string') throw failure('html は文字列である必要があります');
  if ('xyKeyframes' in patch && !Array.isArray(patch.xyKeyframes)) {
    throw failure('xyKeyframes は配列である必要があります');
  }
  if ('crop' in patch && !isRecord(patch.crop)) throw failure('crop の指定が不正です');
  if ('perspective' in patch && patch.perspective !== null && !isRecord(patch.perspective)) {
    throw failure('perspective の指定が不正です');
  }
  if (patch.duplicate === true) {
    if (batch) throw failure('一括では複製できません');
    if (kind === 'cut') throw failure('この対象は複製できません');
    const extra = Object.keys(patch).filter((key) => key !== 'duplicate' && key !== 'transform');
    if (extra.length > 0) {
      throw failure(`複製では transform 以外の変更を同時に指定できません: ${extra.join(', ')}`);
    }
    validateDuplicateTransform(patch.transform);
  }
  if (patch.transform !== undefined && patch.transform !== null && !isRecord(patch.transform)) {
    throw failure('transform の指定が不正です');
  }
  return { ...base, patch };
}

export function normalizeItemWriteBatchRequest(raw) {
  const writes = Array.isArray(raw) ? raw : isRecord(raw) ? raw.writes : undefined;
  if (!Array.isArray(writes) || writes.length === 0) throw failure('書き込みバッチが空です', 400);
  if (writes.length > 1000) throw failure('書き込みバッチが多すぎます', 400);
  return writes.map((write) => normalizeItemWriteCommand(write, { batch: true }));
}

function visualItemLists(doc) {
  const lists = [];
  if (doc?.version === 2) {
    const collect = (items) => {
      if (!Array.isArray(items)) return;
      lists.push(items);
      for (const item of items) {
        if (Array.isArray(item?.items)) collect(item.items);
        if (Array.isArray(item?.children)) collect(item.children);
      }
    };
    for (const track of Array.isArray(doc.tracks) ? doc.tracks : []) {
      if (track?.lane === 'visual' && Array.isArray(track.items)) collect(track.items);
    }
  } else if (isRecord(doc)) {
    for (const key of ['overlays', 'layers', 'cuts']) {
      if (Array.isArray(doc[key])) lists.push(doc[key]);
    }
  }
  return lists;
}

function findItemEntry(doc, itemId) {
  if (typeof itemId !== 'string' || !itemId) return undefined;
  for (const list of visualItemLists(doc)) {
    const index = list.findIndex((item) => item?.id != null && String(item.id) === itemId);
    if (index >= 0) return { item: list[index], list, index };
  }
  return undefined;
}

const OVERLAY_SOURCE_KINDS = new Set(['html', 'shape', 'group']);

// The selectable tree intentionally omits items with no rendered representation.
export function previewLockTree(doc) {
  const tree = [];
  const visit = (items, parentId) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (item?.id == null) continue;
      const id = String(item.id);
      tree.push({ id, parentId, label: item.name ?? id });
      visit(item.items, id);
      visit(item.children, id);
    }
  };
  for (const track of Array.isArray(doc?.tracks) ? doc.tracks : []) {
    if (track?.lane === 'visual') visit(track.items, null);
  }
  return tree;
}

function hasLockedItem(items) {
  return Array.isArray(items) && items.some(item => item?.locked === true
    || hasLockedItem(item?.items) || hasLockedItem(item?.children));
}

/**
 * 対象（またはそれを含むグループ・部品袋）が edit.json で locked なら、変更・削除を拒否する。
 * 画面は「選べるが変えられない」を守るが、ここでも止める（画面の検査だけに頼らない）。
 * ロックを外す書き込み口はこの API に無い（PATCH_KEYS に locked は無い）。
 */
function isLockedInDocument(doc, itemId, includeChildren = true) {
  if (typeof itemId !== 'string' || !itemId) return false;
  const visit = (items, ancestorLocked) => {
    if (!Array.isArray(items)) return undefined;
    for (const item of items) {
      if (!isRecord(item)) continue;
      const locked = ancestorLocked || item.locked === true;
      if (item.id != null && String(item.id) === itemId) {
        return locked || (includeChildren && (hasLockedItem(item.items) || hasLockedItem(item.children)));
      }
      const nested = visit(item.items, locked) ?? visit(item.children, locked);
      if (nested !== undefined) return nested;
    }
    return undefined;
  };
  if (doc?.version === 2) {
    for (const track of Array.isArray(doc.tracks) ? doc.tracks : []) {
      if (track?.lane !== 'visual') continue;
      const found = visit(track.items, track.locked === true);
      if (found !== undefined) return found;
    }
    // 部品袋の分離前の子（"bag#part"）は袋のロックに従う
    if (itemId.includes('#')) return isLockedInDocument(doc, itemId.slice(0, itemId.lastIndexOf('#')), false);
    return false;
  }
  if (isRecord(doc)) {
    for (const key of ['overlays', 'layers']) {
      const found = visit(doc[key], false);
      if (found !== undefined) return found;
    }
  }
  return false;
}

export function assertNotLocked(doc, itemId) {
  if (isLockedInDocument(doc, itemId)) {
    throw failure(`ロック中のため変更できません: ${itemId}`);
  }
}

function internalCollectionOf(editText, itemId) {
  let internal;
  try {
    internal = readInternalEdit(editText);
  } catch {
    return undefined;
  }
  const visit = (items) => {
    for (const item of items ?? []) {
      if (item?.id != null && String(item.id) === itemId) return item.legacy?.collection;
      const nested = visit(item?.children);
      if (nested !== undefined) return nested;
    }
    return undefined;
  };
  for (const track of internal?.tracks ?? []) {
    const found = visit(track?.items);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * 正本のアイテムの種類を、リクエストに指定された種類と照合する。
 */
function assertItemKind(editText, doc, kind, itemId, entry) {
  const item = entry.item;
  let matches;
  if (doc?.version === 2) {
    const sourceKind = item?.source?.kind;
    if (kind === 'overlay') {
      matches = OVERLAY_SOURCE_KINDS.has(sourceKind);
    } else {
      matches = sourceKind === 'media'
        && internalCollectionOf(editText, itemId) === (kind === 'layer' ? 'layers' : 'cuts');
    }
  } else {
    const key = kind === 'overlay' ? 'overlays' : kind === 'layer' ? 'layers' : 'cuts';
    matches = entry.list === doc?.[key];
  }
  if (!matches) {
    const label = kind === 'overlay' ? '動く部品' : kind === 'layer' ? '追加映像' : kind;
    throw failure(`指定した種類（${label}）のアイテムではありません: ${itemId}`);
  }
}

function removeItem(doc, kind, itemId, editText) {
  const entry = findItemEntry(doc, itemId);
  if (entry) {
    assertItemKind(editText, doc, kind, itemId, entry);
    assertNotLocked(doc, itemId);
    entry.list.splice(entry.index, 1);
    return true;
  }
  if (doc?.version === 2 && kind === 'overlay' && typeof itemId === 'string' && itemId.includes('#')) {
    const separator = itemId.lastIndexOf('#');
    const baseId = itemId.slice(0, separator);
    const part = itemId.slice(separator + 1);
    const base = findItemEntry(doc, baseId)?.item;
    if (base?.source?.kind === 'html' && !base.source.part && part) {
      assertNotLocked(doc, baseId);
      const exclude = new Set(Array.isArray(base.source.exclude) ? base.source.exclude : []);
      exclude.add(part);
      base.source.exclude = [...exclude];
      return true;
    }
  }
  return false;
}

function duplicateItemSource(editText, kind, itemId, transform) {
  const doc = JSON.parse(editText);
  const entry = findItemEntry(doc, itemId);
  if (entry) assertItemKind(editText, doc, kind, itemId, entry);
  const lists = [];
  if (doc?.version === 2 && Array.isArray(doc.tracks)) {
    const collect = (items, trackIndex) => {
      lists.push({ items, trackIndex });
      for (const item of items) {
        if (Array.isArray(item?.items)) collect(item.items, trackIndex);
        if (Array.isArray(item?.children)) collect(item.children, trackIndex);
      }
    };
    for (const [trackIndex, track] of doc.tracks.entries()) {
      if (track?.lane === 'visual' && Array.isArray(track.items)) collect(track.items, trackIndex);
    }
  } else if (isRecord(doc)) {
    for (const key of ['overlays', 'layers']) {
      if (Array.isArray(doc[key])) lists.push({ items: doc[key] });
    }
  }
  const ids = new Set(lists.flatMap(({ items }) => items.map((item) => item?.id)).filter((id) => id != null));
  for (const { items, trackIndex } of lists) {
    const index = items.findIndex((item) => item?.id != null && String(item.id) === itemId);
    if (index < 0) continue;
    const duplicate = structuredClone(items[index]);
    const freshIds = (item) => {
      let serial = 1;
      let id = `${item.id}-copy-${serial}`;
      while (ids.has(id)) id = `${item.id}-copy-${++serial}`;
      ids.add(id);
      item.id = id;
      for (const key of ['items', 'children']) {
        if (Array.isArray(item[key])) item[key].forEach(freshIds);
      }
    };
    freshIds(duplicate);
    duplicate.locked = false;
    duplicate.transform = { ...(isRecord(duplicate.transform) ? duplicate.transform : {}), ...transform };
    if (trackIndex !== undefined) {
      const trackIds = new Set(doc.tracks.map((track) => track?.id));
      let serial = 1;
      while (trackIds.has(`v${serial}`)) serial++;
      doc.tracks.splice(trackIndex + 1, 0, { id: `v${serial}`, lane: 'visual', items: [duplicate] });
    } else {
      items.splice(index + 1, 0, duplicate);
    }
    return stringifyEdit(doc);
  }
  throw failure(`複製するアイテムが見つかりません: ${itemId}`, 404);
}

function validateElementTarget(projectRoot, editText, itemId, element) {
  const doc = JSON.parse(editText);
  if (doc?.version !== 2) throw failure('内部要素の保存には edit.json version 2 が必要です');
  assertElementStyleAllowed(element);
  if (typeof element.ref !== 'string' || typeof element.tag !== 'string') {
    throw failure('内部要素の指定が不正です');
  }
  const item = findItemEntry(doc, itemId)?.item;
  if (!item || item.source?.kind !== 'html' || item.source.part) {
    throw failure(`内部要素を書き戻せない対象です: ${itemId}`);
  }
  if (typeof item.source.path !== 'string' || !item.source.path) {
    throw failure(`断片の参照先がありません: ${itemId}`);
  }
  let absolute;
  try {
    absolute = resolveDeclaredProjectInput(projectRoot, item.source.path, `element:${itemId}`);
  } catch (error) {
    throw failure(error instanceof Error ? error.message : String(error));
  }
  const html = fs.readFileSync(absolute, 'utf8');
  if (scanHtmlParts(html).length > 0) {
    throw failure('部品の内部要素はまとめて保存できません');
  }
  const found = resolveElementAddresses(html, [element.ref]).found[element.ref];
  if (!found) throw failure(`内部要素の位置を特定できません: ${element.ref}`);
  const opening = html.slice(found.start, found.end);
  const actual = opening.match(/^<\s*([a-zA-Z][a-zA-Z0-9:-]*)/u)?.[1]?.toLowerCase();
  if (actual !== element.tag.toLowerCase()) {
    throw failure(`内部要素の種類が一致しません: ${element.ref}`);
  }
}

function classifyResolverError(error) {
  if (error && typeof error === 'object') {
    if (!Number.isInteger(error.status)) {
      error.status = /見つかりません/u.test(String(error.message ?? '')) ? 404 : 422;
    }
  }
  return error;
}

function resolverCommandFor(command, patch) {
  return {
    kind: command.kind,
    ...(command.itemId !== undefined ? { itemId: command.itemId } : {}),
    ...(command.kind === 'cut' ? { legacyIndex: command.legacyIndex ?? 0 } : {}),
    patch,
    ...(command.playheadSeconds !== undefined ? { playheadSeconds: command.playheadSeconds } : {}),
  };
}

function assertItemPatchAllowed(editText, doc, { kind, itemId, patch }) {
  const entry = findItemEntry(doc, itemId);
  if (entry) assertItemKind(editText, doc, kind, itemId, entry);
  if (doc.version !== 2) {
    const unsupported = ['text', 'element', 'xyKeyframes', 'varsAt'].filter(key => key in patch);
    if (unsupported.length) throw failure(`この変更には edit.json version 2 が必要です: ${unsupported.join(', ')}`);
  }
}

function assertItemPatchUnlocked(doc, { itemId, kind, patch }) {
  if (itemId === undefined) return;
  const keys = Object.keys(patch);
  const textOnly = kind === 'overlay' && keys.length > 0 && keys.every(key => key === 'params' || key === 'text');
  if (!textOnly) assertNotLocked(doc, itemId);
}

export function planPreviewItemWrite({ projectRoot, editText, command, expectedFragmentHash = undefined }) {
  const parsed = JSON.parse(editText);
  if (!isRecord(parsed)) throw failure('edit.json が object ではありません');
  if (command.delete) {
    const doc = JSON.parse(editText);
    if (!removeItem(doc, command.kind, command.itemId, editText)) {
      throw failure(`アイテムが見つかりません: ${command.itemId}`, 404);
    }
    const candidateText = stringifyEdit(doc);
    return { candidateText, changed: candidateText !== editText };
  }
  if (command.patch.duplicate === true) {
    const candidateText = duplicateItemSource(editText, command.kind, command.itemId, command.patch.transform);
    return { candidateText, changed: candidateText !== editText };
  }
  assertItemPatchAllowed(editText, parsed, command);
  assertItemPatchUnlocked(parsed, command);
  const patch = { ...command.patch };
  delete patch.duplicate;
  const transformReset = Object.prototype.hasOwnProperty.call(patch, 'transform') && patch.transform === null;
  if (transformReset) delete patch.transform;
  if (patch.element !== undefined) {
    if (!isRecord(patch.element)) throw failure('内部要素の指定が不正です');
    validateElementTarget(projectRoot, editText, command.itemId, patch.element);
  }
  if (patch.html !== undefined) {
    if (typeof patch.html !== 'string') throw failure('html は文字列である必要があります');
    if (!patch.html.trim()) throw failure('html が必要です', 400);
  }
  let resolved;
  try {
    resolved = resolvePreviewItemWrite(editText, resolverCommandFor(command, patch));
  } catch (error) {
    throw classifyResolverError(error);
  }
  let candidateText = resolved.candidateText;
  if (transformReset) {
    const doc = JSON.parse(candidateText ?? editText);
    const entry = findItemEntry(doc, command.itemId);
    if (!entry) throw failure(`アイテムが見つかりません: ${command.itemId}`, 404);
    delete entry.item.transform;
    candidateText = stringifyEdit(doc);
  }
  let fragment;
  let changedPaths;
  let overlayIds;
  if (patch.html !== undefined) {
    if (typeof resolved.htmlPath !== 'string' || !resolved.htmlPath) {
      throw failure(`HTML 参照先を特定できません: ${command.itemId}`);
    }
    let prepared;
    try {
      prepared = prepareOverlayFragmentWrite({
        projectRoot,
        overlayId: command.itemId,
        htmlPath: resolved.htmlPath,
        html: patch.html,
        expectedHash: expectedFragmentHash,
      });
    } catch (error) {
      throw classifyResolverError(error);
    }
    if (prepared.changed) {
      if (prepared.materialized) {
        const base = candidateText ?? editText;
        candidateText = replaceFragmentReference(
          base,
          command.itemId,
          resolved.htmlPath,
          prepared.materialized.targetPath,
          serializeEdit,
        );
      }
      fragment = prepared;
      changedPaths = [(prepared.materialized?.targetPath ?? resolved.htmlPath).replaceAll('\\', '/')];
      overlayIds = [command.itemId];
    }
  }
  const changed = (candidateText !== undefined && candidateText !== editText)
    || Boolean(fragment?.changed);
  return {
    ...(candidateText !== undefined ? { candidateText } : {}),
    ...(fragment ? { fragment } : {}),
    ...(changedPaths ? { changedPaths } : {}),
    ...(overlayIds ? { overlayIds } : {}),
    changed,
  };
}

export function planPreviewItemWriteBatch({ editText, commands }) {
  const resolverCommands = [];
  const transformResets = [];
  const doc = JSON.parse(editText);
  for (const command of commands) {
    assertItemPatchAllowed(editText, doc, command);
    assertItemPatchUnlocked(doc, command);
    if (command.delete) throw failure('一括では削除できません');
    if (command.patch.duplicate === true) throw failure('一括では複製できません');
    const patch = { ...command.patch };
    if (Object.prototype.hasOwnProperty.call(patch, 'transform') && patch.transform === null) {
      transformResets.push(command.itemId);
      delete patch.transform;
    }
    if ('html' in patch || 'element' in patch) {
      throw failure('バッチでは外部 HTML 本文を書き込めません');
    }
    resolverCommands.push(resolverCommandFor(command, patch));
  }
  let resolved;
  try {
    resolved = resolvePreviewItemWriteBatch(editText, resolverCommands);
  } catch (error) {
    throw classifyResolverError(error);
  }
  let candidateText = resolved.candidateText;
  if (candidateText !== undefined && transformResets.length > 0) {
    const doc = JSON.parse(candidateText);
    for (const itemId of transformResets) {
      const entry = findItemEntry(doc, itemId);
      if (!entry) throw failure(`アイテムが見つかりません: ${itemId}`, 404);
      delete entry.item.transform;
    }
    candidateText = stringifyEdit(doc);
  }
  return {
    ...(candidateText !== undefined ? { candidateText } : {}),
    changed: candidateText !== undefined && candidateText !== editText,
  };
}
