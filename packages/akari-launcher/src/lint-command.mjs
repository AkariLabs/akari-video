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
  const forwarded = [];
  let writeReports = false;
  let json = false;
  let missingValueFlag;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      const log = options.log ?? ((line) => console.log(line));
      for (const line of lintHelp()) log(line);
      return { exitCode: 0 };
    }
    if (argument === '--write') {
      writeReports = true;
      continue;
    }
    if (argument === '--fix') writeReports = true;
    if (argument === '--json') json = true;
    if (VALUE_FLAGS.has(argument)) {
      if (index === argv.length - 1) {
        missingValueFlag = argument;
        break;
      }
      forwarded.push(argument, argv[++index]);
      continue;
    }
    forwarded.push(argument);
  }
  if (!hasProjectArgument(forwarded, VALUE_FLAGS)) forwarded.push('.');
  if (!writeReports) forwarded.push('--no-reports');
  // Preserve the child's missing-value error without consuming a launcher default.
  if (missingValueFlag) forwarded.push(missingValueFlag);

  const runtime = options.runtime ?? resolveRuntimePaths({ env: options.env ?? process.env });
  const result = runNodeCli({
    script: options.editLintPath ?? runtime.edit_lint?.path,
    packageName: 'edit-lint',
    appBundlePath: runtime.app_bundle?.path,
    missingKey: 'cli.lint.error.scriptMissing',
  }, forwarded, options);
  if (!writeReports && !json && (result.exitCode === 0 || result.exitCode === 1)) {
    const log = options.log ?? (options.stdio === 'pipe' ? null : console.log);
    log?.(cliText('cli.lint.result.readOnly'));
  }
  return result;
}

export function runEditLintCommand(argv, options) {
  return runLintCommand(['--write', ...argv], options);
}
