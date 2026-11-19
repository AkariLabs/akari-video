import { t } from '@akari-video/i18n';
import type { TimelineTreeItemSnapshot } from '../timeline-selection-model';
import type { InspectorWriteResult } from '../timeline-selection-model';
import type { InspectorSection } from './sections/types';
import { composeInspectorSections } from './section-model';
import {
    SLOT_DEPENDENCY_KINDS, SLOT_EXPECTS_KIND_VALUES, SLOT_FIT_VALUES, SLOT_ON_AUDIO_VALUES,
    SLOT_ON_LONG_VALUES, SLOT_ON_SHORT_VALUES, SLOT_ROUTES, SLOT_STATE_LABEL_KEYS,
    slotDraftPatch, slotPanelModel, type SlotDependencyKind
} from '../../common/slot-panel';
import type { SlotRoute } from '../../common/slot-creation';

/**
 * 仮枠の右パネル（contract-2026-10-21-placeholder-v1.md §10）。
 *
 * 段は上から 目的とメモ → 作り方（route ごとの下書き欄）→ 入ったら効く設定 → 依存。
 * 状態は持たず `slotState` の導出値を読む（§1.2）。書き込みは既存の `item-field` の作法で
 * `slot.*` のパスへ渡し、edit.json への写しは common/slot-panel.ts の 1 本を通る。
 */

type RequestWrite = (request: any) => Promise<InspectorWriteResult>;
type WriteSlot = (path: string, value: unknown) => Promise<InspectorWriteResult>;

const ROUTE_LABELS = (): Record<string, string> =>
    Object.fromEntries(SLOT_ROUTES.map(entry => [entry.route, t(entry.labelKey)]));

const EXPECTS_KIND_LABELS: readonly { value: string; key: string }[] = [
    { value: '', key: 'annotations.slotPanel.label.expectsAny' },
    { value: 'video', key: 'annotations.slotPanel.label.expectsVideo' },
    { value: 'image', key: 'annotations.slotPanel.label.expectsImage' },
    { value: 'audio', key: 'annotations.slotPanel.label.expectsAudio' },
    { value: 'part', key: 'annotations.slotPanel.label.expectsPart' }
];

const NOTE_BY_LABELS: Readonly<Record<string, string>> = {
    plan: 'annotations.slotPanel.label.noteByPlan',
    user: 'annotations.slotPanel.label.noteByUser',
    agent: 'annotations.slotPanel.label.noteByAgent'
};

function optionLabels(values: readonly string[], keys: Readonly<Record<string, string>>): Record<string, string> {
    return Object.fromEntries(values.map(value => [value, keys[value] ? t(keys[value]) : value]));
}

const FRAME_FIELD_KEYS: Readonly<Record<'x' | 'y' | 'w' | 'h', string>> = {
    x: 'annotations.slotPanel.label.frameX',
    y: 'annotations.slotPanel.label.frameY',
    w: 'annotations.slotPanel.label.frameW',
    h: 'annotations.slotPanel.label.frameH'
};

const DRAFT_FIELD_KEYS: Readonly<Record<SlotRoute, string>> = {
    shoot: 'annotations.slotPanel.label.draftShoot',
    import: 'annotations.slotPanel.label.draftImport',
    author: 'annotations.slotPanel.label.draftAuthor',
    generate: 'annotations.slotPanel.label.draftGenerate',
    external: 'annotations.slotPanel.label.draftExternal',
    undecided: 'annotations.slotPanel.label.draftUndecided'
};

export function slotSections(
    snapshot: TimelineTreeItemSnapshot, requestWrite: RequestWrite,
    /** route = generate のときの生成の下書き欄。あれば下書き参照のテキスト欄の代わりに出す。 */
    generation?: readonly unknown[]
): InspectorSection[] {
    const item = { source: snapshot.source, locked: false, slot: snapshot.slot };
    const model = slotPanelModel(item);
    const value = (): string => model.intent;
    const writeSlot = (path: string, next: unknown): Promise<InspectorWriteResult> =>
        requestWrite({ kind: 'item-field', id: snapshot.id, path, value: next });
    const notes = model.notes;
    const takeNotes = (id: string, text: string): unknown[] =>
        notes.map(note => note.id === id ? { ...note, text } : { ...note });

    const purposeFields: any[] = [
        {
            name: 'slot-state', label: t('annotations.slotPanel.label.state'),
            title: t('annotations.slotPanel.label.stateHint'),
            getValue: () => t(SLOT_STATE_LABEL_KEYS[model.state])
        },
        {
            name: 'slot-intent', label: t('annotations.slotPanel.label.intent'), inputKind: 'text' as const,
            getValue: value, getEditValue: value,
            title: t('annotations.slotPanel.label.intentHint'),
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.intent', next)
        },
        ...notes.map(note => ({
            name: `slot-note-${note.id}`, label: t('annotations.slotPanel.label.note', {
                by: t(NOTE_BY_LABELS[note.by] ?? NOTE_BY_LABELS.plan)
            }),
            inputKind: 'text' as const,
            getValue: () => note.text, getEditValue: () => note.text,
            // 「メモを足す」で置いた空の本文を、この欄から書ける。
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.notes', takeNotes(note.id, next)),
            // 行の右クリック →「既定に戻す」でこのメモを消す。
            reset: () => writeSlot('slot.notes', takeNotesRemoved(notes, note.id))
        })),
        {
            name: 'slot-note-add', label: t('annotations.slotPanel.label.addNote'),
            actionLabel: t('annotations.slotPanel.label.addNote'),
            action: async () => writeSlot('slot.notes', [...notes, { id: nextNoteId(notes), by: 'user', text: '' }])
        }
    ];

    const routeLabel = ROUTE_LABELS();
    const routeFields: any[] = [
        {
            name: 'slot-route', label: t('annotations.slotPanel.label.route'), inputKind: 'select' as const,
            options: SLOT_ROUTES.map(entry => entry.route),
            optionLabels: Object.fromEntries(SLOT_ROUTES.map(entry => [entry.route, routeLabel[entry.route]])),
            getValue: () => model.route, getEditValue: () => model.route,
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.route', next)
        },
        {
            name: 'slot-expects-kind', label: t('annotations.slotPanel.label.expects'), inputKind: 'select' as const,
            options: EXPECTS_KIND_LABELS.map(entry => entry.value),
            optionLabels: Object.fromEntries(EXPECTS_KIND_LABELS.map(entry => [entry.value, t(entry.key)])),
            getValue: () => model.expectsKind ?? '',
            getEditValue: () => model.expectsKind ?? '',
            title: t('annotations.slotPanel.label.expectsHint'),
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.expects.kind', next || null)
        },
        // route = generate は旧「空の枠」と同じ生成の下書き（モデル・プロンプト・長さ…）と「生成する」を出す。
        // 下書きの正本は .akari/generation/<itemId>.inputs.json で、参照パスはそこから書き戻される。
        ...(model.route === 'generate' && generation?.length ? generation as any[] : [{
            name: `slot-draft-${model.route}`, label: t(DRAFT_FIELD_KEYS[model.route]), inputKind: 'text' as const,
            getValue: () => model.draftRef ?? '', getEditValue: () => model.draftRef ?? '',
            title: t('annotations.slotPanel.label.draftHint'),
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.drafts', slotDraft(snapshot, model.route, next))
        }]),
        {
            name: 'slot-role', label: t('annotations.slotPanel.label.role'), inputKind: 'text' as const,
            getValue: () => model.role ?? '', getEditValue: () => model.role ?? '',
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.role', next)
        }
    ];

    const frame = model.frame;
    const frameValue = (key: 'x' | 'y' | 'w' | 'h'): number => frame?.[key] ?? (key === 'w' || key === 'h' ? 1 : 0);
    const writeFrame = (key: 'x' | 'y' | 'w' | 'h', next: number | undefined): Promise<InspectorWriteResult> => {
        if (next === undefined) return writeSlot('slot.frame', null);
        const patch = { x: frameValue('x'), y: frameValue('y'), w: frameValue('w'), h: frameValue('h'), [key]: next };
        return writeSlot('slot.frame', patch);
    };
    const settingsFields: any[] = [
        ...(['x', 'y', 'w', 'h'] as const).map(key => ({
            name: `slot-frame-${key}`, label: t(FRAME_FIELD_KEYS[key]),
            unit: '%', displayScale: 100, inputKind: 'scrub-number' as const, scrubStep: 1, min: 0, max: 100,
            getValue: () => String(Math.round(frameValue(key) * 100)),
            getEditValue: () => String(Math.round(frameValue(key) * 100)),
            write: async (_snapshot: unknown, next: string) => writeFrame(key, Number(next) / 100),
            reset: () => writeSlot('slot.frame', null)
        })),
        {
            name: 'slot-fit', label: t('annotations.slotPanel.label.fit'), inputKind: 'select' as const,
            options: ['', ...SLOT_FIT_VALUES],
            optionLabels: {
                '': t('annotations.slotPanel.label.fitUnset'),
                contain: t('annotations.slotPanel.label.fitContain'),
                cover: t('annotations.slotPanel.label.fitCover')
            },
            getValue: () => model.fit ?? '', getEditValue: () => model.fit ?? '',
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.fit', next || null)
        },
        {
            name: 'slot-on-audio', label: t('annotations.slotPanel.label.onAudio'), inputKind: 'select' as const,
            options: ['', ...SLOT_ON_AUDIO_VALUES],
            optionLabels: {
                '': t('annotations.slotPanel.label.fitUnset'),
                keep: t('annotations.slotPanel.label.onAudioKeep'),
                mute: t('annotations.slotPanel.label.onAudioMute'),
                'split-speech': t('annotations.slotPanel.label.onAudioSplit')
            },
            getValue: () => model.onAudio ?? '', getEditValue: () => model.onAudio ?? '',
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.on_audio', next || null)
        },
        {
            name: 'slot-on-short', label: t('annotations.slotPanel.label.onShort'), inputKind: 'select' as const,
            options: ['', ...SLOT_ON_SHORT_VALUES],
            optionLabels: optionLabels(SLOT_ON_SHORT_VALUES, {
                freeze: 'annotations.slotPanel.label.onShortFreeze',
                speed: 'annotations.slotPanel.label.onShortSpeed',
                extend: 'annotations.slotPanel.label.onShortExtend'
            }),
            getValue: () => model.onShort ?? '', getEditValue: () => model.onShort ?? '',
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.on_short', next || null)
        },
        {
            name: 'slot-on-long', label: t('annotations.slotPanel.label.onLong'), inputKind: 'select' as const,
            options: ['', ...SLOT_ON_LONG_VALUES],
            optionLabels: optionLabels(SLOT_ON_LONG_VALUES, {
                trim_start: 'annotations.slotPanel.label.onLongTrimStart',
                trim_center: 'annotations.slotPanel.label.onLongTrimCenter',
                speed: 'annotations.slotPanel.label.onShortSpeed'
            }),
            getValue: () => model.onLong ?? '', getEditValue: () => model.onLong ?? '',
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.on_long', next || null)
        },
        {
            name: 'slot-look', label: t('annotations.slotPanel.label.look'), inputKind: 'text' as const,
            getValue: () => model.look ?? '', getEditValue: () => model.look ?? '',
            title: t('annotations.slotPanel.label.lookHint'),
            write: async (_snapshot: unknown, next: string) => writeSlot('slot.look', next)
        },
        ...audioDefaultFields(model, writeSlot)
    ];

    const depends = model.depends;
    const dependencyFields: any[] = depends.flatMap((entry, index) => [
        {
            name: `slot-depend-${index}-slot`, label: t('annotations.slotPanel.label.dependencySlot', { n: String(index + 1) }),
            inputKind: 'text' as const,
            getValue: () => entry.slot, getEditValue: () => entry.slot,
            write: async (_snapshot: unknown, next: string) =>
                writeSlot('slot.depends', replaceDependency(depends, index, next, entry.as))
        },
        {
            name: `slot-depend-${index}-as`, label: t('annotations.slotPanel.label.dependencyAs'),
            inputKind: 'select' as const,
            options: [...SLOT_DEPENDENCY_KINDS],
            optionLabels: optionLabels(SLOT_DEPENDENCY_KINDS, {
                first_frame: 'annotations.slotPanel.label.dependencyFirstFrame',
                last_frame: 'annotations.slotPanel.label.dependencyLastFrame',
                reference: 'annotations.slotPanel.label.dependencyReference'
            }),
            getValue: () => entry.as, getEditValue: () => entry.as,
            write: async (_snapshot: unknown, next: string) =>
                writeSlot('slot.depends', replaceDependency(depends, index, entry.slot, next as SlotDependencyKind)),
            reset: () => writeSlot('slot.depends', depends.filter((_, at) => at !== index).map(row => ({ ...row })))
        }
    ]);

    return composeInspectorSections([
        { id: 'slot-purpose', label: t('annotations.slotPanel.label.purpose'), fields: purposeFields },
        { id: 'slot-route', label: t('annotations.slotPanel.label.routeSection'), fields: routeFields },
        { id: 'slot-settings', label: t('annotations.slotPanel.label.settings'), fields: settingsFields },
        ...(dependencyFields.length
            ? [{ id: 'slot-depends', label: t('annotations.slotPanel.label.depends'), fields: dependencyFields }]
            : [])
    ]) as InspectorSection[];
}

function nextNoteId(notes: readonly { id: string }[]): string {
    let serial = 1;
    while (notes.some(note => note.id === `n${serial}`)) serial++;
    return `n${serial}`;
}

function takeNotesRemoved(notes: readonly { id: string; by: string; text: string }[], id: string): unknown[] {
    return notes.filter(note => note.id !== id).map(note => ({ ...note }));
}

/** 下書きの欄は `drafts` の写しだけを書く（他の route の下書きは slotDraftPatch が残す）。 */
function slotDraft(snapshot: TimelineTreeItemSnapshot, route: SlotRoute, ref: string): unknown {
    return slotDraftPatch({ slot: snapshot.slot }, route, ref).drafts ?? null;
}

function replaceDependency(
    depends: readonly { slot: string; as: SlotDependencyKind }[], index: number,
    slot: string, as: SlotDependencyKind
): unknown[] {
    if (!slot.trim()) return depends.filter((_, at) => at !== index).map(row => ({ ...row }));
    return depends.map((row, at) => at === index ? { slot: slot.trim(), as } : { ...row });
}

function audioDefaultFields(model: ReturnType<typeof slotPanelModel>, writeSlot: WriteSlot): any[] {
    const defaults = model.audioDefaults ?? {};
    const number = (key: 'gain_db' | 'duck_db' | 'fade_in' | 'fade_out', value: unknown): number | undefined =>
        typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    const writeNumber = (key: 'gain_db' | 'duck_db' | 'fade_in' | 'fade_out', next: number | undefined) =>
        writeSlot('slot.audio_defaults', { ...defaults, [key]: next ?? undefined });
    return [
        {
            name: 'slot-audio-gain', label: t('annotations.slotPanel.label.audioGain'), unit: 'dB',
            inputKind: 'scrub-number' as const, scrubStep: 0.5,
            getValue: () => String(number('gain_db', defaults.gain_db) ?? 0),
            getEditValue: () => String(number('gain_db', defaults.gain_db) ?? 0),
            title: t('annotations.slotPanel.label.audioDefaultsHint'),
            write: async (_snapshot: unknown, next: string) => writeNumber('gain_db', Number(next)),
            reset: () => writeNumber('gain_db', undefined)
        },
        {
            name: 'slot-audio-fade-in', label: t('annotations.slotPanel.label.fadeIn'), unit: 's',
            inputKind: 'scrub-number' as const, scrubStep: 0.1, min: 0,
            getValue: () => String(number('fade_in', defaults.fade_in) ?? 0),
            getEditValue: () => String(number('fade_in', defaults.fade_in) ?? 0),
            write: async (_snapshot: unknown, next: string) => writeNumber('fade_in', Number(next)),
            reset: () => writeNumber('fade_in', undefined)
        },
        {
            name: 'slot-audio-fade-out', label: t('annotations.slotPanel.label.fadeOut'), unit: 's',
            inputKind: 'scrub-number' as const, scrubStep: 0.1, min: 0,
            getValue: () => String(number('fade_out', defaults.fade_out) ?? 0),
            getEditValue: () => String(number('fade_out', defaults.fade_out) ?? 0),
            write: async (_snapshot: unknown, next: string) => writeNumber('fade_out', Number(next)),
            reset: () => writeNumber('fade_out', undefined)
        },
        {
            name: 'slot-audio-ducking', label: t('annotations.slotPanel.label.ducking'),
            inputKind: 'select' as const,
            options: ['true', 'false'],
            optionLabels: { true: t('annotations.slotPanel.label.yes'), false: t('annotations.slotPanel.label.no') },
            getValue: () => String(defaults.ducking === true),
            getEditValue: () => String(defaults.ducking === true),
            write: async (_snapshot: unknown, next: string) =>
                writeSlot('slot.audio_defaults', { ...defaults, ducking: next === 'true' })
        }
    ];
}
