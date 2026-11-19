/**
 * 互換層。仮枠の drop と、`on_audio` を宣言した仮枠の差し替えは edit-store の `bindSlot` を通す
 * （contract-2026-10-21-placeholder-v1.md §2）。仮枠を使わない media の差し替えは、統合前と同じ
 * 規則で `source` だけを差し替える（§3）。既存の呼び出し側（widget / selection）は
 * このファイルの名前をそのまま使う。
 *
 * shell 側の文書型は `Record<string, unknown>` の緩いスナップショットなので、
 * 境界で edit-store の `EditV2` へ寄せ、戻り値は元の型へ戻す。`locateSwapItem` は
 * 旧来の `{ item, track, siblings, at }`（at = トラック先頭からの出力フレーム）を保つ。
 */
import type { EditV2, MaterialSwapTarget, SlotDiagnostic, SlotProbe } from '@akari-video/edit-store';
import {
    bindSlot as storeBindSlot,
    locateSwapItem as locateStoreSwapItem,
    materialSwapTarget as storeMaterialSwapTarget,
    planSlotDrop as storePlanSlotDrop,
    replaceMaterial as storeReplaceMaterial,
    swapPlannedSlot as storeSwapPlannedSlot,
} from '@akari-video/edit-store';
import type { EditV2Document } from './edit-v2-mutations';

export type { MaterialSwapTarget };
export { planReplacement } from '@akari-video/edit-store';

type Row = Record<string, any>;

export interface SwapItemLocation {
    item: Row;
    track: Row;
    siblings: Row[];
    at: number;
}

const storeDoc = (doc: EditV2Document): EditV2 => doc as unknown as EditV2;
const hasTracks = (doc: EditV2Document | undefined): boolean => Array.isArray(doc?.tracks);

export function planSlotDrop(doc: EditV2Document, slotId: string, kind: 'audio' | 'video' | 'image'):
    { action: 'insert' | 'swap' | 'reject'; reason?: string } {
    if (!hasTracks(doc)) return { action: 'insert' };
    return storePlanSlotDrop(storeDoc(doc), slotId, kind);
}

export function swapPlannedSlot(doc: EditV2Document, options: {
    slotId: string; relativePath: string; kind: 'video' | 'image'; actualDurationS?: number;
}): { doc: EditV2Document; short: boolean } {
    const result = storeSwapPlannedSlot(storeDoc(doc), options);
    return { doc: result.doc as unknown as EditV2Document, short: result.short };
}

export function replaceMaterial(doc: EditV2Document, options: {
    itemId: string; relativePath: string; kind: 'audio' | 'image' | 'video'; actualDurationS?: number;
}): EditV2Document {
    if (!hasTracks(doc)) throw new Error('material replacement target not found');
    return storeReplaceMaterial(storeDoc(doc), options) as unknown as EditV2Document;
}

export function locateSwapItem(doc: EditV2Document, itemId: string): SwapItemLocation | undefined {
    if (!hasTracks(doc)) return undefined;
    const found = locateStoreSwapItem(storeDoc(doc), itemId);
    if (!found) return undefined;
    const at = [...found.ancestors, found.item]
        .reduce((sum, item) => sum + Number((item as { at?: number }).at ?? 0), 0);
    return {
        item: found.item as unknown as Row,
        track: found.track as unknown as Row,
        siblings: found.items as unknown as Row[],
        at,
    };
}

export function materialSwapTarget(doc: EditV2Document | undefined, itemId: string): MaterialSwapTarget | undefined {
    return doc && hasTracks(doc) ? storeMaterialSwapTarget(storeDoc(doc), itemId) : undefined;
}

/**
 * 仮枠（source.kind: "slot"）を実測つきの素材で埋める。`replaceMaterial` は media の差し替え専用
 * （寸法・音声の有無を渡せない）ので、寸法と音声の検査まで要る入口は `bindSlot` を直接通す。
 * error の診断があれば何も書き換えずに投げる。warning は呼び手が表示できるよう返す。
 */
export function bindSlotMaterial(doc: EditV2Document, options: {
    itemId: string; relativePath: string; probe?: SlotProbe;
}): { doc: EditV2Document; warnings: SlotDiagnostic[] } {
    if (!hasTracks(doc)) throw new Error('material replacement target not found');
    const result = storeBindSlot(storeDoc(doc), {
        itemId: options.itemId,
        material: { kind: 'media', path: options.relativePath, ...(options.probe ? { probe: options.probe } : {}) }
    });
    const error = result.diagnostics.find(entry => entry.severity === 'error');
    if (error) throw new Error(error.message);
    return {
        doc: result.edit as unknown as EditV2Document,
        warnings: result.diagnostics.filter(entry => entry.severity === 'warning')
    };
}
