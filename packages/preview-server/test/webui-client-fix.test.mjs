// Web UI プレビューの画面側の直しに要るサーバーの振る舞い（保存の応答が返す履歴の状態・通知の操作 ID、
// 字幕の表示文字と装飾を消す書き込みの拒否、ロック中の対象への書き込みの拒否、録音の終了）を、
// 実際のサーバーを起動して固定する。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const packageRoot = path.resolve(import.meta.dirname, '..');
const fixtureRoot = path.join(packageRoot, 'fixtures', 'v2-object-tree-put');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');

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

async function makeServer(t, { mutateEdit, captions, env } = {}) {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), 'akari-client-fix-'));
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
  if (captions) await writeFile(path.join(project, 'captions.json'), `${JSON.stringify(captions, null, 2)}\n`);
  let port;
  try { port = await freePort(); }
  catch (error) {
    if (error?.code === 'EPERM') {
      t.skip('local TCP listener is unavailable in this sandbox');
      await rm(cleanupRoot, { recursive: true, force: true });
      return null;
    }
    throw error;
  }
  const child = spawn(process.execPath, [
    path.join(packageRoot, 'src', 'server.mjs'), project, '--port', String(port), '--no-lint',
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AKARI_LANG: 'ja', ...(env ?? {}) } });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    await rm(cleanupRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/summary`);
  return { base, port, project, stderr: () => stderr };
}

function post(base, route, body, headers = {}) {
  return fetch(`${base}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

async function historyCount(base) {
  const response = await fetch(`${base}/api/edit-history`);
  return (await response.json()).entries.length;
}

/** WebSocket で通知を受け、条件に合う最初の通知を返す。 */
async function openSocket(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
  const messages = [];
  const waiters = [];
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    messages.push(message);
    for (const waiter of [...waiters]) {
      if (waiter.match(message)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(message);
      }
    }
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return {
    next(match, timeoutMs = 5000) {
      const found = messages.find(match);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const waiter = { match, resolve };
        waiters.push(waiter);
        setTimeout(() => {
          const index = waiters.indexOf(waiter);
          if (index >= 0) {
            waiters.splice(index, 1);
            reject(new Error('timed out waiting for a broadcast'));
          }
        }, timeoutMs);
      });
    },
    close() { socket.close(); },
  };
}

// --- 元に戻す: 保存の応答と通知の操作 ID ---

test('保存の応答は履歴の状態を返し、通知には送った操作 ID が載る（断片 HTML だけの変更は履歴に積まない）', async (t) => {
  const env = await makeServer(t);
  if (!env) return;
  const socket = await openSocket(env.port);
  t.after(() => socket.close());

  const before = await historyCount(env.base);
  const move = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 12, y: 3 } },
  }, { 'x-akari-op-id': 'op-move-1' });
  const moveBody = await move.json();
  assert.equal(move.status, 200, JSON.stringify(moveBody));
  assert.equal(moveBody.history, 'recorded');
  assert.equal(typeof moveBody.snapshot?.id, 'string');
  const moveBroadcast = await socket.next(message => message.type === 'reload' && message.opId === 'op-move-1');
  assert.equal(moveBroadcast.opId, 'op-move-1');
  assert.equal(await historyCount(env.base), before + 1);

  const text = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { html: '<div class="plain">直した文字</div>' },
  }, { 'x-akari-op-id': 'op-text-1' });
  const textBody = await text.json();
  assert.equal(text.status, 200, JSON.stringify(textBody));
  assert.equal(textBody.history, 'untracked', '断片 HTML だけの変更は履歴の対象外と返す');
  assert.equal(textBody.snapshot, null, '中身の同じ edit.json の世代を積まない');
  assert.equal(await historyCount(env.base), before + 1);
  assert.match(await readFile(path.join(env.project, 'overlays', 'plain.html'), 'utf8'), /直した文字/u);

  const caption = await post(env.base, '/api/caption-write', {
    captionId: 'c-0001', patch: { text: '変更後' },
  }, { 'x-akari-op-id': 'op-caption-1' });
  const captionBody = await caption.json();
  assert.equal(caption.status, 200, JSON.stringify(captionBody));
  assert.equal(captionBody.history, 'recorded');
  await socket.next(message => message.type === 'captions-reload' && message.opId === 'op-caption-1');

  const restore = await post(env.base, '/api/edit-history/restore', { id: captionBody.snapshot.id },
    { 'x-akari-op-id': 'op-restore-1' });
  assert.equal(restore.status, 200);
  await socket.next(message => message.type === 'reload' && message.opId === 'op-restore-1');

  // 形式の違う操作 ID は通知に載せない
  const bad = await post(env.base, '/api/item-write', {
    kind: 'overlay', itemId: 'overlay-edit', patch: { transform: { x: 20, y: 3 } },
  }, { 'x-akari-op-id': 'bad id with spaces' });
  assert.equal(bad.status, 200);
  const badBroadcast = await socket.next(message => message.type === 'reload' && !('opId' in message)
    && message.ts > moveBroadcast.ts);
  assert.equal('opId' in badBroadcast, false);
});
