import { t } from '@akari-video/i18n';
import type { AkariLabHandoffResult, AkariPlaybookListEntry } from '../../common/akari-new-project-protocol';
import { sanitizeHandoffProjectName } from '../../common/lab-handoff-link';

export type ChannelChoice = { kind: 'channel'; name: string } | { kind: 'new' } | { kind: 'standalone' };

export function channelChoices(channels: string[]): ChannelChoice[] {
    return [...channels.map(name => ({ kind: 'channel' as const, name })), { kind: 'new' }, { kind: 'standalone' }];
}

export function showStandaloneExplanation(channel: string | undefined): boolean {
    return channel === undefined;
}

export function playbookFrames(entry: AkariPlaybookListEntry): string[] {
    return (entry.frameUris ?? []).slice(0, 5);
}

export function playbookCover(entry: AkariPlaybookListEntry): string | undefined {
    return entry.coverUri ?? playbookFrames(entry)[0];
}

export function mergePlaybooksWithHandoff(
    entries: AkariPlaybookListEntry[],
    handoff?: AkariPlaybookListEntry
): AkariPlaybookListEntry[] {
    return handoff ? [handoff, ...entries.filter(entry => entry.dir !== handoff.dir)] : entries;
}

export function initialHandoffProjectName(playbookName: string, defaultTitle: string): string {
    return sanitizeHandoffProjectName(playbookName) || defaultTitle;
}

export function labHandoffErrorMessage(
    status: Exclude<AkariLabHandoffResult['status'], 'ok' | 'not-connected' | 'reconnect'>
): string {
    switch (status) {
        case 'expired': return t('surfaces.home.labHandoffExpired.message');
        case 'used': return t('surfaces.home.labHandoffUsed.message');
        case 'not-found': return t('surfaces.home.labHandoffNotFound.message');
        case 'rate-limited': return t('surfaces.home.labHandoffRateLimited.message');
        case 'network': return t('surfaces.home.labHandoffNetwork.message');
        case 'too-large': return t('surfaces.home.labHandoffTooLarge.message');
        case 'invalid': return t('surfaces.home.labHandoffInvalid.message');
    }
}

export interface OpenLabHandoffHost {
    isStartingNewProject(): boolean;
    setStartingNewProject(busy: boolean): void;
    readonly gate: { readonly isRunning: boolean; run(task: () => Promise<void>): Promise<boolean> };
    fetchLabHandoff(code: string): Promise<AkariLabHandoffResult>;
    showInfo(message: string, action: string): Promise<string | undefined>;
    showWarn(message: string): unknown;
    openStoreSettings(): unknown;
    onHandoffReady(entry: AkariPlaybookListEntry, warnings: Array<'suspect'>): Promise<void>;
    logError?(error: unknown): void;
}

export async function runOpenLabHandoff(code: string, host: OpenLabHandoffHost): Promise<void> {
    if (host.isStartingNewProject() || host.gate.isRunning) return;
    await host.gate.run(async () => {
        let postAction: (() => void) | undefined;
        host.setStartingNewProject(true);
        try {
            const result = await host.fetchLabHandoff(code);
            if (result.status !== 'ok') {
                if (result.status === 'not-connected' || result.status === 'reconnect') {
                    const connectButton = t('surfaces.home.labHandoffConnect.button');
                    postAction = () => {
                        void host.showInfo(t('surfaces.home.labHandoffConnect.message'), connectButton).then(action => {
                            if (action === connectButton) {
                                void host.openStoreSettings();
                            }
                        });
                    };
                } else {
                    const message = labHandoffErrorMessage(result.status);
                    postAction = () => { void host.showWarn(message); };
                }
            } else {
                await host.onHandoffReady(result.entry, result.warnings);
            }
        } catch (error) {
            if (host.logError) {
                host.logError(error);
            } else {
                console.error('[akari-surfaces] failed to open Lab handoff:', error);
            }
            postAction = () => { void host.showWarn(t('surfaces.home.labHandoffNetwork.message')); };
        } finally {
            host.setStartingNewProject(false);
        }
        postAction?.();
    });
}
