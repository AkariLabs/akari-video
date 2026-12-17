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
