import { existsSync } from 'node:fs';

import { cliText } from './i18n.mjs';
import { hasProjectArgument, runNodeCli } from './node-cli.mjs';
import { resolveRuntimePaths } from './runtime-diagnostics.mjs';

// 値を 1 つ取るオプション。プロジェクトの位置引数と取り違えないよう読み飛ばす。
const VALUE_FLAGS = new Set([
  '--engine',
  '--silence-error-seconds',
  '--max-volume-error-db',
  '--caption-silence-warn-percent',
  '--declarations',
  '--ffprobe'
]);

export function lintHelp() {
  return [
    cliText('cli.lint.help.usage'),
    '',
    cliText('cli.lint.help.description'),
    cliText('cli.lint.help.project'),
    cliText('cli.lint.help.write'),
    cliText('cli.lint.help.fix'),
    cliText('cli.lint.help.media'),
    cliText('cli.lint.help.json'),
    cliText('cli.lint.help.engine'),
    cliText('cli.lint.help.help')
  ];
}

/**
 * `akari lint` は既定で読み取り専用。`--write` と `--fix` は検査レポートを作る。
 */
export async function runLintCommand(argv, options = {}) {
  const log = options.log ?? ((line) => console.log(line));
  const error = options.error ?? ((line) => console.error(line));

  if (argv.includes('--help') || argv.includes('-h')) {
    for (const line of lintHelp()) log(line);
    return { exitCode: 0 };
  }

  const runtime = options.runtime ?? resolveRuntimePaths({ env: options.env ?? process.env });
  const editLintPath = options.editLintPath ?? runtime.edit_lint?.path ?? null;
  if (!editLintPath || !existsSync(editLintPath)) {
    error(cliText('cli.lint.error.scriptMissing'));
    return { exitCode: 2 };
  }

  const forwarded = [];
  let writeReports = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--write') {
      writeReports = true;
      continue;
    }
    forwarded.push(argument);
    if (VALUE_FLAGS.has(argument) && index + 1 < argv.length) forwarded.push(argv[++index]);
  }
  if (!hasProjectArgument(forwarded, VALUE_FLAGS)) forwarded.push('.');
  if (!writeReports && !forwarded.includes('--fix')) forwarded.push('--no-reports');
  return runNodeCli(editLintPath, forwarded, options);
}

export function runEditLintCommand(argv, options) {
  return runLintCommand(['--write', ...argv], options);
}
