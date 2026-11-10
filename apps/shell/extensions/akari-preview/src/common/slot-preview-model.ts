/**
 * プレビューの仮枠（slot）カード投影が host から受け取る、summary 上の補助情報を作る純関数。
 *
 * - 段 id → 隠し状態の名前空間と番号（仮枠しか居ない段でも、タイムラインの隠し状態を引ける）
 * - 仮枠の standin（静止画）として解決する宣言パスの一覧
 */
export type SlotTrackScope = 'overlays' | 'layers' | 'cuts';

export interface SlotTrackScopeEntry {
    scope: SlotTrackScope;
    ref: number;
}

const SLOT_SCOPES: ReadonlySet<string> = new Set(['overlays', 'layers', 'cuts']);

/** 内部モデルの段（legacy.kind / legacy.ref）から、段 id ごとの隠し状態の引き先を作る。 */
export function placeholderTrackScopes(
    tracks: readonly { id: string; legacy: { kind: string; ref?: number } }[]
): Record<string, SlotTrackScopeEntry> {
    const result: Record<string, SlotTrackScopeEntry> = {};
    for (const track of tracks) {
        const { kind, ref } = track.legacy;
        if (!SLOT_SCOPES.has(kind) || typeof ref !== 'number' || !Number.isInteger(ref) || ref < 0) continue;
        result[track.id] = { scope: kind as SlotTrackScope, ref };
    }
    return result;
}

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i;

/** v2 の段を再帰して、slot の葉が持つ静止画 standin の宣言パスを重複なく集める（動画は対象外）。 */
export function collectSlotStandinPaths(tracks: unknown): string[] {
    const paths = new Set<string>();
    const visit = (items: unknown): void => {
        if (!Array.isArray(items)) return;
        for (const item of items) {
            if (!item || typeof item !== 'object') continue;
            const node = item as { source?: { kind?: unknown; standin?: unknown }; items?: unknown };
            const standin = node.source?.standin;
            if (node.source?.kind === 'slot' && typeof standin === 'string' && standin
                && IMAGE_EXTENSION.test(standin.split(/[?#]/)[0])) paths.add(standin);
            visit(node.items);
        }
    };
    if (Array.isArray(tracks)) {
        for (const track of tracks) visit((track as { items?: unknown } | null)?.items);
    }
    return [...paths];
}
