import { doctorExitCode, resolveDoctorReport } from './runtime-diagnostics.mjs';
import { cliText, cliLanguage } from './i18n.mjs';

const usage = () => ['usage', 'blank', 'description', 'json'].map((name) => name === 'blank' ? '' : cliText(`cli.doctor.help.${name}`)).join('\n');

const lddReasonKeys = {
  'electron-unavailable': 'cli.doctor.ldd.electronUnavailable',
  'electron-not-executable': 'cli.doctor.ldd.electronNotExecutable',
  'export-runner-unavailable': 'cli.doctor.ldd.exportRunnerUnavailable',
  'ldd-unavailable': 'cli.doctor.ldd.systemLddUnavailable',
  'ldd-timeout': 'cli.doctor.ldd.lddTimeout',
  'ldd-failed': 'cli.doctor.ldd.lddFailed',
};

export async function runDoctorCommand(argv, options = {}) {
  const log = options.log ?? ((line) => process.stdout.write(`${line}\n`));
  const error = options.error ?? ((line) => process.stderr.write(`${line}\n`));
  if (argv.includes('--help') || argv.includes('-h')) {
    log(usage());
    return { exitCode: 0 };
  }
  const unknown = argv.find((argument) => argument !== '--json');
  if (unknown) {
    error(`${cliText('cli.doctor.error.unknownOption', { option: unknown })}\n${usage()}`);
    return { exitCode: 2 };
  }

  const report = options.report ?? await (options.resolveReport ?? resolveDoctorReport)(options);
  if (argv.includes('--json')) log(JSON.stringify(report));
  else log(formatDoctorReport(report));
  return { exitCode: doctorExitCode(report.verdict), report };
}

export function formatDoctorReport(report) {
  const rows = [
    ['cli', 'ok', `v${report.cli.version} — ${report.cli.entry_path}`],
    ['node', report.cli.node?.runtime ?? 'unknown', report.cli.node
      ? `v${report.cli.node.version} — ${report.cli.node.exec_path}${report.cli.node.runtime === 'electron' ? cliText('cli.doctor.detail.electronNode') : ''}`
      : cliText('cli.doctor.detail.noInfo')],
    ['app_managed', report.app_managed.status, report.app_managed.ref
      ? `${cliText('cli.version.installed.nonRelease', { ref: report.app_managed.ref })} — ${report.app_managed.path}`
      : detail(report.app_managed.path, report.app_managed.version)],
    ['app_bundle', report.app_bundle.found ? 'found' : 'missing', detail(report.app_bundle.path, report.app_bundle.version)],
    ['render_cut', report.render_cut.origin, report.render_cut.path ?? cliText('cli.doctor.detail.missing')],
    ['edit_lint', report.edit_lint.origin, report.edit_lint.path ?? cliText('cli.doctor.detail.missing')],
    ['ffmpeg', report.ffmpeg.origin, report.ffmpeg.path ?? cliText('cli.doctor.detail.missing')],
    ['ffprobe', report.ffprobe.origin, report.ffprobe.path ?? cliText('cli.doctor.detail.missing')],
    ['gpu_export', report.gpu_export?.available ? 'ok' : 'unavailable', localizeGpuReason(report.gpu_export?.reason) ?? cliText('cli.doctor.detail.noInfo')],
    ['fal_key', report.fal_key?.source ?? 'missing', report.fal_key?.source === 'env'
      ? cliText('cli.doctor.detail.falEnv')
      : report.fal_key?.source === 'credentials.env'
        ? report.fal_key.credentials_path
        : cliText('cli.doctor.detail.falMissing')],
    [cliText('cli.doctor.detail.keyLocation'), cliText(`cli.doctor.location.${({ 新: 'new', 旧: 'old', 両方: 'both', なし: 'none' })[report.fal_key?.location] ?? 'none'}`), cliText('cli.doctor.detail.keyLocationLegend')],
    ['path', report.path.on_path ? 'ok' : 'missing', report.path.entry_exists === false
      ? cliText('cli.doctor.detail.missing')
      : detail(report.path.cli_shim_dir)],
  ];
  if (report.export) {
    const { available, launcher_tier, electron, blockers } = report.export;
    const launcher = cliText('cli.doctor.detail.launcherTier', { tier: launcher_tier });
    rows.push(['export', cliText(available ? 'cli.doctor.status.available' : 'cli.doctor.status.unavailable'),
      [launcher, detail(electron.path, electron.version), ...blockers].join(' — ')]);
  }
  if (report.linux) rows.push(...linuxRows(report.linux));
  const widths = [
    Math.max(cliText('cli.doctor.table.item').length, ...rows.map((row) => row[0].length)),
    Math.max(cliText('cli.doctor.table.status').length, ...rows.map((row) => row[1].length)),
  ];
  const lines = [
    'AKARI Video doctor',
    '',
    `${cliText('cli.doctor.table.item').padEnd(widths[0])}  ${cliText('cli.doctor.table.status').padEnd(widths[1])}  ${cliText('cli.doctor.table.detail')}`,
    `${'-'.repeat(widths[0])}  ${'-'.repeat(widths[1])}  ${'-'.repeat(20)}`,
    ...rows.map((row) => `${row[0].padEnd(widths[0])}  ${row[1].padEnd(widths[1])}  ${row[2]}`),
    '',
    cliText('cli.doctor.table.verdict', { verdict: report.verdict }),
  ];
  const steps = [...report.next_steps];
  const rejectedRenderCut = report.export?.blockers.includes('export-runner-unavailable');
  if (!rejectedRenderCut && report.cli.node?.runtime === 'electron' && report.cli.node.exec_path && report.render_cut.path) {
    const escape = report.linux ? /["\\$`]/gu : /"/gu;
    const quote = (value) => `"${value.replace(escape, (character) => `\\${character}`)}"`;
    steps.push(cliText('cli.doctor.detail.nodeExport', { node: quote(report.cli.node.exec_path), render: quote(report.render_cut.path) }));
  }
  if (steps.length > 0) {
    lines.push(cliText('cli.doctor.table.nextSteps'));
    lines.push(...steps.map((step) => `  - ${step}`));
  }
  return lines.join('\n');
}

function linuxRows({ display, root, electron_libs: libs, tmp, akari_home: home }) {
  const yesNo = (value) => cliText(value ? 'cli.doctor.status.yes' : 'cli.doctor.status.no');
  const checked = cliText('cli.doctor.status.checked');
  const unknown = cliText('cli.doctor.status.unknown');
  const space = (bytes) => bytes === null ? cliText('cli.doctor.detail.freeUnknown') : cliText('cli.doctor.detail.freeBytes', { bytes });
  const libraries = libs.checked
    ? libs.missing.length
      ? cliText('cli.doctor.detail.missingLibraries', { names: libs.missing.join(', ') })
      : cliText('cli.doctor.detail.librariesResolved')
    : cliText(lddReasonKeys[libs.reason] ?? 'cli.doctor.detail.noInfo');
  return [
    ['display', checked, `DISPLAY ${yesNo(display.display)} / WAYLAND_DISPLAY ${yesNo(display.wayland_display)} / xvfb-run ${yesNo(display.xvfb_run)}`],
    ['root', yesNo(root), cliText('cli.doctor.detail.root')],
    ['electron_libs', libs.checked ? checked : unknown,
      libs.checked ? `${libraries} — ${cliText('cli.doctor.ldd.systemSearch')}` : libraries],
    ['tmp', tmp.available_bytes === null ? unknown : checked, `${tmp.path} — ${space(tmp.available_bytes)}`],
    ['akari_home', cliText(home.writable ? 'cli.doctor.status.writable' : 'cli.doctor.status.notWritable'),
      `${home.path} — ${space(home.available_bytes)}`],
  ];
}

function detail(path, version) {
  const location = path ?? cliText('cli.doctor.detail.missing');
  return version ? `v${version} — ${location}` : location;
}

function localizeGpuReason(reason) {
  if (!reason || cliLanguage() === 'ja') return reason;
  return reason.replace(cliText('cli.doctor.detail.gpuRepoReason', {}, 'ja'), cliText('cli.doctor.detail.gpuRepoReason'));
}
