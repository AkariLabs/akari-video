import { spawnSync } from 'node:child_process';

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

export function runNodeCli(script, argv, options = {}, extraEnv = {}) {
  const env = { ...(options.env ?? process.env), ...extraEnv };
  const electron = options.electronRuntime ?? Boolean(process.versions.electron);
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';

  const spawn = options.spawn ?? spawnSync;
  const result = spawn(options.execPath ?? process.execPath, [script, ...argv], {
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
