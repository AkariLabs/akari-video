import assert from 'node:assert/strict';
import test from 'node:test';
import { assertStorageAdapter } from '../src/adapters/contract.mjs';
import { createGuard } from '../src/security.mjs';
import { parseRange } from '../src/server.mjs';

const token = 'k'.repeat(24);
const req = (headers, method = 'GET') => ({ method, headers: { host: '127.0.0.1:4580', ...headers } });

test('外から届く設定は、鍵が無ければ起動を拒否する', () => {
  for (const options of [{ host: '0.0.0.0' }, { host: '::' }, { host: '192.168.0.2' }, { allowOrigins: ['https://a.example'] }]) {
    assert.throws(() => createGuard(options), /AKARI_WEB_EDITOR_TOKEN/u);
    assert.doesNotThrow(() => createGuard({ ...options, token }));
  }
  assert.throws(() => createGuard({ token: 'short' }));
  assert.throws(() => createGuard({ token, allowOrigins: ['*'] }));
  for (const host of ['127.0.0.1', 'localhost', '::1']) assert.doesNotThrow(() => createGuard({ host }));
});

test('Host・Origin・中継を検査する', () => {
  const guard = createGuard();
  assert.throws(() => guard.checkSource(req({ host: 'evil.example' })), { status: 403 });
  assert.throws(() => guard.checkSource(req({ origin: 'https://evil.example' }, 'POST')), { status: 403 });
  assert.throws(() => guard.checkSource(req({ origin: 'null' }, 'POST')), { status: 403 });
  assert.throws(() => guard.checkSource(req({ origin: 'https://evil.example', upgrade: 'websocket' })), { status: 403 });
  assert.throws(() => guard.checkSource(req({ 'x-forwarded-for': '1.2.3.4' })), { status: 403 });
  guard.checkSource(req({ origin: 'http://127.0.0.1:4580' }, 'POST'));
  guard.checkSource(req({}, 'POST'));
});

test('鍵は Bearer か、鍵の入力で得た Cookie で通る', () => {
  const guard = createGuard({ token, allowOrigins: ['https://a.example'] });
  assert.throws(() => guard.checkAuth(req({})), { status: 401 });
  assert.throws(() => guard.checkAuth(req({ authorization: 'Bearer wrong' })), { status: 401 });
  guard.checkAuth(req({ authorization: `Bearer ${token}` }));
  assert.equal(guard.login('wrong', req({})), null);
  const cookie = guard.login(token, req({ origin: 'https://a.example' }));
  assert.match(cookie, /HttpOnly; SameSite=Strict; Secure$/u);
  assert.ok(!cookie.includes(token));
  guard.checkAuth(req({ cookie: `other=1; ${cookie.split(';')[0]}` }));
});

test('Range とアダプターの形', () => {
  assert.deepEqual(parseRange('bytes=2-', 10), { start: 2, end: 9 });
  assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
  assert.equal(parseRange('bytes=10-', 10), 'invalid');
  assert.equal(parseRange(undefined, 10), null);
  assert.throws(() => assertStorageAdapter({ kind: 'x', readEdit() {} }), /writeEdit/u);
});
