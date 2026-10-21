/**
 * edit.json v2 を tracks-first の内部表現へ読む。
 * トラック配列順が下→上の合成順で、時刻は整数フレーム宣言を正本とする。
 */
import { EditAudioBgm, EditAudioNarration, EditAudioSfx, EditBeat, EditCut, EditLayer, EditOverlay, EditSource, EditTimelineTrack, TimelineTrackKind } from './edit-store';
import { GroupSourceV2, KeyframesReferenceV2, SlotV2, SyncGroupV2, TransformV2 } from './edit-v2';
import { AnchorCaption } from './item-anchor';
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
    elements?: Record<string, {
        style: Record<string, string>;
    }>;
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
export interface InternalGroupSource {
    kind: 'group';
    canvas?: GroupSourceV2['canvas'];
}
/**
 * placeholder-v1: 空の仮枠。描画は placeholder-card（frame-engine）が intent のカードを描き、
 * 束縛後は media 等の内部表現になる。slot 欄は埋めた後も declaration に残る。
 */
export interface InternalPlaceholderSource {
    kind: 'placeholder';
    intent?: string;
    standin?: string;
    frame?: {
        x: number;
        y: number;
        w: number;
        h: number;
    };
    fit?: 'contain' | 'cover';
    slot?: SlotV2;
    /** 仮枠の段階で決めた「次へのつなぎ」。media の投影と同じ形で通す。 */
    transition_out?: Record<string, unknown> | null;
}
export interface InternalCaptionsSource {
    kind: 'captions';
    path: 'captions.json';
    exclude?: string[];
}
export interface InternalCaptionSource {
    kind: 'caption';
    path: 'captions.json';
    id: string;
}
export type InternalItemSource = InternalMediaSource | InternalHtmlSource | InternalTelopSource | InternalFilterSource | InternalGroupSource | InternalCaptionsSource | InternalCaptionSource | InternalPlaceholderSource;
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
    groupCaptionLocal?: {
        transform?: TransformV2;
        opacity?: number;
    };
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
    content?: {
        from: 'captions.json';
    };
    items: InternalItem[];
    /** 旧 (kind, ref) identity。Phase 3 まで残る種別別配列との対応に使う。 */
    legacy: {
        kind: TimelineTrackKind;
        ref?: number;
    };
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
export declare function readInternalEdit(source: string | unknown, options?: InternalReadOptions): InternalEdit;
/**
 * 素材表だけを読む軽い入口（版を知るのは同じくここだけ）。アイテムまで要らない照合
 * （生素材と edit.json の突き合わせ等）が、全文の読み取りを払わずに済むようにする。
 */
export declare function readInternalSources(source: string | unknown): InternalSource[];
/**
 * 映像本体（cuts + layers 相当。source.kind が media / telop / filter）の最大終端（出力秒）。
 * 「本編（cuts）かどうか」の旧種別は見ないため、段（トラック）を移動しても値が変わらない。
 * html / group / captions は含めない（それらは visual レーンの全アイテムを見る
 * visualLaneEndSeconds が担う）。総尺そのものは timelineDurationSeconds を参照すること。
 */
export declare function visualContentEndSeconds(internal: InternalEdit): number;
/**
 * visual レーンの全アイテム（media / telop / filter / html / group / captions）の最大終端。
 * html オーバーレイ・3D シーン・テロップも visual の出力内容なので総尺に含める。
 * 入れ子の group もたどり、トラックの並びや本編 / 追加映像の振り分けに依存しない。
 */
export declare function visualLaneEndSeconds(internal: InternalEdit): number;
/**
 * 出力タイムラインの総尺。visual レーンの全アイテム（html を含む）の最大終端と、
 * 音声の終端の大きい方。映像の後ろの HTML・字幕・音声も出力対象なので、media の
 * 最終終端では打ち切らない。実尺未解決（duration=0）の音源はここでは延長せず、
 * 再生・書き出し時のプローブで補完する。
 * basis は従来どおり、映像本体（media）が総尺を決めているときだけ 'visual'。
 */
export declare function timelineDurationSeconds(internal: InternalEdit): {
    seconds: number;
    basis: 'visual' | 'overlays-audio' | 'empty';
};
/** 全トラックの明示アイテムを、親→子の深さ優先で列挙する。 */
export declare function walkItems(internal: InternalEdit): Generator<InternalItem>;
export interface CrossTrackLayerEvacuation {
    itemId: string;
    trackId: string;
    causeItemId: string;
    causeTrackId: string;
    overlapStartFrames: number;
    overlapEndFrames: number;
}
/**
 * 別 visual track との重なりが原因で upper item が layers へ退避される組を返す。
 * edit-lint と UI は理由文言に必要な相手 id を、この単一定義から得る。
 */
export declare function findCrossTrackLayerEvacuations(edit: unknown): CrossTrackLayerEvacuation[];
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
    timeline?: {
        tracks: EditTimelineTrack[];
    };
    fps: number;
    warnings: string[];
}
/**
 * 内部表現 → 旧種別別配列。宣言木を共通の描画投影で平らにして組み立てる。
 * まだ内部表現へ移せていない描画経路のための橋で、Phase 3 で消える。
 */
export declare function projectLegacyEdit(internal: InternalEdit): LegacyEditView;
/** 内部トラック → 旧 timeline.tracks 要素。 */
export declare function toLegacyTrack(track: InternalTrack): EditTimelineTrack;
/** `timeline.tracks` を宣言していないプロジェクトの既定行（読み込み層が導出した順のまま）。 */
export declare function derivedLegacyTracks(internal: InternalEdit): EditTimelineTrack[];
