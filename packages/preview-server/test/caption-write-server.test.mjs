import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const packageRoot = path.resolve(import.meta.dirname, '..');
const sourceMedia = path.resolve(packageRoot, '..', '..', 'test-project', 'source.mp4');

function baseEdit() {
  return {
    version: 2,
    output: { width: 1280, height: 720, fps: 30 },
    sources: [{ id: 'main', path: 'assets/source.mp4' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'cut-1', at: 0, duration: 300, source: { kind: 'media', src: 'main', in: 0, out: 10 } },
      ] },
      { id: 'v2', lane: 'visual', items: [
        { id: 'captions', name: '字幕', at: 0, duration: 300, items: [],
          source: { kind: 'captions', path: 'captions.json' } },
      ] },
    ],
  };
}

function baseCaptions() {
  return {
    default_text_style: { size_px: 40 },
    captions: [
      { id: 'c-0001', start: 0, end: 2, text: '前の字幕', speaker: null, sourceRef: null, edited: false },
      { id: 'c-0002', start: 2, end: 4, text: '二番目', speaker: null, sourceRef: null, edited: false },
    ],
  };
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

async function waitForServer(url, timeoutMs = 15000) {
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

async function makeProject(t, { captions = baseCaptions(), lint = false } = {}) {
  const project = await mkdtemp(path.join(os.tmpdir(), 'akari-caption-write-'));
  await mkdir(path.join(project, 'assets'), { recursive: true });
  await copyFile(sourceMedia, path.join(project, 'assets', 'source.mp4'));
  await writeFile(path.join(project, 'edit.json'), `${JSON.stringify(baseEdit(), null, 2)}\n`);
  await writeFile(path.join(project, 'captions.json'), `${JSON.stringify(captions, null, 2)}\n`);
  const port = await freePort();
  const child = spawn(process.execPath, [
    path.join(packageRoot, 'src', 'server.mjs'), project, '--port', String(port),
    ...(lint ? [] : ['--no-lint']),
  ], { cwd: packageRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => child.once('exit', resolve));
    }
    await rm(project, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  await waitForServer(`${base}/api/summary`);
  return { project, base, child, stderr: () => stderr };
}

function postCaption(base, body) {
  return fetch(`${base}/api/caption-write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function history(base) {
  const response = await fetch(`${base}/api/edit-history`);
  assert.equal(response.status, 200);
  return (await response.json()).entries;
}

async function readCaption(project, id) {
  const root = JSON.parse(await readFile(path.join(project, 'captions.json'), 'utf8'));
  return (Array.isArray(root) ? root : root.captions).find(cue => cue.id === id);
}

test('字幕の書き込みは履歴に 1 手残り、Undo で戻せる。PUT も同じ関門を通る', async t => {
  const env = await makeProject(t);
  const beforeText = await readFile(path.join(env.project, 'captions.json'), 'utf8');
  const historyBefore = await history(env.base);

  const moved = await postCaption(env.base, {
    captionId: 'c-0001',
    patch: { cuePosition: { anchor: 'tl', position: { x: 0.25, y: 0.4 } } },
  });
  const movedBody = await moved.json();
  assert.equal(moved.status, 200, JSON.stringify(movedBody));
  assert.equal(movedBody.changed, true);
  assert.equal((await readCaption(env.project, 'c-0001')).text_style.text_anchor, 'tl');
  assert.deepEqual((await readCaption(env.project, 'c-0001')).text_style.position, { x: 0.25, y: 0.4 });

  const historyAfter = await history(env.base);
  assert.equal(historyAfter.length, historyBefore.length + 1, '1 回の保存で 1 世代だけ残す');
  const snapshot = await readFile(path.join(env.project, '.akari', 'history', historyAfter[0].id, 'captions.json'), 'utf8');
  assert.equal(snapshot, beforeText, '直前の captions.json が退避される');
  assert.match(historyAfter[0].label, /字幕/u);

  const text = await postCaption(env.base, { captionId: 'c-0001', patch: { text: '直した字幕' } });
  assert.equal(text.status, 200, await text.text());
  assert.equal((await readCaption(env.project, 'c-0001')).text, '直した字幕');
  const historyAfterText = await history(env.base);
  assert.equal(historyAfterText.length, historyAfter.length + 1);

  const restore = await fetch(`${env.base}/api/edit-history/restore`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: historyAfterText[0].id }),
  });
  assert.equal(restore.status, 200, await restore.text());
  assert.equal((await readCaption(env.project, 'c-0001')).text, '前の字幕', '文字の変更だけを 1 手戻す');
  assert.deepEqual((await readCaption(env.project, 'c-0001')).text_style.position, { x: 0.25, y: 0.4 });

  const restoreMove = await fetch(`${env.base}/api/edit-history/restore`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: historyAfter[0].id }),
  });
  assert.equal(restoreMove.status, 200, await restoreMove.text());
  const reverted = await readCaption(env.project, 'c-0001');
  assert.equal(reverted.text, '前の字幕');
  assert.equal(reverted.text_style, undefined);

  const beforePutHistory = (await history(env.base)).length;
  const put = await fetch(`${env.base}/api/captions.json`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ captions: [
      { id: 'c-0001', start: 0, end: 2, text: 'PUT 更新', speaker: null, sourceRef: null, edited: false },
    ] }),
  });
  assert.equal(put.status, 200, await put.text());
  assert.equal((await readCaption(env.project, 'c-0001')).text, 'PUT 更新');
  assert.equal((await history(env.base)).length, beforePutHistory + 1, 'PUT も履歴に 1 世代残す');
});

test('字幕の対象指定書き込みは最新の captions.json に適用し、外部編集を消さない', async t => {
  const env = await makeProject(t);
  const file = path.join(env.project, 'captions.json');
  const external = JSON.parse(await readFile(file, 'utf8'));
  external.captions[1].text = '外部で直した二番目';
  external.captions.push({
    id: 'c-0003', start: 4, end: 6, text: '外部で追加', speaker: null, sourceRef: null, edited: false,
  });
  const externalText = `${JSON.stringify(external, null, 2)}\n`;
  await writeFile(file, externalText);

  const response = await postCaption(env.base, { captionId: 'c-0001', patch: { text: '新しい一番目' } });
  assert.equal(response.status, 200, await response.text());
  assert.equal((await readCaption(env.project, 'c-0001')).text, '新しい一番目');
  assert.equal((await readCaption(env.project, 'c-0002')).text, '外部で直した二番目');
  assert.equal((await readCaption(env.project, 'c-0003')).text, '外部で追加');
  const latestHistory = (await history(env.base))[0];
  const snapshot = await readFile(path.join(env.project, '.akari', 'history', latestHistory.id, 'captions.json'), 'utf8');
  assert.equal(snapshot, externalText, '外部編集後の状態が 1 手前として退避される');
});

test('字幕の記法（runs）を壊さず更新し、空文字は行の削除として扱う', async t => {
  const captions = {
    default_text_style: { size_px: 40 },
    captions: [
      {
        id: 'c-0001', start: 0, end: 2, text: '装飾つき', display_text: '装飾つき',
        speaker: null, sourceRef: null, edited: false,
        runs: [{ from: 0, to: 2, role: 'emphasis' }],
      },
    ],
  };
  const env = await makeProject(t, { captions });
  const updated = await postCaption(env.base, { captionId: 'c-0001', patch: { text: '装飾つき!' } });
  assert.equal(updated.status, 200, await updated.text());
  const cue = await readCaption(env.project, 'c-0001');
  assert.equal(cue.text, '装飾つき!');
  assert.equal(cue.display_text, '装飾つき!');
  assert.equal(cue.runs.length, 1);
  assert.equal(cue.runs[0].from, 0);
  assert.equal(cue.runs[0].to, 2);

  const removed = await postCaption(env.base, { captionId: 'c-0001', patch: { text: '   ' } });
  assert.equal(removed.status, 200, await removed.text());
  assert.equal(await readCaption(env.project, 'c-0001'), undefined);
});

test('不正な字幕書き込みは拒否し、lint が通らない候補は書かずに 422 を返す', async t => {
  const env = await makeProject(t);
  const before = await readFile(path.join(env.project, 'captions.json'), 'utf8');

  const unknown = await postCaption(env.base, { captionId: 'c-0001', patch: { html: '<b>x</b>' } });
  assert.equal(unknown.status, 400);
  const missing = await postCaption(env.base, { captionId: 'missing', patch: { text: 'x' } });
  assert.equal(missing.status, 404, await missing.text());
  const invalidWidth = await postCaption(env.base, {
    captionId: 'c-0001',
    patch: { plateTransform: { captionIds: ['c-0001'], wrapWidthPct: 150 } },
  });
  assert.equal(invalidWidth.status, 400);
  assert.equal(await readFile(path.join(env.project, 'captions.json'), 'utf8'), before);

  const invalidCaptions = baseCaptions();
  invalidCaptions.captions[1].text = '';
  const lintEnv = await makeProject(t, { captions: invalidCaptions, lint: true });
  const lintBefore = await readFile(path.join(lintEnv.project, 'captions.json'), 'utf8');
  const rejected = await postCaption(lintEnv.base, { captionId: 'c-0001', patch: { text: 'lint 確認' } });
  const rejectedBody = await rejected.json();
  assert.equal(rejected.status, 422, `${JSON.stringify(rejectedBody)}\n${lintEnv.stderr()}`);
  assert.equal(rejectedBody.error, 'Lint failed');
  assert.equal(await readFile(path.join(lintEnv.project, 'captions.json'), 'utf8'), lintBefore);
});
