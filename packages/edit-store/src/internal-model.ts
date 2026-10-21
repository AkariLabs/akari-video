/**
 * edit.json v2 を tracks-first の内部表現へ読む。
 * トラック配列順が下→上の合成順で、時刻は整数フレーム宣言を正本とする。
 */

import {
    EditAudioBgm,
    EditAudioNarration,
    EditAudioSfx,
    EditBeat,
    EditCut,
    EditLayer,
    EditOverlay,
    EditSource,
    EditTimelineTrack,
    LayerBlendMode,
    TimelineTrackKind,
} from './edit-store';
import { AudioMediaItemV2, EditV2, GroupSourceV2, ItemV2, KeyframesReferenceV2, SlotV2, SyncGroupV2, TrackV2, TransformV2, readEditV2 } from './edit-v2';
import { composeTransforms } from './tree-ops';
import { AnchorCaption, resolveItemAnchors, withoutItemAnchors } from './item-anchor';
import { isStillImageSourcePath } from './cut-adjacency';
import { planTrackTransitions, readTransitionAlign, readTransitionFill, type TransitionPlanClip } from './transition-plan';
import { LegacyEditVersionError } from './migrate/error';
import { isAudioItemAudible } from './audio-ownership';
import { shapeMarkup } from './shape-markup';
import { flattenGroupDescendants } from './group-flatten';

export type InternalLane = 'visual' | 'audio';

/** 素材の出どころ。1 アイテム = 1 種別で、種別ごとの分岐はここ 1 軸に集約する。 */
export interface InternalMediaSource {
    kind: 'media';
    /** 素材表（`InternalEdit.sources`）の鍵。表に無い直接参照（旧 layers[].src 等）は undefined。 */
    sourceId?: string;
    /** 素材ファイルのパス（sourceId 経由なら素材表から解決した値）。 */
    path?: string;
    /** 素材内の再生区間（秒）。素材側は秒のまま（notes §10-1）。 */
    in: number;
    out: number;
    speed?: number;
    pitch_semitones?: number;
    formant?: 'preserve' | 'shift';
}

export interface InternalHtmlSource {
    kind: 'html';
    /** 断片ファイルのパス、またはインライン HTML。 */
    html: string;
    params?: Record<string, string>;
    part?: string;
    style?: Record<string, string>;
    text?: string;
    elements?: Record<string, { style: Record<string, string> }>;
    exclude?: string[];
    derivedFrom?: string;
}

export interface InternalTelopSource {
    kind: 'telop';
    preset?: string;
    params?: Record<string, unknown>;
    /**
     * 焼き済みキャッシュ（アルファ付き mov 等）のパス。**種別ではなくキャッシュ**なので、
     * 焼く前後で `InternalItem.id` は変わらない（notes §9）。
     */
    baked?: string;
    from?: string;
}

export interface InternalFilterSource {
    kind: 'filter';
    filter: unknown;
}

export interface InternalGroupSource { kind: 'group'; canvas?: GroupSourceV2['canvas'] }
/**
 * placeholder-v1: 空の仮枠。描画は placeholder-card（frame-engine）が intent のカードを描き、
 * 束縛後は media 等の内部表現になる。slot 欄は埋めた後も declaration に残る。
 */
export interface InternalPlaceholderSource {
    kind: 'placeholder';
    intent?: string;
    standin?: string;
    frame?: { x: number; y: number; w: number; h: number };
    fit?: 'contain' | 'cover';
    slot?: SlotV2;
    /** 仮枠の段階で決めた「次へのつなぎ」。media の投影と同じ形で通す。 */
    transition_out?: Record<string, unknown> | null;
}
export interface InternalCaptionsSource { kind: 'captions'; path: 'captions.json'; exclude?: string[] }
export interface InternalCaptionSource { kind: 'caption'; path: 'captions.json'; id: string }

export type InternalItemSource =
    | InternalMediaSource
    | InternalHtmlSource
    | InternalTelopSource
    | InternalFilterSource
    | InternalGroupSource
    | InternalCaptionsSource
    | InternalCaptionSource
    | InternalPlaceholderSource;

/** 旧 edit.json の種別別配列の名前。v2 の `tracks[].items[]` は 'items'。 */
export type LegacyCollection = 'cuts' | 'overlays' | 'layers' | 'sfx' | 'narration' | 'bgm' | 'speech' | 'items';

/**
 * renderer 互換ビューとの対応。
 */
export interface InternalItemLegacy {
    collection: LegacyCollection;
    /** 宣言配列内の添字。 */
    index: number;
    /** 種別別の型付きビュー。旧読み取り器が受け付けなかった宣言では undefined。 */
    value?: EditCut | EditOverlay | EditLayer | EditAudioSfx | EditAudioNarration | EditAudioBgm;
}

export interface InternalItem {
    /** Linked visual media item, retained for caption ownership without changing audio supply. */
    link?: string;
    /** 宣言の id。焼く前後・版をまたいでも同じ 1 個のクリップは同じ id を保つ。 */
    id: string;
    /** 出力タイムライン上の絶対位置（整数フレーム、正本）。 */
    atFrames: number;
    /** 出力尺（整数フレーム、正本）。実尺未解決時は 0。 */
    durationFrames: number;
    /** 出力秒（`atFrames / output.fps`）。 */
    at: number;
    /** 出力秒（`durationFrames / output.fps`）。 */
    duration: number;
    /** 明示された子。袋 projection は含まない。 */
    children: InternalItem[];
    /** 親があるときだけ宣言 id を保持する。 */
    parentId?: string;
    /** group 内 caption の宣言値。描画投影で親の変形を二重適用しないために保持する。 */
    groupCaptionLocal?: { transform?: TransformV2; opacity?: number };
    /** この media item から source 字幕を射影するか。省略時は on。 */
    captions?: 'on' | 'off';
    /** motion/ 袋参照。A1 ではファイルを解決しない。 */
    keyframesRef?: KeyframesReferenceV2;
    source: InternalItemSource;
    /**
     * 内部表現の宣言レコード。深い視覚プロパティ（crop / perspective / keyframes / framing / freeze /
     * vars）の値検証は各消費者の既存検証器がそのまま行う（パリティ契約 §2.2.1 の
     * 「独立に導出した検証を共有バグで隠さない」を保つため、ここでは検証しない）。
     */
    declaration: Record<string, unknown>;
    legacy: InternalItemLegacy;
}

/** トラックの出どころ。'implicit' は宣言に無いトラック番号のアイテムを載せるために生やした行。 */
export type InternalTrackOrigin = 'declared' | 'derived' | 'implicit';

export interface InternalTrack {
    id: string;
    lane: InternalLane;
    /** 0 が最背面。`tracks` の配列添字と常に一致する。 */
    z: number;
    name?: string;
    muted?: boolean;
    hidden?: boolean;
    locked?: boolean;
    origin: InternalTrackOrigin;
    /** 字幕トラックの器（items を持たない）。 */
    content?: { from: 'captions.json' };
    items: InternalItem[];
    /** 旧 (kind, ref) identity。Phase 3 まで残る種別別配列との対応に使う。 */
    legacy: { kind: TimelineTrackKind; ref?: number };
}

export interface InternalOutput {
    width?: number;
    height?: number;
    /** 出力の格子（integer 限定）。 */
    fps: number;
    look?: unknown;
}

export interface InternalSource {
    /** 素材表の鍵。 */
    id: string;
    /** 宣言どおりのパス（未検証。消費者の既存検証がそのまま読む）。 */
    declaredPath: unknown;
    /** 検証済みパス。宣言が壊れていれば undefined。 */
    path?: string;
    declaredProxy?: unknown;
    proxy: string | null;
    chromaKey?: unknown;
    /** 診断メッセージ用の宣言位置（例 `sources[hero]` / `source`）。版名は含めない。 */
    declarationPath: string;
    /**
     * 既定素材として扱うかを示す意味フラグ。
     */
    isDefault: boolean;
}

/** まだ `items[]` へ移していない領域を、消費者が版を知らずに読むための宣言レコード。 */
export interface InternalEditDeclaration {
    /** 音声宣言そのもの（資産解決・マスター処理の検出に使う）。 */
    audio?: unknown;
    /** 埋め込み字幕（旧 `captions[]`）。字幕の正本は captions.json。 */
    captions?: unknown;
    emphasisWords?: unknown;
    /** 旧 `tracks`（トラック状態 muted/hidden）。 */
    trackStates?: unknown;
}

export interface InternalEdit {
    output: InternalOutput;
    /** 素材表。 */
    sources: InternalSource[];
    syncGroups?: SyncGroupV2[];
    /**
     * 素材表として宣言されていたか。
     */
    sourceTableDeclared: boolean;
    /** 素材宣言が 1 つも無い = 素材投入前の新規プロジェクト。 */
    emptyProject: boolean;
    /** 下→上の合成順。配列添字 = z。 */
    tracks: InternalTrack[];
    /** 見せ場マーカー（クリップではないので items ではない）。宣言が無ければ undefined。 */
    beats?: EditBeat[];
    /** `timeline.tracks` が宣言されていたか。省略時は読み込み層が導出する。 */
    tracksDeclared: boolean;
    warnings: string[];
    declaration: InternalEditDeclaration;
}

export interface InternalReadOptions {
    /** @deprecated Accepted for compatibility; split audio is always enabled. */
    allowCutAudioSplit?: boolean;
    /** captions.json に字幕があるか（字幕トラックの導出条件。既定 false）。 */
    hasCaptions?: boolean;
    /** 行アンカーを再解決するときの字幕。省略時はキャッシュ済み at / duration をそのまま読む。 */
    captions?: AnchorCaption[];
}

/**
 * edit.json v2 を内部表現へ読む。v0/v1 は凍結変換ユニットのみが読む。
 * 文字列でもパース済みオブジェクトでも受け取る。
 */
export function readInternalEdit(source: string | unknown, options?: InternalReadOptions): InternalEdit {
    const text = typeof source === 'string' ? source : JSON.stringify(source);
    if (typeof text !== 'string') {
        throw new Error('編集データの形式を確認できません。');
    }
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('編集データの形式を確認できません。');
    }
    const record = raw as Record<string, unknown>;
    if (record.version !== 2) {
        throw new LegacyEditVersionError(typeof record.version === 'number' ? record.version : -1);
    }
    const resolved = options?.captions === undefined
        ? record
        : resolveItemAnchors(record as unknown as EditV2, options.captions).edit;
    return readV2Internal(withoutItemAnchors(resolved) as Record<string, unknown>);
}

/**
 * 素材表だけを読む軽い入口（版を知るのは同じくここだけ）。アイテムまで要らない照合
 * （生素材と edit.json の突き合わせ等）が、全文の読み取りを払わずに済むようにする。
 */
export function readInternalSources(source: string | unknown): InternalSource[] {
    const raw = toRecord(source);
    if (!raw) {
        return [];
    }
    if (raw.version !== 2) {
        throw new LegacyEditVersionError(typeof raw.version === 'number' ? raw.version : -1);
    }
    return readV2Internal(raw).sources;
}

/**
 * アイテムの出力終端（秒）。正本は整数フレームなので、秒の足し算ではなく
 * (atFrames + durationFrames) / fps で 1 回だけ割り、177.20000000000002 のような
 * 浮動小数の足し残しを作らない。
 */
function internalItemEndSeconds(item: InternalItem, internal: InternalEdit): number {
    const fps = internal.output.fps;
    return Number.isFinite(fps) && fps > 0
        ? (item.atFrames + item.durationFrames) / fps
        : item.at + item.duration;
}

/**
 * 映像本体（cuts + layers 相当。source.kind が media / telop / filter）の最大終端（出力秒）。
 * 「本編（cuts）かどうか」の旧種別は見ないため、段（トラック）を移動しても値が変わらない。
 * html / group / captions は含めない（それらは visual レーンの全アイテムを見る
 * visualLaneEndSeconds が担う）。総尺そのものは timelineDurationSeconds を参照すること。
 */
export function visualContentEndSeconds(internal: InternalEdit): number {
    let maxEnd = 0;
    for (const track of internal.tracks) {
        if (track.lane !== 'visual') continue;
        for (const item of track.items) {
            if (['html', 'group', 'captions', 'caption'].includes(item.source.kind)) continue;
            maxEnd = Math.max(maxEnd, internalItemEndSeconds(item, internal));
        }
    }
    return maxEnd;
}

/**
 * visual レーンの全アイテム（media / telop / filter / html / group / captions）の最大終端。
 * html オーバーレイ・3D シーン・テロップも visual の出力内容なので総尺に含める。
 * 入れ子の group もたどり、トラックの並びや本編 / 追加映像の振り分けに依存しない。
 */
export function visualLaneEndSeconds(internal: InternalEdit): number {
    let maxEnd = 0;
    const walk = (item: InternalItem): void => {
        maxEnd = Math.max(maxEnd, internalItemEndSeconds(item, internal));
        for (const child of item.children) walk(child);
    };
    for (const track of internal.tracks) {
        if (track.lane !== 'visual') continue;
        for (const item of track.items) walk(item);
    }
    return maxEnd;
}

/**
 * 出力タイムラインの総尺。visual レーンの全アイテム（html を含む）の最大終端と、
 * 音声の終端の大きい方。映像の後ろの HTML・字幕・音声も出力対象なので、media の
 * 最終終端では打ち切らない。実尺未解決（duration=0）の音源はここでは延長せず、
 * 再生・書き出し時のプローブで補完する。
 * basis は従来どおり、映像本体（media）が総尺を決めているときだけ 'visual'。
 */
export function timelineDurationSeconds(internal: InternalEdit): {
    seconds: number;
    basis: 'visual' | 'overlays-audio' | 'empty';
} {
    const mediaEnd = visualContentEndSeconds(internal);
    const visualEnd = visualLaneEndSeconds(internal);
    let audioEnd = 0;
    const walk = (item: InternalItem, lane: InternalLane): void => {
        if (lane === 'audio' && item.duration > 0) {
            audioEnd = Math.max(audioEnd, internalItemEndSeconds(item, internal));
        }
        for (const child of item.children) walk(child, lane);
    };

    for (const track of internal.tracks) {
        for (const item of track.items) walk(item, track.lane);
    }

    if (mediaEnd > 0 && mediaEnd >= visualEnd && mediaEnd >= audioEnd) {
        return { seconds: mediaEnd, basis: 'visual' };
    }
    const seconds = Math.max(visualEnd, audioEnd);
    return seconds > 0
        ? { seconds, basis: 'overlays-audio' }
        : { seconds: 0, basis: 'empty' };
}

/** 全トラックの明示アイテムを、親→子の深さ優先で列挙する。 */
export function* walkItems(internal: InternalEdit): Generator<InternalItem> {
    function* walk(item: InternalItem): Generator<InternalItem> {
        yield item;
        for (const child of item.children) yield* walk(child);
    }
    for (const track of internal.tracks) {
        for (const item of track.items) yield* walk(item);
    }
}

function toRecord(source: string | unknown): Record<string, unknown> | undefined {
    try {
        const text = typeof source === 'string' ? source : JSON.stringify(source);
        if (typeof text !== 'string') {
            return undefined;
        }
        const parsed = JSON.parse(text) as unknown;
        return isRecord(parsed) ? parsed : undefined;
    } catch {
        return undefined;
    }
}

// ---------------------------------------------------------------------------
// v2
// ---------------------------------------------------------------------------

function readV2Internal(raw: Record<string, unknown>): InternalEdit {
    const edit = readEditV2(raw);
    const fps = edit.output.fps;
    const sources: InternalSource[] = edit.sources.map(entry => ({
        id: entry.id,
        declaredPath: entry.path,
        path: entry.path,
        declaredProxy: entry.proxy,
        proxy: entry.proxy ?? null,
        ...(entry.chroma_key !== undefined && entry.chroma_key !== null ? { chromaKey: entry.chroma_key } : {}),
        declarationPath: `sources[${entry.id}]`,
        isDefault: false
    }));
    const pathOf = (id: string): string | undefined => sources.find(entry => entry.id === id)?.path;
    const chromaKeyOf = (id: string): unknown => sources.find(entry => entry.id === id)?.chromaKey;

    const warnings: string[] = [];
    const refCounters = new Map<TimelineTrackKind, number>();
    // P0 2026-08-21 render-path-unification (Lead 指摘・L1 fork 発見のドラッグ例外の根治):
    // legacy.index はトラック横断で一意な「宣言順の通し番号」でなければならない。以前は
    // track.items.forEach の**トラックごとにリセットされる** index をそのまま使っていたため、
    // 複数トラックが同じ legacy.collection（cuts/layers/overlays/sfx）へ寄与すると
    // index が衝突していた。mainVisualTrackId があった旧実装では「中身のある cuts トラックは
    // 常に高々 1 本」だったため踏まなかったが、統合後は複数の cuts トラックが通常状態になり、
    // apps/shell/extensions/akari-annotations の cutItemIds（legacy.index をキーにした配列）が
    // 後勝ちで上書き・穴あきになり、2 本目以降のトラックのクリップをドラッグすると
    // cutItemId() が例外を投げていた（同じ根から packages/render-cut/src/internal-render.mjs の
    // projectRendererCompatibilityEdit・packages/edit-store/src/internal-model.ts の
    // projectLegacyEdit 双方の「legacy.index で安定ソートして配列を組む」処理も、
    // 衝突する index のせいで宣言順とは違う順に並び替わり得た）。
    // legacyIndexCounters で collection 別に通し番号を発行し、buildV2Item 内の全 7 箇所の
    // legacy.index 代入をこれに差し替える。
    const legacyIndexCounters = new Map<string, number>();
    // P0 2026-08-21 render-path-unification: どの段（トラック）にあるかは、もう source.kind:'media'
    // アイテムの旧種別（cuts/layers）に一切影響しない。render-cut の cuts 経路
    // （packages/render-cut/src/cut-transform.mjs）が transform/crop/perspective/keyframes/
    // transition_out/speed/freeze の全機能集合を持つに至ったため、位置による「本編か否か」の
    // 推測（旧 mainVisualTrackId）自体を撤去した。media アイテムの旧種別は常に 'cuts'
    // （= layers 相当の見た目・機能も含めて描ける唯一の経路）。'layers' に残るのは、
    // まだ cuts 経路へ移していない機能（非 normal blend の合成時ブレンド演算・
    // アニメーションする perspective）を宣言するアイテムと、cuts の構造では同時表示できない
    // 時間重なりだけ（needsLayersEngine / computeOverlappingItemIds 参照）。
    // cuts の winner-take-all 経路では、同一トラック内だけでなく別 visual トラック間の
    // 同時表示も表現できない。先に全 visual media アイテムを横断して区間交差を求め、
    // 参加したアイテムを各トラックの build へ同じ集合として渡す。これにより preview / render
    // の両方が、トラックごとに独立した要素を合成できる layers 経路を選ぶ。
    const overlappingItemIds = computeOverlappingItemIds(edit.tracks.flatMap(track =>
        'items' in track && track.lane === 'visual' ? [track.items] : []
    ), pathOf, chromaKeyOf);
    const contentDurationFrames = edit.tracks.reduce((maximum, track) =>
        'items' in track && track.lane === 'visual' ? track.items.reduce((trackMaximum, item) =>
            Math.max(trackMaximum, item.at + item.duration), maximum) : maximum, 0);
    const tracks: InternalTrack[] = edit.tracks.map(track => {
        // P0 2026-08-21 render-path-unification (実測で発覚): 'cuts' 経路（concat チェーン）は
        // 同じトラック上の複数アイテムを「順番に連結される別セグメント」として扱う構造的前提を
        // 持つ。同じトラックに時間的に重なる（同時に映る）2 アイテムが乗っていると、
        // buildMultiSourceCutCommand の concat はそれらを連結された 1 本の内部クリップにしてしまい、
        // resolveCutTrackRanges が出力尺ぶんだけを先頭から trim するため、後ろに連結された
        // アイテムが黙って描画から消える（実測: fieldtest/2026-08-06-pip-perspective-crop-check
        // で pip-perspective-demo が消失することを非回帰監査で発見）。'layers' 経路は各アイテムを
        // 独立した重ね合わせとして扱うため、重なりを正しく表現できる唯一の経路である。
        // そのため、同一トラック内で他アイテムと時間区間が重なる media アイテムは、宣言内容に
        // 関わらず常に 'layers' 扱いにする（段の位置ではなく、そのトラック自身の中身が
        // 構造的に 'cuts' で表現不可能かどうかで決まる — 推測の再導入にはあたらない）。
        // legacyKindOfV2Track（トラック単位の旧種別・ref 採番元）にも同じ判定を渡す:
        // track.items[0] だけを見て 'cuts' と判定すると、実際には items[0] が重なりで 'layers' に
        // 倒れているのに track 自体は 'cuts' 名乗ったままになり、usesDefaultInternalTrackOrder が
        // 無関係に buildTrackStackPlan（実際には不要な余分なエンコード世代）へ倒れてしまう
        // （非回帰監査で実測: pip-perspective-crop-check が本来要らない track_stack を経由していた）。
        const kind = legacyKindOfV2Track(track, chromaKeyOf, overlappingItemIds);
        const ref = kind === 'captions' ? undefined : nextRef(refCounters, kind);
        // 旧 cuts の `track` は cuts 連結チェーンのキー（packages/edit-store/src/edit-store.ts の
        // computeCutTrackSegments）だが、これまでは「種別ごとの ref」をそのまま使っていた。
        // ref は cuts / layers / overlays で別々に 0 から振られるため、html や telop を先頭に
        // 持つトラック（例: 3D 地形 + 背景の静止画）の media は overlays / layers の ref を持ち、
        // 純粋な cuts トラックの ref と同じ番号に衝突する。衝突すると別々の物理トラックの cuts が
        // 1 本の連結チェーンに混ざり、2 本目以降のアイテムが自分の `at` を捨てて直前の終端へ
        // 前詰めされる（実機報告 2026-10-20 §1: 166.8 秒から前詰め・totalDuration 206.2 秒）。
        // cut に落ちる media を含むトラックには cuts 名前空間の ref を別に発行し、cuts の連結
        // キーを物理トラックごとに一意にする（純粋な cuts トラックの採番は従来どおり）。
        const cutRef = kind === 'cuts'
            ? ref
            : trackHasCutItems(track, chromaKeyOf, overlappingItemIds)
                ? nextRef(refCounters, 'cuts') : undefined;
        const items: InternalItem[] = [];
        if ('items' in track) {
            track.items.forEach(item => {
                const built = buildV2Item(
                    item, fps, ref ?? 0, track.lane, pathOf, chromaKeyOf, legacyIndexCounters, edit.output.width,
                    overlappingItemIds.has(item.id), 0, undefined, cutRef
                );
                if (built.warning) {
                    warnings.push(built.warning);
                }
                items.push(built.item);
            });
        } else {
            const normalized = buildV2Item(
                {
                    id: track.id,
                    at: 0,
                    duration: contentDurationFrames,
                    source: { kind: 'captions', path: 'captions.json' }
                },
                fps, 0, 'visual', pathOf, chromaKeyOf, legacyIndexCounters, edit.output.width
            ).item;
            items.push(normalized);
            // BEFORE の内部モデル JSON とバイト等価を保つため、旧 content 由来の派生 items は
            // JSON 直列化へ出さない。通常の内部消費者は items[0] の captions 袋を読めるが、
            // 非列挙 toJSON はこの派生ビューだけを空配列として直列化する。
            Object.defineProperty(items, 'toJSON', { value: () => [], enumerable: false });
        }
        return {
            id: track.id,
            lane: track.lane,
            z: track.z,
            ...(track.name !== undefined ? { name: track.name } : {}),
            ...(track.muted === undefined ? {} : { muted: track.muted }),
            origin: 'declared' as const,
            ...('content' in track ? { content: { from: 'captions.json' as const } } : {}),
            items,
            legacy: { kind, ...(ref === undefined ? {} : { ref }) }
        };
    });

    // 旧 top-level audio と tracks[] 音声が同居すると、後者に加えてこの fallback も射影される。
    // どちらを優先するかは未裁定なので、旧 fixture の互換挙動を変えず二重計上の可能性を残す。
    addV2AudioItems(tracks, edit.audio, fps, legacyIndexCounters);
    hideEmptyChildrenForCompatibility(tracks);
    synthesizeHiddenTransitionHandlesForRender(tracks, fps);
    return {
        output: {
            width: edit.output.width,
            height: edit.output.height,
            fps,
            ...(edit.output.look !== undefined ? { look: edit.output.look } : {})
        },
        sources,
        ...(edit.sync_groups !== undefined ? { syncGroups: structuredClone(edit.sync_groups) } : {}),
        sourceTableDeclared: true,
        emptyProject: sources.length === 0,
        tracks,
        tracksDeclared: true,
        warnings,
        declaration: {
            ...(edit.audio !== undefined ? { audio: edit.audio } : {}),
            ...(edit.captions !== undefined ? { captions: edit.captions } : {})
        }
    };
}

function hideEmptyChildrenForCompatibility(tracks: InternalTrack[]): void {
    const visit = (item: InternalItem): void => {
        for (const child of item.children) visit(child);
        if (item.children.length !== 0 || !Object.prototype.propertyIsEnumerable.call(item, 'children')) return;
        delete (item as { children?: InternalItem[] }).children;
        Object.defineProperty(item, 'children', { value: [], enumerable: false, writable: true });
    };
    for (const track of tracks) for (const item of track.items) visit(item);
}

/**
 * render-cut に加え shell プレビューの summary と Web UI の readRenderEdit も
 * item.declaration を読む。そのため出荷プレビューはこの合成済み実重なりを既存窓として描く。
 * UI / lint が読む item の at/duration/source と legacy.value は生タイムラインのまま保ち、
 * 突き合わせ境界の隠れのりしろだけを declaration 上の物理重なりへ合成して既存
 * xfade/acrossfade と 2 つのプレビューへ渡す。生 cuts を直接読む消費者の隠れのりしろ経路とは
 * packages/edit-store/test/transition-window-path-equivalence.test.mjs で等価性を固定する。
 */
function synthesizeHiddenTransitionHandlesForRender(tracks: InternalTrack[], fps: number): void {
    const speedOf = (item: InternalItem): number => {
        const speed = item.declaration.speed;
        return typeof speed === 'number' && Number.isFinite(speed) && speed > 0 ? speed : 1;
    };
    for (const track of tracks) {
        if (track.lane !== 'visual') continue;
        const cuts = track.items.filter((item): item is InternalItem & { source: InternalMediaSource } =>
            item.legacy.collection === 'cuts' && item.source.kind === 'media'
        );
        const clips: TransitionPlanClip[] = cuts.map((item, index) => {
            const still = isStillImageSourcePath(item.source.path);
            const transition = item.declaration.transition_out;
            return {
                id: String(index),
                startSeconds: item.at,
                lengthSeconds: item.duration,
                headRoomSeconds: still ? Number.POSITIVE_INFINITY : Math.max(0, item.source.in / speedOf(item)),
                tailRoomSeconds: still ? Number.POSITIVE_INFINITY : undefined,
                ...(isRecord(transition) && typeof transition.duration === 'number'
                    && Number.isFinite(transition.duration) && transition.duration > 0 ? {
                    transitionOut: {
                        declaredSeconds: transition.duration,
                        align: readTransitionAlign(transition.align),
                        fill: readTransitionFill(transition.fill) === 'freeze'
                    }
                } : {}),
                // 既存のフリーズがあるクリップの頭は、止め絵で埋める対象にしない。
                ...(isRecord(item.declaration.freeze) ? { holdBlocked: true } : {})
            };
        });
        const plans = planTrackTransitions(clips, { fps });
        for (const plan of plans) {
            if (plan.legacyOverlap) continue;
            const outgoing = cuts[Number(plan.earlierId)];
            const incoming = cuts[Number(plan.laterId)];
            if (!outgoing || !incoming) continue;
            if (plan.state === 'none') {
                const { transition_out: unused, ...declaration } = outgoing.declaration;
                outgoing.declaration = declaration;
                continue;
            }
            const transition = outgoing.declaration.transition_out;
            if (!isRecord(transition)) continue;
            const { align: unusedAlign, fill: unusedFill, ...renderTransition } = transition;
            // 頭の余りを越える分は、後のクリップを早めずに最初のコマの前出し（transitionHold）で持つ。
            const hold = plan.freezeIncomingSeconds > 0 ? plan.freezeIncomingSeconds : 0;
            const head = -plan.startOffsetSeconds - hold;
            const tail = plan.endOffsetSeconds;
            const outgoingSpeed = speedOf(outgoing);
            const incomingSpeed = speedOf(incoming);
            const incomingStill = isStillImageSourcePath(incoming.source.path);
            const currentEnd = outgoing.at + outgoing.duration;
            outgoing.declaration = {
                ...outgoing.declaration,
                out: Number(outgoing.declaration.out)
                    + (plan.cutSeconds + tail - currentEnd) * outgoingSpeed,
                transition_out: { ...renderTransition, duration: plan.effectiveSeconds }
            };
            const freeze = incoming.declaration.freeze;
            const shiftedFreeze = isRecord(freeze) && typeof freeze.at_sec === 'number'
                ? { freeze: { ...freeze, at_sec: freeze.at_sec + head } } : {};
            incoming.declaration = incomingStill
                ? {
                    ...incoming.declaration,
                    at: Number(incoming.declaration.at) - head,
                    out: Number(incoming.declaration.out) + head * incomingSpeed,
                    ...shiftedFreeze
                }
                : {
                    ...incoming.declaration,
                    at: Number(incoming.declaration.at) - head,
                    in: Math.max(0, Number(incoming.declaration.in) - head * incomingSpeed),
                    ...shiftedFreeze,
                    ...(hold > 0 ? { transitionHold: { headSeconds: hold } } : {})
                };
        }
    }
}

function legacyKindOfV2Track(
    track: TrackV2 & { z: number },
    chromaKeyOf: (sourceId: string) => unknown,
    overlappingItemIds: ReadonlySet<string>
): TimelineTrackKind {
    if (!('items' in track)) {
        return 'captions';
    }
    if (track.lane === 'audio') {
        return 'audio';
    }
    const first = track.items[0];
    switch (first?.source.kind) {
        case 'html': return 'overlays';
        case 'shape': return 'overlays';
        case 'captions': return 'captions';
        case 'telop':
        case 'filter':
        case 'group':
        case 'caption': return 'layers';
        // 空トラック（first === undefined）は中身が無く旧種別は名目上のものでしかない。'layers' を
        // 既定にする: 'cuts' にすると、このトラックも nextRef の 'cuts' カウンタを消費して
        // しまい、後続の実際に中身がある cuts トラックの ref 番号がずれる
        // （旧 track: N を見る needsGapAwareCutTimeline が誤って gap-aware 経路へ倒れる）。
        // 'layers' は別カウンタなので、空トラックの存在が実クリップの分類・ref に影響しない
        // （P0 2026-08-20 track-identity-and-duration r1 で踏んだのと同じ罠）。
        default: return first === undefined
            || track.items.some(item => overlappingItemIds.has(item.id))
            || needsLayersEngine(first, chromaKeyOf, overlappingItemIds.has(first.id))
            ? 'layers' : 'cuts';
    }
}

/**
 * このトラックの media アイテムのうち、cuts 経路（連結チェーン）へ投影されるものが
 * 1 つ以上あるか。buildV2Item と同じ判定（needsLayersEngine + 時間重なり）を使う。
 * group の子も projectLegacyEdit の flattenGroupDescendants で cuts に載るため辿る
 * （子は buildV2Item と同じく重なり判定を渡さない）。
 */
function trackHasCutItems(
    track: TrackV2 & { z: number },
    chromaKeyOf: (sourceId: string) => unknown,
    overlappingItemIds: ReadonlySet<string>
): boolean {
    if (!('items' in track) || track.lane !== 'visual') return false;
    const visit = (item: ItemV2, topLevel: boolean): boolean => {
        if (item.source.kind === 'media') {
            return !needsLayersEngine(item, chromaKeyOf, topLevel && overlappingItemIds.has(item.id));
        }
        return 'items' in item && Array.isArray(item.items)
            && item.items.some(child => visit(child, false));
    };
    return track.items.some(item => visit(item, true));
}

// P0 2026-08-21 render-path-unification: cuts 経路（packages/render-cut/src/cut-transform.mjs）へ
// まだ移していない機能を宣言する media アイテム、または computeOverlappingItemIds が
// 同時表示のために指定した media アイテムだけが 'layers' に残る。機能判定自体は段を見ないが、
// 重なり判定は宣言された時刻とトラックの z 関係を使う。
// - blend: 'normal' 以外は合成時（前面までに何があるか）に依存するブレンド演算が要り、
//   それは packages/render-cut/src/layers.mjs にしか実装が無い
// - perspective keyframes: ffmpeg の perspective フィルタはフレームごとの式評価に対応しないため、
//   layers.mjs は宣言全体を静的な複数レイヤーへ事前展開している（layer-keyframes.mjs の
//   expandLayerForPerspectiveKeyframes）。この展開は t/duration ベースの layers 配列専用で、
//   at/in/out ベースの cuts 配列へは未移植（本タスクのスコープ外。report.md 参照）
// chromaKeyOf: 宣言（item.source.chroma_key）が無いときは素材表の既定（sources[].chroma_key）に
// フォールバックする（copyMediaSourceFields / appendMultiSourceChromaKey と同じ解決順）。
function needsLayersEngine(
    item: ItemV2, chromaKeyOf?: (sourceId: string) => unknown, hasOverlappingSibling = false
): boolean {
    if (item.source.kind !== 'media') return false;
    if ('mask' in item && item.mask !== undefined) return true;
    if ('regions' in item && Boolean(item.regions?.length)) return true;
    if (('frame' in item && item.frame !== undefined) || (item.crop?.rotate ?? 0) !== 0
        || ('erase' in item && item.erase !== undefined) || ('flip' in item && item.flip !== undefined)) return true;
    if (item.blend !== undefined && item.blend !== 'normal') return true;
    if (Array.isArray(item.keyframes) && item.keyframes.some(point =>
        point && typeof point === 'object' && 'perspective' in point && point.perspective !== undefined
    )) return true;
    // cuts 経路の chroma_key（packages/render-cut/src/plan.mjs の appendMultiSourceChromaKey）と
    // layers 経路の chroma_key（layers.mjs）は意味が異なる: cuts はキー抜き部分を「指定/既定の
    // 背景色・背景画像で塗りつぶす」実装、layers は「透過にして下のトラックを見せる」実装で、
    // background 差し替えの手段を持たない（layers.mjs 自身が宣言時に警告する）。
    // どちらを選ぶかは「background を宣言したか」というアイテム自身の宣言だけで決まる
    // （段の位置には依存しない）: background 宣言ありは cuts でしか実現できないため cuts へ、
    // background 宣言なし（透過して下を見せる意図）は layers へ。
    const chromaKey = item.source.chroma_key ?? chromaKeyOf?.(item.source.src);
    if (chromaKey !== undefined && chromaKey !== null) {
        const hasBackground = typeof chromaKey === 'object'
            && typeof (chromaKey as { background?: unknown }).background === 'string'
            && (chromaKey as { background: string }).background.length > 0;
        if (!hasBackground) return true;
    }
    // 'cuts'（concat チェーン）は同一トラック上の複数アイテムを「順に連結される別セグメント」
    // として扱う構造的前提を持つ。同じトラックに時間的に重なる 2 アイテムが乗っていると、
    // concat はそれらを連結した 1 本の内部クリップにしてしまい、出力尺ぶんだけを先頭から
    // trim するため、後ろに連結されたアイテムが黙って描画から消える（readV2Internal の
    // computeOverlappingItemIds 呼び出し側コメント参照。実測で発見: fieldtest の
    // pip-perspective-crop-check で同一トラックの 2 番目の PiP が消失していた）。
    if (hasOverlappingSibling) return true;
    return false;
}

// P0 2026-08-23 cuts-cross-track-overlap: 'cuts' 経路は同一トラック内の同時表示だけでなく、
// 別トラック間の同時表示も winner-take-all になり、下段を描画できない。全 visual トラックの
// items[] を総当りで比較し、半開区間 [at, at+duration) が正の長さで交差する media アイテムを
// layers へ退避する。終端と開始が接するだけなら交差ではない。同一トラックの交差は両方を
// layers へ送る。別トラックの交差は、下段を cuts の不透明な基底として残し、上段が全画面不透明
// ではない宣言を持つときだけ layers へ送る。上段が全画面不透明なら winner-take-all でも同じ絵に
// なるのは、下段が全部 cuts の場合だけ。下段に layers として描かれるアイテムがあると、上段 cuts は
// その下に描かれるため、不動点まで上段も layers へ退避する（#90）。「全画面不透明」は宣言から証明できる場合に
// 限る: アルファを運べるコンテナ（webm / mov）のソースは単位元 transform でも不透明を証明
// できないため退避対象（needsCrossTrackLayers 参照）。
//
// transition_out は同一トラックの隣接カットが意図的に作る狭い重なりで、cuts/xfade が表現する。
// その例外は同一トラックのペアだけに適用する。別トラックとの交差は transition の有無にかかわらず
// 真の同時表示なので layers へ退避する。
export interface CrossTrackLayerEvacuation {
    itemId: string;
    trackId: string;
    causeItemId: string;
    causeTrackId: string;
    overlapStartFrames: number;
    overlapEndFrames: number;
}

interface OverlapItemGroup {
    items: readonly ItemV2[];
    trackId: string;
}

interface OverlapAnalysis {
    itemIds: Set<string>;
    crossTrackEvacuations: CrossTrackLayerEvacuation[];
}

function analyzeOverlappingItems(
    itemGroups: readonly OverlapItemGroup[],
    pathOf?: (sourceId: string) => string | undefined,
    chromaKeyOf?: (sourceId: string) => unknown
): OverlapAnalysis {
    const overlapping = new Set<string>();
    const crossTrackEvacuations: CrossTrackLayerEvacuation[] = [];
    const entries = itemGroups.flatMap((group, trackIndex) =>
        group.items.map(item => ({ item, trackIndex, trackId: group.trackId }))
    );
    for (let i = 0; i < entries.length; i++) {
        const { item: a, trackIndex: aTrackIndex, trackId: aTrackId } = entries[i];
        if (a.source.kind !== 'media') continue;
        for (let j = i + 1; j < entries.length; j++) {
            const { item: b, trackIndex: bTrackIndex, trackId: bTrackId } = entries[j];
            if (b.source.kind !== 'media') continue;
            if (!(a.at < b.at + b.duration && b.at < a.at + a.duration)) continue;
            const sameTrack = aTrackIndex === bTrackIndex;
            if (sameTrack
                && (a.source.transition_out !== undefined || b.source.transition_out !== undefined)) continue;
            if (sameTrack) {
                overlapping.add(a.id);
                overlapping.add(b.id);
            } else {
                const upperIsA = aTrackIndex > bTrackIndex;
                const upper = upperIsA ? a : b;
                const lower = upperIsA ? b : a;
                if (needsCrossTrackLayers(upper, pathOf)) {
                    overlapping.add(upper.id);
                    crossTrackEvacuations.push({
                        itemId: upper.id,
                        trackId: upperIsA ? aTrackId : bTrackId,
                        causeItemId: lower.id,
                        causeTrackId: upperIsA ? bTrackId : aTrackId,
                        overlapStartFrames: Math.max(a.at, b.at),
                        overlapEndFrames: Math.min(a.at + a.duration, b.at + b.duration)
                    });
                }
            }
        }
    }
    // 各パスの開始時点の集合だけを原因判定に使う。同じ upper に複数の lower が
    // 重なれば全て記録し、新しく退避した upper は次のパスから原因にする。
    for (;;) {
        const newlyEvacuated = new Set<string>();
        for (let i = 0; i < entries.length; i++) {
            const { item: lower, trackIndex: lowerTrackIndex, trackId: lowerTrackId } = entries[i];
            const lowerIsLayer = lower.source.kind === 'media'
                ? needsLayersEngine(lower, chromaKeyOf, overlapping.has(lower.id))
                : lower.source.kind === 'telop' || lower.source.kind === 'filter';
            if (!lowerIsLayer) continue;
            for (let j = 0; j < entries.length; j++) {
                const { item: upper, trackIndex: upperTrackIndex, trackId: upperTrackId } = entries[j];
                if (upperTrackIndex <= lowerTrackIndex || upper.source.kind !== 'media'
                    || overlapping.has(upper.id) || needsLayersEngine(upper, chromaKeyOf, false)) continue;
                if (!(lower.at < upper.at + upper.duration && upper.at < lower.at + lower.duration)) continue;
                newlyEvacuated.add(upper.id);
                crossTrackEvacuations.push({
                    itemId: upper.id,
                    trackId: upperTrackId,
                    causeItemId: lower.id,
                    causeTrackId: lowerTrackId,
                    overlapStartFrames: Math.max(lower.at, upper.at),
                    overlapEndFrames: Math.min(lower.at + lower.duration, upper.at + upper.duration)
                });
            }
        }
        if (newlyEvacuated.size === 0) break;
        for (const id of newlyEvacuated) overlapping.add(id);
    }
    return { itemIds: overlapping, crossTrackEvacuations };
}

function computeOverlappingItemIds(
    itemGroups: readonly (readonly ItemV2[])[],
    pathOf?: (sourceId: string) => string | undefined,
    chromaKeyOf?: (sourceId: string) => unknown
): Set<string> {
    return analyzeOverlappingItems(itemGroups.map((items, index) => ({
        items,
        trackId: String(index)
    })), pathOf, chromaKeyOf).itemIds;
}

/**
 * 別 visual track との重なりが原因で upper item が layers へ退避される組を返す。
 * edit-lint と UI は理由文言に必要な相手 id を、この単一定義から得る。
 */
export function findCrossTrackLayerEvacuations(edit: unknown): CrossTrackLayerEvacuation[] {
    const parsed = readEditV2(edit);
    const pathOf = (id: string): string | undefined => parsed.sources.find(entry => entry.id === id)?.path;
    const chromaKeyOf = (id: string): unknown => parsed.sources.find(entry => entry.id === id)?.chroma_key ?? undefined;
    return analyzeOverlappingItems(parsed.tracks.flatMap(track =>
        track.lane === 'visual' && 'items' in track
            ? [{ items: track.items, trackId: track.id }]
            : []
    ), pathOf, chromaKeyOf).crossTrackEvacuations;
}

// cuts の winner-take-all が下段を隠してよいのは、上段が全画面を不透明に覆い、下段が全部 cuts の場合だけ。
// 下段に layers があれば上段 cuts はその下に描かれるため、不動点で上段も退避する（#90）。
// 全画面不透明なソースで transform の単位元を明示しただけなら従来経路を維持する。crop / 半透明 / keyframes は、
// 現在または途中フレームで下段が見える可能性があるため宣言の存在だけで layers へ退避する。
// 加えて、アルファを運べるコンテナ（webm / mov — 本製品のマット生成パイプラインの出力形式）は
// 宣言からは不透明を証明できないため、単位元 transform でも layers へ退避する。単位元 transform の
// 全画面アルファ webm（例: mask-top.webm）が cuts に残ると、プレビューの平坦化で
// マットが本編の勝者になり「ソース範囲がほぼ同一の縮退セグメント群」を作って
// 再生ヘッドが境界で巻き戻る（2026-08-26 akari-reel 実機・15.5s→11.2s ループの真因）。
// 静止画は natural size が出力と一致する保証がなく、形式によっては alpha も運ぶため、
// 全画面不透明を証明できず単位元 transform でも layers へ退避する（jpg / bmp もサイズの理由で同じ）。
// このパターンはアルファを運べる動画コンテナ用。静止画は isStillImageSourcePath で別途判定する。
const ALPHA_CAPABLE_MEDIA_SOURCE_PATTERN = /\.(webm|mov)$/iu;

function isAlphaCapableMediaSourcePath(path: unknown): boolean {
    return typeof path === 'string' && ALPHA_CAPABLE_MEDIA_SOURCE_PATTERN.test(path);
}

function needsCrossTrackLayers(item: ItemV2, pathOf?: (sourceId: string) => string | undefined): boolean {
    const transform = item.transform;
    return (transform?.scale !== undefined && transform.scale !== 1)
        || (transform?.scaleX !== undefined && transform.scaleX !== 1)
        || (transform?.scaleY !== undefined && transform.scaleY !== 1)
        || (transform?.x !== undefined && transform.x !== 0)
        || (transform?.y !== undefined && transform.y !== 0)
        || (transform?.rotate !== undefined && transform.rotate !== 0)
        || item.crop !== undefined
        || (item.source.kind === 'media' && 'frame' in item && item.frame !== undefined)
        || (item.opacity !== undefined && item.opacity < 1)
        || item.keyframes !== undefined
        || (item.source.kind === 'media' && 'mask' in item && item.mask !== undefined)
        || (item.source.kind === 'media' && 'regions' in item && Boolean(item.regions?.length))
        || (item.source.kind === 'media' && (('erase' in item && item.erase !== undefined) || ('flip' in item && item.flip !== undefined)))
        || (item.source.kind === 'media' && isStillImageSourcePath(pathOf?.(item.source.src)))
        || (item.source.kind === 'media' && isAlphaCapableMediaSourcePath(pathOf?.(item.source.src)));
}

function nextRef(counters: Map<TimelineTrackKind, number>, kind: TimelineTrackKind): number {
    const ref = counters.get(kind) ?? 0;
    counters.set(kind, ref + 1);
    return ref;
}

// P0 2026-08-21 render-path-unification: legacy.collection（cuts/layers/overlays/sfx）ごとに
// トラック横断で一意・宣言順（trackの配列順→そのtrack内のitem順）の通し番号を発行する。
// readV2Internal 自身の comment 参照（Lead 指摘・L1 fork 発見のドラッグ例外の根治）。
function nextLegacyIndex(counters: Map<string, number>, collection: string): number {
    const index = counters.get(collection) ?? 0;
    counters.set(collection, index + 1);
    return index;
}

function buildV2Item(
    item: ItemV2 | AudioMediaItemV2,
    fps: number,
    ref: number,
    lane: InternalLane,
    pathOf: (id: string) => string | undefined,
    chromaKeyOf: (sourceId: string) => unknown,
    legacyIndexCounters: Map<string, number>,
    outputWidth: number,
    hasOverlappingSibling = false,
    parentAtFrames = 0,
    parentId?: string,
    cutRef?: number
): { item: InternalItem; warning?: string } {
    const built = lane === 'audio'
        ? buildV2AudioItem(item as AudioMediaItemV2, fps, ref, pathOf, legacyIndexCounters)
        : buildV2VisualItem(
            item as ItemV2, fps, ref, pathOf, chromaKeyOf, legacyIndexCounters, hasOverlappingSibling,
            parentAtFrames, parentId, outputWidth, cutRef
        );
    const children = lane === 'visual' && 'items' in item && Array.isArray(item.items)
        ? item.items.map(child => buildV2Item(
            child, fps, ref, 'visual', pathOf, chromaKeyOf, legacyIndexCounters, outputWidth, false,
            built.item.atFrames, built.item.id, cutRef
        ).item)
        : [];
    if (children.length > 0 || ('items' in item && Array.isArray(item.items))) {
        built.item.children = children;
    } else {
        delete (built.item as { children?: InternalItem[] }).children;
        Object.defineProperty(built.item, 'children', { value: children, enumerable: false, writable: true });
    }
    if (lane === 'visual' && item.source.kind === 'group') {
        // 字幕の描画窓だけを固定尺に収める。edit.json の子の時刻・尺は変更しない。
        const groupItem = item as ItemV2;
        const clipStart = built.item.atFrames;
        const clipEnd = clipStart + built.item.durationFrames;
        const clipCaptions = (node: InternalItem): void => {
            if (node.source.kind === 'caption') {
                node.groupCaptionLocal ??= {
                    transform: node.declaration.transform as TransformV2 | undefined,
                    opacity: typeof node.declaration.opacity === 'number' ? node.declaration.opacity : undefined
                };
                const start = Math.max(clipStart, node.atFrames);
                const end = Math.min(clipEnd, node.atFrames + node.durationFrames);
                node.atFrames = start;
                node.durationFrames = Math.max(0, end - start);
                node.at = start / fps;
                node.duration = node.durationFrames / fps;
                const transform = composeTransforms(groupItem.transform, node.declaration.transform as TransformV2 | undefined);
                node.declaration = { ...node.declaration,
                    ...(transform ? { transform } : {}),
                    ...(groupItem.opacity !== undefined
                        ? { opacity: groupItem.opacity * (typeof node.declaration.opacity === 'number' ? node.declaration.opacity : 1) }
                        : {}) };
                if (node.durationFrames === 0) node.declaration = { ...node.declaration, hidden: true };
            }
            for (const child of node.children) clipCaptions(child);
        };
        for (const child of children) clipCaptions(child);
    }
    if (parentId !== undefined) built.item.parentId = parentId;
    return built;
}

function buildV2VisualItem(
    item: ItemV2,
    fps: number,
    ref: number,
    pathOf: (id: string) => string | undefined,
    chromaKeyOf: (sourceId: string) => unknown,
    legacyIndexCounters: Map<string, number>,
    hasOverlappingSibling = false,
    parentAtFrames = 0,
    parentId?: string,
    outputWidth = 1920,
    cutRef?: number
): { item: InternalItem; warning?: string } {
    const atFrames = parentAtFrames + item.at;
    const durationFrames = item.duration;
    const at = atFrames / fps;
    const duration = durationFrames / fps;
    const declaredKeyframes = (item as unknown as { keyframes?: ItemV2['keyframes'] | KeyframesReferenceV2 }).keyframes;
    const captionSwitch = (item as unknown as { captions?: 'on' | 'off' }).captions;
    const keyframes = Array.isArray(declaredKeyframes)
        ? declaredKeyframes.map(keyframe => ({ ...keyframe, t: keyframe.t / fps })) : undefined;
    const common = {
        ...(item.hidden !== undefined ? { hidden: item.hidden } : {}),
        ...(item.transform !== undefined ? { transform: item.transform } : {}),
        ...(item.opacity !== undefined ? { opacity: item.opacity } : {}),
        ...(item.blend !== undefined ? { blend: item.blend } : {}),
        ...(item.crop !== undefined ? { crop: item.crop } : {}),
        ...(item.source.kind === 'media' && 'frame' in item && item.frame !== undefined ? { frame: structuredClone(item.frame) } : {}),
        ...(item.source.kind === 'media' && 'erase' in item && item.erase !== undefined ? { erase: structuredClone(item.erase) } : {}),
        ...(item.source.kind === 'media' && 'maskFeather' in item && item.maskFeather !== undefined ? { maskFeather: item.maskFeather } : {}),
        ...(item.source.kind === 'media' && 'regions' in item && item.regions !== undefined
            ? { regions: item.regions.map(region => ({ ...structuredClone(region), maskRef: pathOf(region.maskRef) ?? region.maskRef })) } : {}),
        ...(item.source.kind === 'media' && 'flip' in item && item.flip !== undefined ? { flip: { ...item.flip } } : {}),
        ...(item.adjust !== undefined ? { adjust: structuredClone(item.adjust) } : {}),
        ...(item.perspective !== undefined ? { perspective: item.perspective } : {}),
        ...(item.motion !== undefined ? { motion: structuredClone(item.motion) } : {}),
        ...(item.animator !== undefined ? { animator: structuredClone(item.animator) } : {}),
        ...(keyframes !== undefined ? { keyframes } : {}),
        ...(item.slot !== undefined ? { slot: structuredClone(item.slot) } : {}),
        ...(item.source.kind === 'media' && 'mask' in item && item.mask !== undefined
            ? { mask: pathOf(item.mask) ?? item.mask } : {}),
        ...(item.source.kind === 'media' && captionSwitch !== undefined ? { captions: captionSwitch } : {})
    };
    const finish = (built: { item: InternalItem; warning?: string }): { item: InternalItem; warning?: string } => {
        if (item.source.kind === 'media' && captionSwitch !== undefined) built.item.captions = captionSwitch;
        if (!Array.isArray(declaredKeyframes) && declaredKeyframes !== undefined) {
            built.item.keyframesRef = { ...declaredKeyframes };
        }
        if (parentId !== undefined) {
            const relativeSeconds = item.at / fps;
            switch (item.source.kind) {
                case 'media':
                    built.item.declaration = { ...built.item.declaration, at: relativeSeconds };
                    break;
                case 'html':
                case 'shape':
                    built.item.declaration = { ...built.item.declaration, start: relativeSeconds };
                    break;
                case 'telop':
                case 'filter':
                    built.item.declaration = { ...built.item.declaration, t: relativeSeconds };
                    break;
                default:
                    break;
            }
        }
        return built;
    };
    switch (item.source.kind) {
        case 'media': {
            const path = pathOf(item.source.src);
            const source: InternalMediaSource = {
                kind: 'media',
                sourceId: item.source.src,
                ...(path !== undefined ? { path } : {}),
                in: item.source.in,
                out: item.source.out
            };
            // 1 フレーム以内の差は速度変更ではなく尺合わせなので、trim の素材窓を詰める。
            // それを超える差だけを本物の速度変更として旧 cuts[].speed へ写す。
            const span = item.source.out - item.source.in;
            const freezeSeconds = isRecord(item.source.freeze)
                && typeof item.source.freeze.duration_sec === 'number'
                && Number.isFinite(item.source.freeze.duration_sec)
                ? Math.max(0, item.source.freeze.duration_sec) : 0;
            const playbackDuration = Math.max(0, duration - freezeSeconds);
            // r4 (Codex re-review, MAJOR): a genuine zero output duration (item.duration === 0,
            // schema-valid per requireInteger's own minimum of 0 -- see edit-v2.ts) used to fall
            // through the `!alignsDuration` branch below (span=out-in is almost always far more
            // than one frame away from playbackDuration=0, so alignsDuration is false) straight to
            // `cutOut = item.source.out`, with speed left undefined because the speed formula
            // (span / playbackDuration) would divide by zero -- projecting a supposedly-invisible
            // 0-duration item as a REAL cut playing its entire declared source span at normal
            // speed. A zero output duration means zero output duration regardless of how much
            // source range happens to be declared alongside it, so this is checked first and
            // short-circuits straight to a true zero-length segment (cutOut = cutIn); speed is
            // moot for a zero-length segment either way.
            //
            // r5 (Codex re-review): the short-circuit condition must be `durationFrames === 0`
            // (the item's own DECLARED output duration), not `playbackDuration === 0` -- those two
            // are NOT the same thing. A whole-region freeze (e.g. duration: 1s with
            // freeze.duration_sec: 1s -- hold a single seed frame for the entire declared,
            // genuinely positive, 1-second duration) also has playbackDuration === 0 (all of that
            // 1 second is frozen hold, zero of it is "moving playback"), but this is a completely
            // different, legitimate case from a true zero-duration item: the clip IS visible for a
            // full second, it just never advances past its first frame. Short-circuiting THIS case
            // to cutOut = cutIn as well collapsed its trim window to a literal zero-frame stream,
            // which starves freeze's own seed-frame acquisition (appendFreezeAwareVideoTrim,
            // packages/render-cut/src/cut-freeze.mjs) of any frame to hold at all. Checking the
            // item's own declared duration directly, instead of the freeze-adjusted
            // playbackDuration, leaves every positive-duration freeze clip on exactly the
            // pre-r4 alignsDuration/speed logic below (byte-identical to before this whole
            // duration:0 investigation started), and only ever short-circuits a genuinely
            // zero-duration item.
            const alignsDuration = Math.abs(span - playbackDuration) <= 1 / fps + 1e-9;
            const cutOut = durationFrames === 0
                ? item.source.in
                : (alignsDuration ? item.source.in + playbackDuration : item.source.out);
            const speed = playbackDuration > 0 && !alignsDuration ? span / playbackDuration : undefined;
            // r5 (Codex re-review) tried dropping a zero-length projected segment
            // (durationFrames === 0) ENTIRELY at this stage (legacy.value: undefined) rather than
            // emitting it as a degenerate cut, reasoning that it is rejected downstream anyway by
            // both edit-lint's cuts.range check and render-cut's validateEditShape.
            //
            // r6 (Codex re-review) found that drop was itself broken and reverted it: (a)
            // render-cut has a SEPARATE projection path (internal-render.mjs's
            // projectRendererCompatibilityEdit, consumed by plan.mjs's track-stack construction)
            // that reconstructs in/out itself directly rather than reading legacy.value, so the
            // drop never actually reached that path -- a duration:0 item could still leak into a
            // render attempt through it. (b) A dropped item still consumes a legacy.index slot
            // (nextLegacyIndex below still runs) but vanishes from projectLegacyEdit's own
            // cuts[]/layers[] output, so any UI code that correlates "the Nth declared item" with
            // "the Nth projected legacy entry" (e.g. cutItemIds) could desync and a user's
            // edit/delete/drag could land on the WRONG item -- a new BLOCKER, not a fix. (c) the
            // "reuses the established telop/filter legacy.value:undefined pattern" framing was
            // itself inaccurate: that case re-inserts a declaration into layers via a DIFFERENT
            // branch (see the telop/filter case elsewhere in this file), it does not silently drop
            // the item, so it was never really the same mechanism.
            //
            // Final adjudication (r6, control-tower call): duration:0 stays schema-valid but is
            // caught at the FRONT DOOR by edit-lint with a clear, purpose-built error message
            // (see edit-lint.mjs's own duration:0 check) -- neither the projection nor rendering
            // paths need to special-case it at all. This function projects a zero output duration
            // exactly like r4 did: a real (degenerate, in === out) cut/layer, using the
            // durationFrames === 0 short-circuit above (kept from r5 -- see that comment) purely
            // to make cutOut deterministic (cutIn, not a leftover full source span) for whatever
            // downstream code inspects it before lint has a chance to reject the project.
            // P0 2026-08-21 render-path-unification: 段（トラック）は一切見ない。needsLayersEngine
            // が false の media アイテムは常に 'cuts'（render-cut の cut-transform.mjs が
            // transform/crop/perspective/keyframes/transition_out/speed/freeze の全機能集合を持つ）。
            if (needsLayersEngine(item, chromaKeyOf, hasOverlappingSibling)) {
                const declaration = {
                    id: item.id, t: at, duration, kind: 'video', src: path ?? item.source.src,
                    in: item.source.in,
                    track: ref, ...common, ...copyMediaSourceFields(item.source, captionSwitch),
                    // cuts 側（下の EditCut / declaration）と同じく、素材窓が出力尺と 1 フレーム超ずれた
                    // ときの再生速度をレイヤー宣言にも渡す。落とすと out - in ≠ duration の追加映像が
                    // 等倍のまま伸びて（= 速度が落ちて）書き出される。
                    ...(speed !== undefined ? { speed } : {}),
                ...('audio' in item && item.audio === false ? { audio: false as const } : {})
                };
                const value = declaration as unknown as EditLayer;
                return finish({
                    item: {
                        id: item.id, atFrames, durationFrames, at, duration, children: [], source,
                        declaration,
                        legacy: { collection: 'layers', index: nextLegacyIndex(legacyIndexCounters, 'layers'), value }
                    }
                });
            }
            // cuts 連結チェーンのキー。物理トラックごとに一意な cutRef（別種別トラックの
            // media も含む）を優先し、cuts 種別トラックでは従来どおり ref を使う。
            const cutTrack = cutRef ?? ref;
            const value: EditCut = {
                in: item.source.in,
                out: cutOut,
                src: item.source.src,
                at,
                track: cutTrack,
                ...(speed !== undefined ? { speed } : {}),
                ...(item.transform !== undefined ? { transform: item.transform } : {}),
                ...(item.opacity !== undefined ? { opacity: item.opacity } : {}),
                ...copyMediaSourceFields(item.source, captionSwitch),
                ...('audio' in item && item.audio === false ? { audio: false as const } : {})
            };
            return finish({
                item: {
                    id: item.id, atFrames, durationFrames, at, duration, children: [], source,
                    declaration: {
                        id: item.id, src: item.source.src, in: item.source.in, out: cutOut, at, track: cutTrack,
                        ...common, ...copyMediaSourceFields(item.source, captionSwitch),
                ...('audio' in item && item.audio === false ? { audio: false as const } : {}), ...(speed !== undefined ? { speed } : {})
                    },
                    legacy: { collection: 'cuts', index: nextLegacyIndex(legacyIndexCounters, 'cuts'), value }
                }
            });
        }
        case 'html': {
            const declaration = {
                id: item.id, html: item.source.path, start: at, duration, track: ref,
                ...(item.source.vars !== undefined ? { vars: item.source.vars } : {}),
                ...(item.source.params !== undefined ? { params: item.source.params } : {}), ...common
            };
            const value: EditOverlay = {
                id: item.id,
                start: at,
                duration,
                track: ref,
                payload: declaration as Record<string, unknown>
            };
            return finish({
                item: {
                    id: item.id, atFrames, durationFrames, at, duration, children: [],
                    source: {
                        kind: 'html', html: item.source.path,
                        ...(item.source.params !== undefined ? { params: item.source.params } : {}),
                        ...(item.source.part !== undefined ? { part: item.source.part } : {}),
                        ...(item.source.style !== undefined ? { style: item.source.style } : {}),
                        ...(item.source.text !== undefined ? { text: item.source.text } : {}),
                        ...(item.source.elements !== undefined ? { elements: item.source.elements } : {}),
                        ...(item.source.exclude !== undefined ? { exclude: item.source.exclude } : {}),
                        ...(item.source.derivedFrom !== undefined ? { derivedFrom: item.source.derivedFrom } : {})
                    },
                    declaration,
                    legacy: { collection: 'overlays', index: nextLegacyIndex(legacyIndexCounters, 'overlays'), value }
                }
            });
        }
        case 'shape': {
            const html = shapeMarkup(item.source, item.id, outputWidth, item.transform);
            const declaration = {
                id: item.id, html, htmlPath: 'edit.json', start: at, duration, track: ref, ...common
            };
            const value: EditOverlay = {
                id: item.id,
                start: at,
                duration,
                track: ref,
                payload: declaration as Record<string, unknown>
            };
            return finish({
                item: {
                    id: item.id, atFrames, durationFrames, at, duration, children: [],
                    // Deliberately omit html here: sourceById stamps a string source.html into htmlPath,
                    // which render-inputs later treats as a filesystem path. overlay-runtime parts.mjs
                    // uses item.source.html ?? declaration.html, so markup falls back to the declaration;
                    // apps/shell consumers protect the absent field with typeof guards or try/catch.
                    source: { kind: 'html' } as InternalHtmlSource,
                    declaration,
                    legacy: { collection: 'overlays', index: nextLegacyIndex(legacyIndexCounters, 'overlays'), value }
                }
            });
        }
        case 'telop': {
            const source: InternalTelopSource = {
                kind: 'telop',
                preset: item.source.preset,
                ...(item.source.params !== undefined ? { params: item.source.params } : {}),
                ...(item.source.baked !== undefined ? { baked: item.source.baked } : {}),
                ...(item.source.from !== undefined ? { from: item.source.from } : {})
            };
            const declaration = {
                id: item.id, t: at, duration, kind: 'baked', src: item.source.baked,
                preset: item.source.preset, params: item.source.params, track: ref, ...common
            };
            if (item.source.baked === undefined) {
                return finish({
                    item: { id: item.id, atFrames, durationFrames, at, duration, children: [], source, declaration, legacy: { collection: 'layers', index: nextLegacyIndex(legacyIndexCounters, 'layers') } }
                });
            }
            const value: EditLayer = {
                id: item.id,
                t: at,
                duration,
                kind: 'baked',
                src: item.source.baked,
                track: ref,
                ...(item.source.preset !== undefined ? { preset: item.source.preset } : {}),
                ...(item.transform !== undefined ? { transform: item.transform } : {}),
                ...(item.opacity !== undefined ? { opacity: item.opacity } : {}),
                ...(item.blend !== undefined ? { blend: item.blend as LayerBlendMode } : {})
            };
            return finish({
                item: { id: item.id, atFrames, durationFrames, at, duration, children: [], source, declaration, legacy: { collection: 'layers', index: nextLegacyIndex(legacyIndexCounters, 'layers'), value } }
            });
        }
        case 'filter': {
            const source: InternalFilterSource = { kind: 'filter', filter: item.source.filter };
            return finish({
                item: {
                    id: item.id, atFrames, durationFrames, at, duration, children: [], source,
                    declaration: {
                        id: item.id, t: at, duration, kind: 'filter',
                        filter: item.source.filter, track: ref, ...common
                    },
                    legacy: { collection: 'layers', index: nextLegacyIndex(legacyIndexCounters, 'layers') }
                }
            });
        }
        case 'slot':
            return finish({ item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [],
                source: { kind: 'placeholder',
                    ...(item.slot?.intent !== undefined ? { intent: item.slot.intent } : {}),
                    ...(item.source.standin !== undefined ? { standin: item.source.standin } : {}),
                    ...(item.source.transition_out !== undefined ? { transition_out: structuredClone(item.source.transition_out) } : {}),
                    ...(item.slot?.frame !== undefined ? { frame: { ...item.slot.frame } } : {}),
                    ...(item.slot?.fit !== undefined ? { fit: item.slot.fit } : {}),
                    ...(item.slot !== undefined ? { slot: structuredClone(item.slot) } : {}) },
                declaration: { id: item.id, ...(item.name ? { name: item.name } : {}), at: item.at, duration: item.duration,
                    ...(item.source.transition_out !== undefined ? { transition_out: structuredClone(item.source.transition_out) } : {}),
                    ...common },
                legacy: { collection: 'items', index: nextLegacyIndex(legacyIndexCounters, 'items') }
            } });
        case 'group':
            return finish({ item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [],
                source: { kind: 'group', ...(item.source.canvas ? { canvas: item.source.canvas } : {}) }, declaration: { id: item.id, ...(item.name ? { name: item.name } : {}), at: item.at, duration: item.duration, ...common },
                legacy: { collection: 'items', index: nextLegacyIndex(legacyIndexCounters, 'items') }
            } });
        case 'captions':
            return finish({ item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [],
                source: { kind: 'captions', path: 'captions.json', ...(item.source.exclude !== undefined ? { exclude: item.source.exclude } : {}) },
                declaration: { id: item.id, at: item.at, duration: item.duration, ...common },
                legacy: { collection: 'items', index: nextLegacyIndex(legacyIndexCounters, 'items') }
            } });
        case 'caption':
            return finish({ item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [],
                source: { kind: 'caption', path: 'captions.json', id: item.source.id },
                declaration: { id: item.id, at: item.at, duration: item.duration, ...common },
                legacy: { collection: 'items', index: nextLegacyIndex(legacyIndexCounters, 'items') }
            } });
    }
}

function buildV2AudioItem(
    item: AudioMediaItemV2,
    fps: number,
    ref: number,
    pathOf: (id: string) => string | undefined,
    legacyIndexCounters: Map<string, number>
): { item: InternalItem } {
    const atFrames = item.at;
    const durationFrames = item.duration;
    const at = atFrames / fps;
    const duration = durationFrames / fps;
    if (item.source.kind === 'slot') {
        return { item: {
            id: item.id, atFrames, durationFrames, at, duration, children: [],
            source: { kind: 'placeholder',
                ...(item.slot?.intent !== undefined ? { intent: item.slot.intent } : {}),
                ...(item.source.standin !== undefined ? { standin: item.source.standin } : {}),
                ...(item.source.transition_out !== undefined ? { transition_out: structuredClone(item.source.transition_out) } : {}),
                ...(item.slot?.frame !== undefined ? { frame: { ...item.slot.frame } } : {}),
                ...(item.slot?.fit !== undefined ? { fit: item.slot.fit } : {}),
                ...(item.slot !== undefined ? { slot: structuredClone(item.slot) } : {}) },
            declaration: { id: item.id, at: item.at, duration: item.duration,
                ...(item.source.transition_out !== undefined ? { transition_out: structuredClone(item.source.transition_out) } : {}),
                ...(item.slot !== undefined ? { slot: structuredClone(item.slot) } : {}) },
            legacy: { collection: 'items', index: nextLegacyIndex(legacyIndexCounters, 'items') }
        } };
    }
    const inSeconds = item.source.in ?? 0;
    const sourceClipFx = {
        ...(item.source.speed !== undefined ? { speed: item.source.speed } : {}),
        ...(item.source.pitch_semitones !== undefined ? { pitch_semitones: item.source.pitch_semitones } : {}),
        ...(item.source.formant !== undefined ? { formant: item.source.formant } : {})
    };
    const itemClipFx = {
        ...(item.mute !== undefined ? { mute: item.mute } : {}),
        ...(item.role === 'speech' ? { role: 'speech', duration, track: ref } : {}),
        ...(item.denoise !== undefined ? { denoise: structuredClone(item.denoise) } : {}),
        ...(item.lowcut_hz !== undefined ? { lowcut_hz: item.lowcut_hz } : {})
    };
    const path = pathOf(item.source.src);
    const source: InternalMediaSource = {
        kind: 'media',
        sourceId: item.source.src,
        ...(path !== undefined ? { path } : {}),
        in: inSeconds,
        out: item.source.out ?? inSeconds,
        ...sourceClipFx
    };
    const resolvedPath = path ?? item.source.src;
    const role = item.role ?? 'sfx';

    if (role === 'narration' || role === 'speech') {
        const value: EditAudioNarration = {
            id: item.id,
            t: at,
            path: resolvedPath,
            track: ref,
            // fade_in / fade_out は render-cut の resolveSfxFadeSeconds が snake_case で読む
            // （sfx 宣言と同じ綴り。bgm だけが camelCase の fadeIn / fadeOut）。
            // 落とすと afade が生成コマンドから丸ごと消え、会話音声のフェードが書き出しに乗らない。
            ...(item.fade_in !== undefined ? { fade_in: item.fade_in } : {}),
            ...(item.fade_out !== undefined ? { fade_out: item.fade_out } : {}),
            ...(item.gain_db !== undefined ? { gainDb: item.gain_db } : {}),
            ...sourceClipFx,
            ...itemClipFx,
            ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
            ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
            ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
            ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
            ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {}),
            ...(item.source.in !== undefined ? { in: item.source.in } : {}),
            ...(item.source.out !== undefined ? { out: item.source.out } : {}),
            ...(item.script !== undefined ? { script: item.script } : {}),
            ...(item.reading !== undefined ? { reading: item.reading } : {}),
            ...(item.provenance !== undefined ? { provenance: structuredClone(item.provenance) } : {})
        };
        return {
            item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [], source,
                ...(item.link !== undefined ? { link: item.link } : {}),
                declaration: {
                    id: item.id, t: at, path: resolvedPath,
                    ...(item.fade_in !== undefined ? { fade_in: item.fade_in } : {}),
                    ...(item.fade_out !== undefined ? { fade_out: item.fade_out } : {}),
                    ...(item.gain_db !== undefined ? { gain_db: item.gain_db } : {}),
                    ...sourceClipFx,
                    ...itemClipFx,
                    ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
                    ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
                    ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
                    ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
                    ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {}),
                    ...(item.source.in !== undefined ? { in: item.source.in } : {}),
                    ...(item.source.out !== undefined ? { out: item.source.out } : {}),
                    ...(item.script !== undefined ? { script: item.script } : {}),
                    ...(item.reading !== undefined ? { reading: item.reading } : {}),
                    ...(item.provenance !== undefined ? { provenance: structuredClone(item.provenance) } : {})
                },
                legacy: {
                    collection: role,
                    index: nextLegacyIndex(legacyIndexCounters, role),
                    value
                }
            }
        };
    }

    if (role === 'bgm') {
        const value: EditAudioBgm = {
            id: 'bgm',
            ...(duration > 0 ? { t: at, duration } : {}),
            path: resolvedPath,
            track: ref,
            ...(item.fade_in !== undefined ? { fadeIn: item.fade_in } : {}),
            ...(item.fade_out !== undefined ? { fadeOut: item.fade_out } : {}),
            ...(item.gain_db !== undefined ? { gainDb: item.gain_db } : {}),
            ...sourceClipFx,
            ...itemClipFx,
            ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
            ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
            ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
            ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
            ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {})
        };
        return {
            item: {
                id: item.id, atFrames, durationFrames, at, duration, children: [], source,
                declaration: {
                    path: resolvedPath,
                    ...(duration > 0 ? { t: at, duration } : {}),
                    ...(item.source.in !== undefined ? { in: item.source.in } : {}),
                    ...(item.fade_in !== undefined ? { fadeIn: item.fade_in } : {}),
                    ...(item.fade_out !== undefined ? { fadeOut: item.fade_out } : {}),
                    ...(item.gain_db !== undefined ? { gain_db: item.gain_db } : {}),
                    ...sourceClipFx,
                    ...itemClipFx,
                    ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
                    ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
                    ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
                    ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
                    ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {})
                },
                legacy: { collection: 'bgm', index: 0, value }
            }
        };
    }

    const value: EditAudioSfx = {
        id: item.id,
        t: at,
        duration,
        path: resolvedPath,
        track: ref,
        in: inSeconds,
        ...(item.source.out !== undefined ? { out: item.source.out } : {}),
        ...(item.gain_db !== undefined ? { gainDb: item.gain_db } : {}),
        ...sourceClipFx,
        ...itemClipFx,
        ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
        ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
        ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
        ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
        ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {})
    };
    return {
        item: {
            id: item.id, atFrames, durationFrames, at, duration, children: [], source,
            ...(item.link !== undefined ? { link: item.link } : {}),
            declaration: {
                id: item.id, t: at, duration, path: resolvedPath, track: ref,
                in: inSeconds,
                ...(item.source.out !== undefined ? { out: item.source.out } : {}),
                ...(item.gain_db !== undefined ? { gain_db: item.gain_db } : {}),
                ...sourceClipFx,
                ...itemClipFx,
                ...(item.keyframes !== undefined ? { keyframes: structuredClone(item.keyframes) } : {}),
                ...(item.fade_in !== undefined ? { fade_in: item.fade_in } : {}),
                ...(item.fade_out !== undefined ? { fade_out: item.fade_out } : {}),
                ...(item.ducking !== undefined ? { ducking: item.ducking } : {}),
                ...(item.duck_db !== undefined ? { duck_db: item.duck_db } : {}),
                ...(item.duck_attack !== undefined ? { duck_attack: item.duck_attack } : {}),
                ...(item.duck_release !== undefined ? { duck_release: item.duck_release } : {})
            },
            legacy: { collection: 'sfx', index: nextLegacyIndex(legacyIndexCounters, 'sfx'), value }
        }
    };
}

function copyMediaSourceFields(
    source: Extract<ItemV2['source'], { kind: 'media' }>, captions?: 'on' | 'off'
): Record<string, unknown> {
    return {
        ...(source.framing !== undefined ? { framing: source.framing } : {}),
        ...(source.transition_out !== undefined ? { transition_out: source.transition_out } : {}),
        ...(source.freeze !== undefined ? { freeze: source.freeze } : {}),
        ...(source.fx !== undefined ? { fx: source.fx } : {}),
        ...(source.speed !== undefined ? { speed: source.speed } : {}),
        ...(source.gain_db !== undefined ? { gain_db: source.gain_db } : {}),
        ...(source.mute !== undefined ? { mute: source.mute } : {}),
        ...(source.chroma_key !== undefined ? { chroma_key: source.chroma_key } : {}),
        ...(captions !== undefined ? { captions } : {})
    };
}

/**
 * v2 が秒のまま持ち越した audio を、表示用の audio lane へ落とさず射影する。
 * legacyIndexCounters は buildV2Item と共有する（P0 2026-08-21 render-path-unification:
 * 'sfx' コレクションは audio-lane トラックの items 経由（buildV2Item）とここ
 * （edit.audio.sfx[]）の両方から寄与し得るため、同じカウンタでトラック横断・呼び出し元横断の
 * 一意性を保つ。narration/bgm も audio-lane items とこの fallback の両経路から寄与し得るため、
 * 同じ仕組みで統一しておく）。
 */
function addV2AudioItems(
    tracks: InternalTrack[], audioValue: unknown, fps: number, legacyIndexCounters: Map<string, number>
): void {
    const audio = isRecord(audioValue) ? audioValue : undefined;
    if (!audio) return;
    const ensureTrack = (ref: number): InternalTrack => {
        let track = tracks.find(candidate => candidate.lane === 'audio' && (candidate.legacy.ref ?? 0) === ref);
        if (!track) {
            track = {
                id: `implicit-audio-${ref}`,
                lane: 'audio', z: tracks.length, origin: 'implicit', items: [], legacy: { kind: 'audio', ref }
            };
            tracks.push(track);
        }
        return track;
    };
    const sfx = Array.isArray(audio.sfx) ? audio.sfx : [];
    sfx.forEach((entry, index) => {
        if (!isRecord(entry) || typeof entry.path !== 'string' || !entry.path.trim() || typeof entry.t !== 'number') return;
        const ref = normalizeTrackNumber(entry.track);
        const start = typeof entry.in === 'number' ? entry.in : 0;
        // 実尺がまだ解決できない最小宣言では、タイムライン上で操作できる 1 秒の
        // 仮尺を与える。素材尺を読むレンダー経路は生の audio.sfx を使うため、
        // これは表示専用の従来互換値である。
        const end = typeof entry.out === 'number' && entry.out > start ? entry.out : start + 1;
        const duration = Math.max(0, end - start);
        const value: EditAudioSfx = {
            id: typeof entry.id === 'string' ? entry.id : `sfx-${index}`,
            t: entry.t, duration, path: entry.path, track: ref, in: start,
            ...(end > start ? { out: end } : {}),
            ...(typeof entry.gain_db === 'number' ? { gainDb: entry.gain_db } : {}),
            ...(Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {}),
            ...(typeof entry.ducking === 'boolean' ? { ducking: entry.ducking } : {}),
            ...(typeof entry.duck_db === 'number' ? { duck_db: entry.duck_db } : {}),
            ...(typeof entry.duck_attack === 'number' ? { duck_attack: entry.duck_attack } : {}),
            ...(typeof entry.duck_release === 'number' ? { duck_release: entry.duck_release } : {})
        };
        ensureTrack(ref).items.push({
            id: value.id,
            atFrames: Math.round(value.t * fps), durationFrames: Math.round(duration * fps),
            at: value.t, duration, children: [],
            source: { kind: 'media', path: value.path, in: start, out: end },
            declaration: entry,
            legacy: { collection: 'sfx', index: nextLegacyIndex(legacyIndexCounters, 'sfx'), value }
        });
    });
    const narration = Array.isArray(audio.narration) ? audio.narration : [];
    narration.forEach((entry, index) => {
        if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.t !== 'number') return;
        const start = typeof entry.in === 'number' ? entry.in : 0;
        const end = typeof entry.out === 'number' ? entry.out : start;
        const duration = Math.max(0, end - start);
        const value: EditAudioNarration = {
            id: typeof entry.id === 'string' ? entry.id : `n-${String(index + 1).padStart(4, '0')}`,
            t: entry.t, path: entry.path,
            ...(typeof entry.gain_db === 'number' ? { gainDb: entry.gain_db } : {}),
            ...(Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {}),
            ...(typeof entry.ducking === 'boolean' ? { ducking: entry.ducking } : {}),
            ...(typeof entry.duck_db === 'number' ? { duck_db: entry.duck_db } : {}),
            ...(typeof entry.duck_attack === 'number' ? { duck_attack: entry.duck_attack } : {}),
            ...(typeof entry.duck_release === 'number' ? { duck_release: entry.duck_release } : {}),
            ...(typeof entry.in === 'number' ? { in: entry.in } : {}),
            ...(typeof entry.out === 'number' ? { out: entry.out } : {}),
            ...(typeof entry.script === 'string' ? { script: entry.script } : {}),
            ...(typeof entry.reading === 'string' ? { reading: entry.reading } : {}),
            ...(isRecord(entry.provenance)
                ? { provenance: structuredClone(entry.provenance) as EditAudioNarration['provenance'] } : {})
        };
        ensureTrack(0).items.push({
            id: value.id, atFrames: Math.round(value.t * fps), durationFrames: Math.round(duration * fps),
            at: value.t, duration, children: [],
            source: { kind: 'media', path: value.path, in: start, out: end },
            declaration: entry,
            legacy: { collection: 'narration', index: nextLegacyIndex(legacyIndexCounters, 'narration'), value }
        });
    });
    if (isRecord(audio.bgm) && typeof audio.bgm.path === 'string') {
        const entry = audio.bgm;
        const value: EditAudioBgm = {
            id: 'bgm', path: entry.path as string,
            ...(typeof entry.fadeIn === 'number' ? { fadeIn: entry.fadeIn } : {}),
            ...(typeof entry.fadeOut === 'number' ? { fadeOut: entry.fadeOut } : {}),
            ...(typeof entry.gain_db === 'number' ? { gainDb: entry.gain_db } : {}),
            ...(typeof entry.ducking === 'boolean' ? { ducking: entry.ducking } : {}),
            ...(Array.isArray(entry.keyframes) ? { keyframes: structuredClone(entry.keyframes) } : {}),
            ...(typeof entry.duck_db === 'number' ? { duck_db: entry.duck_db } : {}),
            ...(typeof entry.duck_attack === 'number' ? { duck_attack: entry.duck_attack } : {}),
            ...(typeof entry.duck_release === 'number' ? { duck_release: entry.duck_release } : {})
        };
        ensureTrack(0).items.push({
            id: 'bgm', atFrames: 0, durationFrames: 0, at: 0, duration: 0,
            children: [],
            source: { kind: 'media', path: value.path, in: 0, out: 0 },
            declaration: entry,
            legacy: { collection: 'bgm', index: 0, value }
        });
    }
    tracks.forEach((track, index) => { track.z = index; });
}

// ---------------------------------------------------------------------------
// 旧経路への射影（Phase 3 で消える橋）
// ---------------------------------------------------------------------------

export interface LegacyEditView {
    cuts: EditCut[];
    sources?: EditSource[];
    overlays: EditOverlay[];
    beats?: EditBeat[];
    layers: EditLayer[];
    audioSfx: EditAudioSfx[];
    audioNarration: EditAudioNarration[];
    audioSpeech?: EditAudioNarration[];
    audioBgm?: EditAudioBgm;
    audioBgms: EditAudioBgm[];
    timeline?: { tracks: EditTimelineTrack[] };
    fps: number;
    warnings: string[];
}

/**
 * 内部表現 → 旧種別別配列。宣言木を共通の描画投影で平らにして組み立てる。
 * まだ内部表現へ移せていない描画経路のための橋で、Phase 3 で消える。
 */
export function projectLegacyEdit(internal: InternalEdit): LegacyEditView {
    const cuts: Array<{ index: number; value: EditCut }> = [];
    const overlays: Array<{ index: number; value: EditOverlay }> = [];
    const layers: Array<{ index: number; value: EditLayer }> = [];
    const audioSfx: Array<{ index: number; value: EditAudioSfx }> = [];
    const audioNarration: Array<{ index: number; value: EditAudioNarration }> = [];
    const audioSpeech: Array<{ index: number; value: EditAudioNarration }> = [];
    const audioBgms: EditAudioBgm[] = [];

    const flattened = flattenGroupDescendants(internal);
    const hasGroupMedia = flattened.some(entry => entry.descendant && entry.item.source.kind === 'media');
    const byTrack = new Map<InternalTrack, typeof flattened>(internal.tracks.map(track => [track, []]));
    for (const entry of flattened) byTrack.get(entry.track)?.push(entry);
    for (const track of internal.tracks) {
        if (track.lane === 'audio' && !isAudioItemAudible(track, undefined)) continue;
        for (const { item, descendant, order } of byTrack.get(track) ?? []) {
            if (descendant && item.source.kind !== 'media') continue;
            const value = item.legacy.value;
            if (value === undefined) {
                // 未焼成 telop / filter は旧型 EditLayer に完全には表せないが、
                // 消費者から黙って消すより宣言レコードを運ぶ方が安全。
                if (item.source.kind === 'telop' || item.source.kind === 'filter') {
                    layers.push({ index: hasGroupMedia ? order : item.legacy.index,
                        value: item.declaration as unknown as EditLayer });
                }
                continue;
            }
            switch (item.source.kind) {
                case 'media':
                    // 同じ「読んで重ねるだけの素材」でも旧宣言では 4 つの配列に散っていた
                    // （cuts / layers(video) / audio.sfx / audio.narration / audio.bgm）。
                    // 内部表現では 1 種別なので、旧配列への振り分けだけが collection を見る。
                    switch (item.legacy.collection) {
                        case 'sfx':
                            audioSfx.push({ index: item.legacy.index, value: value as EditAudioSfx });
                            break;
                        case 'narration':
                            audioNarration.push({ index: item.legacy.index, value: value as EditAudioNarration });
                            break;
                        case 'speech':
                            audioSpeech.push({ index: item.legacy.index, value: value as EditAudioNarration });
                            break;
                        case 'bgm':
                            audioBgms.push(value as EditAudioBgm);
                            break;
                        case 'layers':
                            layers.push({ index: hasGroupMedia ? order : item.legacy.index,
                                value: (track.lane === 'visual' && track.muted === true
                                ? { ...value, mute: true } : value) as EditLayer });
                            break;
                        default:
                            cuts.push({
                                index: item.legacy.index,
                                value: (track.lane === 'visual' && track.muted === true
                                    ? { ...value, mute: true } : value) as EditCut
                            });
                            break;
                    }
                    break;
                case 'html':
                    overlays.push({ index: item.legacy.index, value: value as EditOverlay });
                    break;
                case 'telop':
                case 'filter':
                    layers.push({ index: hasGroupMedia ? order : item.legacy.index, value: value as EditLayer });
                    break;
                default:
                    break;
            }
        }
    }
    const declaredTracks = internal.tracks
        .filter(track => track.origin === 'declared')
        .map(toLegacyTrack);

    return {
        cuts: byDeclarationOrder(cuts),
        ...(internal.sourceTableDeclared
            ? {
                sources: internal.sources
                    .filter(entry => entry.path !== undefined)
                    .map(entry => ({ id: entry.id, path: entry.path as string, proxy: entry.proxy }))
            }
            : {}),
        overlays: byDeclarationOrder(overlays),
        ...(internal.beats !== undefined ? { beats: internal.beats } : {}),
        layers: byDeclarationOrder(layers),
        audioSfx: byDeclarationOrder(audioSfx),
        audioNarration: byDeclarationOrder(audioNarration),
        ...(audioSpeech.length ? { audioSpeech: byDeclarationOrder(audioSpeech) } : {}),
        audioBgms: audioBgms.sort((a, b) => (a.t ?? 0) - (b.t ?? 0)),
        ...(audioBgms.length ? { audioBgm: audioBgms[0] } : {}),
        ...(internal.tracksDeclared ? { timeline: { tracks: declaredTracks } } : {}),
        fps: internal.output.fps,
        warnings: internal.warnings
    };
}

/** 内部トラック → 旧 timeline.tracks 要素。 */
export function toLegacyTrack(track: InternalTrack): EditTimelineTrack {
    return {
        id: track.id,
        kind: track.legacy.kind,
        ...(track.legacy.ref === undefined ? {} : { ref: track.legacy.ref }),
        ...(track.name === undefined ? {} : { label: track.name }),
        ...(track.muted === undefined ? {} : { muted: track.muted }),
        ...(track.hidden === undefined ? {} : { hidden: track.hidden }),
        ...(track.locked === undefined ? {} : { locked: track.locked })
    };
}

/** `timeline.tracks` を宣言していないプロジェクトの既定行（読み込み層が導出した順のまま）。 */
export function derivedLegacyTracks(internal: InternalEdit): EditTimelineTrack[] {
    return internal.tracks.filter(track => track.origin === 'derived').map(toLegacyTrack);
}

function byDeclarationOrder<T>(entries: Array<{ index: number; value: T }>): T[] {
    return [...entries].sort((left, right) => left.index - right.index).map(entry => entry.value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTrackNumber(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}
