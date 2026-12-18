import { hasProjectArgument, runNodeCli } from './node-cli.mjs';
import { resolveRuntimePaths } from './runtime-diagnostics.mjs';

// render-cut の値付きオプション（--flag=value 形式には次の引数がない）。
const VALUE_FLAGS = new Set([
  '--preview', '--codec', '--engine', '--gpu-preference', '--decoder-stall-ms', '--decoder-retries',
  '--out', '--quality', '--encoder', '--fps', '--scale-to', '--bake-cache', '--bake-cache-max',
]);

export function runRenderCommand(argv, options = {}) {
  const runtime = options.runtime ?? resolveRuntimePaths({ env: options.env ?? process.env });
  const forwarded = hasProjectArgument(argv, VALUE_FLAGS) ? argv : ['.', ...argv];
  return runNodeCli({
    script: runtime.render_cut?.path,
    packageName: 'render-cut',
    appBundlePath: runtime.app_bundle?.path,
    missingKey: 'cli.render.error.scriptMissing',
  }, forwarded, options, { AKARI_RENDER_VIA_LAUNCHER: '1' });
}
