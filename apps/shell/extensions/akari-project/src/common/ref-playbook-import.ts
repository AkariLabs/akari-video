import { t } from './project-text';
import type { RefPlaybookErrorReason, RefPlaybookFetchOutcome } from './akari-project-protocol';

export interface RefPlaybookFetchRequest {
    id: string;
}

export type RefPlaybookFetchResult =
    | {
        ok: true;
        id: string;
        title: string;
        version: string;
        path: string;
        chars: number;
        alreadyPresent: boolean;
    }
    | {
        ok: false;
        reason: RefPlaybookErrorReason;
        message: string;
    };

export interface RefPlaybookImporterDependencies {
    getWorkspaceRoot(): string | undefined;
    fetch(id: string, projectRoot: string): Promise<RefPlaybookFetchOutcome>;
}

export type RefPlaybookImporter = (request: RefPlaybookFetchRequest | undefined) => Promise<RefPlaybookFetchResult>;

const REF_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED_NAME = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;
const DEFAULT_LAB_URL = 'https://akari.video/lab';

const VALID_REF_ERROR_REASONS = new Set<string>([
    'bad_id',
    'no_project',
    'conflict',
    'not_connected',
    'bad_store_url',
    'unauthorized',
    'token_revoked',
    'lifetime_required',
    'ticket_required',
    'not_found',
    'pending',
    'rate_limited',
    'unsupported',
    'network',
    'too_large',
    'invalid_response',
    'write_failed'
]);

export function isRefPlaybookId(value: unknown): value is string {
    return typeof value === 'string'
        && REF_ID_PATTERN.test(value)
        && !WINDOWS_RESERVED_NAME.test(value);
}

export function isRefPlaybookErrorReason(value: unknown): value is RefPlaybookErrorReason {
    return typeof value === 'string' && VALID_REF_ERROR_REASONS.has(value);
}

const REF_FETCH_MESSAGE_KEYS: Record<RefPlaybookErrorReason, string> = {
    bad_id: 'project.refs.fetch.badIdMessage',
    no_project: 'project.refs.fetch.noProjectMessage',
    conflict: 'project.refs.fetch.conflictMessage',
    not_connected: 'project.refs.fetch.notConnectedMessage',
    bad_store_url: 'project.refs.fetch.badStoreUrlMessage',
    unauthorized: 'project.refs.fetch.unauthorizedMessage',
    token_revoked: 'project.refs.fetch.tokenRevokedMessage',
    lifetime_required: 'project.refs.fetch.lifetimeRequiredMessage',
    ticket_required: 'project.refs.fetch.ticketRequiredMessage',
    not_found: 'project.refs.fetch.notFoundMessage',
    pending: 'project.refs.fetch.pendingMessage',
    rate_limited: 'project.refs.fetch.rateLimitedMessage',
    unsupported: 'project.refs.fetch.unsupportedMessage',
    network: 'project.refs.fetch.networkMessage',
    too_large: 'project.refs.fetch.tooLargeMessage',
    invalid_response: 'project.refs.fetch.invalidResponseMessage',
    write_failed: 'project.refs.fetch.writeFailedMessage'
};

function failure(reason: RefPlaybookErrorReason, params: { id?: string; labUrl?: string } = {}): RefPlaybookFetchResult {
    const key = Object.prototype.hasOwnProperty.call(REF_FETCH_MESSAGE_KEYS, reason)
        ? REF_FETCH_MESSAGE_KEYS[reason]
        : REF_FETCH_MESSAGE_KEYS.network;
    const message = t(key, {
        id: params.id ?? '',
        labUrl: params.labUrl || DEFAULT_LAB_URL
    });
    return { ok: false, reason, message };
}

async function runFetch(
    dependencies: RefPlaybookImporterDependencies,
    projectRoot: string,
    id: string
): Promise<RefPlaybookFetchResult> {
    try {
        const outcome = await dependencies.fetch(id, projectRoot);
        if (outcome.ok === true) {
            return {
                ok: true,
                id: outcome.id,
                title: outcome.title,
                version: outcome.version,
                path: outcome.path,
                chars: outcome.chars,
                alreadyPresent: outcome.status === 'already'
            };
        }
        const reason: RefPlaybookErrorReason = isRefPlaybookErrorReason(outcome.error)
            ? outcome.error
            : 'network';
        return failure(reason, {
            id: outcome.id ?? id,
            labUrl: outcome.labUrl
        });
    } catch {
        return failure('network', { id });
    }
}

export function createRefPlaybookImporter(dependencies: RefPlaybookImporterDependencies): RefPlaybookImporter {
    const inFlight = new Map<string, Promise<RefPlaybookFetchResult>>();
    return request => {
        const projectRoot = dependencies.getWorkspaceRoot();
        if (!projectRoot) {
            return Promise.resolve(failure('no_project'));
        }
        const rawId = request?.id;
        if (!isRefPlaybookId(rawId)) {
            return Promise.resolve(failure('bad_id'));
        }
        const key = `${projectRoot}\0${rawId}`;
        const current = inFlight.get(key);
        if (current) {
            return current;
        }
        const pending = runFetch(dependencies, projectRoot, rawId);
        inFlight.set(key, pending);
        void pending.finally(() => {
            if (inFlight.get(key) === pending) {
                inFlight.delete(key);
            }
        });
        return pending;
    };
}
