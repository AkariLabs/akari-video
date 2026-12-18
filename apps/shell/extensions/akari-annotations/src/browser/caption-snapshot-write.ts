import { t } from '@akari-video/i18n';
import type { AkariAnnotationsService, WriteEditSnapshotRequest } from '../common/akari-annotations-protocol';

/** Created on the client from an explicit conflict result or a local snapshot mismatch. */
export class HistoryConflictError extends Error {}

export async function writeCaptionSnapshot(service: Pick<AkariAnnotationsService, 'writeEditSnapshot'>,
    request: WriteEditSnapshotRequest): Promise<void> {
    const result = await service.writeEditSnapshot(request);
    if (result?.conflict) {
        throw new HistoryConflictError(result.message ?? t('annotations.captionCommandHistory.text.reloadAfterConflict'));
    }
}
