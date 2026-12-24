import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import { t } from '../../i18n/index.mjs';
import { ApiError } from './errors.mjs';

export const TOKEN_ENV = 'AKARI_WEB_EDITOR_TOKEN';
const MIN_TOKEN_LENGTH = 16;
const COOKIE_NAME = 'akari_web_editor';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const WILDCARD = new Set(['0.0.0.0', '[::]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function normalizeHostname(value) {
  const name = String(value ?? '').trim().toLowerCase().replace(/\.$/u, '');
  return net.isIPv6(name) ? `[${name}]` : name;
}

function parseOrigin(value) {
  try {
    const url = new URL(value);
    const bare = url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
    return bare && /^https?:$/u.test(url.protocol) && !/[*\\]/u.test(value) ? url.origin : null;
  } catch {
    return null;
  }
}

const digest = value => crypto.createHash('sha256').update(String(value)).digest();
const sameSecret = (left, right) => crypto.timingSafeEqual(digest(left), digest(right));

/**
 * 待ち受け先・許可する origin・鍵の組み合わせを確かめ、要求の検査器を返す。
 * loopback の外から届きうる設定で鍵が無ければ、例外を投げて起動させない。
 */
export function createGuard({ host = '127.0.0.1', allowOrigins = [], token = '' } = {}) {
  const bindName = normalizeHostname(host);
  const origins = new Set(allowOrigins.map(value => {
    const origin = parseOrigin(value);
    if (!origin) throw new Error(t('web-editor.server.error.originFormat', { origin: value }));
    return origin;
  }));
  if (token && token.length < MIN_TOKEN_LENGTH) {
    throw new Error(t('web-editor.server.error.tokenShort', { name: TOKEN_ENV, min: MIN_TOKEN_LENGTH }));
  }
  const reachable = !LOOPBACK.has(bindName) || origins.size > 0;
  if (reachable && !token) throw new Error(t('web-editor.server.error.tokenRequired', { name: TOKEN_ENV }));

  const wildcard = WILDCARD.has(bindName);
  const directNames = new Set(LOOPBACK);
  if (wildcard) {
    const machine = normalizeHostname(os.hostname());
    if (machine) directNames.add(machine).add(`${machine}.local`);
  } else directNames.add(bindName);
  const relayNames = new Set([...origins].map(origin => new URL(origin).hostname));
  const session = crypto.randomBytes(32).toString('hex');

  const hostnameOf = header => {
    const match = /^(\[[0-9a-f:.]+\]|[^:[\]\s/]+)(?::\d+)?$/iu.exec(String(header ?? '').trim());
    return match ? normalizeHostname(match[1]) : null;
  };
  const isDirect = name => name !== null
    && (directNames.has(name) || (wildcard && net.isIP(name.replace(/^\[|\]$/gu, '')) !== 0));

  function originAllowed(headers) {
    if (headers.origin === undefined) return true;
    const origin = parseOrigin(headers.origin);
    if (!origin) return false;
    return origins.has(origin)
      || (isDirect(hostnameOf(headers.host)) && parseOrigin(`http://${headers.host}`) === origin);
  }

  function authenticated(headers) {
    if (!token) return true;
    const bearer = /^Bearer\s+(.+)$/iu.exec(headers.authorization ?? '');
    if (bearer) return sameSecret(bearer[1].trim(), token);
    const cookie = String(headers.cookie ?? '').split(';').map(part => part.trim())
      .find(part => part.startsWith(`${COOKIE_NAME}=`));
    return cookie !== undefined && sameSecret(cookie.slice(COOKIE_NAME.length + 1), session);
  }

  const forbidden = key => new ApiError(403, 'forbidden', t(key));

  /** Host・Origin・中継の検査。鍵の入力画面にも効かせる。 */
  function checkSource(req) {
    const { headers } = req;
    const name = hostnameOf(headers.host);
    if (!isDirect(name) && !relayNames.has(name)) throw forbidden('web-editor.server.error.host');
    // 鍵なしで動いているのに中継を通ってきた要求は、外から届いている。
    const relayed = Object.keys(headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-'));
    if (!token && relayed) throw forbidden('web-editor.server.error.relayed');
    const upgrade = headers.upgrade !== undefined;
    if ((upgrade || !SAFE_METHODS.has(req.method)) && !originAllowed(headers)) {
      throw forbidden('web-editor.server.error.origin');
    }
  }

  return {
    requiresToken: Boolean(token),
    checkSource,
    isAuthenticated: req => authenticated(req.headers),
    checkAuth(req) {
      if (!authenticated(req.headers)) throw new ApiError(401, 'unauthorized', t('web-editor.server.error.unauthorized'));
    },
    /** 鍵が合えば、この起動の間だけ有効な Cookie の値を返す。 */
    login(candidate, req) {
      if (!token || typeof candidate !== 'string' || !sameSecret(candidate, token)) return null;
      const secure = String(req.headers.origin ?? '').startsWith('https:') ? '; Secure' : '';
      return `${COOKIE_NAME}=${session}; Path=/; HttpOnly; SameSite=Strict${secure}`;
    },
  };
}
