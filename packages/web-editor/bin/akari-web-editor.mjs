#!/usr/bin/env node
import { statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { t } from '../../i18n/index.mjs';
import { startWebEditor } from '../src/server.mjs';
import { TOKEN_ENV } from '../src/security.mjs';

const DEFAULT_PORT = 4580;

function fail(message) {
  console.error(message);
  process.exit(2);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string', default: '127.0.0.1' },
      port: { type: 'string', default: String(DEFAULT_PORT) },
      engine: { type: 'string', default: 'auto' },
      'allow-origin': { type: 'string', multiple: true, default: [] },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (error) {
  fail(error.message);
}
const { values, positionals } = parsed;
const usage = t('web-editor.cli.usage.text', { port: DEFAULT_PORT, name: TOKEN_ENV });
if (values.help) { console.log(usage); process.exit(0); }
const port = Number(values.port);
if (positionals.length !== 1 || !Number.isInteger(port) || port < 0 || port > 65535
  || !['auto', 'gpu', 'osr'].includes(values.engine)) fail(usage);
const projectRoot = path.resolve(positionals[0]);
if (!statSync(path.join(projectRoot, 'edit.json'), { throwIfNoEntry: false })?.isFile()) {
  fail(t('web-editor.cli.error.noProject', { path: projectRoot }));
}

let editor;
try {
  editor = await startWebEditor({
    projectRoot, host: values.host, port, engine: values.engine, allowOrigins: values['allow-origin'],
  });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
console.log(t('web-editor.cli.status.ready', { url: `${editor.url}/editor/`, project: projectRoot }));
if (editor.requiresToken) console.log(t('web-editor.cli.status.token', { name: TOKEN_ENV }));

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    editor.close().finally(() => process.exit(0));
  });
}
