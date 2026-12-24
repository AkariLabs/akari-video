import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLocalCliRenderer } from '../src/adapters/local-cli.mjs';
import { AkariClient } from '../src/client/api-client.mjs';
import { startWebEditor } from '../src/server.mjs';
import { TITLE_FRAGMENT_PATH } from '../src/operations.mjs';

const SAMPLE = fileURLToPath(new URL('../../../test-project/', import.meta.url));
const TOKEN = 't'.repeat(24);

async function open(t, options = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'akari-web-editor-'));
  const projectRoot = path.join(directory, 'project');
  cpSync(SAMPLE, projectRoot, { recursive: true });
  const editor = await startWebEditor({ projectRoot, ...options });
  t.after(async () => { await editor.close(); rmSync(directory, { recursive: true, force: true, maxRetries: 5 }); });
  const client = new AkariClient({ url: editor.url, token: options.env?.AKARI_WEB_EDITOR_TOKEN, actor: { kind: 'ai', name: 'test' } });
  return { directory, editPath: path.join(projectRoot, 'edit.json'), projectRoot, editor, client };
}

async function until(read, what) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out: ${what}`);
}

test('共通 API の編集はファイルに残り、古い版の保存は何も書かずに拒否する', async t => {
  const { client, editPath, projectRoot } = await open(t);
  const { revision } = await client.project();
  const saved = await client.operate(revision, [
    { type: 'trim', id: 'cut-1', duration: 90 },
    { type: 'add-text', at: 0, duration: 60, text: '見出し' },
  ]);
  assert.equal(saved.project.view.durationFrames, 240);
  assert.equal((await client.project()).revision, saved.revision);
  assert.ok(existsSync(path.join(projectRoot, TITLE_FRAGMENT_PATH)));

  const bytes = readFileSync(editPath);
  await assert.rejects(client.operate(revision, [{ type: 'trim', id: 'cut-1', duration: 30 }]),
    error => error.status === 409 && error.code === 'conflict' && error.revision === saved.revision);
  await assert.rejects(client.operate(undefined, [{ type: 'trim', id: 'cut-1', duration: 30 }]), { status: 400 });
  assert.deepEqual(readFileSync(editPath), bytes);

  // 同じ版からの同時の保存は、片方だけが通る。
  const results = await Promise.allSettled([60, 70].map(duration =>
    client.operate(saved.revision, [{ type: 'trim', id: 'cut-1', duration }])));
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
});

test('ファイルを直接変えると、開いている画面へ知らせる', async t => {
  const { client, editPath, editor } = await open(t);
  const abort = new AbortController();
  t.after(() => abort.abort());
  const response = await fetch(`${editor.url}/akari/v0/events`, { signal: abort.signal });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  assert.match((await reader.read()).value, /event: hello/u);
  writeFileSync(editPath, readFileSync(editPath, 'utf8').replace('"gain_db": -18', '"gain_db": -20'));
  assert.match((await reader.read()).value, /event: project[\s\S]*"kind":"file"/u);
  assert.equal((await client.changes()).changes[0].actor.kind, 'file');
});

test('プレビューは同じ origin で中継し、鍵があれば全部の入口で求める', async t => {
  const { client, editor } = await open(t, { env: { ...process.env, AKARI_WEB_EDITOR_TOKEN: TOKEN } });
  const status = async (route, init) => (await fetch(editor.url + route, { redirect: 'manual', ...init })).status;
  for (const route of ['/index.html', '/source.mp4', '/api/raw-edit.json', '/akari/v0/project', '/editor/editor.mjs']) {
    assert.equal(await status(route), 401, route);
    assert.equal(await status(route, { headers: { authorization: `Bearer ${TOKEN}` } }), 200, route);
  }
  assert.match(await (await fetch(`${editor.url}/editor/`)).text(), /id="login"/u);
  assert.equal((await client.project()).view.fps, 30);
  const range = await fetch(`${editor.url}/source.mp4`, { headers: { authorization: `Bearer ${TOKEN}`, range: 'bytes=0-9' } });
  assert.equal(range.status, 206);
  assert.equal((await range.arrayBuffer()).byteLength, 10);
});

test('書き出しは検査に通ったときだけ始まり、版の違いは失敗にする', async t => {
  const scripts = mkdtempSync(path.join(os.tmpdir(), 'akari-web-editor-cli-'));
  t.after(() => rmSync(scripts, { recursive: true, force: true }));
  const lint = path.join(scripts, 'lint.mjs');
  const render = path.join(scripts, 'render.mjs');
  writeFileSync(lint, "import fs from 'node:fs'; if (fs.existsSync(process.argv[2] + '/fail')) { console.log('NG'); process.exit(1); }");
  writeFileSync(render, `
import crypto from 'node:crypto'; import fs from 'node:fs';
const root = process.argv[2];
console.log('PROGRESS frame=1 total=2');
fs.mkdirSync(root + '/.akari', { recursive: true }); fs.mkdirSync(root + '/exports', { recursive: true });
fs.writeFileSync(root + '/exports/a.mp4', '0123456789');
const sha256 = fs.existsSync(root + '/stale') ? 'x' : crypto.createHash('sha256').update(fs.readFileSync(root + '/edit.json')).digest('hex');
fs.writeFileSync(root + '/.akari/render.json', JSON.stringify({ inputs: { 'edit.json': { sha256 } },
  artifacts: [{ path: 'exports/a.mp4' }], verify: { measured: { frame_count: 300 } } }));`);
  const { client, editor, projectRoot } = await open(t, {
    createRenderer: options => createLocalCliRenderer({ ...options, commands: { lint, render } }),
  });
  const { revision } = await client.project();
  const finish = async () => {
    const { job } = await client.render(revision);
    return until(async () => { const current = (await client.renderJob(job.id)).job; return current.finishedAt && current; }, 'render');
  };
  await assert.rejects(client.render(`sha256:${'0'.repeat(64)}`), { status: 409, code: 'conflict' });
  const done = await finish();
  assert.deepEqual([done.status, done.output, done.measured.frame_count], ['done', 'exports/a.mp4', 300]);
  const part = await fetch(`${editor.url}/akari/v0/renders/${done.id}/output`, { headers: { range: 'bytes=2-4' } });
  assert.deepEqual([part.status, await part.text()], [206, '234']);
  writeFileSync(path.join(projectRoot, 'stale'), '');
  assert.equal((await finish()).status, 'failed');
  writeFileSync(path.join(projectRoot, 'fail'), '');
  assert.match((await finish()).error, /NG/u);
});
