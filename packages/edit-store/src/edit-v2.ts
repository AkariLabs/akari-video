import { validateShapeSource } from './shape-source-validation';
import type { AudioFadeShape } from './envelope';

export type LaneV2 = 'visual' | 'audio';

export interface OutputV2 {
    width: number;
    height: number;
    fps: number;
    look?: unknown;
    encoding?: unknown;
    [key: string]: unknown;
}

export interface EditSourceV2 {
    id: string;
    path: string;
    proxy?: string | null;
    chroma_key?: Record<string, unknown> | null;
}

/** 同じ収録の素材時刻。先頭 member を基準 (offset_sec = 0) とする。 */
export interface SyncGroupV2 {
    id: string;
    members: Array<{ source: string; offset_sec: number }>;
}

export function removeSourceFromSyncGroups<T extends { sync_groups?: SyncGroupV2[] }>(edit: T, sourceId: string): T {
    if (!edit.sync_groups?.some(group => group.members.some(member => member.source === sourceId))) return edit;
    const groups = edit.sync_groups.map(group => {
        const members = group.members.filter(member => member.source !== sourceId);
        const baseline = members[0]?.offset_sec ?? 0;
        return { ...group, members: members.map(member => ({ ...member,
            offset_sec: member.offset_sec - baseline })) };
    }).filter(group => group.members.length >= 2);
    if (groups.length) edit.sync_groups = groups;
    else delete edit.sync_groups;
    return edit;
}

/** 音声素材を 1 つの映像素材と同期させる。解除時は映像 id を省略する。 */
export function setSourceSyncGroup(edit: EditV2, audioSource: string, visualSource?: string): EditV2 {
    if (!edit.sources.some(source => source.id === audioSource)
        || (visualSource && !edit.sources.some(source => source.id === visualSource))) {
        throw new Error('同期する素材が見つかりません。');
    }
    if (visualSource === audioSource) throw new Error('同じ素材同士は同期できません。');
    const next = removeSourceFromSyncGroups(structuredClone(edit), audioSource);
    const groups = next.sync_groups ?? [];
    if (visualSource) {
        const existing = groups.find(group => group.members.some(member => member.source === visualSource));
        const previousOffset = edit.sync_groups?.find(group => group.members.some(member => member.source === audioSource)
            && group.members.some(member => member.source === visualSource))?.members
            .find(member => member.source === audioSource)?.offset_sec;
        if (existing) existing.members.push({ source: audioSource,
            offset_sec: previousOffset ?? existing.members.find(member => member.source === visualSource)!.offset_sec });
        else groups.push({ id: `sync-${visualSource}-${audioSource}`,
            members: [{ source: visualSource, offset_sec: 0 }, { source: audioSource, offset_sec: previousOffset ?? 0 }] });
    }
    if (groups.length) next.sync_groups = groups;
    else delete next.sync_groups;
    readEditV2(next);
    return next;
}

export interface TransformV2 {
    x?: number;
    y?: number;
    scale?: number;
    scaleX?: number;
    scaleY?: number;
    rotate?: number;
}

export interface CropV2 {
    x: number;
    y: number;
    w: number;
    h: number;
    rotate?: number;
    [key: string]: unknown;
}

export type EasingV2 = string;

export interface KeyframeV2 {
    /** アイテム内のローカル時間（整数フレーム、item.at を 0 とする）。 */
    t: number;
    transform?: TransformV2;
    crop?: CropV2;
    perspective?: Record<string, unknown>;
    opacity?: number;
    gain_db?: number;
    animator?: Record<string, { offset?: number; start?: number; end?: number }>;
    /** 数値の CSS 変数（例 --akari-3d-rot-y: 度）。v0 でキーを打てるのは 3D 回転の 3 本だけ。 */
    vars?: Record<string, number>;
    /** object なら "transform.x" / "opacity" / "vars.--akari-3d-rot-y" のように項目ごと。 */
    easing?: EasingV2 | Record<string, EasingV2>;
    [key: string]: unknown;
}

export interface KeyframesReferenceV2 {
    path: string;
    count: number;
}

export interface MotionV0 {
    in?: { preset: string; duration: number; ease?: string; amount?: number };
    out?: { preset: string; duration: number; ease?: string; amount?: number };
    loop?: { preset: string; period: number; ease?: string; amount?: number };
}

export interface AnimatorV0 {
    id: string;
    basis: 'chars' | 'words' | 'lines' | 'segments';
    shape: 'ramp' | 'triangle' | 'round' | 'smooth' | 'square' | 'ramp-down';
    start: number;
    end: number;
    offset: number;
    randomize?: { seed: number };
    amount: Record<string, number>;
    ease?: string;
}

export type BlendModeV2 =
    | 'normal' | 'screen' | 'multiply' | 'add' | 'difference'
    | 'darken' | 'lighten' | 'overlay' | 'hardlight' | 'softlight';

export interface MediaSourceV2 {
    kind: 'media';
    src: string;
    in: number;
    out: number;
    framing?: Record<string, unknown>;
    transition_out?: Record<string, unknown> | null;
    freeze?: Record<string, unknown> | null;
    fx?: unknown[];
    speed?: number;
    /** 埋め込み音声（speech）の音量 dB。-60〜12・省略時 0。 */
    gain_db?: number;
    /** 埋め込み音声（speech）のミュート。省略時 false。 */
    mute?: boolean;
    chroma_key?: Record<string, unknown> | null;
}

export interface AudioMediaSourceV2 {
    kind: 'media';
    src: string;
    /** 素材ファイル内のトリム開始（秒）。省略時は 0。 */
    in?: number;
    /** 素材ファイル内のトリム終端（秒）。省略時はファイル末尾。 */
    out?: number;
    speed?: number;
    pitch_semitones?: number;
    formant?: 'preserve' | 'shift';
}

export interface HtmlSourceV2 {
    kind: 'html';
    path: string;
    part?: string;
    style?: Record<string, string>;
    text?: string;
    elements?: Record<string, { style: Record<string, string> }>;
    exclude?: string[];
    derivedFrom?: string;
    vars?: Record<string, unknown>;
    params?: Record<string, string>;
}

export type ShapeKindV0 = 'rect' | 'rounded-rect' | 'ellipse' | 'line' | 'arrow' | 'speech-bubble';
export type ShapeKindV1 = ShapeKindV0 | 'path' | 'bubble';
export type ShapePaintV1 = string | {
    type: 'linear' | 'radial'; angle?: number;
    stops: Array<{ color: string; offset: number }>;
};
export type ShapeCapV1 = 'none' | 'triangle' | 'chevron' | 'bar' | 'square' | 'circle' | 'diamond';

export interface ShapeParamsV0 {
    width?: number;
    height?: number;
    fill?: ShapePaintV1;
    stroke?: ShapePaintV1;
    strokeWidth?: number;
    cornerRadius?: number;
    path?: { d: string; vb: [number, number]; rule?: 'nonzero' | 'evenodd' };
    preset?: string;
    dash?: 'solid' | 'dash' | 'dot';
    startCap?: ShapeCapV1;
    endCap?: ShapeCapV1;
    startCapScale?: number;
    endCapScale?: number;
    startCapFilled?: boolean;
    endCapFilled?: boolean;
    lineCap?: 'butt' | 'round';
    style?: 'ellipse' | 'rounded' | 'rect' | 'jagged' | 'burst' | 'cloud' | 'wobble';
    count?: number;
    depth?: number;
    jitter?: number;
    seed?: number;
    tail?: 'point' | 'dots' | 'none';
    tailAngle?: number;
    tailLength?: number;
    tailWidth?: number;
    tailCurve?: number;
}

export interface ShapeSourceV2 {
    kind: 'shape';
    shape: ShapeKindV1;
    params?: ShapeParamsV0;
}

export interface TelopSourceV2 {
    kind: 'telop';
    preset: string;
    params?: Record<string, unknown>;
    baked?: string;
    from?: string;
}

export type FilterV2 =
    | { type: 'invert' }
    | { type: 'lut'; id: string; intensity?: number }
    | { type: 'saturation'; value: number };

export interface FilterSourceV2 {
    kind: 'filter';
    filter: FilterV2;
}

export interface CanvasV0 {
    origin: 'user' | 'plan';
    durationMode: 'fixed';
    intent?: string;
    background?: { type: 'none' } | { type: 'color'; color: string };
}
export interface GroupSourceV2 { kind: 'group'; canvas?: CanvasV0 }
export type SlotExpectsKindV2 = 'video' | 'image' | 'audio' | 'part';
export interface SlotFrameV2 { x: number; y: number; w: number; h: number }
export interface SlotAudioDefaultsV2 {
    gain_db?: number;
    mute?: boolean;
    fade_in?: number;
    fade_out?: number;
    ducking?: boolean;
    duck_db?: number;
    duck_attack?: number;
    duck_release?: number;
}
export interface SlotNoteV2 { id: string; by: 'plan' | 'user' | 'agent'; text: string }
export interface SlotDependencyV2 { slot: string; as: 'first_frame' | 'last_frame' | 'reference' }
export interface SlotDraftV2 { ref: string }
export interface SlotV2 {
    intent?: string;
    expects?: {
        kind: SlotExpectsKindV2;
        aspect?: string;
        min_px?: [number, number];
        audio?: 'none' | 'optional' | 'required';
        alpha?: boolean;
        color?: 'rec709' | 'log';
    };
    role?: string;
    route?: 'shoot' | 'import' | 'author' | 'generate' | 'external' | 'undecided';
    drafts?: Record<string, SlotDraftV2>;
    frame?: SlotFrameV2;
    fit?: 'contain' | 'cover';
    on_audio?: 'mute' | 'keep' | 'split-speech';
    on_short?: 'freeze' | 'speed' | 'extend';
    on_long?: 'trim_start' | 'trim_center' | 'speed';
    look?: string;
    depends?: SlotDependencyV2[];
    notes?: SlotNoteV2[];
    from?: string;
    audio_defaults?: SlotAudioDefaultsV2;
}
/**
 * 空の仮枠の source。`src` / `in` / `out` 等は **TypeScript の型互換のためだけ**に任意で持つ
 * （audio lane の item は AudioMediaSourceV2 と同じ欄を読む既存コードを通る）。
 * edit.json の slot source にこれらのキーは現れず、readEditV2 の検証も拒否する。
 */
export interface SlotSourceV2 {
    kind: 'slot';
    standin?: string;
    /**
     * 仮枠の段階で決めた「次へのつなぎ」。media の source と同じ欄名・同じ型。
     * bindSlot が素材の source へ写し、unbindSlot が戻す（contract-2026-10-21-placeholder-v1.md §1.1）。
     */
    transition_out?: Record<string, unknown> | null;
    src?: string;
    in?: number;
    out?: number;
    speed?: number;
    pitch_semitones?: number;
    formant?: 'preserve' | 'shift';
}
export interface CaptionsSourceV2 { kind: 'captions'; path: 'captions.json'; exclude?: string[] }
export interface CaptionSourceV2 { kind: 'caption'; path: 'captions.json'; id: string }

export type SourceV2 = MediaSourceV2 | HtmlSourceV2 | ShapeSourceV2 | TelopSourceV2 | FilterSourceV2
    | GroupSourceV2 | CaptionsSourceV2 | CaptionSourceV2 | SlotSourceV2;

export interface AdjustBasicV0 {
    exposure?: number;
    contrast?: number;
    highlights?: number;
    shadows?: number;
    blacks?: number;
    whites?: number;
    temperature?: number;
    tint?: number;
    vibrance?: number;
    saturation?: number;
}

export interface AdjustLutV0 {
    lut: string;
    intensity?: number;
}

export interface AdjustCurvePointV1 { in: number; out: number }
export interface AdjustCurvesV1 { master?: AdjustCurvePointV1[]; r?: AdjustCurvePointV1[]; g?: AdjustCurvePointV1[]; b?: AdjustCurvePointV1[] }
export interface AdjustWheelV1 { r?: number; g?: number; b?: number }
export interface AdjustWheelsV1 { lift?: AdjustWheelV1; gamma?: AdjustWheelV1; gain?: AdjustWheelV1; offset?: AdjustWheelV1 }
export interface AdjustHuePointV1 { hue: number; value: number }
export interface AdjustHueCurvesV1 { hue?: AdjustHuePointV1[]; sat?: AdjustHuePointV1[]; luma?: AdjustHuePointV1[] }

export type AdjustFxV1 =
    | { id: 'vignette'; amount?: number; midpoint?: number; roundness?: number; feather?: number }
    | { id: 'blur'; px?: number }
    | { id: 'grain'; amount?: number; size?: number }
    | { id: 'sharpen'; amount?: number }
    | { id: 'glow'; intensity?: number; radius?: number; threshold?: number; warmth?: number }
    | { id: 'clarity'; amount?: number; radius?: number }
    | { id: 'dehaze'; amount?: number }
    | { id: 'denoise'; amount?: number }
    | { id: 'motion_blur'; px?: number; angle?: number };

export interface AdjustV1 {
    basic?: AdjustBasicV0;
    lut?: AdjustLutV0 | null;
    curves?: AdjustCurvesV1;
    wheels?: AdjustWheelsV1;
    hue?: AdjustHueCurvesV1;
    fx?: AdjustFxV1[];
    sections?: { basic?: boolean; lut?: boolean; curves?: boolean; wheels?: boolean; hue?: boolean; fx?: boolean };
}

/** @deprecated Use AdjustV1. */
export type AdjustV0 = AdjustV1;

export interface ItemV2Base {
    id: string;
    name?: string;
    hidden?: boolean;
    locked?: boolean;
    /** 段直下では絶対位置、子では親相対の位置（整数フレーム）。 */
    at: number;
    /** 表示・再生尺（整数フレーム）。 */
    duration: number;
    anchor?: ItemAnchorV2;
    transform?: TransformV2;
    opacity?: number;
    blend?: BlendModeV2;
    crop?: CropV2;
    adjust?: AdjustV1;
    perspective?: Record<string, unknown>;
    motion?: MotionV0;
    animator?: AnimatorV0[];
    /** inline keyframes. The lazy reference spelling is exposed as InternalItem.keyframesRef. */
    keyframes?: KeyframeV2[];
    items?: ItemV2[];
    /** placeholder-v1: 仮枠の意図・期待・作り方・メモ。埋めた後も残す。 */
    slot?: SlotV2;
}

export type MediaItemV2 = ItemV2Base & {
    source: MediaSourceV2;
    /** 同期組の端をまたぐカットで残った映像片の元の素材端と配置。 */
    cut_edge?: { in: number; out: number; at: number };
    /** この映像の間の字幕表示。省略時は通常の字幕表示に従う。 */
    captions?: 'on' | 'off';
    /** 省略時は埋め込み音声を供給。false は明示分離後の停止。 */
    audio?: false;
    /** sources[].id of a gray mask video or a still-image PNG mask. */
    mask?: string;
    maskFeather?: number;
    regions?: PhotoRegionV1[];
    erase?: PhotoEraseStrokeV2[];
    flip?: { h?: boolean; v?: boolean };
    frame?: { stroke?: { color: string; width: number }; cornerRadius?: number };
};

export interface PhotoRegionV1 {
    id: string;
    name?: string;
    maskRef: string;
    invert?: boolean;
    enabled?: boolean;
    adjust?: { basic?: Pick<AdjustBasicV0, 'exposure' | 'contrast' | 'saturation' | 'temperature'> };
    filter?: AdjustLutV0;
    blur?: number;
}

export interface PhotoEraseStrokeV2 {
    mode: 'erase' | 'restore';
    points: [number, number][];
    size: number;
    hardness: number;
}

export type ItemV2 =
    | MediaItemV2
    | (ItemV2Base & { source: HtmlSourceV2 })
    | (ItemV2Base & { source: ShapeSourceV2 })
    | (ItemV2Base & { source: TelopSourceV2 })
    | (ItemV2Base & { source: FilterSourceV2 })
    | (ItemV2Base & { source: GroupSourceV2 })
    | (ItemV2Base & { source: CaptionsSourceV2 })
    | (ItemV2Base & { source: CaptionSourceV2 })
    | (ItemV2Base & { source: SlotSourceV2 });

export type AudioRoleV2 = 'sfx' | 'narration' | 'bgm' | 'speech';

export interface NarrationProvenanceV2 {
    provider: string;
    engine?: string;
    voice?: string;
    credit?: string;
    generated_at?: string;
    [key: string]: unknown;
}

export interface AudioMediaItemV2 {
    id: string;
    name?: string;
    hidden?: boolean;
    locked?: boolean;
    /** 出力タイムライン上の絶対位置（整数フレーム）。 */
    at: number;
    /** 出力尺（整数フレーム）。0 は実尺未解決のセンチネル。 */
    duration: number;
    anchor?: ItemAnchorV2;
    /** 省略時は sfx。 */
    role?: AudioRoleV2;
    /** 同じ edit 内の visual media id。編集上の関連であり時刻・source の正本ではない。 */
    link?: string;
    /** カット前の音声片の素材端（秒）と配置（フレーム）。 */
    cut_edge?: { in: number; out: number; at: number };
    reason?: 'silence' | 'word';
    label?: string;
    /** item 単位のミュート。省略時は false。 */
    mute?: boolean;
    source: AudioMediaSourceV2 | SlotSourceV2;
    gain_db?: number;
    denoise?: { method: 'fft' | 'nlm'; strength: number };
    lowcut_hz?: number;
    keyframes?: KeyframeV2[];
    fade_in?: number;
    fade_out?: number;
    fade_in_shape?: AudioFadeShape;
    fade_out_shape?: AudioFadeShape;
    ducking?: boolean;
    duck_db?: number;
    duck_attack?: number;
    duck_release?: number;
    script?: string;
    reading?: string;
    caption_ref?: string;
    provenance?: NarrationProvenanceV2;
    /** placeholder-v1: 埋めた後も残る仮枠の情報。 */
    slot?: SlotV2;
}

export interface ItemAnchorV2 {
    caption: string;
    range?: { start: number; end: number };
    offset?: number;
    edge?: 'start' | 'end';
    attached_by?: { style_uid: string; caption: string };
    duration?: 'caption' | 'own';
}

export interface CaptionTrackContentV2 {
    from: 'captions.json';
}

export interface VisualItemsTrackV2 {
    id: string;
    lane: 'visual';
    name?: string;
    /** トラックの音声をミュート。visual は cut の埋め込み音声、audio は item を書き出し・プレビューから除外。 */
    muted?: boolean;
    target?: boolean;
    sync?: boolean;
    items: ItemV2[];
}

export interface AudioItemsTrackV2 {
    id: string;
    lane: 'audio';
    name?: string;
    /** トラックの音声をミュート。visual は cut の埋め込み音声、audio は item を書き出し・プレビューから除外。 */
    muted?: boolean;
    target?: boolean;
    sync?: boolean;
    items: AudioMediaItemV2[];
}

export type ItemsTrackV2 = VisualItemsTrackV2 | AudioItemsTrackV2;

export interface ContentTrackV2 {
    id: string;
    lane: LaneV2;
    name?: string;
    /** トラックの音声をミュート。visual は cut の埋め込み音声、audio は item を書き出し・プレビューから除外。 */
    muted?: boolean;
    target?: boolean;
    sync?: boolean;
    content: CaptionTrackContentV2;
}

export type TrackV2 = ItemsTrackV2 | ContentTrackV2;

export interface EditV2 {
    version: 2;
    output: OutputV2;
    sources: EditSourceV2[];
    sync_groups?: SyncGroupV2[];
    /** 配列順が下から上の合成 z 順。 */
    tracks: TrackV2[];
    /**
     * 旧 v2 fixture が持つ top-level audio の互換 fallback。新規の SFX / narration / BGM は
     * audio lane の items で宣言する。
     */
    audio?: unknown;
    captions?: unknown[];
    thumbnail?: Record<string, unknown>;
}

export type InternalTrackV2 = TrackV2 & {
    /** 0 が最背面。tracks の配列添字と常に一致する。 */
    z: number;
};

export interface InternalEditV2 {
    version: 2;
    output: OutputV2;
    sources: EditSourceV2[];
    sync_groups?: SyncGroupV2[];
    /** 入力順を保持した下→上のトラック列。 */
    tracks: InternalTrackV2[];
    audio?: unknown;
    captions?: unknown[];
    thumbnail?: Record<string, unknown>;
}

type UnknownRecord = Record<string, unknown>;

const BLEND_MODES = new Set<BlendModeV2>([
    'normal', 'screen', 'multiply', 'add', 'difference',
    'darken', 'lighten', 'overlay', 'hardlight', 'softlight'
]);
const ITEM_KEYS = new Set([
    'id', 'name', 'hidden', 'locked', 'reason', 'label', 'at', 'duration', 'transform', 'opacity', 'blend', 'crop', 'adjust', 'perspective',
    'motion', 'animator', 'keyframes', 'items', 'mask', 'maskFeather', 'regions', 'erase', 'flip', 'frame', 'source', 'audio', 'anchor', 'slot'
]);
const MEDIA_ITEM_KEYS = new Set([...ITEM_KEYS, 'captions', 'cut_edge']);
const AUDIO_ITEM_KEYS = new Set([
    'id', 'name', 'hidden', 'locked', 'at', 'duration', 'role', 'link', 'cut_edge', 'reason', 'label', 'mute', 'source', 'gain_db', 'keyframes',
    'fade_in', 'fade_out', 'fade_in_shape', 'fade_out_shape', 'ducking', 'duck_db', 'duck_attack', 'duck_release',
    'denoise', 'lowcut_hz', 'script', 'reading', 'caption_ref', 'provenance', 'anchor', 'slot'
]);

/**
 * edit.json v2 だけを検証して内部表現へ読む。v0/v1 の変換は意図的に扱わない。
 * tracks の配列順を保持し、各 track に z（0 = 最背面）を付ける。
 */
export function readEditV2(json: unknown): InternalEditV2 {
    const parsed = parseInput(json);
    requireRecord(parsed, 'edit.json');
    requireExactKeys(parsed, new Set(['version', 'output', 'sources', 'sync_groups', 'tracks', 'audio', 'captions', 'thumbnail']), 'edit.json');
    if (parsed.version !== 2) {
        throw invalid('edit.json.version', '2 である必要があります（v0/v1 はこの reader の対象外です）');
    }

    validateOutput(parsed.output);
    if (!Array.isArray(parsed.sources)) {
        throw invalid('edit.json.sources', '配列である必要があります');
    }
    if (!Array.isArray(parsed.tracks)) {
        throw invalid('edit.json.tracks', '配列である必要があります');
    }
    if (hasOwn(parsed, 'audio')) {
        requireRecord(parsed.audio, 'edit.json.audio');
        if (hasOwn(parsed.audio, 'duck_keys')) {
            if (!Array.isArray(parsed.audio.duck_keys)) throw invalid('edit.json.audio.duck_keys', '配列である必要があります');
            const keys = parsed.audio.duck_keys;
            if (keys.some(key => key !== 'narration' && key !== 'speech')) {
                throw invalid('edit.json.audio.duck_keys', 'narration/speech のみ指定できます');
            }
            if (new Set(keys).size !== keys.length) throw invalid('edit.json.audio.duck_keys', '重複できません');
        }
    }
    if (hasOwn(parsed, 'captions') && !Array.isArray(parsed.captions)) {
        throw invalid('edit.json.captions', '配列である必要があります');
    }
    if (hasOwn(parsed, 'thumbnail')) requireRecord(parsed.thumbnail, 'edit.json.thumbnail');

    const sourceIds = new Set<string>();
    parsed.sources.forEach((source, index) => validateEditSource(source, index, sourceIds));
    if (hasOwn(parsed, 'sync_groups')) {
        if (!Array.isArray(parsed.sync_groups)) throw invalid('edit.json.sync_groups', '配列である必要があります');
        const groupIds = new Set<string>();
        const groupedSources = new Set<string>();
        parsed.sync_groups.forEach((value, index) => {
            const path = `edit.json.sync_groups[${index}]`;
            requireRecord(value, path);
            requireExactKeys(value, new Set(['id', 'members']), path);
            requireText(value.id, `${path}.id`);
            if (groupIds.has(value.id)) throw invalid(`${path}.id`, '組 id が重複しています');
            groupIds.add(value.id);
            if (!Array.isArray(value.members) || value.members.length < 2) throw invalid(`${path}.members`, '2 素材以上が必要です');
            value.members.forEach((member, memberIndex) => {
                const memberPath = `${path}.members[${memberIndex}]`;
                requireRecord(member, memberPath);
                requireExactKeys(member, new Set(['source', 'offset_sec']), memberPath);
                requireText(member.source, `${memberPath}.source`);
                if (!sourceIds.has(member.source)) throw invalid(`${memberPath}.source`, '素材が見つかりません');
                if (groupedSources.has(member.source)) throw invalid(`${memberPath}.source`, '素材は 1 つの組にだけ入れられます');
                groupedSources.add(member.source);
                if (typeof member.offset_sec !== 'number' || !Number.isFinite(member.offset_sec)) {
                    throw invalid(`${memberPath}.offset_sec`, '有限の数値である必要があります');
                }
            });
            if (value.members[0].offset_sec !== 0) throw invalid(`${path}.members[0].offset_sec`, '基準素材は 0 です');
        });
    }
    const trackIds = new Set<string>();
    const itemIds = new Set<string>();
    parsed.tracks.forEach((track, index) => validateTrack(track, index, trackIds, itemIds, sourceIds));

    const edit = parsed as unknown as EditV2;
    return {
        version: 2,
        output: { ...edit.output },
        sources: edit.sources.map(source => ({ ...source })),
        ...(edit.sync_groups !== undefined ? { sync_groups: structuredClone(edit.sync_groups) } : {}),
        ...(edit.audio !== undefined ? { audio: edit.audio } : {}),
        ...(edit.captions !== undefined ? { captions: edit.captions } : {}),
        ...(edit.thumbnail !== undefined ? { thumbnail: { ...edit.thumbnail } } : {}),
        tracks: edit.tracks.map((track, z) => {
            if ('items' in track) {
                return {
                    ...track,
                    z,
                    items: track.items.map(item => cloneItem(item))
                } as InternalTrackV2;
            }
            return { ...track, z, content: { ...track.content } } as InternalTrackV2;
        })
    };
}

function cloneItem<T extends ItemV2 | AudioMediaItemV2>(item: T): T {
    return {
        ...item,
        ...('erase' in item && item.erase ? { erase: structuredClone(item.erase) } : {}),
        ...('flip' in item && item.flip ? { flip: { ...item.flip } } : {}),
        ...('frame' in item && item.frame ? { frame: structuredClone(item.frame) } : {}),
        source: { ...item.source },
        ...('items' in item && Array.isArray(item.items)
            ? { items: item.items.map(child => cloneItem(child)) } : {})
    } as T;
}

function parseInput(json: unknown): unknown {
    if (typeof json !== 'string') return json;
    try {
        return JSON.parse(json) as unknown;
    } catch (error) {
        throw invalid('edit.json', `JSON として読めません: ${messageOf(error)}`);
    }
}

function validateOutput(value: unknown): asserts value is OutputV2 {
    requireRecord(value, 'edit.json.output');
    requirePositiveNumber(value.width, 'edit.json.output.width');
    requirePositiveNumber(value.height, 'edit.json.output.height');
    requireInteger(value.fps, 1, 'edit.json.output.fps');
}

function validateEditSource(value: unknown, index: number, ids: Set<string>): asserts value is EditSourceV2 {
    const path = `edit.json.sources[${index}]`;
    requireRecord(value, path);
    requireExactKeys(value, new Set(['id', 'path', 'proxy', 'chroma_key']), path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `source id が重複しています: ${value.id}`);
    ids.add(value.id);
    requireText(value.path, `${path}.path`);
    if (hasOwn(value, 'proxy') && value.proxy !== null) requireText(value.proxy, `${path}.proxy`);
    if (hasOwn(value, 'chroma_key') && value.chroma_key !== null) {
        requireRecord(value.chroma_key, `${path}.chroma_key`);
    }
}

function validateTrack(
    value: unknown,
    index: number,
    trackIds: Set<string>,
    itemIds: Set<string>,
    sourceIds: Set<string>
): asserts value is TrackV2 {
    const path = `edit.json.tracks[${index}]`;
    requireRecord(value, path);
    requireExactKeys(value, new Set(['id', 'lane', 'name', 'muted', 'target', 'sync', 'items', 'content']), path);
    requireText(value.id, `${path}.id`);
    if (trackIds.has(value.id)) throw invalid(`${path}.id`, `track id が重複しています: ${value.id}`);
    trackIds.add(value.id);
    if (value.lane !== 'visual' && value.lane !== 'audio') {
        throw invalid(`${path}.lane`, 'visual または audio である必要があります');
    }
    if (hasOwn(value, 'name') && typeof value.name !== 'string') {
        throw invalid(`${path}.name`, '文字列である必要があります');
    }
    if (hasOwn(value, 'muted') && typeof value.muted !== 'boolean') {
        throw invalid(`${path}.muted`, 'boolean である必要があります');
    }
    for (const key of ['target', 'sync']) {
        if (hasOwn(value, key) && typeof value[key] !== 'boolean') {
            throw invalid(`${path}.${key}`, 'boolean である必要があります');
        }
    }
    const hasItems = hasOwn(value, 'items');
    const hasContent = hasOwn(value, 'content');
    if (hasItems === hasContent) {
        throw invalid(path, 'items と content のどちらか一方だけが必要です');
    }
    if (hasItems) {
        if (!Array.isArray(value.items)) throw invalid(`${path}.items`, '配列である必要があります');
        value.items.forEach((item, itemIndex) => {
            const itemPath = `${path}.items[${itemIndex}]`;
            if (value.lane === 'audio') validateAudioItem(item, itemPath, itemIds, sourceIds);
            else validateItem(item, itemPath, itemIds, sourceIds);
        });
        return;
    }
    requireRecord(value.content, `${path}.content`);
    requireExactKeys(value.content, new Set(['from']), `${path}.content`);
    if (value.content.from !== 'captions.json') {
        throw invalid(`${path}.content.from`, 'captions.json である必要があります');
    }
}

function validateAudioItem(
    value: unknown,
    path: string,
    ids: Set<string>,
    sourceIds: Set<string>
): asserts value is AudioMediaItemV2 {
    requireRecord(value, path);
    requireExactKeys(value, AUDIO_ITEM_KEYS, path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `item id が重複しています: ${value.id}`);
    ids.add(value.id);
    validateItemMetadata(value, path);
    if (hasOwn(value, 'anchor')) validateItemAnchor(value.anchor, `${path}.anchor`);
    requireInteger(value.at, 0, `${path}.at`);
    requireInteger(value.duration, 0, `${path}.duration`);
    if (hasOwn(value, 'role') && value.role !== 'sfx' && value.role !== 'narration' && value.role !== 'bgm' && value.role !== 'speech') {
        throw invalid(`${path}.role`, 'sfx/narration/bgm/speech のいずれかである必要があります');
    }
    if (hasOwn(value, 'link')) requireText(value.link, `${path}.link`);
    if (hasOwn(value, 'cut_edge')) validateCutEdge(value.cut_edge, `${path}.cut_edge`);
    if (hasOwn(value, 'reason') && value.reason !== 'silence' && value.reason !== 'word') throw invalid(`${path}.reason`, 'silence/word である必要があります');
    if (hasOwn(value, 'label') && typeof value.label !== 'string') throw invalid(`${path}.label`, '文字列である必要があります');
    if (hasOwn(value, 'mute') && typeof value.mute !== 'boolean') {
        throw invalid(`${path}.mute`, 'boolean である必要があります');
    }
    if (hasOwn(value, 'gain_db')) requireRange(value.gain_db, -60, 12, `${path}.gain_db`);
    if (hasOwn(value, 'denoise')) validateAudioClipDenoise(value.denoise, `${path}.denoise`);
    if (hasOwn(value, 'lowcut_hz')) requireRange(value.lowcut_hz, 0, 400, `${path}.lowcut_hz`);
    if (hasOwn(value, 'keyframes')) validateKeyframes(value.keyframes, `${path}.keyframes`, true);
    if (hasOwn(value, 'fade_in')) requireNonNegativeNumber(value.fade_in, `${path}.fade_in`);
    if (hasOwn(value, 'fade_out')) requireNonNegativeNumber(value.fade_out, `${path}.fade_out`);
    for (const field of ['fade_in_shape', 'fade_out_shape'] as const) {
        if (hasOwn(value, field) && !['linear', 'equal_power', 's_curve', 'slow'].includes(value[field] as string)) {
            throw invalid(`${path}.${field}`, 'linear/equal_power/s_curve/slow のいずれかである必要があります');
        }
    }
    if (hasOwn(value, 'ducking') && typeof value.ducking !== 'boolean') {
        throw invalid(`${path}.ducking`, 'boolean である必要があります');
    }
    if (hasOwn(value, 'duck_db')) requireRange(value.duck_db, -40, 0, `${path}.duck_db`);
    if (hasOwn(value, 'duck_attack')) requireRange(value.duck_attack, 0, 2, `${path}.duck_attack`);
    if (hasOwn(value, 'duck_release')) requireRange(value.duck_release, 0, 5, `${path}.duck_release`);
    if (hasOwn(value, 'script') && typeof value.script !== 'string') {
        throw invalid(`${path}.script`, 'string である必要があります');
    }
    if (hasOwn(value, 'reading') && typeof value.reading !== 'string') {
        throw invalid(`${path}.reading`, 'string である必要があります');
    }
    if (hasOwn(value, 'caption_ref') && (typeof value.caption_ref !== 'string' || !/^c-\d{4}$/.test(value.caption_ref))) {
        throw invalid(`${path}.caption_ref`, '字幕 id が必要です');
    }
    if (hasOwn(value, 'provenance')) validateNarrationProvenance(value.provenance, `${path}.provenance`);
    if (hasOwn(value, 'slot')) validateSlot(value.slot, `${path}.slot`);
    if (value.source !== null && typeof value.source === 'object' && !Array.isArray(value.source)
        && (value.source as UnknownRecord).kind === 'slot') validateSlotSource(value.source, `${path}.source`);
    else validateAudioMediaSource(value.source, `${path}.source`, sourceIds);
}

function validateNarrationProvenance(value: unknown, path: string): asserts value is NarrationProvenanceV2 {
    requireRecord(value, path);
    requireText(value.provider, `${path}.provider`);
    for (const key of ['engine', 'voice', 'credit', 'generated_at']) {
        if (hasOwn(value, key) && typeof value[key] !== 'string') {
            throw invalid(`${path}.${key}`, 'string である必要があります');
        }
    }
    if (value.provider === 'voicevox' && (!hasOwn(value, 'credit')
        || typeof value.credit !== 'string' || value.credit.trim().length === 0)) {
        throw invalid(`${path}.credit`, 'provider が voicevox のときは空でない文字列が必要です');
    }
}

const SLOT_KEYS = new Set([
    'intent', 'expects', 'role', 'route', 'drafts', 'frame', 'fit', 'on_audio', 'on_short', 'on_long',
    'look', 'depends', 'notes', 'from', 'audio_defaults'
]);

function validateSlot(value: unknown, path: string): asserts value is SlotV2 {
    requireRecord(value, path);
    requireExactKeys(value, SLOT_KEYS, path);
    if (hasOwn(value, 'intent') && typeof value.intent !== 'string') throw invalid(`${path}.intent`, '文字列である必要があります');
    if (hasOwn(value, 'role') && typeof value.role !== 'string') throw invalid(`${path}.role`, '文字列である必要があります');
    if (hasOwn(value, 'look')) requireText(value.look, `${path}.look`);
    if (hasOwn(value, 'from')) requireText(value.from, `${path}.from`);
    if (hasOwn(value, 'route') && !['shoot', 'import', 'author', 'generate', 'external', 'undecided'].includes(value.route as string)) {
        throw invalid(`${path}.route`, 'shoot/import/author/generate/external/undecided のいずれかである必要があります');
    }
    if (hasOwn(value, 'fit') && value.fit !== 'contain' && value.fit !== 'cover') throw invalid(`${path}.fit`, 'contain/cover である必要があります');
    if (hasOwn(value, 'on_audio') && !['mute', 'keep', 'split-speech'].includes(value.on_audio as string)) {
        throw invalid(`${path}.on_audio`, 'mute/keep/split-speech のいずれかである必要があります');
    }
    if (hasOwn(value, 'on_short') && !['freeze', 'speed', 'extend'].includes(value.on_short as string)) {
        throw invalid(`${path}.on_short`, 'freeze/speed/extend のいずれかである必要があります');
    }
    if (hasOwn(value, 'on_long') && !['trim_start', 'trim_center', 'speed'].includes(value.on_long as string)) {
        throw invalid(`${path}.on_long`, 'trim_start/trim_center/speed のいずれかである必要があります');
    }
    if (hasOwn(value, 'expects')) {
        const expects = value.expects;
        requireRecord(expects, `${path}.expects`);
        requireExactKeys(expects, new Set(['kind', 'aspect', 'min_px', 'audio', 'alpha', 'color']), `${path}.expects`);
        if (!['video', 'image', 'audio', 'part'].includes(expects.kind as string)) {
            throw invalid(`${path}.expects.kind`, 'video/image/audio/part のいずれかである必要があります');
        }
        if (hasOwn(expects, 'aspect')) requireText(expects.aspect, `${path}.expects.aspect`);
        if (hasOwn(expects, 'min_px')) {
            if (!Array.isArray(expects.min_px) || expects.min_px.length !== 2) throw invalid(`${path}.expects.min_px`, '[width, height] が必要です');
            expects.min_px.forEach((entry, index) => requirePositiveNumber(entry, `${path}.expects.min_px[${index}]`));
        }
        if (hasOwn(expects, 'audio') && !['none', 'optional', 'required'].includes(expects.audio as string)) {
            throw invalid(`${path}.expects.audio`, 'none/optional/required のいずれかである必要があります');
        }
        if (hasOwn(expects, 'alpha') && typeof expects.alpha !== 'boolean') throw invalid(`${path}.expects.alpha`, 'boolean である必要があります');
        if (hasOwn(expects, 'color') && expects.color !== 'rec709' && expects.color !== 'log') {
            throw invalid(`${path}.expects.color`, 'rec709/log である必要があります');
        }
    }
    if (hasOwn(value, 'frame')) {
        const frame = value.frame;
        requireRecord(frame, `${path}.frame`);
        requireExactKeys(frame, new Set(['x', 'y', 'w', 'h']), `${path}.frame`);
        requireRange(frame.x, 0, 1, `${path}.frame.x`);
        requireRange(frame.y, 0, 1, `${path}.frame.y`);
        requireRange(frame.w, Number.EPSILON, 1, `${path}.frame.w`);
        requireRange(frame.h, Number.EPSILON, 1, `${path}.frame.h`);
        if (frame.x + frame.w > 1 + 1e-9 || frame.y + frame.h > 1 + 1e-9) {
            throw invalid(`${path}.frame`, 'x + w / y + h は 1 以下である必要があります');
        }
    }
    if (hasOwn(value, 'drafts')) {
        requireRecord(value.drafts, `${path}.drafts`);
        for (const [route, draft] of Object.entries(value.drafts)) {
            const at = `${path}.drafts.${route}`;
            requireRecord(draft, at);
            requireExactKeys(draft, new Set(['ref']), at);
            requireText(draft.ref, `${at}.ref`);
        }
    }
    if (hasOwn(value, 'depends')) {
        if (!Array.isArray(value.depends)) throw invalid(`${path}.depends`, '配列である必要があります');
        value.depends.forEach((dependency, index) => {
            const at = `${path}.depends[${index}]`;
            requireRecord(dependency, at);
            requireExactKeys(dependency, new Set(['slot', 'as']), at);
            requireText(dependency.slot, `${at}.slot`);
            if (!['first_frame', 'last_frame', 'reference'].includes(dependency.as as string)) {
                throw invalid(`${at}.as`, 'first_frame/last_frame/reference のいずれかである必要があります');
            }
        });
    }
    if (hasOwn(value, 'notes')) {
        if (!Array.isArray(value.notes)) throw invalid(`${path}.notes`, '配列である必要があります');
        const ids = new Set<string>();
        value.notes.forEach((note, index) => {
            const at = `${path}.notes[${index}]`;
            requireRecord(note, at);
            requireExactKeys(note, new Set(['id', 'by', 'text']), at);
            requireText(note.id, `${at}.id`);
            if (ids.has(note.id)) throw invalid(`${at}.id`, 'メモ id が重複しています');
            ids.add(note.id);
            if (!['plan', 'user', 'agent'].includes(note.by as string)) throw invalid(`${at}.by`, 'plan/user/agent のいずれかである必要があります');
            if (typeof note.text !== 'string') throw invalid(`${at}.text`, '文字列である必要があります');
        });
    }
    if (hasOwn(value, 'audio_defaults')) {
        const defaults = value.audio_defaults;
        requireRecord(defaults, `${path}.audio_defaults`);
        requireExactKeys(defaults, new Set(['gain_db', 'mute', 'fade_in', 'fade_out', 'ducking', 'duck_db', 'duck_attack', 'duck_release']), `${path}.audio_defaults`);
        if (hasOwn(defaults, 'gain_db')) requireRange(defaults.gain_db, -60, 12, `${path}.audio_defaults.gain_db`);
        if (hasOwn(defaults, 'mute') && typeof defaults.mute !== 'boolean') throw invalid(`${path}.audio_defaults.mute`, 'boolean である必要があります');
        for (const key of ['fade_in', 'fade_out']) if (hasOwn(defaults, key)) requireNonNegativeNumber(defaults[key], `${path}.audio_defaults.${key}`);
        if (hasOwn(defaults, 'ducking') && typeof defaults.ducking !== 'boolean') throw invalid(`${path}.audio_defaults.ducking`, 'boolean である必要があります');
        if (hasOwn(defaults, 'duck_db')) requireRange(defaults.duck_db, -40, 0, `${path}.audio_defaults.duck_db`);
        if (hasOwn(defaults, 'duck_attack')) requireRange(defaults.duck_attack, 0, 2, `${path}.audio_defaults.duck_attack`);
        if (hasOwn(defaults, 'duck_release')) requireRange(defaults.duck_release, 0, 5, `${path}.audio_defaults.duck_release`);
    }
}

function validateSlotSource(value: unknown, path: string): asserts value is SlotSourceV2 {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['kind', 'standin', 'transition_out']), path);
    if (value.kind !== 'slot') throw invalid(`${path}.kind`, 'slot である必要があります');
    if (hasOwn(value, 'standin')) requireText(value.standin, `${path}.standin`);
    if (hasOwn(value, 'transition_out') && value.transition_out !== null) {
        requireRecord(value.transition_out, `${path}.transition_out`);
    }
}

function validateAudioMediaSource(value: unknown, path: string, sourceIds: Set<string>): asserts value is AudioMediaSourceV2 {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['kind', 'src', 'in', 'out', 'speed', 'pitch_semitones', 'formant']), path);
    if (value.kind !== 'media') throw invalid(`${path}.kind`, 'media である必要があります');
    requireText(value.src, `${path}.src`);
    if (!sourceIds.has(value.src)) throw invalid(`${path}.src`, `sources[].id に存在しません: ${value.src}`);
    if (hasOwn(value, 'in')) requireNonNegativeNumber(value.in, `${path}.in`);
    if (hasOwn(value, 'out')) {
        requireNonNegativeNumber(value.out, `${path}.out`);
        const inSeconds = hasOwn(value, 'in') ? value.in as number : 0;
        if (value.out <= inSeconds) throw invalid(path, 'audio media source は out > in である必要があります');
    }
    if (hasOwn(value, 'speed')) {
        requireRange(value.speed, 0.25, 4, `${path}.speed`);
        if (value.speed === 0.25) throw invalid(`${path}.speed`, '0.25 より大きい必要があります');
    }
    if (hasOwn(value, 'pitch_semitones')) requireRange(value.pitch_semitones, -24, 24, `${path}.pitch_semitones`);
    if (hasOwn(value, 'formant') && value.formant !== 'preserve' && value.formant !== 'shift') {
        throw invalid(`${path}.formant`, 'preserve/shift のいずれかである必要があります');
    }
}

function validateAudioClipDenoise(value: unknown, path: string): void {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['method', 'strength']), path);
    if (value.method !== 'fft' && value.method !== 'nlm') {
        throw invalid(`${path}.method`, 'fft/nlm のいずれかである必要があります');
    }
    requireRange(value.strength, 0, 1, `${path}.strength`);
}

function validateItem(
    value: unknown,
    path: string,
    ids: Set<string>,
    sourceIds: Set<string>
): asserts value is ItemV2 {
    requireRecord(value, path);
    const isMedia = value.source !== null && typeof value.source === 'object'
        && !Array.isArray(value.source) && (value.source as UnknownRecord).kind === 'media';
    requireExactKeys(value, isMedia ? MEDIA_ITEM_KEYS : ITEM_KEYS, path);
    requireText(value.id, `${path}.id`);
    if (ids.has(value.id)) throw invalid(`${path}.id`, `item id が重複しています: ${value.id}`);
    ids.add(value.id);
    validateItemMetadata(value, path);
    if (hasOwn(value, 'anchor')) validateItemAnchor(value.anchor, `${path}.anchor`);
    requireInteger(value.at, 0, `${path}.at`);
    requireInteger(value.duration, 0, `${path}.duration`);
    if (hasOwn(value, 'transform')) validateTransform(value.transform, `${path}.transform`);
    if (hasOwn(value, 'opacity')) requireRange(value.opacity, 0, 1, `${path}.opacity`);
    if (hasOwn(value, 'blend') && !BLEND_MODES.has(value.blend as BlendModeV2)) {
        throw invalid(`${path}.blend`, '未対応の blend mode です');
    }
    if (hasOwn(value, 'crop')) validateCrop(value.crop, `${path}.crop`);
    if (hasOwn(value, 'frame')) validatePhotoFrame(value.frame, `${path}.frame`, value.source);
    if (hasOwn(value, 'adjust')) validateAdjust(value.adjust, `${path}.adjust`);
    if (hasOwn(value, 'perspective')) requireRecord(value.perspective, `${path}.perspective`);
    if (hasOwn(value, 'motion')) validateMotion(value.motion, `${path}.motion`);
    if (hasOwn(value, 'animator')) validateAnimators(value.animator, `${path}.animator`);
    if (hasOwn(value, 'keyframes')) validateKeyframes(value.keyframes, `${path}.keyframes`);
    if (hasOwn(value, 'slot')) validateSlot(value.slot, `${path}.slot`);
    validateItemSource(value.source, `${path}.source`, sourceIds);
    if (hasOwn(value, 'cut_edge')) validateCutEdge(value.cut_edge, `${path}.cut_edge`);
    if (hasOwn(value, 'captions') && value.captions !== 'on' && value.captions !== 'off') {
        throw invalid(`${path}.captions`, 'on または off である必要があります');
    }
    if (value.source.kind === 'group') {
        const transforms = [value.transform, ...(Array.isArray(value.keyframes) ? value.keyframes.map(point => point.transform) : [])];
        for (const transform of transforms) {
            if (transform !== null && typeof transform === 'object' && (hasOwn(transform, 'scaleX') || hasOwn(transform, 'scaleY'))) {
                throw invalid(`${path}.transform`, 'group は scaleX / scaleY を指定できません');
            }
        }
    }
    if (hasOwn(value, 'audio')) {
        if (value.source.kind !== 'media') throw invalid(`${path}.audio`, 'media item だけが指定できます');
        if (value.audio !== false) throw invalid(`${path}.audio`, 'false である必要があります');
    }
    if (hasOwn(value, 'mask')) {
        if (value.source.kind !== 'media') throw invalid(`${path}.mask`, 'media item だけが指定できます');
        requireText(value.mask, `${path}.mask`);
        if (!sourceIds.has(value.mask)) throw invalid(`${path}.mask`, `sources[].id に存在しません: ${value.mask}`);
    }
    if (hasOwn(value, 'maskFeather')) {
        if (value.source.kind !== 'media') throw invalid(`${path}.maskFeather`, 'media item だけが指定できます');
        requireRange(value.maskFeather, 0, 100, `${path}.maskFeather`);
    }
    if (hasOwn(value, 'regions')) {
        if (value.source.kind !== 'media' || !Array.isArray(value.regions) || value.regions.length > 32)
            throw invalid(`${path}.regions`, 'media item の 32 個以下の配列である必要があります');
        const regionIds = new Set<string>();
        value.regions.forEach((region, index) => {
            const at = `${path}.regions[${index}]`;
            requireRecord(region, at);
            requireExactKeys(region, new Set(['id', 'name', 'maskRef', 'invert', 'enabled', 'adjust', 'filter', 'blur']), at);
            requireText(region.id, `${at}.id`);
            if (hasOwn(region, 'name')) requireText(region.name, `${at}.name`);
            if (regionIds.has(region.id)) throw invalid(`${at}.id`, '重複しています');
            regionIds.add(region.id);
            requireText(region.maskRef, `${at}.maskRef`);
            if (!sourceIds.has(region.maskRef)) throw invalid(`${at}.maskRef`, `sources[].id に存在しません: ${region.maskRef}`);
            for (const key of ['invert', 'enabled']) if (hasOwn(region, key) && typeof region[key] !== 'boolean') throw invalid(`${at}.${key}`, 'boolean である必要があります');
            if (hasOwn(region, 'adjust')) {
                requireRecord(region.adjust, `${at}.adjust`);
                requireExactKeys(region.adjust, new Set(['basic']), `${at}.adjust`);
                if (hasOwn(region.adjust, 'basic')) {
                    requireRecord(region.adjust.basic, `${at}.adjust.basic`);
                    requireExactKeys(region.adjust.basic, new Set(['exposure', 'contrast', 'saturation', 'temperature']), `${at}.adjust.basic`);
                    for (const key of ['exposure', 'contrast', 'saturation', 'temperature']) if (hasOwn(region.adjust.basic, key))
                        requireRange(region.adjust.basic[key], key === 'exposure' ? -3 : -1,
                            key === 'exposure' ? 3 : 1, `${at}.adjust.basic.${key}`);
                }
            }
            if (hasOwn(region, 'filter')) {
                requireRecord(region.filter, `${at}.filter`);
                requireExactKeys(region.filter, new Set(['lut', 'intensity']), `${at}.filter`);
                requireText(region.filter.lut, `${at}.filter.lut`);
                if (hasOwn(region.filter, 'intensity')) requireRange(region.filter.intensity, 0, 1, `${at}.filter.intensity`);
            }
            if (hasOwn(region, 'blur')) requireRange(region.blur, 0, 50, `${at}.blur`);
        });
    }
    if (hasOwn(value, 'erase')) {
        if (value.source.kind !== 'media' || !Array.isArray(value.erase)) throw invalid(`${path}.erase`, 'media item の配列である必要があります');
        value.erase.forEach((stroke, index) => {
            const at = `${path}.erase[${index}]`;
            requireRecord(stroke, at);
            requireExactKeys(stroke, new Set(['mode', 'points', 'size', 'hardness']), at);
            if (stroke.mode !== 'erase' && stroke.mode !== 'restore') throw invalid(`${at}.mode`, 'erase または restore が必要です');
            if (!Array.isArray(stroke.points) || stroke.points.length === 0) throw invalid(`${at}.points`, '点が必要です');
            stroke.points.forEach((point, pointIndex) => {
                if (!Array.isArray(point) || point.length !== 2) throw invalid(`${at}.points[${pointIndex}]`, '2 座標が必要です');
                requireRange(point[0], 0, 1, `${at}.points[${pointIndex}][0]`);
                requireRange(point[1], 0, 1, `${at}.points[${pointIndex}][1]`);
            });
            requireRange(stroke.size, Number.EPSILON, 1, `${at}.size`);
            requireRange(stroke.hardness, 0, 1, `${at}.hardness`);
        });
    }
    if (hasOwn(value, 'flip')) {
        if (value.source.kind !== 'media') throw invalid(`${path}.flip`, 'media item だけが指定できます');
        requireRecord(value.flip, `${path}.flip`);
        requireExactKeys(value.flip, new Set(['h', 'v']), `${path}.flip`);
        for (const axis of ['h', 'v']) if (hasOwn(value.flip, axis) && typeof value.flip[axis] !== 'boolean') throw invalid(`${path}.flip.${axis}`, 'boolean である必要があります');
    }
    if (hasOwn(value, 'items')) {
        if (!Array.isArray(value.items)) throw invalid(`${path}.items`, '配列である必要があります');
        value.items.forEach((child, index) => validateItem(child, `${path}.items[${index}]`, ids, sourceIds));
    }
}

function validateItemMetadata(value: UnknownRecord, path: string): void {
    if (hasOwn(value, 'name') && typeof value.name !== 'string') throw invalid(`${path}.name`, '文字列である必要があります');
    for (const key of ['hidden', 'locked']) {
        if (hasOwn(value, key) && typeof value[key] !== 'boolean') throw invalid(`${path}.${key}`, 'boolean である必要があります');
    }
}

function validateCutEdge(value: unknown, path: string): void {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['in', 'out', 'at']), path);
    requireNonNegativeNumber(value.in, `${path}.in`);
    requireNonNegativeNumber(value.out, `${path}.out`);
    if (value.out <= value.in) throw invalid(path, 'out > in が必要です');
    if (!Number.isInteger(value.at)) throw invalid(`${path}.at`, '整数である必要があります');
}

function validateItemAnchor(value: unknown, path: string): void {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['caption', 'range', 'offset', 'edge', 'duration', 'attached_by']), path);
    if (typeof value.caption !== 'string' || !/^c-\d{4}$/.test(value.caption)) throw invalid(`${path}.caption`, '字幕 id が必要です');
    if (hasOwn(value, 'range')) {
        requireRecord(value.range, `${path}.range`);
        requireExactKeys(value.range, new Set(['start', 'end']), `${path}.range`);
        requireNonNegativeNumber(value.range.start, `${path}.range.start`);
        requireNonNegativeNumber(value.range.end, `${path}.range.end`);
        if (value.range.end <= value.range.start) throw invalid(`${path}.range`, 'end > start が必要です');
    }
    if (hasOwn(value, 'offset') && !Number.isInteger(value.offset)) throw invalid(`${path}.offset`, '整数が必要です');
    if (hasOwn(value, 'edge') && value.edge !== 'start' && value.edge !== 'end') throw invalid(`${path}.edge`, 'start/end が必要です');
    if (hasOwn(value, 'duration') && value.duration !== 'caption' && value.duration !== 'own') throw invalid(`${path}.duration`, 'caption/own が必要です');
    if (hasOwn(value, 'attached_by')) validateAttachedBy(value.attached_by, `${path}.attached_by`);
}

function validateAttachedBy(value: unknown, path: string): void {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['style_uid', 'caption']), path);
    requireText(value.style_uid, `${path}.style_uid`);
    if (typeof value.caption !== 'string' || !/^c-\d{4}$/.test(value.caption)) throw invalid(`${path}.caption`, '字幕 id が必要です');
}

function validateItemSource(value: unknown, path: string, sourceIds: Set<string>): asserts value is SourceV2 {
    requireRecord(value, path);
    switch (value.kind) {
        case 'media':
            requireExactKeys(value, new Set([
                'kind', 'src', 'in', 'out', 'framing', 'transition_out', 'freeze', 'fx', 'speed', 'chroma_key', 'gain_db', 'mute'
            ]), path);
            requireText(value.src, `${path}.src`);
            if (!sourceIds.has(value.src)) throw invalid(`${path}.src`, `sources[].id に存在しません: ${value.src}`);
            requireNonNegativeNumber(value.in, `${path}.in`);
            requireNonNegativeNumber(value.out, `${path}.out`);
            if (value.out <= value.in) throw invalid(path, 'media source は out > in である必要があります');
            for (const key of ['framing', 'transition_out', 'freeze', 'chroma_key']) {
                if (hasOwn(value, key) && value[key] !== null) requireRecord(value[key], `${path}.${key}`);
            }
            if (hasOwn(value, 'fx') && !Array.isArray(value.fx)) throw invalid(`${path}.fx`, '配列である必要があります');
            if (hasOwn(value, 'speed')) requirePositiveNumber(value.speed, `${path}.speed`);
            if (hasOwn(value, 'gain_db')) requireRange(value.gain_db, -60, 12, `${path}.gain_db`);
            if (hasOwn(value, 'mute') && typeof value.mute !== 'boolean') throw invalid(`${path}.mute`, 'boolean である必要があります');
            return;
        case 'html':
            requireExactKeys(value, new Set(['kind', 'path', 'part', 'style', 'text', 'elements', 'exclude', 'derivedFrom', 'vars', 'params']), path);
            requireText(value.path, `${path}.path`);
            for (const key of ['part', 'derivedFrom']) if (hasOwn(value, key)) requireText(value[key], `${path}.${key}`);
            if (hasOwn(value, 'text') && typeof value.text !== 'string') throw invalid(`${path}.text`, '文字列である必要があります');
            if (hasOwn(value, 'style')) validateStringMap(value.style, `${path}.style`);
            if (hasOwn(value, 'elements')) {
                requireRecord(value.elements, `${path}.elements`);
                for (const [address, override] of Object.entries(value.elements)) {
                    if (!/^[#.][^\s\[\]]+\[(0|[1-9]\d*)\]$/.test(address)) throw invalid(`${path}.elements.${address}`, '要素の番地が不正です');
                    requireRecord(override, `${path}.elements.${address}`);
                    requireExactKeys(override, new Set(['style']), `${path}.elements.${address}`);
                    if (!hasOwn(override, 'style')) throw invalid(`${path}.elements.${address}.style`, 'style が必要です');
                    validateStringMap(override.style, `${path}.elements.${address}.style`);
                }
            }
            if (hasOwn(value, 'exclude')) validateStringList(value.exclude, `${path}.exclude`);
            if (hasOwn(value, 'vars')) requireRecord(value.vars, `${path}.vars`);
            if (hasOwn(value, 'params')) {
                requireRecord(value.params, `${path}.params`);
                for (const [name, text] of Object.entries(value.params)) {
                    if (typeof text !== 'string') throw invalid(`${path}.params.${name}`, '文字列である必要があります');
                }
            }
            return;
        case 'shape':
            validateShapeSource(value,path);
            return;
        case 'telop':
            requireExactKeys(value, new Set(['kind', 'preset', 'params', 'baked', 'from']), path);
            requireText(value.preset, `${path}.preset`);
            if (hasOwn(value, 'params')) requireRecord(value.params, `${path}.params`);
            if (hasOwn(value, 'baked')) requireText(value.baked, `${path}.baked`);
            if (hasOwn(value, 'from')) requireText(value.from, `${path}.from`);
            return;
        case 'filter':
            requireExactKeys(value, new Set(['kind', 'filter']), path);
            validateFilter(value.filter, `${path}.filter`);
            return;
        case 'group':
            requireExactKeys(value, new Set(['kind', 'canvas']), path);
            if (hasOwn(value, 'canvas')) {
                requireRecord(value.canvas, `${path}.canvas`);
                requireExactKeys(value.canvas, new Set(['origin', 'durationMode', 'intent', 'background']), `${path}.canvas`);
                if (value.canvas.origin !== 'user' && value.canvas.origin !== 'plan') throw invalid(`${path}.canvas.origin`, 'user / plan を指定してください');
                if (value.canvas.durationMode !== 'fixed') throw invalid(`${path}.canvas.durationMode`, 'fixed を指定してください');
                if (hasOwn(value.canvas, 'intent') && typeof value.canvas.intent !== 'string') throw invalid(`${path}.canvas.intent`, '文字列である必要があります');
                if (hasOwn(value.canvas, 'background')) {
                    requireRecord(value.canvas.background, `${path}.canvas.background`);
                    requireExactKeys(value.canvas.background, new Set(['type', 'color']), `${path}.canvas.background`);
                    if (value.canvas.background.type === 'color') {
                        if (typeof value.canvas.background.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.canvas.background.color)) throw invalid(`${path}.canvas.background.color`, '#RRGGBB で指定してください');
                    } else if (value.canvas.background.type !== 'none' || hasOwn(value.canvas.background, 'color')) throw invalid(`${path}.canvas.background`, 'none または color を指定してください');
                }
            }
            return;
        case 'captions':
            requireExactKeys(value, new Set(['kind', 'path', 'exclude']), path);
            if (value.path !== 'captions.json') throw invalid(`${path}.path`, 'captions.json である必要があります');
            if (hasOwn(value, 'exclude')) validateStringList(value.exclude, `${path}.exclude`);
            return;
        case 'caption':
            requireExactKeys(value, new Set(['kind', 'path', 'id']), path);
            if (value.path !== 'captions.json') throw invalid(`${path}.path`, 'captions.json である必要があります');
            requireText(value.id, `${path}.id`);
            return;
        case 'slot':
            validateSlotSource(value, path);
            return;
        default:
            throw invalid(`${path}.kind`, 'media/html/telop/filter/group/captions/caption/slot のいずれかである必要があります');
    }
}

function validateStringMap(value: unknown, path: string): void {
    requireRecord(value, path);
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry !== 'string') throw invalid(`${path}.${key}`, '文字列である必要があります');
    }
}

function validateStringList(value: unknown, path: string): void {
    if (!Array.isArray(value)) throw invalid(path, '配列である必要があります');
    const seen = new Set<string>();
    value.forEach((entry, index) => {
        requireText(entry, `${path}[${index}]`);
        if (seen.has(entry)) throw invalid(path, `値が重複しています: ${entry}`);
        seen.add(entry);
    });
}

function validateFilter(value: unknown, path: string): asserts value is FilterV2 {
    requireRecord(value, path);
    switch (value.type) {
        case 'invert':
            requireExactKeys(value, new Set(['type']), path);
            return;
        case 'lut':
            requireExactKeys(value, new Set(['type', 'id', 'intensity']), path);
            requireText(value.id, `${path}.id`);
            if (hasOwn(value, 'intensity')) requireRange(value.intensity, 0, 1, `${path}.intensity`);
            return;
        case 'saturation':
            requireExactKeys(value, new Set(['type', 'value']), path);
            requireRange(value.value, 0, 3, `${path}.value`);
            return;
        default:
            throw invalid(`${path}.type`, 'invert/lut/saturation のいずれかである必要があります');
    }
}

function validateTransform(value: unknown, path: string): asserts value is TransformV2 {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotate']), path);
    for (const key of ['x', 'y', 'rotate']) {
        if (hasOwn(value, key)) requireNumber(value[key], `${path}.${key}`);
    }
    for (const key of ['scale', 'scaleX', 'scaleY']) {
        if (hasOwn(value, key)) requirePositiveNumber(value[key], `${path}.${key}`);
    }
}

function validateCrop(value: unknown, path: string): asserts value is CropV2 {
    requireRecord(value, path);
    for (const key of ['x', 'y']) requireRange(value[key], 0, 1, `${path}.${key}`);
    for (const key of ['w', 'h']) {
        requireRange(value[key], 0, 1, `${path}.${key}`);
        if (value[key] === 0) throw invalid(`${path}.${key}`, '0 より大きい必要があります');
    }
    if (hasOwn(value, 'rotate')) requireRange(value.rotate, -45, 45, `${path}.rotate`);
}

function validatePhotoFrame(value: unknown, path: string, source: unknown): void {
    if (!source || typeof source !== 'object' || (source as { kind?: string }).kind !== 'media') {
        throw invalid(path, 'media item だけが指定できます');
    }
    requireRecord(value, path);
    requireExactKeys(value, new Set(['stroke', 'cornerRadius']), path);
    if (hasOwn(value, 'cornerRadius')) requireRange(value.cornerRadius, 0, 100, `${path}.cornerRadius`);
    if (hasOwn(value, 'stroke')) {
        requireRecord(value.stroke, `${path}.stroke`);
        requireExactKeys(value.stroke, new Set(['color', 'width']), `${path}.stroke`);
        if (typeof value.stroke.color !== 'string' || !/^#[0-9a-fA-F]{6}$/u.test(value.stroke.color)) {
            throw invalid(`${path}.stroke.color`, '#RRGGBB である必要があります');
        }
        requireRange(value.stroke.width, 0, 100, `${path}.stroke.width`);
    }
}

function validateAdjust(value: unknown, path: string): asserts value is AdjustV1 {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['basic', 'lut', 'sections', 'curves', 'wheels', 'hue', 'fx']), path);
    if (hasOwn(value, 'fx')) {
        const fxPath = path + '.fx';
        if (!Array.isArray(value.fx) || value.fx.length > 8) {
            throw invalid(fxPath, 'adjust.fx.structure: must be an array of at most 8 effects');
        }
        const ranges: Record<string, Record<string, [number, number]>> = {
            vignette: { amount: [-1, 1], midpoint: [0, 1], roundness: [-1, 1], feather: [0, 1] },
            blur: { px: [0, 50] },
            grain: { amount: [0, 1], size: [0.5, 4] },
            sharpen: { amount: [0, 1] },
            glow: { intensity: [0, 1], radius: [0, 100], threshold: [0, 1], warmth: [-1, 1] },
            clarity: { amount: [-1, 1], radius: [1, 50] },
            dehaze: { amount: [-1, 1] },
            denoise: { amount: [0, 1] },
            motion_blur: { px: [0, 100], angle: [-180, 180] },
        };
        const seen = new Set<string>();
        for (const [index, fx] of value.fx.entries()) {
            const at = fxPath + '[' + index + ']';
            requireRecord(fx, at);
            if (typeof fx.id !== 'string' || !hasOwn(ranges, fx.id)) {
                throw invalid(at + '.id', 'adjust.fx.id: unknown effect id');
            }
            if (seen.has(fx.id)) throw invalid(at + '.id', 'adjust.fx.duplicate-id: ' + fx.id);
            seen.add(fx.id);
            const params = ranges[fx.id];
            requireExactKeys(fx, new Set(['id', ...Object.keys(params)]), at);
            for (const [key, [min, max]] of Object.entries(params)) {
                if (hasOwn(fx, key)) requireRange(fx[key], min, max, at + '.' + key);
            }
        }
    }
    for (const section of ['curves', 'hue']) {
        if (!hasOwn(value, section)) continue;
        const channels = value[section];
        const sectionPath = `${path}.${section}`;
        requireRecord(channels, sectionPath);
        const axis = section === 'curves' ? 'in' : 'hue';
        const output = section === 'curves' ? 'out' : 'value';
        const minimum = section === 'curves' ? 2 : 1;
        requireExactKeys(channels, new Set(section === 'curves' ? ['master', 'r', 'g', 'b'] : ['hue', 'sat', 'luma']), sectionPath);
        for (const [channel, points] of Object.entries(channels)) {
            const channelPath = `${sectionPath}.${channel}`;
            if (!Array.isArray(points) || points.length < minimum || points.length > 16) {
                throw invalid(channelPath, `${minimum} から 16 点の配列である必要があります`);
            }
            let previous = -Infinity;
            for (const [index, point] of points.entries()) {
                const pointPath = `${channelPath}[${index}]`;
                requireRecord(point, pointPath);
                requireExactKeys(point, new Set([axis, output]), pointPath);
                requireRange(point[axis], 0, 1, `${pointPath}.${axis}`);
                requireRange(point[output], 0, 1, `${pointPath}.${output}`);
                if ((point[axis] as number) <= previous) throw invalid(`${pointPath}.${axis}`, '狭義単調増加である必要があります');
                previous = point[axis] as number;
            }
        }
    }
    if (hasOwn(value, 'wheels')) {
        requireRecord(value.wheels, `${path}.wheels`);
        const ranges: Record<string, number> = { lift: 0.25, gamma: 0.5, gain: 0.5, offset: 0.1 };
        requireExactKeys(value.wheels, new Set(Object.keys(ranges)), `${path}.wheels`);
        for (const [wheel, channels] of Object.entries(value.wheels)) {
            const wheelPath = `${path}.wheels.${wheel}`;
            requireRecord(channels, wheelPath);
            requireExactKeys(channels, new Set(['r', 'g', 'b']), wheelPath);
            for (const [channel, amount] of Object.entries(channels)) requireRange(amount, -ranges[wheel], ranges[wheel], `${wheelPath}.${channel}`);
        }
    }
    if (hasOwn(value, 'basic')) {
        requireRecord(value.basic, `${path}.basic`);
        const basicKeys = new Set([
            'exposure', 'contrast', 'highlights', 'shadows', 'blacks', 'whites',
            'temperature', 'tint', 'vibrance', 'saturation'
        ]);
        requireExactKeys(value.basic, basicKeys, `${path}.basic`);
        for (const key of basicKeys) {
            if (!hasOwn(value.basic, key)) continue;
            const [minimum, maximum] = key === 'exposure' ? [-3, 3] : [-1, 1];
            requireRange(value.basic[key], minimum, maximum, `${path}.basic.${key}`);
        }
    }
    if (hasOwn(value, 'lut') && value.lut !== null) {
        requireRecord(value.lut, `${path}.lut`);
        requireExactKeys(value.lut, new Set(['lut', 'intensity']), `${path}.lut`);
        requireText(value.lut.lut, `${path}.lut.lut`);
        if (hasOwn(value.lut, 'intensity')) requireRange(value.lut.intensity, 0, 1, `${path}.lut.intensity`);
    }
    if (hasOwn(value, 'sections')) {
        requireRecord(value.sections, `${path}.sections`);
        const sectionKeys = new Set(['basic', 'lut', 'curves', 'wheels', 'hue', 'fx']);
        requireExactKeys(value.sections, sectionKeys, `${path}.sections`);
        for (const key of sectionKeys) {
            if (hasOwn(value.sections, key) && typeof value.sections[key] !== 'boolean') {
                throw invalid(`${path}.sections.${key}`, 'boolean である必要があります');
            }
        }
    }
}

const EASINGS = new Set([
    'linear', 'ease-in-out', 'in-quad', 'out-quad', 'in-out-quad', 'in-cubic', 'out-cubic',
    'in-out-cubic', 'in-quart', 'out-quart', 'in-out-quart', 'in-expo', 'out-expo', 'in-out-expo',
    'in-back', 'out-back', 'in-out-back', 'out-bounce', 'out-elastic', 'hold'
]);
const CUBIC_BEZIER = /^cubic-bezier\(\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*,\s*-?(?:\d+(?:\.\d+)?|\.\d+)\s*\)$/;

function validateEasing(value: unknown, path: string): void {
    const validateOne = (entry: unknown, entryPath: string) => {
        if (typeof entry !== 'string' || (!EASINGS.has(entry) && !CUBIC_BEZIER.test(entry))) {
            throw invalid(entryPath, '未対応の easing です');
        }
    };
    if (typeof value === 'string') return validateOne(value, path);
    requireRecord(value, path);
    for (const [key, entry] of Object.entries(value)) validateOne(entry, `${path}.${key}`);
}

function validateKeyframes(
    value: unknown,
    path: string,
    audio = false
): asserts value is KeyframeV2[] | KeyframesReferenceV2 {
    if (!Array.isArray(value)) {
        requireRecord(value, path);
        requireExactKeys(value, new Set(['path', 'count']), path);
        requireText(value.path, `${path}.path`);
        if (!/^motion\/.+\.json$/.test(value.path)) throw invalid(`${path}.path`, 'motion/ 配下の JSON である必要があります');
        requireInteger(value.count, 2, `${path}.count`);
        return;
    }
    if (!Array.isArray(value) || value.length < 2) throw invalid(path, '2 要素以上の配列である必要があります');
    value.forEach((entry, index) => {
        const itemPath = `${path}[${index}]`;
        requireRecord(entry, itemPath);
        requireInteger(entry.t, 0, `${itemPath}.t`);
        if (audio) {
            if (!hasOwn(entry, 'gain_db')) throw invalid(`${itemPath}.gain_db`, 'audio keyframe に必要です');
            requireRange(entry.gain_db, -60, 12, `${itemPath}.gain_db`);
        }
        if (hasOwn(entry, 'transform')) validateTransform(entry.transform, `${itemPath}.transform`);
        if (hasOwn(entry, 'crop')) validateCrop(entry.crop, `${itemPath}.crop`);
        if (hasOwn(entry, 'perspective')) requireRecord(entry.perspective, `${itemPath}.perspective`);
        if (hasOwn(entry, 'opacity')) requireRange(entry.opacity, 0, 1, `${itemPath}.opacity`);
        if (hasOwn(entry, 'vars')) {
            requireRecord(entry.vars, `${itemPath}.vars`);
            for (const [name, number] of Object.entries(entry.vars)) {
                if (!/^--[A-Za-z0-9_-]+$/.test(name)) throw invalid(`${itemPath}.vars.${name}`, '-- で始まる CSS 変数名である必要があります');
                if (typeof number !== 'number' || !Number.isFinite(number)) throw invalid(`${itemPath}.vars.${name}`, '有限の数値である必要があります');
            }
        }
        if (hasOwn(entry, 'animator')) {
            requireRecord(entry.animator, `${itemPath}.animator`);
            for (const [id, state] of Object.entries(entry.animator)) {
                requireRecord(state, `${itemPath}.animator.${id}`);
                requireExactKeys(state, new Set(['offset', 'start', 'end']), `${itemPath}.animator.${id}`);
                if (hasOwn(state, 'offset')) requireRange(state.offset, -1, 1, `${itemPath}.animator.${id}.offset`);
                for (const key of ['start', 'end']) if (hasOwn(state, key)) requireRange(state[key], 0, 1, `${itemPath}.animator.${id}.${key}`);
            }
        }
        if (hasOwn(entry, 'easing')) validateEasing(entry.easing, `${itemPath}.easing`);
    });
}

function validateMotion(value: unknown, path: string): void {
    requireRecord(value, path);
    requireExactKeys(value, new Set(['in', 'out', 'loop']), path);
    for (const slot of ['in', 'out', 'loop']) {
        if (!hasOwn(value, slot)) continue;
        const entry = value[slot];
        requireRecord(entry, `${path}.${slot}`);
        requireExactKeys(entry, new Set(['preset', slot === 'loop' ? 'period' : 'duration', 'ease', 'amount']), `${path}.${slot}`);
        requireText(entry.preset, `${path}.${slot}.preset`);
        requireInteger(entry[slot === 'loop' ? 'period' : 'duration'], slot === 'loop' ? 1 : 0, `${path}.${slot}.${slot === 'loop' ? 'period' : 'duration'}`);
        if (hasOwn(entry, 'ease')) validateEasing(entry.ease, `${path}.${slot}.ease`);
        if (hasOwn(entry, 'amount')) requireNumber(entry.amount, `${path}.${slot}.amount`);
    }
}

function validateAnimators(value: unknown, path: string): void {
    if (!Array.isArray(value)) throw invalid(path, '配列である必要があります');
    value.forEach((entry, index) => {
        const entryPath = `${path}[${index}]`;
        requireRecord(entry, entryPath);
        requireExactKeys(entry, new Set(['id', 'basis', 'shape', 'start', 'end', 'offset', 'randomize', 'amount', 'ease']), entryPath);
        requireText(entry.id, `${entryPath}.id`);
        if (!['chars', 'words', 'lines', 'segments'].includes(String(entry.basis))) throw invalid(`${entryPath}.basis`, '未対応の basis です');
        if (!['ramp', 'triangle', 'round', 'smooth', 'square', 'ramp-down'].includes(String(entry.shape))) throw invalid(`${entryPath}.shape`, '未対応の shape です');
        requireRange(entry.start, 0, 1, `${entryPath}.start`);
        requireRange(entry.end, 0, 1, `${entryPath}.end`);
        requireRange(entry.offset, -1, 1, `${entryPath}.offset`);
        if (hasOwn(entry, 'randomize')) {
            requireRecord(entry.randomize, `${entryPath}.randomize`);
            requireExactKeys(entry.randomize, new Set(['seed']), `${entryPath}.randomize`);
            if (!Number.isInteger(entry.randomize.seed)) throw invalid(`${entryPath}.randomize.seed`, '整数である必要があります');
        }
        requireRecord(entry.amount, `${entryPath}.amount`);
        requireExactKeys(entry.amount, new Set(['x', 'y', 'scale', 'rotate', 'opacity', 'letterSpacing', 'blur']), `${entryPath}.amount`);
        for (const [key, amount] of Object.entries(entry.amount)) {
            if (key === 'opacity') requireRange(amount, -1, 1, `${entryPath}.amount.opacity`);
            else requireNumber(amount, `${entryPath}.amount.${key}`);
        }
        if (hasOwn(entry, 'ease')) validateEasing(entry.ease, `${entryPath}.ease`);
    });
}

function requireRecord(value: unknown, path: string): asserts value is UnknownRecord {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw invalid(path, 'object である必要があります');
    }
}

function hasOwn(value: object, key: PropertyKey): boolean {
    return Object.prototype.hasOwnProperty.call(value, key);
}

const UNKNOWN_KEY_GUIDANCE: Readonly<Record<string, string>> = {
    emphasis_words: '語レベル演出は captions.json のトップレベル emphasis_words[] へ移してください（契約 contract-2026-08-23-captions-emphasis-words-v0.md）',
};

const DEFAULT_UNKNOWN_KEY_GUIDANCE = 'このキーは v2 の語彙にありません。手で編集した場合は取り除くか、.akari/backup/ の原本から復元してください';

function requireExactKeys(value: UnknownRecord, allowed: Set<string>, path: string): void {
    const unknown = Object.keys(value).filter(key => !allowed.has(key));
    if (unknown.length > 0) {
        const guidance = unknown
            .map(key => `${key}: ${UNKNOWN_KEY_GUIDANCE[key] ?? DEFAULT_UNKNOWN_KEY_GUIDANCE}`)
            .join(' / ');
        throw invalid(path, `未定義キーを使用できません: ${unknown.join(', ')}。案内: ${guidance}`);
    }
}

function requireText(value: unknown, path: string): asserts value is string {
    if (typeof value !== 'string' || value.trim().length === 0) throw invalid(path, '空でない文字列である必要があります');
}

function requireNumber(value: unknown, path: string): asserts value is number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid(path, '有限数である必要があります');
}

function requirePositiveNumber(value: unknown, path: string): asserts value is number {
    requireNumber(value, path);
    if (value <= 0) throw invalid(path, '0 より大きい必要があります');
}

function requireNonNegativeNumber(value: unknown, path: string): asserts value is number {
    requireNumber(value, path);
    if (value < 0) throw invalid(path, '0 以上である必要があります');
}

function requireInteger(value: unknown, minimum: number, path: string): asserts value is number {
    if (!Number.isInteger(value) || (value as number) < minimum) {
        throw invalid(path, `${minimum} 以上の整数である必要があります`);
    }
}

function requireRange(value: unknown, minimum: number, maximum: number, path: string): asserts value is number {
    requireNumber(value, path);
    if (value < minimum || value > maximum) throw invalid(path, `${minimum}..${maximum} の範囲である必要があります`);
}

function invalid(path: string, message: string): Error {
    return new Error(`edit.json v2 が不正です (${path}): ${message}`);
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
