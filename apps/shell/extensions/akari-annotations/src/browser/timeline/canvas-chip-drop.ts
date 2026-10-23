import { t } from '@akari-video/i18n';
export type ChipDropEdge = 'body' | 'right' | 'left';

/** チップのドラッグ結果。時刻と尺は整数フレームで確定する。左端は at と尺を反対向きに同じだけ動かす（右端は動かない）。 */
export function canvasChipDropPatch(
    item: { at: number; duration: number }, deltaFrames: number, edge: ChipDropEdge
): { at: number } | { duration: number } | { at: number; duration: number } {
    if (!Number.isInteger(deltaFrames)) throw new Error(t('annotationscommon.timelineCanvasChipDrop.error.specifyMovingAmountIntegerFrame'));
    if (edge === 'left') {
        // at >= 0 と duration >= 1 の両方を満たす範囲へ丸める。丸めた分だけ両者が対応して減る。
        const applied = Math.min(Math.max(deltaFrames, -item.at), item.duration - 1);
        return { at: item.at + applied, duration: item.duration - applied };
    }
    return edge === 'right'
        ? { duration: Math.max(1, item.duration + deltaFrames) }
        : { at: Math.max(0, item.at + deltaFrames) };
}

/** ポインタ位置がチップのどの部分か。右端を先に見る。幅が 2 つの掴み幅に満たないチップは右端だけ。 */
export function chipDropEdge(rect: { left: number; right: number }, clientX: number, handlePx = 12): ChipDropEdge {
    if (rect.right - clientX < handlePx) return 'right';
    if (rect.right - rect.left >= handlePx * 2 && clientX - rect.left < handlePx) return 'left';
    return 'body';
}

/** 木行をチップとして掴んで動かせるか。グループと、最上位の仮枠（グループの子の葉は従来どおり掴めない）。 */
export function treeRowSupportsDrag(row: { sourceKind: string; parentId?: string }): boolean {
    if (row.sourceKind === 'group') return true;
    return row.sourceKind === 'placeholder' && !row.parentId;
}

/** フレームへ丸め、整数秒から 1 フレーム以内の端だけ整数秒へ吸い付ける。 */
export function canvasRangeFrames(start: number, end: number, fps: number): { at: number; duration: number } {
    const edge = (seconds: number): number => {
        const frame = Math.max(0, Math.round(seconds * fps));
        const wholeSecond = Math.max(0, Math.round(seconds) * fps);
        return Math.abs(frame - wholeSecond) <= 1 ? wholeSecond : frame;
    };
    const at = edge(start);
    return { at, duration: Math.max(1, edge(end) - at) };
}
