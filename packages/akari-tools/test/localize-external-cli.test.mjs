import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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

// --- 台帳の path 脱出（`..` / 絶対パス / symlink）は assets/external の外へ書かない ---

const CRAFT_EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [{
    id: 'visual', lane: 'visual',
    items: [{ id: 'part', at: 0, duration: 30, source: { kind: 'html', path: 'overlays/part.html' } }],
  }],
};

const craftedEntry = (path) => ({
  url: 'https://evil.test/x.png',
  path,
  sha256: '00'.repeat(32),
  bytes: 1,
  content_type: 'image/png',
  fetched_at: '2026-01-01T00:00:00.000Z',
  license: 'unknown',
  note: 'crafted',
  origin: 'external-url',
});

async function craftedProject(t, items) {
  const root = await mkdtemp(join(tmpdir(), 'akari-localize-crafted-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'overlays'), { recursive: true });
  await writeFile(join(root, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await writeFile(join(root, 'overlays', 'part.html'), '<img src="https://evil.test/x.png" alt="">');
  await mkdir(join(root, 'assets', 'external'), { recursive: true });
  await writeFile(join(root, 'assets', 'external', 'INDEX.json'),
    `${JSON.stringify({ version: 1, items }, null, 2)}\n`);
  return root;
}

async function applyWithFakeFetch(project) {
  const out = sink();
  const err = sink();
  const code = await runLocalizeExternalCli([project, '--apply', '--json'], {
    stdout: out, stderr: err,
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => 'image/png' },
      arrayBuffer: async () => Buffer.from('fetched-bytes'),
    }),
  });
  return { code, summary: JSON.parse(out.chunks.join('')), stderr: err.chunks.join('') };
}

async function readLedgerPaths(project) {
  return JSON.parse(await readFile(join(project, 'assets', 'external', 'INDEX.json'), 'utf8'))
    .items.map((item) => item.path);
}

test('a ledger path that climbs out with .. never writes outside the project', async (t) => {
  const victimRoot = await mkdtemp(join(tmpdir(), 'akari-localize-victim-'));
  t.after(() => rm(victimRoot, { recursive: true, force: true }));
  const victim = join(victimRoot, 'victim.txt');
  await writeFile(victim, 'original');
  const project = await craftedProject(t, [craftedEntry(`../${basename(victimRoot)}/victim.txt`)]);
  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.equal(await readFile(victim, 'utf8'), 'original');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^assets\/external\/evil\.test\/x(?:-[0-9a-f]{8})?\.png$/u);
  assert.doesNotMatch(paths[0], /\.\./u);
});

test('an absolute ledger path never writes outside the project', async (t) => {
  const victimRoot = await mkdtemp(join(tmpdir(), 'akari-localize-victim-'));
  t.after(() => rm(victimRoot, { recursive: true, force: true }));
  const victim = join(victimRoot, 'victim.txt');
  await writeFile(victim, 'original');
  const project = await craftedProject(t, [craftedEntry(victim)]);
  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.equal(await readFile(victim, 'utf8'), 'original');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^assets\/external\/evil\.test\//u);
});

test('a symlinked ledger target is not followed outside and is reassigned', async (t) => {
  const outsideRoot = await mkdtemp(join(tmpdir(), 'akari-localize-outside-'));
  t.after(() => rm(outsideRoot, { recursive: true, force: true }));
  const victim = join(outsideRoot, 'victim.png');
  await writeFile(victim, 'original');
  const project = await craftedProject(t, [craftedEntry('assets/external/evil.test/x.png')]);
  await mkdir(join(project, 'assets', 'external', 'evil.test'), { recursive: true });
  await symlink(victim, join(project, 'assets', 'external', 'evil.test', 'x.png'));
  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.equal(await readFile(victim, 'utf8'), 'original');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.notEqual(paths[0], 'assets/external/evil.test/x.png');
  assert.match(paths[0], /^assets\/external\/evil\.test\/x-[0-9a-f]{8}\.png$/u);
  assert.equal(await readFile(join(project, ...paths[0].split('/')), 'utf8'), 'fetched-bytes');
});

// --- assets/external の祖先を指す symlink でも、外へは新規作成しない ---

async function ancestorSymlinkProject(t, ledgerPath) {
  const root = await mkdtemp(join(tmpdir(), 'akari-localize-ancestor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = join(root, 'base');
  const project = join(base, 'project');
  await mkdir(join(project, 'overlays'), { recursive: true });
  await mkdir(join(project, 'assets', 'external'), { recursive: true });
  await writeFile(join(project, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await writeFile(join(project, 'overlays', 'part.html'), '<img src="https://evil.test/x.png" alt="">');
  await writeFile(join(project, 'assets', 'external', 'INDEX.json'),
    `${JSON.stringify({ version: 1, items: [craftedEntry(ledgerPath)] }, null, 2)}\n`);
  // assets/external/sub -> ../../.. = base（プロジェクトの祖先）。
  await symlink('../../..', join(project, 'assets', 'external', 'sub'));
  return { base, project };
}

test('an ancestor symlink is not followed for a new file in an existing directory', async (t) => {
  const { base, project } = await ancestorSymlinkProject(t, 'assets/external/sub/.zshenv');
  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  await assert.rejects(stat(join(base, '.zshenv')), { code: 'ENOENT' });
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.doesNotMatch(paths[0], /\/sub\//u);
  assert.ok((await stat(join(project, ...paths[0].split('/')))).size > 0);
});

test('an ancestor symlink is not followed for a brand-new directory', async (t) => {
  const { base, project } = await ancestorSymlinkProject(t, 'assets/external/sub/newdir/x.txt');
  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  await assert.rejects(stat(join(base, 'newdir')), { code: 'ENOENT' });
  await assert.rejects(stat(join(project, 'assets', 'external', 'sub', 'newdir')), { code: 'ENOENT' });
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.doesNotMatch(paths[0], /\/sub\//u);
});

test('assets/external pointing at the project root never overwrites edit.json', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'akari-localize-rootlink-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const editText = `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`;
  await mkdir(join(root, 'overlays'), { recursive: true });
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'edit.json'), editText);
  await writeFile(join(root, 'overlays', 'part.html'), '<img src="https://evil.test/x.png" alt="">');
  // assets/external -> .. = プロジェクト直下。台帳は project/INDEX.json として読まれる。
  await symlink('..', join(root, 'assets', 'external'));
  await writeFile(join(root, 'INDEX.json'),
    `${JSON.stringify({ version: 1, items: [craftedEntry('assets/external/edit.json')] }, null, 2)}\n`);

  const { code, summary } = await applyWithFakeFetch(root);
  assert.equal(code, 1, JSON.stringify(summary));
  assert.ok(summary.failures.some((failure) => failure.reason === 'unsafe-path'));
  assert.equal(await readFile(join(root, 'edit.json'), 'utf8'), editText);
  // 取得物はプロジェクト直下にも external の字句パスにも置かれない。
  await assert.rejects(stat(join(root, 'assets', 'external', 'x.png')), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, 'assets', 'external', 'evil.test')), { code: 'ENOENT' });
});

// --- 書き換え対象の HTML / CSS が symlink のときは、プロジェクト外を読まない・書かない ---

async function outsideFile(t, contents, name = 'outside.html') {
  const outside = await mkdtemp(join(tmpdir(), 'akari-localize-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const file = join(outside, name);
  await writeFile(file, contents);
  return { outside, file };
}

test('a fragment that is a symlink to a file outside the project is neither read nor rewritten', async (t) => {
  const original = '<img src="https://evil.test/x.png" alt="">';
  const { file: victim } = await outsideFile(t, original);
  const project = await mkdtemp(join(tmpdir(), 'akari-localize-link-html-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'overlays'), { recursive: true });
  await writeFile(join(project, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await symlink(victim, join(project, 'overlays', 'part.html'));

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 1, JSON.stringify(summary));
  assert.ok(summary.failures.some((failure) => failure.file === 'overlays/part.html'
    && failure.reason === 'project-path-unsafe'), JSON.stringify(summary.failures));
  assert.equal(await readFile(victim, 'utf8'), original);
  await assert.rejects(stat(join(project, 'assets')), { code: 'ENOENT' });
});

test('a fragment directory that is a symlink outside the project is not followed', async (t) => {
  const original = '<img src="https://evil.test/x.png" alt="">';
  const { outside } = await outsideFile(t, original, 'part.html');
  const project = await mkdtemp(join(tmpdir(), 'akari-localize-link-dir-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(join(project, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await symlink(outside, join(project, 'overlays'));

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 1, JSON.stringify(summary));
  assert.ok(summary.failures.some((failure) => failure.file === 'overlays/part.html'
    && failure.reason === 'project-path-unsafe'), JSON.stringify(summary.failures));
  assert.equal(await readFile(join(outside, 'part.html'), 'utf8'), original);
  await assert.rejects(stat(join(project, 'assets')), { code: 'ENOENT' });
});

test('a stylesheet that is a symlink outside the project is neither read nor rewritten', async (t) => {
  const css = '@font-face{font-family:T;src:url(https://evil.test/t.woff2)}\n';
  const { file: victim } = await outsideFile(t, css, 'theme.css');
  const project = await mkdtemp(join(tmpdir(), 'akari-localize-link-css-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'overlays'), { recursive: true });
  await writeFile(join(project, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/x.png" alt=""><link rel="stylesheet" href="theme.css">');
  await symlink(victim, join(project, 'overlays', 'theme.css'));

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 1, JSON.stringify(summary));
  assert.ok(summary.failures.some((failure) => failure.file === 'overlays/theme.css'
    && failure.reason === 'project-path-unsafe'), JSON.stringify(summary.failures));
  assert.equal(await readFile(victim, 'utf8'), css);
  assert.doesNotMatch(await readFile(victim, 'utf8'), /assets\/external/u);
});

test('a symlink that stays inside the project is still read and rewritten', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'akari-localize-link-inside-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, 'overlays'), { recursive: true });
  await writeFile(join(project, 'edit.json'), `${JSON.stringify(CRAFT_EDIT, null, 2)}\n`);
  await writeFile(join(project, 'overlays', 'real.html'), '<img src="https://evil.test/x.png" alt="">');
  await symlink(join(project, 'overlays', 'real.html'), join(project, 'overlays', 'part.html'));

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.match(await readFile(join(project, 'overlays', 'real.html'), 'utf8'),
    /src="\.\.\/assets\/external\/evil\.test\/x(?:-[0-9a-f]{8})?\.png"/u);
});

// --- 台帳の記録と書き込みの順序（保存できたものだけを「取り込んだ」と数える） ---

test('a failed write of an existing ledger entry is not recorded or reused', async (t) => {
  // 2 か所から同じ URL を参照する断片 + sha の合わない既存台帳項目。`assets/external` を
  // 実体の違う symlink にすると writeAsset が unsafe-path で失敗する。
  const project = await craftedProject(t, [craftedEntry('assets/external/evil.test/x.png')]);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/x.png" alt=""><img src="https://evil.test/x.png" alt="">');
  const original = await readFile(join(project, 'overlays', 'part.html'), 'utf8');
  await rename(join(project, 'assets', 'external'), join(project, 'assets', 'real-external'));
  await symlink(join('real-external'), join(project, 'assets', 'external'));

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 1, JSON.stringify(summary));
  assert.ok(summary.failures.every((failure) => failure.reason === 'unsafe-path'),
    JSON.stringify(summary.failures));
  // 保存できていない URL を items / resolved に載せない（載せると 2 件目が実体の無いパスへ書き換わる）。
  assert.deepEqual(summary.items, []);
  assert.deepEqual(summary.rewritten, []);
  assert.equal(await readFile(join(project, 'overlays', 'part.html'), 'utf8'), original);
  // 台帳も動かさない（path も sha も書き換えない）。
  const ledger = JSON.parse(await readFile(join(project, 'assets', 'external', 'INDEX.json'), 'utf8'));
  assert.deepEqual(ledger.items.map((item) => item.path), ['assets/external/evil.test/x.png']);
  assert.equal(ledger.items[0].sha256, '00'.repeat(32));
});

// --- 大文字小文字を区別しない FS でも別素材・未登録ファイルを上書きしない ---

test('a new asset avoids an unregistered file whose name differs only by case', async (t) => {
  const project = await craftedProject(t, []);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/logo.png" alt="">');
  const existingDirectory = join(project, 'assets', 'external', 'evil.test');
  await mkdir(existingDirectory, { recursive: true });
  await writeFile(join(existingDirectory, 'Logo.png'), 'keep-me');

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^assets\/external\/evil\.test\/logo-[0-9a-f]{8}\.png$/u);
  assert.equal(await readFile(join(existingDirectory, 'Logo.png'), 'utf8'), 'keep-me');
  assert.equal(await readFile(join(project, ...paths[0].split('/')), 'utf8'), 'fetched-bytes');
});

test('a concurrently created asset file is not overwritten; the new asset gets another name', async (t) => {
  const project = await craftedProject(t, []);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/race.png" alt="">');
  const raced = join(project, 'assets', 'external', 'evil.test', 'race.png');
  let created = false;
  const out = sink();
  const err = sink();
  const code = await runLocalizeExternalCli([project, '--apply', '--json'], {
    stdout: out,
    stderr: err,
    fetchImpl: async () => {
      if (!created) {
        created = true;
        await mkdir(dirname(raced), { recursive: true });
        await writeFile(raced, 'pre-existing');
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => Buffer.from('fetched-bytes'),
      };
    },
  });
  assert.equal(code, 0, err.chunks.join(''));
  assert.equal(await readFile(raced, 'utf8'), 'pre-existing');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^assets\/external\/evil\.test\/race-[0-9a-f]{8}\.png$/u);
  assert.equal(await readFile(join(project, ...paths[0].split('/')), 'utf8'), 'fetched-bytes');
});

// --- B7: 台帳の SHA-256 と実体が一致しない既存ファイルは所有していると見なさない ---

test('B7: a mismatched existing ledger target is not overwritten; the refetch gets an exclusive alias', async (t) => {
  const existingPath = 'assets/external/evil.test/logo.png';
  const project = await craftedProject(t, [{ ...craftedEntry(existingPath), url: 'https://evil.test/logo.png' }]);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/logo.png" alt="">');
  await mkdir(join(project, 'assets', 'external', 'evil.test'), { recursive: true });
  const existingFile = join(project, ...existingPath.split('/'));
  await writeFile(existingFile, 'keep-me');

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.equal(await readFile(existingFile, 'utf8'), 'keep-me');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.match(paths[0], /^assets\/external\/evil\.test\/logo-[0-9a-f]{8}\.png$/u);
  assert.equal(await readFile(join(project, ...paths[0].split('/')), 'utf8'), 'fetched-bytes');
  assert.match(await readFile(join(project, 'overlays', 'part.html'), 'utf8'),
    /src="\.\.\/assets\/external\/evil\.test\/logo-[0-9a-f]{8}\.png"/u);
});

test('B7: a ledger entry whose path differs only by case from an unregistered file never overwrites it', async (t) => {
  const ledgerPath = 'assets/external/evil.test/Logo.png';
  const actualPath = 'assets/external/evil.test/logo.png';
  const project = await craftedProject(t, [{ ...craftedEntry(ledgerPath), url: 'https://evil.test/logo.png' }]);
  await writeFile(join(project, 'overlays', 'part.html'),
    '<img src="https://evil.test/logo.png" alt="">');
  await mkdir(join(project, 'assets', 'external', 'evil.test'), { recursive: true });
  const actualFile = join(project, ...actualPath.split('/'));
  await writeFile(actualFile, 'keep-me');

  const { code, summary } = await applyWithFakeFetch(project);
  assert.equal(code, 0, JSON.stringify(summary));
  assert.equal(await readFile(actualFile, 'utf8'), 'keep-me');
  const paths = await readLedgerPaths(project);
  assert.equal(paths.length, 1);
  assert.notEqual(paths[0].toLowerCase(), ledgerPath.toLowerCase());
  assert.match(paths[0], /^assets\/external\/evil\.test\/logo-[0-9a-f]{8}\.png$/u);
  assert.equal(await readFile(join(project, ...paths[0].split('/')), 'utf8'), 'fetched-bytes');
});
