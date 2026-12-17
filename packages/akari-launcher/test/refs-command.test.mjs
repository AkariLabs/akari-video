import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { setLanguage } from '../../i18n/index.mjs';
import { run } from '../src/cli.mjs';
import { cliText } from '../src/i18n.mjs';
import { runRefsCommand } from '../src/refs-command.mjs';

setLanguage('ja');
after(() => setLanguage(undefined));

const TEST_TOKEN = 'akst_test_only';
const SAMPLE_ID = 'ig_Dc6IoaeSVHw';
const SAMPLE_VERSION = '32af440ef37c';

function validPayload(overrides = {}) {
  return {
    schema: 'akari.refs.playbook/0',
    id: SAMPLE_ID,
    version: SAMPLE_VERSION,
    title: 'Sample Blueprint Video',
    by: 'Creator',
    url: 'https://example.com/reel/Dc6IoaeSVHw',
    own: false,
    duration: 125.4,
    size: [1080, 1920],
    vertical: true,
    aspect: '9:16',
    fps: 30,
    playbook_md: '# Video Blueprint\n## 1. Flow\nKeep cuts crisp.\n',
    ...overrides,
  };
}

async function startFakeStore(t, handler) {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization ?? null,
    });
    handler(req, res);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseOrigin = `http://127.0.0.1:${port}`;
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  });
  return {
    port,
    baseOrigin,
    labUrl: `${baseOrigin}/lab`,
    requests,
  };
}

async function makeWorkspace(t, { withAkari = true, withCredentials = true, storeOrigin = null } = {}) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'refs-cli-test-'));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(project, { recursive: true });
  if (withAkari) {
    await fs.mkdir(path.join(project, '.akari'), { recursive: true });
  }
  if (withCredentials && storeOrigin) {
    await fs.writeFile(
      path.join(home, 'store-credentials.json'),
      JSON.stringify({ url: `${storeOrigin}/api/store`, token: TEST_TOKEN }),
      'utf8',
    );
  }
  const env = {
    AKARI_HOME: home,
    ...(storeOrigin ? { AKARI_STORE_API: storeOrigin } : {}),
  };
  return { root, home, project, env };
}

async function invokeCli(args, options = {}) {
  const stdout = [];
  const stderr = [];
  const res = await runRefsCommand(args, {
    ...options,
    log: (line) => stdout.push(line),
    logError: (line) => stderr.push(line),
  });
  return { exitCode: res.exitCode, stdout, stderr };
}

test('T3: argument validation returns exitCode 2 for invalid forms and 0 for --help', async (t) => {
  const ws = await makeWorkspace(t);

  for (const helpArgs of [['--help'], ['-h'], ['fetch', '--help'], ['fetch', '-h']]) {
    const out = await invokeCli(helpArgs, { cwd: ws.project, env: ws.env });
    assert.equal(out.exitCode, 0, helpArgs.join(' '));
    assert.ok(out.stdout.length > 0);
    assert.equal(out.stderr.length, 0);
  }

  const invalidCases = [
    [],
    ['list'],
    ['fetch'],
    ['fetch', '--force'],
    ['fetch', '--force', SAMPLE_ID],
    ['fetch', SAMPLE_ID, 'extra'],
    ['fetch', SAMPLE_ID, '--unknown'],
    ['fetch', SAMPLE_ID, '--force', '--force'],
    ['fetch', SAMPLE_ID, '--json', '--json'],
    ['fetch', SAMPLE_ID, '--project'],
    ['fetch', SAMPLE_ID, '--project', '--force'],
    ['fetch', SAMPLE_ID, '--project', 'a', '--project', 'b'],
  ];

  for (const badArgs of invalidCases) {
    const out = await invokeCli(badArgs, { cwd: ws.project, env: ws.env });
    assert.equal(out.exitCode, 2, `Expected exit 2 for: ${JSON.stringify(badArgs)}`);
    assert.ok(out.stderr.length > 0, `Expected usage on stderr for: ${JSON.stringify(badArgs)}`);
  }
});

test('T3: fetched, already, --json, and cli.mjs run() subcommand routing work end-to-end', async (t) => {
  const store = await startFakeStore(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(validPayload()));
  });
  const ws = await makeWorkspace(t, { storeOrigin: store.baseOrigin });

  const firstStdout = [];
  const firstStderr = [];
  const first = await run(['refs', 'fetch', SAMPLE_ID, '--project', ws.project], {
    env: ws.env,
    log: (line) => firstStdout.push(line),
    logError: (line) => firstStderr.push(line),
  });
  assert.equal(first.exitCode, 0);
  assert.equal(firstStderr.length, 0);
  assert.ok(firstStdout[0].includes(`planning/refs/${SAMPLE_ID}.md`));
  assert.ok(firstStdout[1].includes('Sample Blueprint Video'));
  assert.ok(firstStdout[2].includes('2:05'));

  const second = await invokeCli(['fetch', SAMPLE_ID], { cwd: ws.project, env: ws.env });
  assert.equal(second.exitCode, 0);
  assert.equal(second.stderr.length, 0);
  assert.ok(second.stdout[0].includes(`planning/refs/${SAMPLE_ID}.md`));
  assert.ok(second.stdout[2].includes(`akari refs fetch ${SAMPLE_ID} --force`));
  assert.equal(store.requests.length, 1);

  const jsonOk = await invokeCli(['fetch', SAMPLE_ID, '--json'], { cwd: ws.project, env: ws.env });
  assert.equal(jsonOk.exitCode, 0);
  assert.equal(jsonOk.stdout.length, 1);
  assert.equal(jsonOk.stderr.length, 0);
  const parsedOk = JSON.parse(jsonOk.stdout[0]);
  assert.equal(parsedOk.ok, true);
  assert.equal(parsedOk.status, 'already');
  assert.equal(parsedOk.id, SAMPLE_ID);
  assert.equal(parsedOk.path, `planning/refs/${SAMPLE_ID}.md`);
  assert.equal(parsedOk.dataPath, `planning/refs/${SAMPLE_ID}.json`);

  const forced = await invokeCli(['fetch', SAMPLE_ID, '--force', '--json'], { cwd: ws.project, env: ws.env });
  assert.equal(forced.exitCode, 0);
  assert.equal(JSON.parse(forced.stdout[0]).status, 'fetched');
  assert.equal(store.requests.length, 2);
});

test('T3: every error kind outputs distinct catalog guidance through real refs-playbook.mjs', async (t) => {
  setLanguage('ja');
  let mode = 'ticket_required';
  const store = await startFakeStore(t, (_req, res) => {
    switch (mode) {
      case 'unauthorized':
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        break;
      case 'token_revoked':
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'token_revoked' }));
        break;
      case 'lifetime_required':
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'lifetime_required' }));
        break;
      case 'ticket_required':
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'ticket_required' }));
        break;
      case 'not_found':
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'ref_not_found' }));
        break;
      case 'unsupported':
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'not_found' }));
        break;
      case 'pending':
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'analysis_pending' }));
        break;
      case 'rate_limited':
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'rate_limited' }));
        break;
      case 'network':
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'internal' }));
        break;
      case 'too_large':
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': String(1_048_577),
        });
        res.end('');
        break;
      case 'invalid_response':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ schema: 'wrong' }));
        break;
      case 'ok':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(validPayload()));
        break;
      default:
        res.writeHead(500);
        res.end();
    }
  });

  const observedGuidances = new Map();

  async function verifyFailureKind({
    kind,
    expectedExit,
    expectedKey,
    idArg = SAMPLE_ID,
    expectedParams,
    cwd,
    env,
  }) {
    const out = await invokeCli(['fetch', idArg], { cwd, env });
    assert.equal(out.exitCode, expectedExit, `exitCode for ${kind}`);
    assert.equal(out.stdout.length, 0, `stdout should be empty for ${kind}`);
    assert.equal(out.stderr.length, 2, `stderr should have 2 lines for ${kind}`);
    assert.ok(out.stderr[0].includes(kind), `stderr[0] must include ${kind}: ${out.stderr[0]}`);
    const expectedGuidance = cliText(expectedKey, expectedParams);
    assert.ok(expectedGuidance.length > 0 && expectedGuidance !== expectedKey, `catalog entry ${expectedKey}`);
    assert.equal(out.stderr[1], cliText('cli.refs.error.next', { guidance: expectedGuidance }), `stderr[1] for ${kind}`);
    observedGuidances.set(kind, expectedGuidance);

    const jsonOut = await invokeCli(['fetch', idArg, '--json'], { cwd, env });
    assert.equal(jsonOut.exitCode, expectedExit, `--json exitCode for ${kind}`);
    assert.equal(jsonOut.stdout.length, 1, `--json stdout 1 line for ${kind}`);
    assert.equal(jsonOut.stderr.length, 0, `--json stderr empty for ${kind}`);
    const parsed = JSON.parse(jsonOut.stdout[0]);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, kind);
    assert.equal(parsed.next, expectedGuidance);
  }

  const baseWs = await makeWorkspace(t, { storeOrigin: store.baseOrigin });

  await verifyFailureKind({
    kind: 'bad_id',
    expectedExit: 2,
    expectedKey: 'cli.refs.guidance.badId',
    idArg: 'CON',
    expectedParams: { id: 'CON', labUrl: store.labUrl },
    cwd: baseWs.project,
    env: baseWs.env,
  });

  const noProjWs = await makeWorkspace(t, { withAkari: false, storeOrigin: store.baseOrigin });
  await verifyFailureKind({
    kind: 'no_project',
    expectedExit: 1,
    expectedKey: 'cli.refs.guidance.noProject',
    expectedParams: { id: SAMPLE_ID, labUrl: store.labUrl },
    cwd: noProjWs.project,
    env: noProjWs.env,
  });

  const conflictWs = await makeWorkspace(t, { storeOrigin: store.baseOrigin });
  mode = 'ok';
  assert.equal((await invokeCli(['fetch', SAMPLE_ID], { cwd: conflictWs.project, env: conflictWs.env })).exitCode, 0);
  await verifyFailureKind({
    kind: 'conflict',
    expectedExit: 1,
    expectedKey: 'cli.refs.guidance.conflict',
    idArg: SAMPLE_ID.toLowerCase(),
    expectedParams: { id: SAMPLE_ID.toLowerCase(), labUrl: store.labUrl },
    cwd: conflictWs.project,
    env: conflictWs.env,
  });

  const noConnWs = await makeWorkspace(t, { withCredentials: false, storeOrigin: store.baseOrigin });
  await verifyFailureKind({
    kind: 'not_connected',
    expectedExit: 1,
    expectedKey: 'cli.refs.guidance.notConnected',
    expectedParams: { id: SAMPLE_ID, labUrl: store.labUrl },
    cwd: noConnWs.project,
    env: noConnWs.env,
  });

  await verifyFailureKind({
    kind: 'bad_store_url',
    expectedExit: 1,
    expectedKey: 'cli.refs.guidance.badStoreUrl',
    expectedParams: { id: SAMPLE_ID, labUrl: 'https://akari.video/lab' },
    cwd: baseWs.project,
    env: { ...baseWs.env, AKARI_STORE_API: 'http://example.com' },
  });

  const storeDrivenKinds = [
    ['unauthorized', 'cli.refs.guidance.unauthorized'],
    ['token_revoked', 'cli.refs.guidance.tokenRevoked'],
    ['lifetime_required', 'cli.refs.guidance.lifetimeRequired'],
    ['ticket_required', 'cli.refs.guidance.ticketRequired'],
    ['not_found', 'cli.refs.guidance.notFound'],
    ['pending', 'cli.refs.guidance.pending'],
    ['rate_limited', 'cli.refs.guidance.rateLimited'],
    ['unsupported', 'cli.refs.guidance.unsupported'],
    ['network', 'cli.refs.guidance.network'],
    ['too_large', 'cli.refs.guidance.tooLarge'],
    ['invalid_response', 'cli.refs.guidance.invalidResponse'],
  ];

  for (const [kind, key] of storeDrivenKinds) {
    mode = kind;
    await verifyFailureKind({
      kind,
      expectedExit: 1,
      expectedKey: key,
      expectedParams: { id: SAMPLE_ID, labUrl: store.labUrl },
      cwd: baseWs.project,
      env: baseWs.env,
    });
  }

  const writeFailWs = await makeWorkspace(t, { storeOrigin: store.baseOrigin });
  await fs.writeFile(path.join(writeFailWs.project, 'planning'), 'not-a-directory', 'utf8');
  mode = 'ok';
  await verifyFailureKind({
    kind: 'write_failed',
    expectedExit: 1,
    expectedKey: 'cli.refs.guidance.writeFailed',
    expectedParams: { id: SAMPLE_ID, labUrl: store.labUrl },
    cwd: writeFailWs.project,
    env: writeFailWs.env,
  });

  assert.equal(observedGuidances.size, 17);
  assert.equal(new Set(observedGuidances.values()).size, 17, 'Every error kind must produce distinct guidance');
  assert.ok(
    observedGuidances.get('ticket_required').includes('Lab で設計図チケットを使ってください'),
    'ticket_required guidance must include the exact required Japanese phrase',
  );
});

test('T3: Japanese and English language output via setLanguage', async (t) => {
  const store = await startFakeStore(t, (_req, res) => {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'ticket_required' }));
  });
  const ws = await makeWorkspace(t, { storeOrigin: store.baseOrigin });

  try {
    setLanguage('ja');
    const jaRes = await invokeCli(['fetch', SAMPLE_ID], { cwd: ws.project, env: ws.env });
    assert.equal(jaRes.exitCode, 1);
    assert.ok(jaRes.stderr[0].includes('設計図を取れませんでした（ticket_required）'));
    assert.ok(jaRes.stderr[1].includes('Lab で設計図チケットを使ってください'));

    setLanguage('en');
    const enRes = await invokeCli(['fetch', SAMPLE_ID], { cwd: ws.project, env: ws.env });
    assert.equal(enRes.exitCode, 1);
    assert.match(enRes.stderr[0], /ticket_required/);
    assert.notEqual(enRes.stderr[1], jaRes.stderr[1]);
    assert.match(enRes.stderr[1], /Lab/);
  } finally {
    setLanguage('ja');
  }
});
