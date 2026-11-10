import type { SlotExpectsKindV2 } from '@akari-video/edit-store';
import { EditV2Document, indexEditV2Items, insertItem, insertTrack } from './edit-v2-mutations';
import { materialRangeOverlaps } from './material-drop-overlap';

/**
 * 「＋ 仮枠」で置く空の仮枠（contract-2026-10-21-placeholder-v1.md §1・§10）の純関数。
 *
 * 作り方（route）を選ぶと、その作り方の `expects.kind` を持った空の仮枠を再生位置へ置く。
 * 書くデータは本契約の §1.1 だけ（`source.kind: "slot"` + item 直下の `slot` 欄）。
 * 埋めるのは `bindSlot` 1 本（§2）なので、ここでは素材に触らない。
 * DOM に依存しないので node --test で検証する。
 */

/** 仮枠の既定の尺（秒）。画像素材を置くときの既定と同じ。 */
export const SLOT_DEFAULT_DURATION_SECONDS = 5;

export type SlotRoute = 'shoot' | 'import' | 'author' | 'generate' | 'external' | 'undecided';

/** 「＋ 仮枠」メニューの 5 列（撮る・手持ち / コードで書く / AI で作る / 外のソフト / 未定）。 */
export interface SlotMenuEntry {
    readonly route: SlotRoute;
    /** 列から決まる `slot.expects.kind`。未定（undecided）は `expects` を持たない。 */
    readonly expectsKind?: SlotExpectsKindV2;
    /** 列の見出しの i18n キー。 */
    readonly labelKey: string;
}

export const SLOT_MENU_ENTRIES: readonly SlotMenuEntry[] = [
    { route: 'shoot', expectsKind: 'video', labelKey: 'annotations.slotPanel.label.routeShoot' },
    { route: 'author', expectsKind: 'part', labelKey: 'annotations.slotPanel.label.routeAuthor' },
    { route: 'generate', expectsKind: 'video', labelKey: 'annotations.slotPanel.label.routeGenerate' },
    { route: 'external', expectsKind: 'video', labelKey: 'annotations.slotPanel.label.routeExternal' },
    { route: 'undecided', labelKey: 'annotations.slotPanel.label.routeUndecided' }
];

export const SLOT_ROUTE_VALUES: readonly SlotRoute[] =
    ['shoot', 'import', 'author', 'generate', 'external', 'undecided'];

/** コマンド id。並びはメニューの並びと同じ。 */
export const NEW_SLOT_COMMAND_PREFIX = 'akari.timeline.newSlot';

export function newSlotCommandId(route: SlotRoute): string {
    return `${NEW_SLOT_COMMAND_PREFIX}.${route}`;
}

/** タイムラインの空白の右クリックメニューで使う項目 id（コマンド id と同じ語尾）。 */
export function newSlotMenuItemId(route: SlotRoute): string {
    return `new-slot-${route}`;
}

export function slotMenuEntry(route: string | undefined): SlotMenuEntry | undefined {
    return SLOT_MENU_ENTRIES.find(entry => entry.route === route);
}

export function menuRouteForMenuItemId(id: string): SlotRoute | undefined {
    const prefix = newSlotMenuItemId('shoot').slice(0, -'shoot'.length);
    if (!id.startsWith(prefix)) return undefined;
    const route = id.slice(prefix.length);
    return slotMenuEntry(route)?.route;
}

/** 「＋ 仮枠」の引数。`t` は出力の秒（省略時は再生位置）、`trackId` は置く段の希望。 */
export interface NewSlotRequest {
    readonly route: SlotRoute;
    readonly t?: number;
    readonly durationSeconds?: number;
    readonly trackId?: string;
    readonly intent?: string;
    /** メニューの列より細かい種類を選んだとき（AI で作る → 画像 など）。 */
    readonly expectsKind?: SlotExpectsKindV2;
}

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

export function parseNewSlotRequest(value: unknown): NewSlotRequest | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const candidate = value as Record<string, unknown>;
    const route = slotMenuEntry(typeof candidate.route === 'string' ? candidate.route : undefined)?.route;
    if (!route) return undefined;
    const expectsKind = candidate.expectsKind;
    return {
        route,
        ...(finite(candidate.t) && candidate.t >= 0 ? { t: candidate.t } : {}),
        ...(finite(candidate.durationSeconds) && candidate.durationSeconds > 0
            ? { durationSeconds: candidate.durationSeconds } : {}),
        ...(typeof candidate.trackId === 'string' && candidate.trackId ? { trackId: candidate.trackId } : {}),
        ...(typeof candidate.intent === 'string' && candidate.intent.trim() ? { intent: candidate.intent } : {}),
        ...(expectsKind === undefined ? {} : { expectsKind: expectsKind as SlotExpectsKindV2 })
    };
}

export interface BuildSlotItemOptions {
    readonly route: SlotRoute;
    readonly id: string;
    /** フレーム。 */
    readonly at: number;
    readonly duration: number;
    readonly expectsKind?: SlotExpectsKindV2;
    /** 画面に出す名前（呼び手が t() で作る）。 */
    readonly name?: string;
    readonly intent?: string;
    /** 出力座標 0..1 の箱（§1.1 の `slot.frame`）。仮枠ツール（F）が描いた位置を写すときだけ渡す。 */
    readonly frame?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** 空の仮枠 1 枚。`standin` は置かず、`expects` は列から決まった種類だけを書く。 */
export function buildSlotItem(options: BuildSlotItemOptions): Record<string, unknown> {
    const entry = slotMenuEntry(options.route);
    const expectsKind = options.expectsKind ?? entry?.expectsKind;
    const intent = options.intent?.trim();
    return {
        id: options.id,
        ...(options.name && options.name.trim() ? { name: options.name.trim() } : {}),
        at: Math.max(0, Math.round(options.at)),
        duration: Math.max(1, Math.round(options.duration)),
        source: { kind: 'slot' },
        slot: {
            route: options.route,
            ...(expectsKind ? { expects: { kind: expectsKind } } : {}),
            ...(intent ? { intent } : {}),
            ...(options.frame ? { frame: { ...options.frame } } : {})
        }
    };
}

/** `reserved` = 文書には無いが使わせたくない id（生成の残骸が残っているもの。slot-generation.ts）。 */
export function nextSlotItemId(doc: EditV2Document, reserved: Iterable<string> = []): string {
    const ids = new Set([...indexEditV2Items(doc).keys(), ...reserved]);
    let serial = 1;
    while (ids.has(`slot-${serial}`)) serial++;
    return `slot-${serial}`;
}

export type SlotTrackPlan = { readonly trackId: string } | { readonly insertIndex: number };

/**
 * 置く段。希望の段（`preferredTrackId`）が映像の段で、ロックされておらず置く範囲が空いていればそこへ、
 * そうでなければ**いちばん上の映像の段**で範囲が空いている段を下から探し、無ければ新しい段を足す。
 * 希望の段が使えないときは、名前が `trackName` に一致する空いた映像の段（例: 「仮枠」）を優先して、
 * 新しい段を増やさない。
 * 仮枠は「この時刻にこの素材が入る」という予定なので、図形の棚（常に最上段へ重ねる）とは違い
 * 本編の段も使う。tracks[] は画面の下から上の順（0 = 最背面）。
 */
export function planSlotTrack(
    tracks: readonly Record<string, unknown>[],
    range: { at: number; duration: number },
    lockedTrackIds: ReadonlySet<string> = new Set(),
    preferredTrackId?: string,
    trackName?: string
): SlotTrackPlan {
    const visual = tracks.map((track, index) => ({ track, index }))
        .filter(entry => entry.track.lane === 'visual' && Array.isArray(entry.track.items));
    const usable = (entry: { track: Record<string, unknown> }): boolean => {
        const id = String(entry.track.id);
        if (entry.track.locked === true || lockedTrackIds.has(id)) return false;
        return !materialRangeOverlaps(entry.track.items as Array<{ at: number; duration: number }>, range);
    };
    const preferred = preferredTrackId === undefined ? undefined
        : visual.find(entry => String(entry.track.id) === preferredTrackId);
    if (preferred && usable(preferred)) return { trackId: String(preferred.track.id) };
    const wantedName = trackName?.trim();
    if (wantedName) {
        for (let index = visual.length - 1; index >= 0; index--) {
            const name = visual[index].track.name;
            if (typeof name === 'string' && name.trim() === wantedName && usable(visual[index])) {
                return { trackId: String(visual[index].track.id) };
            }
        }
    }
    for (let index = visual.length - 1; index >= 0; index--) {
        if (usable(visual[index])) return { trackId: String(visual[index].track.id) };
    }
    return { insertIndex: visual.length ? visual[visual.length - 1].index + 1 : tracks.length };
}

export function insertSlotItem(
    doc: EditV2Document, item: Record<string, unknown>,
    options: { lockedTrackIds?: ReadonlySet<string>; trackId?: string; trackName?: string } = {}
): { doc: EditV2Document; trackId: string; createdTrack: boolean } {
    const tracks = Array.isArray(doc.tracks) ? doc.tracks as Array<Record<string, unknown>> : [];
    const plan = planSlotTrack(tracks, { at: item.at as number, duration: item.duration as number },
        options.lockedTrackIds ?? new Set(), options.trackId, options.trackName);
    if ('trackId' in plan) return { doc: insertItem(doc, plan.trackId, item), trackId: plan.trackId, createdTrack: false };
    const withTrack = insertTrack({ ...doc, tracks }, {
        index: plan.insertIndex, lane: 'visual',
        ...(options.trackName && options.trackName.trim() ? { name: options.trackName.trim() } : {})
    });
    const trackId = String((withTrack.tracks as Array<Record<string, unknown>>)[plan.insertIndex].id);
    return { doc: insertItem(withTrack, trackId, item), trackId, createdTrack: true };
}
