import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { cliText } from './i18n.mjs';
import { assetsResolverUnavailableError } from './messages.mjs';
import { resolveLauncherAssets } from './repo-assets.mjs';

export const REF_ERROR_GUIDANCE_KEYS = Object.freeze({
  bad_id: 'cli.refs.guidance.badId',
  no_project: 'cli.refs.guidance.noProject',
  conflict: 'cli.refs.guidance.conflict',
  not_connected: 'cli.refs.guidance.notConnected',
  bad_store_url: 'cli.refs.guidance.badStoreUrl',
  unauthorized: 'cli.refs.guidance.unauthorized',
  token_revoked: 'cli.refs.guidance.tokenRevoked',
  lifetime_required: 'cli.refs.guidance.lifetimeRequired',
  ticket_required: 'cli.refs.guidance.ticketRequired',
  not_found: 'cli.refs.guidance.notFound',
  pending: 'cli.refs.guidance.pending',
  rate_limited: 'cli.refs.guidance.rateLimited',
  unsupported: 'cli.refs.guidance.unsupported',
  network: 'cli.refs.guidance.network',
  too_large: 'cli.refs.guidance.tooLarge',
  invalid_response: 'cli.refs.guidance.invalidResponse',
  write_failed: 'cli.refs.guidance.writeFailed',
});

const DEFAULT_LAB_URL = 'https://akari.video/lab';

export function describeRefErrorGuidance(error, { id = '', labUrl = DEFAULT_LAB_URL } = {}) {
  const key = Object.hasOwn(REF_ERROR_GUIDANCE_KEYS, error)
    ? REF_ERROR_GUIDANCE_KEYS[error]
    : REF_ERROR_GUIDANCE_KEYS.network;
  return cliText(key, { id: id ?? '', labUrl: labUrl || DEFAULT_LAB_URL });
}

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return cliText('cli.refs.fetched.durationUnknown');
  }
  const rounded = Math.round(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = String(rounded % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function printUsage(output) {
  for (const name of ['usage', 'fetch', 'project', 'force', 'json', 'help']) {
    output(cliText(`cli.refs.help.${name}`));
  }
}

function parseRefsArgs(args) {
  if (args.length === 0) {
    return { ok: false };
  }
  if (args[0] !== 'fetch') {
    return { ok: false };
  }
  const rest = args.slice(1);
  if (rest.length === 0 || rest[0].startsWith('-')) {
    return { ok: false };
  }
  const id = rest[0];
  let project = null;
  let force = false;
  let asJson = false;
  const seen = new Set();

  for (let i = 1; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('-')) {
      return { ok: false };
    }
    if (arg !== '--project' && arg !== '--force' && arg !== '--json') {
      return { ok: false };
    }
    if (seen.has(arg)) {
      return { ok: false };
    }
    seen.add(arg);
    if (arg === '--project') {
      const value = rest[++i];
      if (!value || value.startsWith('-')) {
        return { ok: false };
      }
      project = value;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--json') {
      asJson = true;
    }
  }

  return { ok: true, id, project, force, asJson };
}

export async function runRefsCommand(args, options = {}) {
  const log = options.log ?? ((line) => console.log(line));
  const logError = options.logError ?? ((line) => console.error(line));
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  if (args.includes('--help') || args.includes('-h')) {
    printUsage(log);
    return { exitCode: 0 };
  }

  const parsed = parseRefsArgs(args);
  if (!parsed.ok) {
    printUsage(logError);
    return { exitCode: 2 };
  }

  let loadRefsModule = options.loadRefsModule;
  if (!loadRefsModule) {
    const assets = options.assets ?? resolveLauncherAssets();
    const cliPath = assets?.assetResolverCliPath;
    if (!cliPath) {
      logError(assetsResolverUnavailableError());
      return { exitCode: 1 };
    }
    const refsModulePath = resolve(dirname(cliPath), '../src/refs-playbook.mjs');
    if (!existsSync(refsModulePath)) {
      logError(assetsResolverUnavailableError());
      return { exitCode: 1 };
    }
    loadRefsModule = () => import(pathToFileURL(refsModulePath).href);
  }

  let refsModule;
  try {
    refsModule = await loadRefsModule();
  } catch {
    logError(assetsResolverUnavailableError());
    return { exitCode: 1 };
  }
  if (typeof refsModule?.fetchRefPlaybook !== 'function') {
    logError(assetsResolverUnavailableError());
    return { exitCode: 1 };
  }

  const projectDir = parsed.project ? resolve(cwd, parsed.project) : cwd;
  const result = await refsModule.fetchRefPlaybook({
    id: parsed.id,
    projectDir,
    force: parsed.force,
    env,
  });

  if (result.ok) {
    if (parsed.asJson) {
      log(JSON.stringify(result));
      return { exitCode: 0 };
    }
    if (result.status === 'already') {
      log(cliText('cli.refs.already.saved', { path: result.path }));
      log(cliText('cli.refs.already.detail', {
        title: result.title,
        fetchedAt: result.fetchedAt,
        version: result.version,
      }));
      log(cliText('cli.refs.already.force', { id: result.id }));
      return { exitCode: 0 };
    }
    log(cliText('cli.refs.fetched.saved', { path: result.path }));
    log(cliText('cli.refs.fetched.title', { title: result.title }));
    log(cliText('cli.refs.fetched.length', {
      duration: formatDuration(result.duration),
      chars: result.chars,
    }));
    log(cliText('cli.refs.fetched.next', { path: result.path }));
    return { exitCode: 0 };
  }

  const guidance = describeRefErrorGuidance(result.error, {
    id: result.id ?? parsed.id,
    labUrl: result.labUrl,
  });
  const exitCode = result.error === 'bad_id' ? 2 : 1;

  if (parsed.asJson) {
    log(JSON.stringify({
      ok: false,
      error: result.error,
      id: result.id,
      next: guidance,
    }));
    return { exitCode };
  }

  logError(cliText('cli.refs.error.heading', { error: result.error }));
  logError(cliText('cli.refs.error.next', { guidance }));
  return { exitCode };
}
