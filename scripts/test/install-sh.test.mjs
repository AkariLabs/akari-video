import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const installer = join(repo, 'install.sh');
const archiveBase = 'https://codeload.github.com/AkariLabs/akari-video/tar.gz';
const gitUrl = 'https://github.com/AkariLabs/akari-video.git';
const commitSha = '0123456789abcdef0123456789abcdef01234567';
const launcher = 'packages/akari-launcher/bin/akari.mjs';
const renderCut = 'packages/render-cut/bin/render-cut.mjs';
const portable = 'node-v20.20.2-linux-x64';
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
    write_out=
    while [[ $# -gt 0 ]]; do
      case "$1" in
        https://*) url="$1"; shift ;;
        -o) output="$2"; shift 2 ;;
        -w|--write-out) write_out="$2"; shift 2 ;;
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
      https://codeload.github.com/*|https://fixture-user:fixture-password@codeload.github.com/*)
        if [[ -n "$TEST_ARCHIVE_CURL_EXIT" ]]; then
          printf 'curl: (%s) Could not reach codeload.github.com\n' "$TEST_ARCHIVE_CURL_EXIT" >&2
          printf 'AKARI_CURL_HTTP_STATUS=000\n' >&2
          exit "$TEST_ARCHIVE_CURL_EXIT"
        fi
        [[ -z "$output" ]] || exec cp "$TEST_ROOT/release.tgz" "$output"
        case "$url" in
          */tar.gz/refs/tags/*) http="${'$'}{TEST_TAG_HTTP:-200}" ;;
          */tar.gz/refs/heads/*) http=200 ;;
          *) http="${'$'}{TEST_REF_HTTP:-200}" ;;
        esac
        if [[ "$http" == 200 ]]; then
          cat "$TEST_ROOT/release.tgz"
        else
          printf 'curl: (22) The requested URL returned error: %s\n' "$http" >&2
        fi
        if [[ "$write_out" == '%{stderr}'* ]]; then
          write_out="${'$'}{write_out#'%{stderr}'}"
          printf '%b' "${'$'}{write_out//'%{http_code}'/$http}" >&2
        fi
        if [[ "$http" != 200 && "$TEST_CURL_TRAILING_DIAGNOSTIC" == 1 ]]; then
          printf 'curl: closing connection\n' >&2
        fi
        if [[ "$http" != 200 && -n "$TEST_CURL_URL_DIAGNOSTIC" ]]; then
          printf 'curl: failed URL %s\n' "$TEST_CURL_URL_DIAGNOSTIC" >&2
        fi
        [[ "$http" == 200 ]] || exit 22
        exit "$TEST_CURL_EXIT" ;;
      *) exit 99 ;;
    esac`,
  git: String.raw`
    printf '%s\n' "$*" >> "$TEST_ROOT/git"
    [[ "$GIT_TERMINAL_PROMPT" == 0 && -z "$GIT_CONFIG_COUNT" ]] || exit 97
    if [[ "$TEST_CHECK_GIT_ENV" == 1 ]]; then
      if [[ "$HOME" != /dev/null || -e "${'$'}{XDG_CONFIG_HOME:-$HOME/.config}/git/config" ||
            "$GIT_CONFIG_GLOBAL" != /dev/null || "$GIT_ASKPASS" != /bin/false ]]; then
        echo 'fatal: fixture git inherited caller settings' >&2
        exit 97
      fi
    fi
    if [[ "$TEST_GIT" != available ]]; then
      echo "fatal: fixture git transport unavailable" >&2
      exit 128
    fi
    dest="$PWD"
    while [[ "$1" == -C || "$1" == -c ]]; do
      if [[ "$1" == -C ]]; then dest="$2"; fi
      shift 2
    done
    command="$1"; shift
    if [[ "$TEST_GIT_SPARSE" == unsupported && " $* " == *" --filter=blob:none "* ]]; then
      exit 129
    fi
    case "$command" in
      ls-remote)
        [[ " $* " == *" $TEST_GIT_URL "* ]] || exit 98
        last="${'$'}{!#}"
        if [[ "$last" == "$TEST_GIT_URL" ]]; then
          printf '%s\n' "$TEST_GIT_TAGS"
        else
          awk -v ref="$last" '$2 == ref { print; found=1 } END { if (!found) exit 2 }' <<< "$TEST_GIT_TAGS"
        fi
        ;;
      clone)
        [[ " $* " == *" --depth 1 "* && " $* " == *" $TEST_GIT_URL "* ]] || exit 98
        while [[ "$1" != --branch ]]; do shift; done
        ref="$2"; dest="${'$'}{!#}"
        if grep -Fxq -- "$ref" <<< "$TEST_GIT_BRANCHES"; then selected="branch:$ref"
        elif awk -v ref="refs/tags/$ref" '$2 == ref { found=1 } END { exit !found }' <<< "$TEST_GIT_TAGS"; then selected="tag:$ref"
        else exit 128
        fi
        mkdir -p "$dest/.git"
        printf '%s\n' "$selected" > "$dest/.git/HEAD" ;;
      init) mkdir -p "$dest/.git" ;;
      fetch)
        [[ " $* " == *" --depth 1 "* && ( " $* " == *" $TEST_GIT_URL "* || " $* " == *" origin "* ) ]] || exit 98
        ref="${'$'}{!#}"
        case "$ref" in
          refs/tags/*)
            if ! awk -v ref="$ref" '$2 == ref { found=1 } END { exit !found }' <<< "$TEST_GIT_TAGS"; then
              echo "fatal: couldn't find remote ref $ref" >&2
              exit 128
            fi
            selected="tag:${'$'}{ref#refs/tags/}" ;;
          "$TEST_SHA") selected="sha:$ref" ;;
          *) exit 98 ;;
        esac
        printf '%s\n' "$selected" > "$dest/.git/FETCH_HEAD"
        ;;
      checkout)
        [[ "$2" == --detach ]] || exit 98
        cat "$dest/.git/$3" > "$dest/git-ref" || exit 98
        for entry in "$TEST_ROOT/release/"*; do
          if [[ -f "$dest/.git/sparse" && ( "$entry" == */apps || "$entry" == */evidence ) ]]; then continue; fi
          cp -R "$entry" "$dest/" || exit 98
        done
        printf '%s\n' "$dest/"* > "$TEST_ROOT/git-worktree" ;;
      config) [[ "$1" == remote.origin.url && "$2" == "$TEST_GIT_URL" ]] || exit 98 ;;
      rev-parse) [[ "$1" == --verify && "$2" == FETCH_HEAD ]] || exit 98
        selected="$(cat "$dest/.git/FETCH_HEAD")"
        awk -v ref="refs/tags/${'$'}{selected#tag:}" '$2 == ref { print $1 }' <<< "$TEST_GIT_TAGS" ;;
      sparse-checkout)
        [[ "$TEST_GIT_SPARSE" != unsupported ]] || exit 1
        [[ "$1" == set && "$2" == --no-cone && "$3" == '/*' && "$4" == '!/apps/' && "$5" == '!/evidence/' ]] || exit 98
        touch "$dest/.git/sparse" ;;
      symbolic-ref) grep -q '^branch:' "$dest/.git/HEAD" ;;
      *) exit 99 ;;
    esac`,
  tar: String.raw`
    printf '%s\n' "$*" >> "$TEST_ROOT/tar"
    if [[ "$1" == --version ]]; then
      if [[ "$TEST_TAR_KIND" == bsd ]]; then exec /usr/bin/tar "$@"; fi
      echo 'tar (GNU tar) fixture'
      exit 0
    fi
    if [[ "$TEST_TAR_FAIL" == 1 ]]; then
      cat >/dev/null
      echo 'gzip: stdin: unexpected end of file' >&2
      echo 'tar: Child returned status 1' >&2
      echo 'tar: Error is not recoverable: exiting now' >&2
      exit 2
    fi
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
        */runtime/node-v*/bin/npm)
          if [[ "$TEST_CHECK_REPLACEMENT" == 1 ]]; then
            runtime="${'$'}{0%/node-v*/bin/npm}"
            backup=("$runtime"/.node-install.*/previous/user-data)
            cat "${'$'}{backup[0]}" > "$TEST_ROOT/runtime-validation" || exit 87
            [[ "$TEST_REPLACEMENT_FAIL" != 1 ]] || exit 88
          fi ;;
        */node-v*/bin/npm) ;;
        *) [[ "$TEST_NPM_FAIL" == 0 ]] || exit 1 ;;
      esac
      echo 10.0.0
      exit
    fi
    printf '%s\n' "${'$'}{ONNXRUNTIME_NODE_INSTALL-unset}" "$TMPDIR" "$PWD" "$*" "$npm_config_cache" "$electron_config_cache" >> "$TEST_ROOT/npm"
    if [[ "$TEST_NPM_GYP_FAIL" == 1 ]]; then echo 'gyp ERR! build error'; exit 42; fi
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

async function fixture(t, { missing = '', oldLauncher = false, archiveLink = '', launcherSource } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'akari-install-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  const akariHome = join(root, 'AKARI data "quoted"');
  const source = join(root, 'release');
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
    [launcher]: launcherSource ?? 'if (process.argv[2] !== "skills") console.log(JSON.stringify({ home: process.env.AKARI_HOME, args: process.argv.slice(2), pathHead: process.env.PATH?.split(":")[0] }));',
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
  const osrSource = 'packages/osr-export/src';
  await cp(join(repo, osrSource), join(source, osrSource), { recursive: true });
  if (archiveLink) {
    const entry = join(source, archiveLink);
    const target = join(root, 'link-target');
    if (archiveLink === '.akari-install-ref' || archiveLink === '.akari-install-home') {
      await writeFile(target, 'keep\n');
    } else {
      await rename(entry, target);
    }
    await symlink(target, entry);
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
    TEST_GIT: 'unavailable',
    TEST_GIT_URL: gitUrl,
    TEST_SHA: commitSha,
    TEST_GIT_TAGS: tagList('v1.7.9'),
    TEST_GIT_BRANCHES: 'main\nmaster\nfeature/x',
    TEST_STABLE_FEED: '{"schema":1,"product":"1.7.9"}',
    TEST_CURL_EXIT: '0',
    TEST_ELECTRON: 'complete',
    TEST_NODE_VERSION: 'v22.1.0',
    TEST_NPM_FAIL: '0',
  };
  return {
    root, bin, home, tmp, akariHome, env,
    run(extra = {}, args = ['--no-agent'], script = installer) {
      return spawnSync('/bin/bash', [script, ...args], {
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

async function requestedUrls(f) {
  const calls = await readFile(join(f.root, 'curl'), 'utf8');
  return calls.trimEnd().split('\n').map(call => call.split(' ').at(-1));
}

async function brokenPortableRuntime(f) {
  const destination = join(f.akariHome, 'runtime', portable);
  const bin = join(destination, 'bin');
  await mkdir(bin, { recursive: true });
  await copyFile(join(f.root, portable, 'bin', 'node'), join(bin, 'node'));
  await writeFile(join(bin, 'npm'), '#!/bin/bash\nexit 87\n', { mode: 0o755 });
  await writeFile(join(destination, 'user-data'), 'keep\n');
  return destination;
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

for (const location of ['AKARI_HOME', 'AKARI_INSTALL_DIR', '-d', 'TMPDIR', 'app symlink', 'Node directory symlink']) {
  test(`rejects a line break in the ${location} path before download`, async t => {
    const f = await fixture(t);
    const env = { AKARI_HOME: f.akariHome };
    const args = ['--no-agent'];
    const app = join(f.akariHome, 'app');
    await mkdir(join(app, 'nested'), { recursive: true });
    await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
    await writeFile(join(app, 'previous'), 'keep\n');
    let linkedApp;

    switch (location) {
      case 'AKARI_HOME': env.AKARI_HOME += '\n'; break;
      case 'AKARI_INSTALL_DIR': env.AKARI_INSTALL_DIR = app + '\n'; break;
      case '-d': args.push('-d', join(app, 'nested', '..\n')); break;
      case 'TMPDIR': env.TMPDIR = f.tmp + '\r'; break;
      case 'app symlink':
        linkedApp = app + '\n';
        await mkdir(linkedApp);
        await writeFile(join(linkedApp, 'previous'), 'linked app\n');
        env.AKARI_INSTALL_DIR = join(f.root, 'linked-app');
        await symlink(linkedApp, env.AKARI_INSTALL_DIR);
        break;
      case 'Node directory symlink': {
        const physicalBin = join(f.root, 'node-tools\n');
        await rename(f.bin, physicalBin);
        await symlink(physicalBin, f.bin);
        break;
      }
    }

    const result = f.run(env, args);
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /without newline or carriage return/i);
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
    assert.equal(await readFile(join(app, 'previous'), 'utf8'), 'keep\n');
    if (linkedApp) {
      assert.equal(await readlink(env.AKARI_INSTALL_DIR), linkedApp);
      assert.equal(await readFile(join(linkedApp, 'previous'), 'utf8'), 'linked app\n');
    }
  });
}

test('uses AKARI_HOME for the app and portable Node and reports absolute paths', async t => {
  const f = await fixture(t);
  const result = f.run({ AKARI_HOME: 'AKARI data "quoted"', TEST_NODE_VERSION: 'v20.18.3' });
  const app = join(f.akariHome, 'app');
  const node = join(f.akariHome, 'runtime', 'node-v20.20.2-linux-x64', 'bin', 'node');
  assert.deepEqual(resultLine(result), {
    app, akari: join(f.akariHome, 'bin', 'akari'), node, ref: 'v1.7.9', akari_home: f.akariHome,
    render_cut: join(app, renderCut), export_ready: true, source: 'tarball',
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

for (const [mode, env, args, expected] of [
  ['with agent', {}, [], [0, 1, 2, 3, 4]],
  ['with --no-agent', {}, ['--no-agent'], [0, 1, 2, 3]],
  ['with AKARI_INSTALL_NO_AGENT', { AKARI_INSTALL_NO_AGENT: '1' }, [], [0, 1, 2, 3]],
]) {
  test(`Quick start steps are consecutive ${mode}`, async t => {
    const f = await fixture(t);
    await writeFile(join(f.bin, 'opencode'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    const result = f.run(env, args);
    resultLine(result);
    const quickStart = result.stdout.split('Quick start:')[1];
    assert.ok(quickStart);
    assert.deepEqual([...quickStart.matchAll(/^    (\d+)\. /gm)].map((match) => Number(match[1])), expected);
  });
}

test('reports the existing checkout as the source when download is skipped', async t => {
  const f = await fixture(t);
  const app = join(f.root, 'release');
  await writeFile(join(app, dirname(launcher), '../package.json'), '{"version":"1.6.0"}');
  const result = resultLine(f.run({ AKARI_INSTALL_DIR: app }));
  assert.equal(result.app, app);
  assert.equal(result.ref, '1.6.0');
  assert.equal(result.source, 'existing');
  await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
});

test('the reported entry point uses the installed Node and keeps all arguments with an old release', async t => {
  const f = await fixture(t, { oldLauncher: true });
  const result = f.run({ AKARI_HOME: f.akariHome, TEST_NODE_VERSION: 'v20.18.3' });
  const installed = resultLine(result);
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
  const previewHint = result.stdout.replace(/\x1b\[[0-9;]*m/g, '').split('\n')
    .map(line => line.trim()).find(line => line === 'akari --preview');
  assert.ok(previewHint, 'Quick start should use the preview command supported by the old release');
  const preview = spawnSync('/bin/bash', ['-c', '. "$HOME/.bashrc"; ' + previewHint + ' --help'], {
    env, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Usage: akari\.sh --preview/);
});

test('the generated entry point hands its invocation path to doctor', async t => {
  const f = await fixture(t, {
    launcherSource: 'if (process.argv[2] !== "skills") console.log(JSON.stringify({ pid: process.pid, shim: process.env.AKARI_INSTALLER_SHIM ?? null }));',
  });
  const installed = resultLine(f.run());
  for (const [command, expected] of [['doctor', installed.akari], ['--version', null]]) {
    const launch = spawnSync(installed.akari, [command], { env: f.env, encoding: 'utf8', timeout: 20_000 });
    assert.equal(launch.status, 0, launch.stderr);
    const { pid, shim } = JSON.parse(launch.stdout);
    assert.equal(shim, expected ? `${pid}:${expected}` : null);
  }
});

test('rejects a PATH Node with unusable npm and uses the portable pair', async t => {
  const f = await fixture(t);
  const result = resultLine(f.run({ AKARI_HOME: f.akariHome, TEST_NPM_FAIL: '1' }));
  assert.match(result.node, /\/runtime\/node-v20\.20\.2-linux-x64\/bin\/node$/);
});

test('the launcher preserves PATH when the Node directory symlink resolves to colons', async t => {
  const f = await fixture(t);
  const physicalBin = join(f.root, 'node::.:build', 'bin');
  await mkdir(dirname(physicalBin));
  await rename(f.bin, physicalBin);
  await symlink(physicalBin, f.bin);
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome }));
  assert.equal(installed.node, join(physicalBin, 'node'));
  const launch = spawnSync(installed.akari, ['update', '--force'], {
    env: f.env, cwd: f.root, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update', '--force'], pathHead: f.bin,
  });
});

test('rejects a TMPDIR alias within a broken portable runtime before download', async t => {
  const f = await fixture(t);
  const destination = await brokenPortableRuntime(f);
  const nestedTmp = join(destination, 'tmp');
  const alias = join(f.root, 'tmp-alias');
  await mkdir(nestedTmp);
  await writeFile(join(nestedTmp, 'user-data'), 'keep temp\n');
  await symlink(nestedTmp, alias);
  const result = f.run({ AKARI_HOME: f.akariHome, TMPDIR: alias, TEST_NPM_FAIL: '1' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
  assert.match(result.stdout + result.stderr, /Set TMPDIR outside the portable Node\.js directory/);
  assert.equal(await readFile(join(nestedTmp, 'user-data'), 'utf8'), 'keep temp\n');
  assert.equal(await readFile(join(destination, 'user-data'), 'utf8'), 'keep\n');
});

for (const existing of ['file', 'directory without bin/node']) {
  test(`protects a ${existing} at the portable Node destination before download`, async t => {
    const f = await fixture(t);
    const runtime = join(f.akariHome, 'runtime');
    const destination = join(runtime, portable);
    const data = existing === 'file' ? destination : join(destination, 'user-data');
    await mkdir(dirname(data), { recursive: true });
    await writeFile(data, 'keep\n');

    const result = f.run({ AKARI_HOME: f.akariHome, TEST_NPM_FAIL: '1' });
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Cannot identify .* as a portable Node\.js runtime.*Choose a different AKARI_HOME/);
    assert.equal(await readFile(data, 'utf8'), 'keep\n');
    assert.deepEqual(await readdir(runtime), [portable]);
  });
}

for (const scenario of ['success', 'validation failure', 'cleanup failure']) {
  test(`backs up a broken portable runtime before checking its replacement (${scenario})`, async t => {
    const f = await fixture(t);
    const destination = await brokenPortableRuntime(f);
    if (scenario === 'cleanup failure') {
      await writeFile(join(f.bin, 'rm'), `#!/bin/bash
for path in "$@"; do
  case "$path" in */.node-install.*/previous) exit 89 ;; esac
done
exec /bin/rm "$@"
`, { mode: 0o755 });
    }
    const result = f.run({
      AKARI_HOME: f.akariHome, TEST_NPM_FAIL: '1', TEST_CHECK_REPLACEMENT: '1',
      TEST_REPLACEMENT_FAIL: scenario === 'validation failure' ? '1' : '0',
    });
    assert.equal(await readFile(join(f.root, 'runtime-validation'), 'utf8'), 'keep\n');
    const runtime = dirname(destination);
    const entries = await readdir(runtime);
    if (scenario === 'validation failure') {
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(await readFile(join(destination, 'user-data'), 'utf8'), 'keep\n');
      assert.deepEqual(entries, [portable]);
    } else {
      assert.equal(resultLine(result).node, join(destination, 'bin', 'node'));
      if (scenario === 'cleanup failure') {
        assert.match(result.stderr, /Could not remove the previous portable Node\.js/);
        const backups = entries.filter(entry => entry.startsWith('.node-install.'));
        assert.equal(backups.length, 1);
        assert.equal(await readFile(join(runtime, backups[0], 'previous', 'user-data'), 'utf8'), 'keep\n');
      } else {
        assert.deepEqual(entries, [portable]);
      }
    }
  });
}

test('akari.sh uses a supported system Node without inspecting portable Node', async t => {
  const f = await fixture(t);
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome }));
  const bin = join(f.akariHome, 'runtime', portable, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'node'), '#!/bin/bash\n: > "$TEST_ROOT/portable-probed"\necho v20.20.2\n', { mode: 0o755 });
  const launch = spawnSync('/bin/bash', [join(installed.app, 'akari.sh'), 'update'], {
    env: f.env, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.equal(JSON.parse(launch.stdout).pathHead, f.bin);
  await assert.rejects(readFile(join(f.root, 'portable-probed')), { code: 'ENOENT' });
});

test('akari.sh skips portable Node for other platforms and unusable matching versions', async t => {
  const f = await fixture(t);
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome, TEST_NODE_VERSION: 'v20.18.3' }));
  for (const [name, body] of [
    ['node-v99.0.0-linux-arm64', fakeTools.node],
    ['node-v98.0.0-darwin-x64', fakeTools.node],
    ['node-v97.0.0-linux-x64', 'exit 86'],
    ['node-v96.0.0-linux-x64', 'if [[ "$1" == --version ]]; then echo v20.18.3; else exit 85; fi'],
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

test('akari.sh preserves PATH when the portable Node directory ends in a newline', async t => {
  const f = await fixture(t);
  const nodeEnv = { TEST_NODE_VERSION: 'v20.18.3', TEST_REQUIRE_PORTABLE: '1' };
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome, ...nodeEnv }));
  const bin = dirname(installed.node);
  const target = join(dirname(bin), 'physical-bin\n');
  await rename(bin, target);
  await mkdir(target.slice(0, -1));
  await symlink(target, bin);

  const launch = spawnSync('/bin/bash', [join(installed.app, 'akari.sh'), 'update'], {
    env: { ...f.env, ...nodeEnv }, encoding: 'utf8', timeout: 20_000,
  });
  assert.equal(launch.status, 0, launch.stdout + launch.stderr);
  assert.deepEqual(JSON.parse(launch.stdout), {
    home: f.akariHome, args: ['update'], pathHead: f.bin,
  });
});

for (const os of ['Linux', 'Darwin']) {
  test(`npm native build failure shows ${os} recovery instructions`, async t => {
    const f = await fixture(t);
    const result = f.run({ TEST_OS: os, TEST_NPM_GYP_FAIL: '1' });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 42, output);
    assert.match(output, /node-gyp/);
    if (os === 'Darwin') {
      assert.match(output, /xcode-select --install/);
    } else {
      assert.match(output, /Python 3.*make.*C\/C\+\+/);
      assert.doesNotMatch(output, /Xcode|xcode-select/);
    }
  });
}

test('uses the stable feed by default and the prerelease feed when beta is requested', async t => {
  const f = await fixture(t);
  const stable = resultLine(f.run({ TEST_NODE_VERSION: 'v20.19.0' }));
  assert.equal(stable.ref, 'v1.7.9');
  assert.equal(stable.node, join(f.bin, 'node'));
  assert.equal(resultLine(f.run({ AKARI_CHANNEL: 'beta' })).ref, 'v1.8.0-beta.5');
  assert.match(await readFile(join(f.root, 'curl'), 'utf8'), /\/updates\/latest\.json[\s\S]*\/updates\/prerelease\.json/);
  await assert.rejects(readFile(join(f.root, 'git')), { code: 'ENOENT' });
});

const gitFallback = { TEST_GIT: 'available', TEST_TAG_HTTP: '403', GIT_CONFIG_COUNT: '1' };

for (const blocked of [{ TEST_TAG_HTTP: '403' }, { TEST_TAG_HTTP: '401' }, { TEST_TAG_HTTP: '407' },
  { TEST_TAG_HTTP: '451' }, { TEST_ARCHIVE_CURL_EXIT: '6' }, { TEST_ARCHIVE_CURL_EXIT: '7' }]) {
  test(`Linux stages a shallow git checkout when the archive is blocked (${Object.values(blocked)[0]})`, async t => {
    const f = await fixture(t);
    const result = f.run({ ...gitFallback, ...blocked, AKARI_REF: 'v1.7.9' });
    const installed = resultLine(result);
    assert.equal(installed.ref, 'v1.7.9');
    assert.equal(installed.source, 'git');
    assert.equal(await readFile(join(installed.app, 'git-ref'), 'utf8'), 'tag:v1.7.9\n');
    assert.match(result.stdout, /using git/i);
    assert.match(await readFile(join(f.root, 'git'), 'utf8'), /clone .*--depth 1 .*v1\.7\.9/);
    const entries = await readdir(installed.app);
    for (const excluded of ['.git', 'apps', 'evidence']) assert.ok(!entries.includes(excluded), excluded);
    for (const kept of ['apps', 'evidence']) {
      assert.equal(await readFile(join(installed.app, 'packages/sample', kept, 'keep'), 'utf8'), '');
    }
  });
}

test('reports the failed archive URL and HTTP status before falling back to git', async t => {
  const f = await fixture(t);
  const ref = 'v1.7.9';
  const url = `${archiveBase}/refs/tags/${ref}`;
  const privateUrl = url.replace('https://', 'https://fixture-user:fixture-password@') + '?token=fixture-token#fixture-fragment';
  const script = join(f.root, 'install-with-archive-credentials.sh');
  const source = await readFile(installer, 'utf8');
  await writeFile(script, source.replace('url="$base/$path"', () => `url="${privateUrl}"`));
  const result = f.run({
    ...gitFallback, AKARI_REF: ref, TEST_CURL_TRAILING_DIAGNOSTIC: '1',
    TEST_CURL_URL_DIAGNOSTIC: 'https://example.invalid/archive?token=fixture-curl-token', TEST_TAR_FAIL: '1',
  }, undefined, script);
  resultLine(result);
  assert.ok((await requestedUrls(f)).includes(privateUrl));
  assert.equal(result.stderr.split('\n').filter((line) => line.includes(url) && line.includes('HTTP 403')).length, 1);
  assert.doesNotMatch(result.stderr, /^(?:gzip:|tar:)/mu);
  assert.doesNotMatch(result.stderr, /fixture-user|fixture-password|fixture-token|fixture-fragment|fixture-curl-token/);
});

for (const ref of ['feature/x', commitSha]) {
  test(`Linux honors explicit git ref ${ref}`, async t => {
    const f = await fixture(t);
    // The tag URL can be missing while access to the generic URL is blocked.
    const result = f.run({
      ...gitFallback, AKARI_REF: ref, TEST_TAG_HTTP: '404', TEST_REF_HTTP: '403',
    });
    const installed = resultLine(result);
    assert.equal(installed.ref, ref);
    assert.equal(await readFile(join(installed.app, 'git-ref'), 'utf8'), `${ref === commitSha ? 'sha' : 'branch'}:${ref}\n`);
    assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`, `${archiveBase}/${ref}`]);
    assert.ok((await readFile(join(f.root, 'git'), 'utf8')).split(/\s+/).includes(ref));
  });
}

test('git prefers the tag over a branch with the same name', async t => {
  const f = await fixture(t);
  const ref = 'v1.7.9';
  const result = f.run({
    ...gitFallback, AKARI_REF: ref, TEST_GIT_BRANCHES: ref,
  });
  const installed = resultLine(result);
  assert.equal(installed.ref, ref);
  assert.equal(await readFile(join(installed.app, 'git-ref'), 'utf8'), `tag:${ref}\n`);
  assert.match(await readFile(join(f.root, 'git'), 'utf8'), /fetch .*refs\/tags\/v1\.7\.9/);
});

test('the full shell install keeps apps and evidence from git', async t => {
  const f = await fixture(t);
  const installed = resultLine(f.run({ ...gitFallback, AKARI_INSTALL_SHELL: '1' }));
  assert.equal(await readFile(join(installed.app, 'apps/shell/keep-when-enabled'), 'utf8'), '');
  assert.equal(await readFile(join(installed.app, 'evidence/sample'), 'utf8'), '');
  assert.ok(!(await readdir(installed.app)).includes('.git'));
  assert.doesNotMatch(await readFile(join(f.root, 'git'), 'utf8'), /--filter|sparse-checkout/);
});

test('an implicit release requires its tag even when a branch has the same name', async t => {
  const f = await fixture(t);
  const existing = resultLine(f.run({ AKARI_REF: 'v1.6.0' }));
  await writeFile(join(existing.app, 'previous'), 'keep\n');
  const result = f.run({ ...gitFallback, TEST_GIT_BRANCHES: 'v1.7.9', TEST_GIT_TAGS: tagList('v1.7.8') });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /403/);
  assert.match(result.stderr, /git.*refs\/tags\/v1\.7\.9/i);
  assert.equal(await readFile(join(existing.app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
  assert.equal(await readFile(join(existing.app, 'previous'), 'utf8'), 'keep\n');
});

test('public git ignores caller credentials and configuration', async t => {
  const f = await fixture(t);
  const xdgConfig = join(f.root, 'xdg');
  await mkdir(join(xdgConfig, 'git'), { recursive: true });
  await writeFile(join(xdgConfig, 'git/config'), '[http]\nextraHeader = Authorization: fixture\n');
  await writeFile(join(f.home, '.gitconfig'), '[credential]\nhelper = fixture\n');
  const result = f.run({
    ...gitFallback, TEST_CHECK_GIT_ENV: '1', XDG_CONFIG_HOME: xdgConfig,
    GIT_CONFIG_GLOBAL: join(f.home, '.gitconfig'), GIT_ASKPASS: '/fixture-askpass',
    GIT_TERMINAL_PROMPT: '1', TEST_FEED: 'unavailable',
  });
  const installed = resultLine(result);
  assert.equal(await readFile(join(installed.app, 'git-ref'), 'utf8'), 'tag:v1.7.9\n');
});

for (const sparse of ['supported', 'unsupported']) {
  test(`CLI git checkout excludes root directories with sparse checkout ${sparse}`, async t => {
    const f = await fixture(t);
    const result = f.run({ ...gitFallback, AKARI_REF: 'v1.7.9', TEST_GIT_SPARSE: sparse });
    const installed = resultLine(result);
    const initialFiles = await readFile(join(f.root, 'git-worktree'), 'utf8');
    const calls = await readFile(join(f.root, 'git'), 'utf8');
    assert.match(calls, /clone .*--filter=blob:none/);
    if (sparse === 'supported') {
      assert.match(calls, /sparse-checkout set .*\n.*checkout --quiet --detach/);
      assert.doesNotMatch(initialFiles, /\/(?:apps|evidence)\n/);
    } else {
      assert.match(initialFiles, /\/apps\n/);
      assert.match(initialFiles, /\/evidence\n/);
    }
    for (const excluded of ['apps', 'evidence', '.git']) {
      assert.ok(!(await readdir(installed.app)).includes(excluded), excluded);
    }
  });
}

test('a tarball connection timeout falls back to git without a total download deadline', async t => {
  const f = await fixture(t);
  const result = f.run({ ...gitFallback, AKARI_REF: 'v1.7.9', TEST_ARCHIVE_CURL_EXIT: '28' });
  assert.equal(resultLine(result).ref, 'v1.7.9');
  assert.match(result.stderr, /curl exit 28/);
  const curlCall = (await readFile(join(f.root, 'curl'), 'utf8')).trimEnd();
  assert.match(curlCall, /--connect-timeout 15 --speed-limit 1024 --speed-time 60/);
  assert.doesNotMatch(curlCall, /--max-time/);
});

for (const git of ['missing', 'unavailable', 'incomplete checkout']) {
  test(`archive 403 and git ${git} leave the existing app intact`, async t => {
    const f = await fixture(t, { missing: git === 'incomplete checkout' ? renderCut : '' });
    const app = join(f.akariHome, 'app');
    await mkdir(app, { recursive: true });
    await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
    await writeFile(join(app, 'previous'), 'keep\n');
    const env = { ...gitFallback, AKARI_HOME: f.akariHome, AKARI_REF: 'v1.7.9' };
    if (git === 'missing') {
      // /usr/bin/git is present even on Mac hosts without Command Line Tools.
      await rm(join(f.bin, 'git'));
      for (const name of ['awk', 'basename', 'cat', 'dirname', 'grep', 'head', 'mkdir', 'mktemp', 'rm', 'sed']) {
        const path = await realpath(join('/usr/bin', name)).catch(() => join('/bin', name));
        await symlink(path, join(f.bin, name));
      }
      env.PATH = f.bin;
    } else if (git === 'unavailable') {
      env.TEST_GIT = 'unavailable';
    }
    const result = f.run(env);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /403/);
    const reason = git === 'missing' ? /git.*PATH/i : git === 'unavailable' ? /fixture git transport unavailable/ : /Missing .*render-cut/;
    assert.match(result.stderr, reason);
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
    assert.equal(await readFile(join(app, 'previous'), 'utf8'), 'keep\n');
    assert.ok(!(await readdir(f.akariHome)).some(name => name.startsWith('.akari-install.')));
    await assert.rejects(readFile(join(f.root, 'npm')), { code: 'ENOENT' });
  });
}

function tagList(...tags) {
  return tags.map((tag, index) => `${String(index + 1).padStart(40, '0')}\trefs/tags/${tag}`).join('\n');
}

for (const [channel, expected] of [['stable', 'v1.10.0'], ['beta', 'v2.0.0-beta.10']]) {
  test(`the ${channel} release uses exact git tags when both the feed and archive are blocked`, async t => {
    const f = await fixture(t);
    const result = f.run({
      ...gitFallback, TEST_FEED: 'unavailable', AKARI_CHANNEL: channel,
      TEST_GIT_TAGS: tagList('v1.9.0', 'v1.10.0', 'v2.0.0-beta.2', 'v2.0.0-beta.10'),
      TEST_GIT_BRANCHES: expected,
    });
    const installed = resultLine(result);
    assert.equal(installed.ref, expected);
    assert.equal(await readFile(join(installed.app, 'git-ref'), 'utf8'), `tag:${expected}\n`);
    assert.equal(await readFile(join(installed.app, '.akari-install-ref'), 'utf8'), `${expected}\n`);
    assert.match(result.stderr, /Resolved .* using git[\s\S]*403/);
    assert.match(result.stdout, /Downloading .* using git/);
    assert.deepEqual(await requestedUrls(f), [
      `https://github.com/AkariLabs/akari-video/releases/download/updates/${channel === 'beta' ? 'prerelease' : 'latest'}.json`,
      `${archiveBase}/refs/tags/${expected}`,
    ]);
    const calls = await readFile(join(f.root, 'git'), 'utf8');
    assert.match(calls, /^.*ls-remote .*--tags/);
    assert.ok(calls.split('\n').some(call => call.includes(' fetch ') && call.endsWith(` refs/tags/${expected}`)), calls);
    assert.doesNotMatch(calls, / clone /);
  });
}

for (const [channel, tags, expected] of [
  ['', ['v1.10.0', 'v1.9.10', 'v2.0.0-beta.10', 'v999.0.0^{}', 'nightly'], 'v1.10.0'],
  ['beta', ['v2.0.0-beta.2', 'v1.10.0', 'v2.0.0-beta.10', 'v2.0.0-beta.10^{}'], 'v2.0.0-beta.10'],
  ['beta', ['v2.0.0', 'v2.0.0-beta.10', 'v1.10.0'], 'v2.0.0'],
]) {
  test(`Linux selects ${expected} from git tags for the ${channel || 'stable'} channel when the feed fails`, async t => {
    const f = await fixture(t);
    const result = f.run({ TEST_FEED: 'unavailable', TEST_GIT: 'available', TEST_GIT_TAGS: tagList(...tags), AKARI_CHANNEL: channel });
    assert.equal(resultLine(result).ref, expected);
    assert.match(result.stderr, /using git/i);
    const calls = (await readFile(join(f.root, 'git'), 'utf8')).trimEnd().split('\n');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /ls-remote .*--tags/);
    assert.deepEqual((await requestedUrls(f)).filter(url => url.startsWith(archiveBase)), [`${archiveBase}/refs/tags/${expected}`]);
  });
}

test('Linux reports a missing stable tag and suggests AKARI_REF when the feed fails', async t => {
  const f = await fixture(t);
  const result = f.run({ TEST_FEED: 'unavailable', TEST_GIT: 'available', TEST_GIT_TAGS: tagList('v2.0.0-beta.10') });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /git.*no.*stable.*tags/i);
  assert.match(result.stderr, /AKARI_REF=vX\.Y\.Z/);
  assert.doesNotMatch(await readFile(join(f.root, 'curl'), 'utf8'), /codeload/);
});

test('macOS does not use git when the archive or feed is inaccessible', async t => {
  const f = await fixture(t);
  for (const env of [{ AKARI_REF: 'v1.7.9' }, { TEST_FEED: 'unavailable' }]) {
    const result = f.run({ ...gitFallback, ...env, TEST_OS: 'Darwin' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /git clone.*-d/);
    await assert.rejects(readFile(join(f.root, 'git')), { code: 'ENOENT' });
  }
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

for (const ref of ['feature/x', '0123456789abcdef0123456789abcdef01234567']) {
  test(`explicit ref ${ref} falls back to the generic archive URL after a tag 404`, async t => {
    const f = await fixture(t);
    const result = resultLine(f.run({ AKARI_REF: ref, TEST_TAG_HTTP: '404' }));
    assert.equal(result.ref, ref);
    assert.equal(await readFile(join(result.app, '.akari-install-ref'), 'utf8'), `${ref}\n`);
    assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`, `${archiveBase}/${ref}`]);
  });
}

test('explicit ref falls back after a tag 404 with a trailing curl diagnostic', async t => {
  const f = await fixture(t);
  const ref = 'feature/x';
  const result = f.run({ AKARI_REF: ref, TEST_TAG_HTTP: '404', TEST_CURL_TRAILING_DIAGNOSTIC: '1' });
  assert.equal(resultLine(result).ref, ref);
  assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`, `${archiveBase}/${ref}`]);
});

test('agent setup keeps the explicit ref installed when an update is pending', async t => {
  const updateCheck = new URL('../../packages/akari-launcher/src/update-check.mjs', import.meta.url);
  const f = await fixture(t, { launcherSource: `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import { maybeApplyPendingUpdateOnLaunch } from ${JSON.stringify(updateCheck.href)};
    const launcherRoot = fileURLToPath(new URL('../../../', import.meta.url));
    maybeApplyPendingUpdateOnLaunch({ launcherRoot });
    writeFileSync(join(process.env.TEST_ROOT, 'launcher-args'), JSON.stringify(process.argv.slice(2)));
  ` });
  const app = join(f.akariHome, 'app');
  const product = '1.7.9';
  const staged = join(f.akariHome, 'staging', product);
  await mkdir(app, { recursive: true });
  await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
  await mkdir(staged, { recursive: true });
  await writeFile(join(staged, 'pending-update'), 'staged app\n');
  await writeFile(join(f.akariHome, 'update-check.json'), JSON.stringify({
    schema: 1, feed: { schema: 1, product }, staged: { version: product },
  }));
  await writeFile(join(f.bin, 'opencode'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });

  const ref = 'feature/x';
  const result = resultLine(f.run({ AKARI_HOME: f.akariHome, AKARI_REF: ref, TEST_TAG_HTTP: '404' }, []));
  assert.deepEqual(JSON.parse(await readFile(join(f.root, 'launcher-args'), 'utf8')), ['skills', 'install', '--entry']);
  assert.equal(result.app, app);
  assert.equal(result.ref, ref);
  assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), `${ref}\n`);
  assert.equal(await readFile(join(app, 'packages/sample/evidence/keep'), 'utf8'), '');
  assert.equal(await readFile(join(staged, 'pending-update'), 'utf8'), 'staged app\n');
});

test('explicit ref leaves the installed app intact when both archive URLs return 404', async t => {
  const f = await fixture(t);
  const app = join(f.akariHome, 'app');
  await mkdir(app, { recursive: true });
  await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
  await writeFile(join(app, 'previous'), 'keep\n');
  const ref = 'feature/missing';
  const result = f.run({ AKARI_HOME: f.akariHome, AKARI_REF: ref, TEST_TAG_HTTP: '404', TEST_REF_HTTP: '404' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /404/);
  assert.doesNotMatch(result.stdout, /AKARI_INSTALL_RESULT/);
  assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
  assert.equal(await readFile(join(app, 'previous'), 'utf8'), 'keep\n');
  await assert.rejects(readFile(join(f.root, 'npm')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(f.root, 'git')), { code: 'ENOENT' });
  assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`, `${archiveBase}/${ref}`]);
});

test('explicit ref stops at the tag URL when the tag archive succeeds', async t => {
  const f = await fixture(t);
  const ref = 'feature/x';
  const result = resultLine(f.run({ AKARI_REF: ref }));
  assert.equal(result.ref, ref);
  assert.equal(await readFile(join(result.app, '.akari-install-ref'), 'utf8'), `${ref}\n`);
  assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`]);
});

test('explicit ref stops at the tag URL when it returns HTTP 403', async t => {
  const f = await fixture(t);
  const ref = 'feature/x';
  const result = f.run({ AKARI_REF: ref, TEST_TAG_HTTP: '403' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /403/);
  assert.deepEqual(await requestedUrls(f), [`${archiveBase}/refs/tags/${ref}`]);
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
  const firstEntrypoint = await readFile(previous.akari, 'utf8');
  assert.match(firstEntrypoint, /^# Managed by the AKARI Video CLI installer$/m);
  await writeFile(previous.akari, firstEntrypoint + '# test old revision\n');
  const previousAppFile = join(previous.app, 'previous-version');
  await writeFile(previousAppFile, 'old app');
  const userFiles = ['credentials.env', 'update-preferences.json', 'runtime/keep', 'tmp/keep'];
  for (const file of userFiles) await writeFile(join(f.akariHome, file), file);
  const updated = resultLine(f.run({ ...env, AKARI_REF: 'v1.7.9' }));
  assert.equal(updated.ref, 'v1.7.9');
  assert.equal(updated.app, previous.app);
  assert.equal(updated.akari, previous.akari);
  assert.equal(updated.node, previous.node);
  assert.equal(await readFile(updated.akari, 'utf8'), firstEntrypoint);
  await assert.rejects(readFile(previousAppFile), { code: 'ENOENT' });
  for (const file of userFiles) assert.equal(await readFile(join(f.akariHome, file), 'utf8'), file);
});

for (const [scenario, alias, homeSubdir] of [
  ['leading double slash', root => '/' + root + '/data', ''],
  ['case alias', root => root + '/DATA', ''],
  ['case alias containing an uncreated home', root => root + '/DATA', 'new/home'],
]) {
  test(`rejects an update through the same directory's ${scenario}`, async t => {
    const f = await fixture(t);
    const app = join(f.root, 'data');
    const aliasPath = alias(f.root);
    await mkdir(app);
    if (scenario.startsWith('case') && await realpath(aliasPath).catch(() => null) === null) {
      t.skip('case-sensitive filesystem');
      return;
    }
    await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
    await writeFile(join(app, 'keep'), 'old data');
    const home = join(app, homeSubdir);
    const result = f.run({ AKARI_HOME: home, AKARI_INSTALL_DIR: aliasPath, AKARI_REF: 'v1.7.9' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /separate.*AKARI_HOME/i);
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
    assert.equal(await readFile(join(app, 'keep'), 'utf8'), 'old data');
    if (homeSubdir) await assert.rejects(realpath(home), { code: 'ENOENT' });
  });
}

for (const placement of ['home', 'physical bin', 'legacy app']) {
  test(`rejects a colon in the ${placement} path without adding PATH entries`, async t => {
    const f = await fixture(t);
    const unsafe = join(f.root, 'unsafe::path');
    await mkdir(unsafe);
    const rc = join(f.home, '.bashrc');
    await writeFile(rc, '# existing shell config\n');
    const legacyApp = join(f.root, 'legacy-app');
    let env = { AKARI_HOME: f.akariHome };
    if (placement === 'home') env.AKARI_HOME = unsafe;
    if (placement === 'legacy app') {
      await symlink(unsafe, legacyApp);
      env.AKARI_INSTALL_DIR = legacyApp;
    }
    if (placement === 'physical bin') {
      await mkdir(f.akariHome);
      await symlink(unsafe, join(f.akariHome, 'bin'));
    }
    const result = f.run(env);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /PATH.*:.*(AKARI_HOME|AKARI_INSTALL_DIR)/);
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    assert.equal(await readFile(rc, 'utf8'), '# existing shell config\n');
  });
}

test('PATH setup keeps command search order with a populated or empty PATH', async t => {
  const f = await fixture(t);
  const installed = resultLine(f.run({ AKARI_HOME: f.akariHome }));
  await writeFile(join(f.root, 'akari.sh'), '#!/bin/bash\nexit 99\n', { mode: 0o755 });
  await writeFile(join(f.bin, 'akari.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
  for (const path of [f.env.PATH, '']) {
    const shell = spawnSync('/bin/bash', ['--norc', '-c', '. "$HOME/.bashrc"; printf "%s\\n" "$PATH"; command -v akari.sh'], {
      env: { ...f.env, PATH: path }, cwd: f.root, encoding: 'utf8', timeout: 20_000,
    });
    const expected = [dirname(installed.akari), ...(path ? path.split(':') : []), installed.app];
    assert.deepEqual(shell.stdout.trim().split('\n')[0].split(':'), expected);
    if (path) assert.equal(shell.stdout.trim().split('\n')[1], join(f.bin, 'akari.sh'));
  }
});

for (const existing of ['file', 'link', 'dangling link', 'desktop', 'desktop alias', 'reserved desktop location']) {
  test(`protects the ${existing} entry point before download`, async t => {
    const f = await fixture(t);
    const isDesktop = existing.includes('desktop');
    const akariHome = isDesktop ? join(f.home, '.akari/cli') : f.akariHome;
    const bin = join(akariHome, 'bin');
    const entry = join(bin, 'akari');
    const target = join(f.root, 'user-script');
    const content = '#!/bin/bash\necho user or desktop CLI\n';
    if (existing !== 'reserved desktop location') await mkdir(bin, { recursive: true });
    let requestedHome = akariHome;
    if (existing === 'desktop alias') {
      requestedHome = f.akariHome;
      await mkdir(requestedHome);
      await symlink(bin, join(requestedHome, 'bin'));
    }
    if (existing.includes('link')) {
      if (existing === 'link') {
        // Even a link to a file bearing the marker is outside installer ownership.
        await writeFile(target, '#!/bin/bash\n# Managed by the AKARI Video CLI installer\n');
      }
      await symlink(target, entry);
    } else if (existing !== 'reserved desktop location') {
      await writeFile(entry, content);
    }
    const result = f.run({ AKARI_HOME: requestedHome, TEST_NODE_VERSION: 'v20.18.3' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /choose a different AKARI_HOME/i);
    await assert.rejects(readFile(join(f.root, 'curl')), { code: 'ENOENT' });
    if (existing.includes('link')) {
      assert.equal(await readlink(entry), target);
    } else if (existing === 'reserved desktop location') {
      await assert.rejects(readFile(entry), { code: 'ENOENT' });
    } else {
      assert.equal(await readFile(entry, 'utf8'), content);
    }
  });
}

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

for (const archiveLink of ['package.json', 'akari.sh', launcher, dirname(renderCut), '.akari-install-ref', '.akari-install-home']) {
  test(`rejects an archive with a symlink at ${archiveLink} and keeps the installed app`, async t => {
    const f = await fixture(t, { archiveLink });
    const app = join(f.root, 'legacy-app');
    await mkdir(app);
    await writeFile(join(app, '.akari-install-ref'), 'v1.6.0\n');
    const result = f.run({ AKARI_HOME: f.akariHome, AKARI_INSTALL_DIR: app, AKARI_REF: 'v1.7.9' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /symbolic link/i);
    assert.equal(await readFile(join(app, '.akari-install-ref'), 'utf8'), 'v1.6.0\n');
    await assert.rejects(readFile(join(f.root, 'npm')), { code: 'ENOENT' });
    if (archiveLink === 'package.json') {
      assert.equal(await readFile(join(f.root, 'link-target'), 'utf8'), '{"workspaces":["packages/*","apps/*"]}');
    } else if (archiveLink.startsWith('.akari-')) {
      assert.equal(await readFile(join(f.root, 'link-target'), 'utf8'), 'keep\n');
    }
  });
}
