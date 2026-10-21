import type { MaterialSwapTarget } from '../common/material-replacement';
import { sameSelectionValue } from '../common/selection-value-equality';
import type { TimelineTransitionSelection, TransitionBoundaryWriteRequest } from '../common/transition-selection-model';
export type { TimelineTransitionSelection } from '../common/transition-selection-model';
import type { ImageAiBinding } from '../common/image-ai-binding';
import { Emitter, Event } from '@theia/core/lib/common';
import { injectable } from '@theia/core/shared/inversify';
import type { EditAudioKeyframe, ReadableTransitionType } from '@akari-video/edit-store';
import type { CaptionBackgroundMode, CaptionGlow, CaptionShadow, CaptionTextStyle, CaptionTextStylePatch, CaptionZone } from '../common/caption-store';
import type { CutFraming, CutFramingKeyframe } from './inspector/framing-fields';
import type { CutFreeze } from './inspector/freeze-fields';
import type { InspectorAdjustPath, InspectorAdjustSnapshot, InspectorAdjustValue } from './inspector/adjust-fields';

import type { KeyframeProperty, KeyframeSeatProperty } from './timeline/timeline-keyframe-rows';

/** A caption remains selected when the timeline selection also contains other visual items. */
export function previewCaptionIds(ids: readonly (string | undefined)[]): string[] {
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
}

/** Toggle an item without making the order of visual selections significant. */
export function togglePreviewSelection<T>(current: readonly T[], item: T, keyOf: (value: T) => string): T[] {
    const key = keyOf(item);
    const index = current.findIndex(value => keyOf(value) === key);
    if (index < 0) return [...current, item];
    return current.filter((_, position) => position !== index);
}

export interface TimelineCutSelection {
    kind: 'cut';
    index: number;
    itemId?: string;
    photo?: boolean;
    maskFeather?: number;
    regions?: readonly Record<string, any>[];
    label: string;
    sourceName: string;
    src?: string;
    sourcePath?: string;
    frame?: { stroke?: { color: string; width: number }; cornerRadius?: number };
    sourceIn: number;
    sourceOut: number;
    outputStart: number;
    outputEnd: number;
    durationFrames?: number;
    motion?: Record<string, unknown>;
    playheadSeconds?: number;
    transform?: { x?: number; y?: number; scale?: number; scaleX?: number; scaleY?: number; rotate?: number };
    framing?: CutFraming;
    freeze?: CutFreeze;
    opacity?: number;
    adjust?: InspectorAdjustSnapshot;
    keyframes?: readonly Record<string, unknown>[];
    speed?: number;
    audioGainDb?: number;
    audioMute?: boolean;
    transitionOut?: {
        type: ReadableTransitionType;
        duration: number;
    };
    transitionOutBlocked?: string;
    track?: number;
    trackName: string;
    clipName: string;
}

export interface TimelineCropSnapshot {
    x: number;
    y: number;
    w: number;
    h: number;
    rotate?: number;
}

export interface TimelineOverlaySelection {
    kind: 'overlay';
    id: string;
    outputStart: number;
    playheadSeconds?: number;
    duration: number;
    durationFrames?: number;
    motion?: Record<string, unknown>;
    track?: number;
    payload: Record<string, unknown>;
    crop?: TimelineCropSnapshot;
    adjust?: InspectorAdjustSnapshot;
    keyframes?: readonly Record<string, unknown>[];
    trackName: string;
    clipName: string;
}

export interface TimelineCaptionSelection {
    kind: 'caption';
    captionLocale?: string;
    id: string;
    text: string;
    displayText?: string;
    runs?: import('@akari-video/edit-store').CaptionRun[];
    sourceStart: number;
    sourceEnd: number;
    /** 削除区間に完全に落ちて射影できない場合は undefined */
    outputStart: number | undefined;
    outputEnd: number | undefined;
    speaker: string | null;
    sourceRef: { segment: number } | null;
    edited: boolean;
    textStyle?: CaptionTextStyle;
    effectiveTextStyle?: CaptionTextStyle;
    animatorOwner?: { id: string; animator?: readonly Record<string, unknown>[] };
}

export interface TimelineLayerSelection {
    kind: 'layer';
    id: string;
    layerKind: 'baked' | 'video';
    mask?: string;
    photo?: boolean;
    maskFeather?: number;
    regions?: readonly Record<string, any>[];
    flip?: { h?: boolean; v?: boolean };
    frame?: { stroke?: { color: string; width: number }; cornerRadius?: number };
    maskSourceOptions?: ReadonlyArray<{ id: string; label: string }>;
    perspective?: Record<string, unknown>;
    motion?: Record<string, unknown>;
    sourceKind?: string;
    durationFrames: number;
    outputStart: number;
    playheadSeconds?: number;
    duration: number;
    src?: string;
    sourcePath?: string;
    preset?: string;
    params?: Record<string, unknown>;
    transform?: { x?: number; y?: number; scale?: number; scaleX?: number; scaleY?: number; rotate?: number };
    crop?: TimelineCropSnapshot;
    adjust?: InspectorAdjustSnapshot;
    opacity?: number;
    keyframes?: readonly Record<string, unknown>[];
    blend?: 'normal' | 'screen' | 'multiply' | 'add' | 'difference' | 'darken' | 'lighten'
        | 'overlay' | 'hardlight' | 'softlight';
    chromaKey?: { color: string; similarity?: number; blend?: number };
    track?: number;
    trackName: string;
    clipName: string;
}

export interface TimelineTreeItemSelection {
    kind: 'item';
    id: string;
    itemKind: 'group' | 'bag' | 'part' | 'media' | 'caption' | 'captions'
        | 'telop' | 'filter' | 'item';
    parentId?: string;
    trackId: string;
}

export interface TimelineTreeItemSnapshot extends TimelineTreeItemSelection {
    source?: import('@akari-video/edit-store').ItemV2['source'];
    /** 仮枠 v1 の `slot` 欄（contract-2026-10-21-placeholder-v1.md §1.1）。埋めた後も残る。 */
    slot?: Record<string, unknown>;
    shape?: string;
    shapeParams?: Record<string, unknown>;
    outputWidth?: number;
    canvasMotion?: boolean;
    canvas?: { origin: 'user' | 'plan'; durationMode: 'fixed'; intent?: string;
        background?: { type: 'none' | 'color'; color?: string } };
    motion?: Record<string, unknown>;
    animator?: readonly Record<string, unknown>[];
    mask?: string;
    photo?: boolean;
    maskFeather?: number;
    regions?: readonly Record<string, any>[];
    flip?: { h?: boolean; v?: boolean };
    frame?: { stroke?: { color: string; width: number }; cornerRadius?: number };
    maskSourceOptions?: ReadonlyArray<{ id: string; label: string }>;
    outputStart: number;
    playheadSeconds?: number;
    duration: number;
    durationFrames: number;
    transform?: { x?: number; y?: number; scale?: number; scaleX?: number; scaleY?: number; rotate?: number };
    opacity?: number;
    crop?: TimelineCropSnapshot;
    adjust?: InspectorAdjustSnapshot;
    perspective?: Record<string, unknown>;
    keyframes?: readonly Record<string, unknown>[];
    src?: string;
    sourcePath?: string;
    sourceKind: string;
    trackName: string;
    clipName: string;
}

/** captions 袋の写し / 明示子 / 出した行を captions.json の同じ行選択へ結ぶ。 */
export function captionIdForTreeSelection(
    selection: TimelineTreeItemSelection,
    declaredCaptionId?: string
): string | undefined {
    if (selection.itemKind !== 'caption') return undefined;
    if (declaredCaptionId) return declaredCaptionId;
    const separator = selection.id.lastIndexOf('#');
    return separator >= 0 ? selection.id.slice(separator + 1) : undefined;
}

export interface TimelineClipNameInput {
    id: string;
    src?: unknown;
    preset?: unknown;
    html?: unknown;
    params?: unknown;
    payload?: Record<string, unknown>;
}

/**
 * インスペクターに表示するクリップ名を、実在する宣言値だけから解決する。
 * 未焼成 telop は src を持たないため preset、さらに無ければ安定した item id を使う。
 */
export function resolveTimelineClipName(item: TimelineClipNameInput): string {
    if (typeof item.src === 'string' && item.src.length > 0) {
        return item.src.split('/').pop() || item.src;
    }
    // params は native telop にも存在する。HTML 宣言（html が実在）に限って代表値へ使い、
    // kind:"telop" の src → preset → id という既存名解決は変えない。
    const html = item.html ?? item.payload?.html;
    const params = item.params ?? item.payload?.params;
    if (typeof html === 'string' && params && typeof params === 'object'
        && !Array.isArray(params)) {
        const first = Object.values(params as Record<string, unknown>)[0];
        if (typeof first === 'string' && first.length > 0) {
            return first;
        }
    }
    if (typeof item.preset === 'string' && item.preset.length > 0) {
        return item.preset;
    }
    return item.id;
}

export interface TimelineAudioSelection {
    kind: 'audio';
    id: string;
    audioKind: 'sfx' | 'bgm' | 'narration';
    label: string;
    outputStart: number;
    duration: number;
    gainDb?: number;
    speed?: number;
    pitchSemitones?: number;
    formant?: 'preserve' | 'shift';
    denoise?: { method: 'fft' | 'nlm'; strength: number };
    lowcutHz?: number;
    script?: string;
    fadeIn?: number;
    fadeOut?: number;
    ducking?: boolean;
    trackName: string;
    clipName: string;
}

export interface TimelineWorldSelection {
    kind: 'world';
    world: { id: string; label: string };
    stop?: { id: string; c: number[]; at: number; leave: number };
    edge?: { id: string; from: string; to: string; type: string; transition?: { kind?: string; cover?: number | null }; via?: string; carry?: string[] };
}

export type TimelineItemSelectionSnapshot =
    | TimelineCutSelection
    | TimelineOverlaySelection
    | TimelineCaptionSelection
    | TimelineLayerSelection
    | TimelineTreeItemSnapshot
    | TimelineAudioSelection;

export interface TimelineMultiSelectionSnapshot {
    kind: 'multi';
    count: number;
    /** kind 非依存の選択実体。今回の一括 write 配線は caption のみ。 */
    items: TimelineItemSelectionSnapshot[];
}

export type TimelineSelectionTarget =
    | { kind: 'cut'; index: number }
    | { kind: 'item'; id: string }
    | { kind: Exclude<TimelineItemSelectionSnapshot['kind'], 'cut'>; id: string }
    | { kind: 'world-stop'; id: string }
    | { kind: 'world-edge'; id: string };

export interface TimelineGapEndpoint {
    itemId: string;
    sourceId: string;
    label: string;
    sourcePath: string;
    kind: 'image' | 'video';
    atSeconds: number;
}
export interface TimelineGapSelection {
    kind: 'gap';
    trackId: string;
    startSeconds: number;
    endSeconds: number;
    previous?: TimelineGapEndpoint;
    next?: TimelineGapEndpoint;
    /** Bound to this snapshot, so stale asynchronous panels cannot insert a different gap. */
    createFrame: () => Promise<void>;
}

export type TimelineSelectionSnapshot =
    | TimelineItemSelectionSnapshot
    | TimelineWorldSelection
    | TimelineGapSelection
    | TimelineTransitionSelection
    | TimelineMultiSelectionSnapshot
    | undefined;

export interface CaptionChipState {
    selected: boolean;
    playing: boolean;
}

/**
 * 選択（琥珀）と再生中（accent 内枠）は別々の状態として立てる。両方 true のときは
 * 両方の形が同時に出る（= 選択が現在位置と混ざらない）。altAll は ⌥ 全体モード。
 */
export function captionChipState(
    captionId: string,
    options: { selectedIds: readonly string[]; playingId?: string | null; altAll?: boolean }
): CaptionChipState {
    return {
        selected: options.altAll === true || options.selectedIds.includes(captionId),
        playing: options.playingId === captionId
    };
}

export const CAPTION_CHIP_SELECTED_CLASS = 'akari-annotations-caption-selected';
export const CAPTION_CHIP_PLAYING_CLASS = 'akari-annotations-caption-playing';

/** state から付けるべき class 名の配列（順序は selected → playing）。 */
export function captionChipClasses(state: CaptionChipState): string[] {
    return [
        ...(state.selected ? [CAPTION_CHIP_SELECTED_CLASS] : []),
        ...(state.playing ? [CAPTION_CHIP_PLAYING_CLASS] : [])
    ];
}

/** edit.json の文書レベル audio.master をインスペクターへ運ぶスナップショット。 */
export interface TimelineAudioMasterSnapshot {
    enabled: boolean;
    denoise?: 'off' | 'std' | 'strong';
    loudnorm?: number;
    truePeakDbtp?: number;
}

type InspectorWriteOperation =
    | { kind: 'image-ai-apply'; binding: ImageAiBinding; relativePath: string; value?: never }
    | {
        kind: 'audio-clip-fx';
        id: string;
        audioKind: 'sfx' | 'bgm' | 'narration';
        field: 'speed' | 'pitch_semitones' | 'formant' | 'denoise' | 'lowcut_hz';
        value: number | string | { method: 'fft' | 'nlm'; strength: number } | null;
    }
    | {
        kind: 'item-field';
        id: string;
        path: 'transform.x' | 'transform.y' | 'transform.scale' | 'transform.scaleX' | 'transform.scaleY' | 'transform.rotate'
            | 'crop.x' | 'crop.y' | 'crop.w' | 'crop.h'
            | InspectorAdjustPath
            | 'opacity' | 'blend' | 'perspective' | 'mask' | 'maskFeather' | 'regions' | 'photo-mask' | 'photo-query' | 'photo-adopt' | 'photo-select-toggle' | 'photo-brush-toggle' | 'photo-crop-open' | 'flip.h' | 'flip.v' | 'erase'
            | 'frame.stroke.width' | 'frame.stroke.color' | 'frame.cornerRadius'
            | 'motion' | 'motion-draw' | 'animator' | 'name' | 'duration'
            | 'source.canvas.intent' | 'source.canvas.background' | `source.vars.${string}` | 'source.params' | `source.params.${string}`
            | `slot.${string}`
            | 'source.chroma_key.similarity' | 'source.chroma_key.blend';
        value: InspectorAdjustValue | Record<string, unknown> | readonly unknown[] | { corners: [number, number][] } | string | boolean | null;
    }
    | TransitionBoundaryWriteRequest
    | { kind: 'cut-speed'; index: number; value: number | null }
    | { kind: 'cut-audio-gain'; index: number; value: number | null }
    | { kind: 'cut-audio-mute'; index: number; value: boolean }
    | { kind: 'cut-transform-x'; index: number; value: number | null }
    | { kind: 'cut-transform-y'; index: number; value: number | null }
    | { kind: 'cut-scale'; index: number; value: number | null }
    | { kind: 'cut-rotate'; index: number; value: number | null }
    | { kind: 'cut-opacity'; index: number; value: number | null }
    | { kind: 'cut-framing-crop-x'; index: number; value: number | null }
    | { kind: 'cut-framing-crop-y'; index: number; value: number | null }
    | { kind: 'cut-framing-crop-w'; index: number; value: number | null }
    | { kind: 'cut-framing-crop-h'; index: number; value: number | null }
    | { kind: 'cut-framing-keyframes'; index: number; value: CutFramingKeyframe[] | null }
    | { kind: 'cut-freeze-at'; index: number; value: number | null }
    | { kind: 'cut-freeze-duration'; index: number; value: number | null }
    | { kind: 'cut-source-in'; index: number; value: number }
    | { kind: 'cut-source-out'; index: number; value: number }
    | { kind: 'layer-transform-x'; id: string; value: number | null }
    | { kind: 'layer-transform-y'; id: string; value: number | null }
    | { kind: 'layer-crop-x'; id: string; value: number | null }
    | { kind: 'layer-crop-y'; id: string; value: number | null }
    | { kind: 'layer-crop-w'; id: string; value: number | null }
    | { kind: 'layer-crop-h'; id: string; value: number | null }
    | { kind: 'layer-scale'; id: string; value: number | null }
    | { kind: 'layer-rotate'; id: string; value: number | null }
    | { kind: 'layer-opacity'; id: string; value: number | null }
    | { kind: 'layer-blend'; id: string; value: string | null }
    | { kind: 'caption-text'; id: string; value: string }
    | { kind: 'caption-run-remove'; id: string; index: number; value?: never }
    | { kind: 'caption-speaker'; id: string; value: string | null }
    | { kind: 'caption-style-color'; id: string; value: string }
    | { kind: 'caption-style-size'; id: string; value: number }
    | { kind: 'caption-style-wrap-width'; id: string; value: number }
    | { kind: 'caption-style-font-weight'; id: string; value: number }
    | { kind: 'caption-style-line-height'; id: string; value: number }
    | { kind: 'caption-style-letter-spacing'; id: string; value: number }
    | { kind: 'caption-style-font-family'; id: string; value: string }
    | { kind: 'caption-style-bg-padding'; id: string; value: number }
    | { kind: 'caption-style-shadow'; id: string; value: CaptionShadow | null }
    | { kind: 'caption-style-glow'; id: string; value: CaptionGlow | null }
    | { kind: 'caption-style-effect'; id: string; value: CaptionTextStylePatch }
    | { kind: 'caption-style-stroke-color'; id: string; value: string }
    | { kind: 'caption-style-stroke-width'; id: string; value: number }
    | { kind: 'caption-style-bg-color'; id: string; value: string }
    | { kind: 'caption-style-bg-opacity'; id: string; value: number }
    | { kind: 'caption-style-bg-radius'; id: string; value: number }
    | { kind: 'caption-style-bg-mode'; id: string; value: CaptionBackgroundMode }
    | { kind: 'caption-style-zone'; id: string; value: CaptionZone }
    | { kind: 'caption-style-my-style'; id: string; value: Record<string, unknown> }
    | { kind: 'sfx-gain'; id: string; value: number | null }
    | { kind: 'sfx-fade-in'; id: string; value: number | null }
    | { kind: 'sfx-fade-out'; id: string; value: number | null }
    | { kind: 'narration-gain'; id: string; value: number | null }
    | { kind: 'bgm-gain'; value: number | null }
    | { kind: 'bgm-fade-in'; value: number | null }
    | { kind: 'bgm-fade-out'; value: number | null }
    | { kind: 'bgm-ducking'; value: boolean | null }
    | { kind: 'bgm-duck-db'; value: number | null }
    | { kind: 'bgm-duck-attack'; value: number | null }
    | { kind: 'bgm-duck-release'; value: number | null }
    | { kind: 'sfx-ducking'; id: string; value: boolean | null }
    | { kind: 'sfx-duck-db'; id: string; value: number | null }
    | { kind: 'sfx-duck-attack'; id: string; value: number | null }
    | { kind: 'sfx-duck-release'; id: string; value: number | null }
    | {
        kind: 'audio-keyframes';
        id: string;
        audioKind: 'bgm' | 'sfx' | 'narration';
        value: EditAudioKeyframe[] | null;
    }
    | {
        kind: 'audio-auto-level';
        id: string;
        audioKind: 'bgm' | 'sfx' | 'narration';
    }
    | { kind: 'audio-master-enabled'; value: boolean }
    | { kind: 'audio-master-denoise'; value: 'off' | 'std' | 'strong' | null }
    | { kind: 'audio-master-loudnorm' | 'audio-master-true-peak'; value: number | null }
    | { kind: 'overlay-var'; id: string; name: string; value: string };

export type AudioMasterWriteRequest = Extract<
    InspectorWriteOperation,
    { kind: 'audio-master-enabled' | 'audio-master-denoise'
        | 'audio-master-loudnorm' | 'audio-master-true-peak' }
>;

/**
 * targets は複数選択の kind 非依存な一括 write 器。未指定なら各 operation の id/index が対象。
 * 現時点で複数 targets を消費するのは caption-style operation だけ。
 */
export type InspectorWriteRequest = InspectorWriteOperation & {
    targets?: readonly TimelineSelectionTarget[];
    phase?: 'draft' | 'commit' | 'cancel';
};

export interface InspectorWriteResult {
    ok: boolean;
    message?: string;
    photoCandidates?: Array<{ id: string; label: string; png: string; area?: number; score?: number }>;
    inputSha256?: string;
    photoRevision?: string;
    photoEngine?: 'apple-vision' | 'sam2.1-tiny';
    photoRegion?: Record<string, unknown>;
}

export interface TimelineKeyframeSelection {
    kind: 'keyframe';
    itemId: string;
    property: KeyframeProperty;
    times: number[];
    easing?: string;
}

export interface KeyframeControlRequest {
    action: 'write' | 'toggle' | 'previous' | 'next' | 'easing' | 'reveal';
    itemId: string;
    property: KeyframeSeatProperty;
    value?: number;
    easing?: string;
}

/**
 * インスペクターのスクラブドラッグ中に、書き込みなしでプレビューへ即時反映するための
 * ephemeral な通知。transform/opacity/crop/perspective と字幕サイズ・写真の露出を含む。
 */
export type LivePreviewTarget =
    | { kind: 'cut'; index: number }
    | { kind: 'layer'; id: string }
    | { kind: 'item'; id: string }
    | { kind: 'caption'; id: string };

export interface AdjustBypassRequest { target: LivePreviewTarget; enabled: boolean; }

export type LivePreviewField = 'x' | 'y' | 'scale' | 'scaleX' | 'scaleY' | 'rotate' | 'opacity'
        | 'crop.x' | 'crop.y' | 'crop.w' | 'crop.h'
        | `perspective.${'tl' | 'tr' | 'bl' | 'br'}.${'x' | 'y'}`
        | 'caption.size' | 'caption.lineHeight' | 'caption.letterSpacing' | 'caption.strokeWidth'
        | `adjust.basic.${string}`
        | 'shape';

export type LivePreviewRequest = {
    target: LivePreviewTarget;
    clear?: boolean;
    easing?: string;
    shapeHtml?: string;
} & ({ field: LivePreviewField; value: number; values?: never }
    | { values: Partial<Record<LivePreviewField, number>>; field?: never; value?: never });

/**
 * タイムラインでの選択状態をインスペクターへ受け渡すためのモデル。
 * 読み書きの主体はタイムラインウィジェットで、インスペクターは onChanged を購読して表示を更新する。
 */
@injectable()
export class TimelineSelectionModel {

    protected readonly onChangedEmitter = new Emitter<void>();
    readonly onChanged: Event<void> = this.onChangedEmitter.event;
    private changeScheduled = false;

    private notifyChanged(): void {
        if (this.changeScheduled) return;
        this.changeScheduled = true;
        queueMicrotask(() => {
            this.changeScheduled = false;
            this.onChangedEmitter.fire();
        });
    }

    /** The timeline whose selection is currently shown by the inspector. */
    inspectorOwner?: object;

    materialSwapTarget?: MaterialSwapTarget;
    requestMaterialSwap?: () => void;

    protected _snapshot: TimelineSelectionSnapshot;
    protected _audioMaster: TimelineAudioMasterSnapshot = { enabled: false };
    protected _treeSelection: TimelineTreeItemSelection | undefined;
    protected _keyframeSelection: TimelineKeyframeSelection | undefined;
    protected _selectedCaptionIds: readonly string[] = [];
    protected _fps = 30;

    /**
     * インスペクターからの編集要求を受け取るブリッジ。実体はタイムラインウィジェットが
     * 初期化時に代入する。
     */
    requestWrite?: (request: InspectorWriteRequest) => Promise<InspectorWriteResult>;

    /**
     * インスペクターのスクラブドラッグ中の ephemeral なライブプレビュー反映ブリッジ。
     * 実体はタイムラインウィジェットが初期化時に代入する（requestWrite と同様）。
     * 書き込みは行わない・pointerup の requestWrite とは独立。
     */
    requestLivePreview?: (request: LivePreviewRequest) => void;
    /** LUT 一覧取得。実体はタイムラインウィジェットが代入する。 */
    requestAdjustLutList?: () => Promise<string[]>;
    /** LUT 取り込み。実体はタイムラインウィジェットが代入する。 */
    requestAdjustLutImport?: (sourcePath: string) => Promise<string>;
    /** A/B バイパス通知。実体はタイムラインウィジェットが代入する。 */
    requestAdjustBypass?: (request: AdjustBypassRequest) => void;
    requestKeyframe?: (request: KeyframeControlRequest) => Promise<InspectorWriteResult>;

    get snapshot(): TimelineSelectionSnapshot {
        return this._snapshot;
    }

    set snapshot(value: TimelineSelectionSnapshot) {
        if (sameSelectionValue(this._snapshot, value)) return;
        this._snapshot = value;
        this.notifyChanged();
    }

    get audioMaster(): TimelineAudioMasterSnapshot {
        return this._audioMaster;
    }

    set audioMaster(value: TimelineAudioMasterSnapshot) {
        if (sameSelectionValue(this._audioMaster, value)) return;
        this._audioMaster = value;
        this.notifyChanged();
    }

    get treeSelection(): TimelineTreeItemSelection | undefined {
        return this._treeSelection;
    }

    set treeSelection(value: TimelineTreeItemSelection | undefined) {
        if (sameSelectionValue(this._treeSelection, value)) return;
        this._treeSelection = value;
        this.notifyChanged();
    }

    get keyframeSelection(): TimelineKeyframeSelection | undefined {
        return this._keyframeSelection;
    }

    set keyframeSelection(value: TimelineKeyframeSelection | undefined) {
        if (sameSelectionValue(this._keyframeSelection, value)) return;
        this._keyframeSelection = value;
        this.notifyChanged();
    }

    get selectedCaptionIds(): readonly string[] {
        return this._selectedCaptionIds;
    }

    set selectedCaptionIds(value: readonly string[]) {
        if (value.length === this._selectedCaptionIds.length
            && value.every((id, index) => id === this._selectedCaptionIds[index])) {
            return;
        }
        this._selectedCaptionIds = [...value];
        this.notifyChanged();
    }

    get fps(): number {
        return this._fps;
    }

    set fps(value: number) {
        if (this._fps === value) {
            return;
        }
        this._fps = value;
        this.notifyChanged();
    }
}
