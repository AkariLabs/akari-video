// Web UI プレビューの書き込み口の安全（保存先の固定・リンク越しの書き込み・別サイトからの書き込み・
// 同時保存・断片と edit.json の一括保存・種類違いの対象・review.json の拡張フィールド・
// 黙って一部だけ適用する入力）を、実際のサーバーを起動して固定する。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import {
  copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appendAnnotationLine,
  removeAnnotationLine,
} from '../src/annotations.mjs';
import { ConflictError, projectFileHash, writeProjectFilesGuarded } from '../../edit-store/lib/write-gate.js';
import { list as listHistory, snapshot as snapshotHistory } from '../../edit-store/lib/history-store.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');
const validateReviewPath = fileURLToPath(new URL('../../schemas/bin/validate-review.mjs', import.meta.url));

function findItem(edit, id) {
  const visit = (items) => {
    for (const item of items ?? []) {
      if (item?.id === id) return item;
      const nested = visit(item?.items) ?? visit(item?.children);
      if (nested) return nested;
    }
    return undefined;
  };
  for (const track of edit.tracks ?? []) {
    if (track?.lane !== 'visual') continue;
    const found = visit(track.items);
    if (found) return found;
  }
  return undefined;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch { /* retry */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`preview server did not start: ${url}`);
}

async function startServer(t, projectArg, { cleanupRoot, env, lint = true } = {}) {
  let port;
  try { port = await freePort(); }
  catch (error) {
    if (error?.code === 'EPERM') {
      t.skip('local TCP listener is unavailable in this sandbox');
      return null;
    }
    throw error;
  }
  const child = spawn(process.execPath, [
    path.join(packageRoot, 'src', 'server.mjs'), projectArg, '--port', String(port),
    ...(lint ? [] : ['--no-lint']),
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    if (cleanupRoot) await rm(cleanupRoot, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/summary`);
  return { base, port, stderr: () => stderr };
}

/** 固定例のプロジェクトを cleanupRoot/project に作る。 */
async function makeProject({ mutateEdit } = {}) {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), 'akari-write-safety-'));
  const project = path.join(cleanupRoot, 'project');
  await mkdir(project);
  await cp(fixtureRoot, project, { recursive: true });
  await mkdir(path.join(project, 'assets'), { recursive: true });
  await copyFile(sourceMedia, path.join(project, 'assets', 'source.mp4'));
  if (mutateEdit) {
    const editPath = path.join(project, 'edit.json');
    const edit = JSON.parse(await readFile(editPath, 'utf8'));
    mutateEdit(edit);
    await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
  }
  return { cleanupRoot, project };
}

async function makeServer(t, options = {}) {
  const { cleanupRoot, project } = await makeProject(options);
  const server = await startServer(t, project, { cleanupRoot, env: options.env, lint: options.lint });
  if (!server) {
    await rm(cleanupRoot, { recursive: true, force: true });
    return null;
  }
  return { ...server, cleanupRoot, project };
}

function post(base, route, body, { method = 'POST', headers = {} } = {}) {
  return fetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

/** Host / Origin を自由に付けるための素の HTTP 要求。 */
function rawRequest(port, { method = 'GET', route, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method, path: route, headers }, (response) => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

function wsUpgrade(port, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port, path: '/',
      headers: {
        connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
        'sec-websocket-key': Buffer.from('0123456789abcdef').toString('base64'),
        ...headers,
      },
    });
    request.on('upgrade', (response, socket) => { socket.destroy(); resolve(response.statusCode); });
    request.on('response', (response) => { response.resume(); resolve(response.statusCode); });
    request.on('error', reject);
    request.end();
  });
}

async function readEdit(project) {
  return JSON.parse(await readFile(path.join(project, 'edit.json'), 'utf8'));
}

function dirCount(directory) {
  return existsSync(directory) ? readdirSync(directory).length : 0;
}

// --- 1. 本文で保存先を変えられない ---

test('注釈・録音開始・録音終了の本文の projectRoot・rootDir・sessionId では保存先を変えられない', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const outside = path.join(env.cleanupRoot, 'outside');
  await mkdir(outside);
  await copyFile(path.join(env.project, 'edit.json'), path.join(outside, 'edit.json'));

  const annotation = await post(env.base, '/api/annotations', {
    projectRoot: outside, sourceT: 1, text: '本文で保存先を変える',
  });
  assert.equal(annotation.status, 200, await annotation.text());
  assert.equal(existsSync(path.join(outside, 'review.json')), false, 'プロジェクト外に review.json を作らない');
  const review = JSON.parse(await readFile(path.join(env.project, 'review.json'), 'utf8'));
  assert.equal(review.annotations.length, 1);

  const start = await post(env.base, '/api/review/start', {
    rootDir: outside, timelineT: 0, playing: false,
  });
  const startText = await start.text();
  assert.equal(start.status, 200, startText);
  const { id } = JSON.parse(startText);
  assert.equal(id, 's-0001');
  assert.equal(existsSync(path.join(outside, 'review')), false, 'プロジェクト外に録音セッションを作らない');
  assert.ok(existsSync(path.join(env.project, 'review', 'sessions', 's-0001', 'session.json')));

  const end = await post(env.base, '/api/review/s-0001/end', {
    rootDir: outside, sessionId: 's-0099', recT: 1, timelineT: 1,
  });
  assert.equal(end.status, 200, await end.text());
  const session = JSON.parse(await readFile(
    path.join(env.project, 'review', 'sessions', 's-0001', 'session.json'), 'utf8'));
  assert.equal(session.id, 's-0001');
  assert.equal(typeof session.endedAt, 'string');
  assert.equal(existsSync(path.join(outside, 'review')), false);
  assert.equal(existsSync(path.join(env.project, 'review', 'sessions', 's-0099')), false);
});

// --- 2. リンク越しにプロジェクト外へ書かない ---

test('断片のディレクトリがプロジェクト外を指すリンクなら、断片の書き戻しを拒否して外を変えない', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  const outsideOverlays = path.join(cleanupRoot, 'outside-overlays');
  await cp(path.join(project, 'overlays'), outsideOverlays, { recursive: true });
  await rm(path.join(project, 'overlays'), { recursive: true, force: true });
  await symlink(outsideOverlays, path.join(project, 'overlays'), 'dir');
  const env = await startServer(t, project, { cleanupRoot });
  if (!env) return;
  const outsideFragment = path.join(outsideOverlays, 'plain.html');
  const before = await readFile(outsideFragment, 'utf8');
  const editBefore = await readFile(path.join(project, 'edit.json'), 'utf8');

  const itemWrite = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div class="plain">外へ書く</div>' },
  });
  const itemText = await itemWrite.text();
  assert.equal(itemWrite.status, 422, itemText);
  assert.match(JSON.parse(itemText).error, /プロジェクト外/u);

  const overlayHtml = await post(env.base, '/api/overlay-html', {
    id: 'overlay-edit', html: '<div class="plain">外へ書く</div>',
  }, { method: 'PUT' });
  assert.equal(overlayHtml.status, 422, await overlayHtml.text());

  assert.equal(await readFile(outsideFragment, 'utf8'), before);
  assert.equal(await readFile(path.join(project, 'edit.json'), 'utf8'), editBefore);
});

test('履歴の置き場がプロジェクト外を指すリンクなら、退避も古い世代の削除も外で行わない', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  const outsideHistory = path.join(cleanupRoot, 'outside-history');
  await mkdir(outsideHistory);
  for (let index = 0; index < 101; index += 1) {
    const name = `0000-keep-${String(index).padStart(3, '0')}`;
    await mkdir(path.join(outsideHistory, name));
    await writeFile(path.join(outsideHistory, name, 'meta.json'),
      JSON.stringify({ label: 'keep', at: '2000-01-01T00:00:00.000Z', files: [] }));
  }
  await mkdir(path.join(project, '.akari'), { recursive: true });
  await symlink(outsideHistory, path.join(project, '.akari', 'history'), 'dir');
  const env = await startServer(t, project, { cleanupRoot });
  if (!env) return;

  const listed = await fetch(`${env.base}/api/edit-history`);
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).entries, []);
  assert.equal(dirCount(outsideHistory), 101, '一覧の整理で外のディレクトリを消さない');

  const moved = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 12, y: 3 } },
  });
  assert.equal(moved.status, 200, await moved.text());
  assert.equal(dirCount(outsideHistory), 101, '退避を外へ書かない');
  assert.equal(findItem(await readEdit(project), 'overlay-edit').transform.x, 12);

  await assert.rejects(() => snapshotHistory({ projectDir: project, label: 'x' }), /outside the project/u);
  assert.deepEqual(await listHistory(project), []);
  assert.equal(dirCount(outsideHistory), 101);
});

test('録音セッションの置き場やファイルがプロジェクト外を指すリンクなら、作成・追記を拒否する', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  // 1) review/ 自体が外を指すリンク
  const outsideReview = path.join(env.cleanupRoot, 'outside-review');
  await mkdir(outsideReview);
  await symlink(outsideReview, path.join(env.project, 'review'), 'dir');
  const rejected = await post(env.base, '/api/review/start', { timelineT: 0, playing: false });
  assert.equal(rejected.status, 422, await rejected.text());
  assert.equal(dirCount(outsideReview), 0);
  await rm(path.join(env.project, 'review'));

  // 2) セッション内のファイルが外を指すリンク
  const started = await post(env.base, '/api/review/start', { timelineT: 0, playing: false });
  assert.equal(started.status, 200, await started.text());
  const outsideEvents = path.join(env.cleanupRoot, 'outside-events.jsonl');
  await writeFile(outsideEvents, 'outside\n');
  const eventsPath = path.join(env.project, 'review', 'sessions', 's-0001', 'events.jsonl');
  await rm(eventsPath);
  await symlink(outsideEvents, eventsPath, 'file');
  const appended = await post(env.base, '/api/review/s-0001/events', [{ recT: 1, type: 'seek', timelineT: 2 }]);
  assert.equal(appended.status, 422, await appended.text());
  const ended = await post(env.base, '/api/review/s-0001/end', { recT: 1, timelineT: 1 });
  assert.equal(ended.status, 422, await ended.text());
  assert.equal(await readFile(outsideEvents, 'utf8'), 'outside\n');
});

test('ライブラリ断片の実体化先がプロジェクト外を指すリンクなら、写さずに拒否する', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  const assetId = `telop-${path.basename(cleanupRoot).replace(/[^a-z0-9-]/giu, '-').toLowerCase()}`;
  const libraryHome = path.join(cleanupRoot, 'library');
  const libraryDir = path.join(libraryHome, 'assets', 'overlay', assetId);
  await mkdir(libraryDir, { recursive: true });
  await writeFile(path.join(libraryDir, 'fragment.html'), '<div data-start="0" data-duration="6">ライブラリ</div>');
  const libPath = `assets/overlay/${assetId}/fragment.html`;
  const editPath = path.join(project, 'edit.json');
  const edit = JSON.parse(await readFile(editPath, 'utf8'));
  findItem(edit, 'overlay-edit').source.path = libPath;
  await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
  await mkdir(path.join(project, '.akari'), { recursive: true });
  await writeFile(path.join(project, '.akari', 'asset-references.json'),
    JSON.stringify({ version: 0, references: [{ category: 'overlay', id: assetId }] }));
  const outsideOverlay = path.join(cleanupRoot, 'outside-overlay');
  await mkdir(outsideOverlay);
  await symlink(outsideOverlay, path.join(project, 'assets', 'overlay'), 'dir');
  // lint を外して検査する: lint は実体化の後に edit.json 候補の参照先がプロジェクト外だと気づくだけで、
  // その時点では既にプロジェクト外へ写している。書き込み口そのものが拒否することを確かめる。
  const env = await startServer(t, project, { cleanupRoot, env: { AKARI_HOME: libraryHome }, lint: false });
  if (!env) return;
  const before = await readFile(editPath, 'utf8');
  const response = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit',
    patch: { html: '<div data-start="0" data-duration="6">変更後</div>' },
  });
  assert.equal(response.status, 422, await response.text());
  assert.equal(dirCount(outsideOverlay), 0);
  assert.equal(await readFile(editPath, 'utf8'), before);
});

test('プロジェクト自体がリンク配下でも、断片・移動・履歴・注釈・録音・復元を拒否しない', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  const linked = path.join(cleanupRoot, 'linked-project');
  await symlink(project, linked, 'dir');
  const env = await startServer(t, linked, { cleanupRoot });
  if (!env) return;

  const html = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div class="plain">リンク経由</div>' },
  });
  assert.equal(html.status, 200, await html.text());
  assert.match(await readFile(path.join(project, 'overlays', 'plain.html'), 'utf8'), /リンク経由/u);

  const moved = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 40, y: 5 } },
  });
  assert.equal(moved.status, 200, await moved.text());
  const history = await (await fetch(`${env.base}/api/edit-history`)).json();
  assert.ok(history.entries.length >= 1);

  const overlayHtml = await post(env.base, '/api/overlay-html', {
    id: 'overlay-edit', html: '<div class="plain">リンク経由 2</div>',
  }, { method: 'PUT' });
  assert.equal(overlayHtml.status, 200, await overlayHtml.text());

  const annotation = await post(env.base, '/api/annotations', { sourceT: 1, text: 'リンク経由の注釈' });
  assert.equal(annotation.status, 200, await annotation.text());
  assert.ok(existsSync(path.join(project, 'review.json')));

  const started = await post(env.base, '/api/review/start', { timelineT: 0, playing: false });
  assert.equal(started.status, 200, await started.text());
  const snapshot = await fetch(`${env.base}/api/review/s-0001/snapshot`, { method: 'POST' });
  assert.equal(snapshot.status, 200, await snapshot.text());
  const events = await post(env.base, '/api/review/s-0001/events', [{ recT: 0.5, type: 'seek', timelineT: 1 }]);
  assert.equal(events.status, 200, await events.text());
  const ended = await post(env.base, '/api/review/s-0001/end', { recT: 1, timelineT: 1 });
  assert.equal(ended.status, 200, await ended.text());

  const restore = await post(env.base, '/api/edit-history/restore', { id: history.entries[0].id });
  assert.equal(restore.status, 200, await restore.text());
  assert.ok((await listHistory(linked)).length >= 1);
});

// --- 3. 別サイトからの書き込み ---

test('別 origin・単純リクエスト形式・待ち受けていない Host からの書き込みを拒否し、API に * の CORS を付けない', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const before = await readFile(editPath, 'utf8');
  const move = JSON.stringify({ kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 77, y: 1 } } });

  const crossSite = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: move,
    headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
  });
  assert.equal(crossSite.status, 403, crossSite.text);
  const simple = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: move,
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
  });
  assert.equal(simple.status, 415, simple.text);
  const rebinding = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: move,
    headers: { 'content-type': 'application/json', host: `evil.example:${env.port}`, origin: `http://evil.example:${env.port}` },
  });
  assert.equal(rebinding.status, 403, rebinding.text);
  const rebindingRead = await rawRequest(env.port, {
    route: '/api/raw-edit.json', headers: { host: `evil.example:${env.port}` },
  });
  assert.equal(rebindingRead.status, 403);
  const deleteAnnotation = await rawRequest(env.port, {
    method: 'DELETE', route: '/api/annotations/a-0001', headers: { origin: 'http://evil.example' },
  });
  assert.equal(deleteAnnotation.status, 403);
  const reviewStart = await rawRequest(env.port, {
    method: 'POST', route: '/api/review/start', body: '{"timelineT":0,"playing":false}',
    headers: { 'content-type': 'text/plain' },
  });
  assert.equal(reviewStart.status, 415);
  const audio = await rawRequest(env.port, {
    method: 'POST', route: '/api/review/s-0001/audio', body: 'RIFF', headers: { 'content-type': 'text/plain' },
  });
  assert.equal(audio.status, 415);
  assert.equal(await readFile(editPath, 'utf8'), before);
  assert.equal(existsSync(path.join(env.project, 'review')), false);

  for (const route of ['/api/raw-edit.json', '/api/summary', '/api/edit-history', '/overlays/plain.html']) {
    const read = await rawRequest(env.port, { route });
    assert.equal(read.status, 200, `${route}: ${read.text}`);
    assert.equal(read.headers['access-control-allow-origin'], undefined, route);
  }
  assert.equal(await wsUpgrade(env.port, { origin: 'http://evil.example' }), 403);
  assert.equal(await wsUpgrade(env.port, { origin: env.base }), 101);

  // Web UI 自身（同じ origin）・localhost 名・Origin の無いクライアントは通る。
  const sameOrigin = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: move,
    headers: { 'content-type': 'application/json; charset=utf-8', origin: env.base },
  });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  const localhostName = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write',
    body: JSON.stringify({ kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 78, y: 1 } } }),
    headers: { 'content-type': 'application/json', host: `localhost:${env.port}`, origin: `http://localhost:${env.port}` },
  });
  assert.equal(localhostName.status, 200, localhostName.text);
  assert.equal(findItem(await readEdit(env.project), 'overlay-edit').transform.x, 78);
});
