import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';

import { setLanguage } from '../../i18n/index.mjs';
import { resolveFfmpeg, resolveFfprobe } from '../../media-bin/src/index.mjs';
import { runDoctorCommand } from '../src/doctor-command.mjs';
import { describeInstalledVersions } from '../src/messages.mjs';
import { resolveDoctorReport } from '../src/runtime-diagnostics.mjs';
import { resolveInstalledVersionInfo } from '../src/update-check.mjs';

setLanguage('en');
after(() => setLanguage(undefined));

async function put(file, contents = '', mode) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, contents, { mode });
}

async function fixture(t, { managed = false } = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'akari-linux-doctor-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const installRefPath = join(home, 'app', '.akari-install-ref');
  const distribution = managed ? dirname(installRefPath) : join(root, 'checkout');
  const packages = join(distribution, 'packages');
  const renderCut = join(packages, 'render-cut', 'bin', 'render-cut.mjs');
  const electronModule = join(distribution, 'node_modules', 'electron');
  const electron = join(electronModule, 'dist', 'electron');
  const launcherDirectory = join(root, managed ? 'npm-cli' : 'checkout', 'packages', 'akari-launcher', 'src');
  await mkdir(dirname(installRefPath), { recursive: true });
  await mkdir(launcherDirectory, { recursive: true });
  await put(renderCut);
  await put(join(packages, 'edit-lint', 'bin', 'edit-lint.mjs'));
  for (const name of ['ffmpeg', 'ffprobe']) {
    await put(join(root, name), '#!/bin/sh\nexit 0\n', 0o755);
  }
  await put(join(electronModule, 'index.js'), "module.exports = require('node:path').join(__dirname, 'dist', 'electron');\n");
  await put(electron, '', 0o755);
  await put(join(dirname(electron), 'version'), 'v39.8.7\n');
  await put(join(dirname(electron), 'LICENSE'));
  await put(join(dirname(electron), 'LICENSES.chromium.html'));
  for (const name of ['gpu-export', 'osr-export', 'render-cut', 'media-bin']) {
    await cp(new URL(`../../${name}/src/`, import.meta.url), join(packages, name, 'src'), { recursive: true });
  }
  const env = { AKARI_HOME: home, AKARI_CREDENTIALS_FILE: join(root, 'credentials.env'), PATH: root, FAL_KEY: 'fixture' };
  return {
    root, installRefPath, electron, renderCut, packages,
    options: {
      platform: 'linux',
      cliVersion: '1.0.0',
      env,
      homeDirectory: root,
      launcherDirectory,
      defaultAppResources: [],
      loadMediaBin: async () => ({
        resolveFfmpeg: () => join(root, 'ffmpeg'), resolveFfprobe: () => join(root, 'ffprobe'),
      }),
      resolveGpuLauncher: async (options) => {
        const { resolveGpuLauncher } = await import(pathToFileURL(join(packages, 'gpu-export', 'src', 'runner.mjs')).href);
        return resolveGpuLauncher(options);
      },
      linuxProbes: {
        euid: 1000,
        tmpDirectory: root,
        findExecutable: (name) => name === 'ldd' ? join(root, 'ldd') : null,
        spawnSync: () => ({ status: 0, stdout: '\tlibc.so.6 => /lib/libc.so.6 (0x00)\n' }),
        statfs: () => ({ bsize: 4096, bavail: 8 }),
      },
    },
  };
}

async function loadFixtureDoctor(launcherDirectory) {
  await cp(new URL('../src/', import.meta.url), launcherDirectory, { recursive: true });
  return import(pathToFileURL(join(launcherDirectory, 'runtime-diagnostics.mjs')).href);
}

test('Linux without an Electron launcher reports a broken export and repair guidance', async (t) => {
  const { options, electron } = await fixture(t);
  await rm(electron);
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

test('B1: Linux diagnoses the managed render-cut runners even when the npm CLI has no GPU runner', async (t) => {
  const { options, installRefPath, renderCut, electron } = await fixture(t, { managed: true });
  await writeFile(installRefPath, 'v1.2.3\n');
  options.resolveGpuLauncher = async () => { throw new Error('npm CLI has no GPU runner'); };
  const report = await resolveDoctorReport(options);
  assert.deepEqual(report.render_cut, { path: renderCut, origin: 'managed-app' });
  assert.deepEqual(report.gpu_export, {
    available: false, launcher_tier: null, reason: 'npm CLI has no GPU runner',
  });
  assert.deepEqual(report.export, {
    available: true, launcher_tier: 2, electron: { path: electron, version: '39.8.7' }, blockers: [],
  });
  assert.equal(report.verdict, 'ok');
});

for (const onPath of [true, false]) {
  test(`Linux doctor through the install.sh layout (on PATH: ${onPath})`, { skip: process.platform === 'win32' }, async (t) => {
    const { options, installRefPath, packages } = await fixture(t, { managed: true });
    const launcher = join(packages, 'akari-launcher');
    const entry = join(launcher, 'bin', 'akari.mjs');
    await cp(new URL('../src/', import.meta.url), join(launcher, 'src'), { recursive: true });
    await cp(new URL('../../i18n/', import.meta.url), join(packages, 'i18n'), { recursive: true });
    await put(entry, `import { fileURLToPath } from 'node:url';
import { runDoctorCommand } from '../src/doctor-command.mjs';
const { exitCode } = await runDoctorCommand(process.argv.slice(3), {
  platform: 'linux', cliVersion: '1.2.3',
  launcherDirectory: fileURLToPath(new URL('../src', import.meta.url)),
  linuxProbes: { findExecutable: () => null },
});
process.exitCode = exitCode;
`);
    const bin = join(options.env.AKARI_HOME, 'bin');
    const shim = join(bin, 'akari');
    await put(shim, '#!/bin/bash\nexec "$TEST_NODE" "$AKARI_HOME/app/packages/akari-launcher/bin/akari.mjs" "$@"\n', 0o755);
    const env = { ...options.env, TEST_NODE: process.execPath, AKARI_LANG: 'en' };
    if (onPath) env.PATH = `${env.PATH}:${bin}`;
    delete env.FAL_KEY;
    const doctor = () => {
      const { status, stdout, stderr } = spawnSync(shim, ['doctor', '--json'], { env, encoding: 'utf8' });
      assert.equal(status, 0, stdout + stderr);
      return JSON.parse(stdout);
    };

    const withoutRef = doctor();
    assert.equal(withoutRef.cli.entry_path, entry);
    assert.equal(withoutRef.app_managed.status, 'missing');
    assert.equal(withoutRef.render_cut.origin, 'managed-app');
    assert.equal(withoutRef.edit_lint.origin, 'managed-app');
    assert.equal(withoutRef.export.available, true);
    assert.equal(withoutRef.verdict, onPath ? 'ok' : 'degraded');

    await writeFile(installRefPath, 'v1.2.3\n');
    const withRelease = doctor();
    assert.equal(withRelease.app_managed.status, 'valid');
    assert.equal(withRelease.verdict, 'ok');
    for (const report of [withoutRef, withRelease]) {
      assert.equal(report.path.on_path, onPath);
      assert.equal(report.path.cli_shim_dir, bin);
      assert.equal(report.path.entry_exists, true);
      assert.equal(report.fal_key.source, 'missing');
      assert.equal(report.export.available, true);
      const pathSteps = report.next_steps.filter((step) => step.includes('PATH'));
      assert.deepEqual(pathSteps, onPath ? [] : [`Add \`${bin}\` to PATH.`]);
    }

    // A shim without the handoff is indistinguishable from a direct Node launch.
    // Reuse the same installed layout and PATH when the installer attests its entry.
    await writeFile(shim, '#!/bin/bash\nAKARI_INSTALLER_SHIM="$$:$0" exec "$TEST_NODE" "$AKARI_HOME/app/packages/akari-launcher/bin/akari.mjs" "$@"\n');
    await rm(installRefPath);
    const verified = doctor();
    assert.deepEqual(verified.path, withoutRef.path);
    assert.equal(verified.verdict, 'ok');
    if (onPath) {
      assert.deepEqual(verified.next_steps, withoutRef.next_steps);
    } else {
      const pathHint = verified.next_steps.find((step) => step.includes(shim));
      assert.match(pathHint, /new shell.*reload.*`akari`/u);
      assert.deepEqual(verified.next_steps, withoutRef.next_steps.map((step) =>
        step === `Add \`${bin}\` to PATH.` ? pathHint : step));
    }
    await writeFile(installRefPath, 'feature/preview\n');
    assert.equal(doctor().verdict, 'degraded');
  });
}

test('Linux doctor recommends the logical installer entry when its bin directory is a symlink', { skip: process.platform === 'win32' }, async (t) => {
  const { root, options } = await fixture(t, { managed: true });
  const physicalBin = join(root, 'shared', 'bin');
  const installerBin = join(options.env.AKARI_HOME, 'bin');
  const shim = join(installerBin, 'akari');
  await put(join(physicalBin, 'akari'), '#!/bin/sh\n', 0o755);
  await symlink(physicalBin, installerBin);
  const report = await resolveDoctorReport({
    ...options,
    env: { ...options.env, AKARI_INSTALLER_SHIM: `${process.pid}:${shim}` },
  });
  assert.equal(report.verdict, 'ok');
  assert.deepEqual(report.path, { cli_shim_dir: installerBin, on_path: false, entry_exists: true });
  assert.equal(report.next_steps.length, 1);
  assert.ok(report.next_steps[0].includes(`\`${shim}\``), report.next_steps[0]);
});

test('Linux doctor requires a handoff from the reported, executable installer entry', async (t) => {
  const { root, options } = await fixture(t, { managed: true });
  const installerBin = join(options.env.AKARI_HOME, 'bin');
  const desktopBin = join(options.env.AKARI_HOME, 'cli', 'bin');
  const shim = join(installerBin, 'akari');
  const desktopShim = join(desktopBin, 'akari');
  await put(shim, '#!/bin/sh\n', 0o755);
  await put(desktopShim, '#!/bin/sh\n', 0o755);
  for (const mismatched of [`${process.pid}:${desktopShim}`, `${process.pid}:${join(root, 'akari')}`, `0:${shim}`]) {
    const report = await resolveDoctorReport({ ...options, env: { ...options.env, AKARI_INSTALLER_SHIM: mismatched } });
    assert.equal(report.verdict, 'degraded');
    assert.deepEqual(report.path, { cli_shim_dir: installerBin, on_path: false, entry_exists: true });
    assert.deepEqual(report.next_steps, [`Add \`${installerBin}\` to PATH.`]);
  }
  await rm(shim);
  const report = await resolveDoctorReport({ ...options, env: { ...options.env, AKARI_INSTALLER_SHIM: `${process.pid}:${shim}` } });
  assert.equal(report.verdict, 'degraded');
  assert.deepEqual(report.next_steps, [`Add \`${desktopBin}\` to PATH.`]);
});

for (const platform of ['darwin', 'win32']) {
  test(`${platform} doctor keeps verdict and guidance for the app-bundled CLI`, async (t) => {
    const { root, options } = await fixture(t, { managed: true });
    const resources = join(root, 'Resources');
    await cp(join(options.env.AKARI_HOME, 'app', 'packages'), join(resources, 'packages'), { recursive: true });
    await rm(join(options.env.AKARI_HOME, 'app'), { recursive: true });
    const desktopBin = join(options.env.AKARI_HOME, 'cli', 'bin');
    const entryName = platform === 'win32' ? 'akari.cmd' : 'akari';
    await put(join(desktopBin, entryName), platform === 'win32' ? '@echo off\n' : '#!/bin/sh\n', 0o755);
    Object.assign(options, { platform, appBundle: { found: true, path: resources }, gpuLauncher: { tier: 1, kind: 'desktop' } });
    for (const onPath of [true, false]) {
      options.env.PATH = onPath ? desktopBin : root;
      const report = await resolveDoctorReport(options);
      assert.equal(report.render_cut.origin, 'app-bundle');
      assert.equal(report.edit_lint.origin, 'app-bundle');
      assert.equal(report.verdict, onPath ? 'ok' : 'degraded');
      assert.deepEqual(report.next_steps, onPath ? [] : [`Add \`${desktopBin}\` to PATH.`]);
    }
  });
}

for (const [label, pathOrder, selected, onPath] of [
  ['only desktop on PATH', ['desktop'], 'desktop', true],
  ['desktop first on PATH', ['desktop', 'installer'], 'desktop', true],
  ['installer first on PATH', ['installer', 'desktop'], 'installer', true],
  ['neither on PATH', [], 'installer', false],
]) {
  test(`Linux doctor with both entry points and ${label}`, { skip: process.platform === 'win32' }, async (t) => {
    const { options } = await fixture(t, { managed: true });
    const home = options.env.AKARI_HOME;
    const bins = { installer: join(home, 'bin'), desktop: join(home, 'cli', 'bin') };
    for (const bin of Object.values(bins)) await put(join(bin, 'akari'), '#!/bin/sh\n', 0o755);
    options.env.PATH = [options.env.PATH, ...pathOrder.map((name) => bins[name])].join(':');
    const report = await resolveDoctorReport(options);
    assert.equal(report.path.cli_shim_dir, bins[selected]);
    assert.equal(report.path.on_path, onPath);
    assert.deepEqual(report.next_steps.filter((step) => step.includes('PATH')),
      onPath ? [] : [`Add \`${bins[selected]}\` to PATH.`]);
  });
}

test('Linux doctor rejects a PATH entry with a missing directory before ..', { skip: process.platform === 'win32' }, async (t) => {
  const { options } = await fixture(t, { managed: true });
  const desktopBin = join(options.env.AKARI_HOME, 'cli', 'bin');
  await put(join(desktopBin, 'akari'), '#!/bin/sh\n', 0o755);
  options.env.PATH += `:${dirname(desktopBin)}${sep}missing${sep}..${sep}bin`;
  const report = await resolveDoctorReport(options);
  assert.equal(report.path.on_path, false);
  assert.equal(report.path.cli_shim_dir, desktopBin);
  assert.ok(report.next_steps.includes(`Add \`${desktopBin}\` to PATH.`));
});

test('Linux doctor follows a reachable PATH symlink before walking to its parent', { skip: process.platform === 'win32' }, async (t) => {
  const { options } = await fixture(t, { managed: true });
  const home = options.env.AKARI_HOME;
  const desktopBin = join(home, 'cli', 'bin');
  const installerBin = join(home, 'bin');
  const nested = join(home, 'cli', 'nested');
  const link = join(home, 'link');
  await put(join(desktopBin, 'akari'), '#!/bin/sh\n', 0o755);
  await put(join(installerBin, 'akari'), '#!/bin/sh\n', 0o755);
  await mkdir(nested);
  await symlink(nested, link);
  options.env.PATH += `:${link}${sep}..${sep}bin`;
  const report = await resolveDoctorReport(options);
  assert.deepEqual(report.path, { cli_shim_dir: desktopBin, on_path: true, entry_exists: true });
});

for (const platform of ['darwin', 'linux', 'win32']) {
  test(`${platform} doctor omits PATH guidance when no known entry point exists`, async (t) => {
    const { options, installRefPath } = await fixture(t, { managed: true });
    const home = options.env.AKARI_HOME;
    const desktopBin = join(home, 'cli', 'bin');
    options.platform = platform;
    options.gpuLauncher = { tier: 3, reason: 'Electron unavailable' };
    await writeFile(installRefPath, 'v1.2.3\n');
    // The old PATH check accepted this directory even though it held no shim.
    await mkdir(desktopBin, { recursive: true });
    options.env.PATH = desktopBin;
    if (platform === 'linux' && process.platform !== 'win32') {
      await put(join(home, 'bin', 'akari'), '', 0o644);
    }

    const report = await resolveDoctorReport(options);
    assert.deepEqual(report.next_steps, []);
    assert.deepEqual(report.path, { cli_shim_dir: desktopBin, on_path: false, entry_exists: false });
  });
}

test('npm .bin/akari runs doctor without advice about unknown entry points', { skip: process.platform === 'win32' }, async (t) => {
  const { root, options, installRefPath } = await fixture(t, { managed: true });
  await writeFile(installRefPath, 'v1.2.3\n');
  const launcher = join(root, 'node_modules', 'akari-video');
  const entry = join(launcher, 'bin', 'akari.mjs');
  const npmBin = join(root, 'node_modules', '.bin');
  const shim = join(npmBin, 'akari');
  await cp(new URL('../src/', import.meta.url), join(launcher, 'src'), { recursive: true });
  await cp(new URL('../../i18n/', import.meta.url), join(launcher, 'vendor', 'packages', 'i18n'), { recursive: true });
  await put(entry, `#!/usr/bin/env node
import { runDoctorCommand } from '../src/doctor-command.mjs';
const { exitCode } = await runDoctorCommand(process.argv.slice(3), {
  platform: 'darwin', cliVersion: '1.2.3', defaultAppResources: [],
  gpuLauncher: { tier: 3, reason: 'Electron unavailable' },
});
process.exitCode = exitCode;
`, 0o755);
  await mkdir(npmBin);
  await symlink(entry, shim);
  await symlink(process.execPath, join(root, 'node'));
  const env = { ...options.env, PATH: `${npmBin}:${root}`, AKARI_LANG: 'en' };
  const { status, stdout, stderr } = spawnSync(shim, ['doctor', '--json'], { env, encoding: 'utf8' });
  assert.equal(status, 0, stdout + stderr);
  const report = JSON.parse(stdout);
  assert.equal(report.cli.entry_path, shim);
  assert.equal(report.verdict, 'ok');
  assert.deepEqual(report.next_steps, []);
  assert.deepEqual(report.path, {
    cli_shim_dir: join(options.env.AKARI_HOME, 'cli', 'bin'), on_path: false, entry_exists: false,
  });
});

for (const pathOrder of [['checkout'], ['checkout', 'desktop'], ['desktop', 'checkout']]) {
  test(`Windows doctor finds checkout akari.cmd (PATH: ${pathOrder.join(', ')})`, async (t) => {
    const { options, packages } = await fixture(t);
    const bins = { checkout: dirname(packages), desktop: join(options.env.AKARI_HOME, 'cli', 'bin') };
    for (const name of pathOrder) await put(join(bins[name], 'akari.cmd'), '@echo off\n', 0o755);
    options.platform = 'win32';
    options.gpuLauncher = { tier: 3, reason: 'Electron unavailable' };
    options.env.PATH = pathOrder.map((name) => bins[name]).join(';');

    const report = await resolveDoctorReport(options);
    assert.equal(report.verdict, 'ok');
    assert.deepEqual(report.next_steps, []);
    assert.deepEqual(report.path, { cli_shim_dir: bins[pathOrder[0]], on_path: true, entry_exists: true });
  });
}

for (const hasDesktopShim of [false, true]) {
  test(`Windows doctor ignores POSIX installer shims (desktop shim: ${hasDesktopShim})`, async (t) => {
    const { options } = await fixture(t);
    options.platform = 'win32';
    options.gpuLauncher = { tier: 3, reason: 'Electron unavailable' };
    const home = options.env.AKARI_HOME;
    const installerBin = join(home, 'bin');
    const desktopBin = join(home, 'cli', 'bin');
    await put(join(installerBin, 'akari'), '#!/bin/sh\n', 0o755);
    if (hasDesktopShim) await put(join(desktopBin, 'akari.cmd'), '@echo off\n', 0o755);
    options.env.PATH = `${installerBin};${desktopBin}`;
    const report = await resolveDoctorReport(options);
    assert.equal(report.path.cli_shim_dir, desktopBin);
    assert.equal(report.path.on_path, hasDesktopShim);
    assert.equal(report.path.entry_exists, hasDesktopShim);
  });
}

test('B1: Linux distinguishes unloadable render-cut runners from missing Electron', async (t) => {
  const { options, packages } = await fixture(t);
  await rm(join(packages, 'osr-export', 'src', 'runner.mjs'));
  const report = await resolveDoctorReport(options);
  assert.equal(report.verdict, 'broken');
  assert.equal(report.export.launcher_tier, 3);
  assert.deepEqual(report.export.blockers, ['export-runner-unavailable']);
  assert.match(report.next_steps.join('\n'), /export runner.*install\.sh/u);
});

for (const location of ['shared ancestor', 'linked render-cut entry', 'linked OSR runner', 'linked CLI GPU runner']) {
  test(`Linux never loads an export runner outside the selected trusted distribution: ${location}`, {
    skip: process.platform === 'win32',
  }, async (t) => {
    const cliGpu = location === 'linked CLI GPU runner';
    const { options, root, packages, renderCut } = await fixture(t, { managed: !cliGpu });
    const outsidePackages = join(root, location === 'linked render-cut entry' ? 'external' : 'shared', 'packages');
    if (location === 'shared ancestor') {
      options.launcherDirectory = join(root, 'shared', 'private', 'checkout', 'packages', 'akari-launcher', 'src');
    }
    delete options.resolveGpuLauncher;
    const { resolveDoctorReport } = await loadFixtureDoctor(options.launcherDirectory);
    const runnerRelative = join(cliGpu ? 'gpu-export' : 'osr-export', 'src', 'runner.mjs');
    const outsideRunner = join(outsidePackages, runnerRelative);
    const linkedRunner = cliGpu || location === 'linked OSR runner';
    if (linkedRunner) {
      await rm(join(packages, runnerRelative));
      await symlink(outsideRunner, join(packages, runnerRelative));
    } else if (location === 'shared ancestor') {
      await cp(packages, outsidePackages, { recursive: true });
    } else {
      await mkdir(dirname(outsidePackages), { recursive: true });
      await rename(packages, outsidePackages);
      await mkdir(dirname(renderCut), { recursive: true });
      await symlink(join(outsidePackages, 'render-cut', 'bin', 'render-cut.mjs'), renderCut);
    }
    const marker = join(root, 'runner-loaded');
    const original = linkedRunner ? '' : await readFile(outsideRunner, 'utf8');
    await put(outsideRunner, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(marker)}, '');
${original}`);
    const report = await resolveDoctorReport(options);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    assert.equal(report.render_cut.origin, cliGpu || location === 'shared ancestor' ? 'monorepo' : 'managed-app');
    assert.deepEqual(report.gpu_export, {
      available: false, launcher_tier: null, reason: 'Export runner could not be loaded from the selected distribution',
    });
    assert.equal(report.verdict, 'broken');
    assert.equal(report.export.available, false);
    assert.ok(report.export.blockers.includes('export-runner-unavailable'));
  });
}

for (const managed of [false, true]) {
  test(`Linux never loads Electron from an ancestor of the ${managed ? 'managed app' : 'CLI checkout'}`, async (t) => {
    const { options, root, packages } = await fixture(t, { managed });
    await rm(join(dirname(packages), 'node_modules', 'electron'), { recursive: true });
    const marker = join(root, 'electron-loaded');
    await put(join(root, 'node_modules', 'electron', 'index.js'), `
require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');
module.exports = null;
`);
    delete options.resolveGpuLauncher;
    const { resolveDoctorReport } = await loadFixtureDoctor(options.launcherDirectory);
    const report = await resolveDoctorReport(options);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    assert.equal(report.gpu_export.launcher_tier, managed ? null : 3);
    assert.equal(report.verdict, 'broken');
    assert.deepEqual(report.export.blockers, ['electron-unavailable']);
  });
}

test('Linux omits the Electron run-as-Node command when it rejects the render-cut distribution', async (t) => {
  const { options, root, renderCut } = await fixture(t);
  await rm(renderCut);
  const rejectedEntry = join(root, 'packages', 'render-cut', 'bin', 'render-cut.mjs');
  await put(rejectedEntry);
  const lines = [];
  const { report } = await runDoctorCommand([], {
    ...options, versions: { node: '22.0.0', electron: '39.8.7' },
    log: (line) => lines.push(line),
  });
  assert.equal(report.render_cut.path, rejectedEntry);
  assert.deepEqual(report.export.blockers, ['export-runner-unavailable']);
  assert.doesNotMatch(lines[0], /Export when Node is not on PATH/u);
});

test('Linux quotes POSIX shell metacharacters in the Electron run-as-Node command', async (t) => {
  const { options } = await fixture(t);
  const report = await resolveDoctorReport({
    ...options, versions: { node: '22.0.0', electron: '39.8.7' }, execPath: '/opt/$app/akari',
  });
  report.render_cut.path = '/opt/`assets`/render-cut.mjs';
  const lines = [];
  await runDoctorCommand([], { report, log: (line) => lines.push(line) });
  assert.ok(lines[0].includes('ELECTRON_RUN_AS_NODE=1 "/opt/\\$app/akari" "/opt/\\`assets\\`/render-cut.mjs"'));
});

test('Linux accepts the real distribution at an explicitly set app resources path', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { options, root, packages, electron } = await fixture(t);
  const resources = join(root, 'resources');
  await symlink(dirname(packages), resources, 'dir');
  options.launcherDirectory = join(root, 'npm-cli', 'packages', 'akari-launcher', 'src');
  await mkdir(options.launcherDirectory, { recursive: true });
  options.env.AKARI_APP_RESOURCES = resources;
  const report = await resolveDoctorReport(options);
  assert.equal(report.render_cut.origin, 'app-bundle');
  assert.equal(report.export.available, true);
  assert.equal(report.export.electron.path, electron);
});

test('Linux blocks export when only the required GPU runner is missing', async (t) => {
  const { options, packages, electron } = await fixture(t);
  const osrRunner = await import(pathToFileURL(join(packages, 'osr-export', 'src', 'runner.mjs')).href);
  await rm(join(packages, 'gpu-export', 'src', 'runner.mjs'));
  const osr = await osrRunner.resolveElectronLauncher(options);
  assert.equal(osr.executable, electron);
  const report = await resolveDoctorReport(options);
  assert.equal(report.verdict, 'broken');
  assert.equal(report.export.available, false);
  assert.deepEqual(report.export.blockers, ['export-runner-unavailable']);
});

test('B2: Linux resolves the OSR-only desktop runtime when GPU and npm Electron are unavailable', async (t) => {
  const { options, root, electron } = await fixture(t);
  const desktop = join(root, '.local', 'bin', 'akari-video');
  await put(desktop, '', 0o755);
  await put(join(dirname(desktop), 'resources', 'packages', 'osr-export', 'src', 'electron-main.mjs'));
  await rm(electron);
  options.env.AKARI_EXPORT_ALLOW_DESKTOP = '1';
  const checked = [];
  options.linuxProbes.spawnSync = (_command, args) => {
    checked.push(...args);
    return { status: 0, stdout: '' };
  };
  const report = await resolveDoctorReport(options);
  assert.equal(report.gpu_export.launcher_tier, 3);
  assert.deepEqual(report.export, {
    available: true, launcher_tier: 1, electron: { path: desktop, version: null }, blockers: [],
  });
  assert.deepEqual(checked, [desktop]);
  assert.equal(report.verdict, 'ok');
  assert.match(report.next_steps.join('\n'), /--engine osr/u);
});

test('B2: Linux selects the OSR executable when the separate GPU executable lacks libraries', async (t) => {
  const { options, root, electron } = await fixture(t);
  const desktop = join(root, '.local', 'bin', 'akari-video');
  await put(desktop, '', 0o755);
  await put(join(dirname(desktop), 'resources', 'packages', 'osr-export', 'src', 'electron-main.mjs'));
  options.env.AKARI_EXPORT_ALLOW_DESKTOP = '1';
  const checked = [];
  options.linuxProbes.spawnSync = (_command, [executable]) => {
    checked.push(executable);
    return { status: 0, stdout: executable === electron ? 'libgpu.so => not found\n' : '' };
  };
  const report = await resolveDoctorReport(options);
  assert.equal(report.gpu_export.launcher_tier, 2);
  assert.deepEqual(report.export, {
    available: true, launcher_tier: 1, electron: { path: desktop, version: null }, blockers: [],
  });
  assert.deepEqual(checked, [electron, desktop]);
  assert.deepEqual(report.linux.electron_libs, { checked: true, missing: [] });
  assert.equal(report.verdict, 'ok');
  assert.match(report.next_steps.join('\n'), /--engine osr/u);
});

test('B3: Linux rejects Electron without execute permission and an Electron path that is a directory', { skip: process.platform === 'win32' }, async (t) => {
  const { options, electron } = await fixture(t);
  options.linuxProbes.findExecutable = () => null;
  options.linuxProbes.spawnSync = () => assert.fail('ldd must not inspect an unusable executable');
  await chmod(electron, 0o644);
  for (const kind of ['file', 'directory']) {
    if (kind === 'directory') {
      await rm(electron);
      await mkdir(electron);
    }
    const report = await resolveDoctorReport(options);
    assert.equal(report.gpu_export.available, true);
    assert.equal(report.verdict, 'broken');
    assert.deepEqual(report.export, {
      available: false, launcher_tier: 3, electron: { path: electron, version: '39.8.7' },
      blockers: ['electron-not-executable'],
    });
    assert.match(report.next_steps.join('\n'), /regular executable file/u);
  }
});

test('Linux honors a missing explicit ffmpeg even when the default ffmpeg is on PATH', async (t) => {
  const { options, root } = await fixture(t);
  await put(join(root, 'ffmpeg'), '#!/bin/sh\nexit 0\n', 0o755);
  await put(join(root, 'ffprobe'), '#!/bin/sh\nexit 0\n', 0o755);
  options.env.AKARI_FFMPEG_BIN = join(root, 'missing', 'ffmpeg');
  options.env.AKARI_FFPROBE_BIN = join(root, 'ffprobe');
  assert.throws(() => resolveFfmpeg({ env: options.env }), /AKARI_FFMPEG_BIN/u);
  options.loadMediaBin = async () => ({ resolveFfmpeg, resolveFfprobe });
  const report = await resolveDoctorReport(options);
  assert.equal(report.verdict, 'broken');
  assert.equal(report.export.available, false);
  assert.deepEqual(report.export.blockers, ['ffmpeg-override-missing']);
  assert.match(report.next_steps.join('\n'), /Correct or unset AKARI_FFMPEG_BIN/u);
});

test('Linux uses the render-cut media overrides before the media-bin overrides', async (t) => {
  const { options, root } = await fixture(t);
  const ffmpeg = join(root, 'preferred-ffmpeg');
  const ffprobe = join(root, 'preferred-ffprobe');
  await put(ffmpeg, '', 0o755);
  await put(ffprobe, '', 0o755);
  options.loadMediaBin = async () => ({ resolveFfmpeg, resolveFfprobe });
  Object.assign(options.env, {
    FFMPEG: 'preferred-ffmpeg', FFPROBE: ffprobe,
    AKARI_FFMPEG_BIN: join(root, 'missing-ffmpeg'), FFMPEG_PATH: join(root, 'legacy-ffmpeg'),
    AKARI_FFPROBE_BIN: join(root, 'ffprobe'),
  });
  const report = await resolveDoctorReport(options);
  assert.deepEqual(report.ffmpeg, { path: ffmpeg, origin: 'path' });
  assert.deepEqual(report.ffprobe, { path: ffprobe, origin: 'path' });
  assert.equal(report.export.available, true);
  assert.doesNotMatch(report.next_steps.join('\n'), /--engine osr/u);

  options.env.FFPROBE = join(root, 'missing-ffprobe');
  const unavailable = await resolveDoctorReport(options);
  assert.deepEqual(unavailable.export.blockers, ['ffprobe-override-missing']);
  assert.match(unavailable.next_steps.join('\n'), /Correct or unset FFPROBE/u);

  options.env.FFPROBE = '';
  const empty = await resolveDoctorReport(options);
  assert.deepEqual(empty.export.blockers, ['ffprobe-override-missing']);
  assert.match(empty.next_steps.join('\n'), /Correct or unset FFPROBE/u);
});

test('Linux rejects directories and non-executable files for explicit or default media tools', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { options, root } = await fixture(t);
  const regularFile = join(root, 'not-executable');
  await put(regularFile, '', 0o644);
  for (const [variable, value] of [
    ['FFMPEG', ''], ['FFMPEG', root], ['AKARI_FFMPEG_BIN', regularFile], ['FFMPEG_PATH', root],
  ]) {
    const report = await resolveDoctorReport({ ...options, env: { ...options.env, [variable]: value } });
    assert.equal(report.verdict, 'broken');
    assert.deepEqual(report.export.blockers, ['ffmpeg-override-missing']);
    assert.ok(report.next_steps.some((step) => step.includes(`Correct or unset ${variable}.`)));
  }
  const report = await resolveDoctorReport({
    ...options,
    loadMediaBin: async () => ({ resolveFfmpeg: () => root, resolveFfprobe: () => regularFile }),
  });
  assert.equal(report.verdict, 'broken');
  assert.deepEqual(report.export.blockers, ['ffmpeg-missing', 'ffprobe-missing']);
});

test('Linux PATH lookup skips directories named like media tools or xvfb-run', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { options, root } = await fixture(t);
  const first = join(root, 'first');
  await mkdir(join(first, 'ffmpeg'), { recursive: true });
  await mkdir(join(first, 'xvfb-run'), { recursive: true });
  options.env.PATH = [first, root].join(':');
  delete options.linuxProbes.findExecutable;
  options.linuxProbes.spawnSync = () => ({ status: 0, stdout: '' });
  options.loadMediaBin = async () => { throw new Error('fixture unavailable'); };
  const report = await resolveDoctorReport(options);
  assert.equal(report.ffmpeg.path, join(root, 'ffmpeg'));
  assert.equal(report.linux.display.xvfb_run, false);
  await put(join(root, 'xvfb-run'), '', 0o755);
  assert.equal((await resolveDoctorReport(options)).linux.display.xvfb_run, true);
});

test('Linux PATH lookup follows symlinks before walking up to the parent directory', {
  skip: process.platform === 'win32',
}, async (t) => {
  const { options, root } = await fixture(t);
  const tools = join(root, 'tools', 'links');
  const target = join(root, 'versions', 'releases', 'active');
  const link = join(tools, 'current');
  await mkdir(target, { recursive: true });
  await mkdir(tools, { recursive: true });
  await symlink(target, link, 'dir');
  const executable = join(dirname(target), 'bin', 'ffprobe');
  await put(executable, '#!/bin/sh\nexit 0\n', 0o755);
  await put(join(root, 'bin', 'ffprobe'), '#!/bin/sh\nexit 0\n', 0o755);
  options.env.FFPROBE = 'ffprobe';
  options.env.AKARI_FFPROBE_BIN = join(root, 'ffprobe');

  for (const [parents, available] of [['..', true], ['../..', false]]) {
    options.env.PATH = `${link}/${parents}/bin`;
    const child = spawnSync(options.env.FFPROBE, ['-version'], { env: options.env });
    if (available) assert.equal(child.status, 0);
    else assert.equal(child.error?.code, 'ENOENT');
    const report = await resolveDoctorReport(options);
    assert.equal(report.export.available, child.status === 0);
    assert.deepEqual(report.ffprobe, available
      ? { path: executable, origin: 'path' }
      : { path: null, origin: 'none', override: 'FFPROBE' });
  }
});

test('Linux display, effective UID and filesystem diagnostics are informational', async (t) => {
  const { options, root, electron } = await fixture(t);
  await put(join(root, 'xvfb-run'), '', 0o755);
  options.env.DISPLAY = '';
  options.env.WAYLAND_DISPLAY = 'wayland-0';
  options.linuxProbes.euid = 0;
  options.linuxProbes.findExecutable = (name, pathEnv, platform) => {
    assert.equal(pathEnv, name === 'ldd' ? '/usr/bin:/bin' : root);
    assert.equal(platform, 'linux');
    return join(root, name);
  };
  options.linuxProbes.statfs = (path) => ({ bsize: 4096, bavail: path === root ? 0 : 8 });
  options.linuxProbes.access = (_path, mode) => {
    if (mode & constants.W_OK) throw Object.assign(new Error(), { code: 'EROFS' });
  };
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
    env: { ...options.env, AKARI_HOME: uncreatedHome, AKARI_OSR_ELECTRON: electron },
    execPath: electron,
    versions: { node: '22.0.0', electron: '39.8.7' },
    linuxProbes: { ...options.linuxProbes, access: (path, mode) => assert.equal(path, mode === constants.X_OK ? electron : root) },
  });
  assert.deepEqual(desktop.export, {
    available: true, launcher_tier: 1, electron: { path: electron, version: '39.8.7' }, blockers: [],
  });
  assert.deepEqual(desktop.linux.akari_home, { path: uncreatedHome, available_bytes: 0, writable: true });
});

test('Linux names missing Electron libraries while preserving the GPU launcher result', async (t) => {
  const { options, root, electron } = await fixture(t);
  options.env.LD_PRELOAD = '/fixture/preload.so';
  options.env.BASH_ENV = '/fixture/bash-env';
  options.linuxProbes.spawnSync = (command, args, spawnOptions) => {
    assert.equal(command, join(root, 'ldd'));
    assert.deepEqual(args, [electron]);
    assert.deepEqual(spawnOptions.env, { PATH: '/usr/bin:/bin', LC_ALL: 'C' });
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
  for (const [language, message] of [
    ['en', /Missing libraries.*system library search/u], ['ja', /不足しているライブラリ.*システム標準のライブラリ検索/u],
  ]) {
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
    options.linuxProbes.findExecutable = (name) => result && name === 'ldd' ? join(root, 'ldd') : null;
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
    assert.deepEqual(report.linux.display, { display: false, wayland_display: false, xvfb_run: false });
    assert.equal(report.export.available, true);
    assert.equal(report.verdict, 'ok');
    const lines = [];
    await runDoctorCommand([], { report, log: (line) => lines.push(line) });
    assert.match(lines[0], /electron_libs\s+unknown\s+ldd (not found in \/usr\/bin or \/bin|failed to check shared libraries|timed out)/u);
  }
});

test('B4: Linux diagnoses a stored non-release install ref without the installation environment', async (t) => {
  const { options, installRefPath } = await fixture(t);
  for (const [ref, explicitRef, expected] of [
    ['feature/preview', undefined, 'non-release'],
    ['release_test/V2.0-beta', 'another-branch', 'non-release'],
    ['main', undefined, 'non-release'],
    ['a'.repeat(200), undefined, 'non-release'],
    ['', undefined, 'invalid'],
    ['feature/preview\nmain', undefined, 'invalid'],
    ['feature/preview\n', undefined, 'invalid'],
    [' leading-space', undefined, 'invalid'],
    ['bad ref', 'bad ref', 'invalid'],
    ['-main', '-main', 'invalid'],
    ['feature/../preview', 'feature/../preview', 'invalid'],
    ['feature@example', 'feature@example', 'invalid'],
    ['a'.repeat(201), 'a'.repeat(201), 'invalid'],
    ['v1.2.3', undefined, 'valid'],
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
  await writeFile(installRefPath, 'feature/preview\r\n');
  assert.equal((await resolveDoctorReport(options)).app_managed.ref, 'feature/preview');
  await writeFile(installRefPath, '\nv1.2.3\n');
  const report = await resolveDoctorReport(options);
  assert.equal(report.app_managed.status, 'invalid');
  const versionInfo = resolveInstalledVersionInfo({ env: options.env, cliVersion: '1.0.0' });
  assert.equal(versionInfo.currentVersion, '1.2.3');
  assert.match(describeInstalledVersions(versionInfo, report).join('\n'), /damaged/u);
});

// Byte-for-byte snapshots for non-Linux reports with no installed shim, using POSIX fixture paths.
for (const [platform, jsonHash] of [
  ['darwin', '3b86523da95a33532e04be2a5147e82767b06808e5cab911d70a9cf181d6f7ed'],
  ['win32', '0d38e8177109d9b69c44bc73503a8b9b822623b550bf2b48974b62144cfd8fa8'],
]) {
  test(`${platform} doctor JSON and text match the snapshots without a CLI shim`, { skip: process.platform === 'win32' }, async () => {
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
      [[], 'ea83ca1646bd64d8530d6dc333f0ef14e92f6757585d55565279271c5109b4af'],
    ]) {
      const result = await runDoctorCommand(args, {
        ...options, log: (output) => assert.equal(createHash('sha256').update(output).digest('hex'), hash),
      });
      assert.equal(result.exitCode, 0);
    }
  });
}
