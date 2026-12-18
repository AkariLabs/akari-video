// Web UI プレビューの保存の安全（2 回目）: 中継越しの HTTPS の origin・射影保存の期待ハッシュ・
// 起動時の中断回復・.akari 配下の書き込み先の実体・履歴の整理・review.json のロック待ち・
// 失敗した保存の履歴・項目 API の検査・録音の manifest・ロック・字幕の装飾・入れ子の断片の実体化・
// 断片の期待ハッシュを、実際のサーバーを起動して固定する。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs, { existsSync, readdirSync } from 'node:fs';
import {
  copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile,
} from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConflictError, projectFileHash, writeProjectFilesTransactional } from '../../edit-store/lib/write-gate.js';
import { list as listHistory, restore as restoreHistory, snapshot as snapshotHistory } from '../../edit-store/lib/history-store.js';
import { openProject } from '../../edit-store/lib/project.js';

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
  const exited = new Promise(resolve => child.once('exit', resolve));
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
    // 停止直後もサーバーが起こした音声の下ごしらえが .akari/cache へ書いていることがあるので、再試行して消す。
    if (cleanupRoot) await rm(cleanupRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(`${base}/api/raw-edit.json`);
  } catch (error) {
    throw new Error(`${error.message}\n${stderr}`, { cause: error });
  }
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
    { host: 'box.example-tailnet.ts.net', origin: 'http://box.example-tailnet.ts.net' },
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
  // 中継の申告だけでは外部 origin を許可しない。
  const forwarded = await rawRequest(strict.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(42),
    headers: jsonHeaders({ host: `localhost:${strict.port}`, origin: `https://localhost:${strict.port}`, 'x-forwarded-proto': 'https' }),
  });
  assert.equal(forwarded.status, 403, forwarded.text);
  const unforwarded = await rawRequest(strict.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(43),
    headers: jsonHeaders({ host: 'localhost', origin: 'https://localhost' }),
  });
  assert.equal(unforwarded.status, 403, unforwarded.text);
  assert.equal(await wsUpgrade(strict.port, {
    host: 'localhost', origin: 'https://localhost', 'x-forwarded-proto': 'https',
  }), 403);

  const viaEnv = await makeServer(t, { lint: false, env: { AKARI_PREVIEW_ALLOWED_ORIGINS: `http://192.0.2.1:9, ${TAILNET_ORIGIN}/` } });
  if (!viaEnv) return;
  const allowed = await rawRequest(viaEnv.port, {
    method: 'POST', route: '/api/item-write', body: moveBody(44),
    headers: jsonHeaders({ host: `127.0.0.1:${viaEnv.port}`, origin: TAILNET_ORIGIN }),
  });
  assert.equal(allowed.status, 200, allowed.text);

  for (const bad of ['https://box.example-tailnet.ts.net/path', 'https://box.example-tailnet.ts.net/path/..', 'https:box.example', '*', 'ftp://box.example', 'box.example-tailnet.ts.net']) {
    const child = spawn(process.execPath, [path.join(packageRoot, 'src', 'server.mjs'), viaEnv.project,
      '--port', '0', '--allow-origin', bad], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.on('data', chunk => { if (chunk.toString().includes('http://')) child.kill(); });
    const code = await new Promise(resolve => child.once('exit', resolve));
    assert.equal(code, 2, `${bad}: ${stderr}`);
    assert.match(stderr, /origin/u, bad);
  }
});

// --- 2. 射影の PUT・全体の PUT は、画面が読んだ時点の正本ハッシュを照合する ---

test('summary・raw-edit.json・captions.json は読んだ時点の正本のハッシュを見出しで返す', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editHash = await fileHash(path.join(env.project, 'edit.json'));
  const captionsHash = await fileHash(path.join(env.project, 'captions.json'));
  for (const route of ['/api/summary', '/api/raw-edit.json']) {
    const response = await fetch(`${env.base}${route}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-akari-edit-hash'), editHash, route);
    await response.arrayBuffer();
  }
  const summary = await fetch(`${env.base}/api/summary`);
  assert.equal(summary.headers.get('x-akari-captions-hash'), captionsHash ?? 'none');
  assert.ok(Array.isArray((await summary.json()).cuts), '本文の形は従来どおり');
  const captions = await fetch(`${env.base}/api/captions.json`);
  assert.equal(captions.headers.get('x-akari-captions-hash'), captionsHash ?? 'none');
  await captions.arrayBuffer();
});

test('射影の PUT は summary を取った後に別の保存が入っていたら 409 で何も書かず、他の変更を戻さない', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const first = await fetch(`${env.base}/api/summary`);
  const staleHash = first.headers.get('x-akari-edit-hash');
  const staleSummary = await first.json();
  assert.match(staleHash ?? '', /^sha256:[0-9a-f]{64}$/u);

  // 画面 A が summary を取ってから PUT するまでの間に、画面 B が別の部品を動かして保存する。
  const moved = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 55, y: 5 } },
  });
  assert.equal(moved.status, 200, await moved.text());
  const afterMove = await readFile(editPath, 'utf8');

  staleSummary.cuts.find(item => item.id === 'cut-edit').out = 2.5;
  const historyBefore = dirCount(path.join(env.project, '.akari', 'history'));
  const conflict = await post(env.base, '/api/edit.json', staleSummary, {
    method: 'PUT', headers: { 'x-akari-preview-projection': '1', 'x-akari-expected-edit-hash': staleHash },
  });
  const conflictText = await conflict.text();
  assert.equal(conflict.status, 409, conflictText);
  assert.equal(JSON.parse(conflictText).conflict, true);
  assert.deepEqual(JSON.parse(conflictText).files, ['edit.json']);
  assert.equal(await readFile(editPath, 'utf8'), afterMove, '何も書かない');
  assert.equal(findItem(await readEdit(env.project), 'overlay-edit').transform.x, 55, 'B の移動を戻さない');
  assert.equal(dirCount(path.join(env.project, '.akari', 'history')), historyBefore, '失敗した保存は履歴の世代を使わない');

  // 最新の summary とそのハッシュなら通る。
  const fresh = await fetch(`${env.base}/api/summary`);
  const freshHash = fresh.headers.get('x-akari-edit-hash');
  const freshSummary = await fresh.json();
  freshSummary.cuts.find(item => item.id === 'cut-edit').out = 2.5;
  const ok = await post(env.base, '/api/edit.json', freshSummary, {
    method: 'PUT', headers: { 'x-akari-preview-projection': '1', 'x-akari-expected-edit-hash': freshHash },
  });
  assert.equal(ok.status, 200, await ok.text());
  const saved = await readEdit(env.project);
  assert.equal(findItem(saved, 'cut-edit').source.out, 2.5);
  assert.equal(findItem(saved, 'overlay-edit').transform.x, 55);

  // ハッシュを送ってこない古いクライアントは従来どおり通る。
  const legacy = await fetch(`${env.base}/api/summary`).then(response => response.json());
  const legacyPut = await post(env.base, '/api/edit.json', legacy, {
    method: 'PUT', headers: { 'x-akari-preview-projection': '1' },
  });
  assert.equal(legacyPut.status, 200, await legacyPut.text());

  const malformed = await post(env.base, '/api/edit.json', legacy, {
    method: 'PUT', headers: { 'x-akari-preview-projection': '1', 'x-akari-expected-edit-hash': 'abc' },
  });
  assert.equal(malformed.status, 400, await malformed.text());
});

test('edit.json・captions.json の全体 PUT も期待ハッシュが違えば 409、合えば通る', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const captionsPath = path.join(env.project, 'captions.json');
  const raw = await fetch(`${env.base}/api/raw-edit.json`);
  const rawHash = raw.headers.get('x-akari-edit-hash');
  const doc = await raw.json();
  const captionsResponse = await fetch(`${env.base}/api/captions.json`);
  const captionsHash = captionsResponse.headers.get('x-akari-captions-hash');
  await captionsResponse.arrayBuffer();
  const captionsDoc = JSON.parse(await readFile(captionsPath, 'utf8'));

  // ほかのプロセス（エージェント）が両方を書き換える。
  const external = JSON.parse(await readFile(editPath, 'utf8'));
  findItem(external, 'overlay-edit').transform = { x: 66, y: 6 };
  await writeFile(editPath, `${JSON.stringify(external, null, 2)}\n`);
  const externalCaptions = structuredClone(captionsDoc);
  externalCaptions.external = true;
  await writeFile(captionsPath, `${JSON.stringify(externalCaptions, null, 2)}\n`);
  const editAfterExternal = await readFile(editPath, 'utf8');
  const captionsAfterExternal = await readFile(captionsPath, 'utf8');

  const editConflict = await post(env.base, '/api/edit.json', doc, {
    method: 'PUT', headers: { 'x-akari-expected-edit-hash': rawHash },
  });
  assert.equal(editConflict.status, 409, await editConflict.text());
  assert.equal(await readFile(editPath, 'utf8'), editAfterExternal);
  const captionsConflict = await post(env.base, '/api/captions.json', captionsDoc, {
    method: 'PUT', headers: { 'x-akari-expected-captions-hash': captionsHash },
  });
  assert.equal(captionsConflict.status, 409, await captionsConflict.text());
  assert.equal(await readFile(captionsPath, 'utf8'), captionsAfterExternal);

  const editOk = await post(env.base, '/api/edit.json', doc, {
    method: 'PUT', headers: { 'x-akari-expected-edit-hash': await fileHash(editPath) },
  });
  assert.equal(editOk.status, 200, await editOk.text());
  const captionsOk = await post(env.base, '/api/captions.json', captionsDoc, {
    method: 'PUT', headers: { 'x-akari-expected-captions-hash': await fileHash(captionsPath) },
  });
  assert.equal(captionsOk.status, 200, await captionsOk.text());
});

test('openProject の保存も expectedHashes が今のファイルと違えば何も書かない', async () => {
  const { cleanupRoot, project } = await makeProject();
  try {
    const editPath = path.join(project, 'edit.json');
    const original = await readFile(editPath);
    const opened = await openProject(project);
    opened.edit.update('overlay-edit', { transform: { x: 1, y: 1 } });
    const external = JSON.parse(original.toString('utf8'));
    findItem(external, 'overlay-edit').transform = { x: 77, y: 7 };
    await writeFile(editPath, `${JSON.stringify(external, null, 2)}\n`);
    await assert.rejects(() => opened.save({ lint: false, expectedHashes: { 'edit.json': projectFileHash(original) } }),
      error => error instanceof ConflictError);
    assert.equal(findItem(await readEdit(project), 'overlay-edit').transform.x, 77);
  } finally {
    await rm(cleanupRoot, { recursive: true, force: true });
  }
});

// --- 3. 中断した保存の回復と、履歴の復元のジャーナル・期待ハッシュ ---

/** edit.json と断片を一緒に書く保存を、1 つ目の rename の直後で止めたプロジェクトを作る。 */
async function interruptTwoFileWrite(project) {
  const editPath = path.join(project, 'edit.json');
  const fragmentPath = path.join(project, 'overlays', 'plain.html');
  const editBefore = await readFile(editPath, 'utf8');
  const fragmentBefore = await readFile(fragmentPath, 'utf8');
  const edit = JSON.parse(editBefore);
  findItem(edit, 'overlay-edit').transform = { x: 999, y: 9 };
  await assert.rejects(() => writeProjectFilesTransactional(project, {
    label: 'interrupted',
    files: {
      'edit.json': { next: `${JSON.stringify(edit, null, 2)}\n`, expectedHash: projectFileHash(editBefore) },
      'overlays/plain.html': { next: '<div class="plain">途中</div>\n', expectedHash: projectFileHash(fragmentBefore) },
    },
  }, { hooks: { crashAfterFirstRename: true } }));
  assert.ok(existsSync(path.join(project, '.akari', 'write-journal.json')), 'ジャーナルが残る');
  assert.notEqual(await readFile(editPath, 'utf8'), editBefore, '1 つ目だけ新しい状態');
  return { editBefore, fragmentBefore };
}

test('起動時に、中断した保存を最初の読み込みより前に回復する', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  const { editBefore, fragmentBefore } = await interruptTwoFileWrite(project);
  const env = await startServer(t, project, { cleanupRoot, lint: false });
  if (!env) return;
  const raw = await fetch(`${env.base}/api/raw-edit.json`);
  assert.equal(raw.headers.get('x-akari-edit-hash'), projectFileHash(editBefore));
  assert.equal(findItem(await raw.json(), 'overlay-edit').transform, undefined, '途中の状態を配らない');
  assert.equal(await readFile(path.join(project, 'edit.json'), 'utf8'), editBefore);
  assert.equal(await readFile(path.join(project, 'overlays', 'plain.html'), 'utf8'), fragmentBefore);
  assert.equal(existsSync(path.join(project, '.akari', 'write-journal.json')), false);
  assert.match(env.stderr(), /途中で止まって/u);
});

test('中断した保存を戻せないときは、途中の状態を基に上書きしないよう保存を止めて理由を返す', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  await interruptTwoFileWrite(project);
  // 退避を消して「戻せない」状態にする。
  await rm(path.join(project, '.akari', 'work', 'journal'), { recursive: true, force: true });
  const halfEdit = await readFile(path.join(project, 'edit.json'), 'utf8');
  const env = await startServer(t, project, { cleanupRoot, lint: false });
  if (!env) return;
  assert.match(env.stderr(), /戻せなかった/u);
  for (const [route, body, method] of [
    ['/api/item-write', { kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 1, y: 1 } } }, 'POST'],
    ['/api/edit.json', JSON.parse(halfEdit), 'PUT'],
    ['/api/caption-write', { captionId: 'c-0001', patch: { text: 'x' } }, 'POST'],
  ]) {
    const response = await post(env.base, route, body, { method });
    const text = await response.text();
    assert.equal(response.status, 409, `${route}: ${text}`);
    assert.equal(JSON.parse(text).recoveryFailed, true, route);
    assert.match(JSON.parse(text).error, /起動し直して/u, route);
  }
  assert.equal(await readFile(path.join(project, 'edit.json'), 'utf8'), halfEdit);
});

test('回復処理そのものができないときは起動しない', async (t) => {
  const { cleanupRoot, project } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true }));
  const journal = path.join(project, '.akari', 'write-journal.json');
  await mkdir(journal, { recursive: true }); // readFile が EISDIR で失敗する。
  const child = spawn(process.execPath, [path.join(packageRoot, 'src', 'server.mjs'), project, '--port', '0'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let stdout = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.on('data', chunk => {
    stdout += chunk;
    if (stdout.includes('http://')) child.kill();
  });
  const code = await new Promise(resolve => child.once('exit', resolve));
  assert.equal(code, 1, stderr);
  assert.match(stderr, /回復できませんでした/u);
  assert.doesNotMatch(stdout, /http:\/\//u, 'listen しない');
});

test('履歴の復元は期待ハッシュを照合し、2 つ目のファイルで失敗したら 1 つ目も戻す', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const captionsPath = path.join(env.project, 'captions.json');
  // 字幕と部品を 1 回ずつ変えて、両 JSON を含む世代を作る。
  const moved = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 21, y: 1 } },
  });
  const movedText = await moved.text();
  assert.equal(moved.status, 200, movedText);
  const restoreTo = JSON.parse(movedText).snapshot.id;
  const editNow = await readFile(editPath, 'utf8');
  const captionsNow = await readFile(captionsPath, 'utf8');

  const stale = await post(env.base, '/api/edit-history/restore', {
    id: restoreTo, expectedHashes: { 'edit.json': projectFileHash('{}'), 'captions.json': await fileHash(captionsPath) },
  });
  const staleText = await stale.text();
  assert.equal(stale.status, 409, staleText);
  assert.equal(JSON.parse(staleText).conflict, true);
  assert.equal(await readFile(editPath, 'utf8'), editNow);

  const malformed = await post(env.base, '/api/edit-history/restore', { id: restoreTo, expectedHashes: { 'review.json': null } });
  assert.equal(malformed.status, 400, await malformed.text());

  if (process.platform === 'darwin') {
    // captions.json を変更不可にして、2 つ目（captions.json）の書き込みだけを失敗させる。
    const captionsChanged = JSON.parse(captionsNow);
    captionsChanged.touched = true;
    await writeFile(captionsPath, `${JSON.stringify(captionsChanged, null, 2)}\n`);
    const lockedCaptions = await readFile(captionsPath, 'utf8');
    const chflags = flag => new Promise(resolve => spawn('chflags', [flag, captionsPath]).once('exit', resolve));
    assert.equal(await chflags('uchg'), 0);
    t.after(() => chflags('nouchg'));
    const beforeFailure = dirCount(path.join(env.project, '.akari', 'history'));
    const failed = await post(env.base, '/api/edit-history/restore', { id: restoreTo });
    assert.notEqual(failed.status, 200, await failed.text());
    assert.equal(await readFile(editPath, 'utf8'), editNow, '1 つ目（edit.json）も元へ戻す');
    assert.equal(await readFile(captionsPath, 'utf8'), lockedCaptions);
    assert.equal(dirCount(path.join(env.project, '.akari', 'history')), beforeFailure);
    assert.equal(await chflags('nouchg'), 0);
    await writeFile(captionsPath, captionsNow);
  }

  const ok = await post(env.base, '/api/edit-history/restore', {
    id: restoreTo, expectedHashes: { 'edit.json': await fileHash(editPath), 'captions.json': await fileHash(captionsPath) },
  });
  assert.equal(ok.status, 200, await ok.text());
  assert.equal(findItem(await readEdit(env.project), 'overlay-edit').transform, undefined);
  // 期待ハッシュを送ってこない復元も従来どおり通る。
  const legacy = await post(env.base, '/api/edit-history/restore', { id: restoreTo });
  assert.equal(legacy.status, 200, await legacy.text());
});

test('保存用の .akari の実体が外を指す場合は対象指定と全体 PUT を拒否する', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const editPath = path.join(env.project, 'edit.json');
  const before = await readFile(editPath, 'utf8');
  const akari = path.join(env.project, '.akari');
  const outside = path.join(env.cleanupRoot, 'outside');
  await mkdir(outside);
  await mkdir(akari, { recursive: true });

  for (const target of ['work', 'write.lock.claim', 'saved-by.json', 'journal', '.akari']) {
    const link = target === '.akari' ? akari
      : target === 'journal' ? path.join(akari, 'work', target) : path.join(akari, target);
    await rm(link, { recursive: true, force: true });
    await mkdir(path.dirname(link), { recursive: true });
    const external = target === 'saved-by.json' ? path.join(outside, 'stamp') : outside;
    if (target === 'saved-by.json') await writeFile(external, 'keep');
    await symlink(external, link, target === 'saved-by.json' ? 'file' : 'dir');

    for (const [route, method, body] of [
      ['/api/item-write', 'POST', JSON.parse(moveBody(21))],
      ['/api/edit.json', 'PUT', JSON.parse(before)],
    ]) {
      const res = await post(env.base, route, body, { method });
      assert.equal(res.status, 422, `${target}: ${await res.text()}`);
    }
    assert.equal(await readFile(editPath, 'utf8'), before);
    assert.deepEqual(await readdir(outside), target === 'saved-by.json' ? ['stamp'] : []);
    if (target === 'saved-by.json') {
      assert.equal(await readFile(external, 'utf8'), 'keep');
      await rm(external);
    }
    await rm(link, { force: true });
  }
});

test('別のプロジェクト内ディレクトリを指す履歴リンクは一覧・退避・復元に使わない', async (t) => {
  const { project, cleanupRoot } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true }));
  const entry = await snapshotHistory({ projectDir: project, label: 'before' });
  const realHistory = path.join(project, 'assets', 'nearby');
  const history = path.join(project, '.akari', 'history');
  await cp(history, realHistory, { recursive: true });
  await rm(history, { recursive: true });
  await symlink(realHistory, history, 'dir');
  assert.deepEqual(await listHistory(project), []);
  await assert.rejects(() => snapshotHistory({ projectDir: project, label: 'later' }), /symbolic link/u);
  await assert.rejects(() => restoreHistory(project, entry.id), /symbolic link/u);
  assert.deepEqual(await readdir(realHistory), [entry.id]);
});

test('履歴一覧では整理せず、保存後も履歴の形式と目印を持つ世代だけを整理する', async (t) => {
  const { project, cleanupRoot } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true }));
  const history = path.join(project, '.akari', 'history');
  const ids = [];
  for (let i = 0; i < 101; i++) {
    const entry = await snapshotHistory({ projectDir: project, label: 'save', now: new Date(i), keep: 101 });
    ids.push(entry.id);
  }
  const unrelated = path.join(history, '000-assets');
  const incomplete = path.join(history, '1900-01-01T00-00-00-000Z-assets');
  await mkdir(unrelated);
  await mkdir(incomplete);
  await writeFile(path.join(unrelated, 'meta.json'), await readFile(path.join(history, ids[0], 'meta.json')));

  assert.equal((await listHistory(project)).length, 101);
  assert.ok(existsSync(path.join(history, ids[0])));
  await snapshotHistory({ projectDir: project, label: 'new' });
  assert.equal((await listHistory(project)).length, 100);
  assert.equal(existsSync(path.join(history, ids[0])), false);
  assert.ok(existsSync(unrelated));
  assert.ok(existsSync(incomplete));
});

test('古くても回収できない注釈ロックは期限内に 409 になる', async (t) => {
  const { project, cleanupRoot } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true }));
  const reviewPath = path.join(project, 'review.json');
  const lock = `${reviewPath}.lock`;
  await mkdir(lock);
  await writeFile(path.join(lock, 'keep'), 'keep');
  await utimes(lock, new Date(0), new Date(0));

  const moduleUrl = new URL('../src/annotations.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { withReviewLock } from ${JSON.stringify(moduleUrl)};
    try {
      await withReviewLock(process.argv[1], () => { throw new Error('lock acquired'); }, { waitMs: 75 });
    } catch (error) {
      console.log(error.status);
    }
  `, reviewPath], { timeout: 5000, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), '409');
  assert.equal(await readFile(path.join(lock, 'keep'), 'utf8'), 'keep');
});

test('lint で拒否された全体 PUT は履歴を残さず、成功時は元の状態を 1 世代だけ残す', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const history = path.join(env.project, '.akari', 'history');
  const editPath = path.join(env.project, 'edit.json');
  const before = await readFile(editPath, 'utf8');
  const bad = await post(env.base, '/api/edit.json', {}, { method: 'PUT' });
  assert.equal(bad.status, 422, await bad.text());
  assert.equal(dirCount(history), 0);
  assert.equal(await readFile(editPath, 'utf8'), before);
  const ok = await post(env.base, '/api/item-write', JSON.parse(moveBody(11)));
  const saved = await ok.text();
  assert.equal(ok.status, 200, saved);
  const { snapshot } = JSON.parse(saved);
  assert.equal(dirCount(history), 1);
  assert.equal(await readFile(path.join(history, snapshot.id, 'edit.json'), 'utf8'), before);
});

test('通常の項目変更と一括変更は本編・追加映像・動く部品の種類を照合する', async (t) => {
  const env = await makeServer(t, { lint: false, mutateEdit: edit => { delete findItem(edit, 'layer-edit').locked; } });
  if (!env) return;
  const before = await readFile(path.join(env.project, 'edit.json'), 'utf8');
  for (const [kind, itemId] of [['layer', 'cut-edit'], ['cut', 'layer-edit'], ['layer', 'overlay-edit']]) {
    const command = { kind, itemId, patch: { transform: { x: 51, y: 2 } } };
    for (const [route, body] of [['/api/item-write', command], ['/api/item-write-batch', { writes: [command] }]]) {
      const res = await post(env.base, route, body);
      assert.equal(res.status, 422, await res.text());
    }
  }
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), before);
});

test('旧形式では未対応のキーフレームと移動の一括指定を拒否する', async () => {
  const { normalizeItemWriteBatchRequest, planPreviewItemWriteBatch } = await import('../src/item-write.mjs');
  const editText = JSON.stringify({ overlays: [{ id: 'overlay-edit', html: 'overlays/plain.html' }] });
  const commands = normalizeItemWriteBatchRequest({ writes: [{
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 51, y: 2 }, xyKeyframes: [] },
  }] });
  assert.throws(() => planPreviewItemWriteBatch({ editText, commands }), /version 2/u);
});

test('録音終了で manifest の保存失敗を返し、再送しても end は一度だけ記録する', async (t) => {
  const { __testing } = await import('../src/server.mjs');
  const { project: rootDir, cleanupRoot } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true }));
  const { id: sessionId } = __testing.startReviewSession({ rootDir, timelineT: 0, playing: false });
  const session = path.join(rootDir, 'review', 'sessions', sessionId);
  const request = { rootDir, sessionId, endedAt: '2026-12-18T00:00:00Z', recT: 1, timelineT: 2 };
  const failure = new Error('manifest rename failed');
  const originalRename = fs.renameSync;
  const rename = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === path.join(session, 'session.json')) throw failure;
    return originalRename(source, destination);
  });
  const failed = __testing.endReviewSession(request);
  rename.mock.restore();
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, failure.message);
  assert.equal(__testing.endReviewSession(request).status, 200);
  assert.equal(__testing.endReviewSession(request).status, 200);
  const events = (await readFile(path.join(session, 'events.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.filter(event => event.type === 'end'), [{ recT: 1, type: 'end', timelineT: 2 }]);
  assert.equal(JSON.parse(await readFile(path.join(session, 'session.json'), 'utf8')).endedAt, request.endedAt);
});

test('旧断片 API とロックした子を含むグループの変更・削除を拒否し、複製を許す', async (t) => {
  const env = await makeServer(t, {
    lint: false,
    mutateEdit: edit => {
      const track = edit.tracks.find(entry => entry.items.some(item => item.id === 'overlay-edit'));
      const child = track.items[0];
      child.locked = true;
      child.hidden = true;
      track.items = [
        { ...child, id: 'locked-overlay', hidden: false },
        { id: 'locked-parent', at: 0, duration: 90, source: { kind: 'group' }, items: [child] },
      ];
    },
  });
  if (!env) return;
  const fragmentPath = path.join(env.project, 'overlays', 'plain.html');
  const before = await readFile(fragmentPath, 'utf8');
  const move = { kind: 'overlay', itemId: 'locked-parent', patch: { transform: { x: 23, y: 5 } } };
  for (const [route, method, body] of [
    ['/api/overlay-html', 'PUT', { id: 'locked-overlay', html: '<div class="plain">書き換え</div>' }],
    ['/api/item-write', 'POST', move],
    ['/api/item-write', 'POST', { kind: move.kind, itemId: move.itemId, delete: true }],
    ['/api/item-write-batch', 'POST', { writes: [move] }],
  ]) {
    const res = await post(env.base, route, body, { method });
    assert.equal(res.status, 422, await res.text());
  }
  assert.equal(await readFile(fragmentPath, 'utf8'), before);
  const duplicate = await post(env.base, '/api/item-write', { ...move, patch: { ...move.patch, duplicate: true } });
  assert.equal(duplicate.status, 200, await duplicate.text());
  assert.ok(findItem(await readEdit(env.project), 'locked-parent-copy-1'));
});

test('表示文字が残っても部分装飾が消える字幕編集は拒否する', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const captionsPath = path.join(env.project, 'captions.json');
  const captions = JSON.parse(await readFile(captionsPath, 'utf8'));
  Object.assign(captions.captions[0], {
    text: '前装飾後',
    display_text: '前装飾後',
    runs: [{ from: 1, to: 3, role: 'emphasis' }],
  });
  const before = JSON.stringify(captions);
  await writeFile(captionsPath, before);
  const res = await post(env.base, '/api/caption-write', { captionId: 'c-0001', patch: { text: '前後' } });
  assert.equal(res.status, 422, await res.text());
  assert.equal(await readFile(captionsPath, 'utf8'), before);
});

test('入れ子のライブラリ断片を実体化して対象の参照だけを差し替える', async (t) => {
  const { project, cleanupRoot } = await makeProject();
  t.after(() => rm(cleanupRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const libraryHome = path.join(cleanupRoot, 'library');
  const libPath = 'assets/overlay/sample-fragment/fragment.html';
  const originalHtml = '<div class="plain">ライブラリ</div>';
  const libraryFile = path.join(libraryHome, libPath);
  await mkdir(path.dirname(libraryFile), { recursive: true });
  await writeFile(libraryFile, originalHtml);
  await mkdir(path.join(project, '.akari'), { recursive: true });
  await writeFile(path.join(project, '.akari', 'asset-references.json'),
    JSON.stringify({ version: 0, references: [{ category: 'overlay', id: 'sample-fragment' }] }));
  const edit = await readEdit(project);
  const track = edit.tracks.find(entry => entry.items.some(item => item.id === 'overlay-edit'));
  const child = track.items[0];
  child.source.path = libPath;
  track.items = [
    { id: 'group-nested', at: 0, duration: 90, source: { kind: 'group' }, items: [child] },
    { ...child, id: 'same-library' },
  ];
  await writeFile(path.join(project, 'edit.json'), JSON.stringify(edit));

  const env = await startServer(t, project, { env: { AKARI_HOME: libraryHome }, lint: false });
  if (!env) return;
  const result = await post(env.base, '/api/item-write', {
    itemId: child.id, patch: { html: '<div class="plain">編集後</div>' },
  });
  assert.equal(result.status, 200, await result.text());
  const saved = await readEdit(project);
  const editedPath = findItem(saved, child.id).source.path;
  assert.notEqual(editedPath, libPath);
  assert.match(await readFile(path.join(project, editedPath), 'utf8'), /編集後/u);
  assert.equal(findItem(saved, 'same-library').source.path, libPath);
  assert.equal(await readFile(libraryFile, 'utf8'), originalHtml);
});

test('断片の期待ハッシュが古い場合はどちらの API でも先の編集を維持する', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const fragmentPath = path.join(env.project, 'overlays', 'plain.html');
  const old = await fileHash(fragmentPath);
  const itemBody = (text, transform) => ({
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: `<div class="plain">${text}</div>`, ...transform },
  });
  const first = await post(env.base, '/api/item-write', itemBody('先に保存'), {
    headers: { 'x-akari-expected-fragment-hash': old },
  });
  assert.equal(first.status, 200, await first.text());
  const saved = await readFile(fragmentPath, 'utf8');
  const editBefore = await readFile(path.join(env.project, 'edit.json'), 'utf8');

  for (const [route, method, body] of [
    ['/api/overlay-html', 'PUT', { id: 'overlay-edit', html: '<div class="plain">古い候補</div>' }],
    ['/api/item-write', 'POST', itemBody('古い候補', { transform: { x: 9, y: 1 } })],
  ]) {
    const res = await post(env.base, route, body, { method, headers: { 'x-akari-expected-fragment-hash': old } });
    const raw = await res.text();
    assert.equal(res.status, 409, raw);
    assert.deepEqual(JSON.parse(raw).files, ['overlays/plain.html']);
  }
  assert.equal(await readFile(fragmentPath, 'utf8'), saved);
  assert.equal(await readFile(path.join(env.project, 'edit.json'), 'utf8'), editBefore);
  const malformed = await post(env.base, '/api/item-write', itemBody('間違ったハッシュ'), {
    headers: { 'x-akari-expected-fragment-hash': 'xyz' },
  });
  assert.equal(malformed.status, 400, await malformed.text());
});

test('録音の音声 API は audio 型の要求だけを受け付ける', async (t) => {
  const env = await makeServer(t, { lint: false });
  if (!env) return;
  const started = await post(env.base, '/api/review/start', { timelineT: 0, playing: false });
  assert.equal(started.status, 200);
  const { id } = await started.json();
  const wav = await readFile(path.join(env.project, 'review', 'sessions', id, 'audio.wav'));
  const route = `/api/review/${id}/audio`;
  for (const contentType of ['application/octet-stream', 'video/webm', 'text/plain', 'audio/']) {
    const res = await rawRequest(env.port, {
      route, method: 'POST', headers: { 'content-type': contentType }, body: wav,
    });
    assert.equal(res.status, 415, `${contentType}: ${res.text}`);
  }
  const res = await rawRequest(env.port, {
    route, method: 'POST', headers: { 'content-type': 'audio/wav; codecs=1' }, body: wav,
  });
  assert.equal(res.status, 200, res.text);
});

test('IPv6 の起動表示は実際に開ける角括弧つきの URL になる', { timeout: 20_000 }, async (t) => {
  const { project, cleanupRoot } = await makeProject();
  const child = spawn(process.execPath, [path.join(packageRoot, 'src', 'server.mjs'), project,
    '--host', '::1', '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => {
    child.kill();
    await exited;
    await rm(cleanupRoot, { recursive: true, force: true });
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const url = await Promise.race([exited.then(() => null), new Promise(resolve => {
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const match = stdout.match(/http:\/\/[^\s]+/u);
      if (match) resolve(match[0]);
    });
  })]);
  if (!url && /EADDRNOTAVAIL|EAFNOSUPPORT/u.test(stderr)) return t.skip('IPv6 loopback is unavailable');
  assert.match(url ?? stderr, /^http:\/\/\[::1\]:[1-9]\d*$/u);
  const res = await fetch(`${url}/api/raw-edit.json`);
  assert.equal(res.status, 200);
});
