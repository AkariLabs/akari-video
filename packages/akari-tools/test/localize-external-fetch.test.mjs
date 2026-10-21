import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import { FETCH_LIMITS, fetchExternal, resolveFetchUrl, sha256Hex } from '../src/localize-external/fetch.mjs';

const LOCAL_SERVER_AVAILABLE = await new Promise((resolveAvailable) => {
  const probe = createServer();
  probe.once('error', () => resolveAvailable(false));
  probe.listen(0, '127.0.0.1', () => probe.close(() => resolveAvailable(true)));
});

function body(bytes) {
  return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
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

test('the default limits are 25 MB per file and 200 MB in total', () => {
  assert.equal(FETCH_LIMITS.itemBytes, 25 * 1024 * 1024);
  assert.equal(FETCH_LIMITS.totalBytes, 200 * 1024 * 1024);
});

test('https only unless --allow-http, and protocol-relative resolves to https', async () => {
  const called = [];
  const fetchImpl = async (url) => { called.push(url); return body(Buffer.from('x')); };
  assert.deepEqual(await fetchExternal('http://a.test/x.png', { fetchImpl }), { ok: false, reason: 'http-not-allowed' });
  assert.deepEqual(await fetchExternal('ftp://a.test/x.png', { fetchImpl }), { ok: false, reason: 'scheme' });
  assert.deepEqual(await fetchExternal('https://user:pass@a.test/x.png', { fetchImpl }), { ok: false, reason: 'credentials' });
  assert.deepEqual(await fetchExternal('not a url', { fetchImpl }), { ok: false, reason: 'invalid-url' });
  assert.deepEqual(called, []);

  assert.deepEqual((await fetchExternal('//a.test/x.png', { fetchImpl })).finalUrl, 'https://a.test/x.png');
  assert.equal(called.at(-1), 'https://a.test/x.png');

  const http = await fetchExternal('http://a.test/x.png', { fetchImpl, allowHttp: true });
  assert.equal(http.ok, true);
  assert.equal(resolveFetchUrl('//a.test/x.png').url, 'https://a.test/x.png');
});

test('a text/html response is refused so a page is not mistaken for an asset', async () => {
  const fetchImpl = async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
  assert.deepEqual(await fetchExternal('https://a.test/page', { fetchImpl }), { ok: false, reason: 'html' });
  const xhtml = async () => new Response('<html/>', { status: 200, headers: { 'content-type': 'application/xhtml+xml' } });
  assert.deepEqual(await fetchExternal('https://a.test/page', { fetchImpl: xhtml }), { ok: false, reason: 'html' });
});

test('the 25 MB per-file cap stops oversized bodies while streaming', async () => {
  const small = { itemBytes: 8, totalBytes: 1024, redirects: 2 };
  const streamed = await fetchExternal('https://a.test/big.bin', { fetchImpl: async () => body(Buffer.alloc(64)), limits: small });
  assert.equal(streamed.ok, false);
  assert.equal(streamed.reason, 'too-large');
  const declared = await fetchExternal('https://a.test/big.bin', {
    fetchImpl: async () => new Response(Buffer.from('yes'), { status: 200, headers: { 'content-length': '999999999' } }),
    limits: small,
  });
  assert.equal(declared.reason, 'too-large');
  const fits = await fetchExternal('https://a.test/ok.bin', { fetchImpl: async () => body(Buffer.from('1234')), limits: small });
  assert.equal(fits.ok, true);
  assert.equal(fits.bytes.length, 4);
});

test('the 200 MB total cap is passed in as the remaining budget', async () => {
  const result = await fetchExternal('https://a.test/x.png', {
    fetchImpl: async () => body(Buffer.from('payload')),
    remainingBytes: 4,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'total-too-large');
  const none = await fetchExternal('https://a.test/x.png', { fetchImpl: async () => body(Buffer.from('payload')), remainingBytes: 0 });
  assert.deepEqual(none, { ok: false, reason: 'total-too-large' });
});

test('redirects follow the same host only', async () => {
  const host = { href: 'https://a.test' };
  const same = await fetchExternal('https://a.test/start', {
    fetchImpl: async (url) => (url === 'https://a.test/start'
      ? new Response(null, { status: 302, headers: { location: '/final.png' } })
      : body(Buffer.from('png'))),
  });
  assert.equal(same.ok, true);
  assert.equal(same.finalUrl, 'https://a.test/final.png');
  assert.equal(same.redirects, 1);
  void host;

  const other = await fetchExternal('https://a.test/start', {
    fetchImpl: async () => new Response(null, { status: 301, headers: { location: 'https://evil.test/x.png' } }),
  });
  assert.deepEqual(other, { ok: false, reason: 'redirect-host', status: 301 });

  const loop = await fetchExternal('https://a.test/start', {
    fetchImpl: async (url) => new Response(null, { status: 302, headers: { location: `${url}/more` } }),
    limits: { itemBytes: 1024, totalBytes: 1024, redirects: 2 },
  });
  assert.equal(loop.ok, false);
  assert.equal(loop.reason, 'redirect-limit');
});

test('a fixture server serves bytes without touching the network', { skip: !LOCAL_SERVER_AVAILABLE && 'sandbox cannot bind a localhost server' }, async () => {
  await withServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/asset.bin' });
      response.end();
      return;
    }
    if (request.url === '/page') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html></html>');
      return;
    }
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(Buffer.from('fixture-bytes'));
  }, async ({ origin }) => {
    const fetched = await fetchExternal(`${origin}/redirect`, { allowHttp: true });
    assert.equal(fetched.ok, true);
    assert.equal(fetched.contentType, 'image/png');
    assert.equal(fetched.bytes.toString(), 'fixture-bytes');
    assert.equal(sha256Hex(fetched.bytes), sha256Hex(Buffer.from('fixture-bytes')));
    assert.equal((await fetchExternal(`${origin}/page`, { allowHttp: true })).reason, 'html');
    assert.equal((await fetchExternal(`${origin}/asset.bin`)).reason, 'http-not-allowed');
  });
});
