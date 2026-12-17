import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';

import { setLanguage } from '../../i18n/index.mjs';
import { runDoctorCommand } from '../src/doctor-command.mjs';
import { describeInstalledVersions } from '../src/messages.mjs';
import { resolveDoctorReport } from '../src/runtime-diagnostics.mjs';
import { resolveInstalledVersionInfo } from '../src/update-check.mjs';

setLanguage('en');
after(() => setLanguage(undefined));

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'akari-linux-doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const installRefPath = join(home, 'app', '.akari-install-ref');
  const electron = join(root, 'electron dist', 'electron');
  await mkdir(dirname(installRefPath), { recursive: true });
  await mkdir(dirname(electron));
  await writeFile(join(dirname(electron), 'version'), 'v39.8.7\n');
  const env = { AKARI_HOME: home, AKARI_CREDENTIALS_FILE: join(root, 'credentials.env'), PATH: root, FAL_KEY: 'fixture' };
  return {
    root, installRefPath, electron,
    options: {
      platform: 'linux',
      env,
      launcherDirectory: join(root, 'checkout', 'packages', 'akari-launcher', 'src'),
      defaultAppResources: [],
      exists: (path) => path.includes(join('checkout', 'packages')),
      loadMediaBin: async () => ({
        resolveFfmpeg: () => join(root, 'ffmpeg'), resolveFfprobe: () => join(root, 'ffprobe'),
      }),
      resolveGpuLauncher: async () => ({ tier: 2, kind: 'npm-electron', executable: electron }),
      linuxProbes: {
        euid: 1000,
        tmpDirectory: root,
        findExecutable: (name) => name === 'ldd' ? join(root, 'ldd') : null,
        spawnSync: () => ({ status: 0, stdout: '\tlibc.so.6 => /lib/libc.so.6 (0x00)\n' }),
        statfs: () => ({ bsize: 4096, bavail: 8 }),
        access: () => {},
      },
    },
  };
}

test('Linux without an Electron launcher reports a broken export and repair guidance', async (t) => {
  const { options } = await fixture(t);
  const output = [];
  const result = await runDoctorCommand(['--json'], {
    ...options,
    resolveGpuLauncher: async () => ({ tier: 3, executable: null, reason: 'Electron unavailable' }),
    log: (line) => output.push(line),
  });
  const report = JSON.parse(output[0]);
  assert.equal(result.exitCode, 1);
  assert.equal(report.verdict, 'broken');
  assert.deepEqual(report.gpu_export, { available: false, launcher_tier: 3, reason: 'Electron unavailable' });
  assert.deepEqual(report.export, {
    available: false, launcher_tier: 3, electron: { path: null, version: null },
    blockers: ['electron-unavailable'],
  });
  assert.deepEqual(report.linux.electron_libs, { checked: false, reason: 'electron-unavailable' });
  assert.match(report.next_steps.join('\n'), /Electron.*install\.sh/u);

  const unresolved = await resolveDoctorReport({
    ...options, resolveGpuLauncher: async () => { throw new Error('launcher resolver unavailable'); },
  });
  assert.deepEqual(unresolved.gpu_export, { available: false, launcher_tier: null, reason: 'launcher resolver unavailable' });
  assert.deepEqual(unresolved.export, report.export);
});

test('Linux display, effective UID and filesystem diagnostics are informational', async (t) => {
  const { options, root, electron } = await fixture(t);
  options.env.DISPLAY = '';
  options.env.WAYLAND_DISPLAY = 'wayland-0';
  options.linuxProbes.euid = 0;
  options.linuxProbes.findExecutable = (name, pathEnv, platform) => {
    assert.equal(pathEnv, root);
    assert.equal(platform, 'linux');
    return join(root, name);
  };
  options.linuxProbes.statfs = (path) => ({ bsize: 4096, bavail: path === root ? 0 : 8 });
  options.linuxProbes.access = () => { throw Object.assign(new Error(), { code: 'EROFS' }); };
  const report = await resolveDoctorReport(options);
  assert.equal(report.verdict, 'ok');
  assert.deepEqual(report.export, {
    available: true, launcher_tier: 2, electron: { path: electron, version: '39.8.7' }, blockers: [],
  });
  assert.deepEqual(report.linux, {
    display: { display: false, wayland_display: true, xvfb_run: true },
    root: true,
    electron_libs: { checked: true, missing: [] },
    tmp: { path: root, available_bytes: 0 },
    akari_home: { path: options.env.AKARI_HOME, available_bytes: 32768, writable: false },
  });
  delete options.env.WAYLAND_DISPLAY;
  options.env.DISPLAY = ':1';
  options.linuxProbes.euid = 1000;
  const withX11 = await resolveDoctorReport(options);
  assert.deepEqual(withX11.linux.display, { display: true, wayland_display: false, xvfb_run: true });
  assert.equal(withX11.linux.root, false);

  const uncreatedHome = join(root, 'uncreated', '.akari');
  const desktop = await resolveDoctorReport({
    ...options,
    env: { ...options.env, AKARI_HOME: uncreatedHome },
    resolveGpuLauncher: async () => ({ tier: 1, kind: 'desktop', executable: electron }),
    execPath: electron,
    versions: { node: '22.0.0', electron: '39.8.7' },
    linuxProbes: { ...options.linuxProbes, access: (path) => assert.equal(path, root) },
  });
  assert.deepEqual(desktop.export, {
    available: true, launcher_tier: 1, electron: { path: electron, version: '39.8.7' }, blockers: [],
  });
  assert.deepEqual(desktop.linux.akari_home, { path: uncreatedHome, available_bytes: 0, writable: true });
});

test('Linux names missing Electron libraries while preserving the GPU launcher result', async (t) => {
  const { options, root, electron } = await fixture(t);
  options.linuxProbes.spawnSync = (command, args, spawnOptions) => {
    assert.equal(command, join(root, 'ldd'));
    assert.deepEqual(args, [electron]);
    assert.ok(Number.isFinite(spawnOptions.timeout) && spawnOptions.timeout > 0);
    return { status: 0, stdout: '\tliba.so.1 => not found\n\tlibc.so.6 => /lib/libc.so.6 (0x00)\n libb.so.0 => not found\n liba.so.1 => not found\n' };
  };
  const report = await resolveDoctorReport(options);
  assert.equal(report.verdict, 'degraded');
  assert.equal(report.gpu_export.available, true);
  assert.equal(report.export.available, false);
  assert.deepEqual(report.export.blockers, ['electron-missing-libs']);
  assert.deepEqual(report.linux.electron_libs, { checked: true, missing: ['liba.so.1', 'libb.so.0'] });
  assert.match(report.next_steps.join('\n'), /liba\.so\.1, libb\.so\.0/u);
  for (const [language, message] of [['en', /Missing libraries/u], ['ja', /不足しているライブラリ/u]]) {
    setLanguage(language);
    try {
      const lines = [];
      await runDoctorCommand([], { report, log: (line) => lines.push(...line.split('\n')) });
      for (const item of ['export', 'display', 'root', 'electron_libs', 'tmp', 'akari_home']) {
        assert.equal(lines.filter((line) => line.startsWith(`${item} `)).length, 1);
      }
      assert.match(lines.find((line) => line.startsWith('electron_libs ')), message);
    } finally {
      setLanguage('en');
    }
  }
});

test('Linux distinguishes an absent, failing and timed-out ldd', async (t) => {
  const { options, root } = await fixture(t);
  for (const [reason, result] of [
    ['ldd-unavailable', null],
    ['ldd-failed', { status: 1, stderr: 'not a dynamic executable' }],
    ['ldd-timeout', { error: { code: 'ETIMEDOUT' }, status: null, stdout: 'libc.so.6 => not found' }],
  ]) {
    options.linuxProbes.findExecutable = () => result ? join(root, 'ldd') : null;
    options.linuxProbes.spawnSync = () => {
      assert.ok(result, 'ldd must not run when it is absent');
      return result;
    };
    options.linuxProbes.statfs = () => { throw new Error('filesystem unavailable'); };
    const report = await resolveDoctorReport(options);
    assert.deepEqual(report.linux.electron_libs, { checked: false, reason });
    assert.equal(report.linux.tmp.available_bytes, null);
    assert.equal(report.linux.akari_home.available_bytes, null);
    assert.equal(report.linux.akari_home.writable, true);
    assert.equal(report.linux.root, false);
    assert.deepEqual(report.linux.display, { display: false, wayland_display: false, xvfb_run: !!result });
    assert.equal(report.export.available, true);
    assert.equal(report.verdict, 'ok');
    const lines = [];
    await runDoctorCommand([], { report, log: (line) => lines.push(line) });
    assert.match(lines[0], /electron_libs\s+unknown\s+ldd (not found on PATH|failed to check shared libraries|timed out)/u);
  }
});

test('Linux diagnoses a non-release install ref without altering the update version', async (t) => {
  const { options, installRefPath } = await fixture(t);
  for (const [ref, explicitRef, expected] of [
    ['main', undefined, 'non-release'],
    ['feature/preview', 'feature/preview', 'non-release'],
    ['damaged', 'feature/preview', 'invalid'],
    ['v1.2.3', 'v1.2.3', 'valid'],
  ]) {
    await writeFile(installRefPath, `${ref}\n`);
    const env = { ...options.env, AKARI_REF: explicitRef };
    const report = await resolveDoctorReport({ ...options, env });
    assert.equal(report.app_managed.status, expected);
    assert.equal(report.verdict, expected === 'valid' ? 'ok' : 'degraded');
    const info = resolveInstalledVersionInfo({ env, cliVersion: '1.0.0' });
    assert.equal(info.currentVersion, expected === 'valid' ? '1.2.3' : '1.0.0');
    assert.equal(info.installRefStatus, expected === 'non-release' ? 'invalid' : expected);
    assert.equal(info.installRefNeedsRepair, expected !== 'valid');
    const versionText = describeInstalledVersions(info, report).join('\n');
    if (expected === 'non-release') {
      assert.equal(report.app_managed.ref, ref);
      assert.equal(report.app_managed.version, null);
      assert.equal(report.export.available, true);
      assert.ok(versionText.includes(`Installed ref ${ref} instead of a release`));
      assert.doesNotMatch(versionText, /damaged/u);
      const lines = [];
      await runDoctorCommand([], { report, log: (line) => lines.push(line) });
      assert.ok(lines[0].includes(`Installed ref ${ref} instead of a release`));
    }
    if (expected === 'invalid') assert.match(versionText, /damaged/u);
  }
});

// Byte-for-byte snapshots recorded before the Linux diagnostics, using POSIX fixture paths.
for (const [platform, jsonHash] of [
  ['darwin', 'bf823d77d4408458bef819b775a2d3194ca9478cb15a7f2b855d40c6814ddb58'],
  ['win32', '0a31437be5f51dd82522d3fb07a98aed57ff30fd8ea4fdd1c80d5485c5928679'],
]) {
  test(`${platform} doctor JSON and text retain their previous bytes`, { skip: process.platform === 'win32' }, async () => {
    const options = {
      platform,
      env: { AKARI_HOME: '/fixture/home', AKARI_CREDENTIALS_FILE: '/fixture/credentials.env', PATH: '' },
      versions: { node: '24.0.0' }, execPath: '/fixture/node', entryPath: '/fixture/akari.mjs',
      cliVersion: '1.2.3', launcherDirectory: '/fixture/checkout/packages/akari-launcher/src',
      installInfo: { status: 'invalid', version: null, path: '/fixture/home/app/.akari-install-ref', nonReleaseRef: 'main' },
      appBundle: { found: false, path: null, version: null },
      exists: (path) => path.startsWith('/fixture/checkout/packages/'),
      gpuLauncher: { tier: 3, reason: 'Electron unavailable', executable: null },
      resolveGpuLauncher: async () => { throw new Error('unexpected launcher resolution'); },
      loadMediaBin: async () => ({ resolveFfmpeg: () => '/fixture/ffmpeg', resolveFfprobe: () => '/fixture/ffprobe' }),
      linuxProbes: { findExecutable: () => assert.fail('Linux probe ran on another platform') },
    };
    for (const [args, hash] of [
      [['--json'], jsonHash],
      [[], 'e3df11803dd4fa048a7e7a0b8c18eac80d907f548eb52b001709473e9091dd75'],
    ]) {
      const result = await runDoctorCommand(args, {
        ...options, log: (output) => assert.equal(createHash('sha256').update(output).digest('hex'), hash),
      });
      assert.equal(result.exitCode, 0);
    }
  });
}
