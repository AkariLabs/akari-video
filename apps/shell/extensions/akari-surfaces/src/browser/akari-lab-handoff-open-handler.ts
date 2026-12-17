import { inject, injectable } from '@theia/core/shared/inversify';
import { URI as VscodeUri } from '@theia/core/shared/vscode-uri';
import type URI from '@theia/core/lib/common/uri';
import type { OpenHandler } from '@theia/core/lib/browser';
import {
    AKARI_URL_SCHEME,
    inspectLabHandoffLink,
    LAB_HANDOFF_CODE_PATTERN,
    type LabHandoffLinkInspection
} from '../common/lab-handoff-link';

const TRACKED_PARSE_FLAG = Symbol.for('akari.labHandoff.vscodeUriParseTracked');
const rawParsedUriInputs = new WeakMap<object, string>();

/**
 * Theia's `new URI(raw)` delegates to `vscode-uri`'s `URI.parse(raw)`, which immediately
 * percent-decodes authority/path/query and drops empty `#` fragments without storing `raw`.
 * Recording the original input on the parsed `codeUri` in a WeakMap preserves C2 strictness
 * (`%70roject`, `?%68=`, trailing `#`, etc.) across Theia's `ElectronUriHandlerContribution`
 * without altering `URI` behavior or retaining objects past GC.
 */
function ensureVscodeUriParseTracking(): void {
    const uriStatic = VscodeUri as unknown as {
        parse: (value: string, strict?: boolean) => VscodeUri;
        [TRACKED_PARSE_FLAG]?: boolean;
    };
    if (uriStatic[TRACKED_PARSE_FLAG]) {
        return;
    }
    const originalParse = uriStatic.parse;
    uriStatic.parse = function (value: string, strict?: boolean): VscodeUri {
        const parsed = originalParse.call(this, value, strict);
        if (typeof value === 'string' && parsed && typeof parsed === 'object') {
            rawParsedUriInputs.set(parsed, value);
        }
        return parsed;
    };
    Object.defineProperty(uriStatic, TRACKED_PARSE_FLAG, { value: true });
}

ensureVscodeUriParseTracking();

function getTrackedRawUriString(uri: URI): string | undefined {
    const codeUri = (uri as unknown as { codeUri?: unknown }).codeUri;
    if (codeUri && typeof codeUri === 'object') {
        const tracked = rawParsedUriInputs.get(codeUri);
        if (tracked !== undefined) {
            return tracked;
        }
    }
    if (uri && typeof uri === 'object') {
        return rawParsedUriInputs.get(uri);
    }
    return undefined;
}

export function inspectTheiaLabHandoffUri(uri: URI): LabHandoffLinkInspection {
    const raw = getTrackedRawUriString(uri);
    const rawInspection = raw !== undefined ? inspectLabHandoffLink(raw) : undefined;
    if (rawInspection && !rawInspection.ok) {
        return rawInspection;
    }
    if (uri.scheme.toLowerCase() !== AKARI_URL_SCHEME) {
        return { ok: false, reason: 'wrong-scheme' };
    }
    if (uri.fragment.length > 0) {
        return { ok: false, reason: 'unexpected-fragment' };
    }
    if (uri.authority.toLowerCase() !== 'lab' || uri.authority.includes('%') || uri.authority.includes('#')) {
        return { ok: false, reason: 'unknown-host' };
    }
    const pathname = uri.path.toString();
    if ((pathname !== '/project' && pathname !== '/project/') || pathname.includes('%') || pathname.includes('#')) {
        return { ok: false, reason: 'unknown-path' };
    }
    const query = uri.query;
    if (!query.startsWith('h=') || query.includes('&') || query.includes('%') || query.includes('#')) {
        return { ok: false, reason: 'invalid-query' };
    }
    const code = query.slice(2);
    if (!LAB_HANDOFF_CODE_PATTERN.test(code)) {
        return { ok: false, reason: 'invalid-code' };
    }
    if (rawInspection && rawInspection.ok && rawInspection.code !== code) {
        return { ok: false, reason: 'invalid-url' };
    }
    return { ok: true, code };
}

export const AkariLabHandoffHomeOpener = Symbol('AkariLabHandoffHomeOpener');

export interface AkariLabHandoffTarget {
    openLabHandoff(code: string): Promise<void>;
}

export interface AkariLabHandoffHomeOpener {
    revealHome(): Promise<AkariLabHandoffTarget>;
}

/**
 * Prevent concurrent Lab handoff executions when an external URL arrives twice while
 * a store fetch is still running.
 */
export class LabHandoffExecutionGate {
    private running = false;

    get isRunning(): boolean {
        return this.running;
    }

    async run(task: () => Promise<void>): Promise<boolean> {
        if (this.running) {
            return false;
        }
        this.running = true;
        try {
            await task();
            return true;
        } finally {
            this.running = false;
        }
    }
}

@injectable()
export class AkariLabHandoffOpenHandler implements OpenHandler {
    readonly id = 'akari-lab-handoff-open-handler';
    protected readonly gate = new LabHandoffExecutionGate();

    @inject(AkariLabHandoffHomeOpener)
    protected readonly homeOpener!: AkariLabHandoffHomeOpener;

    canHandle(uri: URI): number {
        return uri.scheme.toLowerCase() === AKARI_URL_SCHEME ? 500 : 0;
    }

    async open(uri: URI): Promise<AkariLabHandoffTarget | undefined> {
        const inspected = inspectTheiaLabHandoffUri(uri);
        if ('reason' in inspected) {
            console.warn(`${AKARI_URL_SCHEME} link ignored: ${inspected.reason}`);
            return undefined;
        }
        if (this.gate.isRunning) {
            return undefined;
        }
        let target: AkariLabHandoffTarget | undefined;
        await this.gate.run(async () => {
            target = await this.homeOpener.revealHome();
            await target.openLabHandoff(inspected.code);
        });
        return target;
    }
}
