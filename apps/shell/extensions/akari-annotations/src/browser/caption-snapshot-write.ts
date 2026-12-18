import { t } from '@akari-video/i18n';
import type { AkariAnnotationsService, WriteEditSnapshotRequest } from '../common/akari-annotations-protocol';

export async function writeCaptionSnapshot(service: Pick<AkariAnnotationsService, 'writeEditSnapshot'>,
    request: WriteEditSnapshotRequest & { captionsBaseSource?: string }): Promise<void> {
    const result = await service.writeEditSnapshot(request);
    if (result?.conflict) {
        throw new Error(result.message ?? t('annotations.captionCommandHistory.text.reloadAfterConflict'));
    }
}

/** A draft undo restores text and its derived fields for a single cue. */
export function captionTextSnapshot(source: string, id: string): string {
    const root = JSON.parse(source.replace(/^\uFEFF/u, '')) as { captions?: Array<Record<string, unknown>> }
        | Array<Record<string, unknown>>;
    const row = (Array.isArray(root) ? root : root.captions)?.find(cue => cue.id === id);
    if (!row) throw new Error(t('annotations.timeline.text.subtitleNotFound', { id }));
    const { text, display_text, display_fragments, runs, words, edited } = row;
    return JSON.stringify({ captions: [{ id, text, display_text, display_fragments, runs, words, edited }] });
}
