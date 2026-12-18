// Web UI プレビューの保存の安全（2 回目）: 中継越しの HTTPS の origin・射影保存の期待ハッシュ・
// 起動時の中断回復・.akari 配下の書き込み先の実体・履歴の整理・review.json のロック待ち・
// 失敗した保存の履歴・項目 API の検査・録音の manifest・ロック・字幕の装飾・入れ子の断片の実体化・
// 断片の期待ハッシュを、実際のサーバーを起動して固定する。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import {
  copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { projectFileHash } from '../../edit-store/lib/write-gate.js';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');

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

async function startServer(t, projectArg, { cleanupRoot, env, lint = true, extraArgs = [] } = {}) {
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
    ...(lint ? [] : ['--no-lint']), ...extraArgs,
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env: { ...process.env, ...env } } : {}) });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    // 停止直後もサーバーが起こした音声の下ごしらえが .akari/cache へ書いていることがあるので、再試行して消す。
    if (cleanupRoot) await rm(cleanupRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
  const server = await startServer(t, project, {
    cleanupRoot, env: options.env, lint: options.lint, extraArgs: options.extraArgs,
  });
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


const fileHash = async (file) => {
  try { return projectFileHash(await readFile(file)); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
};

// --- 1. 中継越しの HTTPS（Tailscale Serve）の origin ---

const TAILNET_ORIGIN = 'https://box.example-tailnet.ts.net';
const moveBody = x => JSON.stringify({ kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x, y: 1 } } });
const jsonHeaders = extra => ({ 'content-type': 'application/json', ...extra });

test('起動時に許可した HTTPS の origin からは、中継が Host を保っても書き換えても書き込みと WebSocket が通る', async (t) => {
  const env = await makeServer(t, { lint: false, extraArgs: ['--allow-origin', TAILNET_ORIGIN] });
  if (!env) return;
  // 中継が元の Host を保つ構成（Tailscale Serve は X-Forwarded-Proto も付ける）。
  const kept = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(31),
    headers: jsonHeaders({ host: 'box.example-tailnet.ts.net', origin: TAILNET_ORIGIN, 'x-forwarded-proto': 'https' }),
  });
  assert.equal(kept.status, 200, kept.text);
  // 中継が Host を localhost に書き換える構成。
  const rewritten = await rawRequest(env.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(32),
    headers: jsonHeaders({ host: `127.0.0.1:${env.port}`, origin: TAILNET_ORIGIN }),
  });
  assert.equal(rewritten.status, 200, rewritten.text);
  assert.equal(findItem(await readEdit(env.project), 'overlay-edit').transform.x, 32);
  const read = await rawRequest(env.port, { route: '/api/raw-edit.json', headers: { host: 'box.example-tailnet.ts.net' } });
  assert.equal(read.status, 200);
  assert.equal(await wsUpgrade(env.port, { host: 'box.example-tailnet.ts.net', origin: TAILNET_ORIGIN }), 101);
  assert.equal(await wsUpgrade(env.port, { host: `127.0.0.1:${env.port}`, origin: TAILNET_ORIGIN }), 101);

  // 許可していない origin・ホスト名は従来どおり拒否する。
  for (const headers of [
    { host: `127.0.0.1:${env.port}`, origin: 'https://other.example-tailnet.ts.net' },
    { host: 'other.example-tailnet.ts.net', origin: 'https://other.example-tailnet.ts.net', 'x-forwarded-proto': 'https' },
    { host: 'box.example-tailnet.ts.net', origin: 'http://box.example-tailnet.ts.net:8080' },
  ]) {
    const denied = await rawRequest(env.port, {
      method: 'POST', route: '/api/item-write', body: moveBody(99), headers: jsonHeaders(headers),
    });
    assert.equal(denied.status, 403, `${JSON.stringify(headers)}: ${denied.text}`);
    assert.equal(await wsUpgrade(env.port, headers), 403, JSON.stringify(headers));
  }
  assert.equal(findItem(await readEdit(env.project), 'overlay-edit').transform.x, 32);
});

test('既定では外部の origin を通さず、環境変数でも許可する origin を渡せる。形式違いは起動を止める', async (t) => {
  const strict = await makeServer(t, { lint: false });
  if (!strict) return;
  for (const headers of [
    { host: 'box.example-tailnet.ts.net', origin: TAILNET_ORIGIN, 'x-forwarded-proto': 'https' },
    { host: `127.0.0.1:${strict.port}`, origin: TAILNET_ORIGIN },
  ]) {
    const denied = await rawRequest(strict.port, {
      method: 'POST', route: '/api/item-write', body: moveBody(41), headers: jsonHeaders(headers),
    });
    assert.equal(denied.status, 403, denied.text);
  }
  // 同じ origin の判定は scheme を http に決め打ちしない（中継が付けた X-Forwarded-Proto を見る）。
  const forwarded = await rawRequest(strict.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(42),
    headers: jsonHeaders({ host: `localhost:${strict.port}`, origin: `https://localhost:${strict.port}`, 'x-forwarded-proto': 'https' }),
  });
  assert.equal(forwarded.status, 200, forwarded.text);
  const unforwarded = await rawRequest(strict.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(43),
    headers: jsonHeaders({ host: 'localhost', origin: 'https://localhost' }),
  });
  assert.equal(unforwarded.status, 403, unforwarded.text);

  const viaEnv = await makeServer(t, { lint: false, env: { AKARI_PREVIEW_ALLOWED_ORIGINS: `http://192.0.2.1:9, ${TAILNET_ORIGIN}/` } });
  if (!viaEnv) return;
  const allowed = await rawRequest(viaEnv.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(44),
    headers: jsonHeaders({ host: `127.0.0.1:${viaEnv.port}`, origin: TAILNET_ORIGIN }),
  });
  assert.equal(allowed.status, 200, allowed.text);

  for (const bad of ['https://box.example-tailnet.ts.net/path', '*', 'ftp://box.example', 'box.example-tailnet.ts.net']) {
    const child = spawn(process.execPath, [path.join(packageRoot, 'src', 'server.mjs'), viaEnv.project,
      '--port', '0', '--allow-origin', bad], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const code = await new Promise(resolve => child.once('exit', resolve));
    assert.equal(code, 2, `${bad}: ${stderr}`);
    assert.match(stderr, /origin/u, bad);
  }
});
