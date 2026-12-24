import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLanguage, t } from '../../i18n/index.mjs';
import catalogs from '../../i18n/locales/index.cjs';
import { assertRenderAdapter, assertStorageAdapter } from './adapters/contract.mjs';
import { createLocalCliRenderer } from './adapters/local-cli.mjs';
import { createLocalFolderStorage } from './adapters/local-folder.mjs';
import { ApiError, badRequest, conflictError } from './errors.mjs';
import { onlyRegistersExport } from './export-registration.mjs';
import { applyOperations, TITLE_FRAGMENT_PATH } from './operations.mjs';
import { startPreviewBackend } from './preview-backend.mjs';
import { proxyRequest, proxyUpgrade } from './proxy.mjs';
import { createGuard, TOKEN_ENV } from './security.mjs';
import { buildView, readEditFacts } from './view.mjs';

const API = '/akari/v0';
const CLIENT_DIR = fileURLToPath(new URL('./client/', import.meta.url));
const TITLE_TEMPLATE = fileURLToPath(new URL('../templates/title.html', import.meta.url));
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CHANGES = 200;
const HEARTBEAT_MS = 20000;
const REVISION = /^sha256:[0-9a-f]{64}$/u;
const CLIENT_FILES = {
  'editor.css': 'text/css; charset=utf-8',
  'editor.mjs': 'text/javascript; charset=utf-8',
  'edit-session.mjs': 'text/javascript; charset=utf-8',
  'timeline.mjs': 'text/javascript; charset=utf-8',
  'api-client.mjs': 'text/javascript; charset=utf-8',
};
const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    + "media-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'self'; form-action 'self'; base-uri 'none'",
};

/**
 * 共通 Web エディターを起動する。
 *
 * @param {{ projectRoot: string, host?: string, port?: number, allowOrigins?: string[], engine?: string,
 *   env?: NodeJS.ProcessEnv, createStorage?: Function, createRenderer?: Function }} options
 */
export async function startWebEditor({
  projectRoot, host = '127.0.0.1', port = 0, allowOrigins = [], engine = 'auto', env = process.env,
  createStorage = createLocalFolderStorage, createRenderer = createLocalCliRenderer,
}) {
  const guard = createGuard({ host, allowOrigins, token: env[TOKEN_ENV] ?? '' });
  const root = await fs.realpath(path.resolve(projectRoot));
  const childEnv = { ...env };
  delete childEnv[TOKEN_ENV];

  let previewAlive = true;
  const preview = await startPreviewBackend({ projectRoot: root, env: childEnv, onExit: () => { previewAlive = false; } });
  let storage;
  let renderer;
  let last;
  try {
    storage = assertStorageAdapter(createStorage({ projectRoot: root, previewOrigin: preview.origin }));
    renderer = assertRenderAdapter(createRenderer({ projectRoot: root, engine, env: childEnv }));
    last = await storage.readEdit();
    if (last.edit?.version !== 2) throw new Error(t('web-editor.server.error.version'));
  } catch (error) {
    preview.close();
    throw error;
  }

  const changes = [];
  const streams = new Set();
  let { edit: knownEdit, revision } = last;
  let changeSerial = 0;
  // 自分の保存が終わる前に届いたファイルの通知を、他人の変更と取り違えないための待ち行列。
  let writes = Promise.resolve();
  const inOrder = task => {
    const result = writes.then(task);
    writes = result.catch(() => {});
    return result;
  };

  const send = (stream, event, data) => stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => { for (const stream of streams) send(stream, event, data); };

  function recordChange(next, actor, operations = []) {
    if (next.revision === revision) return;
    const previousRevision = revision;
    const source = actor.kind === 'file' && onlyRegistersExport(knownEdit, next.edit) ? { kind: 'export', name: '' } : actor;
    ({ edit: knownEdit, revision } = next);
    const change = { id: ++changeSerial, at: new Date().toISOString(), revision, previousRevision, actor: source, operations };
    changes.unshift(change);
    changes.length = Math.min(changes.length, MAX_CHANGES);
    broadcast('project', { revision, change });
  }

  const observe = actor => inOrder(async () => {
    try {
      recordChange(await storage.readEdit(), actor);
    } catch { /* 書いている途中などで読めないときは、次の通知で読み直す。 */ }
  });
  const stopWatching = storage.watch(() => { void observe({ kind: 'file', name: '' }); });
  const stopRenderEvents = renderer.subscribe(job => broadcast('render', { job }));
  const heartbeat = setInterval(() => { for (const stream of streams) stream.write(': keep-alive\n\n'); }, HEARTBEAT_MS);
  heartbeat.unref();

  async function describe({ edit, revision: current }) {
    return {
      revision: current,
      project: { name: path.basename(root) },
      edit,
      view: buildView(edit, await readEditFacts(edit, storage)),
      capabilities: { storage: storage.kind, render: renderer.kind, preview: previewAlive },
    };
  }

  async function operate(body) {
    const baseRevision = requireRevision(body, 'baseRevision');
    const actor = readActor(body.actor);
    return inOrder(async () => {
      const current = await storage.readEdit();
      if (current.revision !== baseRevision) {
        throw conflictError(t('web-editor.api.error.conflict'), current.revision);
      }
      const facts = await readEditFacts(current.edit, storage);
      const result = applyOperations(current.edit, body.operations, {
        slots: new Map([...facts.slots].map(([file, slots]) => [file, slots.map(entry => entry.slot)])),
        durations: facts.durations,
      });
      if (!result.changed) {
        return { revision: current.revision, changed: false, createdIds: [], project: await describe(current) };
      }
      const fragment = result.needsTitleFragment
        ? await storage.createText(TITLE_FRAGMENT_PATH, await fs.readFile(TITLE_TEMPLATE, 'utf8')) : null;
      let saved;
      try {
        saved = await storage.writeEdit({ edit: result.edit, expectedRevision: baseRevision });
      } catch (error) {
        await fragment?.undo();
        throw error;
      }
      recordChange({ edit: result.edit, revision: saved.revision }, actor, body.operations.map(({ type, id }) => ({ type, ...(id ? { id } : {}) })));
      return {
        revision: saved.revision, changed: true, createdIds: result.createdIds,
        project: await describe({ edit: result.edit, revision: saved.revision }),
      };
    });
  }

  async function startRender(body) {
    const wanted = requireRevision(body, 'revision');
    return inOrder(async () => {
      const current = await storage.readEdit();
      if (current.revision !== wanted) throw conflictError(t('web-editor.api.error.conflict'), current.revision);
      return { job: renderer.start({ revision: wanted }) };
    });
  }

  function openEvents(req, res) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no',
    });
    streams.add(res);
    send(res, 'hello', { revision });
    res.on('close', () => streams.delete(res));
  }

  async function sendArtifact(req, res, relative, type) {
    const info = relative ? await storage.stat(relative) : null;
    if (!info) throw new ApiError(404, 'not_found', t('web-editor.api.error.notFound'));
    const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    const range = parseRange(req.headers.range, info.size);
    if (range === 'invalid') {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` });
      res.end();
      return;
    }
    if (range) headers['content-range'] = `bytes ${range.start}-${range.end}/${info.size}`;
    headers['content-length'] = range ? range.end - range.start + 1 : info.size;
    if (new URL(req.url, 'http://localhost').searchParams.has('download')) {
      headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(relative))}`;
    }
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = storage.openRead(relative, range ?? undefined);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  async function handleApi(req, res, route) {
    const read = req.method === 'GET' || req.method === 'HEAD';
    if (read && route === '/project') return sendJson(res, 200, await describe(await storage.readEdit()));
    if (read && route === '/changes') return sendJson(res, 200, { changes });
    if (req.method === 'GET' && route === '/events') return openEvents(req, res);
    if (req.method === 'POST' && route === '/operations') return sendJson(res, 200, await operate(await readJson(req)));
    if (req.method === 'POST' && route === '/renders') return sendJson(res, 202, await startRender(await readJson(req)));
    if (read && route === '/renders') return sendJson(res, 200, { jobs: renderer.list() });
    const match = /^\/renders\/([\w-]+)(?:\/(output|contact-sheet|cancel))?$/u.exec(route);
    const job = match ? renderer.get(match[1]) : null;
    if (job && read && !match[2]) return sendJson(res, 200, { job });
    if (job && read && match[2] === 'output') return sendArtifact(req, res, job.output, 'video/mp4');
    if (job && read && match[2] === 'contact-sheet') return sendArtifact(req, res, job.contactSheet, 'image/png');
    if (job && req.method === 'POST' && match[2] === 'cancel') {
      return sendJson(res, 200, { cancelled: renderer.cancel(job.id) });
    }
    throw new ApiError(404, 'not_found', t('web-editor.api.error.notFound'));
  }

  async function handleEditor(req, res, name) {
    if (name === 'login' && req.method === 'POST') {
      const cookie = guard.login((await readJson(req)).token, req);
      if (!cookie) {
        await new Promise(resolve => setTimeout(resolve, 500));
        throw new ApiError(401, 'unauthorized', t('web-editor.server.error.unauthorized'));
      }
      res.setHeader('set-cookie', cookie);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError(404, 'not_found', t('web-editor.api.error.notFound'));
    if (name === '') return sendPage(res, guard.isAuthenticated(req) ? 'index.html' : 'login.html');
    if (name === 'login.mjs') return sendFile(res, name, 'text/javascript; charset=utf-8');
    // 見た目だけは、鍵の入力画面でも使う。
    if (name !== 'editor.css') guard.checkAuth(req);
    if (Object.hasOwn(CLIENT_FILES, name)) return sendFile(res, name, CLIENT_FILES[name]);
    throw new ApiError(404, 'not_found', t('web-editor.api.error.notFound'));
  }

  async function handle(req, res) {
    guard.checkSource(req);
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    if (pathname === '/editor' || (pathname === '/' && !url.search)) {
      res.writeHead(302, { location: '/editor/' });
      res.end();
      return;
    }
    if (pathname.startsWith('/editor/')) { await handleEditor(req, res, pathname.slice('/editor/'.length)); return; }
    guard.checkAuth(req);
    if (pathname === API || pathname.startsWith(`${API}/`)) { await handleApi(req, res, pathname.slice(API.length)); return; }
    if (req.method === 'GET' || req.method === 'HEAD') { await proxyRequest(req, res, preview.port); return; }
    // プレビュー画面からの保存も同じ列に並べ、ファイルの直接の変更と区別して記録する。
    await inOrder(async () => {
      await proxyRequest(req, res, preview.port);
      const current = await storage.readEdit().catch(() => null);
      if (current) recordChange(current, { kind: 'preview', name: '' });
    });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent) { res.destroy(); return; }
      req.resume();
      if (error instanceof ApiError) {
        sendJson(res, error.status, { error: error.message, code: error.code, ...error.extra });
      } else {
        console.error('[web-editor]', error);
        sendJson(res, 500, { error: error instanceof Error ? error.message : String(error), code: 'internal' });
      }
    });
  });
  server.on('upgrade', (req, socket, head) => {
    try {
      guard.checkSource(req);
      guard.checkAuth(req);
    } catch (error) {
      socket.end(`HTTP/1.1 ${error.status ?? 400} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    proxyUpgrade(req, socket, head, preview.port);
  });

  const close = async () => {
    stopWatching();
    stopRenderEvents();
    clearInterval(heartbeat);
    renderer.close();
    preview.close();
    for (const stream of streams) stream.end();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  };
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } catch (error) {
    await close();
    throw error;
  }
  const shownHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  return { url: `http://${shownHost}:${server.address().port}`, requiresToken: guard.requiresToken, close };
}

function requireRevision(body, name) {
  const value = body?.[name];
  if (typeof value !== 'string' || !REVISION.test(value)) throw badRequest(t('web-editor.api.error.revisionRequired', { name }));
  return value;
}

function readActor(value) {
  const kind = value?.kind === 'human' || value?.kind === 'ai' ? value.kind : 'ai';
  const name = typeof value?.name === 'string' ? value.name.replace(/\p{Cc}/gu, ' ').trim().slice(0, 60) : '';
  return { kind, name };
}

async function readJson(req) {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new ApiError(415, 'bad_request', t('web-editor.api.error.contentType'));
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, 'bad_request', t('web-editor.api.error.bodyTooLarge'));
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* 下で拒否する。 */ }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw badRequest(t('web-editor.api.error.invalidJson'));
  return body;
}

export function parseRange(header, size) {
  if (header === undefined) return null;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : { start, end };
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

async function sendFile(res, name, type) {
  const body = await fs.readFile(path.join(CLIENT_DIR, name));
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  res.end(body);
}

async function sendPage(res, name) {
  const language = getLanguage();
  const messages = Object.fromEntries(Object.entries(catalogs[language]).filter(([key]) => key.startsWith('web-editor.ui.')));
  const html = (await fs.readFile(path.join(CLIENT_DIR, name), 'utf8'))
    .replace('__LANGUAGE__', language)
    .replace('__MESSAGES__', () => JSON.stringify(messages).replaceAll('<', '\\u003c'));
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...PAGE_HEADERS });
  res.end(html);
}
