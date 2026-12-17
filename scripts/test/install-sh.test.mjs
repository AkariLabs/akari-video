import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const installer = join(repo, 'install.sh');
const launcher = 'packages/akari-launcher/bin/akari.mjs';
const renderCut = 'packages/render-cut/bin/render-cut.mjs';
const tarVersion = spawnSync('/usr/bin/tar', ['--version'], { encoding: 'utf8' }).stdout || '';
const hasBsdTar = tarVersion.includes('bsdtar');

const fakeTools = {
  uname: 'if [[ "$1" == -s ]]; then echo "$TEST_OS"; else echo x86_64; fi',
  sudo: 'exit 1',
  ffmpeg: 'echo "ffmpeg version test"',
  curl: String.raw`
    printf '%s\n' "$*" >> "$TEST_ROOT/curl"
    url=
    output=
    while [[ $# -gt 0 ]]; do
      case "$1" in
        https://*) url="$1"; shift ;;
        -o) output="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    case "$url" in
      */latest.json) [[ "$TEST_FEED" != unavailable ]] || exit 22
        printf '%s\n' "$TEST_STABLE_FEED" ;;
      */prerelease.json) [[ "$TEST_FEED" != unavailable ]] || exit 22
        printf '%s\n' '{"schema":1,"product":"1.8.0-beta.5"}' ;;
      https://api.github.com/*/tags*) [[ "$TEST_FEED" != unavailable ]] || exit 22
        printf '%s\n' '[{"name":"v1.7.9"},{"name":"v1.8.0-beta.5"}]' ;;
      https://nodejs.org/*) cp "$TEST_ROOT/portable.tgz" "$output" ;;
      https://codeload.github.com/*)
        [[ -z "$output" ]] || exec cp "$TEST_ROOT/release.tgz" "$output"
        cat "$TEST_ROOT/release.tgz"
        exit "$TEST_CURL_EXIT" ;;
      *) exit 99 ;;
    esac`,
  tar: String.raw`
    printf '%s\n' "$*" >> "$TEST_ROOT/tar"
    if [[ "$1" == --version ]]; then
      if [[ "$TEST_TAR_KIND" == bsd ]]; then exec /usr/bin/tar "$@"; fi
      echo 'tar (GNU tar) fixture'
      exit 0
    fi
    if [[ "$TEST_TAR_FAIL" == 1 ]]; then cat >/dev/null; exit 2; fi
    if [[ "$TEST_BSD_TAR" == 1 && "$TEST_TAR_KIND" == gnu ]]; then
      # Translate GNU's root-only exclusions for the macOS fixture tar.
      args=()
      for arg in "$@"; do
        case "$arg" in
          --anchored|--no-wildcards-match-slash) ;;
          --exclude=\*/apps) args+=(--exclude=release/apps) ;;
          --exclude=\*/evidence) args+=(--exclude=release/evidence) ;;
          *) args+=("$arg") ;;
        esac
      done
      set -- "${'$'}{args[@]}"
    fi
    exec /usr/bin/tar "$@"`,
  node: String.raw`
    if [[ "$1" == --version ]]; then
      case "$0" in */node-v*/bin/node) echo v20.20.2 ;; *) echo "$TEST_NODE_VERSION" ;; esac
    else
      if [[ "$TEST_REQUIRE_PORTABLE" == 1 && "$0" != */node-v*/bin/node ]]; then exit 89; fi
      exec "$TEST_REAL_NODE" "$@"
    fi`,
  npm: String.raw`
    if [[ "$1" == --version ]]; then
      case "$0" in
        */node-v*/bin/npm) ;;
        *) [[ "$TEST_NPM_FAIL" == 0 ]] || exit 1 ;;
      esac
      echo 10.0.0
      exit
    fi
    printf '%s\n' "${'$'}{ONNXRUNTIME_NODE_INSTALL-unset}" "$TMPDIR" "$PWD" "$*" "$npm_config_cache" "$electron_config_cache" >> "$TEST_ROOT/npm"
    echo "fixture npm install"
    [[ "$TEST_ELECTRON" != missing ]] || exit 0
    dist="$PWD/node_modules/electron/dist"
    mkdir -p "$dist"
    if [[ "$TEST_REAL_PLATFORM" == darwin ]]; then
      binary="Electron.app/Contents/MacOS/Electron"
    else
      binary="electron"
    fi
    mkdir -p "$(dirname "$dist/$binary")"
    printf 'module.exports = require("node:path").join(__dirname, "dist", "%s");\n' "$binary" > "$dist/../index.js"
    if [[ "$TEST_ELECTRON" == directory ]]; then
      mkdir -p "$dist/$binary"
    else
      touch "$dist/$binary"
      if [[ "$TEST_ELECTRON" != non-executable ]]; then chmod +x "$dist/$binary"; fi
    fi
    touch "$dist/LICENSE" "$dist/LICENSES.chromium.html"
    if [[ "$TEST_ELECTRON" != partial ]]; then touch "$dist/version"; fi`,
};

async function fixture(t, { missing = '', oldLauncher = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'akari-install-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  const akariHome = join(root, 'AKARI data "quoted"');
  const source = join(root, 'release');
  const portable = 'node-v20.20.2-linux-x64';
  await Promise.all([bin, home, tmp, join(root, portable, 'bin')].map(path => mkdir(path, { recursive: true })));
  for (const [name, body] of Object.entries(fakeTools)) {
    await writeFile(join(bin, name), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
  }
  for (const tool of ['node', 'npm']) {
    const path = join(root, portable, 'bin', tool);
    await writeFile(path, '#!/bin/bash\n' + fakeTools[tool] + '\n', { mode: 0o755 });
  }
  const files = {
    'package.json': '{"workspaces":["packages/*","apps/*"]}',
    [launcher]: 'if (process.argv[2] !== "skills") console.log(JSON.stringify({ home: process.env.AKARI_HOME, args: process.argv.slice(2), pathHead: process.env.PATH?.split(":")[0] }));',
    [renderCut]: '',
    'apps/shell/keep-when-enabled': '',
    'evidence/sample': '',
    'packages/sample/apps/keep': '',
    'packages/sample/evidence/keep': '',
  };
  for (const [name, content] of Object.entries(files)) {
    if (name === missing) continue;
    const path = join(source, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  // The scaffold script is byte-identical to the entry point in older releases.
  const entry = oldLauncher ? 'templates/project-default/akari.sh' : 'akari.sh';
  await copyFile(join(repo, entry), join(source, 'akari.sh'));
  const runner = 'packages/osr-export/src';
  await mkdir(join(source, runner), { recursive: true });
  for (const file of ['runner.mjs', 'gpu-preference.mjs']) {
    await copyFile(join(repo, runner, file), join(source, runner, file));
  }
  for (const [archive, dir] of [['release.tgz', 'release'], ['portable.tgz', portable]]) {
    const tar = spawnSync('/usr/bin/tar', ['-czf', join(root, archive), '-C', root, dir], { encoding: 'utf8' });
    assert.equal(tar.status, 0, tar.stderr);
  }
  const env = {
    PATH: bin + ':/usr/bin:/bin',
    HOME: home,
    SHELL: '/bin/bash',
    TMPDIR: tmp,
    TEST_ROOT: root,
    TEST_OS: 'Linux',
    TEST_REAL_PLATFORM: process.platform,
    TEST_REAL_NODE: process.execPath,
    TEST_BSD_TAR: hasBsdTar ? '1' : '0',
    TEST_TAR_KIND: 'gnu',
    TEST_FEED: 'available',
    TEST_STABLE_FEED: '{"schema":1,"product":"1.7.9"}',
    TEST_CURL_EXIT: '0',
    TEST_ELECTRON: 'complete',
    TEST_NODE_VERSION: 'v22.1.0',
    TEST_NPM_FAIL: '0',
  };
  return {
    root, bin, home, tmp, akariHome, env,
    run(extra = {}, args = ['--no-agent']) {
      return spawnSync('/bin/bash', [installer, ...args], {
        env: { ...env, ...extra }, cwd: root, encoding: 'utf8', detached: true, timeout: 20_000,
      });
    },
  };
}

function resultLine(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const line = result.stdout.trimEnd().split('\n').at(-1);
  assert.match(line, /^AKARI_INSTALL_RESULT /);
  return JSON.parse(line.slice('AKARI_INSTALL_RESULT '.length));
}

test('stops before any download for an unwritable AKARI_HOME', async t => {
  const f = await fixture(t);
  const blocker = join(f.root, 'file');
  await writeFile(blocker, '');
  const result = f.run({ AKARI_HOME: join(blocker, 'unwritable') });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /AKARI_HOME=.*writable/i);
  await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
});

test('uses AKARI_HOME for the app and portable Node and reports absolute paths', async t => {
  const f = await fixture(t);
  const result = f.run({ AKARI_HOME: 'AKARI data "quoted"', TEST_NODE_VERSION: 'v20.18.3' });
  const app = join(f.akariHome, 'app');
  const node = join(f.akariHome, 'runtime', 'node-v20.20.2-linux-x64', 'bin', 'node');
  assert.deepEqual(resultLine(result), {
    app, akari: join(f.akariHome, 'bin', 'akari'), node, ref: 'v1.7.9', akari_home: f.akariHome,
    render_cut: join(app, renderCut), export_ready: true,
  });
  assert.doesNotMatch(result.stdout + result.stderr, /No AI agent found|AI agent is required|Install opencode now/);
  assert.match(await readFile(join(f.root, 'curl'), 'utf8'), /nodejs\.org/);
  const launch = spawnSync('/bin/bash', [join(app, 'akari.sh'), 'update', '--rollback', '--force', '--dismiss'], {
    env: { ...f.env, TEST_NODE_VERSION: 'v20.18.3', TEST_REQUIRE_PORTABLE: '1' },
    encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update', '--rollback', '--force', '--dismiss'], pathHead: dirname(node),
  });
});

test('the reported entry point uses the installed Node and keeps all arguments with an old release', async t => {
  const f = await fixture(t, { oldLauncher: true });
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome, TEST_NODE_VERSION: 'v20.18.3' }));
  const env = { HOME: f.home, TEST_REAL_NODE: process.execPath, TEST_REQUIRE_PORTABLE: '1' };
  const launch = spawnSync(installed.akari, ['update', '--rollback'], { env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(launch.status, 0, launch.error?.message || launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update', '--rollback'], pathHead: dirname(installed.node),
  });
  assert.equal(installed.akari, join(f.akariHome, 'bin', 'akari'));
  const fromPath = spawnSync('/bin/bash', ['-c', '. "$HOME/.bashrc"; command -v akari'], {
    env, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(fromPath.status, 0, fromPath.stderr);
  assert.equal(fromPath.stdout.trim(), installed.akari);
});

test('rejects a PATH Node with unusable npm and uses the portable pair', async t => {
  const f = await fixture(t);
  const result = resultLine(f.run({ AKARI_HOME: f.akariHome, TEST_NPM_FAIL: '1' }));
  assert.match(result.node, /\/runtime\/node-v20\.20\.2-linux-x64\/bin\/node$/);
});

test('akari.sh skips portable Node for other platforms and unusable matching versions', async t => {
  const f = await fixture(t);
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome, TEST_NODE_VERSION: 'v20.18.3' }));
  for (const [name, body] of [
    ['node-v99.0.0-linux-arm64', fakeTools.node],
    ['node-v98.0.0-darwin-x64', fakeTools.node],
    ['node-v97.0.0-linux-x64', 'exit 86'],
  ]) {
    const bin = join(f.akariHome, 'runtime', name, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'node'), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
  }
  const launch = spawnSync('/bin/bash', [join(installed.app, 'akari.sh'), 'update', '--force'], {
    env: { ...f.env, TEST_NODE_VERSION: 'v20.18.3', TEST_REQUIRE_PORTABLE: '1' },
    encoding: 'utf8', detached: true, timeout: 20_000,
  });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update', '--force'], pathHead: dirname(installed.node),
  });
});

test('uses the stable feed by default and the prerelease feed when beta is requested', async t => {
  const f = await fixture(t);
  const stable = resultLine(f.run({ TEST_NODE_VERSION: 'v20.19.0' }));
  assert.equal(stable.ref, 'v1.7.9');
  assert.equal(stable.node, join(f.bin, 'node'));
  assert.equal(resultLine(f.run({ AKARI_CHANNEL: 'beta' })).ref, 'v1.8.0-beta.5');
  assert.match(await readFile(join(f.root, 'curl'), 'utf8'), /\/updates\/latest\.json[\s\S]*\/updates\/prerelease\.json/);
});

test('an unavailable feed gives explicit ref recovery and never downloads main', async t => {
  const f = await fixture(t);
  const result = f.run({ TEST_FEED: 'unavailable' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /AKARI_REF=vX\.Y\.Z.*AKARI_REF=main/);
  assert.doesNotMatch(await readFile(join(f.root, 'curl'), 'utf8'), /codeload/);
});

test('stable rejects a prerelease and an explicit ref bypasses feed resolution', async t => {
  const f = await fixture(t);
  const result = f.run({ TEST_STABLE_FEED: '{"schema":1,"product":"1.8.0-beta.5"}' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(resultLine(f.run({ AKARI_REF: 'main', TEST_FEED: 'unavailable' })).ref, 'main');
  const urls = await readFile(join(f.root, 'curl'), 'utf8');
  assert.equal(urls.match(/\/updates\//g).length, 1);
  assert.match(urls, /\/refs\/heads\/main/);
});

test('rejects invalid explicit refs before downloading anything', async t => {
  const f = await fixture(t);
  for (const ref of ['', '-v1.7.9', 'a..b', 'a{b,c}', 'a?query', 'a%2Fb', '日本語', 'a'.repeat(201)]) {
    const result = f.run({ AKARI_REF: ref, TEST_NODE_VERSION: 'v20.18.3' });
    assert.equal(result.status, 1, JSON.stringify(ref));
    assert.match(result.stdout + result.stderr, /Invalid AKARI_REF/);
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
  }
});

test('passes feed URLs and refs literally after the curl option terminator', async t => {
  const f = await fixture(t);
  assert.equal(f.run({ AKARI_UPDATE_FEED_URL: '--unexpected-option' }).status, 1);
  const ref = 'channel/v1.7.9_rc-1';
  assert.equal(resultLine(f.run({ AKARI_REF: ref })).ref, ref);
  const calls = await readFile(join(f.root, 'curl'), 'utf8');
  assert.match(calls, /--globoff -- --unexpected-option\n/);
  assert.match(calls, /--globoff -- https:\/\/codeload\.github\.com\/.*\/refs\/tags\/channel\/v1\.7\.9_rc-1\n/);
});

test('streams the archive and only excludes root apps and evidence in CLI mode', async t => {
  const f = await fixture(t);
  const result = resultLine(f.run());
  assert.doesNotMatch(await readFile(join(f.root, 'curl'), 'utf8'), /codeload.*\s-o\s/);
  assert.match(await readFile(join(f.root, 'tar'), 'utf8'), /-xzf - .*--anchored --no-wildcards-match-slash --exclude=\*\/apps --exclude=\*\/evidence/);
  await assert.rejects(readdir(join(result.app, 'apps')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(result.app, 'evidence')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(join(result.app, 'packages/sample/apps')), ['keep']);
  assert.deepEqual(await readdir(join(result.app, 'packages/sample/evidence')), ['keep']);
  const shell = resultLine(f.run({ AKARI_INSTALL_SHELL: '1' }));
  assert.deepEqual(await readdir(join(shell.app, 'apps/shell')), ['keep-when-enabled']);
  assert.deepEqual(await readdir(join(shell.app, 'evidence')), ['sample']);
});

test('bsdtar excludes only the root apps and evidence', { skip: !hasBsdTar }, async t => {
  const f = await fixture(t);
  const result = resultLine(f.run({ TEST_OS: 'Darwin', TEST_TAR_KIND: 'bsd' }));
  await assert.rejects(readdir(join(result.app, 'apps')), { code: 'ENOENT' });
  await assert.rejects(readdir(join(result.app, 'evidence')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(join(result.app, 'packages/sample/apps')), ['keep']);
  assert.deepEqual(await readdir(join(result.app, 'packages/sample/evidence')), ['keep']);
});

test('npm defaults to skipping the optional ONNX download and respects an override', async t => {
  const f = await fixture(t);
  resultLine(f.run());
  resultLine(f.run({ ONNXRUNTIME_NODE_INSTALL: 'cuda12' }));
  const calls = (await readFile(join(f.root, 'npm'), 'utf8')).trimEnd().split('\n');
  assert.equal(calls[0], 'skip');
  assert.equal(calls[1], f.tmp);
  assert.equal(calls[6], 'cuda12');
  assert.doesNotMatch(calls[3], /--omit=optional|--ignore-scripts/);
});

for (const [electron, override = ''] of [
  ['missing'], ['partial'], ['directory'], ['non-executable'], ['missing', '.'], ['partial', 'override'],
]) {
  test(`reports an export warning and retains the npm log with Electron ${electron}${override ? ` and override ${override}` : ''}`, async t => {
    const f = await fixture(t);
    if (override === 'override') await writeFile(join(f.root, override), 'not executable');
    const result = f.run({
      TEST_ELECTRON: electron, ...(override && { AKARI_OSR_ELECTRON: join(f.root, override) }),
    });
    assert.equal(resultLine(result).export_ready, false);
    assert.match(result.stdout + result.stderr, /\x1b\[38;5;214m.*Electron.*export/i);
    assert.match(result.stdout + result.stderr, /GitHub.*release/i);
    assert.match(result.stdout + result.stderr, /npm install.*AKARI_OSR_ELECTRON/);
    const [log] = await readdir(f.tmp);
    assert.match(log, /^akari-npm-install\./);
    assert.ok(result.stdout.includes(join(f.tmp, log)));
    assert.match(await readFile(join(f.tmp, log), 'utf8'), /fixture npm install/);
  });
}

test('no-agent environment suppresses checks and rc write failures are nonfatal', async t => {
  const f = await fixture(t);
  const unreadableHome = join(f.root, 'unwritable-home');
  await writeFile(unreadableHome, '', { mode: 0o444 });
  const result = f.run({
    HOME: unreadableHome, TMPDIR: '', AKARI_HOME: f.akariHome,
    AKARI_INSTALL_NO_AGENT: '1', AKARI_REF: 'v1.7.9',
  }, []);
  resultLine(result);
  const output = result.stdout + result.stderr;
  assert.doesNotMatch(output, /No AI agent found|AI agent is required|Install opencode now/);
  assert.match(output, /Could not add.*\.bashrc/);
  const calls = (await readFile(join(f.root, 'npm'), 'utf8')).split('\n');
  assert.equal(calls[1], join(f.akariHome, 'tmp'));
  assert.equal(calls[4], join(f.akariHome, 'cache/npm'));
  assert.equal(calls[5], join(f.akariHome, 'cache/electron'));
});

test('a legacy app directory warns and retains AKARI_HOME on subsequent runs', async t => {
  const f = await fixture(t);
  const result = f.run({ AKARI_HOME: f.akariHome }, ['--no-agent', '-d', 'other app']);
  const installed = resultLine(result);
  assert.equal(installed.app, join(f.root, 'other app'));
  assert.match(result.stdout, /updates.*AKARI_HOME/i);
  const launch = spawnSync('/bin/bash', [installed.akari, 'update', '--dismiss'], { env: f.env, encoding: 'utf8' });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update', '--dismiss'], pathHead: f.bin,
  });
});

for (const [scenario, appPath, homePath, tmpPath, expected] of [
  ['identical', 'data', 'data', '', /separate.*AKARI_HOME/i],
  ['app contains home', 'old', 'old/data', '', /separate.*AKARI_HOME/i],
  ['app targets settings beneath home', 'data/settings', 'data', '', /separate.*AKARI_HOME/i],
  ['managed app symlink targets settings', 'data/app', 'data', '', /separate.*AKARI_HOME/i],
  ['TMPDIR is beneath the app through a symlink', 'data/app', 'data', 'app-link/new/tmp', /TMPDIR.*outside/i],
]) {
  test(`rejects unsafe placement before download: ${scenario}`, async t => {
    const f = await fixture(t);
    const app = join(f.root, appPath);
    const home = join(f.root, homePath);
    const physicalApp = scenario === 'managed app symlink targets settings' ? join(home, 'settings') : app;
    await mkdir(physicalApp, { recursive: true });
    await mkdir(home, { recursive: true });
    await writeFile(join(physicalApp, '.akari-install-ref'), 'v1.6.0\n');
    await writeFile(join(home, 'credentials.env'), 'keep');
    if (app !== physicalApp) await symlink(physicalApp, app);
    const appLink = join(f.root, 'app-link');
    const homeLink = join(f.root, 'home-link');
    await symlink(app, appLink);
    await symlink(home, homeLink);
    const result = f.run({
      AKARI_HOME: homeLink, AKARI_INSTALL_DIR: appLink,
      ...(tmpPath && { TMPDIR: join(f.root, tmpPath) }),
      TEST_NODE_VERSION: 'v20.18.3',
    });
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, expected);
    assert.equal(await readFile(join(home, 'credentials.env'), 'utf8'), 'keep');
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
  });
}

test('a managed update keeps existing AKARI_HOME settings, runtime and temporary files', async t => {
  const f = await fixture(t);
  const env = { AKARI_HOME: f.akariHome, TMPDIR: '', AKARI_REF: 'v1.6.0', TEST_NODE_VERSION: 'v20.18.3' };
  const previous = resultLine(f.run(env));
  const previousAppFile = join(previous.app, 'previous-version');
  await writeFile(previousAppFile, 'old app');
  const userFiles = ['credentials.env', 'update-preferences.json', 'runtime/keep', 'tmp/keep'];
  for (const file of userFiles) await writeFile(join(f.akariHome, file), file);
  const updated = resultLine(f.run({ ...env, AKARI_REF: 'v1.7.9' }));
  assert.equal(updated.ref, 'v1.7.9');
  assert.equal(updated.app, previous.app);
  assert.equal(updated.akari, previous.akari);
  assert.equal(updated.node, previous.node);
  await assert.rejects(readFile(previousAppFile), { code: 'ENOENT' });
  for (const file of userFiles) assert.equal(await readFile(join(f.akariHome, file), 'utf8'), file);
});

for (const [failure, extra, missing] of [
  ['tar failure', { TEST_TAR_FAIL: '1' }],
  ['curl failure after streaming', { TEST_CURL_EXIT: '23' }],
  ['missing render-cut', {}, renderCut],
]) {
  test(failure + ' leaves the installed app intact', async t => {
    const f = await fixture(t, { missing });
    const app = join(f.akariHome, 'app');
    await mkdir(join(app, 'node_modules'), { recursive: true });
    await writeFile(join(app, 'node_modules/keep'), 'modules');
    await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
    await writeFile(join(app, 'previous'), 'app');
    const result = f.run({ AKARI_HOME: f.akariHome, AKARI_INSTALL_DIR: app, AKARI_REF: 'v1.7.9', ...extra });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
    assert.equal(await readFile(join(app, 'previous'), 'utf8'), 'app');
    assert.equal(await readFile(join(app, 'node_modules/keep'), 'utf8'), 'modules');
    assert.ok(!(await readdir(f.akariHome)).some(name => name.startsWith('.akari-install.')));
    await assert.rejects(readFile(join(f.root, 'npm')), { code: 'ENOENT' });
  });
}
