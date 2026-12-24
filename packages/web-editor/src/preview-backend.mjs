import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PREVIEW_SERVER = fileURLToPath(new URL('../../preview-server/src/server.mjs', import.meta.url));
const START_TIMEOUT_MS = 30000;

/** preview-server を loopback の空きポートで起動し、待ち受けたら { origin, port, close } を返す。 */
export function startPreviewBackend({ projectRoot, env = process.env, onExit = () => {} }) {
  const childEnv = { ...env };
  // 外部 origin の検査は手前のサーバーで済ませる。内側は loopback だけを相手にする。
  delete childEnv.AKARI_PREVIEW_ALLOWED_ORIGINS;
  const child = spawn(process.execPath, [PREVIEW_SERVER, projectRoot, '--host', '127.0.0.1', '--port', '0'], {
    env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let log = '';
    let ready = false;
    const fail = detail => {
      clearTimeout(timer);
      child.kill();
      reject(new Error(`preview-server did not start: ${detail}`));
    };
    const timer = setTimeout(() => fail('timeout'), START_TIMEOUT_MS);
    const read = chunk => {
      if (ready) return;
      log = `${log}${chunk}`.slice(-8000);
      const match = /bind: 127\.0\.0\.1:(\d+)/u.exec(log);
      if (!match) return;
      ready = true;
      clearTimeout(timer);
      resolve({ port: Number(match[1]), origin: `http://127.0.0.1:${match[1]}`, close: () => child.kill() });
    };
    child.stdout.on('data', read);
    child.stderr.on('data', chunk => { process.stderr.write(chunk); read(chunk); });
    child.on('error', error => fail(error.message));
    child.on('exit', code => {
      if (ready) onExit(code);
      else fail(log.trim() || `exit ${code}`);
    });
  });
}
