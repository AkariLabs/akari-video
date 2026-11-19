/**
 * 仮枠 v1（contract-2026-10-21-placeholder-v1.md）の中核。
 *
 * 空の仮枠は葉の `source.kind: "slot"`、仮枠の情報は item 直下の `slot` 欄が持つ。
 * 埋める操作は `bindSlot` 1 本で、UI の drop（planSlotDrop / swapPlannedSlot）と
 * 差し替え（replaceMaterial）は同じ関数を通る。純関数で I/O しない。
 * 素材の寸法・尺・音声の有無・色は呼び手が `probe` で渡す。
 */

import type {
    AudioMediaItemV2,
    AudioMediaSourceV2,
    EditV2,
    HtmlSourceV2,
    MediaItemV2,
    MediaSourceV2,
    SlotFrameV2,
    SlotV2
} from './edit-v2';
import { locate, type EditableEditV2, type ItemLocation } from './tree-ops';
import { splitCutAudio } from './cut-audio-split-ops';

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

const VIDEO_EXTENSION = /\.(mp4|mov|m4v|webm|mkv|avi|mts|m2ts)$/iu;
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/iu;
const AUDIO_EXTENSION = /\.(wav|mp3|m4a|aac|flac|ogg|opus|aiff?)$/iu;
const SLOT_NAME_KIND = /\[(video|image|audio)\]$/u;

function diagnostic(
    severity: SlotDiagnostic['severity'], code: string, message: string,
    itemId?: string, path?: string
): SlotDiagnostic {
    return { severity, code, message, ...(itemId ? { itemId } : {}), ...(path ? { path } : {}) };
}

/** 状態は欄を持たず導出する（contract §3）。 */
export function slotState(item: { locked?: boolean; source?: { kind?: string; standin?: string } } | undefined): SlotState {
    if (!item) return 'empty';
    if (item.locked === true) return 'locked';
    if (item.source?.kind === 'slot') {
        return typeof item.source.standin === 'string' && item.source.standin.trim().length > 0 ? 'draft' : 'empty';
    }
    return 'filled';
}

/** `expects.kind` を優先し、無いときだけ名前末尾 `[video]` / `[image]` / `[audio]` に落ちる。 */
export function slotExpectsKind(item: { name?: string; slot?: SlotV2; source?: { kind?: string } } | undefined):
    'video' | 'image' | 'audio' | 'part' | undefined {
    const declared = item?.slot?.expects?.kind;
    if (declared) return declared;
    const suffix = SLOT_NAME_KIND.exec(item?.name ?? '')?.[1];
    return suffix === 'video' || suffix === 'image' || suffix === 'audio' ? suffix : undefined;
}

export function mediaKindOfPath(path: string | undefined): 'video' | 'image' | 'audio' | undefined {
    if (!path) return undefined;
    if (AUDIO_EXTENSION.test(path)) return 'audio';
    if (IMAGE_EXTENSION.test(path)) return 'image';
    if (VIDEO_EXTENSION.test(path)) return 'video';
    return undefined;
}

function round(value: number): number {
    return Number(value.toFixed(6));
}

function ensureSource(edit: EditV2, path: string): string {
    const existing = edit.sources.find(source => source.path === path);
    if (existing) return existing.id;
    let serial = 1;
    while (edit.sources.some(source => source.id === `src-${serial}`)) serial++;
    edit.sources.push({ id: `src-${serial}`, path });
    return `src-${serial}`;
}

function durationOf(probe: SlotProbe | undefined): number | undefined {
    const value = probe?.durationSeconds;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

interface ResolvedTiming {
    in: number;
    out: number;
    freeze?: { at_sec: number; duration_sec: number } | null;
    speed?: number;
}

/**
 * 枠の尺が正（contract §1-b 2）。短い / 長い素材は方針欄で解決し、
 * 既にある `in` を 0 に上書きしない。
 */
export function resolveSlotTiming(options: {
    frameSeconds: number;
    inSeconds: number;
    actualSeconds?: number;
    onShort?: SlotV2['on_short'];
    onLong?: SlotV2['on_long'];
}): ResolvedTiming {
    const { frameSeconds } = options;
    const inSeconds = Math.max(0, options.inSeconds);
    const actual = options.actualSeconds;
    if (actual === undefined) return { in: inSeconds, out: round(inSeconds + frameSeconds) };
    const available = Math.max(0, actual - inSeconds);
    if (available + 1e-6 < frameSeconds) {
        const onShort = options.onShort ?? 'freeze';
        if (onShort === 'speed') {
            const speed = available > 0 ? round(available / frameSeconds) : 1;
            return { in: inSeconds, out: round(inSeconds + available), speed: Math.max(0.01, speed) };
        }
        if (onShort === 'extend') return { in: inSeconds, out: round(inSeconds + frameSeconds) };
        const freezeDuration = round(frameSeconds - available);
        const out = round(inSeconds + available);
        return {
            in: inSeconds,
            out,
            freeze: freezeDuration > 1e-6 ? { at_sec: out, duration_sec: freezeDuration } : null
        };
    }
    if (available > frameSeconds + 1e-6) {
        const onLong = options.onLong ?? 'trim_start';
        if (onLong === 'speed') {
            return { in: inSeconds, out: round(inSeconds + available), speed: round(available / frameSeconds) };
        }
        if (onLong === 'trim_center') {
            const start = inSeconds + (available - frameSeconds) / 2;
            return { in: round(start), out: round(start + frameSeconds) };
        }
        return { in: inSeconds, out: round(inSeconds + frameSeconds) };
    }
    return { in: inSeconds, out: round(inSeconds + frameSeconds) };
}

interface DerivedGeometry {
    transform?: { x: number; y: number; scale: number };
    crop?: { x: number; y: number; w: number; h: number; rotate: number };
    warning?: string;
}

/**
 * `frame` + `fit` から transform / crop を導出する（contract §1-b 3）。
 * `frame` が無ければ何もせず、既存の挙動（全面 contain）に任せる。
 * 出力座標 0..1 の箱は `output.width / height` の px へ直す。
 */
export function deriveSlotGeometry(options: {
    frame?: SlotFrameV2;
    fit?: 'contain' | 'cover';
    probe?: SlotProbe;
    output: { width: number; height: number; geometry?: unknown };
}): DerivedGeometry {
    const { frame, probe, output } = options;
    if (!frame) return {};
    const width = probe?.width;
    const height = probe?.height;
    if (!width || !height || !(width > 0) || !(height > 0)) {
        return { warning: 'frame を導出するには素材の実寸 (probe.width / probe.height) が必要です' };
    }
    const boxWidth = frame.w * output.width;
    const boxHeight = frame.h * output.height;
    if (!(boxWidth > 0) || !(boxHeight > 0)) return { warning: 'frame の幅・高さが 0 です' };
    const fit = Math.min(output.width / width, output.height / height);
    const fittedWidth = width * fit;
    const fittedHeight = height * fit;
    const centerX = round((frame.x + frame.w / 2 - 0.5) * output.width);
    const centerY = round((frame.y + frame.h / 2 - 0.5) * output.height);
    const cover = options.fit === 'cover';
    const sourceBasis = cover || output.geometry === 'source';
    if (!cover) {
        const ratio = Math.min(boxWidth / fittedWidth, boxHeight / fittedHeight);
        const scale = sourceBasis
            ? Math.min(boxWidth / width, boxHeight / height)
            : ratio;
        return { transform: { x: centerX, y: centerY, scale: round(Math.max(Number.EPSILON, scale)) } };
    }
    // cover: 箱の縦横比へ素材を切り、切り窓の外は出さない（crop は layer-style の素材座標）。
    const sourceAspect = width / height;
    const boxAspect = boxWidth / boxHeight;
    let cropWidth = 1;
    let cropHeight = 1;
    if (boxAspect > sourceAspect) cropHeight = sourceAspect / boxAspect;
    else cropWidth = boxAspect / sourceAspect;
    const crop = {
        x: round((1 - cropWidth) / 2), y: round((1 - cropHeight) / 2),
        w: round(cropWidth), h: round(cropHeight), rotate: 0
    };
    const scale = Math.max(boxWidth / (width * cropWidth), boxHeight / (height * cropHeight));
    return { transform: { x: centerX, y: centerY, scale: round(Math.max(Number.EPSILON, scale)) }, crop };
}

function slotOf(item: { slot?: SlotV2 }): SlotV2 {
    return item.slot ?? {};
}

function checkFit(
    edit: EditV2, item: { id: string; name?: string; slot?: SlotV2; source?: { kind?: string } },
    material: SlotMaterial, probe: SlotProbe | undefined, lane: 'visual' | 'audio',
    diagnostics: SlotDiagnostic[]
): boolean {
    const expects = item.slot?.expects;
    const expected = expects?.kind ?? slotExpectsKind(item);
    const actual = material.kind === 'html' || material.kind === 'part'
        ? 'part' : lane === 'audio' && material.kind === 'media' ? mediaKindOfPath(material.path) : mediaKindOfPath(material.path);
    const actualKind = material.kind === 'media' ? (actual ?? (probe?.width && probe?.height ? 'image' : undefined)) : 'part';
    if (expected === 'audio' && lane !== 'audio') {
        diagnostics.push(diagnostic('error', 'slot.lane-mismatch', '音の仮枠は audio lane のトラックに置いてください', item.id));
        return false;
    }
    if (expected === 'audio' && actualKind !== 'audio') {
        diagnostics.push(diagnostic('error', 'slot.kind-mismatch', `expects.kind=audio ですが素材は ${actualKind ?? '不明'} です`, item.id));
        return false;
    }
    if (expected === 'part' && actualKind !== 'part') {
        diagnostics.push(diagnostic('error', 'slot.kind-mismatch', `expects.kind=part ですが素材は ${actualKind ?? '不明'} です`, item.id));
        return false;
    }
    if ((expected === 'video' || expected === 'image') && actualKind !== expected) {
        diagnostics.push(diagnostic('error', 'slot.kind-mismatch', `expects.kind=${expected} ですが素材は ${actualKind ?? '不明'} です`, item.id));
        return false;
    }
    if (expects?.aspect && probe?.width && probe?.height) {
        const expectedAspect = parseAspect(expects.aspect);
        const actualAspect = probe.width / probe.height;
        if (expectedAspect && Math.abs(actualAspect - expectedAspect) / expectedAspect > 0.02) {
            diagnostics.push(diagnostic('warning', 'slot.aspect-mismatch',
                `expects.aspect=${expects.aspect} ですが素材は ${probe.width}x${probe.height} です`, item.id));
        }
    }
    if (expects?.min_px && probe?.width && probe?.height) {
        if (probe.width < expects.min_px[0] || probe.height < expects.min_px[1]) {
            diagnostics.push(diagnostic('warning', 'slot.min-px',
                `expects.min_px=${expects.min_px.join('x')} に足りません（${probe.width}x${probe.height}）`, item.id));
        }
    }
    if (expects?.alpha === true && probe?.alpha !== true) {
        diagnostics.push(diagnostic('warning', 'slot.alpha-missing', 'expects.alpha=true ですが素材にアルファがありません', item.id));
    }
    if (expects?.color && probe?.color && expects.color !== probe.color) {
        diagnostics.push(diagnostic('warning', 'slot.color-mismatch',
            `expects.color=${expects.color} ですが素材は ${probe.color} です`, item.id));
    }
    if (expects?.audio === 'required' && probe?.hasAudio !== true) {
        diagnostics.push(diagnostic('warning', 'slot.audio-required', 'expects.audio=required ですが素材に音声がありません', item.id));
    }
    if (expects?.audio === 'none' && probe?.hasAudio === true) {
        diagnostics.push(diagnostic('warning', 'slot.audio-unexpected', 'expects.audio=none ですが素材に音声があります', item.id));
    }
    void edit;
    return true;
}

function parseAspect(value: string): number | undefined {
    const match = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/u.exec(value.trim());
    if (!match) return undefined;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? width / height : undefined;
}

function buildMediaSource(
    edit: EditV2, path: string, kind: 'video' | 'image' | 'audio', frameSeconds: number,
    previousSource: Record<string, unknown> | undefined,
    slot: SlotV2, probe: SlotProbe | undefined, diagnostics: SlotDiagnostic[], itemId: string
): MediaSourceV2 | AudioMediaSourceV2 {
    const sourceId = ensureSource(edit, path);
    const inSeconds = previousSource?.kind === 'media' && typeof previousSource.in === 'number'
        ? Math.max(0, previousSource.in) : 0;
    const actual = kind === 'image' ? undefined : durationOf(probe);
    if (kind !== 'image' && actual === undefined) {
        diagnostics.push(diagnostic('warning', 'slot.probe-missing',
            '素材の実尺が渡されていないため、枠の尺で out を決めました', itemId));
    }
    const timing = resolveSlotTiming({
        frameSeconds,
        inSeconds,
        actualSeconds: kind === 'image' ? undefined : actual,
        onShort: slot.on_short,
        onLong: slot.on_long
    });
    // 旧 replaceMaterial と同じく、差し替えで意味の変わらない素材側の設定は引き継ぐ
    // （framing・mute・gain_db・fx 等）。時間の欄は下で上書きする。
    const carried: Record<string, unknown> = previousSource?.kind === 'media'
        ? { ...previousSource } : { kind: 'media' };
    for (const key of ['kind', 'src', 'in', 'out', 'freeze', 'speed']) delete carried[key];
    if (kind === 'audio') {
        for (const key of ['framing', 'transition_out', 'fx', 'mute', 'gain_db', 'chroma_key']) delete carried[key];
    } else if (kind === 'image') {
        for (const key of ['mute', 'pitch_semitones', 'formant']) delete carried[key];
    } else {
        for (const key of ['pitch_semitones', 'formant']) delete carried[key];
    }
    // frame を持つ仮枠は transform / crop が位置を決める。古い framing は残さない。
    if (slot.frame) delete carried.framing;
    // 仮枠の source に transition_out があればそれが正（素材側の指定より優先しない = 上書きする）。
    // null も「明示的に無し」として写す。仮枠が未指定なら素材側の値をそのまま残す。
    if (kind !== 'audio' && previousSource?.kind === 'slot'
        && Object.prototype.hasOwnProperty.call(previousSource, 'transition_out')) {
        carried.transition_out = structuredClone(previousSource.transition_out);
    }
    const resolved = {
        ...carried,
        kind: 'media' as const, src: sourceId, in: timing.in, out: timing.out,
        ...(kind === 'audio' ? {} : { ...(timing.freeze !== undefined ? { freeze: timing.freeze } : {}) }),
        ...(timing.speed !== undefined ? { speed: timing.speed } : {})
    };
    return resolved as MediaSourceV2 | AudioMediaSourceV2;
}

function applyAudioDefaults(
    item: MediaItemV2 | AudioMediaItemV2 | Record<string, unknown>, lane: 'visual' | 'audio',
    defaults: SlotV2['audio_defaults']
): void {
    if (!defaults) return;
    const target = item as Record<string, unknown>;
    if (lane === 'audio') {
        if (defaults.gain_db !== undefined) target.gain_db = defaults.gain_db;
        if (defaults.mute !== undefined) target.mute = defaults.mute;
        if (defaults.fade_in !== undefined) target.fade_in = defaults.fade_in;
        if (defaults.fade_out !== undefined) target.fade_out = defaults.fade_out;
        if (defaults.ducking !== undefined) target.ducking = defaults.ducking;
        if (defaults.duck_db !== undefined) target.duck_db = defaults.duck_db;
        if (defaults.duck_attack !== undefined) target.duck_attack = defaults.duck_attack;
        if (defaults.duck_release !== undefined) target.duck_release = defaults.duck_release;
        return;
    }
    const source = target.source;
    if (!source || typeof source !== 'object') return;
    const sourceRecord = source as Record<string, unknown>;
    if (defaults.gain_db !== undefined) sourceRecord.gain_db = defaults.gain_db;
    if (defaults.mute !== undefined) sourceRecord.mute = defaults.mute;
}

/**
 * 仮枠を素材で埋める唯一の入口。
 * 1. 適合検査 2. 時間の解決 3. 空間の解決 4. 音の関連 5. 参照更新。
 * `slot` 欄・id・トラック・尺は変えず、`source` だけを素材へ差し替える。
 */
export function bindSlot(edit: EditV2, input: BindSlotInput): BindSlotResult {
    const diagnostics: SlotDiagnostic[] = [];
    const document = structuredClone(edit) as EditV2;
    const location = locate(document as unknown as EditableEditV2, input.itemId);
    if (!location) {
        diagnostics.push(diagnostic('error', 'slot.item-missing', `item が見つかりません: ${input.itemId}`, input.itemId));
        return { edit: document, diagnostics };
    }
    const { item, track } = location;
    const slot = slotOf(item as { slot?: SlotV2 });
    const probe = { ...(input.material.probe ?? {}), ...(input.probe ?? {}) };
    const path = input.material.path;
    if ((input.material.kind === 'media' || input.material.kind === 'html') && !path) {
        diagnostics.push(diagnostic('error', 'slot.material-path-missing', '素材パスがありません', input.itemId));
        return { edit: document, diagnostics };
    }
    if (!checkFit(document, item as { id: string; name?: string; slot?: SlotV2 }, input.material, probe, track.lane, diagnostics)) {
        return { edit: document, diagnostics };
    }

    const fps = Number(document.output.fps);
    if (!(fps > 0)) {
        diagnostics.push(diagnostic('error', 'slot.invalid-fps', 'output.fps が正の数ではありません', input.itemId));
        return { edit: document, diagnostics };
    }
    const frameSeconds = item.duration / fps;
    const previousSource = (item as unknown as { source?: Record<string, unknown> }).source;
    const materialKind = input.material.kind === 'media'
        ? (mediaKindOfPath(path) ?? (probe.width && probe.height ? 'image' : 'video'))
        : input.material.kind;

    if (track.lane === 'visual' && materialKind === 'audio') {
        diagnostics.push(diagnostic('error', 'slot.lane-mismatch', '音の素材は audio lane のトラックへ置いてください', item.id));
        return { edit: document, diagnostics };
    }
    if (materialKind === 'html') {
        const html: HtmlSourceV2 = {
            kind: 'html', path: path!,
            ...(input.material.part !== undefined ? { part: input.material.part } : {})
        };
        (item as { source: unknown }).source = html;
    } else if (materialKind === 'image' || materialKind === 'video' || materialKind === 'audio') {
        const source = buildMediaSource(document, path!, materialKind, frameSeconds, previousSource, slot, probe, diagnostics, item.id);
        (item as { source: unknown }).source = source;
        if (materialKind !== 'audio') {
            const geometry = deriveSlotGeometry({ frame: slot.frame, fit: slot.fit, probe, output: document.output });
            if (geometry.warning) diagnostics.push(diagnostic('warning', 'slot.frame-unresolved', geometry.warning, item.id));
            if (geometry.transform) (item as { transform?: unknown }).transform = geometry.transform;
            if (geometry.crop) (item as { crop?: unknown }).crop = geometry.crop;
        }
    } else {
        diagnostics.push(diagnostic('error', 'slot.material-unsupported', `未対応の素材種別です: ${materialKind}`, input.itemId));
        return { edit: document, diagnostics };
    }

    // 音の関連。visual の埋め込み音声は audio:false で止め、分離は cut-audio-split と同じ形にする。
    // `on_audio` が宣言されていない仮枠では、item の既存の音の欄（audio:false など）を触らない。
    // 宣言があるときだけ、その方針で音を変える（非仮枠の差し替えは replaceMaterial が別経路で守る）。
    const visualItem = item as unknown as MediaItemV2;
    if (track.lane === 'visual' && (materialKind === 'video' || materialKind === 'image')) {
        const onAudio = slot.on_audio;
        if (onAudio === 'split-speech') {
            if (materialKind === 'image') {
                diagnostics.push(diagnostic('warning', 'slot.split-image', '画像素材は音声を分離できません', item.id));
            } else {
                try {
                    const split = splitCutAudio(document, { cutId: item.id, hasAudio: probe.hasAudio });
                    applyToEdit(document, split.document);
                } catch (error) {
                    diagnostics.push(diagnostic('warning', 'slot.split-blocked',
                        `音声を分離できませんでした: ${error instanceof Error ? error.message : String(error)}`, item.id));
                    visualItem.audio = false;
                }
            }
        } else if (onAudio === 'mute') {
            visualItem.audio = false;
        } else if (onAudio === 'keep') {
            delete (visualItem as { audio?: false }).audio;
        }
    }

    if (true) {
        const bound = locate(document as unknown as EditableEditV2, item.id);
        if (bound) {
            applyAudioDefaults(bound.item as unknown as Record<string, unknown>, track.lane, slot.audio_defaults);
            if (track.lane === 'visual' && slot.look !== undefined) {
                const current = (bound.item as { adjust?: { lut?: unknown } }).adjust;
                if (!current?.lut) {
                    (bound.item as { adjust?: unknown }).adjust = {
                        ...(current ?? {}),
                        lut: { lut: slot.look }
                    };
                }
            }
            // split で作られた関連 audio item にも音の既定値を写す。
            if (track.lane === 'visual' && slot.audio_defaults) {
                for (const audioTrack of document.tracks) {
                    if (audioTrack.lane !== 'audio' || !('items' in audioTrack)) continue;
                    for (const audio of audioTrack.items) {
                        if (audio.link === item.id) {
                            applyAudioDefaults(audio as unknown as Record<string, unknown>, 'audio', slot.audio_defaults);
                        }
                    }
                }
            }
        }
    }
    return { edit: document, diagnostics };
}

function applyToEdit(target: EditV2, source: EditV2): void {
    target.sources = source.sources;
    target.tracks = source.tracks;
    target.sync_groups = source.sync_groups;
}

/** 素材を抜いて空の仮枠へ戻す（使い回しの入口）。slot 欄はそのまま残す。 */
export function unbindSlot(edit: EditV2, options: { itemId: string }): UnbindSlotResult {
    const diagnostics: SlotDiagnostic[] = [];
    const document = structuredClone(edit) as EditV2;
    const location = locate(document as unknown as EditableEditV2, options.itemId);
    if (!location) {
        diagnostics.push(diagnostic('error', 'slot.item-missing', `item が見つかりません: ${options.itemId}`, options.itemId));
        return { edit: document, diagnostics };
    }
    const item = location.item as unknown as Record<string, unknown>;
    const source = item.source as { kind?: string } | undefined;
    if (source?.kind === 'slot') return { edit: document, diagnostics };
    // 仮枠へ戻すときは、束縛時に素材へ写した transition_out を slot の source へ戻す（往復）。
    const transitionOut = source?.kind === 'media'
        && Object.prototype.hasOwnProperty.call(source, 'transition_out')
        ? structuredClone((source as { transition_out?: unknown }).transition_out) : undefined;
    item.source = {
        kind: 'slot',
        ...(transitionOut !== undefined ? { transition_out: transitionOut } : {})
    };
    // 素材に付いていた音の欄は空の仮枠には置けない（schema が拒否する）。
    for (const key of ['audio', 'gain_db', 'mute', 'fade_in', 'fade_out', 'ducking',
        'duck_db', 'duck_attack', 'duck_release', 'provenance', 'script', 'reading']) {
        delete item[key];
    }
    return { edit: document, diagnostics };
}

// ---------------------------------------------------------------------------
// UI の drop / 差し替え（既存 API の互換層。実体はすべて bindSlot）
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

export interface MaterialSwapTarget {
    itemId: string;
    kind: 'audio' | 'visual';
    currentRelativePath: string;
}

export function locateSwapItem(doc: EditV2, itemId: string): ItemLocation | undefined {
    return locate(doc as unknown as EditableEditV2, itemId);
}

function sourcePathOf(doc: EditV2, src: unknown): string | undefined {
    return doc.sources.find(source => source.id === src)?.path;
}

export function planSlotDrop(doc: EditV2, slotId: string, kind: 'audio' | 'video' | 'image'):
    { action: 'insert' | 'swap' | 'reject'; reason?: string } {
    const found = locateSwapItem(doc, slotId);
    if (!found) return { action: 'insert' };
    const item = found.item as unknown as Row;
    const source = item.source as Row | undefined;
    const planCanvas = source?.kind === 'group' && (source.canvas as Row | undefined)?.origin === 'plan';
    // 種別の検査は仮枠（空の枠・埋めた枠・plan 枠）だけ。分岐点 567dbf132 と同じく、
    // 名前の末尾が `[video]` などの通常のキャンバスグループは insert のままにする。
    const isSlotItem = source?.kind === 'slot' || planCanvas || item.slot !== undefined;
    const expected = isSlotItem
        ? slotExpectsKind(item as { name?: string; slot?: SlotV2; source?: { kind?: string } })
        : undefined;
    if (expected && expected !== 'part' && expected !== kind) {
        return { action: 'reject', reason: 'slot media kind differs' };
    }
    if (source?.kind === 'slot') {
        return { action: typeof source.standin === 'string' && source.standin ? 'swap' : 'insert' };
    }
    if (planCanvas) {
        const children = Array.isArray(item.items) ? item.items as Row[] : [];
        if (kind === 'audio') return { action: 'reject', reason: 'visual slot requires video or image' };
        if (children.length === 0) return { action: 'insert' };
        if (children.length !== 1 || (children[0].source as Row | undefined)?.kind !== 'media') {
            return { action: 'reject', reason: 'slot has multiple items' };
        }
        const previous = sourcePathOf(doc, (children[0].source as Row).src);
        const previousKind = mediaKindOfPath(previous);
        return previousKind === kind ? { action: 'swap' } : { action: 'reject', reason: 'slot media kind differs' };
    }
    if (source?.kind !== 'media') return { action: 'insert' };
    const current = mediaKindOfPath(sourcePathOf(doc, source.src));
    if (kind === 'audio') return found.track.lane === 'audio' ? { action: 'swap' } : { action: 'reject', reason: 'visual slot requires video or image' };
    if (current && current !== kind) return { action: 'reject', reason: 'slot media kind differs' };
    return { action: 'swap' };
}

export function swapPlannedSlot(doc: EditV2, options: {
    slotId: string; relativePath: string; kind: 'video' | 'image'; actualDurationS?: number;
}): { doc: EditV2; short: boolean } {
    if (planSlotDrop(doc, options.slotId, options.kind).action !== 'swap') throw new Error('slot kind mismatch');
    const found = locateSwapItem(doc, options.slotId);
    if (!found) throw new Error('slot kind mismatch');
    const item = found.item as unknown as Row;
    const source = item.source as Row | undefined;
    if (source?.kind === 'group' && (source.canvas as Row | undefined)?.origin === 'plan') {
        // 旧 plan 枠（group + canvas.origin plan、子 1 件 media）は、分岐点と同じく
        // グループを保ったまま子の media だけを差し替える。グループ自身を media にしない。
        const next = structuredClone(doc) as EditV2;
        const slot = locateSwapItem(next, options.slotId)!.item as unknown as Row;
        const fps = Number(next.output.fps);
        if (!(fps > 0)) throw new Error('fps が不正です');
        const sources = next.sources as unknown as Row[];
        let replacement = sources.find(entry => entry.path === options.relativePath);
        if (!replacement) {
            let serial = 1;
            while (sources.some(entry => entry.id === `src-${serial}`)) serial++;
            replacement = { id: `src-${serial}`, path: options.relativePath };
            sources.push(replacement);
        }
        const child = (slot.items as Row[])[0];
        const seconds = Number(slot.duration) / fps;
        const short = options.kind === 'video' && Number.isFinite(options.actualDurationS)
            && options.actualDurationS! < seconds;
        child.at = 0;
        child.duration = slot.duration;
        child.source = {
            ...(child.source as Row),
            src: replacement.id, in: 0,
            out: options.kind === 'image' ? seconds : Math.min(options.actualDurationS ?? seconds, seconds),
            freeze: short
                ? { at_sec: options.actualDurationS, duration_sec: seconds - options.actualDurationS! }
                : null
        };
        return { doc: next, short };
    }
    const frameSeconds = Number(found.item.duration) / Number(doc.output.fps);
    const result = bindSlot(doc, {
        itemId: options.slotId,
        material: { kind: 'media', path: options.relativePath,
            probe: { durationSeconds: options.actualDurationS } }
    });
    const short = options.kind === 'video' && Number.isFinite(options.actualDurationS)
        && options.actualDurationS! < frameSeconds;
    return { doc: result.edit, short };
}

/**
 * 既存 UI の差し替え入口。
 *
 * - 仮枠（`slot` 欄）で `on_audio` を明示している item だけ `bindSlot` を通し、その音の方針を適用する。
 * - それ以外（仮枠を使わない既存の media item と、`on_audio` 未宣言の仮枠）は、統合前の
 *   `replaceMaterial` と同じ結果にする: `source` だけを差し替え、`in: 0`・`freeze: null` に戻し、
 *   item の `audio` などは保つ。尺の規則も分岐点と同じ（画像=窓の尺 / 動画=実尺と窓の短い方 /
 *   音声=次の葉の手前まで）。
 */
export function replaceMaterial(doc: EditV2, options: {
    itemId: string; relativePath: string; kind: 'audio' | 'image' | 'video'; actualDurationS?: number;
}): EditV2 {
    const target = materialSwapTarget(doc, options.itemId);
    const found = locateSwapItem(doc, options.itemId);
    if (!target || !found || (target.kind === 'audio') !== (options.kind === 'audio')) {
        throw new Error('差し替えの対象ではありません');
    }
    if (found.track.locked) throw new Error('ロックされたトラックは差し替えできません');
    if (!options.relativePath) throw new Error('素材パスがありません');
    const fps = Number(doc.output?.fps ?? 30);
    if (!Number.isFinite(fps) || fps <= 0) throw new Error('fps が不正です');
    if (options.kind !== 'image') {
        const actual = options.actualDurationS;
        if (!Number.isFinite(actual) || actual! <= 0) throw new Error('素材の尺が取得できません');
    }
    const slot = (found.item as unknown as { slot?: SlotV2 }).slot;
    if (slot !== undefined && Object.prototype.hasOwnProperty.call(slot, 'on_audio')) {
        const result = bindSlot(doc, {
            itemId: options.itemId,
            material: { kind: 'media', path: options.relativePath,
                probe: { durationSeconds: options.actualDurationS } }
        });
        const error = result.diagnostics.find(entry => entry.severity === 'error');
        if (error) throw new Error(error.message);
        return result.edit;
    }
    return replaceMaterialLikeBaseline(doc, options, fps);
}

/** 分岐点 `567dbf132` の `replaceMaterial` と同じ結果にする（非仮枠の差し替え）。 */
function replaceMaterialLikeBaseline(doc: EditV2, options: {
    itemId: string; relativePath: string; kind: 'audio' | 'image' | 'video'; actualDurationS?: number;
}, fps: number): EditV2 {
    const next = structuredClone(doc) as EditV2;
    const found = locateSwapItem(next, options.itemId)!;
    const sources = next.sources as unknown as Row[];
    let source = sources.find(entry => entry.path === options.relativePath);
    if (!source) {
        let serial = 1;
        while (sources.some(entry => entry.id === `src-${serial}`)) serial++;
        source = { id: `src-${serial}`, path: options.relativePath };
        sources.push(source);
    }
    const patchSource: Row = { src: source.id, in: 0, freeze: null };
    let duration: number | undefined;
    if (options.kind === 'image') {
        patchSource.out = Number(found.item.duration) / fps;
        patchSource.mute = null;
        patchSource.speed = null;
    } else if (options.kind === 'audio') {
        const foundAt = absoluteItemAt(found);
        const starts: number[] = [];
        const visit = (items: Row[], offset: number): void => {
            for (const entry of items) {
                const at = offset + Number(entry.at ?? 0);
                if (Array.isArray(entry.items)) visit(entry.items as Row[], at);
                else if (entry.id !== options.itemId && at >= foundAt) starts.push(at);
            }
        };
        visit(found.track.items as unknown as Row[], 0);
        const nextStart = Math.min(Infinity, ...starts);
        const frames = Math.min(Math.max(1, Math.floor(options.actualDurationS! * fps)), nextStart - foundAt);
        if (frames <= 0) throw new Error('次のクリップと重なります');
        duration = frames;
        patchSource.out = Math.min(options.actualDurationS!, frames / fps);
    } else {
        const plan = planReplacement({
            actualDurationS: options.actualDurationS!,
            cutsDurationS: Number(found.item.duration) / fps
        });
        patchSource.out = plan.out;
        patchSource.freeze = plan.freeze;
    }
    const target = found.item as unknown as Row;
    const previousSource = (target.source ?? {}) as Row;
    const merged: Row = { ...previousSource };
    for (const [key, value] of Object.entries(patchSource)) {
        if (value === null || value === undefined) delete merged[key];
        else merged[key] = structuredClone(value);
    }
    target.source = merged;
    if (duration !== undefined) target.duration = duration;
    return next;
}

function absoluteItemAt(location: ItemLocation): number {
    return location.ancestors.reduce((sum, parent) => sum + Number((parent as { at?: number }).at ?? 0), 0)
        + Number((location.item as { at?: number }).at ?? 0);
}

export function materialSwapTarget(doc: EditV2 | undefined, itemId: string): MaterialSwapTarget | undefined {
    if (!doc || !itemId) return undefined;
    const found = locateSwapItem(doc, itemId);
    if (!found) return undefined;
    const source = found.item.source as { kind?: string; src?: string } | undefined;
    if (source?.kind !== 'media') return undefined;
    const path = sourcePathOf(doc, source.src);
    if (typeof path !== 'string') return undefined;
    if (found.track.lane === 'audio') {
        const role = (found.item as { role?: string }).role;
        return role === 'bgm' ? undefined : { itemId, kind: 'audio', currentRelativePath: path };
    }
    if (found.track.lane !== 'visual') return undefined;
    const kind = mediaKindOfPath(path);
    const broll = /(?:^|\/)assets\/(broll|still)\//u.test(path);
    return kind === 'image' || (kind === 'video' && broll)
        ? { itemId, kind: 'visual', currentRelativePath: path } : undefined;
}

/** 既存の `planReplacement` と同じ秒数規則（互換のため残す）。 */
export function planReplacement({ actualDurationS, cutsDurationS }: { actualDurationS: number; cutsDurationS: number }): {
    in: number; out: number; freeze: { at_sec: number; duration_sec: number } | null; mismatch_s: number; warn: boolean;
} {
    if (!Number.isFinite(actualDurationS) || actualDurationS < 0 || !Number.isFinite(cutsDurationS) || cutsDurationS <= 0) {
        throw new Error('尺が不正です');
    }
    const round = (value: number): number => Number(value.toFixed(6));
    const mismatch_s = round(Math.abs(actualDurationS - cutsDurationS));
    const shorter = actualDurationS < cutsDurationS;
    return { in: 0, out: round(shorter ? actualDurationS : cutsDurationS),
        freeze: shorter ? { at_sec: round(actualDurationS), duration_sec: round(cutsDurationS - actualDurationS) } : null,
        mismatch_s, warn: mismatch_s > 0.5 };
}
