import { t } from '@akari-video/i18n';
import type { AkariLabHandoffResult, AkariPlaybookListEntry } from '../../common/akari-new-project-protocol';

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
