import { slotState, type SlotState, type SlotV2 } from '@akari-video/edit-store';
import type { SlotRoute } from './slot-creation';

/**
 * 仮枠の右パネル（contract-2026-10-21-placeholder-v1.md §10 画面）の純関数。
 *
 * - 状態は欄を持たず edit-store の `slotState` で導出する（§1.2）
 * - 作り方（route）ごとの色はモック（explainers/2026-10-21-placeholder-panel.html）の 5 色
 * - パネルの欄 → edit.json の `slot` 欄への写しは `slotPanelPatch` 1 本
 *
 * DOM・Theia に依存しない。文言は i18n キーだけを持ち、`t()` は呼び手が当てる。
 */

/** 5 列 + 手持ち（import）。`import` は既存の route 語彙（edit-v2.ts の SlotV2.route）。 */
export const SLOT_ROUTE_ORDER: readonly SlotRoute[] =
    ['shoot', 'import', 'author', 'generate', 'external', 'undecided'];

export interface SlotRouteInfo {
    readonly route: SlotRoute;
    readonly labelKey: string;
    /** タイムラインの点線・パネルの見出しに使う色。 */
    readonly color: string;
}

export const SLOT_ROUTES: readonly SlotRouteInfo[] = [
    { route: 'shoot', labelKey: 'annotations.slotPanel.label.routeShoot', color: '#a8b4c3' },
    { route: 'import', labelKey: 'annotations.slotPanel.label.routeImport', color: '#a8b4c3' },
    { route: 'author', labelKey: 'annotations.slotPanel.label.routeAuthor', color: '#4fd39a' },
    { route: 'generate', labelKey: 'annotations.slotPanel.label.routeGenerate', color: '#b28dff' },
    { route: 'external', labelKey: 'annotations.slotPanel.label.routeExternal', color: '#ff9f3d' },
    { route: 'undecided', labelKey: 'annotations.slotPanel.label.routeUndecided', color: '#ffcf5c' }
];

export function slotRouteInfo(route: string | undefined): SlotRouteInfo {
    return SLOT_ROUTES.find(entry => entry.route === route)
        ?? SLOT_ROUTES[SLOT_ROUTES.length - 1];
}

export function slotRouteColor(route: string | undefined): string {
    return slotRouteInfo(route).color;
}

/** 空 → 下書き → 埋まった → 確定 の 4 段（§1.2 の語彙と同じ順）。 */
export const SLOT_STATE_STEPS: readonly SlotState[] = ['empty', 'draft', 'filled', 'locked'];

export const SLOT_STATE_LABEL_KEYS: Readonly<Record<SlotState, string>> = {
    empty: 'annotations.slotPanel.label.stateEmpty',
    draft: 'annotations.slotPanel.label.stateDraft',
    filled: 'annotations.slotPanel.label.stateFilled',
    locked: 'annotations.slotPanel.label.stateLocked'
};

export function slotStateLabelKey(state: SlotState): string {
    return SLOT_STATE_LABEL_KEYS[state];
}

export function slotStateStep(state: SlotState): number {
    return Math.max(0, SLOT_STATE_STEPS.indexOf(state));
}

export const SLOT_FIT_VALUES = ['contain', 'cover'] as const;
export const SLOT_ON_AUDIO_VALUES = ['keep', 'mute', 'split-speech'] as const;
export const SLOT_ON_SHORT_VALUES = ['freeze', 'speed', 'extend'] as const;
export const SLOT_ON_LONG_VALUES = ['trim_start', 'trim_center', 'speed'] as const;
export const SLOT_EXPECTS_KIND_VALUES = ['video', 'image', 'audio', 'part'] as const;
export const SLOT_DEPENDENCY_KINDS = ['first_frame', 'last_frame', 'reference'] as const;

export type SlotDependencyKind = typeof SLOT_DEPENDENCY_KINDS[number];

export interface SlotNoteModel {
    readonly id: string;
    readonly by: 'plan' | 'user' | 'agent';
    readonly text: string;
}

export interface SlotDependencyModel {
    readonly slot: string;
    readonly as: SlotDependencyKind;
}

export interface SlotFrameModel {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

/** パネルが読む値。すべて edit.json の `slot` 欄の写しで、状態だけは導出。 */
export interface SlotPanelModel {
    readonly state: SlotState;
    readonly step: number;
    readonly route: SlotRoute;
    readonly routeColor: string;
    readonly expectsKind?: string;
    readonly intent: string;
    readonly role?: string;
    readonly notes: readonly SlotNoteModel[];
    readonly depends: readonly SlotDependencyModel[];
    readonly frame?: SlotFrameModel;
    readonly fit?: string;
    readonly onAudio?: string;
    readonly onShort?: string;
    readonly onLong?: string;
    readonly look?: string;
    readonly draftRef?: string;
    readonly standin?: string;
    readonly audioDefaults?: SlotV2['audio_defaults'];
}

type Row = Record<string, any>;

function isRecord(value: unknown): value is Row {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function frameOf(value: unknown): SlotFrameModel | undefined {
    if (!isRecord(value)) return undefined;
    const { x, y, w, h } = value;
    return [x, y, w, h].every(part => typeof part === 'number' && Number.isFinite(part))
        ? { x: x as number, y: y as number, w: w as number, h: h as number } : undefined;
}

function notesOf(value: unknown): SlotNoteModel[] {
    return Array.isArray(value)
        ? value.filter(isRecord)
            .filter(note => typeof note.id === 'string' && typeof note.text === 'string')
            .map(note => ({
                id: note.id as string,
                by: note.by === 'user' || note.by === 'agent' ? note.by : 'plan',
                text: note.text as string
            }))
        : [];
}

function dependsOf(value: unknown): SlotDependencyModel[] {
    return Array.isArray(value)
        ? value.filter(isRecord)
            .filter(entry => typeof entry.slot === 'string' && typeof entry.as === 'string')
            .map(entry => ({
                slot: entry.slot as string,
                as: (SLOT_DEPENDENCY_KINDS as readonly string[]).includes(entry.as as string)
                    ? entry.as as SlotDependencyKind : 'reference'
            }))
        : [];
}

export function slotPanelModel(item: Row | undefined): SlotPanelModel {
    const slot: Row = isRecord(item?.slot) ? item!.slot : {};
    const state = slotState(item as { locked?: boolean; source?: { kind?: string; standin?: string } });
    const route = (SLOT_ROUTE_ORDER as readonly string[]).includes(slot.route)
        ? slot.route as SlotRoute : 'undecided';
    const drafts = isRecord(slot.drafts) ? slot.drafts : {};
    const draftRef = text((drafts[route] as Row | undefined)?.ref);
    return {
        state,
        step: slotStateStep(state),
        route,
        routeColor: slotRouteColor(route),
        expectsKind: text(slot.expects?.kind) || undefined,
        intent: text(slot.intent),
        role: text(slot.role) || undefined,
        notes: notesOf(slot.notes),
        depends: dependsOf(slot.depends),
        frame: frameOf(slot.frame),
        fit: text(slot.fit) || undefined,
        onAudio: text(slot.on_audio) || undefined,
        onShort: text(slot.on_short) || undefined,
        onLong: text(slot.on_long) || undefined,
        look: text(slot.look) || undefined,
        draftRef: draftRef || undefined,
        standin: text(item?.source?.standin) || undefined,
        audioDefaults: isRecord(slot.audio_defaults) ? slot.audio_defaults as SlotV2['audio_defaults'] : undefined
    };
}

/** タイムラインの仮枠の見た目。slot 欄を持たない item は `isSlot: false`。 */
export interface SlotChipModel {
    readonly isSlot: boolean;
    readonly state?: SlotState;
    readonly route?: SlotRoute;
    readonly color?: string;
}

export function slotChip(item: Row | undefined): SlotChipModel {
    if (!isRecord(item) || !isRecord(item.slot)) return { isSlot: false };
    const model = slotPanelModel(item);
    return { isSlot: true, state: model.state, route: model.route, color: model.routeColor };
}

/** `slot.*` のパス書き込みで弾かれたときの、i18n キー付きのエラー。 */
export class SlotFieldError extends Error {
    constructor(readonly key: string) {
        super(key);
        this.name = 'SlotFieldError';
    }
}

function frameFrom(value: unknown): SlotV2['frame'] {
    if (value === null || value === undefined) return undefined;
    if (!isRecord(value)) throw new SlotFieldError('annotations.slotPanel.message.invalidFrame');
    const { x, y, w, h } = value;
    if (![x, y, w, h].every(part => typeof part === 'number' && Number.isFinite(part))
        || (w as number) <= 0 || (h as number) <= 0
        || (x as number) < 0 || (y as number) < 0
        || (x as number) + (w as number) > 1 + 1e-9 || (y as number) + (h as number) > 1 + 1e-9) {
        throw new SlotFieldError('annotations.slotPanel.message.invalidFrame');
    }
    return { x: x as number, y: y as number, w: w as number, h: h as number };
}

function oneOf<T extends string>(values: readonly T[], value: unknown, key: string): T | undefined {
    if (value === null || value === undefined || value === '') return undefined;
    if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
        throw new SlotFieldError(key);
    }
    return value as T;
}

function notesFrom(value: unknown): SlotV2['notes'] {
    if (value === null || value === undefined) return undefined;
    if (!Array.isArray(value)) throw new SlotFieldError('annotations.slotPanel.message.invalidNote');
    const notes = value.map(entry => {
        const note = isRecord(entry) ? entry : {};
        if (typeof note.id !== 'string' || !note.id || typeof note.text !== 'string') {
            throw new SlotFieldError('annotations.slotPanel.message.invalidNote');
        }
        return {
            id: note.id,
            by: note.by === 'user' || note.by === 'agent' ? note.by : 'plan',
            text: note.text
        } as NonNullable<SlotV2['notes']>[number];
    });
    return notes.length ? notes : undefined;
}

function dependsFrom(value: unknown): SlotV2['depends'] {
    if (value === null || value === undefined) return undefined;
    if (!Array.isArray(value)) throw new SlotFieldError('annotations.slotPanel.message.invalidDependency');
    const depends = value.map(entry => {
        const dependency = isRecord(entry) ? entry : {};
        if (typeof dependency.slot !== 'string' || !dependency.slot) {
            throw new SlotFieldError('annotations.slotPanel.message.invalidDependency');
        }
        const as = oneOf(SLOT_DEPENDENCY_KINDS, dependency.as,
            'annotations.slotPanel.message.invalidDependency') ?? 'reference';
        return { slot: dependency.slot, as } as NonNullable<SlotV2['depends']>[number];
    });
    return depends.length ? depends : undefined;
}

function audioDefaultsFrom(value: unknown): SlotV2['audio_defaults'] {
    if (value === null || value === undefined) return undefined;
    if (!isRecord(value)) throw new SlotFieldError('annotations.slotPanel.message.invalidAudioDefaults');
    const result: Row = {};
    for (const key of ['gain_db', 'duck_db', 'duck_attack', 'duck_release', 'fade_in', 'fade_out'] as const) {
        const field = value[key];
        if (field === undefined || field === null) continue;
        if (typeof field !== 'number' || !Number.isFinite(field)) {
            throw new SlotFieldError('annotations.slotPanel.message.invalidAudioDefaults');
        }
        result[key] = field;
    }
    if (typeof value.mute === 'boolean') result.mute = value.mute;
    if (typeof value.ducking === 'boolean') result.ducking = value.ducking;
    return result as SlotV2['audio_defaults'];
}

/**
 * パネルの 1 欄 → edit.json の `slot` 欄の写し。`slot` 全体を返す（呼び手は `{ slot }` を patch にする）。
 * 空文字・null は「その欄を消す」（既定へ戻す）。
 */
export function slotPanelPatch(item: Row | undefined, path: string, value: unknown): SlotV2 {
    if (!path.startsWith('slot.')) throw new SlotFieldError('annotations.slotPanel.message.invalidField');
    const field = path.slice('slot.'.length);
    const slot: Row = isRecord(item?.slot) ? { ...item!.slot } : {};
    const assign = (key: string, next: unknown): void => {
        if (next === undefined) delete slot[key];
        else slot[key] = next;
    };
    const trimmed = (): string => typeof value === 'string' ? value.trim() : '';
    switch (field) {
        case 'intent':
            assign('intent', trimmed() || undefined);
            break;
        case 'role':
            assign('role', trimmed() || undefined);
            break;
        case 'route': {
            const route = oneOf(SLOT_ROUTE_ORDER as readonly string[], value,
                'annotations.slotPanel.message.invalidRoute');
            if (!route) throw new SlotFieldError('annotations.slotPanel.message.invalidRoute');
            assign('route', route);
            break;
        }
        case 'expects.kind': {
            const kind = oneOf(SLOT_EXPECTS_KIND_VALUES, value,
                'annotations.slotPanel.message.invalidExpectsKind');
            const expects: Row = isRecord(slot.expects) ? { ...slot.expects } : {};
            if (kind) expects.kind = kind; else delete expects.kind;
            assign('expects', Object.keys(expects).length ? expects : undefined);
            break;
        }
        case 'frame':
            assign('frame', frameFrom(value));
            break;
        case 'fit':
            assign('fit', oneOf(SLOT_FIT_VALUES, value, 'annotations.slotPanel.message.invalidFit'));
            break;
        case 'on_audio':
            assign('on_audio', oneOf(SLOT_ON_AUDIO_VALUES, value, 'annotations.slotPanel.message.invalidOnAudio'));
            break;
        case 'on_short':
            assign('on_short', oneOf(SLOT_ON_SHORT_VALUES, value, 'annotations.slotPanel.message.invalidOnShort'));
            break;
        case 'on_long':
            assign('on_long', oneOf(SLOT_ON_LONG_VALUES, value, 'annotations.slotPanel.message.invalidOnLong'));
            break;
        case 'look':
            assign('look', trimmed() || undefined);
            break;
        case 'notes':
            assign('notes', notesFrom(value));
            break;
        case 'depends':
            assign('depends', dependsFrom(value));
            break;
        case 'audio_defaults':
            assign('audio_defaults', audioDefaultsFrom(value));
            break;
        case 'drafts': {
            if (value === null || value === undefined) { assign('drafts', undefined); break; }
            if (!isRecord(value)) throw new SlotFieldError('annotations.slotPanel.message.invalidDraft');
            const drafts: Row = {};
            for (const [route, entry] of Object.entries(value)) {
                if (!isRecord(entry) || typeof entry.ref !== 'string' || !entry.ref.trim()) continue;
                drafts[route] = { ref: entry.ref.trim() };
            }
            assign('drafts', Object.keys(drafts).length ? drafts : undefined);
            break;
        }
        default:
            throw new SlotFieldError('annotations.slotPanel.message.invalidField');
    }
    return slot as SlotV2;
}

/** 作り方ごとの下書き欄（`drafts.<route>.ref`）。他の route の下書きは触らない。 */
export function slotDraftPatch(item: Row | undefined, route: SlotRoute, ref: string): SlotV2 {
    const slot: Row = isRecord(item?.slot) ? { ...item!.slot } : {};
    const drafts: Row = isRecord(slot.drafts) ? { ...slot.drafts } : {};
    if (ref.trim()) drafts[route] = { ref: ref.trim() };
    else delete drafts[route];
    return { ...slot, drafts: Object.keys(drafts).length ? drafts : undefined } as SlotV2;
}

export function slotNoteId(item: Row | undefined): string {
    const notes = slotPanelModel(item).notes;
    let serial = 1;
    while (notes.some(note => note.id === `n${serial}`)) serial++;
    return `n${serial}`;
}

/** メモを 1 件足す（本文は空で作り、パネルの入力欄で書く）。 */
export function addSlotNote(item: Row | undefined, note: SlotNoteModel): SlotV2 {
    const slot = slotPanelModel(item);
    return slotPanelPatch(item, 'slot.notes', [...slot.notes, note]);
}

export function removeSlotNote(item: Row | undefined, id: string): SlotV2 {
    const slot = slotPanelModel(item);
    return slotPanelPatch(item, 'slot.notes', slot.notes.filter(note => note.id !== id));
}

/** 依存を 1 件足す（同じ相手・同じ使い方の重複は足さない）。 */
export function addSlotDependency(item: Row | undefined, dependency: SlotDependencyModel): SlotV2 {
    const slot = slotPanelModel(item);
    const exists = slot.depends.some(entry => entry.slot === dependency.slot && entry.as === dependency.as);
    return slotPanelPatch(item, 'slot.depends', exists ? [...slot.depends] : [...slot.depends, dependency]);
}

export function removeSlotDependency(item: Row | undefined, index: number): SlotV2 {
    const slot = slotPanelModel(item);
    return slotPanelPatch(item, 'slot.depends', slot.depends.filter((_, at) => at !== index));
}
