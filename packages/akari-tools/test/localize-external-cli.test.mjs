import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { runLocalizeExternalCli } from '../bin/localize-external.mjs';

const run = promisify(execFile);
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const editLintCli = join(packageRoot, '..', 'edit-lint', 'bin', 'edit-lint.mjs');

const LOCAL_SERVER_AVAILABLE = await new Promise((resolveAvailable) => {
  const probe = createServer();
  probe.once('error', () => resolveAvailable(false));
  probe.listen(0, '127.0.0.1', () => probe.close(() => resolveAvailable(true)));
});
const serverTest = LOCAL_SERVER_AVAILABLE
  ? test
  : (name, fn) => test(name, { skip: 'sandbox cannot bind a localhost fixture server' }, fn);

const EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [{
    id: 'visual',
    lane: 'visual',
    items: [{ id: 'part', at: 0, duration: 30, source: { kind: 'html', path: 'overlays/part.html' } }],
  }],
};

function sink() {
  const chunks = [];
  return { chunks, write: (text) => { chunks.push(text); } };
}

async function withServer(respond, callback) {
  const server = createServer((request, response) => respond(request, response));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await callback({ port, origin: `http://127.0.0.1:${port}` });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function fixtureResponder(payloads) {
  return (request, response) => {
    const payload = payloads[request.url];
    if (!payload) {
      response.writeHead(404, { 'content-type': 'text/plain' });
      response.end('missing');
      return;
    }
    response.writeHead(200, { 'content-type': payload.type });
    response.end(Buffer.from(payload.body));
  };
}

async function createProject(t, origin) {
  const root = await mkdtemp(join(tmpdir(), 'akari-localize-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.akari'), { recursive: true });
  await mkdir(join(root, 'overlays'), { recursive: true });
  await writeFile(join(root, 'edit.json'), `${JSON.stringify(EDIT, null, 2)}\n`);
  // 外部参照 3 種: 画像（img src）・CSS の url()・CSS ファイルの中の @font-face url()。
  await writeFile(join(root, 'overlays', 'part.html'),
    `<div style="position:absolute;inset:0;background-image:url(${origin}/img/bg.png)">`
    + `<img src="${origin}/img/logo.png" alt=""><link rel="stylesheet" href="theme.css"></div>`);
  await writeFile(join(root, 'overlays', 'theme.css'),
    `@font-face{font-family:T;src:url(${origin}/font/t.woff2) format("woff2")}\n`);
  return root;
}

const PAYLOADS = {
  '/img/logo.png': { type: 'image/png', body: 'logo-bytes' },
  '/img/bg.png': { type: 'image/png', body: 'background-bytes' },
  '/font/t.woff2': { type: 'font/woff2', body: 'font-bytes' },
};

function lint(project, env = {}) {
  const result = spawnSync(process.execPath, [editLintCli, project, '--json'], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function externalConditions(findings) {
  return findings.flatMap((finding) => (finding.details?.conditions ?? []))
    .filter((condition) => /external/u.test(condition));
}

serverTest('dry-run lists the external references and fetches nothing', async (t) => {
  await withServer(fixtureResponder(PAYLOADS), async ({ origin }) => {
    const project = await createProject(t, origin);
    const out = sink();
    const err = sink();
    const code = await runLocalizeExternalCli([project, '--json'], {
      stdout: out, stderr: err,
      fetchImpl: async () => { throw new Error('dry-run must not fetch'); },
    });
    assert.equal(code, 0, err.chunks.join(''));
    const summary = JSON.parse(out.chunks.join(''));
    assert.equal(summary.mode, 'dry-run');
    assert.deepEqual(summary.references.map((reference) => reference.url.replace(origin, '')).sort(),
      ['/font/t.woff2', '/img/bg.png', '/img/logo.png']);
    assert.deepEqual(summary.rewritten, []);
    // 何も書き出さない。
    await assert.rejects(stat(join(project, 'assets')));
    assert.match(await readFile(join(project, 'overlays', 'part.html'), 'utf8'), /https?:\/\//u);
  });
});

serverTest('--apply imports, rewrites to relative paths, and records an unknown-license ledger', async (t) => {
  await withServer(fixtureResponder(PAYLOADS), async ({ origin }) => {
    const project = await createProject(t, origin);

    // 取り込み前は外部参照で全体 OSR。
    assert.equal(lint(project).exportGate.engine, 'osr');

    const out = sink();
    const err = sink();
    const code = await runLocalizeExternalCli([project, '--apply', '--allow-http', '--json'], { stdout: out, stderr: err });
    assert.equal(code, 0, err.chunks.join(''));
    const summary = JSON.parse(out.chunks.join(''));
    assert.equal(summary.mode, 'apply');
    assert.equal(summary.applied_count, 3);
    assert.equal(summary.failure_count, 0);
    assert.equal(summary.ledger, 'assets/external/INDEX.json');

    const host = `127.0.0.1_${new URL(origin).port}`;
    const ledger = JSON.parse(await readFile(join(project, 'assets', 'external', 'INDEX.json'), 'utf8'));
    assert.equal(ledger.items.length, 3);
    for (const item of ledger.items) {
      assert.equal(item.license, 'unknown');
      assert.equal(item.origin, 'external-url');
      assert.ok(item.path.startsWith(`assets/external/${host}/`));
      assert.match(item.sha256, /^[0-9a-f]{64}$/u);
      assert.match(item.fetched_at, /^\d{4}-\d\d-\d\dT/u);
      const bytes = await readFile(join(project, ...item.path.split('/')));
      assert.equal(bytes.length, item.bytes);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256);
    }
    assert.deepEqual(ledger.items.map((item) => item.url.replace(origin, '')).sort(),
      ['/font/t.woff2', '/img/bg.png', '/img/logo.png']);

    const html = await readFile(join(project, 'overlays', 'part.html'), 'utf8');
    const css = await readFile(join(project, 'overlays', 'theme.css'), 'utf8');
    assert.match(html, new RegExp(`src="../assets/external/${host}/img/logo\\.png"`, 'u'));
    assert.match(html, new RegExp(`url\\(../assets/external/${host}/img/bg\\.png\\)`, 'u'));
    assert.match(css, new RegExp(`url\\(../assets/external/${host}/font/t\\.woff2\\)`, 'u'));
    // 元の URL はコメントで残る（生の `https://` は残さない）。
    assert.match(html, /akari external: http:\\\/\\\/127\.0\.0\.1/u);
    assert.doesNotMatch(html, /https?:\/\//u);
    assert.doesNotMatch(css, /https?:\/\//u);

    // 取り込み後: 外部参照の finding が消え、予告は gpu、license-unknown の warning が 1 件。
    const after = lint(project);
    assert.equal(after.verdict, 'pass');
    assert.equal(after.exportGate.engine, 'gpu');
    assert.deepEqual(after.findings.filter((finding) => finding.check?.startsWith('v2.export-')
      && finding.check !== 'v2.export-engine'), []);
    assert.deepEqual(externalConditions(after.findings), []);
    const unknown = after.findings.filter((finding) => finding.check === 'assets.external-license-unknown');
    assert.equal(unknown.length, 1);
    assert.equal(unknown[0].severity, 'warning');
    assert.equal(unknown[0].details.count, 3);

    // もう一度走らせても何も変えない（冪等）。
    const again = sink();
    const secondCode = await runLocalizeExternalCli([project, '--apply', '--allow-http', '--json'], {
      stdout: again, stderr: sink(),
      fetchImpl: async () => { throw new Error('already localized'); },
    });
    assert.equal(secondCode, 0);
    const second = JSON.parse(again.chunks.join(''));
    assert.equal(second.references.length, 0);
    assert.deepEqual(second.rewritten, []);
    assert.equal(await readFile(join(project, 'overlays', 'part.html'), 'utf8'), html);
  });
});

serverTest('a text/html response is refused and the reference is left untouched', async (t) => {
  await withServer(fixtureResponder({
    '/img/logo.png': { type: 'text/html', body: '<html></html>' },
    '/img/bg.png': PAYLOADS['/img/bg.png'],
    '/font/t.woff2': PAYLOADS['/font/t.woff2'],
  }), async ({ origin }) => {
    const project = await createProject(t, origin);
    const out = sink();
    const err = sink();
    const code = await runLocalizeExternalCli([project, '--apply', '--allow-http', '--json'], { stdout: out, stderr: err });
    assert.equal(code, 1);
    const summary = JSON.parse(out.chunks.join(''));
    const failure = summary.failures.find((entry) => entry.url.endsWith('/logo.png'));
    assert.equal(failure.reason, 'html');
    const html = await readFile(join(project, 'overlays', 'part.html'), 'utf8');
    assert.match(html, new RegExp(`src="${origin}/img/logo\\.png"`, 'u'));
    assert.match(err.chunks.join(''), /logo\.png/u);
    // 取り込めた CSS の url() は書き換わっている（失敗した 1 件だけ元のまま）。
    assert.match(html, /url\(\.\.\/assets\/external\//u);
  });
});

serverTest('http is refused without --allow-http', async (t) => {
  await withServer(fixtureResponder(PAYLOADS), async ({ origin }) => {
    const project = await createProject(t, origin);
    const out = sink();
    const code = await runLocalizeExternalCli([project, '--apply', '--json'], { stdout: out, stderr: sink() });
    assert.equal(code, 1);
    const summary = JSON.parse(out.chunks.join(''));
    assert.ok(summary.failures.every((failure) => failure.reason === 'http-not-allowed'));
    await assert.rejects(stat(join(project, 'assets', 'external', 'INDEX.json')));
  });
});

serverTest('akari tools localize-external goes through bin/tools.mjs', async (t) => {
  await withServer(fixtureResponder(PAYLOADS), async ({ origin }) => {
    const project = await createProject(t, origin);
    const toolsCli = join(packageRoot, 'bin', 'tools.mjs');
    // フィクスチャのサーバーはこのプロセスの中で動くので、子プロセスは非同期に待つ
    // （spawnSync で止めるとサーバーが応答できない）。
    const dry = await run(process.execPath, [toolsCli, 'localize-external', project, '--json']);
    assert.equal(JSON.parse(dry.stdout).references.length, 3);
    const applied = await run(process.execPath, [toolsCli, 'localize-external', project, '--apply', '--allow-http', '--json']);
    assert.equal(JSON.parse(applied.stdout).applied_count, 3);
    const help = await run(process.execPath, [toolsCli, 'localize-external', '--help']);
    assert.match(help.stdout, /akari tools localize-external/u);
  });
});
