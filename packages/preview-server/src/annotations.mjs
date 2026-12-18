import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

// Web UI のプレビュー注釈（review.json）を扱う。
// レコード形式・採番・ロック・原子的保存は、アプリ版
// apps/shell/extensions/akari-annotations の実装と同じ規則に揃える
// （アプリ ⇄ Web が同じ review.json を相互に読み書きできることが目的）。
export const EMPTY_REVIEW_SOURCE = '{\n  "version": 0,\n  "annotations": [\n  ]\n}\n';

const STATUSES = new Set(['open', 'addressed', 'resolved']);
const PREVIEW_POINT_REGION_SIZE = 0.02;

function annotationError(message, status = 422) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function isInsideRoot(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

async function resolveProjectRoot(projectRoot) {
  if (typeof projectRoot !== 'string' || !projectRoot.trim()) {
    throw annotationError('プロジェクトが指定されていません', 400);
  }
  let root;
  try {
    root = await fs.realpath(projectRoot);
  } catch {
    throw annotationError('プロジェクトが見つかりません', 404);
  }
  const stat = await fs.stat(root);
  if (!stat.isDirectory()) throw annotationError('プロジェクトが見つかりません', 404);
  return root;
}

/**
 * review.json の読み書き先を決める。プロジェクト外を指すリンクは読み書きとも拒否する。
 * プロジェクト内を指すリンクは、書き込み時はリンク先の実体へ原子的に書く。
 */
export async function resolveReviewLocation(projectRoot, { forWrite = false } = {}) {
  const root = await resolveProjectRoot(projectRoot);
  const reviewPath = path.join(root, 'review.json');
  let stat;
  try {
    stat = await fs.lstat(reviewPath);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { root, reviewPath, targetPath: reviewPath, exists: false, symlink: false };
    }
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const rawTarget = await fs.readlink(reviewPath);
    const lexicalTarget = path.resolve(path.dirname(reviewPath), rawTarget);
    if (!isInsideRoot(root, lexicalTarget)) {
      throw annotationError('review.json がプロジェクト外を指しています', 422);
    }
    let real;
    try {
      real = await fs.realpath(reviewPath);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const parentDir = path.dirname(lexicalTarget);
        const realParent = await fs.realpath(parentDir).catch(() => null);
        if (realParent && realParent !== root && !isInsideRoot(root, realParent)) {
          throw annotationError('review.json がプロジェクト外を指しています', 422);
        }
        throw annotationError('review.json のリンク先がありません', 422);
      }
      throw error;
    }
    if (!isInsideRoot(root, real)) {
      throw annotationError('review.json がプロジェクト外を指しています', 422);
    }
    const realStat = await fs.stat(real);
    if (!realStat.isFile()) throw annotationError('review.json が通常のファイルではありません', 422);
    return { root, reviewPath, targetPath: forWrite ? real : reviewPath, exists: true, symlink: true };
  }
  if (!stat.isFile()) throw annotationError('review.json が通常のファイルではありません', 422);
  return { root, reviewPath, targetPath: reviewPath, exists: true, symlink: false };
}

export function parseReviewDocument(source) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw annotationError(`review.json を JSON として読めません: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.annotations)) {
    throw annotationError('review.json に annotations 配列がありません');
  }
  if (Number.isInteger(parsed.version) && parsed.version > 0) {
    throw annotationError(`review.json の version ${parsed.version} は新しい形式です。アプリ / スキルを更新してください`);
  }
  return parsed;
}

export function previewPointRegion(point) {
  const size = PREVIEW_POINT_REGION_SIZE;
  return {
    box: [
      Math.min(1 - size, Math.max(0, point[0] - size / 2)),
      Math.min(1 - size, Math.max(0, point[1] - size / 2)),
      size,
      size
    ]
  };
}

function normalizeOptionalString(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function normalizePreviewStroke(stroke) {
  if (!stroke || typeof stroke !== 'object' || Array.isArray(stroke)) return undefined;
  if (stroke.tool !== 'pen' || stroke.space !== 'content-rect') return undefined;
  if (typeof stroke.sessionRef !== 'undefined'
    && (typeof stroke.sessionRef !== 'string' || !stroke.sessionRef.trim())) return undefined;
  const frame = stroke.frame;
  if (!frame || typeof frame !== 'object' || typeof frame.sourceT !== 'number'
    || !Number.isFinite(frame.sourceT) || frame.sourceT < 0) return undefined;
  if (frame.cutIndex !== null
    && (typeof frame.cutIndex !== 'number' || !Number.isInteger(frame.cutIndex) || frame.cutIndex < 0)) return undefined;
  const points = stroke.points;
  if (!Array.isArray(points) || points.length < 2) return undefined;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (!Array.isArray(point) || point.length !== 2
      || typeof point[0] !== 'number' || !Number.isFinite(point[0]) || point[0] < 0 || point[0] > 1
      || typeof point[1] !== 'number' || !Number.isFinite(point[1]) || point[1] < 0 || point[1] > 1) {
      return undefined;
    }
  }
  return {
    tool: 'pen',
    space: 'content-rect',
    frame: { sourceT: frame.sourceT, cutIndex: frame.cutIndex },
    points: points.map(point => [point[0], point[1]]),
    ...(stroke.sessionRef != null ? { sessionRef: stroke.sessionRef } : {})
  };
}

function normalizePreviewStrokes(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw annotationError('Invalid preview annotation');
  const strokes = value.map(normalizePreviewStroke);
  if (strokes.some(stroke => !stroke)) throw annotationError('Invalid preview annotation');
  return strokes.length > 0 ? strokes : null;
}

export function validatePreviewAnnotationRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || !Number.isFinite(request.sourceT) || request.sourceT < 0
    || typeof request.text !== 'string'
    || (request.src != null && typeof request.src !== 'string')
    || (request.target != null && typeof request.target !== 'string')
    || (request.sourceRange != null && (!Array.isArray(request.sourceRange)
      || request.sourceRange.length !== 2
      || typeof request.sourceRange[0] !== 'number' || !Number.isFinite(request.sourceRange[0])
      || typeof request.sourceRange[1] !== 'number' || !Number.isFinite(request.sourceRange[1])
      || request.sourceRange[0] < 0 || request.sourceRange[0] >= request.sourceRange[1]))
    || (request.point != null && (!Array.isArray(request.point) || request.point.length !== 2
      || typeof request.point[0] !== 'number' || !Number.isFinite(request.point[0])
      || request.point[0] < 0 || request.point[0] > 1
      || typeof request.point[1] !== 'number' || !Number.isFinite(request.point[1])
      || request.point[1] < 0 || request.point[1] > 1))) {
    throw annotationError('Invalid preview annotation', 400);
  }
  const strokes = normalizePreviewStrokes(request.strokes);
  if (!request.text.trim() && !strokes?.length) throw annotationError('Invalid preview annotation', 400);
  const sourceRange = request.sourceRange != null ? [request.sourceRange[0], request.sourceRange[1]] : null;
  return {
    src: normalizeOptionalString(request.src),
    sourceT: request.sourceT,
    sourceRange,
    timelineT: null,
    target: request.target ?? null,
    targetKind: sourceRange ? 'range' : strokes?.length || request.point ? 'region' : 'instant',
    region: request.point ? previewPointRegion(request.point) : null,
    strokes,
    refs: null,
    insertPosition: null,
    intent: null,
    text: request.text,
    input: 'typed',
    audio: null,
    transcript: null,
    session: null,
    poses: null,
    status: 'open',
    response: null
  };
}

export function serializeAnnotationLine(annotation) {
  const range = annotation.sourceRange === null
    ? 'null'
    : `[${annotation.sourceRange[0]},${annotation.sourceRange[1]}]`;
  const response = annotation.response === null ? 'null' : JSON.stringify(annotation.response);
  return `{"id":${JSON.stringify(annotation.id)},"createdAt":${JSON.stringify(annotation.createdAt)},` +
    `"src":${annotation.src === null ? 'null' : JSON.stringify(annotation.src)},` +
    `"sourceT":${JSON.stringify(annotation.sourceT)},"sourceRange":${range},` +
    '"timelineT":null,' +
    `"target":${annotation.target === null ? 'null' : JSON.stringify(annotation.target)},` +
    `"targetKind":${annotation.targetKind === null ? 'null' : JSON.stringify(annotation.targetKind)},` +
    `"region":${annotation.region === null ? 'null' : JSON.stringify(annotation.region)},` +
    `"strokes":${annotation.strokes === null ? 'null' : JSON.stringify(annotation.strokes)},` +
    `"refs":${annotation.refs === null ? 'null' : JSON.stringify(annotation.refs)},` +
    `"insertPosition":${annotation.insertPosition === null ? 'null' : JSON.stringify(annotation.insertPosition)},` +
    `"intent":${annotation.intent === null ? 'null' : JSON.stringify(annotation.intent)},` +
    `"text":${JSON.stringify(annotation.text)},"input":${JSON.stringify(annotation.input)},` +
    `"audio":${annotation.audio === null ? 'null' : JSON.stringify(annotation.audio)},` +
    `"transcript":${annotation.transcript === null ? 'null' : JSON.stringify(annotation.transcript)},` +
    `"session":${annotation.session === null ? 'null' : JSON.stringify(annotation.session)},` +
    `"poses":null,"status":${JSON.stringify(annotation.status)},"response":${response}}`;
}

/**
 * 注釈 1 件を annotations 配列の末尾へ足す。配列の位置は構文上で特定し、
 * ほかのトップレベルのフィールド（拡張フィールドの配列・オブジェクト）はバイト列ごと保つ。
 * 書式（1 注釈 1 行・先頭カンマ）はアプリ版と同じ。
 */
export function appendAnnotationLine(source, annotation) {
  const located = findTopLevelPropertyValueSpan(source, 'annotations');
  if (!located || source[located.start] !== '[') {
    throw annotationError('review.json の annotations 配列の閉じ括弧を確認できません');
  }
  const arrayStart = located.start;
  const closingIndex = located.end - 1;
  const beforeBracket = source.slice(0, closingIndex);
  const closing = /\n([ \t]*)$/.exec(beforeBracket);
  if (closing) {
    const indent = closing[1];
    const itemIndent = `${indent}  `;
    const beforeClosing = source.slice(0, closing.index);
    const isEmpty = beforeClosing.length === arrayStart + 1 || /^\[\s*$/.test(source.slice(arrayStart, closing.index));
    const line = isEmpty
      ? `${itemIndent}${serializeAnnotationLine(annotation)}`
      : `${itemIndent}, ${serializeAnnotationLine(annotation)}`;
    return `${beforeClosing}\n${line}\n${indent}${source.slice(closingIndex)}`;
  }
  if (/^[ \t]*$/.test(source.slice(arrayStart + 1, closingIndex))) {
    const leadingWs = /[ \t]*$/.exec(source.slice(0, located.keyStart))?.[0] || '  ';
    const itemIndent = `${leadingWs}  `;
    return `${source.slice(0, arrayStart + 1)}\n${itemIndent}${serializeAnnotationLine(annotation)}\n${leadingWs}${source.slice(closingIndex)}`;
  }
  throw annotationError('review.json の annotations 配列の閉じ括弧を確認できません');
}

function skipJsonString(text, quoteIndex) {
  for (let i = quoteIndex + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\\') { i += 1; continue; }
    if (ch === '"') return i;
  }
  throw annotationError('review.json の文字列リテラルが閉じていません');
}

function skipJsonValue(text, startIndex) {
  let i = startIndex;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  if (i >= text.length) throw annotationError('review.json の値が見つかりません');
  const first = text[i];
  if (first === '"') return { start: i, end: skipJsonString(text, i) + 1 };
  if (first === '{' || first === '[') {
    let depth = 0;
    for (let cursor = i; cursor < text.length; cursor += 1) {
      const ch = text[cursor];
      if (ch === '"') { cursor = skipJsonString(text, cursor); continue; }
      if (ch === '{' || ch === '[') depth += 1;
      else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) return { start: i, end: cursor + 1 };
      }
    }
    throw annotationError('review.json の括弧を確認できません');
  }
  let end = i;
  while (end < text.length && !/[\s,}\]]/.test(text[end])) end += 1;
  return { start: i, end };
}

function findTopLevelPropertyValueSpan(objectText, propName) {
  let i = 0;
  while (i < objectText.length && /\s/.test(objectText[i])) i += 1;
  if (objectText[i] !== '{') throw annotationError('review.json のオブジェクトを確認できません');
  i += 1;
  while (i < objectText.length) {
    while (i < objectText.length && /[\s,]/.test(objectText[i])) i += 1;
    if (i >= objectText.length || objectText[i] === '}') return null;
    if (objectText[i] !== '"') throw annotationError('review.json のプロパティ名を確認できません');
    const keyStartIndex = i;
    const keyEnd = skipJsonString(objectText, i);
    const key = JSON.parse(objectText.slice(i, keyEnd + 1));
    i = keyEnd + 1;
    while (i < objectText.length && /\s/.test(objectText[i])) i += 1;
    if (objectText[i] !== ':') throw annotationError('review.json のコロンを確認できません');
    const span = skipJsonValue(objectText, i + 1);
    if (key === propName) return { ...span, keyStart: keyStartIndex };
    i = span.end;
  }
  return null;
}

function locateAnnotationObjectSpan(source, annotationId) {
  const rootSpan = findTopLevelPropertyValueSpan(source, 'annotations');
  if (!rootSpan || source[rootSpan.start] !== '[') {
    throw annotationError('review.json に annotations 配列がありません');
  }
  const matches = [];
  let i = rootSpan.start + 1;
  const limit = rootSpan.end - 1;
  while (i < limit) {
    while (i < limit && /[\s,]/.test(source[i])) i += 1;
    if (i >= limit) break;
    const elemSpan = skipJsonValue(source, i);
    const raw = source.slice(elemSpan.start, elemSpan.end);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw annotationError('review.json の注釈要素を JSON として読めません');
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.id === annotationId) {
      matches.push({ start: elemSpan.start, end: elemSpan.end - 1, value: parsed });
    }
    i = elemSpan.end;
  }
  if (matches.length > 1) {
    throw annotationError(`review.json に同じ id の注釈が複数あります: ${annotationId}`);
  }
  if (matches.length === 0) {
    throw annotationError(`注釈が見つかりません: ${annotationId}`, 404);
  }
  return matches[0];
}

export function removeAnnotationLine(source, annotationId) {
  const { start, end, value: removed } = locateAnnotationObjectSpan(source, annotationId);
  const review = JSON.parse(source);
  if (Array.isArray(review.annotations) && review.annotations.length === 1) {
    // version と annotations だけの文書はアプリ版と同じ固定の空文書にする。
    // 拡張フィールドがあれば文書全体を置き換えず、annotations 配列の中身だけを空にする。
    const extraKeys = Object.keys(review).filter(key => key !== 'version' && key !== 'annotations');
    if (extraKeys.length === 0) return { source: EMPTY_REVIEW_SOURCE, removed };
    const located = findTopLevelPropertyValueSpan(source, 'annotations');
    const closingIndex = located.end - 1;
    const closingIndent = /\n([ \t]*)$/.exec(source.slice(0, closingIndex))?.[1];
    const emptied = closingIndent === undefined
      ? `${source.slice(0, located.start + 1)}${source.slice(closingIndex)}`
      : `${source.slice(0, located.start + 1)}\n${closingIndent}${source.slice(closingIndex)}`;
    return { source: emptied, removed };
  }
  const before = source.slice(0, start);
  const precedingDelimiter = /(?:\r?\n[ \t]*)?,\s*$/.exec(before);
  if (precedingDelimiter) {
    return { source: before.slice(0, precedingDelimiter.index) + source.slice(end + 1), removed };
  }
  const after = source.slice(end + 1).replace(/^\s*,\s*/, '');
  return { source: before + after, removed };
}

export function updateAnnotationFields(source, annotationId, { text, status }) {
  const { start, end } = locateAnnotationObjectSpan(source, annotationId);
  let objectText = source.slice(start, end + 1);
  if (text !== undefined) {
    const span = findTopLevelPropertyValueSpan(objectText, 'text');
    if (!span) throw annotationError(`注釈に text がありません: ${annotationId}`);
    objectText = `${objectText.slice(0, span.start)}${JSON.stringify(text)}${objectText.slice(span.end)}`;
  }
  if (status !== undefined) {
    const span = findTopLevelPropertyValueSpan(objectText, 'status');
    if (!span) throw annotationError(`注釈に status がありません: ${annotationId}`);
    objectText = `${objectText.slice(0, span.start)}${JSON.stringify(status)}${objectText.slice(span.end)}`;
  }
  try {
    JSON.parse(objectText);
  } catch {
    throw annotationError(`注釈の更新結果が JSON として読めません: ${annotationId}`);
  }
  return source.slice(0, start) + objectText + source.slice(end + 1);
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * 保存前に結果の文書を読み直し、変えたのが annotations 配列（の期待どおりの要素）だけであることと、
 * 注釈の形（id・状態・本文）を確かめる。崩れた候補は書かない。
 */
export function assertReviewRewrite(beforeSource, afterSource, expectedAnnotations, touchedIds = []) {
  const before = JSON.parse(beforeSource);
  let after;
  try {
    after = parseReviewDocument(afterSource);
  } catch (error) {
    throw annotationError(`review.json の更新結果を検証できません: ${error.message}`);
  }
  const rest = value => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'annotations'));
  if (!sameJson(rest(before), rest(after))) {
    throw annotationError('review.json の更新で annotations 以外のフィールドが変わるため保存しませんでした');
  }
  if (!sameJson(after.annotations, expectedAnnotations)) {
    throw annotationError('review.json の更新結果が期待した注釈の並びと一致しないため保存しませんでした');
  }
  for (const id of touchedIds) {
    const matches = after.annotations.filter(annotation => annotation?.id === id);
    if (matches.length !== 1) {
      throw annotationError(`review.json の更新結果で注釈 ${id} を 1 件に特定できません`);
    }
    const [annotation] = matches;
    if (typeof annotation.text !== 'string' || !STATUSES.has(annotation.status)) {
      throw annotationError(`review.json の更新結果の注釈 ${id} の形式が崩れているため保存しませんでした`);
    }
  }
  return after;
}

export function nextAnnotationNumber(annotations) {
  return annotations.reduce((maximum, annotation) => {
    const match = /^a-(\d{4,})$/.exec(annotation?.id);
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0) + 1;
}

export async function maximumRecordedAnnotationNumber(root) {
  let maximum = 0;
  for (const [directory, manifestName] of [
    [path.join(root, 'review', 'sessions'), 'session.json'],
    [path.join(root, 'review', 'canvas'), 'canvas.json']
  ]) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let source;
      try {
        source = await fs.readFile(path.join(directory, entry.name, manifestName), 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      let manifest;
      try {
        manifest = JSON.parse(source);
      } catch (error) {
        throw annotationError(`${manifestName} を JSON として読めません: ${error.message}`);
      }
      if (manifest.compiledAnnotations == null) continue;
      if (!Array.isArray(manifest.compiledAnnotations)) {
        throw annotationError(`${manifestName} の compiledAnnotations が配列ではありません`);
      }
      for (const id of manifest.compiledAnnotations) {
        const match = /^a-(\d{4,})$/.exec(id);
        if (match) maximum = Math.max(maximum, Number(match[1]));
      }
    }
  }
  return maximum;
}

export async function withReviewLock(reviewPath, operation, { waitMs = 30_000 } = {}) {
  const lockPath = `${reviewPath}.lock`;
  await fs.mkdir(path.dirname(reviewPath), { recursive: true });
  const deadline = performance.now() + waitMs;
  while (true) {
    try {
      await fs.mkdir(lockPath);
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    try {
      const lock = await fs.stat(lockPath);
      if (Date.now() - lock.mtimeMs > 60_000) {
        await fs.rmdir(lockPath).catch(() => {});
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw annotationError('review.json は別の処理が書き込み中です', 409);
    await new Promise(resolve => setTimeout(resolve, Math.min(25, remaining)));
  }
  try {
    return await operation();
  } finally {
    await fs.rmdir(lockPath).catch(() => {});
  }
}

export async function writeAtomic(destination, source) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, source);
    await fs.rename(temporary, destination);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function readReviewSource(targetPath, { allowMissing = false } = {}) {
  try {
    return await fs.readFile(targetPath, 'utf8');
  } catch (error) {
    if (allowMissing && error?.code === 'ENOENT') return EMPTY_REVIEW_SOURCE;
    if (error?.code === 'ENOENT') throw annotationError('review.json がありません', 404);
    throw error;
  }
}

export async function listAnnotations({ projectRoot }) {
  const location = await resolveReviewLocation(projectRoot);
  let source;
  try {
    source = await fs.readFile(location.targetPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { annotations: [] };
    throw error;
  }
  const parsed = parseReviewDocument(source);
  return { annotations: parsed.annotations };
}

export async function createAnnotation({ projectRoot, ...request }) {
  const fields = validatePreviewAnnotationRequest(request);
  const outerLocation = await resolveReviewLocation(projectRoot, { forWrite: true });
  return withReviewLock(outerLocation.reviewPath, async () => {
    const location = await resolveReviewLocation(projectRoot, { forWrite: true });
    const source = await readReviewSource(location.targetPath, { allowMissing: true });
    const parsed = parseReviewDocument(source);
    const nextFromReview = nextAnnotationNumber(parsed.annotations);
    const nextFromRecords = (await maximumRecordedAnnotationNumber(location.root)) + 1;
    const id = `a-${String(Math.max(nextFromReview, nextFromRecords)).padStart(4, '0')}`;
    const annotation = {
      id,
      createdAt: new Date().toISOString(),
      ...fields
    };
    const updated = appendAnnotationLine(source, annotation);
    assertReviewRewrite(source, updated, [...parsed.annotations, JSON.parse(serializeAnnotationLine(annotation))], [id]);
    await writeAtomic(location.targetPath, updated);
    return annotation;
  });
}

export async function updateAnnotation({ projectRoot, id, text, status }) {
  if (typeof id !== 'string' || !id.trim()) throw annotationError('注釈 ID が指定されていません', 400);
  if (text === undefined && status === undefined) throw annotationError('更新する内容がありません', 400);
  if (text !== undefined && typeof text !== 'string') throw annotationError('注釈の本文が文字列ではありません', 400);
  if (status !== undefined && !STATUSES.has(status)) throw annotationError('注釈の状態が不正です', 400);
  const outerLocation = await resolveReviewLocation(projectRoot, { forWrite: true });
  return withReviewLock(outerLocation.reviewPath, async () => {
    const location = await resolveReviewLocation(projectRoot, { forWrite: true });
    const source = await readReviewSource(location.targetPath);
    const parsed = parseReviewDocument(source);
    const current = parsed.annotations.find(annotation => annotation && typeof annotation === 'object'
      && annotation.id === id);
    if (!current) throw annotationError(`注釈が見つかりません: ${id}`, 404);
    if (text !== undefined) {
      const hasStrokes = Array.isArray(current.strokes) && current.strokes.length > 0;
      if (!text.trim() && !hasStrokes) throw annotationError('注釈の本文を入力してください', 400);
    }
    let nextStatus;
    if (status !== undefined && status !== current.status) {
      const allowed = (current.status === 'open' && status === 'addressed')
        || (current.status === 'addressed' && status === 'resolved');
      if (!allowed) {
        throw annotationError(`注釈の状態を ${current.status} から ${status} へ変更できません`, 409);
      }
      nextStatus = status;
    }
    const updatedSource = updateAnnotationFields(source, id, {
      ...(text !== undefined ? { text } : {}),
      ...(nextStatus ? { status: nextStatus } : {})
    });
    const expectedAnnotations = parsed.annotations.map(annotation => (annotation?.id === id
      ? {
        ...annotation,
        ...(text !== undefined ? { text } : {}),
        ...(nextStatus ? { status: nextStatus } : {}),
      }
      : annotation));
    const updatedParsed = assertReviewRewrite(source, updatedSource, expectedAnnotations, [id]);
    const updatedAnnotation = updatedParsed.annotations.find(annotation => annotation?.id === id);
    if (!updatedAnnotation) throw annotationError(`更新した注釈を読み取れません: ${id}`);
    if (updatedSource !== source) await writeAtomic(location.targetPath, updatedSource);
    return { annotation: updatedAnnotation, changed: updatedSource !== source };
  });
}

export async function deleteAnnotation({ projectRoot, id }) {
  if (typeof id !== 'string' || !id.trim()) throw annotationError('注釈 ID が指定されていません', 400);
  const outerLocation = await resolveReviewLocation(projectRoot, { forWrite: true });
  return withReviewLock(outerLocation.reviewPath, async () => {
    const location = await resolveReviewLocation(projectRoot, { forWrite: true });
    const source = await readReviewSource(location.targetPath);
    const parsed = parseReviewDocument(source);
    const current = parsed.annotations.find(annotation => annotation && typeof annotation === 'object'
      && annotation.id === id);
    if (!current) throw annotationError(`注釈が見つかりません: ${id}`, 404);
    const { source: updated, removed } = removeAnnotationLine(source, id);
    if (updated !== EMPTY_REVIEW_SOURCE) {
      assertReviewRewrite(source, updated, parsed.annotations.filter(annotation => annotation?.id !== id));
    }
    await writeAtomic(location.targetPath, updated);
    return { deleted: true, annotation: removed };
  });
}
