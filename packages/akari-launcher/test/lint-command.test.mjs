import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { setLanguage } from '../../i18n/index.mjs';
import { lintHelp, runLintCommand } from '../src/lint-command.mjs';

const EDIT_LINT = fileURLToPath(new URL('../../edit-lint/bin/edit-lint.mjs', import.meta.url));
const AKARI = fileURLToPath(new URL('../bin/akari.mjs', import.meta.url));
const HOME = await mkdtemp(join(tmpdir(), 'akari-lint-home-'));
after(() => rm(HOME, { recursive: true, force: true }));
const CHILD_ENV = { ...process.env, HOME, USERPROFILE: HOME, AKARI_HOME: HOME, AKARI_LANG: 'ja', AKARI_NO_AUTO_UPDATE: '1' };

const EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [
    {
      id: 't-audio',
      lane: 'audio',
      items: [{ id: 'title', at: 0, duration: 30, source: { kind: 'html', path: 'overlays/t.html' } }],
    },
    {
      id: 't-visual',
      lane: 'visual',
      items: [
        { id: 'b', at: 60, duration: 30, source: { kind: 'html', path: 'overlays/b.html' } },
        { id: 'a', at: 0, duration: 30, source: { kind: 'html', path: 'overlays/a.html' } },
      ],
    },
    { id: 't-empty', lane: 'visual', items: [] },
  ],
};

async function makeProject(t) {
  const root = await mkdtemp(join(tmpdir(), 'akari-lint-command-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.akari'), { recursive: true });
  await mkdir(join(root, 'overlays'), { recursive: true });
  await writeFile(join(root, 'edit.json'), `${JSON.stringify(EDIT, null, 2)}\n`);
  for (const name of ['a', 'b', 't']) await writeFile(join(root, 'overlays', `${name}.html`), '<div></div>\n');
  return root;
}

function fakeSpawn(status = 0) {
  const calls = [];
  const spawn = (execPath, args, options) => {
    calls.push({ execPath, args, options });
    return { status };
  };
  return { calls, spawn };
}

test('help documents the read-only default and --fix', () => {
  setLanguage('ja');
  try {
    const text = lintHelp().join('\n');
    assert.match(text, /akari lint \[<project>\] \[--fix\]/u);
    assert.match(text, /既定ではファイルを書き換えず/u);
    assert.match(text, /--fix/u);
  } finally {
    setLanguage(undefined);
  }
});

test('the default run is read-only: no writes and a --fix notice', async (t) => {
  const root = await makeProject(t);
  const before = {
    text: await readFile(join(root, 'edit.json'), 'utf8'),
    mtime: (await stat(join(root, 'edit.json'))).mtimeMs,
  };

  const result = await runLintCommand([root], {
    editLintPath: EDIT_LINT,
    stdio: 'pipe',
    env: CHILD_ENV,
  });
  const stdout = result.stdout.toString('utf8');

  assert.equal(result.exitCode, 1);
  assert.match(stdout, /`--fix` で直せます/u);
  assert.equal(await readFile(join(root, 'edit.json'), 'utf8'), before.text);
  assert.equal((await stat(join(root, 'edit.json'))).mtimeMs, before.mtime);
  assert.equal(existsSync(join(root, '.akari', 'lint.json')), false);
});

test('--fix rewrites the project and prints the change summary first', async (t) => {
  const root = await makeProject(t);
  const before = await readFile(join(root, 'edit.json'), 'utf8');

  const result = await runLintCommand([root, '--fix'], {
    editLintPath: EDIT_LINT,
    stdio: 'pipe',
    env: CHILD_ENV,
  });
  const stdout = result.stdout.toString('utf8');
  const lines = stdout.split('\n');

  assert.equal(result.exitCode, 0);
  assert.match(lines[0], /^修正しました（--fix）: 1 ファイル$/u);
  assert.match(stdout, /^--- a\/edit\.json$/mu);
  assert.match(stdout, /バックアップ: \.akari\/work\/tmp\/lint-fix-/u);
  assert.doesNotMatch(stdout, /akari lint --write/u);
  assert.notEqual(await readFile(join(root, 'edit.json'), 'utf8'), before);
  assert.equal(existsSync(join(root, '.akari', 'lint.json')), true);
});

test('forwards the project, flags and --no-reports to edit-lint', async () => {
  const cases = [
    { argv: [], expected: [EDIT_LINT, '.', '--no-reports'] },
    { argv: ['/tmp/some-project'], expected: [EDIT_LINT, '/tmp/some-project', '--no-reports'] },
    { argv: ['--fix'], expected: [EDIT_LINT, '--fix', '.'] },
    { argv: ['--engine', 'gpu'], expected: [EDIT_LINT, '--engine', 'gpu', '.', '--no-reports'] },
    { argv: ['--engine=osr', '/tmp/p', '--media'], expected: [EDIT_LINT, '--engine=osr', '/tmp/p', '--media', '--no-reports'] },
    { argv: ['--ffprobe', '--write'], expected: [EDIT_LINT, '--ffprobe', '--write', '.', '--no-reports'] },
    { argv: ['--ffprobe', '--fix'], expected: [EDIT_LINT, '--ffprobe', '--fix', '.', '--no-reports'] },
    { argv: ['--ffprobe', '--no-reports'], expected: [EDIT_LINT, '--ffprobe', '--no-reports', '.', '--no-reports'] },
    { argv: ['--ffprobe', '--help'], expected: [EDIT_LINT, '--ffprobe', '--help', '.', '--no-reports'] },
    { argv: ['/tmp/p', '--ffprobe'], expected: [EDIT_LINT, '/tmp/p', '--no-reports', '--ffprobe'] },
    { argv: ['--ffprobe'], expected: [EDIT_LINT, '.', '--no-reports', '--ffprobe'] },
  ];
  for (const entry of cases) {
    const { calls, spawn } = fakeSpawn(0);
    const result = await runLintCommand(entry.argv, { editLintPath: EDIT_LINT, spawn });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(calls[0].args, entry.expected);
    assert.equal(calls[0].execPath, process.execPath);
  }
});

test('a missing --ffprobe value remains a child parse error with no reports', async (t) => {
  const root = await makeProject(t);
  const result = await runLintCommand([root, '--ffprobe'], {
    editLintPath: EDIT_LINT, stdio: 'pipe', env: CHILD_ENV,
  });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr.toString('utf8'), /--ffprobe requires a path/u);
  assert.equal(existsSync(join(root, '.akari', 'lint.json')), false);
});

test('--write enables edit-lint reports without forwarding the launcher flag', async () => {
  const { calls, spawn } = fakeSpawn();
  const result = await runLintCommand(['--write', '--engine', 'osr'], { editLintPath: EDIT_LINT, spawn });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(calls[0].args, [EDIT_LINT, '--engine', 'osr', '.']);
});

for (const args of [['lint'], ['lint', '--json'], ['lint', '--write'], ['edit-lint']]) {
  test(`akari ${args.join(' ')} checks the current directory with the expected report behavior`, async (t) => {
    const root = await makeProject(t);
    const track = EDIT.tracks[1];
    const edit = { ...EDIT, tracks: [{ ...track, items: [...track.items].reverse() }] };
    const editText = JSON.stringify(edit);
    await writeFile(join(root, 'edit.json'), editText);
    const result = spawnSync(process.execPath, [AKARI, ...args], {
      cwd: root, env: CHILD_ENV, encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(await readFile(join(root, 'edit.json'), 'utf8'), editText);
    const lintPath = join(root, '.akari', 'lint.json');
    const reportPath = join(root, '.akari', 'reports', 'edit-lint-report.html');
    const writes = args.includes('--write') || args[0] === 'edit-lint';
    const notice = /書き出し用の検査記録は保存していません。.*akari lint --write/u;
    if (writes) {
      assert.doesNotMatch(result.stdout, notice);
    } else if (args.includes('--json')) {
      assert.equal(JSON.parse(result.stdout).verdict, 'pass');
      assert.doesNotMatch(result.stderr, notice);
    } else {
      const lines = result.stdout.trimEnd().split('\n');
      assert.match(lines[0], /^PASS:/u);
      assert.match(lines.at(-1), notice);
      assert.equal(lines.filter((line) => notice.test(line)).length, 1);
    }
    assert.equal(existsSync(lintPath), writes);
    assert.equal(existsSync(reportPath), writes);
    if (writes) assert.equal(JSON.parse(await readFile(lintPath, 'utf8')).verdict, 'pass');
  });
}

test('propagates the child exit code and reports a missing edit-lint', async () => {
  const failed = fakeSpawn(1);
  assert.equal((await runLintCommand(['.', '--fix'], { editLintPath: EDIT_LINT, spawn: failed.spawn })).exitCode, 1);
  const unknown = fakeSpawn(null);
  assert.equal((await runLintCommand(['.'], { editLintPath: EDIT_LINT, spawn: unknown.spawn })).exitCode, 2);

  const errors = [];
  const result = await runLintCommand(['.'], {
    editLintPath: join(tmpdir(), 'missing-edit-lint.mjs'),
    error: line => errors.push(line),
  });
  assert.equal(result.exitCode, 2);
  assert.match(errors.join('\n'), /edit-lint が見つかりません/u);
});
