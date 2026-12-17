import { after } from 'node:test';
import { setLanguage } from '../../i18n/index.mjs';

setLanguage('ja');
after(() => setLanguage(undefined));
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import test from 'node:test';

import { runUpdateCommand } from '../src/cli.mjs';
import { formatDoctorReport, runDoctorCommand } from '../src/doctor-command.mjs';
import {
  describeNodeRuntime,
  determineDoctorVerdict,
  doctorExitCode,
  resolveAppBundle,
  resolveDoctorReport,
  resolveRuntimePaths,
} from '../src/runtime-diagnostics.mjs';
import { runStatusCommand } from '../src/status-command.mjs';

async function withFixture(callback) {
  const root = await mkdtemp(join(tmpdir(), 'akari-doctor-test-'));
  try {
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function put(file, contents = '#!/usr/bin/env node\n') {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents, { mode: 0o755 });
}

for (const fixture of [
  {
    name: 'electron / win32', platform: 'win32', execPath: 'C:\\App\\AKARI Video.exe',
    versions: { node: '22.0.0', electron: '39.8.7' }, runtime: 'electron',
    cmd: 'set "ELECTRON_RUN_AS_NODE=1" && "C:\\App\\AKARI Video.exe" <script>',
    sh: 'ELECTRON_RUN_AS_NODE=1 "C:\\App\\AKARI Video.exe" <script>',
  },
  {
    name: 'electron / posix', platform: 'darwin', execPath: '/Applications/AKARI Video.app/Contents/MacOS/AKARI Video',
    versions: { node: '22.0.0', electron: '39.8.7' }, runtime: 'electron',
    cmd: 'set "ELECTRON_RUN_AS_NODE=1" && "/Applications/AKARI Video.app/Contents/MacOS/AKARI Video" <script>',
    sh: 'ELECTRON_RUN_AS_NODE=1 "/Applications/AKARI Video.app/Contents/MacOS/AKARI Video" <script>',
  },
  {
    name: 'node / win32', platform: 'win32', execPath: 'C:\\Tools\\node.exe',
    versions: { node: '24.0.0' }, runtime: 'node',
    cmd: '"C:\\Tools\\node.exe" <script>', sh: '"C:\\Tools\\node.exe" <script>',
  },
  {
    name: 'node / posix', platform: 'linux', execPath: '/opt/node bin/node',
    versions: { node: '24.0.0' }, runtime: 'node',
    cmd: '"/opt/node bin/node" <script>', sh: '"/opt/node bin/node" <script>',
  },
]) {
  test(`describeNodeRuntime: ${fixture.name}`, () => {
    const result = describeNodeRuntime({
      execPath: fixture.execPath, platform: fixture.platform, versions: fixture.versions, env: {},
    });
    assert.deepEqual(result, {
      exec_path: fixture.execPath,
      electron_run_as_node: false,
      version: fixture.versions.node,
      runtime: fixture.runtime,
      electron_version: fixture.versions.electron ?? null,
      run_as_node_supported: fixture.runtime === 'electron',
      required_env: fixture.runtime === 'electron' ? { ELECTRON_RUN_AS_NODE: '1' } : {},
      invocation: {
        shell: fixture.platform === 'win32' ? 'cmd' : 'sh',
        example: fixture.platform === 'win32' ? fixture.cmd : fixture.sh,
        cmd: fixture.cmd,
        sh: fixture.sh,
      },
    });
  });
}

test('describeNodeRuntime は診断時の env だけを記録し、実行体の機能判定に使わない', () => {
  for (const [value, expected] of [['1', true], [undefined, false], ['1 ', false]]) {
    const env = value === undefined ? {} : { ELECTRON_RUN_AS_NODE: value };
    const result = describeNodeRuntime({
      execPath: 'C:\\App\\AKARI Video.exe', platform: 'win32', env,
      versions: { node: '22.0.0', electron: '39.8.7' },
    });
    assert.equal(result.electron_run_as_node, expected);
    assert.equal(result.run_as_node_supported, true);
    assert.deepEqual(result.required_env, { ELECTRON_RUN_AS_NODE: '1' });
  }
});

test('resolveDoctorReport は cli.node の既存キーと追加キーを JSON でも保つ', async () => {
  await withFixture(async (root) => {
    const report = await resolveDoctorReport({
      env: { AKARI_HOME: join(root, 'home'), PATH: '' },
      launcherDirectory: join(root, 'checkout', 'packages', 'akari-launcher', 'src'),
      defaultAppResources: [],
      loadMediaBin: async () => { throw new Error('fixture unavailable'); },
      resolveGpuLauncher: async () => ({ tier: 0, reason: 'fixture unavailable' }),
      entryPath: 'akari.mjs',
      execPath: 'C:\\App\\AKARI Video.exe', platform: 'win32',
      versions: { node: '22.0.0', electron: '39.8.7' },
    });
    const expected = describeNodeRuntime({
      execPath: 'C:\\App\\AKARI Video.exe', platform: 'win32', env: {},
      versions: { node: '22.0.0', electron: '39.8.7' },
    });
    assert.deepEqual(report.cli.node, expected);
    assert.deepEqual(JSON.parse(JSON.stringify(report)).cli.node, expected);
  });
});

test('formatDoctorReport は Electron の node 実行方法と Node の実行体を表示する', () => {
  const base = {
    cli: { version: '1.0.0', entry_path: 'akari.mjs' },
    app_managed: { status: 'missing' }, app_bundle: { found: false },
    render_cut: { origin: 'none' }, edit_lint: { origin: 'none' },
    ffmpeg: { origin: 'none' }, ffprobe: { origin: 'none' },
    path: { on_path: false, cli_shim_dir: '/isolated/bin' },
    verdict: 'broken', next_steps: [],
  };
  const electron = formatDoctorReport({
    ...base,
    cli: { ...base.cli, node: describeNodeRuntime({
      execPath: 'C:\\App\\AKARI Video.exe', platform: 'win32', env: {},
      versions: { node: '22.0.0', electron: '39.8.7' },
    }) },
  });
  assert.match(electron, /node\s+electron\s+v22\.0\.0 — C:\\App\\AKARI Video\.exe/u);
  assert.match(electron, /ELECTRON_RUN_AS_NODE=1/u);

  const node = formatDoctorReport({
    ...base,
    cli: { ...base.cli, node: describeNodeRuntime({
      execPath: '/opt/node', platform: 'linux', env: {}, versions: { node: '24.0.0' },
    }) },
  });
  assert.match(node, /node\s+node\s+v24\.0\.0 — \/opt\/node/u);
  assert.doesNotMatch(node, /ELECTRON_RUN_AS_NODE/u);

  const legacy = formatDoctorReport(base);
  assert.match(legacy, /node\s+unknown\s+診断情報がありません/u);
});

test('doctor は Electron 実行体と render-cut の実パスを使った書き出し手順を示す', () => {
  const report = {
    cli: { version: '1.0.0', entry_path: '/app/akari.mjs', node: {
      runtime: 'electron', version: '22.0.0', exec_path: '/Applications/AKARI Video.app/Contents/MacOS/AKARI Video',
    } },
    app_managed: { status: 'valid' }, app_bundle: { found: true },
    render_cut: { origin: 'app-bundle', path: '/Applications/AKARI Video.app/Contents/Resources/packages/render-cut/bin/render-cut.mjs' },
    edit_lint: { origin: 'none' }, ffmpeg: { origin: 'none' }, ffprobe: { origin: 'none' },
    path: { on_path: false }, verdict: 'degraded', next_steps: [],
  };
  assert.match(formatDoctorReport(report), /ELECTRON_RUN_AS_NODE=1 "\/Applications\/AKARI Video\.app\/Contents\/MacOS\/AKARI Video" "\/Applications\/AKARI Video\.app\/Contents\/Resources\/packages\/render-cut\/bin\/render-cut\.mjs" <project-root>/u);
});

test('render-cut 解決順は monorepo → managed-app → app-bundle → none', async () => {
  await withFixture(async (root) => {
    const launcherDirectory = join(root, 'checkout', 'packages', 'akari-launcher', 'src');
    const monorepo = join(root, 'checkout', 'packages', 'render-cut', 'bin', 'render-cut.mjs');
    const managedRoot = join(root, 'home', 'app');
    const managed = join(managedRoot, 'packages', 'render-cut', 'bin', 'render-cut.mjs');
    const bundleRoot = join(root, 'bundle', 'resources');
    const bundled = join(bundleRoot, 'packages', 'render-cut', 'bin', 'render-cut.mjs');
    await mkdir(launcherDirectory, { recursive: true });
    await put(monorepo);
    await put(managed);
    await put(bundled);

    const options = {
      env: { AKARI_HOME: join(root, 'home') },
      launcherDirectory,
      exists: candidate => candidate.startsWith(`${root}${sep}`) && existsSync(candidate),
      installInfo: { status: 'valid', version: '1.0.0', path: join(managedRoot, '.akari-install-ref') },
      appBundle: { found: true, path: bundleRoot, version: '1.0.0' },
    };
    assert.deepEqual(resolveRuntimePaths(options).render_cut, { path: monorepo, origin: 'monorepo' });
    await rm(monorepo);
    assert.deepEqual(resolveRuntimePaths(options).render_cut, { path: managed, origin: 'managed-app' });
    await rm(managed);
    assert.deepEqual(resolveRuntimePaths(options).render_cut, { path: bundled, origin: 'app-bundle' });
    await rm(bundled);
    assert.deepEqual(resolveRuntimePaths(options).render_cut, { path: null, origin: 'none' });
  });
});

test('app bundle は AKARI_APP_RESOURCES と launcher manifest から版を読む', async () => {
  await withFixture(async (root) => {
    const resources = join(root, 'desktop', 'resources');
    await put(
      join(resources, 'packages', 'akari-launcher', 'package.json'),
      JSON.stringify({ version: '2.3.4' }),
    );
    assert.deepEqual(resolveAppBundle({
      env: { AKARI_APP_RESOURCES: resources },
      defaultAppResources: [],
    }), { found: true, path: resources, version: '2.3.4' });
  });
});

test('Windows app bundle は NSIS 既定を従来導入先より先に探索する', () => {
  const localAppData = join('drive', 'Users', 'test', 'AppData', 'Local');
  const nsisDefault = join(localAppData, 'Programs', '@akari-videoshell', 'resources');
  const legacyCandidate = join(localAppData, 'Programs', 'AKARI Video', 'resources');
  const common = {
    platform: 'win32',
    env: { LOCALAPPDATA: localAppData },
    execPath: join('drive', 'cli', 'node.exe'),
  };
  assert.equal(resolveAppBundle({
    ...common,
    exists: (candidate) => candidate === nsisDefault || candidate === legacyCandidate,
  }).path, nsisDefault);
  assert.equal(resolveAppBundle({
    ...common,
    exists: (candidate) => candidate === legacyCandidate,
  }).path, legacyCandidate);
});

test('media-bin が import 不能でも PATH 探索へ安全に縮退する', async () => {
  await withFixture(async (root) => {
    const binDirectory = join(root, 'bin');
    const launcherDirectory = join(root, 'checkout', 'packages', 'akari-launcher', 'src');
    await put(join(binDirectory, 'ffmpeg'));
    await put(join(binDirectory, 'ffprobe'));
    await put(join(root, 'checkout', 'packages', 'render-cut', 'bin', 'render-cut.mjs'));
    await put(join(root, 'checkout', 'packages', 'edit-lint', 'bin', 'edit-lint.mjs'));
    await mkdir(launcherDirectory, { recursive: true });
    const report = await resolveDoctorReport({
      platform: 'darwin',
      env: { AKARI_HOME: join(root, 'home'), PATH: binDirectory },
      launcherDirectory,
      defaultAppResources: [],
      loadMediaBin: async () => { throw new Error('fixture unavailable'); },
      entryPath: 'akari.mjs',
    });
    assert.deepEqual(report.ffmpeg, { path: join(binDirectory, 'ffmpeg'), origin: 'path' });
    assert.deepEqual(report.ffprobe, { path: join(binDirectory, 'ffprobe'), origin: 'path' });
    assert.equal(report.verdict, 'ok');
  });
});

test('verdict と exit code は ok/degraded=0、broken=1', async () => {
  const base = {
    app_managed: { status: 'valid' },
    render_cut: { origin: 'monorepo' },
    edit_lint: { origin: 'monorepo' },
    ffmpeg: { origin: 'path' },
    ffprobe: { origin: 'path' },
    path: { on_path: true },
  };
  const ok = determineDoctorVerdict(base);
  const degraded = determineDoctorVerdict({ ...base, edit_lint: { origin: 'none' } });
  const broken = determineDoctorVerdict({ ...base, ffmpeg: { origin: 'none' } });
  assert.deepEqual([ok, degraded, broken], ['ok', 'degraded', 'broken']);
  assert.deepEqual([doctorExitCode(ok), doctorExitCode(degraded), doctorExitCode(broken)], [0, 0, 1]);

  for (const [verdict, exitCode] of [['ok', 0], ['degraded', 0], ['broken', 1]]) {
    const output = [];
    const result = await runDoctorCommand(['--json'], {
      log: (line) => output.push(line),
      report: { ...base, cli: {}, app_bundle: {}, verdict, next_steps: [] },
    });
    assert.equal(result.exitCode, exitCode);
    assert.equal(output.length, 1);
    assert.equal(JSON.parse(output[0]).verdict, verdict);
  }
});

test('doctor は鍵の置き場を値なしで表示する', () => {
  const report = {
    cli: { version: 'test', entry_path: 'akari.mjs' }, app_managed: { status: 'valid' },
    app_bundle: { found: false }, render_cut: { origin: 'none' }, edit_lint: { origin: 'none' },
    ffmpeg: { origin: 'none' }, ffprobe: { origin: 'none' }, gpu_export: { available: false },
    fal_key: { source: 'credentials.env', location: '両方', credentials_path: '/isolated/credentials.env' },
    path: { on_path: false, cli_shim_dir: '/isolated/bin' }, verdict: 'degraded', next_steps: []
  };
  const output = formatDoctorReport(report);
  assert.match(output, /鍵の置き場\s+両方/);
  assert.equal(output.includes('dummy-not-a-real-key'), false);
});

for (const fixture of [
  { name: 'env', source: 'env', envValue: 'fal-env-test-secret', fileValue: null },
  { name: 'credentials.env', source: 'credentials.env', envValue: null, fileValue: 'fal-file-test-secret' },
  { name: 'missing', source: 'missing', envValue: null, fileValue: null },
]) {
  test(`doctor --json の fal_key は ${fixture.name} を値なしで報告する`, async () => {
    await withFixture(async (root) => {
      const binDirectory = join(root, 'bin');
      const launcherDirectory = join(root, 'checkout', 'packages', 'akari-launcher', 'src');
      const credentialsPath = join(root, 'credentials.env');
      await put(join(binDirectory, 'ffmpeg'));
      await put(join(binDirectory, 'ffprobe'));
      await put(join(root, 'checkout', 'packages', 'render-cut', 'bin', 'render-cut.mjs'));
      await put(join(root, 'checkout', 'packages', 'edit-lint', 'bin', 'edit-lint.mjs'));
      await mkdir(launcherDirectory, { recursive: true });
      if (fixture.fileValue !== null) {
        await writeFile(credentialsPath, `FAL_KEY=${fixture.fileValue}\n`, 'utf8');
      }
      const env = {
        AKARI_HOME: join(root, 'home'),
        AKARI_CREDENTIALS_FILE: credentialsPath,
        PATH: binDirectory,
        ...(fixture.envValue === null ? {} : { FAL_KEY: fixture.envValue }),
      };
      const report = await resolveDoctorReport({
        platform: 'darwin',
        env,
        launcherDirectory,
        defaultAppResources: [],
        installInfo: { status: 'valid', version: '1.0.0', path: join(root, 'managed', '.akari-install-ref') },
        appBundle: { found: false, path: null, version: null },
        loadMediaBin: async () => { throw new Error('fixture unavailable'); },
        resolveGpuLauncher: async () => ({ tier: 0, reason: 'fixture unavailable' }),
        entryPath: 'akari.mjs',
      });
      const lines = [];
      const result = await runDoctorCommand(['--json'], { report, log: (line) => lines.push(line) });
      const json = lines.join('\n');

      assert.equal(result.exitCode, 0);
      assert.equal(report.fal_key.source, fixture.source);
      assert.equal(JSON.parse(json).fal_key.source, fixture.source);
      if (fixture.envValue !== null) assert.equal(json.includes(fixture.envValue), false);
      if (fixture.fileValue !== null) assert.equal(json.includes(fixture.fileValue), false);
    });
  });
}

test('update --force は managed app 不在時に install.sh を案内し、npm 不在なら cli.tgz を出さない', async () => {
  await withFixture(async (root) => {
    const lines = [];
    let applied = false;
    const feed = updateFeed('1.1.0');
    const result = await runUpdateCommand(['--force'], {
      env: { AKARI_HOME: join(root, 'home'), PATH: '' },
      log: (line) => lines.push(line),
      refreshUpdateFeed: async () => ({ feed }),
      runtimeDiagnostics: runtimeFixture('app-bundle'),
      isRunningFromAppDir: () => false,
      applySelfUpdate: () => {
        applied = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(applied, false);
    assert.match(lines.join('\n'), /この CLI からは install\.sh 経路の本体を入れ直せません/u);
    assert.match(lines.join('\n'), /raw\.githubusercontent\.com\/AkariLabs\/akari-video\/main\/install\.sh/u);
    assert.doesNotMatch(lines.join('\n'), /cli\.tgz/u);
  });
});

test('update --force は render-cut も managed app も不在なら install.sh の復旧案内を出す', async () => {
  await withFixture(async (root) => {
    const lines = [];
    let applied = false;
    const result = await runUpdateCommand(['--force'], {
      env: { AKARI_HOME: join(root, 'home'), PATH: '' },
      log: (line) => lines.push(line),
      refreshUpdateFeed: async () => ({ feed: updateFeed('1.1.0') }),
      runtimeDiagnostics: runtimeFixture('none'),
      isRunningFromAppDir: () => false,
      applySelfUpdate: () => {
        applied = true;
        return { exitCode: 0 };
      },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(applied, false);
    assert.match(lines.join('\n'), /この CLI からは install\.sh 経路の本体を入れ直せません/u);
    assert.match(lines.join('\n'), /raw\.githubusercontent\.com\/AkariLabs\/akari-video\/main\/install\.sh/u);
  });
});

test('update --force の npm / monorepo 起動判定は従来の CLI 更新案内を維持する', async () => {
  await withFixture(async (root) => {
    const lines = [];
    const result = await runUpdateCommand(['--force'], {
      cliVersion: '1.0.0',
      env: { AKARI_HOME: join(root, 'home'), PATH: process.env.PATH ?? '' },
      npmAvailable: true,
      log: (line) => lines.push(line),
      refreshUpdateFeed: async () => ({ feed: updateFeed('1.1.0') }),
      runtimeDiagnostics: runtimeFixture('monorepo'),
      isRunningFromAppDir: () => false,
    });
    assert.equal(result.exitCode, 0);
    assert.match(lines.join('\n'), /npm i -g https:\/\/example\.invalid\/cli\.tgz/u);
    assert.doesNotMatch(lines.join('\n'), /この CLI からは install\.sh/u);
  });
});

test('status は install.sh 経路 missing を render-cut の実解決元付きで表示する', async () => {
  await withFixture(async (root) => {
    const lines = [];
    const result = await runStatusCommand([root], {
      env: { AKARI_HOME: join(root, 'home') },
      log: (line) => lines.push(line),
      runtimeDiagnostics: runtimeFixture('app-bundle'),
    });
    assert.ok(result.exitCode === 0 || result.exitCode === 1);
    const output = lines.join('');
    assert.match(output, /install\.sh 経路の本体は未導入/u);
    assert.match(output, /書き出しは app-bundle の render-cut を使います/u);
    assert.match(output, /詳細: `akari doctor`/u);
    assert.doesNotMatch(output, /本体バージョン: 未記録/u);
  });
});

test('status は render-cut が none のときだけ書き出し不能と復旧案内を表示する', async () => {
  await withFixture(async (root) => {
    const lines = [];
    await runStatusCommand([root], {
      env: { AKARI_HOME: join(root, 'home') },
      log: (line) => lines.push(line),
      runtimeDiagnostics: runtimeFixture('none'),
    });
    const output = lines.join('');
    assert.match(output, /書き出しできません/u);
    assert.match(output, /復旧するには/u);
  });
});

function updateFeed(version) {
  return {
    schema: 1,
    product: version,
    components: {
      app: { url: 'https://example.invalid/app.tgz', sha256: 'a'.repeat(64) },
      cli: { tarball: { url: 'https://example.invalid/cli.tgz' } },
    },
  };
}

function runtimeFixture(origin) {
  return {
    app_managed: { status: 'missing', version: null, path: 'managed-app' },
    app_bundle: { found: origin === 'app-bundle', path: origin === 'app-bundle' ? 'resources' : null, version: '1.0.0' },
    render_cut: { path: origin === 'none' ? null : 'render-cut.mjs', origin },
    edit_lint: { path: 'edit-lint.mjs', origin: origin === 'none' ? 'none' : origin },
  };
}
