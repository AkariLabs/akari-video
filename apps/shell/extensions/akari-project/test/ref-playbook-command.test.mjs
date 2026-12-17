import './support/i18n-ja.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { createRequire } from 'node:module';
import { setLanguage } from '@akari-video/i18n';
import { createRefPlaybookImporter } from '../lib/common/ref-playbook-import.js';
import { AkariProjectServiceImpl } from '../lib/node/akari-project-service.js';

const { t: projectText } = createRequire(import.meta.url)('../lib/common/project-text.js');

const resolverSrc = fileURLToPath(new URL('../../../../../packages/asset-resolver/src/', import.meta.url));

class Service extends AkariProjectServiceImpl {
  async findAssetResolverSrcDir() {
    return resolverSrc;
  }
  async runResolverScript() {
    throw new Error('Unexpected child process spawn');
  }
}

const TEST_TOKEN = 'akst_test_only';
const SAMPLE_ID = 'ig_Dc6IoaeSVHw';
const SAMPLE_VERSION = '32af440ef37c';

function validPayload(overrides = {}) {
  return {
    schema: 'akari.refs.playbook/0',
    id: SAMPLE_ID,
    version: SAMPLE_VERSION,
    title: 'App Blueprint Sample',
    by: 'Creator',
    url: 'https://example.com/reel/Dc6IoaeSVHw',
    own: false,
    duration: 95.0,
    size: [1080, 1920],
    vertical: true,
    aspect: '9:16',
    fps: 30,
    playbook_md: '# Blueprint\n## 1. Summary\nApp test content.\n',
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
  return { port, baseOrigin, labUrl: `${baseOrigin}/lab`, requests };
}

async function setupEnvAndProject(t, { withAkari = true, withCredentials = true, storeOrigin = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'ref-playbook-app-'));
  const home = join(root, 'home');
  const project = join(root, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  if (withAkari) {
    await mkdir(join(project, '.akari'), { recursive: true });
  }
  if (withCredentials && storeOrigin) {
    await writeFile(
      join(home, 'store-credentials.json'),
      JSON.stringify({ url: `${storeOrigin}/api/store`, token: TEST_TOKEN }),
      'utf8',
    );
  }

  const envNames = ['AKARI_HOME', 'AKARI_STORE_API', 'HOME', 'USERPROFILE'];
  const saved = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  process.env.AKARI_HOME = home;
  process.env.HOME = root;
  if (storeOrigin) {
    process.env.AKARI_STORE_API = storeOrigin;
  } else {
    delete process.env.AKARI_STORE_API;
  }

  t.after(async () => {
    for (const name of envNames) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
    await rm(root, { recursive: true, force: true });
  });

  const service = new Service();
  const uri = pathToFileURL(project).href;
  return { root, home, project, uri, service };
}

test('T4: fetched, alreadyPresent, and concurrent in-flight deduplication through real service + importer', async (t) => {
  setLanguage('ja');
  let releaseGate;
  let holdRequests = false;
  const gate = new Promise((resolve) => { releaseGate = resolve; });

  const store = await startFakeStore(t, async (_req, res) => {
    if (holdRequests) await gate;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(validPayload()));
  });

  const ctx = await setupEnvAndProject(t, { storeOrigin: store.baseOrigin });
  const workspaceUri = ctx.uri;
  const importer = createRefPlaybookImporter({
    getWorkspaceRoot: () => workspaceUri,
    fetch: (id, rootUri) => ctx.service.fetchRefPlaybook(id, rootUri),
  });

  holdRequests = true;
  const p1 = importer({ id: SAMPLE_ID });
  const p2 = importer({ id: SAMPLE_ID });
  assert.equal(p1, p2);
  releaseGate();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.deepEqual(r1, r2);
  assert.deepEqual(r1, {
    ok: true,
    id: SAMPLE_ID,
    title: 'App Blueprint Sample',
    version: SAMPLE_VERSION,
    path: `planning/refs/${SAMPLE_ID}.md`,
    chars: validPayload().playbook_md.length,
    alreadyPresent: false,
  });
  assert.equal(store.requests.length, 1);

  holdRequests = false;
  const r3 = await importer({ id: SAMPLE_ID });
  assert.equal(r3.ok, true);
  assert.equal(r3.alreadyPresent, true);
  assert.equal(r3.path, `planning/refs/${SAMPLE_ID}.md`);
  assert.equal(store.requests.length, 1);
});

test('T4: findAssetResolverSrcDir returning undefined yields unsupported without spawning child process', async (t) => {
  setLanguage('ja');
  const ctx = await setupEnvAndProject(t);
  ctx.service.findAssetResolverSrcDir = async () => undefined;
  const importer = createRefPlaybookImporter({
    getWorkspaceRoot: () => ctx.uri,
    fetch: (id, rootUri) => ctx.service.fetchRefPlaybook(id, rootUri),
  });

  const result = await importer({ id: SAMPLE_ID });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'unsupported');
  assert.equal(result.message, projectText('project.refs.fetch.unsupportedMessage', {
    id: SAMPLE_ID,
    labUrl: 'https://akari.video/lab',
  }));
});

test('T4: RPC exception from node fetch maps strictly to network', async () => {
  setLanguage('ja');
  const importer = createRefPlaybookImporter({
    getWorkspaceRoot: () => 'file:///project',
    fetch: async () => {
      throw new Error('RPC disconnected');
    },
  });
  const result = await importer({ id: SAMPLE_ID });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'network');
  assert.equal(result.message, projectText('project.refs.fetch.networkMessage', {
    id: SAMPLE_ID,
    labUrl: 'https://akari.video/lab',
  }));
});

test('T4: every error kind (all 17 + workspace absent) maps to distinct non-empty t() message through real service', async (t) => {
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
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1048577' });
        res.end('');
        break;
      case 'invalid_response':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ schema: 'invalid' }));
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

  const ctx = await setupEnvAndProject(t, { storeOrigin: store.baseOrigin });
  let workspaceRoot = ctx.uri;
  const importer = createRefPlaybookImporter({
    getWorkspaceRoot: () => workspaceRoot,
    fetch: (id, rootUri) => ctx.service.fetchRefPlaybook(id, rootUri),
  });

  const observedMessages = new Map();

  async function expectFailure(reason, expectedKey, idArg = SAMPLE_ID, expectedLabUrl = store.labUrl) {
    const res = await importer({ id: idArg });
    assert.equal(res.ok, false, `Expected failure for ${reason}`);
    assert.equal(res.reason, reason, `Expected reason ${reason}, got ${res.reason}`);
    const expectedMsg = projectText(expectedKey, { id: idArg, labUrl: expectedLabUrl });
    assert.ok(expectedMsg.length > 0 && expectedMsg !== expectedKey, `Catalog entry ${expectedKey}`);
    assert.equal(res.message, expectedMsg, `Message mismatch for ${reason}`);
    observedMessages.set(reason, res.message);
  }

  workspaceRoot = undefined;
  let fetchCallsWhenNoWorkspace = 0;
  const noWsImporter = createRefPlaybookImporter({
    getWorkspaceRoot: () => undefined,
    fetch: async () => {
      fetchCallsWhenNoWorkspace += 1;
      return { ok: false, error: 'network', id: null };
    },
  });
  const noWsRes = await noWsImporter({ id: SAMPLE_ID });
  assert.equal(noWsRes.ok, false);
  assert.equal(noWsRes.reason, 'no_project');
  assert.equal(noWsRes.message, projectText('project.refs.fetch.noProjectMessage', { id: '', labUrl: 'https://akari.video/lab' }));
  assert.equal(fetchCallsWhenNoWorkspace, 0);

  const uninitDir = join(ctx.root, 'plain-folder');
  await mkdir(uninitDir, { recursive: true });
  workspaceRoot = pathToFileURL(uninitDir).href;
  await expectFailure('no_project', 'project.refs.fetch.noProjectMessage');
  workspaceRoot = ctx.uri;

  const beforeRequests = store.requests.length;
  const badIdRes = await importer({ id: 'CON' });
  assert.equal(badIdRes.ok, false);
  assert.equal(badIdRes.reason, 'bad_id');
  assert.equal(badIdRes.message, projectText('project.refs.fetch.badIdMessage', { id: '', labUrl: 'https://akari.video/lab' }));
  assert.equal(store.requests.length, beforeRequests);
  observedMessages.set('bad_id', badIdRes.message);

  const conflictDir = join(ctx.root, 'conflict-project');
  await mkdir(join(conflictDir, '.akari'), { recursive: true });
  workspaceRoot = pathToFileURL(conflictDir).href;
  mode = 'ok';
  assert.equal((await importer({ id: SAMPLE_ID })).ok, true);
  await expectFailure('conflict', 'project.refs.fetch.conflictMessage', SAMPLE_ID.toLowerCase());
  workspaceRoot = ctx.uri;

  const emptyHome = join(ctx.root, 'empty-home');
  await mkdir(emptyHome, { recursive: true });
  const oldHome = process.env.AKARI_HOME;
  process.env.AKARI_HOME = emptyHome;
  await expectFailure('not_connected', 'project.refs.fetch.notConnectedMessage');
  process.env.AKARI_HOME = oldHome;

  process.env.AKARI_STORE_API = 'http://example.com';
  await expectFailure('bad_store_url', 'project.refs.fetch.badStoreUrlMessage', SAMPLE_ID, 'https://akari.video/lab');
  process.env.AKARI_STORE_API = store.baseOrigin;

  const storeKinds = [
    ['unauthorized', 'project.refs.fetch.unauthorizedMessage'],
    ['token_revoked', 'project.refs.fetch.tokenRevokedMessage'],
    ['lifetime_required', 'project.refs.fetch.lifetimeRequiredMessage'],
    ['ticket_required', 'project.refs.fetch.ticketRequiredMessage'],
    ['not_found', 'project.refs.fetch.notFoundMessage'],
    ['pending', 'project.refs.fetch.pendingMessage'],
    ['rate_limited', 'project.refs.fetch.rateLimitedMessage'],
    ['unsupported', 'project.refs.fetch.unsupportedMessage'],
    ['network', 'project.refs.fetch.networkMessage'],
    ['too_large', 'project.refs.fetch.tooLargeMessage'],
    ['invalid_response', 'project.refs.fetch.invalidResponseMessage'],
  ];

  for (const [kind, key] of storeKinds) {
    mode = kind;
    await expectFailure(kind, key);
  }

  const unwritableProj = join(ctx.root, 'write-fail-proj');
  await mkdir(join(unwritableProj, '.akari'), { recursive: true });
  await writeFile(join(unwritableProj, 'planning'), 'file-blocks-mkdir', 'utf8');
  workspaceRoot = pathToFileURL(unwritableProj).href;
  mode = 'ok';
  await expectFailure('write_failed', 'project.refs.fetch.writeFailedMessage');
  workspaceRoot = ctx.uri;

  assert.equal(observedMessages.size, 17);
  assert.equal(new Set(observedMessages.values()).size, 17, 'Every error reason must have a distinct message');
  assert.ok(observedMessages.get('ticket_required').includes('Lab で設計図チケットを使ってください'));
});
