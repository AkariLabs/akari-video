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

/**
 * ポインタ位置がチップのどの部分か。右端を先に見る。幅が 2 つの掴み幅に満たないチップは右端だけ。
 * `allowLeft` が false のチップ（グループ）は左端を持たず、左端付近も本体 = 移動になる。
 */
export function chipDropEdge(
    rect: { left: number; right: number }, clientX: number, allowLeft = true, handlePx = 12
): ChipDropEdge {
    if (rect.right - clientX < handlePx) return 'right';
    if (allowLeft && rect.right - rect.left >= handlePx * 2 && clientX - rect.left < handlePx) return 'left';
    return 'body';
}

/** 左端の尺変更を持つチップ。仮枠（最上位の placeholder）だけで、グループの左端は従来どおり移動。 */
export function chipAllowsLeftResize(sourceKind: string): boolean {
    return sourceKind === 'placeholder';
}

export type ChipGrabPlan =
    | { kind: 'ignore' }
    | { kind: 'locked' }
    | { kind: 'drag'; edge: ChipDropEdge; resize: boolean };

/**
 * チップを押したときの判定（DOM を使わない部分）。左ボタン以外・チップ内のボタンは無視、
 * ロックされた段は掴ませない（グループにも効く）、それ以外は端の種類を決めてドラッグを始める。
 */
export function chipGrabPlan(input: {
    sourceKind: string; locked: boolean; button: number; onButton: boolean;
    rect: { left: number; right: number }; clientX: number;
}): ChipGrabPlan {
    if (input.button !== 0 || input.onButton) return { kind: 'ignore' };
    if (input.locked) return { kind: 'locked' };
    const edge = chipDropEdge(input.rect, input.clientX, chipAllowsLeftResize(input.sourceKind));
    return { kind: 'drag', edge, resize: edge !== 'body' };
}

/** ドラッグ中のチップの見た目（px）。右端は幅、左端は幅と位置、本体は位置だけ。幅の下限は 12px。 */
export function chipDragStyle(edge: ChipDropEdge, originalWidth: number, delta: number): { width?: string; transform?: string } {
    if (edge === 'right') return { width: `${Math.max(12, originalWidth + delta)}px` };
    if (edge === 'left') {
        return { width: `${Math.max(12, originalWidth - delta)}px`, transform: `translateX(${Math.min(delta, originalWidth - 12)}px)` };
    }
    return { transform: `translateX(${delta}px)` };
}

/** ポインタを離した（またはキャンセルされた）あとに戻す見た目。位置は空に、尺変更は元の幅へ。 */
export function chipRestoreStyle(edge: ChipDropEdge, originalWidth: number): { transform: string; width?: string } {
    return edge === 'body' ? { transform: '' } : { transform: '', width: `${originalWidth}px` };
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
