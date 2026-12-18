import { t } from '@akari-video/i18n';
import type { AkariAnnotationsService, WriteEditSnapshotRequest } from '../common/akari-annotations-protocol';

export async function writeCaptionSnapshot(service: Pick<AkariAnnotationsService, 'writeEditSnapshot'>,
    request: WriteEditSnapshotRequest & { captionsBaseSource?: string }): Promise<void> {
    const result = await service.writeEditSnapshot(request);
    if (result?.conflict) {
        throw new Error(result.message ?? t('annotations.captionCommandHistory.text.reloadAfterConflict'));
    }
}
