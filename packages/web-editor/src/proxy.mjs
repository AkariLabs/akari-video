import http from 'node:http';
import net from 'node:net';

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade']);
// 鍵は手前で確かめ終えている。内側へは渡さない。
const PRIVATE = new Set(['authorization', 'cookie']);

function innerHeaders(headers, port) {
  const result = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HOP_BY_HOP.has(name) && !PRIVATE.has(name)) result[name] = value;
  }
  result.host = `127.0.0.1:${port}`;
  if (headers.origin !== undefined) result.origin = `http://127.0.0.1:${port}`;
  return result;
}

/** 内側の preview-server へ中継する。応答を送り終えたら解決する。 */
export function proxyRequest(req, res, port) {
  return new Promise(resolve => {
    const headers = innerHeaders(req.headers, port);
    if (req.headers['transfer-encoding']) headers['transfer-encoding'] = req.headers['transfer-encoding'];
    const inner = http.request({ host: '127.0.0.1', port, method: req.method, path: req.url, headers }, response => {
      const responseHeaders = Object.fromEntries(Object.entries(response.headers)
        .filter(([name]) => !HOP_BY_HOP.has(name)));
      res.writeHead(response.statusCode, responseHeaders);
      response.pipe(res);
      response.on('error', () => res.destroy());
    });
    inner.on('error', () => {
      if (res.headersSent) { res.destroy(); return; }
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'preview-server is not reachable', code: 'preview_unavailable' }));
    });
    res.on('close', () => { inner.destroy(); resolve(); });
    req.pipe(inner);
  });
}

/** WebSocket の接続を、要求行と見出しを組み直して内側へつなぐ。 */
export function proxyUpgrade(req, socket, head, port) {
  const inner = net.connect(port, '127.0.0.1', () => {
    const headers = { ...innerHeaders(req.headers, port), connection: 'Upgrade', upgrade: 'websocket' };
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    inner.write(`GET ${req.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) inner.write(head);
    inner.pipe(socket);
    socket.pipe(inner);
  });
  const close = () => { inner.destroy(); socket.destroy(); };
  inner.on('error', close);
  socket.on('error', close);
  inner.on('close', close);
  socket.on('close', close);
}
