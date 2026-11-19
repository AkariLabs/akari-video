/**
 * 仮枠 v1（contract-2026-10-21-placeholder-v1.md）の中核。
 *
 * 空の仮枠は葉の `source.kind: "slot"`、仮枠の情報は item 直下の `slot` 欄が持つ。
 * 埋める操作は `bindSlot` 1 本で、UI の drop（planSlotDrop / swapPlannedSlot）と
 * 差し替え（replaceMaterial）は同じ関数を通る。純関数で I/O しない。
 * 素材の寸法・尺・音声の有無・色は呼び手が `probe` で渡す。
 */
import type { EditV2, SlotFrameV2, SlotV2 } from './edit-v2';
import { type ItemLocation } from './tree-ops';
export type SlotState = 'empty' | 'draft' | 'filled' | 'locked';
export interface SlotDiagnostic {
    severity: 'error' | 'warning';
    code: string;
    message: string;
    itemId?: string;
    path?: string;
}
export interface SlotProbe {
    /** 素材の実尺（秒）。画像では省略。 */
    durationSeconds?: number;
    width?: number;
    height?: number;
    /** 埋め込み音声を持つか。 */
    hasAudio?: boolean;
    /** アルファを運ぶか。 */
    alpha?: boolean;
    /** 入力色空間。 */
    color?: 'rec709' | 'log';
}
export interface SlotMaterial {
    kind: 'media' | 'html' | 'part' | 'shape' | 'telop' | 'group';
    /** project 相対パス。media / html で必須。 */
    path?: string;
    /** html の part 名。 */
    part?: string;
    /** 呼び手が読んだ素材の実測値。 */
    probe?: SlotProbe;
}
export interface BindSlotInput {
    itemId: string;
    material: SlotMaterial;
    /** material.probe より優先する実測値。 */
    probe?: SlotProbe;
}
export interface BindSlotResult {
    edit: EditV2;
    diagnostics: SlotDiagnostic[];
}
export interface UnbindSlotResult {
    edit: EditV2;
    diagnostics: SlotDiagnostic[];
}
/** 状態は欄を持たず導出する（contract §3）。 */
export declare function slotState(item: {
    locked?: boolean;
    source?: {
        kind?: string;
        standin?: string;
    };
} | undefined): SlotState;
/** `expects.kind` を優先し、無いときだけ名前末尾 `[video]` / `[image]` / `[audio]` に落ちる。 */
export declare function slotExpectsKind(item: {
    name?: string;
    slot?: SlotV2;
    source?: {
        kind?: string;
    };
} | undefined): 'video' | 'image' | 'audio' | 'part' | undefined;
export declare function mediaKindOfPath(path: string | undefined): 'video' | 'image' | 'audio' | undefined;
interface ResolvedTiming {
    in: number;
    out: number;
    freeze?: {
        at_sec: number;
        duration_sec: number;
    } | null;
    speed?: number;
}
/**
 * 枠の尺が正（contract §1-b 2）。短い / 長い素材は方針欄で解決し、
 * 既にある `in` を 0 に上書きしない。
 */
export declare function resolveSlotTiming(options: {
    frameSeconds: number;
    inSeconds: number;
    actualSeconds?: number;
    onShort?: SlotV2['on_short'];
    onLong?: SlotV2['on_long'];
}): ResolvedTiming;
interface DerivedGeometry {
    transform?: {
        x: number;
        y: number;
        scale: number;
    };
    crop?: {
        x: number;
        y: number;
        w: number;
        h: number;
        rotate: number;
    };
    warning?: string;
}
/**
 * `frame` + `fit` から transform / crop を導出する（contract §1-b 3）。
 * `frame` が無ければ何もせず、既存の挙動（全面 contain）に任せる。
 * 出力座標 0..1 の箱は `output.width / height` の px へ直す。
 */
export declare function deriveSlotGeometry(options: {
    frame?: SlotFrameV2;
    fit?: 'contain' | 'cover';
    probe?: SlotProbe;
    output: {
        width: number;
        height: number;
        geometry?: unknown;
    };
}): DerivedGeometry;
/**
 * 仮枠を素材で埋める唯一の入口。
 * 1. 適合検査 2. 時間の解決 3. 空間の解決 4. 音の関連 5. 参照更新。
 * `slot` 欄・id・トラック・尺は変えず、`source` だけを素材へ差し替える。
 */
export declare function bindSlot(edit: EditV2, input: BindSlotInput): BindSlotResult;
/** 素材を抜いて空の仮枠へ戻す（使い回しの入口）。slot 欄はそのまま残す。 */
export declare function unbindSlot(edit: EditV2, options: {
    itemId: string;
}): UnbindSlotResult;
export interface MaterialSwapTarget {
    itemId: string;
    kind: 'audio' | 'visual';
    currentRelativePath: string;
}
export declare function locateSwapItem(doc: EditV2, itemId: string): ItemLocation | undefined;
export declare function planSlotDrop(doc: EditV2, slotId: string, kind: 'audio' | 'video' | 'image'): {
    action: 'insert' | 'swap' | 'reject';
    reason?: string;
};
export declare function swapPlannedSlot(doc: EditV2, options: {
    slotId: string;
    relativePath: string;
    kind: 'video' | 'image';
    actualDurationS?: number;
}): {
    doc: EditV2;
    short: boolean;
};
/**
 * 既存 UI の差し替え入口。
 *
 * - 仮枠（`slot` 欄）で `on_audio` を明示している item だけ `bindSlot` を通し、その音の方針を適用する。
 * - それ以外（仮枠を使わない既存の media item と、`on_audio` 未宣言の仮枠）は、統合前の
 *   `replaceMaterial` と同じ結果にする: `source` だけを差し替え、`in: 0`・`freeze: null` に戻し、
 *   item の `audio` などは保つ。尺の規則も分岐点と同じ（画像=窓の尺 / 動画=実尺と窓の短い方 /
 *   音声=次の葉の手前まで）。
 */
export declare function replaceMaterial(doc: EditV2, options: {
    itemId: string;
    relativePath: string;
    kind: 'audio' | 'image' | 'video';
    actualDurationS?: number;
}): EditV2;
export declare function materialSwapTarget(doc: EditV2 | undefined, itemId: string): MaterialSwapTarget | undefined;
/** 既存の `planReplacement` と同じ秒数規則（互換のため残す）。 */
export declare function planReplacement({ actualDurationS, cutsDurationS }: {
    actualDurationS: number;
    cutsDurationS: number;
}): {
    in: number;
    out: number;
    freeze: {
        at_sec: number;
        duration_sec: number;
    } | null;
    mismatch_s: number;
    warn: boolean;
};
export {};
