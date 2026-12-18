import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync, statfsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { findExecutable } from './path-lookup.mjs';
import { loadMediaBinModule } from './media-bin-loader.mjs';
import { readInstalledAppVersionInfo, readOwnVersion, resolveAkariHome } from './update-check.mjs';
import { resolveLauncherAssets } from './repo-assets.mjs';
import { cliText } from './i18n.mjs';

const creatorRootModulePath = resolveLauncherAssets().creatorRootModulePath;
const creatorCredentials = creatorRootModulePath ? await import(pathToFileURL(creatorRootModulePath).href) : null;

const THIS_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const ANCESTOR_SEARCH_MAX_DEPTH = 10;
const LDD_TIMEOUT_MS = 2000;
const LINUX_SYSTEM_PATH = '/usr/bin:/bin';

/**
 * `packages/<pkg>/bin/<entry>` の候補を列挙する純粋関数。
 * Electron 側と同じ resourcesPath →祖先 packages → dirname 隣接の順序意味論を持つ。
 */
export function packagedCliCandidates(packageName, entryName, dirnameValue, resourcesPath) {
  const relativePath = join('packages', packageName, 'bin', entryName);
  const candidates = [];
  if (resourcesPath) candidates.push(resolve(resourcesPath, relativePath));
  for (const ancestor of ancestorDirectories(dirnameValue)) {
    candidates.push(resolve(ancestor, relativePath));
  }
  candidates.push(resolve(dirnameValue, '..', packageName, 'bin', entryName));
  return [...new Set(candidates)];
}

function ancestorDirectories(startDirectory) {
  const directories = [];
  let current = resolve(startDirectory);
  for (let depth = 0; depth < ANCESTOR_SEARCH_MAX_DEPTH; depth += 1) {
    directories.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return directories;
}

function firstExisting(candidates, exists = existsSync) {
  return candidates.find((candidate) => exists(candidate)) ?? null;
}

function isWithin(candidate, root) {
  if (!root) return false;
  const relative = path.relative(resolve(root), resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function resolveAppBundle(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const exists = options.exists ?? existsSync;
  const resourceCandidates = [];
  if (env.AKARI_APP_RESOURCES) resourceCandidates.push(resolve(env.AKARI_APP_RESOURCES));
  const fromExecutable = resourcesFromExecutable(execPath, platform);
  if (fromExecutable) resourceCandidates.push(fromExecutable);
  resourceCandidates.push(...(options.defaultAppResources ?? defaultAppResources(platform, env)));

  const resourcePath = firstExisting([...new Set(resourceCandidates)], exists);
  if (!resourcePath) return { found: false, path: null, version: null };
  let version = null;
  try {
    const manifest = JSON.parse(readFileSync(join(resourcePath, 'packages', 'akari-launcher', 'package.json'), 'utf8'));
    if (typeof manifest.version === 'string') version = manifest.version;
  } catch {
    // Resources は実在するが launcher manifest が無い／壊れている。found と version を分けて返す。
  }
  return { found: true, path: resourcePath, version };
}

function resourcesFromExecutable(execPath, platform) {
  if (platform === 'darwin') {
    const normalized = resolve(execPath);
    const marker = '.app/Contents/';
    const index = normalized.indexOf(marker);
    return index >= 0 ? join(normalized.slice(0, index + '.app/Contents'.length), 'Resources') : null;
  }
  if (platform === 'win32') return join(dirname(execPath), 'resources');
  return null;
}

function defaultAppResources(platform, env) {
  if (platform === 'darwin') return ['/Applications/AKARI Video.app/Contents/Resources'];
  if (platform === 'win32' && env.LOCALAPPDATA) {
    // electron-builder NSIS per-user 既定 = sanitize-filename(`apps/shell/package.json` の `name`)。
    return [
      join(env.LOCALAPPDATA, 'Programs', '@akari-videoshell', 'resources'),
      join(env.LOCALAPPDATA, 'Programs', 'AKARI Video', 'resources'),
    ];
  }
  return [];
}

export function resolveRuntimePaths(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const launcherDirectory = options.launcherDirectory ?? THIS_DIRECTORY;
  const exists = options.exists ?? existsSync;
  const installInfo = options.installInfo ?? readInstalledAppVersionInfo(env, { includeNonReleaseRef: platform === 'linux' });
  const nonReleaseRef = platform === 'linux' ? installInfo.nonReleaseRef : undefined;
  const managedRoot = dirname(installInfo.path);
  const appBundle = options.appBundle ?? resolveAppBundle({ ...options, env, exists });
  const resolveCli = (packageName, entryName) => {
    const monorepoCandidates = packagedCliCandidates(packageName, entryName, launcherDirectory)
      .filter((candidate) => !isWithin(candidate, managedRoot) && !isWithin(candidate, appBundle.path));
    const monorepo = firstExisting(monorepoCandidates, exists);
    if (monorepo) return { path: monorepo, origin: 'monorepo' };
    const managed = firstExisting([join(managedRoot, 'packages', packageName, 'bin', entryName)], exists);
    if (managed) return { path: managed, origin: 'managed-app' };
    const bundled = appBundle.path
      ? firstExisting([join(appBundle.path, 'packages', packageName, 'bin', entryName)], exists)
      : null;
    return bundled ? { path: bundled, origin: 'app-bundle' } : { path: null, origin: 'none' };
  };

  return {
    app_managed: {
      status: nonReleaseRef ? 'non-release' : installInfo.status,
      version: installInfo.version,
      path: managedRoot,
      ...(nonReleaseRef ? { ref: nonReleaseRef } : {}),
    },
    app_bundle: appBundle,
    render_cut: resolveCli('render-cut', 'render-cut.mjs'),
    edit_lint: resolveCli('edit-lint', 'edit-lint.mjs'),
  };
}

export function describeNodeRuntime(options = {}) {
  const execPath = options.execPath ?? process.execPath;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const versions = options.versions ?? process.versions;
  const runtime = versions.electron ? 'electron' : 'node';
  const quotedExecPath = `"${execPath}"`;
  const cmd = runtime === 'electron'
    ? `set "ELECTRON_RUN_AS_NODE=1" && ${quotedExecPath} <script>`
    : `${quotedExecPath} <script>`;
  const sh = runtime === 'electron'
    ? `ELECTRON_RUN_AS_NODE=1 ${quotedExecPath} <script>`
    : `${quotedExecPath} <script>`;
  return {
    exec_path: execPath,
    electron_run_as_node: env.ELECTRON_RUN_AS_NODE === '1',
    version: options.nodeVersion ?? versions.node,
    runtime,
    electron_version: versions.electron ?? null,
    run_as_node_supported: runtime === 'electron',
    required_env: runtime === 'electron' ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    invocation: {
      shell: platform === 'win32' ? 'cmd' : 'sh',
      example: platform === 'win32' ? cmd : sh,
      cmd,
      sh,
    },
  };
}

export async function resolveDoctorReport(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const pathEnv = Object.hasOwn(env, 'PATH') ? (env.PATH ?? '') : (process.env.PATH ?? '');
  const pathExt = env.PATHEXT ?? process.env.PATHEXT;
  const runtime = resolveRuntimePaths(options);
  const mediaBin = await resolveMediaTools({ ...options, env, platform, pathEnv, pathExt });
  const gpuExport = await resolveGpuExportAvailability({ ...options, env, platform });
  const falKey = resolveFalKeySource({ env, homeDirectory: options.homeDirectory });
  const akariHome = resolveAkariHome(env);
  const report = {
    cli: {
      version: options.cliVersion ?? readOwnVersion(),
      entry_path: options.entryPath ?? process.argv[1] ?? null,
      node: describeNodeRuntime({
        execPath, platform, env,
        versions: options.versions ?? process.versions,
        nodeVersion: options.nodeVersion,
      }),
    },
    ...runtime,
    ffmpeg: mediaBin.ffmpeg,
    ffprobe: mediaBin.ffprobe,
    gpu_export: gpuExport,
    fal_key: falKey,
    path: describeCliPath(akariHome, pathEnv, platform, options.launcherDirectory ?? THIS_DIRECTORY),
  };
  let exportLauncher;
  if (platform === 'linux') {
    exportLauncher = await resolveLinuxExportLauncher(runtime.render_cut.path, { ...options, env, platform });
    report.linux = resolveLinuxDiagnostics({
      env, platform, pathEnv, electronLibraries: exportLauncher.libraries, akariHome,
    }, options.linuxProbes);
    report.export = describeExport(report, exportLauncher);
  }
  const invokedShim = invokedInstallerShim(report.path, akariHome, platform, env);
  report.verdict = determineDoctorVerdict(report, invokedShim !== null);
  report.next_steps = doctorNextSteps(report, exportLauncher, invokedShim);
  return report;
}

function resolveFalKeySource({ env, homeDirectory }) {
  const credentialEnv = homeDirectory ? { ...env, HOME: homeDirectory, USERPROFILE: homeDirectory } : env;
  const credentialsPath = creatorCredentials?.credentialsPaths(credentialEnv).primary
    ?? join(resolveAkariHome(credentialEnv), 'credentials.env');
  let state;
  try { state = creatorCredentials?.readCredentials(credentialEnv); }
  catch { state = { values: new Map(), primaryExists: false, legacyExists: false }; }
  state ??= { values: new Map(), primaryExists: false, legacyExists: false };
  const location = state.primaryExists && state.legacyExists ? '両方' : state.primaryExists ? '新' : state.legacyExists ? '旧' : 'なし';
  if (typeof env.FAL_KEY === 'string' && env.FAL_KEY.trim().length > 0) {
    return { source: 'env', credentials_path: credentialsPath, location };
  }
  if (state.values.get('FAL_KEY')?.trim()) return { source: 'credentials.env', credentials_path: credentialsPath, location };
  return { source: 'missing', credentials_path: credentialsPath, location };
}

export async function resolveGpuExportAvailability(options = {}) {
  const platform = options.platform ?? process.platform;
  try {
    const launcher = options.gpuLauncher ?? await resolveCliGpuLauncher(options.resolveGpuLauncher, {
      env: options.env ?? process.env,
      platform,
      homeDirectory: options.homeDirectory,
    });
    const available = launcher?.tier === 1 || launcher?.tier === 2;
    return {
      available,
      reason: available ? `${launcher.kind} launcher tier ${launcher.tier}` : launcher?.reason ?? 'Electron launcher unavailable',
      launcher_tier: launcher?.tier ?? null,
    };
  } catch (error) {
    return { available: false, reason: String(error?.message ?? error), launcher_tier: null };
  }
}

async function resolveCliGpuLauncher(resolver, options) {
  if (resolver) return resolver(options);
  if (options.platform === 'linux') {
    const distribution = launcherCheckout(THIS_DIRECTORY);
    const { gpu, osr } = trustedRunnerPaths(distribution);
    const { resolveGpuLauncher } = await import(pathToFileURL(gpu).href);
    return resolveGpuLauncher({ ...options, resolveElectron: () => resolveDistributionElectron(osr, distribution) });
  }
  const { resolveGpuLauncher } = await import('../../gpu-export/src/runner.mjs');
  return resolveGpuLauncher(options);
}

function realPathOrNull(location) {
  if (!location) return null;
  try {
    return realpathSync(location);
  } catch {
    return null;
  }
}

function launcherCheckout(launcherDirectory) {
  const directory = realPathOrNull(launcherDirectory);
  if (!directory) return null;
  const root = resolve(directory, '..', '..', '..');
  return directory === join(root, 'packages', 'akari-launcher', 'src') ? root : null;
}

function trustedRunnerPaths(distribution) {
  const unavailable = () => new Error('Export runner could not be loaded from the selected distribution');
  if (!distribution) throw unavailable();
  const paths = {};
  for (const engine of ['gpu', 'osr']) {
    const runner = realPathOrNull(join(distribution, 'packages', `${engine}-export`, 'src', 'runner.mjs'));
    if (!runner || !isWithin(runner, distribution)) throw unavailable();
    paths[engine] = runner;
  }
  return paths;
}

function resolveDistributionElectron(osrRunner, distribution) {
  // Node's package search can extend beyond the runner's distribution.
  const require = createRequire(osrRunner);
  const entry = realPathOrNull(require.resolve('electron'));
  return entry && isWithin(entry, distribution) ? require(entry) : null;
}

async function resolveLinuxExportLauncher(renderPath, {
  env, platform, homeDirectory, launcherDirectory = THIS_DIRECTORY, linuxProbes = {},
}) {
  if (!renderPath) {
    return { tier: 3, libraries: { checked: false, reason: 'electron-unavailable' } };
  }
  let launchers;
  try {
    // The CLI path search can find entries above the installation. Only load code
    // from a known installation, and check both runner paths before either import.
    const renderEntry = realpathSync(renderPath);
    const distribution = [
      launcherCheckout(launcherDirectory),
      realPathOrNull(join(resolveAkariHome(env), 'app')),
      realPathOrNull(env.AKARI_APP_RESOURCES),
    ].find((root) => root && renderEntry === join(root, 'packages', 'render-cut', 'bin', 'render-cut.mjs'));
    const { gpu, osr } = trustedRunnerPaths(distribution);
    const [gpuRunner, osrRunner] = await Promise.all([
      import(pathToFileURL(gpu).href), import(pathToFileURL(osr).href),
    ]);
    const resolverOptions = {
      env, platform, homeDirectory,
      resolveElectron: () => resolveDistributionElectron(osr, distribution),
    };
    const [gpuLauncher, osrLauncher] = await Promise.all([
      gpuRunner.resolveGpuLauncher(resolverOptions),
      osrRunner.resolveElectronLauncher(resolverOptions),
    ]);
    launchers = [['gpu', gpuLauncher], ['osr', osrLauncher]];
  } catch {
    const blocker = 'export-runner-unavailable';
    return { tier: 3, blocker, libraries: { checked: false, reason: blocker } };
  }

  const { findExecutable: findOnPath = findExecutable, spawnSync: run = spawnSync } = linuxProbes;
  const checked = new Map();
  let withMissingLibraries;
  let notExecutable;
  for (const [engine, launcher] of launchers) {
    if (launcher.tier !== 1 && launcher.tier !== 2) continue;
    const executable = launcher.executable;
    if (!isExecutableFile(executable, linuxProbes)) {
      notExecutable ??= launcher;
      continue;
    }
    if (!checked.has(executable)) {
      const ldd = findOnPath('ldd', LINUX_SYSTEM_PATH, platform);
      checked.set(executable, inspectElectronLibraries(executable, ldd, run));
    }
    const libraries = checked.get(executable);
    const candidate = { tier: launcher.tier, launcher, libraries, engine };
    if (!libraries.missing?.length) return candidate;
    withMissingLibraries ??= { ...candidate, blocker: 'electron-missing-libs' };
  }
  if (withMissingLibraries) return withMissingLibraries;

  const blocker = notExecutable ? 'electron-not-executable' : 'electron-unavailable';
  return { tier: 3, launcher: notExecutable, blocker, libraries: { checked: false, reason: blocker } };
}

function isExecutableFile(executable, { stat = statSync, access = accessSync } = {}) {
  if (!executable) return false;
  try {
    if (!stat(executable).isFile()) return false;
    access(executable, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findLinuxExecutable(command, pathEnv, probes) {
  if (!command) return null;
  for (const directory of pathEnv.split(':')) {
    // Let the filesystem follow symlinks before resolving any '..' in PATH.
    const executable = `${directory || '.'}/${command}`;
    if (!isExecutableFile(executable, probes)) continue;
    if (!directory.split('/').includes('..')) return resolve(executable);
    try {
      return realpathSync.native(executable);
    } catch {
      // The entry may have disappeared since the executable check.
    }
  }
  return null;
}

function readElectronVersion(launcher, node) {
  if (!launcher?.executable) return null;
  if (node.electron_version && resolve(launcher.executable) === resolve(node.exec_path)) return node.electron_version;
  if (launcher.tier !== 2) return null;
  try {
    return readFileSync(join(dirname(launcher.executable), 'version'), 'utf8').trim().replace(/^v/u, '') || null;
  } catch {
    return null;
  }
}

function resolveLinuxDiagnostics({ env, platform, pathEnv, electronLibraries, akariHome }, {
  euid = process.geteuid?.(),
  tmpDirectory = tmpdir(),
  findExecutable: findOnPath,
  stat = statSync,
  statfs = statfsSync,
  access = accessSync,
} = {}) {
  const homeDirectory = existingDirectory(akariHome, stat);
  const xvfbRun = findOnPath
    ? isExecutableFile(findOnPath('xvfb-run', pathEnv, platform), { stat, access })
    : Boolean(findLinuxExecutable('xvfb-run', pathEnv, { stat, access }));
  return {
    display: {
      display: Boolean(env.DISPLAY),
      wayland_display: Boolean(env.WAYLAND_DISPLAY),
      xvfb_run: xvfbRun,
    },
    root: euid === 0,
    electron_libs: electronLibraries,
    tmp: { path: tmpDirectory, available_bytes: availableBytes(tmpDirectory, statfs) },
    akari_home: {
      path: akariHome,
      available_bytes: availableBytes(homeDirectory, statfs),
      writable: isWritableDirectory(homeDirectory, access),
    },
  };
}

function inspectElectronLibraries(electronPath, ldd, run) {
  if (!ldd) return { checked: false, reason: 'ldd-unavailable' };
  const result = run(resolve(ldd), [resolve(electronPath)], {
    env: { PATH: LINUX_SYSTEM_PATH, LC_ALL: 'C' },
    encoding: 'utf8',
    timeout: LDD_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.error?.code === 'ETIMEDOUT') return { checked: false, reason: 'ldd-timeout' };
  if (result.error || result.status !== 0) return { checked: false, reason: 'ldd-failed' };
  const missing = [...result.stdout.matchAll(/^[ \t]*(\S+)[ \t]+=>[ \t]+not found[ \t]*$/gmu)].map((match) => match[1]);
  return { checked: true, missing: [...new Set(missing)] };
}

function existingDirectory(directory, stat) {
  // A fresh install may not have created AKARI_HOME yet. Inspect its containing filesystem.
  let candidate = resolve(directory);
  while (true) {
    try {
      return stat(candidate).isDirectory() ? candidate : null;
    } catch (error) {
      const parent = dirname(candidate);
      if (error.code !== 'ENOENT' || parent === candidate) return null;
      candidate = parent;
    }
  }
}

function availableBytes(directory, statfs) {
  if (!directory) return null;
  try {
    const { bavail, bsize } = statfs(directory);
    return bavail * bsize;
  } catch {
    return null;
  }
}

function isWritableDirectory(directory, access) {
  if (!directory) return false;
  try {
    access(directory, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function describeExport(report, { tier, launcher, blocker }) {
  const blockers = [];
  if (blocker) blockers.push(blocker);
  if (report.render_cut.origin === 'none') blockers.push('render-cut-missing');
  for (const name of ['ffmpeg', 'ffprobe']) {
    if (report[name].origin === 'none') blockers.push(report[name].override ? `${name}-override-missing` : `${name}-missing`);
  }
  return {
    available: blockers.length === 0,
    launcher_tier: tier,
    electron: { path: launcher?.executable ?? null, version: readElectronVersion(launcher, report.cli.node) },
    blockers,
  };
}

async function resolveMediaTools(options) {
  let mediaBin = null;
  try {
    mediaBin = options.loadMediaBin
      ? await options.loadMediaBin()
      : await loadMediaBinModule();
  } catch {
    mediaBin = null;
  }
  return {
    ffmpeg: resolveMediaTool('ffmpeg', mediaBin?.resolveFfmpeg, options),
    ffprobe: resolveMediaTool('ffprobe', mediaBin?.resolveFfprobe, options),
  };
}

function resolveMediaTool(name, resolver, options) {
  if (options.platform === 'linux') {
    return resolveLinuxMediaTool(name, resolver, options.env);
  }
  if (typeof resolver === 'function') {
    try {
      const resolved = resolver({ env: options.env });
      const executable = /[\\/]/u.test(resolved)
        ? resolve(resolved)
        : findExecutable(resolved, options.pathEnv, options.platform, options.pathExt);
      if (executable) return describeMediaExecutable(executable);
    } catch {
      // media-bin は「未発見」を throw する契約。PATH の直接探索へ縮退する。
    }
  }
  const executable = findExecutable(name, options.pathEnv, options.platform, options.pathExt);
  return executable ? { path: executable, origin: 'path' } : { path: null, origin: 'none' };
}

function resolveLinuxMediaTool(name, resolver, env) {
  // render-cut uses FFMPEG / FFPROBE when defined, including an empty value.
  // Otherwise media-bin checks AKARI_*_BIN first and then FFMPEG_PATH for ffmpeg.
  const renderVariable = name.toUpperCase();
  const mediaVariable = `AKARI_${renderVariable}_BIN`;
  const override = env[renderVariable] !== undefined
    ? renderVariable
    : [mediaVariable, ...(name === 'ffmpeg' ? ['FFMPEG_PATH'] : [])].find((variable) => env[variable]);
  let command = override ? env[override] : name;
  if (!override && resolver) {
    try {
      command = resolver({ env });
    } catch {
      // Preserve PATH diagnostics when media-bin cannot resolve the tool.
    }
  }

  const pathSeparator = override === renderVariable ? /\//u : /[\\/]/u;
  const executable = pathSeparator.test(command)
    ? (isExecutableFile(command) ? resolve(command) : null)
    : findLinuxExecutable(command, env.PATH ?? LINUX_SYSTEM_PATH);
  if (executable) return describeMediaExecutable(executable);
  return { path: null, origin: 'none', ...(override ? { override } : {}) };
}

function describeMediaExecutable(executable) {
  const normalized = executable.split(path.sep).join('/');
  return { path: executable, origin: normalized.includes('/media-bin/') ? 'media-bin' : 'path' };
}

function describeCliPath(akariHome, pathEnv, platform, launcherDirectory) {
  const windows = platform === 'win32';
  const desktopBin = join(akariHome, 'cli', 'bin');
  const entryName = windows ? 'akari.cmd' : 'akari';
  const candidates = windows ? [desktopBin] : [join(akariHome, 'bin'), desktopBin];
  const checkout = windows ? launcherCheckout(launcherDirectory) : null;
  if (checkout) candidates.push(checkout);
  const installed = candidates.filter((directory) => isExecutableFile(join(directory, entryName)));
  if (installed.length === 0) return { cli_shim_dir: desktopBin, on_path: false, entry_exists: false };

  const canonicalDirectory = (directory) => {
    try {
      const physical = realpathSync.native(directory);
      return windows ? physical.toLowerCase() : physical;
    } catch {
      return null;
    }
  };
  const installedPaths = installed.map(canonicalDirectory);
  for (const entry of pathEnv.split(windows ? ';' : ':')) {
    if (windows && !entry) continue;
    const directory = entry || '.';
    // Check the literal PATH entry before resolving any '..' segments.
    if (!isExecutableFile(`${directory}${path.sep}${entryName}`)) continue;
    const physical = canonicalDirectory(directory);
    const match = physical && installed[installedPaths.indexOf(physical)];
    if (match) return { cli_shim_dir: match, on_path: true, entry_exists: true };
  }
  return { cli_shim_dir: installed[0], on_path: false, entry_exists: true };
}

function invokedInstallerShim(cliPath, akariHome, platform, env) {
  const installerBin = join(akariHome, 'bin');
  if (platform === 'win32' || !cliPath.entry_exists || cliPath.on_path || cliPath.cli_shim_dir !== installerBin) {
    return null;
  }
  const prefix = `${process.pid}:`;
  const invocation = env.AKARI_INSTALLER_SHIM;
  if (!invocation?.startsWith(prefix)) return null;
  const entry = invocation.slice(prefix.length);
  const directory = realPathOrNull(dirname(entry));
  if (path.basename(entry) !== 'akari' || !directory || directory !== realPathOrNull(installerBin)) return null;
  return join(installerBin, 'akari');
}

export function determineDoctorVerdict(report, invokedFromShim = false) {
  const bothEditingToolsMissing = report.render_cut.origin === 'none' && report.edit_lint.origin === 'none';
  if (bothEditingToolsMissing || report.ffmpeg.origin === 'none' || report.ffprobe.origin === 'none'
    || report.export?.launcher_tier === 3) return 'broken';
  const oneEditingToolMissing = report.render_cut.origin === 'none' || report.edit_lint.origin === 'none';
  const unmanagedPathProblem = report.app_managed.status === 'missing'
    && !report.path.on_path
    && !invokedFromShim
    && report.render_cut.origin !== 'monorepo'
    && report.edit_lint.origin !== 'monorepo';
  if (oneEditingToolMissing || report.app_managed.status === 'invalid' || report.app_managed.status === 'non-release'
    || unmanagedPathProblem || report.export?.available === false) return 'degraded';
  return 'ok';
}

function doctorNextSteps(report, exportLauncher, invokedShim) {
  const steps = [];
  if (report.render_cut.origin === 'none' && report.edit_lint.origin === 'none') {
    steps.push(cliText('cli.doctor.steps.exportMissing'));
  } else {
    if (report.render_cut.origin === 'none') steps.push(cliText('cli.doctor.steps.renderMissing'));
    if (report.edit_lint.origin === 'none') steps.push(cliText('cli.doctor.steps.lintMissing'));
  }
  for (const [tool, missingKey] of [['ffmpeg', 'cli.doctor.steps.ffmpegMissing'], ['ffprobe', 'cli.doctor.steps.ffprobeMissing']]) {
    if (report[tool].origin !== 'none') continue;
    const override = report[tool].override;
    steps.push(override ? cliText('cli.doctor.steps.mediaOverrideInvalid', { variable: override }) : cliText(missingKey));
  }
  const exportBlockers = report.export?.blockers ?? [];
  if (exportBlockers.includes('electron-unavailable')) steps.push(cliText('cli.doctor.steps.electronMissing'));
  if (exportBlockers.includes('export-runner-unavailable')) steps.push(cliText('cli.doctor.steps.exportRunnerUnavailable'));
  if (exportBlockers.includes('electron-not-executable')) steps.push(cliText('cli.doctor.steps.electronNotExecutable'));
  if (report.export?.available && exportLauncher?.engine === 'osr') steps.push(cliText('cli.doctor.steps.useOsr'));
  const missingLibraries = report.linux?.electron_libs.missing;
  if (missingLibraries?.length) {
    steps.push(cliText('cli.doctor.steps.electronMissingLibs', { names: missingLibraries.join(', ') }));
  }
  if (invokedShim) {
    steps.push(cliText('cli.doctor.steps.pathViaShim', { path: invokedShim }));
  } else if (report.path.entry_exists && !report.path.on_path) {
    steps.push(cliText('cli.doctor.steps.pathMissing', { directory: report.path.cli_shim_dir }));
  }
  if (report.fal_key?.source === 'missing') {
    steps.push(cliText('cli.doctor.steps.falMissing'));
  }
  return steps;
}

export function doctorExitCode(verdict) {
  return verdict === 'broken' ? 1 : 0;
}
