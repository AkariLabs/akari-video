import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { cliText } from './i18n.mjs';
import { resolveAkariHome } from './update-check.mjs';

// 値を取るオプションの次の引数は、プロジェクトの位置引数ではない。
export function hasProjectArgument(argv, valueFlags) {
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--') return index + 1 < argv.length;
    if (valueFlags.has(argument)) {
      index += 1;
      continue;
    }
    if (!argument.startsWith('-')) return true;
  }
  return false;
}

function realPathOrNull(location) {
  if (!location) return null;
  try {
    return realpathSync(location);
  } catch {
    return null;
  }
}

function launcherCheckout() {
  const directory = realPathOrNull(new URL('.', import.meta.url));
  if (!directory) return null;
  const root = resolve(directory, '..', '..', '..');
  return directory === join(root, 'packages', 'akari-launcher', 'src') ? root : null;
}

export function runNodeCli({ script, packageName, appBundlePath, missingKey }, argv, options, extraEnv = {}) {
  const env = { ...(options.env ?? process.env), ...extraEnv };
  const electron = options.electronRuntime ?? Boolean(process.versions.electron);
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';

  const error = options.error ?? ((line) => console.error(line));
  const entry = realPathOrNull(script);
  if (!entry) {
    error(cliText(missingKey));
    return { exitCode: 2 };
  }
  // As in doctor, ancestor search does not establish trust. Compare the real
  // entry with the expected location under each canonical distribution root.
  const roots = [launcherCheckout(), realPathOrNull(join(resolveAkariHome(env), 'app')), realPathOrNull(appBundlePath)];
  if (!roots.some((root) => root && entry === join(root, 'packages', packageName, 'bin', `${packageName}.mjs`))) {
    error(cliText('cli.launcher.error.untrustedCli', { package: packageName }));
    return { exitCode: 2 };
  }

  const spawn = options.spawn ?? spawnSync;
  const result = spawn(options.execPath ?? process.execPath, [entry, ...argv], {
    stdio: options.stdio ?? 'inherit',
    cwd: options.cwd ?? process.cwd(),
    env
  });
  return {
    exitCode: typeof result?.status === 'number' ? result.status : 2,
    stdout: result?.stdout,
    stderr: result?.stderr
  };
}
