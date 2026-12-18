import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { run } from '../src/cli.mjs';
import { resolveRuntimePaths } from '../src/runtime-diagnostics.mjs';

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

test('render and lint only launch canonical entries from trusted distributions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'akari-cli-distributions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const managed = join(home, 'app');
  const resources = join(root, 'Resources');
  const launcherDirectory = join(managed, 'packages', 'akari-launcher', 'src');
  const env = { HOME: home, USERPROFILE: home, AKARI_HOME: home, AKARI_APP_RESOURCES: resources };
  await mkdir(launcherDirectory, { recursive: true });

  for (const [command, pkg, key] of [['render', 'render-cut', 'render_cut'], ['lint', 'edit-lint', 'edit_lint']]) {
    const entry = (distribution) => join(distribution, 'packages', pkg, 'bin', `${pkg}.mjs`);
    const managedEntry = entry(managed);
    const bundledEntry = entry(resources);
    const ancestorEntry = entry(root);
    for (const location of [managedEntry, bundledEntry]) {
      await mkdir(dirname(location), { recursive: true });
      await writeFile(location, '');
    }

    const check = async (resolvedPath, origin, launch) => {
      const runtime = resolveRuntimePaths({ env, launcherDirectory });
      assert.deepEqual(runtime[key], { path: resolvedPath, origin });
      const calls = [];
      const result = await run([command, '.'], {
        env, runtime, error: () => {}, spawn: (_, args) => { calls.push(args[0]); return { status: 19 }; },
      });
      assert.deepEqual(calls, launch ? [await realpath(resolvedPath)] : [], `${command}: ${origin}`);
      assert.equal(result.exitCode, launch ? 19 : 2, `${command}: ${origin}`);
    };

    await mkdir(dirname(ancestorEntry), { recursive: true });
    await writeFile(ancestorEntry, '');
    await check(ancestorEntry, 'monorepo', false);
    await rm(ancestorEntry);
    await check(managedEntry, 'managed-app', true);
    await rm(managedEntry);
    await check(bundledEntry, 'app-bundle', true);

    if (process.platform !== 'win32') {
      const outside = join(root, `${pkg}-outside.mjs`);
      await writeFile(outside, '');
      await symlink(outside, managedEntry);
      await check(managedEntry, 'managed-app', false);
      await rm(managedEntry);
      await rm(bundledEntry);
      await symlink(outside, bundledEntry);
      await check(bundledEntry, 'app-bundle', false);
    }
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
  const home = join(root, 'home');
  const env = { ...process.env, HOME: home, USERPROFILE: home, AKARI_HOME: home, AKARI_NO_AUTO_UPDATE: '1', AKARI_RENDER_VIA_LAUNCHER: '' };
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
    const lines = result.stderr.trimEnd().split('\n');
    assert.equal(lines.length, 1, result.stderr);
    const [guidance] = lines;
    assert.match(guidance, /^render-cut refused: \.akari\/lint\.json is missing or not PASS/u);
    assert.doesNotMatch(guidance, /run edit-lint first/u);
    assert.match(guidance, /akari lint --write ["']project with spaces["']/u);
    assert.match(guidance, lang === 'ja' ? /実行/u : /run/iu);
    const refusal = result.stdout.trimEnd().match(/^REFUSED code=lint-not-pass detail=(.*)$/u);
    assert.ok(refusal, result.stdout);
    assert.equal(JSON.parse(refusal[1]).message, guidance.replace('render-cut refused: ', ''));
  }
});
