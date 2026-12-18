import { existsSync } from 'node:fs';

import { cliText } from './i18n.mjs';
import { hasProjectArgument, runNodeCli } from './node-cli.mjs';
import { resolveRuntimePaths } from './runtime-diagnostics.mjs';

// render-cut の値付きオプション（--flag=value 形式には次の引数がない）。
const VALUE_FLAGS = new Set([
  '--preview', '--codec', '--engine', '--gpu-preference', '--decoder-stall-ms', '--decoder-retries',
  '--out', '--quality', '--encoder', '--fps', '--scale-to', '--bake-cache', '--bake-cache-max',
]);

export function runRenderCommand(argv, options = {}) {
  const runtime = options.runtime ?? resolveRuntimePaths({ env: options.env ?? process.env });
  const renderCutPath = runtime.render_cut?.path;
  if (!renderCutPath || !existsSync(renderCutPath)) {
    const error = options.error ?? ((line) => console.error(line));
    error(cliText('cli.render.error.scriptMissing'));
    return { exitCode: 2 };
  }

  const forwarded = hasProjectArgument(argv, VALUE_FLAGS) ? argv : ['.', ...argv];
  return runNodeCli(renderCutPath, forwarded, options, { AKARI_RENDER_VIA_LAUNCHER: '1' });
}
