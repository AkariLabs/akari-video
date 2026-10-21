/**
 * 互換層。仮枠の drop / 差し替えの実体は edit-store の `bindSlot` 1 本へ移した
 * （contract-2026-10-21-placeholder-v1.md §2）。既存の呼び出し側（widget / selection）は
 * このファイルの名前をそのまま使う。
 */
export type { EditV2 as EditV2Document } from '@akari-video/edit-store';
export {
    planSlotDrop,
    swapPlannedSlot,
    replaceMaterial,
    planReplacement,
    locateSwapItem,
    materialSwapTarget,
} from '@akari-video/edit-store';
export type { MaterialSwapTarget } from '@akari-video/edit-store';
