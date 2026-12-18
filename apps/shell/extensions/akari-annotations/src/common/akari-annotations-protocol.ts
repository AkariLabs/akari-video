import type { EditAudioKeyframe, TransitionType } from '@akari-video/edit-store';
import type { CaptionDisplayPolicy, CaptionTextStyle, CaptionTextStylePatch } from '@akari-video/edit-store';
import type { CaptionStyleEditInput, CaptionClearTarget, CaptionStyleTarget, CaptionStyleSource } from '@akari-video/edit-store';
import type { GenerationBindingView, GenerationSidecarMeta } from './generation-sidecar';
import type { ImageAiBinding } from './image-ai-binding';

export const AKARI_ANNOTATIONS_SERVICE_PATH = '/services/akari-annotations';
export const AkariAnnotationsService = Symbol('AkariAnnotationsService');

export interface AkariAnnotationsService {
    placePlaybook(request: { projectUri: string; playbookDir: string; at: number; trackId?: string; edit: unknown }): Promise<{ edit: unknown; rollback?: unknown }>;
    undoPlacePlaybook(request: { projectUri: string; rollback?: unknown }): Promise<void>;
    getTransitionBoundaryPreviewUrls(): Promise<Record<string, { preview?: string; strip?: string }>>;
}

export interface NarrationEngine {
    id: string; label: string; place: 'local' | 'network' | 'cloud'; provider?: string; experimental?: boolean;
    price?: { unit?: string | null; value?: number | null; usd_per_1000_chars?: number; verified: boolean; as_of?: string };
    caution?: string;
    availability: { state: 'available' | 'needs' | 'unconfigured' | 'unsupported'; label: string; detail?: { url?: string; setup_url?: string } };
    default_voice?: string; credit_required?: boolean;
    supports?: { speed: boolean; style: boolean; clone?: 'none' | 'registered' | 'per-request' };
}
export interface NarrationVoice { id: string; label: string; default?: boolean; group?: string }
export interface NarrationEnginesResult { version: number; engines: NarrationEngine[] }
export interface NarrationVoicesResult { version: number; engine: string; voices: NarrationVoice[] }
export type VoiceEngine = 'irodori' | 'fal-qwen3' | 'gemini-3.8-flash-tts';
export interface VoiceScript { id: 'quick-v1' | 'extended-v1' | 'consent-gemini'; text: string; locale?: string; source?: string; locales?: Record<string, string> }
export interface VoiceCheckResult { pass: boolean; reasons: string[]; checks: {
    duration: { value_s: number; ok: boolean }; level: { peak_db: number; mean_db: number; ok: boolean };
    noise: { floor_db: number; ok: boolean; warn: boolean };
    script: { ok: boolean | 'unavailable'; score?: number; backend?: string | null; verdict?: string };
} }
export interface VoiceCreateRequest { avatar: string; id: string; label: string; audioPath: string;
    script: VoiceScript['id']; consentSelf: boolean; consentCloud: boolean }
export interface VoiceCopyRequest { profile: string; engine: VoiceEngine; irodoriUrl?: string; consentAudioPath?: string; approved?: boolean }
export interface VoiceTryRequest extends VoiceCopyRequest { text: string; reading?: string }
export interface VoiceProfileSummary { id: string; avatar: string | null; label: string; engines: string[];
    usable_engines?: string[];
    legacy?: boolean; created_at?: string | null; duration_s?: number | null;
    copies?: Record<string, { stale?: boolean }>;
    consent?: { self_voice?: boolean; cloud_upload?: boolean } | string;
    verification?: { status?: string; score?: number } }
export interface VoiceAvatar { id: string; displayName?: string }
export interface VerifyNarrationRequest { projectRootUri: string; audio: string; text: string; reading?: string }
export interface VerifyNarrationResult { version: number; status: 'ok'; id: string | null; score: number;
    verdict: 'ok' | 'check' | 'ng'; expected: string; heard: string;
    diffs: Array<{ expected: string; heard: string }>; backend: string; elapsed_s: number; reading?: string }
export interface NarrationVerificationBackend { status: 'ok' | 'unavailable'; backend?: string; reason?: string }
export interface GenerateNarrationRequest {
    projectRootUri: string; engine: string; voice: string; profile?: string; speed?: number; style?: string; irodoriUrl?: string;
    script: string; reading: string; captionId?: string | null; t: number; approved?: boolean;
}
export interface GenerateNarrationResult {
    version?: number; status: 'ok' | 'needs_approval'; id?: string; path?: string; duration_s?: number;
    engine?: string; voice?: string; cost_usd?: number; applied?: boolean;
    caption_ref?: string | null; provenance?: Record<string, unknown>; warnings?: string[];
    estimate_usd?: number; chars?: number;
}
export interface NarrationCandidateRoute { engine: string; voice: string; profile?: string; style?: string; irodoriUrl?: string }
export interface NarrationBatchRequest {
    projectRootUri: string; itemId: string; script: string; reading: string; t: number;
    routes: NarrationCandidateRoute[]; approved?: boolean;
}
export interface NarrationCandidate {
    route: string; voice: string; ok: boolean; status: 'generating' | 'done' | 'failed';
    relativePath?: string; durationSeconds?: number; elapsedSeconds?: number; costUsd?: number; reason?: string;
}
export interface NarrationCandidateBatch {
    routes: string[]; completed: number; candidates: NarrationCandidate[]; results: NarrationCandidate[]; running: boolean;
}
export interface PreferredNarrationRoutes { defaultEngineId?: string; favorites: string[] }
export interface ApplyNarrationRequest {
    projectRootUri: string; path: string; t: number; script: string; reading: string;
    provenance?: Record<string, unknown>; captionRef?: string | null; id?: string;
}
export type ApplyNarrationItem = Omit<ApplyNarrationRequest, 'projectRootUri'>;
export interface ApplyNarrationsRequest {
    projectRootUri: string; items: ApplyNarrationItem[]; replaceIds?: string[];
}

export type MediaUnavailableReason = 'ffmpeg-not-found' | 'source-missing' | 'extraction-failed';

export const THUMBNAIL_WIDTH_PX = 160;
export const WAVEFORM_BUCKET_COUNT = 200;
export const CLIP_SILENCE_NOISE_DB = -35;
export const CLIP_SILENCE_MIN_SEC = 0.3;

/** フィルムストリップ atlas の既定パラメータ（旧版 `thumbnail_strip()` の実測値を踏襲）。 */
export const FILMSTRIP_FRAME_WIDTH_PX = 98;
export const FILMSTRIP_FPS = 2.0;
export const FILMSTRIP_COLS = 32;
/**
 * チャンク境界のソース時間長（秒）。素材全体をこの等間隔グリッド
 * （`floor(sourceT / FILMSTRIP_CHUNK_SECONDS)`）で区切る。クリップの in/out や
 * トリムには依存しない（トリムで再焼成しない性質は T2 の全体 atlas 方式から継承）。
 * 既定 fps（2.0）では 120s ちょうど 240 コマ = 32 列 × 8 行に一致する。
 */
export const FILMSTRIP_CHUNK_SECONDS = 120;
/** 1 チャンクの暴走防止上限（既定パラメータでは 120s × 2fps = 240 コマにちょうど一致し、通常はここに届かない）。 */
export const FILMSTRIP_MAX_FRAMES_PER_CHUNK = 240;

export interface ExtractSourceFrameRequest {
    projectRootUri: string;
    sourcePath: string;
    atSeconds: number;
    which: 'first' | 'last';
}
export interface ExtractSourceFrameResult { relativePath: string; sha256: string; }

export interface GetClipThumbnailRequest {
    projectRootUri: string;
    videoUri: string;
    atSeconds: number;
}

export interface GetClipThumbnailResult {
    status: 'ready' | 'unavailable';
    dataUri?: string;
    reason?: MediaUnavailableReason;
}

export interface ReadGenerationSidecarsRequest {
    projectRootUri: string;
    sourcePaths: string[];
}

export interface ReadGenerationSidecarsResult {
    entries: Array<{ sourcePath: string; meta: GenerationSidecarMeta; binding: GenerationBindingView | null }>;
}

export interface ReadGenerationProvenanceRequest { projectRootUri: string; sourcePath: string }
export interface ReadGenerationProvenanceResult { meta?: GenerationSidecarMeta }

export interface ReadTranscriptSummaryRequest { projectRootUri: string; relativePath: string }
export interface TranscriptSummary {
    state: 'none' | 'done';
    segments: Array<{ start: number; end: number; text: string }>;
    total: number;
}

export interface GenerationCatalogRow {
    id: string;
    kind: string;
    provider?: string;
    family?: string;
    inputs: Record<string, unknown>;
    duration: Record<string, unknown>;
    resolutions?: string[] | null;
    aspects?: string[] | null;
    audio_out?: boolean | 'always';
    seed?: boolean;
    price?: { unit?: string; by_resolution?: Record<string, number>; audio_multiplier?: number | null } | null;
    as_of?: string | null;
    [key: string]: unknown;
}

export interface ReadGenerationCatalogResult {
    models: GenerationCatalogRow[];
    stillEstimate?: { prices: { low: number; medium: number; high: number }; asOf: string };
    stillEstimateError?: string;
}
export interface ReadGenerationDefaultsResult { video: string; }
export interface ValidateGenerationInputsRequest {
    modelId: string;
    inputs: Record<string, unknown>;
    output: Record<string, unknown>;
}
export interface GenerationValidationResult {
    ok: boolean;
    normalized: { inputs: Record<string, unknown>; output: Record<string, unknown> };
    rounded: { duration_s?: { from: number; to: number; reason?: string } } | null;
    messages: Array<{ level: 'error' | 'warn' | 'info'; code?: string; text: string }>;
    cost: { estimate_usd: number | null; as_of?: string | null; source?: string; needs_explicit_confirm?: boolean };
}
export interface WriteGenerationDraftRequest extends ValidateGenerationInputsRequest {
    projectRootUri: string;
    itemId: string;
    fromImage?: string;
}
export interface StartGenerateVideoRequest {
    projectRootUri: string;
    itemId: string;
    fromImage?: string;
    approved?: boolean;
}
export interface GenerationProcessRequest { projectRootUri: string; itemId: string; }
export interface GenerationProcessResult {
    ok: boolean;
    reason?: string;
    stdout: string;
    stderr?: string;
    exitCode?: number | null;
}
export interface ImageRouteState { id: 'codex' | 'antigravity' | 'grok' | 'fal'; state: 'ready' | 'signed-out' | 'missing' | 'unknown'; detail: string; reasonCode?: 'probe-unverified'; }
export type StillAspect = '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '4:5' | '3:2' | '21:9';
export interface StartGenerateStillRequest { projectRootUri: string; itemId: string; prompt: string; aspect: StillAspect; route?: ImageRouteState['id']; references?: string[]; cropToAspect?: boolean; quality?: 'low' | 'medium' | 'high'; approved?: boolean; }
export interface GenerateStillResult { ok: boolean; reason?: string; relativePath?: string; width?: number; height?: number; elapsedSeconds?: number; cancelled?: boolean; croppedFrom?: string; }
export interface StillCandidate extends GenerateStillResult { route: ImageRouteState['id']; costUsd?: number; thumbnail?: string; }
export interface StillCandidateBatch { routes: ImageRouteState['id'][]; completed: number; candidates: StillCandidate[]; results?: StillCandidate[]; running: boolean; }
export interface VideoCandidate {
    route: string; ok: boolean; reason?: string; relativePath?: string; status?: 'generating' | 'done' | 'failed';
    queueStatus?: 'IN_QUEUE' | 'IN_PROGRESS' | 'COMPLETED'; elapsedSeconds?: number;
    costUsd?: number | null; durationSeconds?: number; width?: number; height?: number; hasAudio?: boolean;
}
export interface VideoCandidateBatch { routes: string[]; completed: number; candidates: VideoCandidate[]; results: VideoCandidate[]; running: boolean; }
export interface VideoBatchRequest extends GenerationProcessRequest { models: string[]; approved?: boolean; }
export interface VideoBatchEstimate { models: Array<{ modelId: string; estimateUsd: number | null; asOf?: string | null; needs_explicit_confirm: boolean; error?: string }>;
    totalUsd: number; needs_explicit_confirm: boolean; }
export interface PreferredVideoRoutes { defaultModelId: string; favorites: string[]; source: 'project' | 'app' | 'generation'; }

export interface GetClipFilmstripChunkRequest {
    projectRootUri: string;
    /** 素材（クリップ区間ではなく素材全体）の URI。チャンクはこの単位 + chunkIndex でキャッシュされる。 */
    videoUri: string;
    /** `floor(sourceT / FILMSTRIP_CHUNK_SECONDS)`。0 始まり。 */
    chunkIndex: number;
    frameWidth?: number;
    fps?: number;
}

/** チャンク 1 枚分の atlas レイアウト。frame は `idx = row * cols + col`、余りは黒で埋められる。 */
export interface ClipFilmstripChunk {
    /** atlas 画像を指す URI（file スキーム）。widget はこれを background-image にそのまま渡す。 */
    atlasUri: string;
    frameWidth: number;
    frameHeight: number;
    cols: number;
    rows: number;
    /** このチャンクで実際に焼いたフレーム数（末尾チャンクは満杯未満になりうる）。 */
    frameCount: number;
    /** 暴走防止クランプ後の実効 fps（静止画は元の fps をそのまま反映）。 */
    fps: number;
    chunkIndex: number;
    /** このチャンクが表すソース時間の開始秒（= `chunkIndex * FILMSTRIP_CHUNK_SECONDS`）。 */
    chunkStartSeconds: number;
    /** このチャンクの実区間長（末尾チャンクは `FILMSTRIP_CHUNK_SECONDS` 未満になりうる）。 */
    chunkDurationSeconds: number;
}

export interface GetClipFilmstripChunkResult {
    status: 'ready' | 'unavailable';
    chunk?: ClipFilmstripChunk;
    reason?: MediaUnavailableReason;
}

export interface GetClipWaveformRequest {
    projectRootUri: string;
    videoUri: string;
    startSeconds: number;
    endSeconds: number;
    bucketCount?: number;
}

export interface GetClipWaveformResult {
    status: 'ready' | 'unavailable';
    peaks?: number[];
    reason?: MediaUnavailableReason;
}

export interface GetClipSilencesRequest {
    projectRootUri: string;
    videoUri: string;
    startSeconds?: number;
    endSeconds?: number;
    noiseDb?: number;
    minSec?: number;
}

export interface GetClipSilencesResult {
    status: 'ready' | 'unavailable';
    silences?: [number, number][];
    reason?: MediaUnavailableReason;
    cached?: boolean;
}

export interface GetAudioDurationRequest {
    projectRootUri: string;
    audioUri: string;
}

export interface ProbeSourceDimensionsRequest { path: string }
export interface ProbeSourceDimensionsResult { width?: number; height?: number }

export interface ProbeSourceHasAudioRequest {
    /** Absolute media path or file URI, as with the existing media read RPCs. */
    path: string;
}

export interface ProbeSourceHasAudioResult {
    hasAudio: boolean;
}

export interface GetAudioDurationResult {
    status: 'ready' | 'unavailable';
    durationSeconds?: number;
    reason?: MediaUnavailableReason;
}

export type {
    Annotation,
    AnnotationResponse,
    AnnotationTargetKind,
    AnnotationRegion,
    AnnotationStroke,
    AnnotationRef
} from './annotation-store';
import type {
    Annotation,
    AnnotationTargetKind,
    AnnotationRegion,
    AnnotationStroke,
    AnnotationRef
} from './annotation-store';

export interface CreateAnnotationRequest {
    reviewUri: string;
    projectRootUri: string;
    /** edit.json v1 の sources[].id 参照（省略 = 単一ソース互換） */
    src?: string | null;
    /** target が doc:<path>#<block-id> / image:<path> のときに限り null を許容する（契約 §2）。 */
    sourceT: number | null;
    sourceRange?: [number, number] | null;
    /** 非推奨。値は無視され、保存時は常に null になる */
    timelineT: number | null;
    target: string | null;
    targetKind?: AnnotationTargetKind | null;
    region?: AnnotationRegion | null;
    strokes?: AnnotationStroke[] | null;
    refs?: AnnotationRef[] | null;
    insertPosition?: 'before' | 'after' | null;
    intent?: string | null;
    text: string;
    /** false suppresses the partner terminal nudge while retaining the event record. */
    nudge?: boolean;
}

export interface CreateAnnotationResult {
    annotation: Annotation;
    committed: boolean;
}

export interface ResolveAnnotationRequest {
    reviewUri: string;
    annotationId: string;
}

export interface DeleteAnnotationRequest {
    reviewUri: string;
    annotationId: string;
}

export interface DeleteAnnotationResult {
    /** 削除前の全内容。「元に戻す」ボタンから restoreAnnotation にそのまま渡す。 */
    annotation: Annotation;
}

export interface RestoreAnnotationRequest {
    reviewUri: string;
    /** deleteAnnotation が返した annotation をそのまま渡す（id を保ったまま復元する）。 */
    annotation: Annotation;
}

export interface RestoreAnnotationResult {
    annotation: Annotation;
}

/** キャンバス面（contract-2026-07-26-canvas-surface）1 ストローク分の入力。space/tool は固定のため送らない。 */
export interface SaveCanvasStrokeInput {
    /** 正規化 0〜1・キャンバス矩形基準の点列（記録原本は間引かない）。 */
    points: [number, number][];
}

export interface SaveCanvasBackgroundInput {
    /** 選んだ背景画像アセットの絶対 file URI。 */
    uri: string;
}

export interface SaveCanvasRequest {
    projectRootUri: string;
    aspect: { w: number; h: number };
    /** アスペクトの導出元（report.md に記録する調査結果と同じ区分）。 */
    aspectSource: 'edit.json' | 'default';
    background?: SaveCanvasBackgroundInput | null;
    /** 録音なし v0 で唯一のテキスト添付経路（契約 §3「後から typed で添えるメモ」）。 */
    memo?: string | null;
    strokes: SaveCanvasStrokeInput[];
}

export interface SaveCanvasResult {
    /** `c-` + ゼロ埋め連番。 */
    id: string;
}

export interface TrimCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    in: number;
    out: number;
    maxOutSeconds?: number;
}

/**
 * ソーストリマーの slip 操作（R6c-2）: out−in（尺）と t を固定したまま in/out を
 * 同量シフトする。trimCut と異なり at の再計算は発生しない（尺不変のため）。
 */
export interface SlipCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    in: number;
    out: number;
    maxOutSeconds?: number;
}

export interface ReorderCutsRequest {
    editUri: string;
    projectRootUri: string;
    fromIndex: number;
    toIndex: number;
}

export interface MoveCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    at: number;
    track?: number | null;
    trackState?: Record<string, number | null>;
    /** 移動で空になると UI が判定した宣言済み cuts トラック。moveCut の同一書き込みで除去する。 */
    pruneTrackIds?: string[];
}

export interface MoveCutResult extends WriteBackResult {
    prunedTracks?: {
        before: Array<{ id: string; kind: string; ref?: number; label?: string }>;
        after: Array<{ id: string; kind: string; ref?: number; label?: string }>;
    };
}

export interface SetCutAtValuesRequest {
    editUri: string;
    projectRootUri: string;
    entries: Array<{ cutIndex: number; at: number | null }>;
}

export interface ShiftCaptionRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    deltaStart: number;
    deltaEnd: number;
}

export interface SetCaptionTimingRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    start: number;
    end: number;
    /** null は未宣言へ戻す。undefined は既存宣言を変えない。 */
    timeDomain?: 'source' | 'output' | null;
    edited: boolean;
}

export interface MoveOverlayRequest {
    editUri: string;
    projectRootUri: string;
    overlayId: string;
    start: number;
    track?: number | null;
    trackState?: Record<string, number | null>;
}

export interface ResizeOverlayRequest {
    editUri: string;
    projectRootUri: string;
    overlayId: string;
    duration: number;
}

export interface SplitCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    atSeconds: number;
}

export interface DeleteCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
}

export interface InsertCutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    /** 削除時に返された removedText をそのまま渡す（undo 用の原文復元） */
    elementText: string;
}

export interface CutRangeInput {
    in: number;
    out: number;
    kind: 'row' | 'filler' | 'silence' | 'unrecognized';
    captionId?: string;
    /** 台本の範囲エディタが付け、edit.json の cuts / media items へ永続化する由来。 */
    reason?: 'silence' | 'word';
    label?: string;
}

export interface ApplyCutRangesRequest {
    editUri: string;
    projectRootUri: string;
    ranges: CutRangeInput[];
    label: string;
}

export interface ApplyCutRangesResult extends WriteBackResult {
    removedFrames: number;
    beforeSource: string;
    warnings: string[];
}

export interface RestoreCutRangeRequest {
    editUri: string;
    projectRootUri: string;
    range: Pick<CutRangeInput, 'in' | 'out' | 'captionId' | 'reason' | 'label'>;
    label: string;
}

export interface RestoreCutRangeResponse {
    restored: boolean;
    reason?: string;
}

export interface CaptionWritePayload {
    id: string;
    start: number;
    end: number;
    text: string;
    speaker: string | null;
    sourceRef: { segment: number } | null;
    edited: boolean;
    /** 省略時は source。undo で削除前の行を丸ごと戻すために運ぶ（additive）。 */
    timeDomain?: 'source' | 'output';
    /** 行ごとのスタイル。undo で落とさないために運ぶ（additive）。 */
    textStyle?: CaptionTextStyle;
    stylePreset?: string;
}

export interface InsertCaptionRequest {
    captionsUri: string;
    projectRootUri: string;
    caption: CaptionWritePayload;
    label?: string;
}

export interface RemoveCaptionRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
}

export interface SplitCaptionRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    wordIndex: number;
    newCaptionId: string;
}

export interface MergeCaptionsRequest {
    captionsUri: string;
    projectRootUri: string;
    captionIds: string[];
}

export interface OverlayWritePayload extends Record<string, unknown> {
    id: string;
    start: number;
    duration: number;
    track?: number;
}

export interface InsertOverlayRequest {
    editUri: string;
    projectRootUri: string;
    overlay: OverlayWritePayload;
}

export interface RemoveOverlayRequest {
    editUri: string;
    projectRootUri: string;
    overlayId: string;
}

export interface MoveLayerRequest {
    editUri: string;
    projectRootUri: string;
    layerId: string;
    t: number;
    duration: number;
    track?: number;
    trackState?: Record<string, number | null>;
}

export interface RemoveLayerRequest {
    editUri: string;
    projectRootUri: string;
    layerId: string;
}

export interface InsertLayerRequest {
    editUri: string;
    projectRootUri: string;
    layerIndex: number;
    elementText: string;
}

export interface MoveSfxRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
    t: number;
    track?: number;
    trackState?: Record<string, number | null>;
}

export interface RemoveSfxRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
}

export interface TrimSfxRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
    /** 素材秒。null はフィールド削除（in=0 の省略時意味論へ戻す。undo 用）。 */
    in: number | null;
    /** 素材秒。null はフィールド削除（素材末尾までの省略時意味論へ戻す。undo 用）。 */
    out: number | null;
    /** 左端ドラッグ（in 変更）のときのみ指定。右端ドラッグでは t は不変のため省略する。 */
    t?: number;
}

export interface InsertSfxRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
    elementText: string;
}

export interface SetCutSpeedRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    speed: number | null;
}

export interface SetCutTransformRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    x?: number | null;
    y?: number | null;
    scale?: number | null;
    rotate?: number | null;
}

export interface SetCutOpacityRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    opacity: number | null;
}

export interface SetCutTransitionOutRequest {
    editUri: string;
    projectRootUri: string;
    cutIndex: number;
    transitionOut: {
        type: TransitionType;
        duration: number;
    } | null;
}

export interface SetLayerTransformRequest {
    editUri: string;
    projectRootUri: string;
    layerId: string;
    x?: number | null;
    y?: number | null;
    scale?: number | null;
    rotate?: number | null;
}

export interface SetLayerOpacityRequest {
    editUri: string;
    projectRootUri: string;
    layerId: string;
    opacity: number | null;
}

export interface SetLayerBlendRequest {
    editUri: string;
    projectRootUri: string;
    layerId: string;
    blend: string | null;
}

export interface SetSfxGainRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
    gainDb: number | null;
}

// docs/contract-2026-07-25-r6-audio-tracks-and-trim.md §2 addendum (audio-clip-fades,
// 2026-08-18). edit.json spells these audio.sfx[].fade_in/fade_out (snake_case).
export interface SetSfxFadeRequest {
    editUri: string;
    projectRootUri: string;
    sfxIndex: number;
    fadeIn?: number | null;
    fadeOut?: number | null;
}

export interface SetBgmFieldsRequest {
    editUri: string;
    projectRootUri: string;
    gainDb?: number | null;
    fadeIn?: number | null;
    fadeOut?: number | null;
    ducking?: boolean | null;
}

export interface SetOverlayVarRequest {
    editUri: string;
    projectRootUri: string;
    overlayId: string;
    name: string;
    value: string;
}

export interface CaptionWriteSnapshot {
    before: string;
    after: string;
}

export interface SetCaptionFieldsRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    draft?: boolean;
    /** Capture the bytes for this write, or extend the same editing session. */
    captionSnapshot?: true | CaptionWriteSnapshot;
    text?: string;
    speaker?: string | null;
    unrecognized?: ReadonlyArray<{ start: number; end: number }> | null;
    style?: string | null;
    displayTiming?: 'full' | 'speech-tight' | null;
}

export interface SetCaptionRunRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    edit: import('@akari-video/edit-store').CaptionRunEdit;
}

export interface TextAnimationSlotPatch {
    id: string;
    durationSec?: number;
    ease?: string | null;
    amp?: number | null;
}

export interface SetCaptionTextStyleRequest {
    captionsUri: string;
    projectRootUri: string;
    captionId: string;
    textStyle: CaptionTextStylePatch;
}

export interface SetCaptionStylePresetRequest {
    captionsUri: string;
    projectRootUri: string;
    captionIds: string[];
    presetId: string | null;
}

export interface WriteBackResult {
    committed: boolean;
    notices?: string[];
    captionSnapshot?: CaptionWriteSnapshot;
    conflict?: true;
    files?: string[];
    message?: string;
}

export interface SetCaptionStylePresetResult extends WriteBackResult {
    changed: number;
    beforeSource: string;
}

export interface SetCaptionDisplayPolicyRequest {
    captionsUri: string;
    projectRootUri: string;
    displayPolicy: CaptionDisplayPolicy;
}

export interface SetCaptionDisplayPolicyResult extends WriteBackResult {
    changed: number;
    beforeSource: string;
}

/**
 * edit.json（と必要なら captions.json）全文スナップショットの atomic 書き戻し。
 * editSource / captionsSource の少なくとも一方は必須。両方渡すと連続保存した最新の組を
 * 保存後 debounce で 1 回 lint する。この RPC は git commit しない
 * （置き換え元の FileService 直書きが commit していなかった挙動を維持）。
 */
export interface WriteEditSnapshotRequest {
    editUri: string;
    projectRootUri: string;
    editSource?: string;
    captionsUri?: string;
    captionsSource?: string;
    removeCaptions?: true;
    captionsBaseSource?: string;
    editBaseSource?: string;
    captionSnapshot?: true | CaptionWriteSnapshot;
    captionDraft?: boolean;
    /** For callers that linted the original candidate before sending it. */
    lintRebasedCaptions?: boolean;
    expectedHashes?: { edit?: string | null; captions?: string | null };
}

export interface CaptionCommandRequest<Input> {
    projectRootUri: string;
    editUri?: string;
    captionsUri?: string;
    input: Input;
    expectedHashes?: { edit?: string | null; captions?: string | null };
}
export type ApplyCaptionStyleRequest = CaptionCommandRequest<Omit<CaptionStyleEditInput,
    'captions' | 'edit' | 'assetReferences' | 'legacy' | 'catalog'>>;
export type ClearCaptionStyleRequest = CaptionCommandRequest<{ targets: CaptionClearTarget[]; mode: 'run' | 'range' }>;
export type SetCaptionSizeRequest = CaptionCommandRequest<{ targets: Array<{ caption_id: string }>; size_px: number }>;
export type ReapplyCaptionStyleRequest = CaptionCommandRequest<{ targets?: CaptionStyleTarget[];
    styles: { entries: Array<{ source: CaptionStyleSource; look?: Record<string, unknown>;
        motion?: Record<string, unknown>; revision?: number }> };
    apply?: Array<{ target: CaptionStyleTarget; part: 'look' | 'motion' }> }>;
export type MigrateCaptionLookRequest = CaptionCommandRequest<{ dryRun?: boolean }>;
export type CaptionCommandResult = { ok: true; written: string[]; notices: string[]; changed: string[];
    notice_codes?: Array<{ code: string; params?: Record<string, string | number> }>;
    recovered?: string; before: Record<string, { hash: string | null; text: string | null }>;
    after: Record<string, { hash: string | null; text: string | null }>;
    items?: unknown[]; diff?: unknown[] } | { ok: false; conflict: true; files: string[]; message: string }
    | { ok: false; invalid: true; diagnostics: unknown[]; message: string };

export interface EditHistoryEntry {
    id: string;
    label: string;
    at: string;
    files: string[];
    sha256: Record<string, string>;
    legacy?: boolean;
    bytes?: number;
}

export interface EditHistoryProjectRequest {
    projectRootUri: string;
}

export interface RestoreEditHistoryRequest extends EditHistoryProjectRequest {
    id: string;
}

export interface EditMigrationProposal {
    filePath: string;
    version: 0 | 1;
    changes: Array<{ path: string; note: string }>;
    warnings: string[];
    nextText: string;
    previousText: string;
    backupPath: string;
}

export type EditMigrationPlanResult = EditMigrationProposal | {
    ok: false;
    version: number;
    blockers: string[];
};

export interface EditMigrationRequest {
    editUri: string;
    projectRootUri: string;
}

export interface DeferredLintNotification {
    projectRootUri: string;
    pass: boolean;
    errors: string[];
    writtenFiles?: string[];
    existingFindingKeys?: string[];
    findingKeys?: string[];
    findings: Array<{
        severity?: string;
        message?: string;
        check?: string;
        path?: string;
        range?: { start?: number; end?: number };
        /** 保存前の lint にも有った指摘（edit-store の write-gate が付ける）。 */
        preexisting?: boolean;
    }>;
}

export interface AkariAnnotationsClient {
    /** backend の atomic rename より前に通知し、自己書き込み由来 watcher を抑止する。 */
    onWillWrite(uri: string): void;
    /**
     * backend の atomic rename が完了した「直後」に、書けた全文つきで通知する。
     * onWillWrite の対。プレビュー拡張が file watcher の通知を待たずに差分判定へ入るための口で、
     * content が載っているぶん受け側は edit.json の再読込 I/O も省ける。
     */
    onDidWrite(uri: string, content: string): void;
    /** 保存後 debounce lint の最新結果。 */
    onLintResult(notification: DeferredLintNotification): void;
}

export interface DeleteArrayItemResult extends WriteBackResult {
    /** 削除した cuts 要素の原文（undo で insertCut に渡す） */
    removedText: string;
}

export type DeleteCutResult = DeleteArrayItemResult;

export interface RemoveLayerResult extends DeleteArrayItemResult {
    layerIndex: number;
}

export interface RemoveSfxResult extends DeleteArrayItemResult {
    sfxIndex: number;
}

export interface AkariAnnotationsService {
    voiceAvatars(): Promise<{ avatars: VoiceAvatar[] }>;
    voiceScripts(): Promise<{ scripts: VoiceScript[] }>;
    voiceProfiles(avatar?: string): Promise<{ profiles: VoiceProfileSummary[] }>;
    voiceDefaultProfile(): Promise<string | undefined>;
    voiceStorageRoot(): Promise<{ root: string; home: string }>;
    voiceCheck(request: { audioPath: string; script: VoiceScript['id'] }): Promise<VoiceCheckResult>;
    voiceCreate(request: VoiceCreateRequest): Promise<{ status: string; profile: string; path: string }>;
    voiceCopy(request: VoiceCopyRequest): Promise<{ status: string; profile: string; engine: VoiceEngine }>;
    voiceTry(request: VoiceTryRequest): Promise<{ path: string; duration_s: number; engine: VoiceEngine }>;
    voiceExtend(request: { profile: string; audioPath: string }): Promise<{ path: string; score?: number; warnings?: string[] }>;
    voiceFinalize(request: { profile: string; label: string }): Promise<void>;
    voiceBeginRecording(extension: 'webm' | 'wav' | 'm4a' | 'mp3'): Promise<{ token: string }>;
    voiceAppendRecording(request: { token: string; chunk: string }): Promise<void>;
    voiceFinishRecording(token: string): Promise<{ path: string }>;
    voiceAbortRecording(token: string): Promise<void>;
    voiceDiscard(request: { tempPaths: string[]; profile?: string; irodoriUrl?: string }): Promise<void>;
    listNarrationEngines(projectRootUri: string, irodoriUrl?: string): Promise<NarrationEnginesResult>;
    listNarrationVoices(projectRootUri: string, engine: string, irodoriUrl?: string): Promise<NarrationVoicesResult>;
    startNarrationEngine(projectRootUri: string, engine: string): Promise<{ status: string }>;
    narrationVerificationBackend(projectRootUri: string): Promise<NarrationVerificationBackend>;
    verifyNarration(request: VerifyNarrationRequest): Promise<VerifyNarrationResult>;
    generateNarration(request: GenerateNarrationRequest): Promise<GenerateNarrationResult>;
    startNarrationBatch(request: NarrationBatchRequest): Promise<NarrationCandidateBatch>;
    readNarrationCandidates(request: { projectRootUri: string; itemId: string }): Promise<NarrationCandidateBatch>;
    cancelNarrationBatch(request: { projectRootUri: string; itemId: string }): Promise<void>;
    adoptNarrationCandidate(request: { projectRootUri: string; itemId: string; relativePath: string }): Promise<{ path: string; durationSeconds: number }>;
    readPreferredNarrationRoutes(projectRootUri: string): Promise<PreferredNarrationRoutes>;
    applyNarration(request: ApplyNarrationRequest): Promise<{ id: string }>;
    applyNarrations(request: ApplyNarrationsRequest): Promise<{ ids: string[] }>;
    cancelNarration(projectRootUri: string): Promise<void>;
    projectReferenceMediaUris(request: { projectRootUri: string; declaredPaths?: string[] }): Promise<Record<string, string>>;
    setClient(client: AkariAnnotationsClient | undefined): void;
    extractSourceFrame(request: ExtractSourceFrameRequest): Promise<ExtractSourceFrameResult>;
    getClipThumbnail(request: GetClipThumbnailRequest): Promise<GetClipThumbnailResult>;
    readGenerationSidecars(request: ReadGenerationSidecarsRequest): Promise<ReadGenerationSidecarsResult>;
    readGenerationProvenance(request: ReadGenerationProvenanceRequest): Promise<ReadGenerationProvenanceResult>;
    readTranscriptSummary(request: ReadTranscriptSummaryRequest): Promise<TranscriptSummary>;
    readGenerationCatalog(): Promise<ReadGenerationCatalogResult>;
    readGenerationDefaults(request: { projectRootUri: string }): Promise<ReadGenerationDefaultsResult>;
    createEmptyGenerationFrame(request: { projectRootUri: string; durationSeconds: number }): Promise<{
        relativePath: string; sha256: string; width: number; height: number; renderer: string;
    }>;
    setEmptyFrameAspect(request: { projectRootUri: string; itemId: string; aspect: StillAspect }): Promise<{
        relativePath: string; width: number; height: number; transform?: { x?: number; y?: number; scale?: number; [key: string]: unknown };
    }>;
    createEmptyAudioFrame(request: { projectRootUri: string; durationSeconds: number }): Promise<{
        relativePath: string; sha256: string; durationSeconds: number;
    }>;
    validateGenerationInputs(request: ValidateGenerationInputsRequest): Promise<GenerationValidationResult>;
    writeGenerationDraft(request: WriteGenerationDraftRequest): Promise<{ ok: true; path: string }>;
    startGenerateVideo(request: StartGenerateVideoRequest): Promise<GenerationProcessResult>;
    resumeGenerateVideo(request: GenerationProcessRequest): Promise<GenerationProcessResult>;
    cancelGenerateVideo(request: GenerationProcessRequest): Promise<GenerationProcessResult>;
    startGenerateVideoBatch(request: VideoBatchRequest): Promise<VideoCandidateBatch>;
    estimateVideoBatch(request: Omit<VideoBatchRequest, 'approved'>): Promise<VideoBatchEstimate>;
    readVideoCandidates(request: GenerationProcessRequest): Promise<VideoCandidateBatch>;
    cancelGenerateVideoBatch(request: GenerationProcessRequest): Promise<GenerationProcessResult[]>;
    readPreferredRoutes(kind: 'video', projectRootUri: string): Promise<PreferredVideoRoutes>;
    probeImageRoutes(routes?: ImageRouteState['id'][]): Promise<ImageRouteState[]>;
    startGenerateStill(request: StartGenerateStillRequest): Promise<GenerateStillResult>;
    cancelGenerateStill(request: GenerationProcessRequest): Promise<void>;
    startGenerateStillBatch(request: Omit<StartGenerateStillRequest, 'route'> & { routes: ImageRouteState['id'][] }): Promise<StillCandidateBatch>;
    readStillCandidates(request: GenerationProcessRequest & { includeThumbnails?: boolean }): Promise<StillCandidateBatch>;
    readStillPreferredRoutes(projectRootUri: string): Promise<ImageRouteState['id'][]>;
    getClipFilmstripChunk(request: GetClipFilmstripChunkRequest): Promise<GetClipFilmstripChunkResult>;
    getClipWaveform(request: GetClipWaveformRequest): Promise<GetClipWaveformResult>;
    getClipSilences(request: GetClipSilencesRequest): Promise<GetClipSilencesResult>;
    getAudioDuration(request: GetAudioDurationRequest): Promise<GetAudioDurationResult>;
    probeSourceDimensions(request: ProbeSourceDimensionsRequest): Promise<ProbeSourceDimensionsResult>;
    probeSourceHasAudio(request: ProbeSourceHasAudioRequest): Promise<ProbeSourceHasAudioResult>;
    createAnnotation(request: CreateAnnotationRequest): Promise<CreateAnnotationResult>;
    resolveAnnotation(request: ResolveAnnotationRequest): Promise<{ annotation: Annotation }>;
    deleteAnnotation(request: DeleteAnnotationRequest): Promise<DeleteAnnotationResult>;
    restoreAnnotation(request: RestoreAnnotationRequest): Promise<RestoreAnnotationResult>;
    saveCanvas(request: SaveCanvasRequest): Promise<SaveCanvasResult>;
    trimCut(request: TrimCutRequest): Promise<WriteBackResult>;
    slipCut(request: SlipCutRequest): Promise<WriteBackResult>;
    reorderCuts(request: ReorderCutsRequest): Promise<WriteBackResult>;
    moveCut(request: MoveCutRequest): Promise<MoveCutResult>;
    setCutAtValues(request: SetCutAtValuesRequest): Promise<WriteBackResult>;
    shiftCaption(request: ShiftCaptionRequest): Promise<WriteBackResult>;
    setCaptionTiming(request: SetCaptionTimingRequest): Promise<WriteBackResult>;
    insertCaption(request: InsertCaptionRequest): Promise<WriteBackResult>;
    removeCaption(request: RemoveCaptionRequest): Promise<WriteBackResult>;
    splitCaption(request: SplitCaptionRequest): Promise<WriteBackResult>;
    mergeCaptions(request: MergeCaptionsRequest): Promise<WriteBackResult>;
    moveOverlay(request: MoveOverlayRequest): Promise<WriteBackResult>;
    resizeOverlay(request: ResizeOverlayRequest): Promise<WriteBackResult>;
    splitCut(request: SplitCutRequest): Promise<WriteBackResult>;
    deleteCut(request: DeleteCutRequest): Promise<DeleteCutResult>;
    insertCut(request: InsertCutRequest): Promise<WriteBackResult>;
    applyCutRanges(request: ApplyCutRangesRequest): Promise<ApplyCutRangesResult>;
    restoreCutRange(request: RestoreCutRangeRequest): Promise<RestoreCutRangeResponse>;
    insertOverlay(request: InsertOverlayRequest): Promise<WriteBackResult>;
    removeOverlay(request: RemoveOverlayRequest): Promise<WriteBackResult>;
    moveLayer(request: MoveLayerRequest): Promise<WriteBackResult>;
    removeLayer(request: RemoveLayerRequest): Promise<RemoveLayerResult>;
    insertLayer(request: InsertLayerRequest): Promise<WriteBackResult>;
    moveSfx(request: MoveSfxRequest): Promise<WriteBackResult>;
    trimSfx(request: TrimSfxRequest): Promise<WriteBackResult>;
    removeSfx(request: RemoveSfxRequest): Promise<RemoveSfxResult>;
    insertSfx(request: InsertSfxRequest): Promise<WriteBackResult>;
    setCutSpeed(request: SetCutSpeedRequest): Promise<WriteBackResult>;
    setCutTransform(request: SetCutTransformRequest): Promise<WriteBackResult>;
    setCutOpacity(request: SetCutOpacityRequest): Promise<WriteBackResult>;
    setCutTransitionOut(request: SetCutTransitionOutRequest): Promise<WriteBackResult>;
    setLayerTransform(request: SetLayerTransformRequest): Promise<WriteBackResult>;
    setLayerOpacity(request: SetLayerOpacityRequest): Promise<WriteBackResult>;
    setLayerBlend(request: SetLayerBlendRequest): Promise<WriteBackResult>;
    setSfxGain(request: SetSfxGainRequest): Promise<WriteBackResult>;
    setSfxFade(request: SetSfxFadeRequest): Promise<WriteBackResult>;
    setBgmFields(request: SetBgmFieldsRequest): Promise<WriteBackResult>;
    setOverlayVar(request: SetOverlayVarRequest): Promise<WriteBackResult>;
    setCaptionFields(request: SetCaptionFieldsRequest): Promise<WriteBackResult>;
    setCaptionRun(request: SetCaptionRunRequest): Promise<WriteBackResult>;
    setCaptionTextStyle(request: SetCaptionTextStyleRequest): Promise<WriteBackResult>;
    setCaptionStylePreset(request: SetCaptionStylePresetRequest): Promise<SetCaptionStylePresetResult>;
    setCaptionDisplayPolicy(request: SetCaptionDisplayPolicyRequest): Promise<SetCaptionDisplayPolicyResult>;
    writeEditSnapshot(request: WriteEditSnapshotRequest): Promise<WriteBackResult>;
    applyCaptionStyle(request: ApplyCaptionStyleRequest): Promise<CaptionCommandResult>;
    clearCaptionStyle(request: ClearCaptionStyleRequest): Promise<CaptionCommandResult>;
    reapplyCaptionStyle(request: ReapplyCaptionStyleRequest): Promise<CaptionCommandResult>;
    setCaptionSize(request: SetCaptionSizeRequest): Promise<CaptionCommandResult>;
    migrateCaptionLook(request: MigrateCaptionLookRequest): Promise<CaptionCommandResult>;
    recoverInterruptedWrite(request: { projectRootUri: string }): Promise<{ notice?: string }>;
    snapshotEditHistory(request: EditHistoryProjectRequest & { label: string }): Promise<EditHistoryEntry | null>;
    listEditHistory(request: EditHistoryProjectRequest): Promise<EditHistoryEntry[]>;
    restoreEditHistory(request: RestoreEditHistoryRequest): Promise<{ restored: EditHistoryEntry; snapshot: EditHistoryEntry | null }>;
    planEditMigration(request: EditMigrationRequest): Promise<EditMigrationPlanResult>;
    applyEditMigration(proposal: EditMigrationProposal): Promise<void>;
    revertEditMigration(proposal: EditMigrationProposal): Promise<void>;
}

export type AudioEnvelopeKeyframePayload = EditAudioKeyframe;

export type NormalizedAudioEnvelopeKeyframePayload = Omit<EditAudioKeyframe, 'gain_db' | 'easing'> & {
    gain_db: number;
    easing?: string;
};

export type AudioEnvelopeWriteRequest =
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
        value: AudioEnvelopeKeyframePayload[] | null;
    };

export interface SetAudioDuckRequest {
    editUri: string;
    projectRootUri: string;
    target: { kind: 'bgm' } | { kind: 'sfx'; index: number };
    updates: {
        ducking?: boolean | null;
        duckDb?: number | null;
        duckAttack?: number | null;
        duckRelease?: number | null;
    };
}

export interface SetAudioKeyframesRequest {
    editUri: string;
    projectRootUri: string;
    target: { kind: 'bgm' } | { kind: 'sfx' | 'narration'; index: number };
    keyframes: NormalizedAudioEnvelopeKeyframePayload[] | null;
}

export interface AkariAnnotationsService {
    setAudioDuck(request: SetAudioDuckRequest): Promise<WriteBackResult>;
    setAudioKeyframes(request: SetAudioKeyframesRequest): Promise<WriteBackResult>;
}

export interface MeasureAudioForLevelRequest {
    projectRoot: string;
    audioPath: string;
    role?: string;
    collection?: 'bgm' | 'sfx' | 'narration';
    durationSec?: number;
}

export type MeasureAudioForLevelResult = {
    ok: true;
    measured: Record<string, unknown>;
    role: string;
    gain_db: number;
    fade_in: number;
    fade_out: number;
    basis: string;
} | {
    ok: false;
    reason: string;
};

export interface AkariAnnotationsService {
    measureAudioForLevel(request: MeasureAudioForLevelRequest): Promise<MeasureAudioForLevelResult>;
}

export interface ListAdjustLutsRequest { projectRootUri: string; }
export interface ListAdjustLutsResult { refs: string[]; }
export interface ImportAdjustLutRequest { projectRootUri: string; sourcePath: string; }
export interface ImportAdjustLutResult { ref: string; }
export interface AkariAnnotationsService {
    listAdjustLuts(request: ListAdjustLutsRequest): Promise<ListAdjustLutsResult>;
    importAdjustLut(request: ImportAdjustLutRequest): Promise<ImportAdjustLutResult>;
    generatePhotoMask(request: { projectRootUri: string; sourceUri: string }): Promise<
        { ok: true; ref: string; inputSha256: string } | { ok: false; message: string }>;
    photoMaskAvailability(): Promise<{ available: boolean }>;
    photoCandidates(request: { projectRootUri: string; sourceUri: string; mode: 'foreground' | 'people' }): Promise<
        { ok: true; inputSha256: string; candidates: Array<{ id: string; label: string; png: string; area?: number; score?: number }> }
        | { ok: false; message: string }>;
    photoPrepare(request: { sourceUri: string }): Promise<{ ok: boolean; message?: string; inputSha256?: string }>;
    photoClick(request: { projectRootUri: string; sourceUri: string; x: number; y: number }): Promise<
        { ok: true; inputSha256: string; candidates: Array<{ id: string; label: string; png: string; area?: number; score?: number }> }
        | { ok: false; message: string }>;
    photoAdopt(request: { projectRootUri: string; sourceUri: string; candidate: string; inputSha256: string;
        engine: 'apple-vision' | 'sam2.1-tiny' }): Promise<{ ok: true; ref: string; inputSha256: string } | { ok: false; message: string }>;
    photoAdoptMany(request: { projectRootUri: string; sourceUri: string; candidates: string[]; inputSha256: string;
        engine: 'apple-vision' | 'sam2.1-tiny'; invert?: boolean }): Promise<
        { ok: true; ref: string; inputSha256: string } | { ok: false; message: string }>;
    photoStageRegionLut(request: { projectRootUri: string; id: string }): Promise<void>;
    analyzePhoto(request: { projectRootUri: string; sourceUri: string; kind: 'horizon' | 'saliency' }): Promise<
        { available: boolean; degrees?: number; basis?: 'foreground' | 'person' | 'saliency';
            focus?: { x: number; y: number; w: number; h: number; cx?: number; cy?: number } }>;
}

export interface ImageAiInspection {
    binding: ImageAiBinding; bytes: number; width: number | null; height: number | null;
    priceUsd: number | null; provider: string; model: string; configured: boolean;
    alternatives: ImageAiResult[];
}
export interface ImageAiResult { binding: ImageAiBinding; relativePath: string; model: string; provider: string; }
export interface AkariAnnotationsService {
    imageAiInspect(projectRootUri: string, itemId: string): Promise<ImageAiInspection>;
    imageAiUpscale(request: { projectRootUri: string; binding: ImageAiBinding; jobId: string }): Promise<ImageAiResult>;
    imageAiCancel(jobId: string): Promise<void>;
    imageAiGenerateBackground(request: { projectRootUri: string; itemId: string; prompt: string; maskPath?: string }): Promise<ImageAiResult>;
}
