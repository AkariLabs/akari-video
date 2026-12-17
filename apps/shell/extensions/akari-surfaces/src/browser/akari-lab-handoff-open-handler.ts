import { inject, injectable } from '@theia/core/shared/inversify';
import type URI from '@theia/core/lib/common/uri';
import type { OpenHandler } from '@theia/core/lib/browser';
import { AKARI_URL_SCHEME, inspectLabHandoffLink } from '../common/lab-handoff-link';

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
        const inspected = inspectLabHandoffLink(uri.toString(true));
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
