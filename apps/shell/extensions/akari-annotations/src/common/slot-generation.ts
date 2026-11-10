/**
 * 仮枠（source.kind: "slot"）の route = generate を、生成の下書き UI と採用に繋ぐ純関数群。
 *
 * - 下書きの正本は `.akari/generation/<itemId>.inputs.json`（contract-2026-10-21-placeholder-v1.md §1.1 の
 *   「本文は edit.json に入れない」）。edit.json の `slot.drafts.generate.ref` にはその相対パスだけを書く。
 * - 採用は `bindSlot`（common/material-replacement.ts の bindSlotMaterial）1 本。枠の尺・frame・fit・on_short は
 *   bindSlot が解決し、`slot` 欄は変えない（下書きの参照だけを足す）。
 */
import type { SlotDiagnostic } from '@akari-video/edit-store';
import type { EditV2Document } from './edit-v2-mutations';
import { bindSlotMaterial, locateSwapItem } from './material-replacement';
import { slotDraftPatch } from './slot-panel';

export const SLOT_GENERATION_KEY_PREFIX = 'slot:';

export interface SlotGenerationIdentity {
    key: string;
    itemId: string;
    /** 仮枠には素材が無い。読み側が素材 sidecar を探さないよう空にしておく。 */
    sourcePath: '';
    /** 枠の尺（秒）。生成の尺はこれに揃える。 */
    duration: number;
}

export interface SlotGenerationDraft {
    modelId: string;
    inputs: Record<string, unknown>;
    output: Record<string, unknown>;
}

export function isSlotGenerationKey(key: string | undefined): boolean {
    return typeof key === 'string' && key.startsWith(SLOT_GENERATION_KEY_PREFIX);
}

/** 下書きの置き場（プロジェクト相対）。service の writeGenerationDraft の slot 分岐と同じ場所。 */
export function slotGenerationDraftRef(itemId: string): string {
    return `.akari/generation/${itemId}.inputs.json`;
}

/**
 * 生成の残骸（下書き・進捗・候補）が残っている item id。仮枠を削除して同じ id で置き直すと、
 * 古い下書きと候補を引き継いでしまうので、`nextSlotItemId` はこれらの id を新しい仮枠に割り当てない。
 * 削除を Undo すると同じ id が戻り、下書きも付いてくる（だから残骸は消さない）。
 * `generationFileNames` は `.akari/generation/` の名前、`candidateDirNames` は
 * `assets/generated/candidates/` の名前。
 */
export function generationLeftoverItemIds(generationFileNames: readonly string[], candidateDirNames: readonly string[]): Set<string> {
    const ids = new Set<string>();
    for (const name of generationFileNames) {
        const match = /^(.+?)\.(?:inputs|compare\.meta)\.json$/u.exec(name);
        if (match) ids.add(match[1]);
    }
    for (const name of candidateDirNames) if (name) ids.add(name);
    return ids;
}

/** 生成の identity を持つ仮枠: まだ空（source.kind: slot）で route が generate のもの。 */
export function slotGenerationIdentity(snapshot: {
    kind?: string; id?: string; duration?: number; sourceKind?: string; slot?: Record<string, unknown>;
} | undefined): SlotGenerationIdentity | undefined {
    if (!snapshot || snapshot.kind !== 'item' || !snapshot.id) return undefined;
    // 本番のスナップショット（treeItemSnapshot）が全 item に載せる sourceKind で判定する。
    if (snapshot.sourceKind !== 'slot' || snapshot.slot?.route !== 'generate') return undefined;
    const duration = Number(snapshot.duration);
    return {
        key: `${SLOT_GENERATION_KEY_PREFIX}${snapshot.id}`, itemId: snapshot.id, sourcePath: '',
        duration: Number.isFinite(duration) && duration > 0 ? duration : 0
    };
}

/** 初回の下書き: 既定モデル・尺 = 枠の尺・プロンプト = 仮枠の目的（あれば）。 */
export function slotInitialDraft(options: {
    modelId: string; durationSeconds: number; intent?: string; resolution?: string | null; audioOut?: boolean;
}): SlotGenerationDraft {
    const intent = options.intent?.trim();
    return {
        modelId: options.modelId,
        inputs: {
            prompt: intent ? intent : null, negative_prompt: null, first_frame: null, last_frame: null,
            reference_images: [], reference_videos: [], reference_audios: [], source_video: null,
            camera: null, seed: null, extra: {}
        },
        output: {
            duration_s: options.durationSeconds,
            resolution: options.resolution ?? null,
            audio_out: options.audioOut ?? true
        }
    };
}

/** inputs.json の中身から下書きを読み戻す。形が違えば undefined（既定から作り直す）。 */
export function slotDraftFromSaved(saved: unknown): SlotGenerationDraft | undefined {
    const value = saved as { kind?: unknown; model?: { id?: unknown }; inputs?: unknown; output?: unknown } | null;
    if (!value || typeof value !== 'object' || value.kind !== 'video') return undefined;
    const modelId = value.model?.id;
    if (typeof modelId !== 'string' || !modelId) return undefined;
    const record = (entry: unknown): Record<string, unknown> =>
        entry && typeof entry === 'object' && !Array.isArray(entry) ? { ...(entry as Record<string, unknown>) } : {};
    return { modelId, inputs: record(value.inputs), output: record(value.output) };
}

export interface SlotAdoptCandidate {
    ok: boolean;
    relativePath?: string;
    durationSeconds?: number;
    width?: number;
    height?: number;
    hasAudio?: boolean;
}

/**
 * 候補を採用して仮枠を埋める。`bindSlot` を通るので枠の尺が正で、frame / fit / on_short / on_long が効く。
 * `slot` 欄は変えず、`slot.drafts.generate.ref` に下書きの相対パスだけを足す。
 */
export function adoptSlotCandidate(doc: EditV2Document, itemId: string, candidate: SlotAdoptCandidate):
    { doc: EditV2Document; warnings: SlotDiagnostic[] } {
    if (!candidate.ok || !candidate.relativePath) throw new Error('slot candidate is not a completed video');
    const probe: Record<string, unknown> = {};
    if (Number.isFinite(candidate.durationSeconds) && candidate.durationSeconds! > 0) probe.durationSeconds = candidate.durationSeconds;
    if (Number.isFinite(candidate.width) && Number.isFinite(candidate.height)) {
        probe.width = candidate.width; probe.height = candidate.height;
    }
    if (typeof candidate.hasAudio === 'boolean') probe.hasAudio = candidate.hasAudio;
    const bound = bindSlotMaterial(doc, { itemId, relativePath: candidate.relativePath, probe });
    const found = locateSwapItem(bound.doc, itemId);
    if (found) found.item.slot = slotDraftPatch({ slot: found.item.slot }, 'generate', slotGenerationDraftRef(itemId));
    return bound;
}
