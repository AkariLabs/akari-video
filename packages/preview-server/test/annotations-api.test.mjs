import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { lintProject } from '../../edit-lint/src/edit-lint.mjs';
import { appendAnnotationsAtomic } from '../../../skills/review-from-recording/bin/core/review-store.mjs';

const serverPath = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const validateReviewPath = fileURLToPath(new URL('../../schemas/bin/validate-review.mjs', import.meta.url));
const appAnnotationStorePath = fileURLToPath(new URL(
  '../../../apps/shell/extensions/akari-annotations/src/common/annotation-store.ts',
  import.meta.url,
));
const editFromReviewList = fileURLToPath(new URL('../../../skills/edit-from-review/bin/list.mjs', import.meta.url));
const editFromReviewRespond = fileURLToPath(new URL('../../../skills/edit-from-review/bin/respond.mjs', import.meta.url));

let appStoreModulePromise;
async function loadAppAnnotationStore() {
  if (!appStoreModulePromise) {
    appStoreModulePromise = (async () => {
      const built = await esbuild.build({
        entryPoints: [appAnnotationStorePath],
        bundle: true,
        format: 'esm',
        platform: 'node',
        write: false,
      });
      const code = built.outputFiles[0].text;
      return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
    })();
  }
  return appStoreModulePromise;
}

const ANNOTATION_KEYS = [
  'id', 'createdAt', 'src', 'sourceT', 'sourceRange', 'timelineT', 'target', 'targetKind',
  'region', 'strokes', 'refs', 'insertPosition', 'intent', 'text', 'input', 'audio',
  'transcript', 'session', 'poses', 'status', 'response',
];
const EMPTY_REVIEW = '{\n  "version": 0,\n  "annotations": [\n  ]\n}\n';

// アプリ版 serializeAnnotationLine と同じ並び・形の固定例を作る（相互運用テストの基準）。
function appAnnotationLine(fields) {
  const {
    id, createdAt, src = null, sourceT, sourceRange = null, target = null, targetKind = null,
    region = null, strokes = null, refs = null, insertPosition = null, intent = null, text,
    input = 'typed', audio = null, transcript = null, session = null, status = 'open', response = null,
  } = fields;
  return `{"id":${JSON.stringify(id)},"createdAt":${JSON.stringify(createdAt)},`
    + `"src":${src === null ? 'null' : JSON.stringify(src)},`
    + `"sourceT":${JSON.stringify(sourceT)},"sourceRange":${sourceRange === null ? 'null' : `[${sourceRange[0]},${sourceRange[1]}]`},`
    + '"timelineT":null,'
    + `"target":${target === null ? 'null' : JSON.stringify(target)},`
    + `"targetKind":${targetKind === null ? 'null' : JSON.stringify(targetKind)},`
    + `"region":${region === null ? 'null' : JSON.stringify(region)},`
    + `"strokes":${strokes === null ? 'null' : JSON.stringify(strokes)},`
    + `"refs":${refs === null ? 'null' : JSON.stringify(refs)},`
    + `"insertPosition":${insertPosition === null ? 'null' : JSON.stringify(insertPosition)},`
    + `"intent":${intent === null ? 'null' : JSON.stringify(intent)},`
    + `"text":${JSON.stringify(text)},"input":${JSON.stringify(input)},`
    + `"audio":${audio === null ? 'null' : JSON.stringify(audio)},`
    + `"transcript":${transcript === null ? 'null' : JSON.stringify(transcript)},`
    + `"session":${session === null ? 'null' : JSON.stringify(session)},`
    + `"poses":null,"status":${JSON.stringify(status)},"response":${response === null ? 'null' : JSON.stringify(response)}}`;
}

function reviewSource(lines = []) {
  if (!lines.length) return EMPTY_REVIEW;
  return `{\n  "version": 0,\n  "annotations": [\n    ${lines.join(',\n    ')}\n  ]\n}\n`;
}

const APP_FIXTURE = [
  appAnnotationLine({
    id: 'a-0001', createdAt: '2026-10-15T00:00:00.000Z', src: 'source-1', sourceT: 3, sourceRange: null,
    targetKind: 'region', region: null,
    strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 3, cutIndex: 1 }, points: [[0.1, 0.2], [0.8, 0.9]] }],
    text: '線の指示',
  }),
  appAnnotationLine({
    id: 'a-0002', createdAt: '2026-10-15T00:01:00.000Z', src: 'source-1', sourceT: 5, sourceRange: [5, 8],
    targetKind: 'range', text: '範囲の指示',
  }),
  appAnnotationLine({
    id: 'a-0003', createdAt: '2026-10-15T00:02:00.000Z', src: null, sourceT: 4, sourceRange: null,
    targetKind: 'region', region: { box: [0.64, 0.39, 0.02, 0.02] }, text: 'ピンの指示',
  }),
];

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

let projectDir;
let serverProcess;
let baseUrl;

async function startServer(port) {
  const child = spawn(process.execPath, [serverPath, projectDir, '--port', String(port), '--no-lint'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 10000);
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes(`:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', chunk => {
      if (/Error|Unhandled/.test(chunk.toString())) process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`server exited early: ${code}`));
    });
  });
  return child;
}

before(async () => {
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-annotations-api-'));
  fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'assets', 'source.mp4'), 'placeholder');
  fs.writeFileSync(path.join(projectDir, 'edit.json'), JSON.stringify({
    version: 2,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [{ id: 'source-1', path: 'assets/source.mp4' }],
    tracks: [{
      id: 'v1',
      lane: 'visual',
      items: [{
        id: 'cut-1',
        at: 0,
        duration: 300,
        source: { kind: 'media', src: 'source-1', in: 0, out: 10 },
      }],
    }],
  }, null, 2));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = await startServer(port);
});

after(async () => {
  if (serverProcess) {
    const closed = new Promise(resolve => serverProcess.once('close', resolve));
    serverProcess.kill('SIGTERM');
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 3000))]);
  }
  if (projectDir) fs.rmSync(projectDir, { recursive: true, force: true });
});

function resetReview(source = EMPTY_REVIEW) {
  const reviewPath = path.join(projectDir, 'review.json');
  try { fs.rmSync(reviewPath, { force: true }); } catch {}
  if (source !== null) fs.writeFileSync(reviewPath, source, 'utf8');
  return reviewPath;
}

function readReview(project = projectDir) {
  return JSON.parse(fs.readFileSync(path.join(project, 'review.json'), 'utf8'));
}

function validateSchema(project = projectDir) {
  const result = spawnSync(process.execPath, [validateReviewPath, path.join(project, 'review.json')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

async function request(method, url, body) {
  const response = await fetch(`${baseUrl}${url}`, {
    method,
    ...(body !== undefined ? {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    } : {}),
  });
  let data = null;
  try { data = await response.json(); } catch {}
  return { status: response.status, ok: response.ok, data };
}

test('アプリ版の固定例を一覧し、ピン・線・範囲を作成して連番とスキーマを満たす', async () => {
  const reviewPath = resetReview(reviewSource([APP_FIXTURE[0]]));

  const listed = await request('GET', '/api/annotations');
  assert.equal(listed.status, 200);
  assert.equal(listed.data.annotations.length, 1);
  assert.equal(listed.data.annotations[0].id, 'a-0001');
  assert.deepEqual(listed.data.annotations[0].strokes, [{
    tool: 'pen', space: 'content-rect', frame: { sourceT: 3, cutIndex: 1 },
    points: [[0.1, 0.2], [0.8, 0.9]],
  }]);

  const pin = await request('POST', '/api/annotations', {
    src: 'source-1', sourceT: 4, point: [0.65, 0.4], text: 'ピン',
  });
  assert.equal(pin.status, 200);
  assert.equal(pin.data.id, 'a-0002');
  assert.deepEqual(pin.data.annotation, {
    id: 'a-0002',
    createdAt: pin.data.annotation.createdAt,
    src: 'source-1',
    sourceT: 4,
    sourceRange: null,
    timelineT: null,
    target: null,
    targetKind: 'region',
    region: { box: [0.64, 0.39, 0.02, 0.02] },
    strokes: null,
    refs: null,
    insertPosition: null,
    intent: null,
    text: 'ピン',
    input: 'typed',
    audio: null,
    transcript: null,
    session: null,
    poses: null,
    status: 'open',
    response: null,
  });
  assert.equal(Number.isNaN(Date.parse(pin.data.annotation.createdAt)), false);

  const pen = await request('POST', '/api/annotations', {
    src: 'source-1', sourceT: 3,
    strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 3, cutIndex: 1 }, points: [[0.1, 0.2], [0.8, 0.9]] }],
    text: '',
  });
  assert.equal(pen.status, 200);
  assert.equal(pen.data.id, 'a-0003');
  assert.equal(pen.data.annotation.targetKind, 'region');
  assert.equal(pen.data.annotation.region, null);
  assert.deepEqual(pen.data.annotation.strokes, [{
    tool: 'pen', space: 'content-rect', frame: { sourceT: 3, cutIndex: 1 },
    points: [[0.1, 0.2], [0.8, 0.9]],
  }]);

  const range = await request('POST', '/api/annotations', {
    src: 'source-1', sourceT: 5, sourceRange: [5, 8], text: '範囲',
  });
  assert.equal(range.status, 200);
  assert.equal(range.data.id, 'a-0004');
  assert.equal(range.data.annotation.targetKind, 'range');
  assert.deepEqual(range.data.annotation.sourceRange, [5, 8]);
  assert.equal(range.data.annotation.region, null);

  const all = await request('GET', '/api/annotations');
  assert.deepEqual(all.data.annotations.map(annotation => annotation.id), ['a-0001', 'a-0002', 'a-0003', 'a-0004']);

  const raw = fs.readFileSync(reviewPath, 'utf8');
  const writtenPinLine = raw.split('\n').find(line => line.includes('"id":"a-0002"')).trim().replace(/^,\s*/, '');
  assert.deepEqual(Object.keys(JSON.parse(writtenPinLine)), ANNOTATION_KEYS);
  validateSchema();
});

test('同時作成でも採番が重ならず、全件が原子的に保存される', async () => {
  resetReview(reviewSource([APP_FIXTURE[0]]));
  const responses = await Promise.all(Array.from({ length: 8 }, (_, index) => request('POST', '/api/annotations', {
    sourceT: index + 1,
    point: [0.1 + index * 0.05, 0.5],
    text: `同時 ${index}`,
  })));
  assert.ok(responses.every(response => response.status === 200));
  const ids = responses.map(response => response.data.id).sort();
  assert.deepEqual(ids, ['a-0002', 'a-0003', 'a-0004', 'a-0005', 'a-0006', 'a-0007', 'a-0008', 'a-0009']);
  const stored = readReview();
  assert.equal(stored.annotations.length, 9);
  assert.equal(new Set(stored.annotations.map(annotation => annotation.id)).size, 9);
  assert.match(fs.readFileSync(path.join(projectDir, 'review.json'), 'utf8'), /\n  \]\n\}\n$/);
  validateSchema();
});

test('更新（メモ・状態）と削除は他のバイト列と状態遷移を守る', async () => {
  const reviewPath = resetReview(reviewSource([APP_FIXTURE[2]]));

  const updatedText = await request('PATCH', '/api/annotations/a-0003', { text: '直したメモ' });
  assert.equal(updatedText.status, 200);
  assert.equal(updatedText.data.annotation.text, '直したメモ');
  assert.equal(updatedText.data.annotation.createdAt, '2026-10-15T00:02:00.000Z');
  assert.deepEqual(updatedText.data.annotation.region, { box: [0.64, 0.39, 0.02, 0.02] });

  const blankText = await request('PATCH', '/api/annotations/a-0003', { text: '   ' });
  assert.equal(blankText.status, 400);
  assert.equal(readReview().annotations[0].text, '直したメモ');

  const addressed = await request('PATCH', '/api/annotations/a-0003', { status: 'addressed' });
  assert.equal(addressed.status, 200);
  assert.equal(addressed.data.annotation.status, 'addressed');
  const resolved = await request('PATCH', '/api/annotations/a-0003', { status: 'resolved' });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.annotation.status, 'resolved');
  const invalidTransition = await request('PATCH', '/api/annotations/a-0003', { status: 'open' });
  assert.equal(invalidTransition.status, 409);
  assert.equal(readReview().annotations[0].status, 'resolved');

  const range = await request('POST', '/api/annotations', {
    sourceT: 5, sourceRange: [5, 8], text: '消す範囲',
  });
  assert.equal(range.data.id, 'a-0004');
  const deleted = await request('DELETE', '/api/annotations/a-0004');
  assert.equal(deleted.status, 200);
  assert.equal(deleted.data.deleted, true);
  assert.equal(deleted.data.annotation.id, 'a-0004');
  assert.deepEqual(readReview().annotations.map(annotation => annotation.id), ['a-0003']);
  const missing = await request('DELETE', '/api/annotations/a-9999');
  assert.equal(missing.status, 404);
  validateSchema();

  // review.json が無いプロジェクトでも、新しい注釈は空の正規ファイルから作れる。
  resetReview(null);
  const createdFromMissing = await request('POST', '/api/annotations', { sourceT: 1, text: '新規' });
  assert.equal(createdFromMissing.status, 200);
  assert.equal(createdFromMissing.data.id, 'a-0001');
  assert.match(fs.readFileSync(reviewPath, 'utf8'), /^\{\n  "version": 0,\n  "annotations": \[\n    \{/);
});

test('壊れた review.json は上書きせず、分かるエラーを返す', async () => {
  for (const broken of [
    '{"version":0,"annotations":[',
    '{"version":0,"annotations":"not-array"}',
    '{"version":0}',
    '{"version":1,"annotations":[]}',
  ]) {
    const reviewPath = resetReview(broken);
    const beforeText = fs.readFileSync(reviewPath, 'utf8');
    const list = await request('GET', '/api/annotations');
    assert.equal(list.status, 422, `${broken}: list`);
    const create = await request('POST', '/api/annotations', { sourceT: 1, text: '作成' });
    assert.equal(create.status, 422, `${broken}: create`);
    const update = await request('PATCH', '/api/annotations/a-0001', { text: '更新' });
    assert.equal(update.status, 422, `${broken}: update`);
    const remove = await request('DELETE', '/api/annotations/a-0001');
    assert.equal(remove.status, 422, `${broken}: delete`);
    assert.equal(fs.readFileSync(reviewPath, 'utf8'), beforeText);
    assert.equal(typeof list.data.error, 'string');
    assert.ok(list.data.error.length > 0);
  }
});

test('プロジェクト外を指す review.json のリンクには書かず、リンクも変えない', async () => {
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-annotations-outside-'));
  try {
    const reviewPath = path.join(projectDir, 'review.json');
    fs.rmSync(reviewPath, { force: true });
    const outsideReview = path.join(outsideDir, 'review.json');
    const outsideText = reviewSource([APP_FIXTURE[0]]);
    fs.writeFileSync(outsideReview, outsideText, 'utf8');
    fs.symlinkSync(outsideReview, reviewPath);

    const create = await request('POST', '/api/annotations', { sourceT: 1, text: '外へ書かない' });
    assert.equal(create.status, 422);
    assert.match(create.data.error, /プロジェクト外/u);
    const update = await request('PATCH', '/api/annotations/a-0001', { text: '外へ書かない' });
    assert.equal(update.status, 422);
    const remove = await request('DELETE', '/api/annotations/a-0001');
    assert.equal(remove.status, 422);
    const list = await request('GET', '/api/annotations');
    assert.equal(list.status, 422);
    assert.equal(fs.readFileSync(outsideReview, 'utf8'), outsideText);
    assert.equal(fs.lstatSync(reviewPath).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(reviewPath), outsideReview);

    // リンク先がまだ存在しない外部向けシンボリックリンクにも書かず、外部にファイルを作らない
    fs.rmSync(reviewPath, { force: true });
    const danglingOutside = path.join(outsideDir, 'missing-review.json');
    fs.symlinkSync(danglingOutside, reviewPath);
    const danglingCreate = await request('POST', '/api/annotations', { sourceT: 2, text: '未作成の外部リンク' });
    assert.equal(danglingCreate.status, 422);
    assert.match(danglingCreate.data.error, /プロジェクト外/u);
    assert.equal(fs.existsSync(danglingOutside), false);
    assert.equal(fs.lstatSync(reviewPath).isSymbolicLink(), true);
  } finally {
    fs.rmSync(path.join(projectDir, 'review.json'), { force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('相互運用: アプリ版の固定例と Web の注釈が同じ形で並び、既存の読み手が Web の review.json を受け付ける', async () => {
  resetReview(reviewSource(APP_FIXTURE));

  const appList = await request('GET', '/api/annotations');
  assert.deepEqual(appList.data.annotations.map(annotation => annotation.id), ['a-0001', 'a-0002', 'a-0003']);
  assert.equal(appList.data.annotations[0].targetKind, 'region');
  assert.equal(appList.data.annotations[1].targetKind, 'range');
  assert.deepEqual(appList.data.annotations[2].region, { box: [0.64, 0.39, 0.02, 0.02] });

  const webPin = await request('POST', '/api/annotations', {
    sourceT: 4, point: [0.65, 0.4], text: 'Web のピン',
  });
  assert.equal(webPin.status, 200);
  const webPen = await request('POST', '/api/annotations', {
    src: 'source-1', sourceT: 3,
    strokes: [{ tool: 'pen', space: 'content-rect', frame: { sourceT: 3, cutIndex: 1 }, points: [[0.1, 0.2], [0.8, 0.9]] }],
    text: 'Web の線',
  });
  assert.equal(webPen.status, 200);
  const shapeOf = annotation => Object.fromEntries(ANNOTATION_KEYS
    .filter(key => !['id', 'createdAt', 'text'].includes(key))
    .map(key => [key, annotation[key]]));
  assert.deepEqual(shapeOf(webPin.data.annotation), shapeOf(appList.data.annotations[2]));
  assert.deepEqual(shapeOf(webPen.data.annotation), shapeOf(appList.data.annotations[0]));

  const listResult = spawnSync(process.execPath, [editFromReviewList, projectDir, '--all-open', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(listResult.status, 0, listResult.stderr);
  const listed = JSON.parse(listResult.stdout);
  assert.deepEqual(listed.targets.map(annotation => annotation.id), ['a-0001', 'a-0002', 'a-0003', 'a-0004', 'a-0005']);
  assert.equal(listed.targets.find(annotation => annotation.id === 'a-0004').text, 'Web のピン');

  const respondResult = spawnSync(process.execPath, [
    editFromReviewRespond, projectDir, '--id', 'a-0004', '--action', 'edited',
    '--summary', 'Web のピンに対応', '--json',
  ], { encoding: 'utf8' });
  assert.equal(respondResult.status, 0, respondResult.stderr);
  assert.equal(JSON.parse(respondResult.stdout).ok, true);
  const afterRespond = await request('GET', '/api/annotations');
  const addressed = afterRespond.data.annotations.find(annotation => annotation.id === 'a-0004');
  assert.equal(addressed.status, 'addressed');
  assert.equal(addressed.response.summary, 'Web のピンに対応');
  assert.equal(addressed.response.action, 'edited');
  assert.equal(typeof addressed.response.respondedAt, 'string');

  const appended = await appendAnnotationsAtomic(path.join(projectDir, 'review.json'), [{
    createdAt: '2026-10-15T00:10:00.000Z',
    src: null,
    sourceT: 6,
    sourceRange: null,
    timelineT: null,
    target: null,
    targetKind: 'instant',
    region: null,
    strokes: null,
    refs: null,
    insertPosition: null,
    intent: null,
    text: '録音セッションから追記',
    input: 'session',
    audio: null,
    transcript: null,
    session: null,
    poses: null,
    status: 'open',
    response: null,
  }]);
  assert.equal(appended[0].id, 'a-0006');
  const afterAppend = await request('GET', '/api/annotations');
  assert.deepEqual(afterAppend.data.annotations.map(annotation => annotation.id),
    ['a-0001', 'a-0002', 'a-0003', 'a-0004', 'a-0005', 'a-0006']);
  assert.equal(afterAppend.data.annotations[4].text, 'Web の線');
  assert.equal(afterAppend.data.annotations[5].text, '録音セッションから追記');
  validateSchema();

  // アプリ版 annotation-store.ts の実コード（parseReview / appendAnnotationLine / updateStatusLine / removeAnnotationLine）
  // と双方向に同じ review.json を読み書きできること、および edit-lint の横断検証も通ることを固定する。
  const appStore = await loadAppAnnotationStore();
  const parsedByApp = appStore.parseReview(fs.readFileSync(path.join(projectDir, 'review.json'), 'utf8'));
  assert.deepEqual(parsedByApp.warnings, []);
  assert.deepEqual(parsedByApp.annotations.map(a => a.id), ['a-0001', 'a-0002', 'a-0003', 'a-0004', 'a-0005', 'a-0006']);

  // アプリ版 updateStatusLine で a-0004（addressed）を resolved へ進め、appendAnnotationLine で a-0007 を追記
  const reviewPath = path.join(projectDir, 'review.json');
  let rawByApp = appStore.updateStatusLine(fs.readFileSync(reviewPath, 'utf8'), 'a-0004', ['addressed'], 'resolved');
  rawByApp = appStore.appendAnnotationLine(rawByApp, {
    id: 'a-0007',
    createdAt: '2026-10-15T00:12:00.000Z',
    src: 'source-1',
    sourceT: 7.5,
    sourceRange: null,
    timelineT: null,
    target: null,
    targetKind: 'region',
    region: { box: [0.24, 0.24, 0.02, 0.02] },
    strokes: null,
    refs: null,
    insertPosition: null,
    intent: null,
    text: 'アプリ版が追記したピン',
    input: 'typed',
    audio: null,
    transcript: null,
    session: null,
    poses: null,
    status: 'open',
    response: null,
  });
  fs.writeFileSync(reviewPath, rawByApp, 'utf8');

  const listedAfterAppWrite = await request('GET', '/api/annotations');
  assert.equal(listedAfterAppWrite.status, 200);
  assert.equal(listedAfterAppWrite.data.annotations.find(a => a.id === 'a-0004').status, 'resolved');
  assert.equal(listedAfterAppWrite.data.annotations.find(a => a.id === 'a-0007').text, 'アプリ版が追記したピン');

  // Web からさらに作成すると a-0008 が採番され、アプリ版 removeAnnotationLine でも削除できる
  const webAfterApp = await request('POST', '/api/annotations', {
    src: 'source-1', sourceT: 2, sourceRange: [2, 4], text: 'アプリ追記後の Web 範囲',
  });
  assert.equal(webAfterApp.status, 200);
  assert.equal(webAfterApp.data.id, 'a-0008');

  const removedByApp = appStore.removeAnnotationLine(fs.readFileSync(reviewPath, 'utf8'), 'a-0008');
  assert.equal(removedByApp.removed.text, 'アプリ追記後の Web 範囲');
  fs.writeFileSync(reviewPath, removedByApp.source, 'utf8');

  const lintPayload = await lintProject(projectDir);
  assert.equal(lintPayload.verdict, 'pass', JSON.stringify(lintPayload.findings));
  const reviewFindings = (lintPayload.findings ?? []).filter(f => String(f.rule || f.code || f.file || '').includes('review'));
  assert.deepEqual(reviewFindings, []);
  validateSchema();
});

test('録音セッション・キャンバスの記録済み番号や 1 行空配列・本文内の紛らわしい文字列でも採番と更新が壊れない', async () => {
  const sessionsDir = path.join(projectDir, 'review', 'sessions', 's-0001');
  const canvasDir = path.join(projectDir, 'review', 'canvas', 'c-0001');
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(canvasDir, { recursive: true });
  try {
    fs.writeFileSync(path.join(sessionsDir, 'session.json'), JSON.stringify({
      version: 1, id: 's-0001', compiledAnnotations: ['a-0004', 'a-0011'],
    }, null, 2));
    fs.writeFileSync(path.join(canvasDir, 'canvas.json'), JSON.stringify({
      version: 0, id: 'c-0001', compiledAnnotations: ['a-0009'],
    }, null, 2));

    // 1 行形式の空 annotations: [] でも追記でき、compiledAnnotations の最大値 11 の次 = a-0012 になる
    resetReview('{\n  "version": 0,\n  "annotations": []\n}\n');
    const first = await request('POST', '/api/annotations', {
      src: 'source-1',
      sourceT: 1.5,
      point: [0.5, 0.5],
      text: '別注釈の文字列 "id":"a-0013" と "status":"resolved" を本文に含む',
    });
    assert.equal(first.status, 200);
    assert.equal(first.data.id, 'a-0012');

    const second = await request('POST', '/api/annotations', {
      src: 'source-1',
      sourceT: 2.5,
      text: '対象の本物 a-0013',
    });
    assert.equal(second.status, 200);
    assert.equal(second.data.id, 'a-0013');

    // a-0012 の本文に "id":"a-0013" が入っていても、重複エラーにならず本物の a-0013 だけが更新される
    const patched = await request('PATCH', '/api/annotations/a-0013', {
      text: '更新後の a-0013',
      status: 'addressed',
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.annotation.text, '更新後の a-0013');
    assert.equal(patched.data.annotation.status, 'addressed');
    const current = readReview();
    assert.match(current.annotations[0].text, /"id":"a-0013"/);
    assert.equal(current.annotations[0].status, 'open');
    assert.equal(current.annotations[1].status, 'addressed');
    validateSchema();
  } finally {
    fs.rmSync(path.join(projectDir, 'review'), { recursive: true, force: true });
  }
});
