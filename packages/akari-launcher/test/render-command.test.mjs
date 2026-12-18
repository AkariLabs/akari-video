import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/cli.mjs';

const AKARI = fileURLToPath(new URL('../bin/akari.mjs', import.meta.url));
const RENDER_CUT = fileURLToPath(new URL('../../render-cut/bin/render-cut.mjs', import.meta.url));

test('render and render-cut forward arguments, Electron settings, and exit codes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'akari-render-command-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { AKARI_HOME: root, AKARI_NO_AUTO_UPDATE: '1' };
  for (const [argv, expected] of [
    [['render', root, '--engine', 'osr'], [root, '--engine', 'osr']],
    [['render-cut', '--engine', 'osr', root, '--out=output.mp4'], ['--engine', 'osr', root, '--out=output.mp4']],
    [['render', '--engine', 'osr', '--out', 'output.mp4'], ['.', '--engine', 'osr', '--out', 'output.mp4']],
    [['render', '--help'], ['.', '--help']],
  ]) {
    const calls = [];
    const result = await run(argv, {
      env, projectRoot: root, cwd: root, electronRuntime: true,
      runtime: { render_cut: { path: RENDER_CUT } },
      spawn: (...args) => { calls.push(args); return { status: 19 }; },
    });
    assert.equal(result.exitCode, 19, argv.join(' '));
    assert.equal(calls.length, 1);
    const [[execPath, args, options]] = calls;
    assert.equal(execPath, process.execPath);
    assert.deepEqual(args, [RENDER_CUT, ...expected]);
    assert.equal(options.cwd, root);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  }
});

test('akari render adds a lint command to refusal guidance and preserves the progress code', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'akari-render-refusal-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectName = 'project with spaces';
  const project = join(root, projectName);
  await mkdir(project);
  await writeFile(join(project, 'edit.json'), JSON.stringify({
    version: 2, output: { width: 320, height: 180, fps: 30 }, sources: [],
    tracks: [{ id: 'visual', lane: 'visual', items: [
      { id: 'title', at: 0, duration: 30, source: { kind: 'html', path: 'title.html' } },
    ] }],
  }));
  const opts = { cwd: root, encoding: 'utf8', timeout: 15_000 };
  const env = { ...process.env, AKARI_HOME: join(root, 'home'), AKARI_NO_AUTO_UPDATE: '1', AKARI_RENDER_VIA_LAUNCHER: '' };
  const args = [projectName, '--engine', 'osr', '--plan-only', '--progress'];
  const direct = spawnSync(process.execPath, [RENDER_CUT, ...args], { ...opts, env: { ...env, AKARI_LANG: 'en' } });
  assert.equal(direct.status, 1, direct.stderr);
  assert.match(direct.stderr, /run edit-lint first/u);
  assert.doesNotMatch(direct.stderr, /akari lint --write/u);
  assert.match(direct.stdout, /^REFUSED code=lint-not-pass /mu);

  for (const [command, lang] of [['render', 'en'], ['render-cut', 'ja']]) {
    if (command === 'render-cut') {
      await mkdir(join(project, '.akari'));
      await writeFile(join(project, '.akari', 'lint.json'), '{"verdict":"fail"}');
    }
    const result = spawnSync(process.execPath, [AKARI, command, ...args], { ...opts, env: { ...env, AKARI_LANG: lang } });
    assert.equal(result.status, direct.status, `${result.stdout}\n${result.stderr}`);
    assert.equal(result.stdout, direct.stdout);
    const guidance = result.stderr.trimEnd().split('\n').at(-1);
    assert.match(guidance, /akari lint --write ["']project with spaces["']/u);
    assert.match(guidance, lang === 'ja' ? /実行/u : /run/iu);
  }
});
