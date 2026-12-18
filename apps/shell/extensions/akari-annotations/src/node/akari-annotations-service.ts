import { t } from '@akari-video/i18n';
import { inject, injectable } from '@theia/core/shared/inversify';
import { ApplicationServer } from '@theia/core/lib/common/application-protocol';
import URI from '@theia/core/lib/common/uri';
import { writeAtomic, writeProjectFilesGuarded, writeProjectFilesTransactional, captureProjectLintBaseline,
    scheduleProjectLint, writeSavedByStamp, recoverInterruptedProjectWriteDetailed, assertNoCamelCaseTransitionOut,
    ConflictError, lintProjectCandidates, projectFileHash, type EditLintGateResult } from '@akari-video/edit-store/lib/write-gate';
import { applyCaptionStyle as applyCaptionStyleWrite, clearCaptionStyle as clearCaptionStyleWrite,
    reapplyCaptionStyle as reapplyCaptionStyleWrite, setCaptionSize as setCaptionSizeWrite,
    applyCaptionLookMigration, type CaptionWriteOptions } from '@akari-video/edit-store/lib/caption-style-write';
import { CaptionsInvalidError } from '@akari-video/edit-store/lib/caption-look-shape';
import { loadTextstyleCatalogSync } from '@akari-video/edit-store/lib/textstyle-library-node';
import { bindingShaFor, validateCaptionDisplayPolicy, type GenerationMetaV1 } from '@akari-video/edit-store';
import { readInternalSources } from '@akari-video/edit-store/lib/internal-model';
import { cutMotionReferencePaths, hydrateCutMotionReferences, restoreUncutMotionReferences } from '@akari-video/edit-store';
import { serializeMotion } from '@akari-video/edit-store/lib/canonical';
import { prepareV2KeyframeDistribution, type EditV2Document } from '../common/edit-v2-mutations';
import {
    applyCutRanges as applyCutRangesToSource,
    restoreCutRange as restoreCutRangeInSource,
    detectEditVersion,
    type CutRange
} from '@akari-video/edit-store/lib/cut-ranges';
import { refreshItemAnchors, type EditableEditV2 } from '@akari-video/edit-store/lib/tree-ops';
import { toAnchorCaptions, withoutItemAnchors, removeStyleAttachedItems } from '@akari-video/edit-store/lib/item-anchor';
import { list as listHistory, restore as restoreHistory,
    snapshot as snapshotHistory } from '@akari-video/edit-store/lib/history-store';
import { applyMigration, planMigration, revertMigration } from '@akari-video/edit-store/lib/migrate';
import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, promises as fs } from 'fs';
import { basename, dirname, join, relative, sep, extname, isAbsolute, resolve } from 'path';
import { homedir, tmpdir } from 'os';
import { pathToFileURL } from 'url';
import { promisify } from 'util';
import { savePhotoMask } from './photo-mask-storage';
import { frameDimensions, frameAspectTransform } from '../browser/inspector/frame-geometry';
import { frameSizeFromPng, frameSizeFromResolution } from '../browser/inspector/frame-aspect-live';
import { visionCandidates, preparePhotoClick, clickPhoto, adoptPhotoCandidate, adoptPhotoCandidates } from './photo-segmentation';
import { NarrationCliManager } from './narration-cli';
import { timelineCaptionsPath, timelineEditPath, timelineEditPathForCaptions } from './timeline-target';
import { CaptionWriteQueue } from './caption-write-queue';
import { rebaseCaptionSource } from './caption-write-conflict';
import { DeferredLintBaseline } from './deferred-lint-baseline';
const CAPTION_WRITE_ATTEMPTS = 3;
const CAPTION_LOCK_WAIT_MS = 1500;
const EMPTY_CAPTIONS = '{"captions": []}\n';
type CaptionFileWrite = { expectedHash: string | null; next: string | null };


async function readWriteSource(path: string): Promise<string | null> {
    try { return await fs.readFile(path, 'utf8'); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return null;
    }
}

const writeHash = (source: string | null): string | null => source === null ? null : projectFileHash(source);

/** Optional JSON-RPC field; the shared protocol file belongs to the timeline-open lane. */
type TimelineRequest<T> = T & { editUri?: string };
import { GenerationCandidates, readCandidateMeta, readPreferredModelIds } from './generation-candidates';
import type { VideoCandidate, VideoCandidateBatch, VideoBatchRequest, VideoBatchEstimate, PreferredVideoRoutes } from '../common/akari-annotations-protocol';
import { finishPlaceholderGenerating, markPlaceholderGenerating } from '../common/generation-sidecar';
import { ImageAiService } from './image-ai-service';
import type { ImageAiInspection, ImageAiResult } from '../common/akari-annotations-protocol';
import type { ImageAiBinding } from '../common/image-ai-binding';
import type { ApplyNarrationRequest, ApplyNarrationsRequest, GenerateNarrationRequest, GenerateNarrationResult, NarrationBatchRequest, NarrationCandidate, NarrationCandidateBatch, PreferredNarrationRoutes, NarrationEnginesResult, NarrationVoicesResult, NarrationVerificationBackend, VerifyNarrationRequest, VerifyNarrationResult, VoiceAvatar, VoiceCheckResult, VoiceCopyRequest, VoiceCreateRequest, VoiceScript, VoiceTryRequest, VoiceProfileSummary } from '../common/akari-annotations-protocol';
import {
    ListAdjustLutsRequest, ListAdjustLutsResult, ImportAdjustLutRequest, ImportAdjustLutResult,
    AkariAnnotationsClient,
    AkariAnnotationsService,
    ApplyCaptionStyleRequest, ClearCaptionStyleRequest, ReapplyCaptionStyleRequest,
    SetCaptionSizeRequest, MigrateCaptionLookRequest, CaptionCommandResult,
    ApplyCutRangesRequest,
    ApplyCutRangesResult,
    RestoreCutRangeRequest,
    RestoreCutRangeResponse,
    Annotation,
    CreateAnnotationRequest,
    CreateAnnotationResult,
    DeleteAnnotationRequest,
    DeleteAnnotationResult,
    DeleteCutRequest,
    DeleteCutResult,
    EditMigrationPlanResult,
    EditMigrationProposal,
    EditMigrationRequest,
    EditHistoryEntry,
    EditHistoryProjectRequest,
    GetAudioDurationRequest,
    GetAudioDurationResult,
    ProbeSourceDimensionsRequest,
    ProbeSourceDimensionsResult,
    ProbeSourceHasAudioRequest,
    ProbeSourceHasAudioResult,
    ReadGenerationSidecarsRequest,
    ReadGenerationSidecarsResult,
    ReadGenerationProvenanceRequest,
    ReadGenerationProvenanceResult,
    ReadTranscriptSummaryRequest,
    TranscriptSummary,
    ReadGenerationCatalogResult,
    ReadGenerationDefaultsResult,
    ValidateGenerationInputsRequest,
    GenerationValidationResult,
    WriteGenerationDraftRequest,
    StartGenerateVideoRequest,
    GenerationProcessRequest,
    GenerationProcessResult,
    GetClipFilmstripChunkRequest,
    GetClipFilmstripChunkResult,
    GetClipThumbnailRequest,
    GetClipThumbnailResult,
    GetClipWaveformRequest,
    GetClipWaveformResult,
    GetClipSilencesRequest,
    GetClipSilencesResult,
    CLIP_SILENCE_NOISE_DB,
    CLIP_SILENCE_MIN_SEC,
    InsertCaptionRequest,
    InsertCutRequest,
    InsertLayerRequest,
    InsertOverlayRequest,
    InsertSfxRequest,
    MoveCutRequest,
    MoveCutResult,
    MoveLayerRequest,
    MoveOverlayRequest,
    MoveSfxRequest,
    MergeCaptionsRequest,
    RemoveCaptionRequest,
    RemoveLayerRequest,
    RemoveLayerResult,
    RemoveOverlayRequest,
    RemoveSfxRequest,
    RemoveSfxResult,
    RestoreEditHistoryRequest,
    ReorderCutsRequest,
    ResizeOverlayRequest,
    ResolveAnnotationRequest,
    RestoreAnnotationRequest,
    RestoreAnnotationResult,
    SaveCanvasRequest,
    SaveCanvasResult,
    ShiftCaptionRequest,
    SlipCutRequest,
    SetBgmFieldsRequest,
    CaptionWriteSnapshot,
    SetCaptionFieldsRequest,
    SetCaptionRunRequest,
    SetCaptionDisplayPolicyRequest,
    SetCaptionDisplayPolicyResult,
    SetCaptionStylePresetRequest,
    SetCaptionStylePresetResult,
    SetCaptionTimingRequest,
    SetCaptionTextStyleRequest,
    SetCutAtValuesRequest,
    SetCutOpacityRequest,
    SetCutSpeedRequest,
    SetCutTransformRequest,
    SetCutTransitionOutRequest,
    SetLayerBlendRequest,
    SetLayerOpacityRequest,
    SetLayerTransformRequest,
    SetOverlayVarRequest,
    SetSfxFadeRequest,
    SetSfxGainRequest,
    SplitCutRequest,
    SplitCaptionRequest,
    TrimCutRequest,
    TrimSfxRequest,
    WriteBackResult,
    WriteEditSnapshotRequest
} from '../common/akari-annotations-protocol';
import type { SetAudioDuckRequest, SetAudioKeyframesRequest } from '../common/akari-annotations-protocol';
import type { MeasureAudioForLevelRequest, MeasureAudioForLevelResult } from '../common/akari-annotations-protocol';
import * as mediaCache from './media-cache';
import { projectOutputPath, referencedLibraryMediaFile, resolveProjectMediaFile } from './project-asset-path';
import type { GenerationBindingView, GenerationSidecarMeta } from '../common/generation-sidecar';
import { measureAudioForLevel } from './audio-level-resolver';
import { setSfxFadeInSource } from '../common/sfx-fade-store';
import { setAudioDuckInSource, setAudioKeyframesInSource } from '../common/audio-envelope-store';
import { GenerationCliManager, generationDraftPath } from './generation-cli';
import { StillGenerationManager } from './still-generation';
import type { StartGenerateStillRequest, GenerateStillResult, ImageRouteState } from '../common/akari-annotations-protocol';
import {
    appendAnnotationLine,
    emptyReviewSource,
    isDocOrImageTarget,
    normalizeInsertPosition,
    normalizeRefs,
    normalizeRegion,
    normalizeStrokes,
    normalizeTargetKind,
    parseReview,
    removeAnnotationLine,
    updateStatusLine
} from '../common/annotation-store';
import {
    insertCaptionLine,
    mergeCaptionLines,
    removeCaptionLine,
    splitCaptionLine,
    shiftCaptionLine,
    setCaptionTimingLine,
    updateCaptionFieldsInSourceWithReport,
    captionEditNotices,
    updateCaptionRunsInSource,
    updateCaptionStylePresetInSource,
    updateCaptionTextStyleInSource
} from '../common/caption-store';
import { preserveRunsOutsideTextReplacement } from '../common/caption-text-run-rebase';
import {
    deleteLayerByIdInSource,
    deleteSfxInSource,
    deleteCutInSource,
    insertCutInSource,
    insertLayerInSource,
    insertOverlayInSource,
    insertSfxInSource,
    moveCutAndPruneTracksInSource,
    moveLayerInSource,
    moveOverlayInSource,
    moveSfxInSource,
    removeOverlayInSource,
    reorderCutsInSource,
    resizeOverlayInSource,
    setCutSpeedInSource,
    setSfxGainDbInSource,
    slipCutInSource,
    splitCutInSource,
    setCutAtValuesInSource,
    setCutTransitionOutInSource,
    updateCutOpacityInSource,
    updateCutTransformInSource,
    trimCutInSource,
    trimSfxInSource,
    updateBgmInSource,
    updateLayerBlendInSource,
    updateLayerOpacityInSource,
    updateLayerTransformInSource,
    updateOverlayVarInSource
} from '../common/edit-store';

const execFileAsync = promisify(execFile);

export function parseSilenceDetectOutput(stderr: string, offsetSeconds = 0): [number, number][] {
    const results: [number, number][] = [];
    let start: number | undefined;
    for (const line of stderr.split(/\r?\n/u)) {
        const startMatch = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/u);
        if (startMatch) {
            start = Math.max(0, Number(startMatch[1]) + offsetSeconds);
            continue;
        }
        const endMatch = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?)/u);
        if (!endMatch || start === undefined) continue;
        const end = Math.max(0, Number(endMatch[1]) + offsetSeconds);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
            results.push([Math.round(start * 100) / 100, Math.round(end * 100) / 100]);
        }
        start = undefined;
    }
    return results;
}

/** review/canvas/c-NNNN/strokes.json の 1 要素（review-session §4.1 と同型・canvas-rect・frame なし）。 */
interface CanvasStrokeRecord {
    id: string;
    tool: 'pen';
    space: 'canvas-rect';
    points: [number, number][];
}

/** 入れ子の group の中も含めて item を探す（仮枠の葉は group の子にもなる）。 */
function findEditItemDeep(tracks: unknown, itemId: string): any {
    const visit = (items: unknown): any => {
        for (const item of Array.isArray(items) ? items : []) {
            if (item?.id === itemId) return item;
            const nested = visit(item?.items);
            if (nested) return nested;
        }
        return undefined;
    };
    for (const track of Array.isArray(tracks) ? tracks : []) {
        const found = visit((track as { items?: unknown }).items);
        if (found) return found;
    }
    return undefined;
}

class CandidateInputsCliManager extends GenerationCliManager {
    startCandidateWithInputs(projectRoot: string, itemId: string, modelId: string, inputsPath: string) {
        generationDraftPath(projectRoot, itemId);
        return this.run(`${itemId}:${modelId}`, ['generate', 'video', projectRoot, '--item', itemId,
            '--model', modelId, '--candidate', '--inputs', inputsPath, '--yes', '--json']);
    }
}

@injectable()
export class AkariAnnotationsServiceImpl implements AkariAnnotationsService {
    async placePlaybook(request: { projectUri: string; playbookDir: string; at: number; trackId?: string; edit: unknown }): Promise<{ edit: unknown; rollback?: unknown }> {
        const projectDir = new URI(request.projectUri).path.fsPath();
        const book = JSON.parse(await fs.readFile(join(request.playbookDir, 'playbook.json'), 'utf8'));
        const { placePlaybookProject } = await this.loadPlaybookScaffold();
        const result = await placePlaybookProject({ projectDir, playbookDir: request.playbookDir, book,
            edit: request.edit, at: request.at, trackId: request.trackId });
        return { edit: result.edit, rollback: result.rollback };
    }

    async undoPlacePlaybook(request: { projectUri: string; rollback?: unknown }): Promise<void> {
        const { undoPlaybookProject } = await this.loadPlaybookScaffold();
        await undoPlaybookProject(new URI(request.projectUri).path.fsPath(), request.rollback);
    }

    private async loadPlaybookScaffold(): Promise<{
        placePlaybookProject(options: { projectDir: string; playbookDir: string; book: unknown; edit: unknown;
            at: number; trackId?: string }): Promise<{ edit: unknown; rollback?: unknown }>;
        undoPlaybookProject(projectDir: string, rollback?: unknown): Promise<void>;
    }> {
        for (const relative of ['packages/project-scaffold/src/index.mjs', 'lib/packages/project-scaffold/src/index.mjs']) {
            const candidate = await this.findGenerationAsset(relative).catch(() => undefined);
            if (!candidate) continue;
            const importEsm = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>;
            return importEsm<Awaited<ReturnType<AkariAnnotationsServiceImpl['loadPlaybookScaffold']>>>(
                pathToFileURL(candidate).toString());
        }
        throw new Error('packages/project-scaffold/src/index.mjs was not found');
    }
    async getTransitionBoundaryPreviewUrls(): Promise<Record<string, { preview?: string; strip?: string }>> {
        const index = await this.findGenerationAsset('presets/transitions/index.jsonl').catch(() => undefined);
        if (!index) return {};
        const urls: Record<string, { preview?: string; strip?: string }> = {};
        try {
            for (const line of (await fs.readFile(index, 'utf8')).split(/\r?\n/)) {
                if (!line.trim()) continue;
                const item = JSON.parse(line) as { id?: string; preview?: string; preview_strip?: string };
                const id = item.id;
                if (!id || !/^[a-z0-9][a-z0-9-]*$/u.test(id)
                    || item.preview !== `${id}/preview.webp`
                    || item.preview_strip !== `${id}/preview-strip.webp`) continue;
                const preview = await this.findGenerationAsset(`presets/transitions/${id}/preview.webp`).catch(() => undefined);
                const strip = await this.findGenerationAsset(`presets/transitions/${id}/preview-strip.webp`).catch(() => undefined);
                if (preview || strip) urls[id] = {
                    ...(preview ? { preview: pathToFileURL(preview).toString() } : {}),
                    ...(strip ? { strip: pathToFileURL(strip).toString() } : {})
                };
            }
        } catch { return {}; }
        return urls;
    }
    @inject(ApplicationServer)
    protected readonly applicationServer!: ApplicationServer;
    private writerVersionPromise?: Promise<string | undefined>;
    private clipSilenceFfmpegPromise?: Promise<string | undefined>;
    private clipSilenceFfmpegMissingUntil = 0;
    private clipSilenceResults?: Map<string, Promise<GetClipSilencesResult>>;
    private readonly captionWrites = new CaptionWriteQueue();
    private readonly deferredLintBaseline = new DeferredLintBaseline();

    private shellWriterVersion(): Promise<string | undefined> {
        return this.writerVersionPromise ??= this.applicationServer
            ? this.applicationServer.getApplicationInfo().then(info => info?.version).catch(() => undefined)
            : Promise.resolve(undefined);
    }

    protected readonly imageAiService = new ImageAiService(undefined, async () => {
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const credentials = await importEsm(pathToFileURL(await this.findGenerationAsset('packages/creator-root/src/index.mjs')).toString());
        const values: Map<string, string> = credentials.readCredentials().values;
        return values.get('AKARI_IMAGE_AI_FAL_KEY') ||
            (values.get('AKARI_IMAGE_AI_USE_NARRATION_KEY') === '1' ? values.get('FAL_KEY') : undefined);
    });
    imageAiInspect(projectRootUri: string, itemId: string, editUri?: string): Promise<ImageAiInspection> {
        return this.imageAiService.inspect(projectRootUri, itemId, editUri);
    }
    imageAiUpscale(request: { projectRootUri: string; editUri?: string; binding: ImageAiBinding; jobId: string }): Promise<ImageAiResult> {
        return this.imageAiService.upscale(request);
    }
    imageAiCancel(jobId: string): Promise<void> { return this.imageAiService.cancel(jobId); }
    imageAiGenerateBackground(request: { projectRootUri: string; editUri?: string; itemId: string; prompt: string; maskPath?: string }): Promise<ImageAiResult> {
        return this.imageAiService.generateBackground(request);
    }
    protected readonly narrationCli = new NarrationCliManager();
    protected readonly narrationCandidates = new GenerationCandidates<NarrationCandidate>();
    protected readonly voiceTempPaths = new Set<string>();
    protected readonly voiceCreatedProfiles = new Set<string>();
    protected readonly voiceCreatedPaths = new Map<string, string>();
    protected readonly voiceRecordings = new Map<string, { path: string; size: number }>();
    protected readonly stillGeneration = new StillGenerationManager(path => this.findGenerationAsset(path));

    async photoMaskAvailability(): Promise<{ available: boolean }> {
        if (process.platform !== 'darwin') return { available: false };
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return { available: !!helper && await fs.stat(helper).then(value => value.isFile()).catch(() => false) };
    }

    async generatePhotoMask(request: { projectRootUri: string; sourceUri: string }): Promise<
        { ok: true; ref: string; inputSha256: string } | { ok: false; message: string }> {
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return savePhotoMask(this.fsPath(request.projectRootUri),
            helper ? await this.resolveMediaUri(request.projectRootUri, request.sourceUri)
                : this.fsPath(request.sourceUri), helper);
    }
    async photoCandidates(request: { projectRootUri: string; sourceUri: string; mode: 'foreground' | 'people' }) {
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return visionCandidates(this.fsPath(request.projectRootUri), this.fsPath(request.sourceUri), helper, request.mode);
    }
    async photoPrepare(request: { sourceUri: string }) {
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return preparePhotoClick(this.fsPath(request.sourceUri), helper);
    }
    async photoClick(request: { projectRootUri: string; sourceUri: string; x: number; y: number }) {
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return clickPhoto(this.fsPath(request.projectRootUri), this.fsPath(request.sourceUri), request.x, request.y, helper);
    }
    async photoAdopt(request: { projectRootUri: string; sourceUri: string; candidate: string; inputSha256: string;
        engine: 'apple-vision' | 'sam2.1-tiny' }) {
        return adoptPhotoCandidate(this.fsPath(request.projectRootUri), this.fsPath(request.sourceUri),
            request.candidate, request.inputSha256, request.engine);
    }
    async photoAdoptMany(request: { projectRootUri: string; sourceUri: string; candidates: string[]; inputSha256: string;
        engine: 'apple-vision' | 'sam2.1-tiny'; invert?: boolean }) {
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        return adoptPhotoCandidates(this.fsPath(request.projectRootUri), this.fsPath(request.sourceUri), request.candidates,
            request.inputSha256, request.engine, helper, request.invert);
    }
    async photoStageRegionLut(request: { projectRootUri: string; id: string }): Promise<void> {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(request.id)) throw new Error(t('annotationscommon.akariAnnotationsService.error.filterNotFound'));
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const preset = await this.findGenerationAsset(`presets/luts/${request.id}/${request.id}.cube`);
        const folder = join(root, 'assets', 'luts', 'photo-region');
        for (const directory of [join(root, 'assets'), join(root, 'assets', 'luts'), folder]) {
            await fs.mkdir(directory, { recursive: true });
            if (!(await fs.realpath(directory)).startsWith(root + sep)) throw new Error(t('annotationscommon.akariAnnotationsService.error.cannotSaveOutsideProject'));
        }
        const destination = join(folder, `${request.id}.cube`);
        try { await fs.writeFile(destination, await fs.readFile(preset), { flag: 'wx' }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }

    async analyzePhoto(request: { projectRootUri: string; sourceUri: string; kind: 'horizon' | 'saliency' }): Promise<
        { available: boolean; degrees?: number; basis?: 'foreground' | 'person' | 'saliency';
            focus?: { x: number; y: number; w: number; h: number; cx?: number; cy?: number } }> {
        const empty = { available: false };
        if (request.kind !== 'horizon' && request.kind !== 'saliency') return empty;
        const helper = await this.findGenerationAsset('native/bin/akari-photo-mask').catch(() => undefined);
        if (!helper) return empty;
        const source = await fs.realpath(this.fsPath(request.sourceUri)).catch(() => undefined);
        if (!source) return empty;
        try {
            const { stdout } = await execFileAsync(helper, ['--analyze', source, request.kind],
                { timeout: 120_000, maxBuffer: 1024 * 1024 });
            const result = JSON.parse(stdout.trim()) as { available?: unknown; degrees?: unknown; basis?: unknown;
                focus?: { x?: unknown; y?: unknown; w?: unknown; h?: unknown; cx?: unknown; cy?: unknown } };
            if (result.available !== true) return empty;
            if (request.kind === 'horizon') return { available: true,
                degrees: typeof result.degrees === 'number' && Number.isFinite(result.degrees)
                    ? Math.max(-45, Math.min(45, result.degrees)) : 0 };
            const focus = result.focus;
            if (focus && [focus.x, focus.y, focus.w, focus.h].every(v => typeof v === 'number' && Number.isFinite(v))
                && (focus.x as number) >= 0 && (focus.y as number) >= 0 && (focus.w as number) > 0 && (focus.h as number) > 0
                && (focus.x as number) + (focus.w as number) <= 1 && (focus.y as number) + (focus.h as number) <= 1) {
                const centroid = typeof focus.cx === 'number' && typeof focus.cy === 'number'
                    && Number.isFinite(focus.cx) && Number.isFinite(focus.cy)
                    && focus.cx >= 0 && focus.cx <= 1 && focus.cy >= 0 && focus.cy <= 1
                    ? { cx: focus.cx, cy: focus.cy } : {};
                const basis: { basis?: 'foreground' | 'person' | 'saliency' } = result.basis === 'foreground'
                    || result.basis === 'person' || result.basis === 'saliency'
                    ? { basis: result.basis } : {};
                return { available: true, focus: { x: focus.x as number, y: focus.y as number,
                    w: focus.w as number, h: focus.h as number, ...centroid }, ...basis };
            }
            return empty;
        } catch { return empty; }
    }

    async voiceAvatars(): Promise<{ avatars: VoiceAvatar[] }> {
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const creatorRoot = await importEsm(pathToFileURL(await this.findGenerationAsset('packages/creator-root/src/index.mjs')).toString());
        const directory = join(resolve(creatorRoot.resolveAkariHome(process.env)), 'avatars');
        const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
        const avatars: VoiceAvatar[] = [];
        for (const entry of entries) {
            if (!entry.isDirectory() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(entry.name)) continue;
            try {
                const avatar = JSON.parse(await fs.readFile(join(directory, entry.name, 'avatar.json'), 'utf8')) as {
                    id?: unknown; display_name?: unknown
                };
                if (avatar.id !== entry.name) continue;
                avatars.push({ id: entry.name,
                    ...(typeof avatar.display_name === 'string' && avatar.display_name.trim()
                        ? { displayName: avatar.display_name.trim() } : {}) });
            } catch { /* avatar.json のないディレクトリ・壊れた定義は一覧に出さない。 */ }
        }
        return { avatars: avatars.sort((a, b) => a.id.localeCompare(b.id, 'en')) };
    }
    async voiceScripts(): Promise<{ scripts: VoiceScript[] }> { return this.narrationCli.voiceScripts(); }
    async voiceProfiles(avatar?: string): Promise<{ profiles: VoiceProfileSummary[] }> { return this.narrationCli.voiceProfiles(avatar); }
    async voiceCheck(request: { audioPath: string; script: VoiceScript['id'] }): Promise<VoiceCheckResult> {
        return this.narrationCli.voiceCheck(request.audioPath, request.script);
    }
    async voiceCreate(request: VoiceCreateRequest): Promise<{ status: string; profile: string; path: string }> {
        if (request.consentSelf !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.consentUseOwnVoiceRequired'));
        const result = await this.narrationCli.voiceCreate(request);
        this.voiceCreatedProfiles.add(result.profile);
        this.voiceCreatedPaths.set(result.profile, result.path);
        return result;
    }
    async voiceCopy(request: VoiceCopyRequest): Promise<{ status: string; profile: string; engine: VoiceCopyRequest['engine'] }> {
        if (request.engine !== 'irodori' && request.approved !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        return this.narrationCli.voiceCopy(request);
    }
    async voiceTry(request: VoiceTryRequest): Promise<{ path: string; duration_s: number; engine: VoiceCopyRequest['engine'] }> {
        if (request.engine === 'fal-qwen3' && request.approved !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        const result = await this.narrationCli.voiceTry(request);
        this.voiceTempPaths.add(result.path);
        return result;
    }
    async voiceExtend(request: { profile: string; audioPath: string }): Promise<{ path: string; score?: number; warnings?: string[] }> {
        if (!this.voiceCreatedProfiles.has(request.profile)) throw new Error(t('annotationscommon.akariAnnotationsService.error.noDestinationAdditionalRecording'));
        return this.narrationCli.voiceExtend(request.profile, request.audioPath);
    }
    async voiceFinalize(request: { profile: string; label: string }): Promise<void> {
        if (!this.voiceCreatedProfiles.has(request.profile)) throw new Error(t('annotationscommon.akariAnnotationsService.error.thereNoVoiceSave'));
        await this.narrationCli.voiceRename(request.profile, request.label);
        this.voiceCreatedProfiles.delete(request.profile);
        this.voiceCreatedPaths.delete(request.profile);
    }
    async voiceStorageRoot(): Promise<{ root: string; home: string }> {
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const creatorRoot = await importEsm(pathToFileURL(await this.findGenerationAsset('packages/creator-root/src/index.mjs')).toString());
        return { root: resolve(creatorRoot.resolveAkariHome(process.env)), home: resolve(process.env.HOME || homedir()) };
    }
    async voiceDefaultProfile(): Promise<string | undefined> {
        const { root } = await this.voiceStorageRoot();
        const avatars = await fs.readdir(join(root, 'avatars'), { withFileTypes: true }).catch(() => []);
        for (const avatar of avatars) {
            if (!avatar.isDirectory()) continue;
            try {
                const config = JSON.parse(await fs.readFile(join(root, 'avatars', avatar.name, 'voice', 'voice.json'), 'utf8')) as { default_profile?: string };
                if (config.default_profile) return config.default_profile;
            } catch { /* このアバターに既定の声が無い。 */ }
        }
        return undefined;
    }
    async voiceBeginRecording(extension: 'webm' | 'wav' | 'm4a' | 'mp3'): Promise<{ token: string }> {
        if (!['webm', 'wav', 'm4a', 'mp3'].includes(extension)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidRecordingFormat'));
        const directory = await fs.mkdtemp(join(tmpdir(), 'akari-voice-recording-'));
        const path = join(directory, `recording.${extension}`);
        await fs.writeFile(path, Buffer.alloc(0), { mode: 0o600 });
        const token = randomUUID();
        this.voiceRecordings.set(token, { path, size: 0 });
        this.voiceTempPaths.add(path);
        return { token };
    }
    async voiceAppendRecording(request: { token: string; chunk: string }): Promise<void> {
        const recording = this.voiceRecordings.get(request.token);
        if (!recording || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(request.chunk)
            || request.chunk.length > 350_000) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidRecordingData'));
        const bytes = Buffer.from(request.chunk, 'base64');
        if (recording.size + bytes.length > 30_000_000) throw new Error(t('annotationscommon.akariAnnotationsService.error.recordingDataTooLarge'));
        await fs.appendFile(recording.path, bytes);
        recording.size += bytes.length;
    }
    async voiceFinishRecording(token: string): Promise<{ path: string }> {
        const recording = this.voiceRecordings.get(token);
        if (!recording || recording.size === 0) throw new Error(t('annotationscommon.akariAnnotationsService.error.recordingDataMissing'));
        this.voiceRecordings.delete(token);
        return { path: recording.path };
    }
    async voiceAbortRecording(token: string): Promise<void> {
        const recording = this.voiceRecordings.get(token);
        if (!recording) return;
        this.voiceRecordings.delete(token);
        this.voiceTempPaths.delete(recording.path);
        await fs.rm(dirname(recording.path), { recursive: true, force: true });
    }
    async voiceDiscard(request: { tempPaths: string[]; profile?: string; irodoriUrl?: string }): Promise<void> {
        try {
            if (request.profile && this.voiceCreatedProfiles.has(request.profile)) {
                await this.narrationCli.voiceDelete(request.profile, request.irodoriUrl);
                this.voiceCreatedProfiles.delete(request.profile);
                this.voiceCreatedPaths.delete(request.profile);
            }
        } finally {
            for (const path of request.tempPaths) {
                if (!this.voiceTempPaths.has(path)) continue;
                const directory = dirname(path);
                if (resolve(dirname(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('akari-voice-')) continue;
                this.voiceTempPaths.delete(path);
                for (const [token, recording] of this.voiceRecordings) if (recording.path === path) this.voiceRecordings.delete(token);
                await fs.rm(directory, { recursive: true, force: true });
            }
        }
    }

    async probeImageRoutes(routes?: ImageRouteState['id'][]): Promise<ImageRouteState[]> { return this.stillGeneration.probeImageRoutes(routes); }
    async startGenerateStill(request: StartGenerateStillRequest): Promise<GenerateStillResult> {
        return this.stillGeneration.startGenerateStill(this.fsPath(request.projectRootUri), request);
    }
    async startGenerateStillBatch(request: Omit<StartGenerateStillRequest, 'route'> & { routes: ImageRouteState['id'][] }) {
        return this.stillGeneration.startGenerateStillBatch(this.fsPath(request.projectRootUri), request);
    }
    async readStillCandidates(request: TimelineRequest<GenerationProcessRequest & { includeThumbnails?: boolean }>) {
        return this.stillGeneration.readStillCandidates(this.fsPath(request.projectRootUri), request.itemId,
            request.includeThumbnails !== false, request.editUri);
    }
    async readStillPreferredRoutes(projectRootUri: string) {
        return this.stillGeneration.readStillPreferredRoutes(this.fsPath(projectRootUri));
    }
    async cancelGenerateStill(request: GenerationProcessRequest): Promise<void> {
        this.stillGeneration.cancelGenerateStill(request.itemId);
    }

    async listNarrationEngines(_projectRootUri: string, irodoriUrl?: string): Promise<NarrationEnginesResult> {
        return this.narrationCli.engines(irodoriUrl);
    }
    async listNarrationVoices(_projectRootUri: string, engine: string, irodoriUrl?: string): Promise<NarrationVoicesResult> {
        return this.narrationCli.voices(engine, irodoriUrl);
    }
    async startNarrationEngine(_projectRootUri: string, engine: string): Promise<{ status: string }> {
        return this.narrationCli.start(engine);
    }
    async narrationVerificationBackend(projectRootUri: string): Promise<NarrationVerificationBackend> {
        return this.narrationCli.verificationBackend(this.fsPath(projectRootUri));
    }
    async verifyNarration(request: VerifyNarrationRequest): Promise<VerifyNarrationResult> {
        if (!/^out\/narration\/n-\d{4}\.(wav|mp3)$/u.test(request.audio)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAudioPath'));
        return this.narrationCli.verify(request, this.fsPath(request.projectRootUri));
    }
    async generateNarration(request: TimelineRequest<GenerateNarrationRequest>): Promise<GenerateNarrationResult> {
        if (['gemini-tts', 'fal-qwen3'].includes(request.engine) && request.approved !== true) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        }
        const root = resolve(this.fsPath(request.projectRootUri));
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, request.editUri), 'utf8')) as {
            output?: { fps?: number }; sources?: Array<{ id: string; path: string }>;
            tracks?: Array<{ lane?: string; items?: Array<{ at?: number; source?: { src?: string } }> }>;
        };
        const fps = Number(edit.output?.fps) || 30;
        let originalPath: string | undefined;
        let originalText: string | undefined;
        let generatingMeta: GenerationMetaV1 | undefined;
        let succeeded = false;
        for (const item of (edit.tracks ?? []).filter(track => track.lane === 'audio').flatMap(track => track.items ?? [])) {
            if (Math.abs(Number(item.at) / fps - request.t) > 1 / fps / 2) continue;
            const sourcePath = edit.sources?.find(source => source.id === item.source?.src)?.path;
            if (!sourcePath || !/^assets\/generated\/frame-audio-[^/]+\.wav$/u.test(sourcePath)) continue;
            const candidate = join(root, `${sourcePath}.meta.json`);
            const text = await fs.readFile(candidate, 'utf8').catch(() => undefined);
            if (!text) continue;
            const meta = JSON.parse(text) as GenerationMetaV1;
            if (meta.kind !== 'audio' || meta.status !== 'planned') continue;
            originalPath = candidate;
            originalText = text;
            break;
        }
        if (originalPath && originalText) {
            const generating = markPlaceholderGenerating(JSON.parse(originalText) as GenerationMetaV1,
                request.engine, new Date().toISOString());
            generatingMeta = generating;
            await fs.writeFile(originalPath, `${JSON.stringify(generating, null, 2)}\n`);
        }
        try {
            const generated = await this.narrationCli.generate(request, root);
            if (originalText && generated.status === 'ok' && generated.path
                && Number(generated.duration_s) > 0
                && /^out\/narration\/n-\d{4}\.(?:wav|mp3)$/u.test(generated.path)) {
                const bytes = await fs.readFile(join(root, generated.path));
                const at = new Date().toISOString();
                const source = JSON.parse(originalText) as GenerationMetaV1;
                const done = {
                    ...source, status: 'done',
                    model: { ...(source.model as object), id: `${request.engine}:tts` },
                    inputs: { ...(source.inputs as object), prompt: request.script },
                    output: { ...(source.output as object), duration_s: generated.duration_s },
                    cost: { ...(source.cost as object),
                        estimate_usd: generated.estimate_usd ?? 0,
                        actual_usd: generated.cost_usd ?? null,
                        source: generated.cost_usd === undefined ? 'estimate' : 'provider' },
                    job: { ...generatingMeta?.job, provider: request.engine },
                    provenance: { ...(source.provenance as object), created_at: at,
                        tool: `akari narration generate --${request.engine}`,
                        key_source: typeof generated.provenance?.key_source === 'string'
                            ? generated.provenance.key_source : (source.provenance as { key_source?: unknown })?.key_source ?? null },
                    result: { path: generated.path, sha256: createHash('sha256').update(bytes).digest('hex'),
                        bytes: bytes.length, duration_s_actual: generated.duration_s },
                    history: [...(Array.isArray(generatingMeta?.history) ? generatingMeta.history : []),
                        { at, status: 'done', reason: null }]
                };
                await fs.writeFile(join(root, `${generated.path}.meta.json`), `${JSON.stringify(done, null, 2)}\n`);
                succeeded = true;
            }
            return generated;
        } finally {
            if (originalPath && originalText) {
                const restored = succeeded && generatingMeta
                    ? `${JSON.stringify(finishPlaceholderGenerating(JSON.parse(originalText) as GenerationMetaV1,
                        generatingMeta, new Date().toISOString()), null, 2)}\n` : originalText;
                await fs.writeFile(originalPath, restored);
            }
        }
    }
    async cancelNarration(projectRootUri: string): Promise<void> {
        await this.narrationCli.cancel(this.fsPath(projectRootUri));
    }
    protected async narrationFrame(root: string, itemId: string, editUri?: string): Promise<{ sidecarPath: string; meta: Record<string, any> }> {
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, editUri), 'utf8')) as {
            sources?: Array<{ id: string; path: string }>;
            tracks?: Array<{ lane?: string; items?: Array<{ id: string; source?: { src?: string } }> }>;
        };
        const item = edit.tracks?.filter(track => track.lane === 'audio').flatMap(track => track.items ?? [])
            .find(row => row.id === itemId);
        const source = edit.sources?.find(row => row.id === item?.source?.src);
        if (!source?.path || !/^assets\/generated\/[^/]+\.wav$/u.test(source.path)) throw new Error(t('annotationscommon.akariAnnotationsService.error.emptyAudioFrameNotFound'));
        const sidecarPath = join(root, `${source.path}.meta.json`);
        const meta = JSON.parse(await fs.readFile(sidecarPath, 'utf8')) as Record<string, any>;
        if (meta.kind !== 'audio' || !['planned', 'generating', 'done', 'failed'].includes(meta.status)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.emptyAudioFrameNotFound'));
        }
        return { sidecarPath, meta };
    }
    async readPreferredNarrationRoutes(projectRootUri: string): Promise<PreferredNarrationRoutes> {
        const root = resolve(this.fsPath(projectRootUri));
        const selected = await readPreferredModelIds(root, 'voice');
        const catalog = JSON.parse(await fs.readFile(await this.findGenerationAsset('packages/schemas/ai-models.json'), 'utf8')) as {
            models: Array<{ id: string; kind: string; ref?: string }>;
        };
        const toEngine = (id?: string): string | undefined => {
            const row = catalog.models.find(model => model.kind === 'voice' && model.id === id);
            const ref = row?.ref ?? id;
            return ref === 'voicevox' || ref === 'irodori' ? ref : ref?.startsWith('tts:') ? ref.slice(4) : undefined;
        };
        return { defaultEngineId: toEngine(selected.projectDefault) ?? toEngine(selected.appDefault),
            favorites: selected.favorites.map(toEngine).filter((id): id is string => !!id) };
    }
    async startNarrationBatch(request: TimelineRequest<NarrationBatchRequest>): Promise<NarrationCandidateBatch> {
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(request.itemId) || !request.script.trim()
            || !Array.isArray(request.routes) || !request.routes.length) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidNarrationInput'));
        const routes = request.routes.map(row => row.engine);
        if (new Set(routes).size !== routes.length || request.routes.some(row => !/^[a-z][a-z0-9-]*$/u.test(row.engine)
            || !row.voice)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidEngineVoiceSelection'));
        const engines = (await this.narrationCli.engines()).engines;
        if (request.routes.some(row => !engines.some(engine => engine.id === row.engine
            && (engine.availability.state === 'available' || engine.id === 'voicevox' && engine.availability.state === 'needs')))) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.selectionIncludesUnavailableEngine'));
        }
        if (request.routes.some(row => engines.find(engine => engine.id === row.engine)?.place === 'cloud')
            && request.approved !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        const frame = await this.narrationFrame(root, request.itemId, request.editUri);
        const existing = [...await readCandidateMeta(root, request.itemId, '.wav'),
            ...await readCandidateMeta(root, request.itemId, '.mp3')];
        return this.narrationCandidates.batch(`${root}:${request.itemId}`, routes,
            async () => ({ sidecarPath: frame.sidecarPath, original: frame.meta,
                previousCandidates: existing.filter(row => row.meta.status === 'done').length }),
            async engineId => this.narrationCandidates.runRoute(`${root}:${request.itemId}`, engineId, async () => {
                const selected = request.routes.find(row => row.engine === engineId)!;
                const extension = ['voicevox', 'irodori', 'chatterbox', 'gemini-3.8-flash-tts'].includes(engineId) ? 'wav' : 'mp3';
                const relativePath = `assets/generated/candidates/${request.itemId}/${engineId}-${Date.now()}${Math.floor(Math.random() * 1000)}.${extension}`;
                const started = Date.now();
                try {
                    const generated = await this.narrationCli.generate({ projectRootUri: request.projectRootUri,
                        engine: engineId, voice: selected.voice, profile: selected.profile, style: selected.style,
                        irodoriUrl: selected.irodoriUrl, script: request.script, reading: request.reading || request.script,
                        t: request.t, approved: request.approved, editUri: request.editUri }, root, relativePath);
                    if (this.narrationCandidates.isCancelled(`${root}:${request.itemId}`)) throw new Error(t('annotationscommon.akariAnnotationsService.error.cancelled'));
                    if (generated.status !== 'ok' || generated.path !== relativePath || !Number(generated.duration_s)) {
                        throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotGenerateAudio'));
                    }
                    const bytes = await fs.readFile(join(root, relativePath));
                    const elapsedSeconds = (Date.now() - started) / 1000;
                    const meta = { ...frame.meta, kind: 'audio', status: 'done', candidate_of: request.itemId,
                        route: engineId, voice: selected.voice, model: { id: `${engineId}:tts`, as_of: new Date().toISOString().slice(0, 10) },
                        inputs: { ...frame.meta.inputs, prompt: request.script },
                        output: { ...frame.meta.output, duration_s: generated.duration_s },
                        cost: { ...frame.meta.cost, estimate_usd: generated.estimate_usd ?? generated.cost_usd ?? 0,
                            actual_usd: generated.cost_usd ?? null, source: generated.cost_usd === undefined ? 'estimate' : 'provider' },
                        job: { provider: engineId, started_at: new Date(started).toISOString(), elapsed_s: elapsedSeconds },
                        result: { path: relativePath, bytes: bytes.length,
                            sha256: createHash('sha256').update(bytes).digest('hex'), duration_s_actual: generated.duration_s } };
                    await fs.writeFile(join(root, `${relativePath}.meta.json`), `${JSON.stringify(meta, null, 2)}\n`, { flag: 'wx' });
                    return { ok: true, voice: selected.voice, status: 'done' as const, relativePath,
                        durationSeconds: generated.duration_s, elapsedSeconds, costUsd: generated.cost_usd ?? 0 };
                } catch (error) {
                    await fs.rm(join(root, relativePath), { force: true }).catch(() => undefined);
                    return { ok: false, voice: selected.voice, status: 'failed' as const,
                        elapsedSeconds: (Date.now() - started) / 1000,
                        reason: error instanceof Error ? error.message : String(error) };
                }
            }));
    }
    async readNarrationCandidates(request: { projectRootUri: string; itemId: string }): Promise<NarrationCandidateBatch> {
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const key = `${root}:${request.itemId}`;
        const live = this.narrationCandidates.state(key);
        const rows = [...await readCandidateMeta(root, request.itemId, '.wav'),
            ...await readCandidateMeta(root, request.itemId, '.mp3')]
            .sort((a, b) => String(a.meta.job?.started_at ?? '').localeCompare(String(b.meta.job?.started_at ?? ''))
                || String(a.meta.route).localeCompare(String(b.meta.route)));
        const candidates: NarrationCandidate[] = rows.map(row => ({ route: row.meta.route, voice: row.meta.voice ?? '',
            ok: row.meta.status === 'done', status: row.meta.status, relativePath: row.relativePath,
            durationSeconds: row.meta.result?.duration_s_actual, elapsedSeconds: row.meta.job?.elapsed_s,
            costUsd: row.meta.cost?.actual_usd ?? row.meta.cost?.estimate_usd }));
        const frame = await this.narrationFrame(root, request.itemId).catch(() => undefined);
        const job = frame?.meta.job;
        const failed = (job?.failed ?? []).map((row: { route: string; reason: string }) => ({
            route: row.route, voice: '', ok: false, status: 'failed' as const, reason: row.reason
        }));
        return { routes: live?.routes ?? job?.routes ?? candidates.map(row => row.route),
            completed: live?.completed ?? job?.completed ?? candidates.length + failed.length,
            candidates: [...candidates, ...failed], results: [...candidates, ...failed], running: !!live?.running };
    }
    async cancelNarrationBatch(request: { projectRootUri: string; itemId: string }): Promise<void> {
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const key = `${root}:${request.itemId}`;
        this.narrationCandidates.cancel(key);
        const running = this.narrationCandidates.state(key);
        if (!running) return;
        await this.narrationCli.cancel(root, running.routes);
    }
    async adoptNarrationCandidate(request: { projectRootUri: string; editUri?: string; itemId: string; relativePath: string }):
        Promise<{ path: string; durationSeconds: number }> {
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const candidate = [...await readCandidateMeta(root, request.itemId, '.wav'),
            ...await readCandidateMeta(root, request.itemId, '.mp3')].find(row => row.relativePath === request.relativePath);
        if (!candidate || candidate.meta.status !== 'done' || !(candidate.meta.result?.duration_s_actual > 0)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.noCandidateCanBeUsed'));
        }
        const extension = extname(candidate.relativePath);
        const directory = join(root, 'out', 'narration');
        await fs.mkdir(directory, { recursive: true });
        const names = await fs.readdir(directory);
        let number = names.reduce((max, name) => Math.max(max, Number(/^n-(\d{4})\.(?:wav|mp3)$/u.exec(name)?.[1] ?? 0)), 0);
        const editPath = timelineEditPath(root, request.editUri);
        try {
            const edit = JSON.parse(await fs.readFile(editPath, 'utf8')) as {
                audio?: { narration?: Array<{ id?: string }> };
                tracks?: Array<{ items?: Array<{ id?: string }> }>;
            };
            const ids = [...(edit.audio?.narration ?? []).map(row => row.id),
                ...(edit.tracks ?? []).flatMap(track => (track.items ?? []).map(row => row.id))];
            for (const id of ids) if (id && /^n-\d{4}$/u.test(id)) number = Math.max(number, Number(id.slice(2)));
        } catch { /* edit.json がまだ無い場合は既存ファイルから採番する。 */ }
        for (;;) {
            if (++number > 9999) throw new Error(t('annotationscommon.akariAnnotationsService.error.narrationIdLimitHasBeenReached'));
            const path = `out/narration/n-${String(number).padStart(4, '0')}${extension}`;
            try {
                await fs.copyFile(candidate.absolutePath, join(root, path), 1);
                const frame = await this.narrationFrame(root, request.itemId);
                const staging = `${frame.sidecarPath}.adopt-${randomUUID()}`;
                await fs.writeFile(staging, `${JSON.stringify({ ...frame.meta, status: 'done',
                    job: { ...frame.meta.job, provider: 'compare', completed: frame.meta.job?.completed } }, null, 2)}\n`);
                await fs.rename(staging, frame.sidecarPath);
                return { path, durationSeconds: candidate.meta.result.duration_s_actual };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
                throw error;
            }
        }
    }
    async applyNarration(request: TimelineRequest<ApplyNarrationRequest>): Promise<{ id: string }> {
        const { projectRootUri, editUri, ...item } = request;
        const result = await this.applyNarrations({ projectRootUri, editUri, items: [item] });
        return { id: result.ids[0] };
    }
    async applyNarrations(request: TimelineRequest<ApplyNarrationsRequest>): Promise<{ ids: string[] }> {
        if (!Array.isArray(request.items) || request.items.length === 0) throw new Error(t('annotationscommon.akariAnnotationsService.error.noAudioProvidedPlace'));
        const root = resolve(this.fsPath(request.projectRootUri));
        for (const item of request.items) {
            if (!/^out\/narration\/n-\d{4}\.(wav|mp3)$/u.test(item.path)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAudioPath'));
            if (!Number.isFinite(item.t) || item.t < 0) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidPlacementTime'));
            const audioPath = resolve(root, item.path);
            if (!audioPath.startsWith(join(root, 'out', 'narration') + sep)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAudioPath'));
            if (!(await fs.stat(audioPath).then(stat => stat.isFile()).catch(() => false))) throw new Error(t('annotationscommon.akariAnnotationsService.error.audioFileNotFound'));
        }
        const editPath = timelineEditPath(root, request.editUri);
        const edit = JSON.parse(await fs.readFile(editPath, 'utf8')) as Record<string, unknown>;
        const audio = edit.audio && typeof edit.audio === 'object' && !Array.isArray(edit.audio)
            ? edit.audio as Record<string, unknown> : {};
        const narration = Array.isArray(audio.narration) ? audio.narration as Array<Record<string, unknown>> : [];
        const replaceIds = new Set(request.replaceIds ?? []);
        if ([...replaceIds].some(id => !narration.some(item => item.id === id))) throw new Error(t('annotationscommon.akariAnnotationsService.error.audioReplaceNotFound'));
        const retained = narration.filter(item => !replaceIds.has(String(item.id)));
        const ids = request.items.map(item => item.id ?? item.path.match(/(n-\d{4})\.(?:wav|mp3)$/u)?.[1] ?? '');
        if (ids.some(id => !/^n-\d{4}$/u.test(id)) || new Set(ids).size !== ids.length
            || ids.some(id => retained.some(item => item.id === id))) throw new Error(t('annotationscommon.akariAnnotationsService.error.narrationIdInvalidDuplicated'));
        const entries = request.items.map((item, index) => ({ id: ids[index], path: item.path, t: item.t, gain_db: 0,
            script: item.script, reading: item.reading, provenance: item.provenance ?? {},
            ...(item.captionRef ? { caption_ref: item.captionRef } : {}) }));
        audio.narration = [...retained, ...entries];
        edit.audio = audio;
        // v2 の明示 tracks[] に音声トラックが無いと、v1 互換 narration は内部表現へ
        // 投影されてもタイムラインの帯に対応する layout が無い。空トラックを 1 本補う。
        if (edit.version === 2 && Array.isArray(edit.tracks)
            && !(edit.tracks as Array<Record<string, unknown>>).some(track => track.lane === 'audio')) {
            const tracks = edit.tracks as Array<Record<string, unknown>>;
            let id = 'a-narration'; let suffix = 2;
            while (tracks.some(track => track.id === id)) id = `a-narration-${suffix++}`;
            tracks.push({ id, lane: 'audio', name: 'ナレーション', items: [] });
        }
        await this.writeProjectFileGuarded(editPath, `${JSON.stringify(edit, null, 2)}\n`);
        return { ids };
    }
    protected client: AkariAnnotationsClient | undefined;
    protected readonly generationCli: CandidateInputsCliManager = new CandidateInputsCliManager();
    protected readonly videoCandidates = new GenerationCandidates<VideoCandidate>();
    protected readonly sourceShaCache = new Map<string, string>();

    protected async hashSourceFile(absolutePath: string): Promise<string> {
        const hash = createHash('sha256');
        const stream = createReadStream(absolutePath);
        for await (const chunk of stream as unknown as AsyncIterable<Buffer>) hash.update(chunk);
        return hash.digest('hex');
    }

    protected async sourceSha256(absolutePath: string): Promise<string | null> {
        try {
            const sourceStat = await fs.lstat(absolutePath);
            if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) return null;
            const canonicalPath = await fs.realpath(absolutePath);
            const key = `${canonicalPath}\0${sourceStat.size}\0${sourceStat.mtimeMs}`;
            const cached = this.sourceShaCache.get(key);
            if (cached !== undefined) {
                this.sourceShaCache.delete(key);
                this.sourceShaCache.set(key, cached);
                return cached;
            }
            const sha256 = await this.hashSourceFile(canonicalPath);
            this.sourceShaCache.set(key, sha256);
            if (this.sourceShaCache.size > 512) {
                const oldest = this.sourceShaCache.keys().next().value as string | undefined;
                if (oldest !== undefined) this.sourceShaCache.delete(oldest);
            }
            return sha256;
        } catch {
            return null;
        }
    }

    setClient(client: AkariAnnotationsClient | undefined): void {
        this.client = client;
    }

    async planEditMigration(request: EditMigrationRequest): Promise<EditMigrationPlanResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const projectRoot = this.fsPath(request.projectRootUri);
        const text = await fs.readFile(editPath, 'utf8');
        return planMigration(projectRoot, editPath, text);
    }

    async applyEditMigration(proposal: EditMigrationProposal): Promise<void> {
        this.client?.onWillWrite(URI.fromFilePath(proposal.filePath).toString());
        await applyMigration(proposal);
        this.notifyDidWrite(proposal.filePath, proposal.nextText);
    }

    async revertEditMigration(proposal: EditMigrationProposal): Promise<void> {
        this.client?.onWillWrite(URI.fromFilePath(proposal.filePath).toString());
        await revertMigration(proposal);
        this.notifyDidWrite(proposal.filePath, proposal.previousText);
    }

    async getClipThumbnail(request: GetClipThumbnailRequest): Promise<GetClipThumbnailResult> {
        if (!request?.projectRootUri || !request?.videoUri) {
            return { status: 'unavailable', reason: 'source-missing' };
        }
        const mediaPath = await this.resolveMediaUri(request.projectRootUri, request.videoUri).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        if (!mediaPath) return { status: 'unavailable', reason: 'source-missing' };
        return mediaCache.getClipThumbnail(
            this.fsPath(request.projectRootUri), mediaPath, request.atSeconds
        );
    }

    protected async resolveMediaUri(projectRootUri: string, mediaUri: string): Promise<string> {
        const root = resolve(this.fsPath(projectRootUri));
        const requested = this.fsPath(mediaUri);
        const declared = relative(root, requested).split(sep).join('/');
        if (declared && declared !== '..' && !declared.startsWith('../') && !isAbsolute(declared)) {
            return resolveProjectMediaFile(root, declared);
        }
        // The browser may already have replaced the declared path with its library URI.
        // Other external URIs retain the read-only RPC behavior that preceded this resolver.
        return await referencedLibraryMediaFile(root, requested) ?? requested;
    }

    async readTranscriptSummary(request: ReadTranscriptSummaryRequest): Promise<TranscriptSummary> {
        const none: TranscriptSummary = { state: 'none', segments: [], total: 0 };
        try {
            const rel = request?.relativePath?.replace(/\\/gu, '/');
            if (!request?.projectRootUri || !rel || isAbsolute(rel) || /^[a-z][a-z\d+.-]*:/iu.test(rel)
                || rel.split('/').some(part => !part || part === '..' || part === '.')) return none;
            const root = resolve(this.fsPath(request.projectRootUri));
            const sidecar = resolve(root, '.akari', 'sidecars', `${rel}.analysis`, 'analysis.json');
            const boundary = join(root, '.akari', 'sidecars') + sep;
            if (!sidecar.startsWith(boundary)) return none;
            const analysis = JSON.parse(await fs.readFile(sidecar, 'utf8')) as { transcript?: unknown };
            if (!Array.isArray(analysis?.transcript) || analysis.transcript.length === 0) return none;
            const segments = analysis.transcript.slice(0, 5).filter((part: unknown): part is {
                start: number; end: number; text: string
            } => !!part && typeof part === 'object' && typeof (part as { start?: unknown }).start === 'number'
                && typeof (part as { end?: unknown }).end === 'number'
                && typeof (part as { text?: unknown }).text === 'string')
                .map(({ start, end, text }) => ({ start, end, text }));
            return { state: 'done', segments, total: analysis.transcript.length };
        } catch { return none; }
    }

    async readGenerationProvenance(request: ReadGenerationProvenanceRequest): Promise<ReadGenerationProvenanceResult> {
        const declared = request?.sourcePath;
        if (!request?.projectRootUri || typeof declared !== 'string' || !declared
            || isAbsolute(declared) || /^[a-z]:/iu.test(declared) || declared.includes('\\')
            || declared.split('/').some(part => !part || part === '.' || part === '..')) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.useProjectRelativeAssetPath'));
        }
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const inside = (target: string): boolean => {
            const path = relative(root, target);
            return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
        };
        const sourcePath = join(root, declared);
        const source = await fs.realpath(sourcePath).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        if (!source) return {};
        if (!inside(source)) throw new Error(t('annotationscommon.akariAnnotationsService.error.assetPathPointsOutsideProject'));
        if (!(await fs.stat(source)).isFile()) return {};
        const sidecarPath = await fs.realpath(`${sourcePath}.meta.json`).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        if (sidecarPath) {
            if (!inside(sidecarPath)) throw new Error(t('annotationscommon.akariAnnotationsService.error.metadataPathPointsOutsideProject'));
            const meta = JSON.parse(await fs.readFile(sidecarPath, 'utf8')) as GenerationSidecarMeta;
            return { meta };
        }
        if (!/^out\/narration\/n-\d{4}\.(?:wav|mp3)$/u.test(declared)) return {};
        const sha256 = await this.sourceSha256(source);
        if (!sha256) return {};
        const directory = join(root, 'assets', 'generated', 'candidates');
        const canonical = await fs.realpath(directory).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        if (!canonical) return {};
        if (!inside(canonical)) throw new Error(t('annotationscommon.akariAnnotationsService.error.candidatePointsOutsideProject'));
        const matches: Array<{ path: string; meta: GenerationSidecarMeta }> = [];
        for (const folder of await fs.readdir(canonical, { withFileTypes: true })) {
            if (!folder.isDirectory()) continue;
            const candidateFolder = await fs.realpath(join(canonical, folder.name));
            if (!inside(candidateFolder)) throw new Error(t('annotationscommon.akariAnnotationsService.error.candidatePointsOutsideProject'));
            for (const entry of await fs.readdir(candidateFolder, { withFileTypes: true })) {
                if (!entry.isFile() || !/\.(?:wav|mp3)\.meta\.json$/u.test(entry.name)) continue;
                const path = await fs.realpath(join(candidateFolder, entry.name));
                if (!inside(path)) throw new Error(t('annotationscommon.akariAnnotationsService.error.candidateMetadataPointsOutsideProject'));
                try {
                    const meta = JSON.parse(await fs.readFile(path, 'utf8')) as GenerationSidecarMeta;
                    if (meta.kind === 'audio' && meta.status === 'done' && meta.result?.sha256 === sha256
                        && typeof meta.candidate_of === 'string') matches.push({ path, meta });
                } catch { /* A malformed candidate cannot establish provenance. */ }
            }
        }
        matches.sort((a, b) => String(b.meta.job?.started_at ?? '').localeCompare(String(a.meta.job?.started_at ?? ''))
            || a.path.localeCompare(b.path));
        return matches[0] ? { meta: matches[0].meta } : {};
    }

    async readGenerationSidecars(request: TimelineRequest<ReadGenerationSidecarsRequest>): Promise<ReadGenerationSidecarsResult> {
        if (!request?.projectRootUri || !Array.isArray(request.sourcePaths)) return { entries: [] };
        const root = resolve(this.fsPath(request.projectRootUri));
        const candidates = new Map<string, { sidecarPath: string; sourceAbsolutePath: string }>();
        for (const sourcePath of request.sourcePaths) {
            if (typeof sourcePath !== 'string' || !sourcePath.trim()) continue;
            const sourceFsPath = /^[a-z][a-z\d+.-]*:/iu.test(sourcePath) && !/^[a-z]:[\\/]/iu.test(sourcePath)
                ? this.fsPath(sourcePath) : sourcePath;
            const absolute = isAbsolute(sourceFsPath) ? resolve(sourceFsPath) : resolve(root, sourceFsPath);
            candidates.set(sourcePath, { sidecarPath: `${absolute}.meta.json`, sourceAbsolutePath: absolute });
        }
        const generatedRoot = join(root, 'assets', 'generated');
        const visit = async (directory: string): Promise<void> => {
            let entries: import('fs').Dirent[];
            try {
                entries = await fs.readdir(directory, { withFileTypes: true });
            } catch {
                return;
            }
            await Promise.all(entries.map(async entry => {
                const path = join(directory, entry.name);
                if (entry.isDirectory()) return visit(path);
                if (!entry.isFile() || !entry.name.endsWith('.meta.json')) return;
                const sourcePath = relative(root, path.slice(0, -'.meta.json'.length)).split(sep).join('/');
                if (!candidates.has(sourcePath)) {
                    candidates.set(sourcePath, {
                        sidecarPath: path,
                        sourceAbsolutePath: path.slice(0, -'.meta.json'.length)
                    });
                }
            }));
        };
        await visit(generatedRoot);
        const canonicalRoot = await fs.realpath(root).catch(() => root);
        const activeCandidates = new Map<string, string>();
        const editPath = timelineEditPath(root, request.editUri);
        try {
            const edit = JSON.parse(await fs.readFile(editPath, 'utf8'));
            const paths = new Map((edit.sources ?? []).map((source: any) => [source.id, source.path]));
            for (const item of (edit.tracks ?? []).flatMap((track: any) => track.items ?? [])) {
                const path = paths.get(item.source?.src);
                if (typeof path === 'string' && /^assets\/generated\/(?:candidates\/[^/]+\/)?[^/]+\.mp4$/u.test(path)) {
                    activeCandidates.set(path, item.id);
                }
            }
        } catch { /* A missing edit has no active candidate. */ }
        const loaded = await Promise.all([...candidates].map(async ([sourcePath, candidate]) => {
            try {
                const declared = relative(root, candidate.sourceAbsolutePath).split(sep).join('/');
                const projectSource = !!declared && declared !== '..' && !declared.startsWith('../') && !isAbsolute(declared);
                const sidecar = await fs.realpath(candidate.sidecarPath);
                const sidecarRelative = relative(canonicalRoot, sidecar);
                if (projectSource && (sidecarRelative === '..' || sidecarRelative.startsWith(`..${sep}`)
                    || isAbsolute(sidecarRelative))) return undefined;
                const parsed = JSON.parse(await fs.readFile(candidate.sidecarPath, 'utf8')) as unknown;
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
                const meta = parsed as GenerationSidecarMeta;
                const expected = bindingShaFor(meta as GenerationMetaV1);
                let binding: GenerationBindingView | null = null;
                if (expected) {
                    const firstFramePath = expected.source === 'placeholder'
                        ? meta.placeholder?.path : meta.inputs?.first_frame?.path;
                    const bindsFirstFramePath = expected.source !== 'result'
                        && typeof firstFramePath === 'string' && !!firstFramePath.trim();
                    let actual: string | null;
                    if (bindsFirstFramePath) {
                        actual = null;
                        try {
                            actual = await this.sourceSha256(await resolveProjectMediaFile(root, firstFramePath));
                        } catch {
                            actual = null;
                        }
                    } else {
                        actual = null;
                        try {
                            actual = await this.sourceSha256(projectSource
                                ? await resolveProjectMediaFile(root, declared) : candidate.sourceAbsolutePath);
                        } catch { /* Missing source keeps the sidecar with a null binding. */ }
                    }
                    binding = {
                        expected: expected.sha256,
                        actual,
                        matches: actual === expected.sha256,
                        source: expected.source
                    };
                }
                const itemId = activeCandidates.get(sourcePath);
                let displayMeta = meta;
                if (itemId && meta.kind === 'video' && (!meta.candidate_of || meta.candidate_of === itemId)) {
                    const progressPath = generationDraftPath(root, itemId).replace(/\.inputs\.json$/u, '.compare.meta.json');
                    const actual = await fs.realpath(progressPath).catch(() => undefined);
                    const rel = actual && relative(canonicalRoot, actual);
                    const progress = actual && rel !== '..' && !rel?.startsWith(`..${sep}`) && !isAbsolute(rel!)
                        ? await fs.readFile(actual, 'utf8').then(JSON.parse).catch(() => undefined) : undefined;
                    if (progress?.job?.provider === 'compare') {
                        displayMeta = { ...meta, status: progress.status, job: progress.job };
                    }
                }
                return { sourcePath, meta: displayMeta, binding };
            } catch {
                return undefined;
            }
        }));
        return {
            entries: loaded.filter((entry): entry is {
                sourcePath: string; meta: GenerationSidecarMeta; binding: GenerationBindingView | null
            } => !!entry)
        };
    }

    async extractSourceFrame(request: import('../common/akari-annotations-protocol').ExtractSourceFrameRequest): Promise<
        import('../common/akari-annotations-protocol').ExtractSourceFrameResult
    > {
        if (!request?.projectRootUri || !['first', 'last'].includes(request.which)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidFrameEdgeExtraction'));
        return mediaCache.extractSourceFrame(this.fsPath(request.projectRootUri), request.sourcePath, request.atSeconds);
    }

    async readGenerationCatalog(): Promise<ReadGenerationCatalogResult> {
        const path = await this.findGenerationAsset('packages/schemas/gen-models.json');
        const parsed = JSON.parse(await fs.readFile(path, 'utf8')) as ReadGenerationCatalogResult;
        if (!Array.isArray(parsed.models)) throw new Error(t('annotationscommon.akariAnnotationsService.error.generationModelCatalogHasNoModelsArray'));
        let stillPath: string;
        try {
            stillPath = await this.findGenerationAsset('packages/schemas/ai-models.json');
        } catch (error) {
            console.warn('[akari-annotations] ai-models.json was not found:', error);
            return { models: parsed.models, stillEstimateError: t('annotationscommon.akariAnnotationsService.error.estimateUnavailablePriceListMissing') };
        }
        let stillModels: { models?: Array<{
                id: string; price?: { unit?: string; by_quality_1024?: { low: number; medium: number; high: number }; as_of?: string }
            }> };
        try {
            stillModels = JSON.parse(await fs.readFile(stillPath, 'utf8'));
        } catch (error) {
            console.warn('[akari-annotations] ai-models.json could not be parsed:', error);
            return { models: parsed.models, stillEstimateError: t('annotationscommon.akariAnnotationsService.error.estimateUnavailableCouldNotReadPriceList') };
        }
        const price = Array.isArray(stillModels?.models)
            ? stillModels.models.find(row => row?.id === 'fal:gpt-image-2.5-flare')?.price : undefined;
        const prices = price?.by_quality_1024;
        if (price?.unit === 'usd_per_image' && typeof price.as_of === 'string' && price.as_of
            && prices && (['low', 'medium', 'high'] as const).every(key =>
                typeof prices[key] === 'number' && Number.isFinite(prices[key]) && prices[key] >= 0)) {
            return { models: parsed.models, stillEstimate: { prices, asOf: price.as_of } };
        }
        console.warn('[akari-annotations] ai-models.json has no valid fal still price');
        return { models: parsed.models, stillEstimateError: t('annotationscommon.akariAnnotationsService.error.estimateUnavailableInvalidPriceFormat') };
    }

    async readGenerationDefaults(request: { projectRootUri: string }): Promise<ReadGenerationDefaultsResult> {
        if (!request?.projectRootUri) throw new Error(t('annotationscommon.akariAnnotationsService.error.projectrooturiRequired'));
        const modulePath = await this.findGenerationAsset('skills/setup-connections/bin/resolve-connections.mjs');
        const importEsm = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>;
        const resolver = await importEsm<{
            resolveConnections(options: { projectRoot: string; env: NodeJS.ProcessEnv }): Promise<{
                effective?: { defaults?: { generate?: { video?: string | null } } };
            }>;
        }>(pathToFileURL(modulePath).toString());
        const resolved = await resolver.resolveConnections({
            projectRoot: this.fsPath(request.projectRootUri), env: process.env
        });
        return { video: resolved.effective?.defaults?.generate?.video || 'fal:h3-i2v' };
    }

    async createEmptyGenerationFrame(request: { projectRootUri: string; editUri?: string; durationSeconds: number; aspect?: import('../common/akari-annotations-protocol').StillAspect }): Promise<{
        relativePath: string; sha256: string; width: number; height: number; renderer: string;
    }> {
        if (!request?.projectRootUri || !Number.isFinite(request.durationSeconds) || request.durationSeconds < 0.5) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.projectrooturiDurationLeast05SecondsRequired'));
        }
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, request.editUri), 'utf8'));
        if (edit.version !== 2) throw new Error(t('annotationscommon.akariAnnotationsService.error.convertV2BeforeEditing'));
        const canvas = edit.output ?? {};
        const { width, height } = request.aspect ? frameDimensions(request.aspect, canvas) : canvas;
        if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 16384)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidCanvasDimensionsEditJson'));
        }
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const load = async (file: string): Promise<any> => importEsm(pathToFileURL(
            await this.findGenerationAsset(`packages/generate/src/cli/${file}.mjs`)).toString());
        const [cards, metas, validator] = await Promise.all([load('text-card'), load('meta-still'), load('meta-validate')]);
        const directory = join(root, 'assets', 'generated');
        await fs.mkdir(directory, { recursive: true });
        const rel = relative(root, await fs.realpath(directory));
        if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.chooseDestinationInsideProject'));
        }
        // Render in an isolated staging directory; expose the PNG only after its validated sidecar exists.
        const staging = await fs.mkdtemp(join(directory, '.frame-'));
        const id = `frame-${Date.now()}-${basename(staging).slice(7)}`;
        const relativePath = `assets/generated/${id}.png`;
        const target = join(root, relativePath);
        let publishedMeta = false;
        try {
            const card = await cards.renderTextCard({ id, name: '空の枠', prompt: '',
                outPath: join(staging, 'card.png'), width, height,
                ...(request.aspect ? { loadPuppeteer: async () => null } : {}) });
            const image = await metas.inspectPng(card.path);
            if (image.width !== width || image.height !== height) throw new Error(t('annotationscommon.akariAnnotationsService.error.textCardDimensionsDoNotMatch'));
            const meta = metas.plannedStillMeta({ prompt: '', duration_s: request.durationSeconds,
                at: new Date().toISOString(), asOf: await metas.readCodexModelAsOf(), width, height });
            if (request.aspect) meta.output.aspect = request.aspect;
            meta.provenance.tool = `akari generate still --placeholder (${card.renderer})`;
            const checked = validator.validateGenerationMeta(meta);
            if (!checked.ok) throw new Error(checked.errors.join('\n'));
            await fs.writeFile(join(staging, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
            await fs.rename(join(staging, 'meta.json'), `${target}.meta.json`);
            publishedMeta = true;
            await fs.rename(card.path, target);
            return { relativePath, sha256: image.sha256, width, height, renderer: card.renderer };
        } catch (error) {
            if (publishedMeta) await fs.rm(`${target}.meta.json`, { force: true });
            throw error;
        } finally {
            await fs.rm(staging, { recursive: true, force: true });
        }
    }

    async setEmptyFrameAspect(request: { projectRootUri: string; editUri?: string; itemId: string; aspect: import('../common/akari-annotations-protocol').StillAspect }): Promise<{
        relativePath: string; width: number; height: number;
        transform?: { x?: number; y?: number; scale?: number; [key: string]: unknown };
    }> {
        if (!request?.projectRootUri || !request.itemId || !['16:9', '9:16', '1:1', '4:3', '3:4', '4:5', '3:2', '21:9'].includes(request.aspect)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.chooseFrameAspectRatio'));
        }
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, request.editUri), 'utf8'));
        if (edit.version !== 2) throw new Error(t('annotationscommon.akariAnnotationsService.error.convertV2BeforeEditing'));
        const item = edit.tracks?.flatMap((track: any) => track.items ?? []).find((row: any) => row.id === request.itemId);
        const sourceId = item?.source?.kind === 'media' ? item.source.src : undefined;
        const source = edit.sources?.find((row: any) => row.id === sourceId);
        if (!source?.path || !/^assets\/generated\/[^/]+\.png$/u.test(source.path)) throw new Error(t('annotationscommon.akariAnnotationsService.error.emptyFrameNotFound'));
        const meta = JSON.parse(await fs.readFile(join(root, `${source.path}.meta.json`), 'utf8'));
        if (meta.status !== 'planned') throw new Error(t('annotationscommon.akariAnnotationsService.error.generatedStillImageCannotBeChanged'));
        const previousSize = frameSizeFromResolution(meta.output?.resolution)
            ?? frameSizeFromPng(await fs.readFile(join(root, source.path)));
        if (!previousSize) throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotReadTextCardDimensions'));
        const canvas = edit.output;
        const image = await this.createEmptyGenerationFrame({ projectRootUri: request.projectRootUri, editUri: request.editUri,
            durationSeconds: item.duration / canvas.fps, aspect: request.aspect });
        if (meta.next || meta.inputs?.prompt) {
            const sidecar = join(root, `${image.relativePath}.meta.json`);
            const nextMeta = JSON.parse(await fs.readFile(sidecar, 'utf8'));
            if (meta.next) nextMeta.next = meta.next;
            if (meta.inputs?.prompt) nextMeta.inputs.prompt = meta.inputs.prompt;
            await fs.writeFile(sidecar, JSON.stringify(nextMeta, null, 2) + '\n');
        }
        return { relativePath: image.relativePath, width: image.width, height: image.height,
            transform: frameAspectTransform(previousSize, image, item.transform) };
    }

    async createEmptyAudioFrame(request: { projectRootUri: string; editUri?: string; durationSeconds: number }): Promise<{
        relativePath: string; sha256: string; durationSeconds: number;
    }> {
        if (!request?.projectRootUri || !Number.isFinite(request.durationSeconds) || request.durationSeconds < 0.5) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.projectrooturiDurationLeast05SecondsRequired'));
        }
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, request.editUri), 'utf8'));
        if (edit.version !== 2) throw new Error(t('annotationscommon.akariAnnotationsService.error.convertV2BeforeEditing'));
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const load = async (file: string): Promise<any> => importEsm(pathToFileURL(
            await this.findGenerationAsset(file)).toString());
        const [metas, validator, mediaBin] = await Promise.all([
            load('packages/generate/src/cli/meta-still.mjs'),
            load('packages/generate/src/cli/meta-validate.mjs'),
            load('packages/media-bin/src/index.mjs')
        ]);
        const ffmpeg = mediaBin.resolveFfmpeg({ env: process.env });
        const directory = join(root, 'assets', 'generated');
        await fs.mkdir(directory, { recursive: true });
        const rel = relative(root, await fs.realpath(directory));
        if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.chooseDestinationInsideProject'));
        }
        const staging = await fs.mkdtemp(join(directory, '.frame-audio-'));
        const id = `frame-audio-${Date.now()}-${basename(staging).slice(13)}`;
        const relativePath = `assets/generated/${id}.wav`;
        const target = join(root, relativePath);
        let publishedMeta = false;
        try {
            const stagedWav = join(staging, 'silence.wav');
            await execFileAsync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i',
                'anullsrc=channel_layout=stereo:sample_rate=48000', '-t', String(request.durationSeconds),
                '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-y', stagedWav], { timeout: 30000 });
            const contents = await fs.readFile(stagedWav);
            if (contents.length <= 44 || contents.toString('ascii', 0, 4) !== 'RIFF'
                || contents.toString('ascii', 8, 12) !== 'WAVE') throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotCreateSilentWavFile'));
            const sha256 = createHash('sha256').update(contents).digest('hex');
            const at = new Date().toISOString();
            const meta = metas.plannedStillMeta({ prompt: '', duration_s: request.durationSeconds,
                at, asOf: at.slice(0, 10) });
            meta.kind = 'audio';
            meta.model = { id: 'akari:empty-audio', as_of: at.slice(0, 10) };
            meta.output.resolution = null;
            meta.cost = { estimate_usd: 0, actual_usd: null, unit: 'usd_per_audio', source: 'estimate' };
            meta.job = { provider: 'local', started_at: at, stale_after_s: 900 };
            meta.provenance = { created_at: at, tool: 'akari empty audio frame', key_source: null };
            const checked = validator.validateGenerationMeta(meta);
            if (!checked.ok) throw new Error(checked.errors.join('\n'));
            await fs.writeFile(join(staging, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
            await fs.rename(join(staging, 'meta.json'), `${target}.meta.json`);
            publishedMeta = true;
            await fs.rename(stagedWav, target);
            return { relativePath, sha256, durationSeconds: request.durationSeconds };
        } catch (error) {
            if (publishedMeta) await fs.rm(`${target}.meta.json`, { force: true });
            throw error;
        } finally {
            await fs.rm(staging, { recursive: true, force: true });
        }
    }

    async validateGenerationInputs(request: ValidateGenerationInputsRequest): Promise<GenerationValidationResult> {
        if (!request?.modelId) throw new Error(t('annotationscommon.akariAnnotationsService.error.modelidRequired'));
        const [catalog, validatorPath] = await Promise.all([
            this.readGenerationCatalog(),
            this.findGenerationAsset('packages/generate/src/validate-inputs.mjs')
        ]);
        const model = catalog.models.find(row => row.id === request.modelId);
        if (!model) throw new Error(t('annotationscommon.akariAnnotationsService.error.generationModelNotFoundCatalog', { modelId: String(request.modelId) }));
        const importEsm = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>;
        const validator = await importEsm<{
            validateInputs(value: { inputs: Record<string, unknown>; output: Record<string, unknown>; model: unknown }): GenerationValidationResult;
        }>(pathToFileURL(validatorPath).toString());
        return validator.validateInputs({ inputs: request.inputs ?? {}, output: request.output ?? {}, model });
    }

    async writeGenerationDraft(request: TimelineRequest<WriteGenerationDraftRequest>): Promise<{ ok: true; path: string }> {
        if (!request?.projectRootUri || (!request?.itemId && !request?.fromImage) || !request?.modelId) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.projectrooturiItemidModelidRequired'));
        }
        const projectRoot = resolve(this.fsPath(request.projectRootUri));
        // Keep the item-id guard used by legacy drafts, but resolve the current source from edit.json.
        if (!request.fromImage) generationDraftPath(projectRoot, request.itemId);
        const edit = request.fromImage ? null : JSON.parse(await fs.readFile(timelineEditPath(projectRoot, request.editUri), 'utf8'));
        // 仮枠（source.kind: "slot"）には隣の素材 sidecar が無い。下書きの正本は inputs.json 1 本に置く。
        if (!request.fromImage && findEditItemDeep(edit?.tracks, request.itemId)?.source?.kind === 'slot') {
            return this.writeInputsDraft(projectRoot, request);
        }
        const item = (edit?.tracks ?? []).flatMap(track => track.items ?? [])
            .find(candidate => candidate.id === request.itemId);
        const source = request.fromImage ? { path: request.fromImage } : item?.source?.kind === 'media'
            ? (edit.sources ?? []).find(candidate => candidate.id === item.source.src) : undefined;
        if (!source?.path) throw new Error(t('annotationscommon.akariAnnotationsService.error.assetGenerationNotFound'));
        const imagePath = await resolveProjectMediaFile(projectRoot, source.path);
        const path = await projectOutputPath(projectRoot, `${source.path}.meta.json`);
        let original: string;
        let imported = false;
        try {
            original = await fs.readFile(path, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            if (!['.png', '.jpg', '.jpeg', '.webp'].includes(extname(source.path).toLowerCase())) {
                throw new Error(t('annotationscommon.akariAnnotationsService.error.assetHasNoGenerationRecordUseAs'));
            }
            original = await this.importedImageGenerationMeta(imagePath, source.path, request.output?.duration_s);
            imported = true;
        }
        const meta = JSON.parse(original);
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAssetMetadata'));
        if (meta.kind === 'video' && meta.status === 'done' && meta.candidate_of === request.itemId && !request.fromImage) {
            // A selected candidate is evidence: never put its editable next draft in that sidecar.
            return this.writeInputsDraft(projectRoot, request);
        }
        const importedImage = imported || meta.provenance?.tool === 'akari shell (imported image)';
        let inputs = request.inputs ?? {};
        if (importedImage) {
            inputs = { ...meta.inputs, ...inputs, prompt: inputs.prompt ?? '' };
            const reference = async (value: any): Promise<any> => {
                if (!value || value.sha256) return value;
                const target = await resolveProjectMediaFile(projectRoot, value.path);
                return { ...value, sha256: createHash('sha256').update(await fs.readFile(target)).digest('hex') };
            };
            for (const slot of ['first_frame', 'last_frame', 'source_video']) inputs[slot] = await reference(inputs[slot]);
            for (const slot of ['reference_images', 'reference_videos', 'reference_audios']) {
                inputs[slot] = await Promise.all((inputs[slot] as unknown[]).map(reference));
            }
        }
        const next = JSON.stringify({
            kind: 'video', status: 'planned', model: { id: request.modelId },
            inputs, output: request.output ?? {}, updated_at: new Date().toISOString()
        });
        // Scan JSON tokens so every byte outside the top-level next value survives.
        // A stringify of the whole meta would change whitespace, escapes and numeric spellings.
        const tokens = [...original.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,]+/gu)];
        let depth = 0;
        let start = -1;
        let end = -1;
        for (let index = 0; index < tokens.length; index++) {
            const token = tokens[index][0];
            if (depth === 1 && token.startsWith('"') && tokens[index + 1]?.[0] === ':'
                && JSON.parse(token) === 'next') {
                if (start !== -1) throw new Error(t('annotationscommon.akariAnnotationsService.error.metadataContainsDuplicateNextEntries'));
                start = tokens[index + 2].index!;
                let nested = 0;
                for (let j = index + 2; j < tokens.length; j++) {
                    const value = tokens[j][0];
                    if (value === '{' || value === '[') nested++;
                    if (value === '}' || value === ']') nested--;
                    if (nested === 0) { end = tokens[j].index! + value.length; break; }
                }
            }
            if (token === '{' || token === '[') depth++;
            if (token === '}' || token === ']') depth--;
        }
        const closing = original.lastIndexOf('}');
        const content = start >= 0 ? original.slice(0, start) + next + original.slice(end)
            : original.slice(0, closing) + `${Object.keys(meta).length ? ',' : ''}"next":${next}` + original.slice(closing);
        if (importedImage) {
            const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
            const validator = await importEsm(pathToFileURL(
                await this.findGenerationAsset('packages/generate/src/cli/meta-validate.mjs')).toString());
            const checked = validator.validateGenerationMeta(JSON.parse(content));
            if (!checked.ok) throw new Error(checked.errors.join('\n'));
        }
        const temp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
            await fs.writeFile(temp, content, 'utf8');
            await fs.rename(temp, path);
        } finally { await fs.unlink(temp).catch(() => undefined); }
        return { ok: true, path: `${source.path.replace(/\\/gu, '/')}.meta.json` };
    }

    /** `.akari/generation/<itemId>.inputs.json` へ下書きを書く（候補の再生成と仮枠の共通の置き場）。 */
    protected async writeInputsDraft(projectRoot: string, request: WriteGenerationDraftRequest): Promise<{ ok: true; path: string }> {
        generationDraftPath(projectRoot, request.itemId);
        const draftPath = await projectOutputPath(projectRoot, `.akari/generation/${request.itemId}.inputs.json`);
        const next = { kind: 'video', status: 'planned', model: { id: request.modelId },
            inputs: request.inputs ?? {}, output: request.output ?? {}, updated_at: new Date().toISOString() };
        const temporary = `${draftPath}.${process.pid}.${randomUUID()}.tmp`;
        try {
            await fs.writeFile(temporary, `${JSON.stringify(next)}\n`);
            await fs.rename(temporary, draftPath);
        } finally { await fs.rm(temporary, { force: true }); }
        return { ok: true, path: relative(await fs.realpath(projectRoot), draftPath).split(sep).join('/') };
    }

    protected async importedImageGenerationMeta(imagePath: string, sourcePath: string, duration: unknown): Promise<string> {
        const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
        const metas = await importEsm(pathToFileURL(
            await this.findGenerationAsset('packages/generate/src/cli/meta-still.mjs')).toString());
        const at = new Date().toISOString();
        const image = extname(imagePath).toLowerCase() === '.png' ? await metas.inspectPng(imagePath) : {
            sha256: createHash('sha256').update(await fs.readFile(imagePath)).digest('hex'),
            bytes: (await fs.stat(imagePath)).size
        };
        const meta = metas.doneStillMeta({ prompt: '', duration_s: duration, at, asOf: at.slice(0, 10),
            path: sourcePath, image });
        meta.model.id = 'none';
        meta.job.provider = 'none';
        meta.provenance = { created_at: at, tool: 'akari shell (imported image)' };
        // JPEG/WebP dimensions are optional; do not claim an undefined resolution.
        if (!image.width || !image.height) meta.output.resolution = null;
        return JSON.stringify(meta, null, 2) + '\n';
    }

    async startGenerateVideo(request: StartGenerateVideoRequest): Promise<GenerationProcessResult> {
        if (request?.approved !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        try {
            return request.fromImage
                ? await this.generationCli.startFromImage(this.fsPath(request.projectRootUri), request.fromImage)
                : await this.generationCli.start(this.fsPath(request.projectRootUri), request.itemId);
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error), stdout: '' };
        }
    }

    async resumeGenerateVideo(request: GenerationProcessRequest): Promise<GenerationProcessResult> {
        try {
            return await this.generationCli.resume(this.fsPath(request.projectRootUri), request.itemId);
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error), stdout: '' };
        }
    }

    async cancelGenerateVideo(request: GenerationProcessRequest): Promise<GenerationProcessResult> {
        try {
            return await this.generationCli.cancel(request.itemId);
        } catch (error) {
            return { ok: false, reason: error instanceof Error ? error.message : String(error), stdout: '' };
        }
    }

    protected async videoFrame(request: TimelineRequest<GenerationProcessRequest>): Promise<{
        root: string; sourcePath: string; sidecarPath: string; meta: any; durationSeconds: number;
        regenerated: boolean; inputsPath: string;
    }> {
        generationDraftPath(this.fsPath(request.projectRootUri), request.itemId);
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const edit = JSON.parse(await fs.readFile(timelineEditPath(root, request.editUri), 'utf8'));
        const slotItem = findEditItemDeep(edit.tracks, request.itemId);
        if (slotItem?.source?.kind === 'slot') {
            // 仮枠: 素材も sidecar も無い。下書きと進捗は .akari/generation/ の 2 ファイルが持つ。
            const inputsPath = await projectOutputPath(root, `.akari/generation/${request.itemId}.inputs.json`);
            const progressPath = await projectOutputPath(root, `.akari/generation/${request.itemId}.compare.meta.json`);
            const next = await fs.readFile(inputsPath, 'utf8').then(JSON.parse).catch(() => undefined);
            const fps = Number(edit.output?.fps) || 30;
            return { root, sourcePath: '', sidecarPath: progressPath, meta: next ? { next } : {},
                durationSeconds: Number(slotItem.duration) / fps, regenerated: true, inputsPath };
        }
        const item = (edit.tracks ?? []).flatMap((track: any) => track.items ?? []).find((row: any) => row.id === request.itemId);
        const sourcePath = edit.sources?.find((row: any) => row.id === item?.source?.src)?.path;
        if (item?.source?.kind !== 'media' || typeof sourcePath !== 'string') throw new Error(t('annotationscommon.akariAnnotationsService.error.frameGenerationNotFound'));
        const sidecarPath = await projectOutputPath(root, `${sourcePath}.meta.json`);
        const meta = await fs.readFile(sidecarPath, 'utf8').then(JSON.parse).catch(() => ({}));
        const regenerated = meta.kind === 'video' && meta.status === 'done' && meta.candidate_of === request.itemId;
        const inputsPath = regenerated
            ? await projectOutputPath(root, `.akari/generation/${request.itemId}.inputs.json`)
            : generationDraftPath(root, request.itemId);
        const progressPath = regenerated
            ? await projectOutputPath(root, `.akari/generation/${request.itemId}.compare.meta.json`)
            : sidecarPath;
        const next = regenerated ? await fs.readFile(inputsPath, 'utf8').then(JSON.parse).catch(() => undefined) : undefined;
        return { root, sourcePath, sidecarPath: progressPath,
            meta: next ? { ...meta, next } : meta, durationSeconds: item.source.out - item.source.in,
            regenerated, inputsPath };
    }

    async estimateVideoBatch(request: Omit<VideoBatchRequest, 'approved'>): Promise<VideoBatchEstimate> {
        const frame = await this.videoFrame(request);
        if (!Array.isArray(request.models) || !request.models.length || new Set(request.models).size !== request.models.length) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.selectEachModelOnlyOnce'));
        }
        const catalog = await this.readGenerationCatalog();
        const models = await Promise.all(request.models.map(async modelId => {
            const model = catalog.models.find(row => row.id === modelId);
            if (!model || model.kind !== 'video') return { modelId, estimateUsd: null, needs_explicit_confirm: false,
                error: t('annotationscommon.akariAnnotationsService.error.generationModelNotFoundCatalog', { modelId }) };
            const next = frame.meta.next?.kind === 'video' ? frame.meta.next : {};
            const inputs = { ...(next.inputs ?? {}), first_frame: Object.prototype.hasOwnProperty.call(next.inputs ?? {}, 'first_frame')
                ? next.inputs.first_frame : model.inputs?.first_frame !== 'none' && frame.sourcePath ? { path: frame.sourcePath } : null };
            const resolution = model.resolutions?.includes(next.output?.resolution) ? next.output.resolution
                : model.resolutions?.find(value => Number.isFinite(model.price?.by_resolution?.[value])) ?? model.resolutions?.[0] ?? null;
            const output = { ...(next.output ?? {}), duration_s: next.output?.duration_s ?? frame.durationSeconds, resolution };
            const validation = await this.validateGenerationInputs({ modelId, inputs, output });
            if (!validation.ok) return { modelId, estimateUsd: null, needs_explicit_confirm: false,
                error: validation.messages.filter(message => message.level === 'error').map(message => message.text).join(' / ')
                || t('annotationscommon.akariAnnotationsService.reason.frameUnsupported') };
            const estimateUsd = validation.cost.estimate_usd;
            return { modelId, estimateUsd, asOf: validation.cost.as_of,
                needs_explicit_confirm: estimateUsd === null };
        }));
        return { models, totalUsd: Number(models.reduce((sum, row) => sum + (row.estimateUsd ?? 0), 0).toFixed(4)),
            needs_explicit_confirm: models.some(row => row.needs_explicit_confirm) };
    }

    async startGenerateVideoBatch(request: VideoBatchRequest): Promise<VideoCandidateBatch> {
        if (request.approved !== true) throw new Error(t('annotationscommon.akariAnnotationsService.error.costApprovalRequired'));
        const estimate = await this.estimateVideoBatch(request);
        const invalid = estimate.models.find(model => model.error);
        if (invalid) throw new Error(`${invalid.modelId}: ${invalid.error}`);
        const frame = await this.videoFrame(request);
        return this.videoCandidates.batch(request.itemId, request.models, async () => {
            const at = new Date().toISOString();
            let original = frame.meta;
            if (!original.version) {
                const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
                const metas = await importEsm(pathToFileURL(await this.findGenerationAsset('packages/generate/src/cli/meta-still.mjs')).toString());
                original = metas.plannedStillMeta({ prompt: '', duration_s: frame.durationSeconds, at, asOf: at.slice(0, 10) });
            }
            const existing = await fs.readdir(join(frame.root, 'assets', 'generated', 'candidates', request.itemId)).catch(() => [] as string[]);
            return { sidecarPath: frame.sidecarPath, original,
                previousCandidates: existing.filter(name => name.endsWith('.mp4.meta.json')).length };
        }, modelId => this.videoCandidates.runRoute(request.itemId, modelId, async () => {
            const result = frame.regenerated
                ? await this.generationCli.startCandidateWithInputs(frame.root, request.itemId, modelId, frame.inputsPath)
                : await this.generationCli.startCandidate(frame.root, request.itemId, modelId);
            const parsed = result.stdout.trim().split(/\r?\n/u).map(line => { try { return JSON.parse(line); } catch { return undefined; } })
                .find(row => row?.mp4);
            return { ok: result.ok, ...(result.ok ? { relativePath: parsed?.mp4,
                elapsedSeconds: parsed?.elapsed_s, costUsd: parsed?.estimate_usd } : { reason: result.reason ?? result.stderr ?? t('annotationscommon.akariAnnotationsService.error.generationFailed') }) };
        })) as Promise<VideoCandidateBatch>;
    }

    async readVideoCandidates(request: GenerationProcessRequest): Promise<VideoCandidateBatch> {
        const frame = await this.videoFrame(request);
        const live = this.videoCandidates.state(request.itemId);
        const loaded = await readCandidateMeta(frame.root, request.itemId, '.mp4');
        const candidates: VideoCandidate[] = loaded.filter(({ meta }) => typeof meta.route === 'string')
            .sort((left, right) => String(right.meta.job?.started_at ?? '').localeCompare(String(left.meta.job?.started_at ?? ''))
                || left.meta.route.localeCompare(right.meta.route) || left.relativePath.localeCompare(right.relativePath))
            .map(({ meta, relativePath }) => ({
            route: meta.route,
            ok: meta.status === 'done', status: meta.status,
            ...(meta.status === 'done' ? { relativePath } : {}),
            queueStatus: meta.job?.queue_status, elapsedSeconds: meta.result?.elapsed_s,
            costUsd: meta.cost?.estimate_usd ?? null, durationSeconds: meta.result?.duration_s_actual,
            width: meta.result?.width, height: meta.result?.height,
            ...(typeof meta.result?.has_audio === 'boolean' ? { hasAudio: meta.result.has_audio } : {}),
            ...(meta.status === 'failed' ? { reason: meta.history?.at(-1)?.reason } : {})
        }));
        const saved = await fs.readFile(frame.sidecarPath, 'utf8').then(JSON.parse).catch(() => ({}));
        const results = live?.candidates ?? (saved.job?.results ?? []).map((row: any) =>
            candidates.find(candidate => candidate.relativePath === row.path) ?? { route: row.route, ok: row.ok, reason: row.reason });
        const missing = results.filter((row: VideoCandidate) => !row.ok && !row.relativePath
            && !candidates.some(candidate => candidate.route === row.route && candidate.status === 'failed'))
            .sort((left: VideoCandidate, right: VideoCandidate) => left.route.localeCompare(right.route));
        return { routes: live?.routes ?? saved.job?.routes ?? [],
            completed: live?.completed ?? saved.job?.completed ?? results.length,
            candidates: [...candidates, ...missing],
            results, running: live?.running ?? false };
    }

    async cancelGenerateVideoBatch(request: GenerationProcessRequest): Promise<GenerationProcessResult[]> {
        this.videoCandidates.cancel(request.itemId);
        const stopped = await this.generationCli.cancelBatch(request.itemId);
        const root = await fs.realpath(this.fsPath(request.projectRootUri));
        const pending = (await readCandidateMeta(root, request.itemId, '.mp4')).filter(row => row.meta.status === 'generating');
        if (pending.length) {
            const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;
            const metas = await importEsm(pathToFileURL(await this.findGenerationAsset('packages/generate/src/cli/meta-video.mjs')).toString());
            for (const row of pending) metas.writeFailed({ metaPath: join(root, `${row.relativePath}.meta.json`), reason: t('annotationscommon.akariAnnotationsService.reason.canceled') });
        }
        return stopped;
    }

    async readPreferredRoutes(kind: 'video', projectRootUri: string): Promise<PreferredVideoRoutes> {
        const root = this.fsPath(projectRootUri);
        const selected = await readPreferredModelIds(root, kind, process.env);
        const catalog = await this.readGenerationCatalog();
        const available = new Set(catalog.models.map(row => row.id));
        const project = selected.projectDefault && available.has(selected.projectDefault) ? selected.projectDefault : undefined;
        const app = selected.appDefault && available.has(selected.appDefault) ? selected.appDefault : undefined;
        return { defaultModelId: project ?? app ?? (await this.readGenerationDefaults({ projectRootUri })).video,
            favorites: selected.favorites.filter(id => available.has(id)), source: project ? 'project' : app ? 'app' : 'generation' };
    }

    async projectReferenceMediaUris(request: { projectRootUri: string; declaredPaths?: string[] }): Promise<Record<string, string>> {
        const modulePath = await this.findGenerationAsset('packages/asset-resolver/src/shell-reference.mjs');
        const importEsm = new Function('specifier', 'return import(specifier)') as
            (specifier: string) => Promise<{ projectReferenceMediaUris(project: string, env: NodeJS.ProcessEnv, paths?: string[]): Promise<Record<string, string>> }>;
        const module = await importEsm(pathToFileURL(modulePath).toString());
        return module.projectReferenceMediaUris(this.fsPath(request.projectRootUri), process.env, request.declaredPaths);
    }

    protected async findGenerationAsset(relativeTarget: string): Promise<string> {
        const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
        const starts = [__dirname, ...(resourcesPath ? [resourcesPath] : [])];
        for (const start of starts) {
            let directory = resolve(start);
            for (let depth = 0; depth < 10; depth++) {
                const candidate = resolve(directory, relativeTarget);
                if (await fs.stat(candidate).then(stat => stat.isFile()).catch(() => false)) return candidate;
                const parent = dirname(directory);
                if (parent === directory) break;
                directory = parent;
            }
        }
        throw new Error(t('annotationscommon.akariAnnotationsService.error.generationRuntimeAssetMissing', { assetPath: String(relativeTarget) }));
    }

    async getClipFilmstripChunk(request: GetClipFilmstripChunkRequest): Promise<GetClipFilmstripChunkResult> {
        if (!request?.projectRootUri || !request?.videoUri || !Number.isInteger(request.chunkIndex) || request.chunkIndex < 0) {
            return { status: 'unavailable', reason: 'source-missing' };
        }
        return mediaCache.getClipFilmstripChunk(
            this.fsPath(request.projectRootUri), await this.resolveMediaUri(request.projectRootUri, request.videoUri), request.chunkIndex,
            request.frameWidth, request.fps
        );
    }

    async getClipWaveform(request: GetClipWaveformRequest): Promise<GetClipWaveformResult> {
        if (!request?.projectRootUri || !request?.videoUri) {
            return { status: 'unavailable', reason: 'source-missing' };
        }
        if (request.bucketCount !== undefined) {
            return mediaCache.getClipWaveform(
                this.fsPath(request.projectRootUri), await this.resolveMediaUri(request.projectRootUri, request.videoUri),
                request.startSeconds, request.endSeconds, request.bucketCount
            );
        }
        return mediaCache.getClipWaveform(
            this.fsPath(request.projectRootUri), await this.resolveMediaUri(request.projectRootUri, request.videoUri),
            request.startSeconds, request.endSeconds
        );
    }

    private resolveClipSilenceFfmpeg(): Promise<string | undefined> {
        if (this.clipSilenceFfmpegPromise
            && (!this.clipSilenceFfmpegMissingUntil || Date.now() < this.clipSilenceFfmpegMissingUntil)) {
            return this.clipSilenceFfmpegPromise;
        }
        this.clipSilenceFfmpegMissingUntil = 0;
        this.clipSilenceFfmpegPromise = (async () => {
            let ffmpeg = process.env.AKARI_FFMPEG_BIN;
            if (!ffmpeg) {
                const onPath = await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 }).then(() => true).catch(() => false);
                if (onPath) ffmpeg = 'ffmpeg';
                else {
                    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
                    const packaged = resourcesPath
                        ? join(resourcesPath, 'media-bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg') : undefined;
                    if (packaged && await fs.access(packaged).then(() => true).catch(() => false)) ffmpeg = packaged;
                }
            }
            return ffmpeg;
        })().then(ffmpeg => {
            if (!ffmpeg) this.clipSilenceFfmpegMissingUntil = Date.now() + 30_000;
            return ffmpeg;
        }, error => {
            this.clipSilenceFfmpegPromise = undefined;
            throw error;
        });
        return this.clipSilenceFfmpegPromise;
    }

    async getClipSilences(request: GetClipSilencesRequest): Promise<GetClipSilencesResult> {
        if (!request?.projectRootUri || !request?.videoUri) {
            return { status: 'unavailable', reason: 'source-missing' };
        }
        try {
            const projectRoot = this.fsPath(request.projectRootUri);
            const videoPath = await this.resolveMediaUri(request.projectRootUri, request.videoUri);
            const sourceStat = await fs.stat(videoPath).catch(() => undefined);
            if (!sourceStat?.isFile()) return { status: 'unavailable', reason: 'source-missing' };
            if (/\.(?:png|jpe?g|webp|gif|bmp|avif|heic|tiff?|svg)$/iu.test(videoPath)) {
                return { status: 'unavailable', reason: 'extraction-failed' };
            }
            const ffmpeg = await this.resolveClipSilenceFfmpeg();
            if (!ffmpeg) return { status: 'unavailable', reason: 'ffmpeg-not-found' };

            const noiseDb = Number.isFinite(request.noiseDb) ? request.noiseDb! : CLIP_SILENCE_NOISE_DB;
            const minSec = Number.isFinite(request.minSec) && request.minSec! > 0 ? request.minSec! : CLIP_SILENCE_MIN_SEC;
            const startSeconds = Number.isFinite(request.startSeconds) ? Math.max(0, request.startSeconds!) : undefined;
            const endSeconds = Number.isFinite(request.endSeconds) && request.endSeconds! > (startSeconds ?? 0)
                ? request.endSeconds : undefined;
            const hasRange = startSeconds !== undefined || endSeconds !== undefined;
            const rangeValue: [number, number | null] = [startSeconds ?? 0, endSeconds ?? null];
            const filter = `silencedetect=noise=${noiseDb}dB:d=${minSec}`;
            const key = JSON.stringify([videoPath, sourceStat.size, sourceStat.mtimeMs, filter, rangeValue]);
            const results = this.clipSilenceResults ??= new Map<string, Promise<GetClipSilencesResult>>();
            const previous = results.get(key);
            if (previous) return previous;
            const pending = (async (): Promise<GetClipSilencesResult> => {
                const sourceRelative = relative(projectRoot, videoPath);
                const cacheable = sourceRelative.length > 0 && !sourceRelative.startsWith(`..${sep}`)
                    && sourceRelative !== '..' && !isAbsolute(sourceRelative);
                const cachePath = cacheable
                    ? join(projectRoot, '.akari', 'sidecars', `${sourceRelative}.analysis`, 'silences.json') : undefined;
                if (cachePath) {
                    const cached = await fs.readFile(cachePath, 'utf8').then(text => JSON.parse(text)).catch(() => undefined);
                    if (cached?.filter === filter && Array.isArray(cached.range)
                        && cached.range[0] === rangeValue[0] && cached.range[1] === rangeValue[1]
                        && cached.source_size === sourceStat.size && cached.source_mtime_ms === sourceStat.mtimeMs
                        && Array.isArray(cached.silences)) {
                        return { status: 'ready', silences: cached.silences, cached: true };
                    }
                }
                const args = ['-hide_banner', '-nostats'];
                if (hasRange) {
                    if (startSeconds !== undefined) args.push('-ss', String(startSeconds));
                    if (endSeconds !== undefined) args.push('-to', String(endSeconds));
                }
                args.push('-i', videoPath, '-map', '0:a:0', '-af', filter, '-f', 'null', '-');
                const { stderr } = await execFileAsync(ffmpeg, args, {
                    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 120_000
                });
                const silences = parseSilenceDetectOutput(stderr, hasRange ? startSeconds ?? 0 : 0);
                if (cachePath) {
                    const payload = {
                        source: sourceRelative.split(sep).join('/'), filter, range: rangeValue,
                        source_size: sourceStat.size, source_mtime_ms: sourceStat.mtimeMs,
                        generated_at: new Date().toISOString(), silences
                    };
                    await fs.mkdir(dirname(cachePath), { recursive: true }).then(async () => {
                        const temporary = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
                        await fs.writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
                        await fs.rename(temporary, cachePath);
                    }).catch(() => undefined);
                }
                return { status: 'ready', silences, cached: false };
            })().catch((): GetClipSilencesResult => ({ status: 'unavailable', reason: 'extraction-failed' }));
            if (results.size >= 500) results.clear();
            results.set(key, pending);
            return pending;
        } catch {
            return { status: 'unavailable', reason: 'extraction-failed' };
        }
    }

    async getAudioDuration(request: GetAudioDurationRequest): Promise<GetAudioDurationResult> {
        if (!request?.projectRootUri || !request?.audioUri) {
            return { status: 'unavailable', reason: 'source-missing' };
        }
        return mediaCache.getAudioDuration(this.fsPath(request.projectRootUri),
            await this.resolveMediaUri(request.projectRootUri, request.audioUri));
    }

    async probeSourceDimensions(request: ProbeSourceDimensionsRequest): Promise<ProbeSourceDimensionsResult> {
        try {
            if (typeof request?.path !== 'string' || !request.path.trim()) return {};
            const path = /^file:/iu.test(request.path) ? this.fsPath(request.path) : request.path;
            if (!isAbsolute(path)) return {};
            const source = await fs.realpath(path);
            // Match media-cache's override / PATH / packaged binary resolution without changing its API.
            let ffprobe = process.env.AKARI_FFPROBE_BIN;
            if (!ffprobe) {
                const onPath = await execFileAsync('ffprobe', ['-version'], { timeout: 5000 }).then(() => true).catch(() => false);
                const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
                ffprobe = onPath ? 'ffprobe' : resourcesPath
                    ? join(resourcesPath, 'media-bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : undefined;
            }
            if (!ffprobe) return {};
            const { stdout } = await execFileAsync(ffprobe, [
                '-v', 'error', '-select_streams', 'v:0',
                '-show_entries', 'stream=width,height:stream_side_data=rotation:stream_tags=rotate',
                '-of', 'json', source
            ], { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
            const stream = JSON.parse(stdout)?.streams?.[0];
            let width = stream?.width;
            let height = stream?.height;
            if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) return {};
            const rotation = Number(stream.side_data_list?.find((data: { rotation?: number }) => data.rotation !== undefined)?.rotation
                ?? stream.tags?.rotate ?? 0);
            if (Math.abs(rotation % 180) === 90) [width, height] = [height, width];
            return { width, height };
        } catch {
            return {};
        }
    }

    async probeSourceHasAudio(request: ProbeSourceHasAudioRequest): Promise<ProbeSourceHasAudioResult> {
        if (typeof request?.path !== 'string' || !request.path.trim()) throw new Error(t('annotationscommon.akariAnnotationsService.error.assetPathMissing'));
        // Media reads already permit external sources. Resolve file URIs with the same fsPath boundary;
        // reject relative paths and other URI schemes instead of resolving against the server cwd.
        const path = /^file:/iu.test(request.path) ? this.fsPath(request.path) : request.path;
        if (!isAbsolute(path)) throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAssetPath'));
        return mediaCache.probeSourceHasAudio(await fs.realpath(path));
    }

    async createAnnotation(request: CreateAnnotationRequest): Promise<CreateAnnotationResult> {
        if (!request?.reviewUri || !request?.projectRootUri || typeof request.text !== 'string') {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.enterAnnotationContent'));
        }
        // text は typed テキスト（任意）+ strokes を 1 annotation として着地させる画像注釈
        // （契約 2026-07-26 §4-2）に限り省略できる。strokes が無い既存の全経路（動画面 / doc:）は
        // 従来どおり非空の text を必須のまま強制する。
        const hasStrokes = Array.isArray(request.strokes) && request.strokes.length > 0;
        if (!request.text.trim() && !hasStrokes) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.enterAnnotationContent'));
        }
        // sourceT: null は doc:<path>#<block-id> / image:<path> target に限り許容する
        // （契約 §2）。動画面の注釈（overlay: / cut: / null target）は従来どおり時刻必須のまま。
        if (request.sourceT === null) {
            if (!isDocOrImageTarget(request.target ?? null)) {
                throw new Error(t('annotationscommon.akariAnnotationsService.error.videoAnnotationNeedsTime'));
            }
        } else if (!Number.isFinite(request.sourceT) || request.sourceT < 0) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidAnnotationTime'));
        }
        const reviewPath = this.fsPath(request.reviewUri);
        const root = this.fsPath(request.projectRootUri);
        const annotation = await this.withReviewLock(reviewPath, async () => {
            const baseSource = await this.readReviewForWrite(reviewPath, true);
            const annotations = (JSON.parse(baseSource) as { annotations: Array<{ id?: unknown }> }).annotations;
            const nextFromReview = annotations.reduce((maximum, annotation) => {
                const match = typeof annotation?.id === 'string' ? /^a-(\d{4,})$/.exec(annotation.id) : null;
                return match ? Math.max(maximum, Number(match[1])) : maximum;
            }, 0) + 1;
            const nextFromRecords = (await this.maximumRecordedAnnotationNumber(root)) + 1;
            const id = `a-${String(Math.max(nextFromReview, nextFromRecords)).padStart(4, '0')}`;
            const fieldWarnings: string[] = [];
            const sourceRange = Array.isArray(request.sourceRange)
                && request.sourceRange.length === 2
                && request.sourceRange.every(entry => Number.isFinite(entry))
                && request.sourceRange[0] < request.sourceRange[1]
                ? [request.sourceRange[0], request.sourceRange[1]] as [number, number]
                : null;
            const annotation: Annotation = {
                id,
                createdAt: new Date().toISOString(),
                src: typeof request.src === 'string' && request.src.trim() ? request.src : null,
                sourceT: request.sourceT,
                sourceRange,
                // timelineT は非推奨（契約 §1）。リクエスト値は無視し常に null で保存する
                timelineT: null,
                target: request.target ?? null,
                targetKind: normalizeTargetKind(request.targetKind, id, fieldWarnings),
                region: normalizeRegion(request.region, id, fieldWarnings),
                strokes: normalizeStrokes(request.strokes, id, fieldWarnings),
                refs: normalizeRefs(request.refs, id, fieldWarnings),
                insertPosition: normalizeInsertPosition(request.insertPosition, id, fieldWarnings),
                intent: typeof request.intent === 'string' && request.intent.trim() ? request.intent : null,
                text: request.text,
                input: 'typed',
                audio: null,
                transcript: null,
                session: null,
                poses: null,
                status: 'open',
                response: null
            };
            if (fieldWarnings.length > 0) {
                console.warn('[akari-annotations] createAnnotation:', fieldWarnings.join(' '));
            }
            const updated = appendAnnotationLine(baseSource, annotation);
            await this.writeAtomic(reviewPath, updated);

            return annotation;
        });

        let committed = false;
        try {
            const eventPath = await this.recordGateEvent(root, reviewPath, annotation.id, request.nudge);
            committed = await this.commitIfOwnRoot(root, 'レビューコメントを追加', [reviewPath, eventPath]);
        } catch (error) {
            console.warn('[akari-annotations] event/commit skipped:', error);
        }
        return { annotation, committed };
    }

    async resolveAnnotation(request: ResolveAnnotationRequest): Promise<{ annotation: Annotation }> {
        if (!request?.reviewUri || !request?.annotationId) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyAnnotation'));
        }
        const reviewPath = this.fsPath(request.reviewUri);
        return this.withReviewLock(reviewPath, async () => {
            const source = await this.readReviewForWrite(reviewPath);
            const updated = updateStatusLine(source, request.annotationId, ['addressed'], 'resolved');
            await this.writeAtomic(reviewPath, updated);
            const { annotations } = parseReview(updated);
            const annotation = annotations.find(candidate => candidate.id === request.annotationId);
            if (!annotation) {
                throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotReadUpdatedAnnotation'));
            }
            return { annotation };
        });
    }

    async deleteAnnotation(request: DeleteAnnotationRequest): Promise<DeleteAnnotationResult> {
        if (!request?.reviewUri || !request?.annotationId) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyAnnotation'));
        }
        const reviewPath = this.fsPath(request.reviewUri);
        return this.withReviewLock(reviewPath, async () => {
            const source = await this.readReviewForWrite(reviewPath);
            const { source: updated, removed } = removeAnnotationLine(source, request.annotationId);
            await this.writeAtomic(reviewPath, updated);
            return { annotation: removed };
        });
    }

    async restoreAnnotation(request: RestoreAnnotationRequest): Promise<RestoreAnnotationResult> {
        if (!request?.reviewUri || !request?.annotation?.id) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyAnnotation'));
        }
        const reviewPath = this.fsPath(request.reviewUri);
        return this.withReviewLock(reviewPath, async () => {
            const baseSource = await this.readReviewForWrite(reviewPath, true);
            const annotations = (JSON.parse(baseSource) as { annotations: Array<{ id?: unknown }> }).annotations;
            if (annotations.some(existing => existing.id === request.annotation.id)) {
                throw new Error(t('annotationscommon.akariAnnotationsService.error.annotationAlreadyExists', { annotationId: String(request.annotation.id) }));
            }
            const updated = appendAnnotationLine(baseSource, request.annotation);
            await this.writeAtomic(reviewPath, updated);
            return { annotation: request.annotation };
        });
    }

    /**
     * キャンバス面（contract-2026-07-26-canvas-surface §1/§2）の記録原本を
     * `project/review/canvas/c-NNNN/{canvas.json,strokes.json}` へ書く。review.json への着地は
     * このメソッドの責務外（skills/review-from-recording が canvas ディレクトリを検出して行う —
     * §4 のコンパイル分離を review セッション（s-NNNN）と同じ構造で踏襲する）。
     */
    async saveCanvas(request: SaveCanvasRequest): Promise<SaveCanvasResult> {
        if (!request?.projectRootUri) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyProject'));
        }
        const aspect = request.aspect;
        if (!aspect || !Number.isFinite(aspect.w) || aspect.w <= 0 || !Number.isFinite(aspect.h) || aspect.h <= 0) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.invalidCanvasOutputResolution'));
        }
        const aspectSource = request.aspectSource === 'edit.json' ? 'edit.json' : 'default';
        const memo = typeof request.memo === 'string' && request.memo.trim() ? request.memo.trim() : null;
        const strokes = (Array.isArray(request.strokes) ? request.strokes : [])
            .map((stroke, index) => this.buildCanvasStroke(stroke, index))
            .filter((stroke): stroke is CanvasStrokeRecord => stroke !== undefined);
        if (strokes.length === 0 && !memo) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.drawPenEnterNote'));
        }

        const root = this.fsPath(request.projectRootUri);
        const canvasRoot = join(root, 'review', 'canvas');
        await fs.mkdir(canvasRoot, { recursive: true });
        const { id, canvasDirectory } = await this.allocateCanvasDirectory(canvasRoot);

        let background: { ref: string; hash: string } | null = null;
        if (request.background?.uri) {
            const backgroundPath = this.fsPath(request.background.uri);
            const bytes = await fs.readFile(backgroundPath);
            const hash = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
            const ref = relative(root, backgroundPath).split(sep).join('/');
            background = { ref, hash };
        }

        const canvasManifest = {
            version: 0,
            id,
            createdAt: new Date().toISOString(),
            aspect: { w: aspect.w, h: aspect.h },
            // 追記(契約 §2 baseline に対する加筆): 取れない場合 1920x1080 既定へ落ちた導出元を
            // 明示する（task.md 指示 1「取れない場合は…canvas.json に導出元を記録」）。
            aspectSource,
            background,
            audio: null,
            // 追記: 録音なし v0（§3）で唯一のテキスト添付経路。§4 のコンパイルが読む。
            memo,
            status: 'recorded' as const,
            // 追記: session.json の compiledAnnotations と同じ分担（review-session §1 相乗り）。
            compiledAnnotations: null
        };
        await this.writeAtomic(
            join(canvasDirectory, 'canvas.json'), `${JSON.stringify(canvasManifest, null, 2)}\n`
        );
        await this.writeAtomic(
            join(canvasDirectory, 'strokes.json'), `${JSON.stringify({ version: 1, strokes }, null, 2)}\n`
        );

        try {
            await this.commitIfOwnRoot(root, 'キャンバスを記録', [
                join(canvasDirectory, 'canvas.json'),
                join(canvasDirectory, 'strokes.json')
            ]);
        } catch (error) {
            console.warn('[akari-annotations] canvas commit skipped:', error);
        }

        return { id };
    }

    protected buildCanvasStroke(
        input: SaveCanvasRequest['strokes'][number], index: number
    ): CanvasStrokeRecord | undefined {
        if (!input || !Array.isArray(input.points)) {
            return undefined;
        }
        const points = input.points.filter(
            (point): point is [number, number] => Array.isArray(point) && point.length === 2
                && point.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)
        );
        if (points.length < 2) {
            return undefined;
        }
        return {
            id: `st-${String(index + 1).padStart(4, '0')}`,
            tool: 'pen',
            space: 'canvas-rect',
            points: points.map(([x, y]) => [x, y])
        };
    }

    /** `c-` + ゼロ埋め連番。review-session の allocateSessionDirectory と同じ採番規律（再利用しない）。 */
    protected async allocateCanvasDirectory(canvasRoot: string): Promise<{ id: string; canvasDirectory: string }> {
        const entries = await fs.readdir(canvasRoot, { withFileTypes: true });
        let next = entries.reduce((maximum, entry) => {
            const match = entry.isDirectory() ? /^c-(\d{4,})$/.exec(entry.name) : null;
            return match ? Math.max(maximum, Number(match[1])) : maximum;
        }, 0) + 1;
        while (Number.isSafeInteger(next)) {
            const id = `c-${String(next).padStart(4, '0')}`;
            const canvasDirectory = join(canvasRoot, id);
            try {
                await fs.mkdir(canvasDirectory);
                return { id, canvasDirectory };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                    throw error;
                }
                next += 1;
            }
        }
        throw new Error(t('annotationscommon.akariAnnotationsService.error.canvasIdLimitHasBeenReached'));
    }

    async trimCut(request: TrimCutRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const maxOutSeconds = request.maxOutSeconds !== undefined
            ? request.maxOutSeconds
            : await this.probeMaxOutSeconds(source, this.fsPath(request.projectRootUri), request.cutIndex);
        const updated = trimCutInSource(
            source, request.cutIndex, request.in, request.out, maxOutSeconds
        );
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップをトリム') };
    }

    /**
     * ソーストリマーの slip（R6c-2）: out−in（尺）と t を固定したまま in/out を同量シフトする。
     * trimSfx と同型で atomic 保存し、保存後 debounce lint の対象にする。
     */
    async slipCut(request: SlipCutRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const maxOutSeconds = request.maxOutSeconds !== undefined
            ? request.maxOutSeconds
            : await this.probeMaxOutSeconds(source, this.fsPath(request.projectRootUri), request.cutIndex);
        const updated = slipCutInSource(source, request.cutIndex, request.in, request.out, maxOutSeconds);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップをスリップ') };
    }

    /**
     * クライアントが maxOutSeconds を渡さなかった場合の自衛クランプ。edit.json 自身の
     * source(s)（v1 は cuts[].src → sources[]、v0 は直下の source）から対象クリップの
     * 動画パスを解決し、ffprobe（media-cache 既存の流儀）で実尺を直接取得する
     * （analysis sidecar には依存しない）。解決できなければ undefined を返し、
     * 呼び出し側（trimCutInSource）は従来どおりクランプなしで進む。
     */
    protected async probeMaxOutSeconds(
        rawEditSource: string, projectRootPath: string, cutIndex: number
    ): Promise<number | undefined> {
        let value: unknown;
        try {
            value = JSON.parse(rawEditSource);
        } catch {
            return undefined;
        }
        if (!value || typeof value !== 'object') {
            return undefined;
        }
        const document = value as { cuts?: unknown };
        const cuts = Array.isArray(document.cuts) ? document.cuts : [];
        const cut = cuts[cutIndex] as { src?: unknown } | undefined;
        // 版の違いは読み込み層が吸収済み。src の指す素材、無ければ単一素材宣言を使う。
        const table = readInternalSources(value);
        const entry = table.find(source => source.id === cut?.src)
            ?? table.find(source => source.isDefault);
        let mediaPath: string | undefined;
        if (entry && typeof entry.declaredPath === 'string') {
            mediaPath = typeof entry.declaredProxy === 'string' ? entry.declaredProxy : entry.declaredPath;
        }
        if (!mediaPath) {
            return undefined;
        }
        const declared = /^[a-z][a-z\d+.-]*:/iu.test(mediaPath) && !/^[a-z]:[\\/]/iu.test(mediaPath)
            ? relative(projectRootPath, new URI(mediaPath).path.fsPath())
            : isAbsolute(mediaPath) ? relative(projectRootPath, mediaPath) : mediaPath;
        const audioPath = await resolveProjectMediaFile(projectRootPath, declared).catch(() => undefined);
        if (!audioPath) return undefined;
        const result = await mediaCache.getAudioDuration(projectRootPath, audioPath);
        return result.status === 'ready' ? result.durationSeconds : undefined;
    }

    async setCutSpeed(request: SetCutSpeedRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setCutSpeedInSource(source, request.cutIndex, request.speed);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップの速度を変更') };
    }

    async setCutTransform(request: SetCutTransformRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateCutTransformInSource(source, request.cutIndex, {
            x: request.x,
            y: request.y,
            scale: request.scale,
            rotate: request.rotate
        });
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップの変形を変更') };
    }

    async setCutOpacity(request: SetCutOpacityRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateCutOpacityInSource(source, request.cutIndex, request.opacity);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップの不透明度を変更') };
    }

    async setCutTransitionOut(request: SetCutTransitionOutRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setCutTransitionOutInSource(source, request.cutIndex, request.transitionOut);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップのトランジションを変更') };
    }

    async setLayerTransform(request: SetLayerTransformRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateLayerTransformInSource(source, request.layerId, {
            x: request.x,
            y: request.y,
            scale: request.scale,
            rotate: request.rotate
        });
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '素材の変形を変更') };
    }

    async setLayerOpacity(request: SetLayerOpacityRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateLayerOpacityInSource(source, request.layerId, request.opacity);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '素材の不透明度を変更') };
    }

    async setLayerBlend(request: SetLayerBlendRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateLayerBlendInSource(source, request.layerId, request.blend);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '素材の合成を変更') };
    }

    async setSfxGain(request: SetSfxGainRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setSfxGainDbInSource(source, request.sfxIndex, request.gainDb);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップの音量を変更') };
    }

    async setSfxFade(request: SetSfxFadeRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setSfxFadeInSource(source, request.sfxIndex, {
            fadeIn: request.fadeIn,
            fadeOut: request.fadeOut
        });
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップのフェードを変更') };
    }

    async setBgmFields(request: SetBgmFieldsRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateBgmInSource(source, {
            gainDb: request.gainDb,
            fadeIn: request.fadeIn,
            fadeOut: request.fadeOut,
            ducking: request.ducking
        });
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'BGM の設定を変更') };
    }

    async setOverlayVar(request: SetOverlayVarRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = updateOverlayVarInSource(source, request.overlayId, request.name, request.value);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'オーバーレイのパラメータを変更') };
    }

    async setCaptionFields(request: SetCaptionFieldsRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            const { value: notices, captionSnapshot } = await this.updateCaptionFile(captionsPath, source => {
                const result = updateCaptionFieldsInSourceWithReport(source, request.captionId, {
                    text: request.text, speaker: request.speaker, unrecognized: request.unrecognized,
                    style: request.style, displayTiming: request.displayTiming
                });
                const runs = request.text === undefined
                    ? { source: result.source, removedRuns: result.removedRuns }
                    : preserveRunsOutsideTextReplacement(source, result.source, request.captionId);
                const root = JSON.parse(source) as Array<{ id: string; text: string; display_text?: string }>
                    | { captions?: Array<{ id: string; text: string; display_text?: string }> };
                const caption = (Array.isArray(root) ? root : root.captions)?.find(item => item.id === request.captionId);
                return { next: runs.source, value: captionEditNotices({ ...result, removedRuns: runs.removedRuns },
                    caption?.display_text ?? caption?.text ?? '') };
            }, { draft: request.draft, captionSnapshot: request.captionSnapshot });
            return { committed: request.draft ? false : await this.commitWrite(this.fsPath(request.projectRootUri), '字幕の内容を変更'),
                notices, ...(captionSnapshot ? { captionSnapshot } : {}) };
        }, request.draft && !request.captionSnapshot ? request.captionId : undefined);
    }

    async setCaptionRun(request: SetCaptionRunRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: updateCaptionRunsInSource(source, request.captionId, request.edit)
            }));
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '字幕の文字範囲を変更') };
        });
    }

    async setCaptionTextStyle(request: SetCaptionTextStyleRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: updateCaptionTextStyleInSource(source, request.captionId, request.textStyle ?? {})
            }));
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '字幕のスタイルを変更') };
        });
    }

    async setCaptionStylePreset(request: SetCaptionStylePresetRequest): Promise<SetCaptionStylePresetResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            const editPath = timelineEditPathForCaptions(captionsPath, this.fsPath(request.projectRootUri));
            const editSource = await readWriteSource(editPath);
            let output: { width: number; height: number } | undefined;
            try { output = editSource === null ? undefined : JSON.parse(editSource)?.output; }
            catch { /* Keep the preset usable when there is no readable output size. */ }
            const catalog = loadTextstyleCatalogSync({ env: process.env }).catalog;
            const { beforeSource, value: changed } = await this.updateCaptionFile(captionsPath, source => {
                const updated = updateCaptionStylePresetInSource(source, request.captionIds, request.presetId,
                    { catalog, output });
                return { next: updated.changed ? updated.source : null, value: updated.changed };
            }, { readDependency: { name: basename(editPath), source: editSource } });
            if (!changed) return { committed: false, changed: 0, beforeSource };
            const projectRoot = this.fsPath(request.projectRootUri);
            this.queueEditCommit(projectRoot, '字幕スタイルを適用', [captionsPath]);
            return { committed: false, changed, beforeSource };
        });
    }

    async setCaptionDisplayPolicy(request: SetCaptionDisplayPolicyRequest): Promise<SetCaptionDisplayPolicyResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            const { beforeSource, value: changed } = await this.updateCaptionFile(captionsPath, source => {
                const root = JSON.parse(source) as { display_policy?: { word_style?: unknown } } | null;
                const inheritedWordStyle = root?.display_policy?.word_style;
                const policy = validateCaptionDisplayPolicy(request.displayPolicy?.word_style === undefined
                    && (inheritedWordStyle === 'none' || inheritedWordStyle === 'karaoke')
                    ? { ...request.displayPolicy, word_style: inheritedWordStyle }
                    : request.displayPolicy);
                const next = this.replaceCaptionDisplayPolicy(source, policy);
                return { next: next === source ? null : next, value: next === source ? 0 : 1 };
            });
            if (!changed) return { committed: false, changed: 0, beforeSource };
            const projectRoot = this.fsPath(request.projectRootUri);
            this.queueEditCommit(projectRoot, '字幕の表示設定を変更', [captionsPath]);
            return { committed: false, changed, beforeSource };
        });
    }

    private replaceCaptionDisplayPolicy(source: string, policy: ReturnType<typeof validateCaptionDisplayPolicy>): string {
        const first = source.search(/\S/u);
        if (first < 0) throw new Error(t('annotationscommon.akariAnnotationsService.error.captionsJsonEmpty'));
        const policyText = JSON.stringify(policy, null, 2);
        if (source[first] === '[') {
            const end = source.lastIndexOf(']');
            if (end < first) throw new Error(t('annotationscommon.akariAnnotationsService.error.captionsArrayNotClosed'));
            return `{\n  "display_policy": ${policyText.replace(/\n/gu, '\n  ')},\n  "captions": ${source.slice(first, end + 1)}\n}\n`;
        }
        const parsed = JSON.parse(source) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.rootCaptionsJsonMustBeObjectArray'));
        }
        const match = /(^[ \t]*)"display_policy"\s*:\s*\{/mu.exec(source);
        if (match) {
            const open = match.index + match[0].lastIndexOf('{');
            const close = this.matchingJsonObject(source, open);
            const indent = match[1];
            const replacement = policyText.replace(/\n/gu, `\n${indent}`);
            return source.slice(0, open) + replacement + source.slice(close + 1);
        }
        const captions = /(^[ \t]*)"captions"\s*:/mu.exec(source);
        if (!captions) throw new Error(t('annotationscommon.akariAnnotationsService.error.captionsKeyNotFound'));
        const indent = captions[1];
        const replacement = policyText.replace(/\n/gu, `\n${indent}`);
        return source.slice(0, captions.index) + `${indent}"display_policy": ${replacement},\n` + source.slice(captions.index);
    }

    private matchingJsonObject(source: string, open: number): number {
        let depth = 0; let inString = false; let escaped = false;
        for (let index = open; index < source.length; index++) {
            const char = source[index];
            if (inString) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') inString = false; continue; }
            if (char === '"') inString = true;
            else if (char === '{') depth++;
            else if (char === '}' && --depth === 0) return index;
        }
        throw new Error(t('annotationscommon.akariAnnotationsService.error.displayPolicyObjectNotClosed'));
    }

    async reorderCuts(request: ReorderCutsRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = reorderCutsInSource(source, request.fromIndex, request.toIndex);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップの順序を入れ替え') };
    }

    async moveCut(request: MoveCutRequest): Promise<MoveCutResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const moved = moveCutAndPruneTracksInSource(
            source, request.cutIndex, request.at, request.track, request.trackState, request.pruneTrackIds
        );
        await this.writeProjectFileGuarded(editPath, moved.source);
        return {
            committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップを移動'),
            ...(moved.prunedTracks ? { prunedTracks: moved.prunedTracks } : {})
        };
    }

    async setCutAtValues(request: SetCutAtValuesRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setCutAtValuesInSource(source, request.entries);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップ間の空白を詰める') };
    }

    async shiftCaption(request: ShiftCaptionRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: shiftCaptionLine(source, request.captionId, request.deltaStart, request.deltaEnd)
            }), { refreshAnchors: true });
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '字幕のタイミングを調整') };
        });
    }

    async setCaptionTiming(request: SetCaptionTimingRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: setCaptionTimingLine(source, request.captionId, request.start, request.end, request.timeDomain, request.edited)
            }), { refreshAnchors: true });
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '字幕のタイミングを調整') };
        });
    }

    async insertCaption(request: InsertCaptionRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: insertCaptionLine(source, request.caption)
            }), { create: true, refreshAnchors: true });
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), request.label ?? '字幕を複製') };
        });
    }

    async removeCaption(request: RemoveCaptionRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            await this.updateCaptionFile(captionsPath, source => ({
                next: removeCaptionLine(source, request.captionId)
            }), { refreshAnchors: true, removedId: request.captionId });
            return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '字幕の複製を取り消し') };
        });
    }

    async splitCaption(request: SplitCaptionRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            const projectRoot = this.fsPath(request.projectRootUri);
            await this.updateCaptionFile(captionsPath, source => ({
                next: splitCaptionLine(source, request.captionId, request.wordIndex, request.newCaptionId)
            }), { refreshAnchors: true });
            const label = '字幕を分割';
            this.queueEditCommit(projectRoot, label, [captionsPath]);
            return { committed: false };
        });
    }

    async mergeCaptions(request: MergeCaptionsRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.captionsUri, request?.projectRootUri);
        const captionsPath = this.fsPath(request.captionsUri);
        return this.captionWrites.run(captionsPath, async () => {
            const projectRoot = this.fsPath(request.projectRootUri);
            await this.updateCaptionFile(captionsPath, source => ({
                next: mergeCaptionLines(source, request.captionIds)
            }), { refreshAnchors: true });
            const label = '字幕を結合';
            this.queueEditCommit(projectRoot, label, [captionsPath]);
            return { committed: false };
        });
    }

    async moveOverlay(request: MoveOverlayRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = moveOverlayInSource(source, request.overlayId, request.start, request.track, request.trackState);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'オーバーレイを移動') };
    }

    async resizeOverlay(request: ResizeOverlayRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = resizeOverlayInSource(source, request.overlayId, request.duration);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'オーバーレイの尺を変更') };
    }

    async splitCut(request: SplitCutRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = splitCutInSource(source, request.cutIndex, request.atSeconds);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップを分割') };
    }

    async deleteCut(request: DeleteCutRequest): Promise<DeleteCutResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const { source: updated, removedText } = deleteCutInSource(source, request.cutIndex);
        await this.writeProjectFileGuarded(editPath, updated);
        const committed = await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップを削除');
        return { committed, removedText };
    }

    async insertCut(request: InsertCutRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = insertCutInSource(source, request.cutIndex, request.elementText);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'クリップを挿入') };
    }

    async applyCutRanges(request: ApplyCutRangesRequest): Promise<ApplyCutRangesResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const beforeSource = await fs.readFile(editPath, 'utf8');
        if (request.ranges.length === 0) return { committed: false, removedFrames: 0, beforeSource, warnings: [] };
        let cutInput = beforeSource;
        const motionBags = new Map<string, unknown>();
        const anchors = new Map<string, unknown>();
        if (detectEditVersion(beforeSource) === 2) {
            const edit = JSON.parse(beforeSource) as { tracks?: Array<{ items?: unknown[] }> };
            const collect = (items: unknown[]): void => {
                for (const value of items) {
                    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
                    const item = value as { id?: unknown; anchor?: unknown; items?: unknown[] };
                    if (typeof item.id === 'string' && Object.prototype.hasOwnProperty.call(item, 'anchor')) {
                        anchors.set(item.id, item.anchor);
                    }
                    if (Array.isArray(item.items)) collect(item.items);
                }
            };
            for (const track of edit.tracks ?? []) if (Array.isArray(track.items)) collect(track.items);
            if (anchors.size > 0) {
                // applyCutRanges が通る readEditV2 の exact-key 検査は anchor を未定義キーとして throw し、
                // 後段の refreshItemAnchors へ到達できない。正本の射影で一時退避してからカットを適用する。
                const anchorFree = withoutItemAnchors(edit);
                cutInput = `${JSON.stringify(anchorFree, null, 2)}\n`;
            }
            const cutDocument = JSON.parse(cutInput) as EditV2Document;
            const motionPaths = cutMotionReferencePaths(cutDocument);
            await Promise.all(motionPaths.map(async path => {
                try {
                    motionBags.set(path, JSON.parse(await fs.readFile(join(dirname(editPath), path), 'utf8')));
                } catch {
                    // A sliced item with an unreadable bag is rejected before any write.
                }
            }));
            if (motionPaths.length) cutInput = `${JSON.stringify(hydrateCutMotionReferences(cutDocument, motionBags), null, 2)}\n`;
        }
        // edit-store の読み取り専用 CutRange 型は kind を消費しないため、サービス境界だけで吸収する。
        const applied = applyCutRangesToSource(cutInput, request.ranges as unknown as CutRange[], {});
        if (anchors.size > 0) {
            const cutEdit = JSON.parse(applied.source) as { tracks?: Array<{ items?: unknown[] }> };
            const restore = (items: unknown[]): void => {
                for (const value of items) {
                    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
                    const item = value as { id?: unknown; anchor?: unknown; items?: unknown[] };
                    if (typeof item.id === 'string') {
                        if (anchors.has(item.id)) item.anchor = anchors.get(item.id);
                    }
                    if (Array.isArray(item.items)) restore(item.items);
                }
            };
            for (const track of cutEdit.tracks ?? []) if (Array.isArray(track.items)) restore(track.items);
            applied.source = `${JSON.stringify(cutEdit, null, 2)}\n`;
        }
        let updated = applied.source;
        if (detectEditVersion(updated) === 2) {
            try {
                const captionsRaw = JSON.parse(await fs.readFile(timelineCaptionsPath(editPath), 'utf8')) as unknown;
                const refreshed = refreshItemAnchors(
                    JSON.parse(updated) as EditableEditV2,
                    toAnchorCaptions(captionsRaw)
                );
                for (const warning of refreshed.warnings) {
                    console.warn(`[akari-annotations] item anchor ${warning.id}: ${warning.reason}`);
                }
                updated = `${JSON.stringify(refreshed.edit, null, 2)}\n`;
            } catch (error) {
                const code = error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined;
                if (code !== 'ENOENT') console.warn('[akari-annotations] captions.json のアンカー更新をスキップしました。', error);
            }
        }
        let motionWrites: Array<{ path: string; group: string; itemId: string; points: readonly Record<string, unknown>[] }> = [];
        if (detectEditVersion(updated) === 2) {
            const restored = restoreUncutMotionReferences(JSON.parse(beforeSource) as EditV2Document,
                JSON.parse(updated) as EditV2Document, motionBags);
            const distribution = prepareV2KeyframeDistribution(restored);
            updated = `${JSON.stringify(distribution.document, null, 2)}\n`;
            motionWrites = distribution.writes;
        }
        if (JSON.stringify(JSON.parse(updated)) === JSON.stringify(JSON.parse(beforeSource))) {
            return { committed: false, removedFrames: applied.removedFrames, beforeSource, warnings: applied.warnings };
        }
        for (const warning of applied.warnings) console.warn(`[akari-annotations] ${warning}`);
        if (motionWrites.length) {
            await this.writeCutWithMotion(editPath, updated, motionWrites);
        } else await this.writeProjectFileGuarded(editPath, updated);
        const projectRoot = this.fsPath(request.projectRootUri);
        this.queueEditCommit(projectRoot, request.label, [editPath]);
        return { committed: false, removedFrames: applied.removedFrames, beforeSource, warnings: applied.warnings };
    }

    private async writeCutWithMotion(editPath: string, editSource: string,
        writes: readonly { path: string; group: string; itemId: string; points: readonly Record<string, unknown>[] }[]): Promise<void> {
        const projectDir = dirname(editPath);
        const originals = new Map<string, string | undefined>();
        const candidates: Record<string, string> = {};
        for (const write of writes) {
            if (!(write.path in candidates)) {
                let previous: string | undefined;
                try { previous = await fs.readFile(join(projectDir, write.path), 'utf8'); }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                }
                originals.set(write.path, previous);
                let bag: { version: number; group: string; items: Record<string, unknown> };
                try {
                    bag = previous ? JSON.parse(previous) as typeof bag
                        : { version: 0, group: write.group, items: {} };
                } catch {
                    throw new Error('動きの記録の袋を読み込めないため、カットできません。');
                }
                if (!bag || typeof bag !== 'object' || bag.version !== 0 || bag.group !== write.group
                    || !bag.items || typeof bag.items !== 'object' || Array.isArray(bag.items)) {
                    throw new Error('動きの記録の袋を読み込めないため、カットできません。');
                }
                candidates[write.path] = serializeMotion(bag);
            }
            const bag = JSON.parse(candidates[write.path]) as { version: 0; group: string; items: Record<string, unknown> };
            bag.items[write.itemId] = structuredClone(write.points);
            candidates[write.path] = serializeMotion(bag);
        }
        candidates[basename(editPath)] = editSource;
        for (const name of Object.keys(candidates)) this.client?.onWillWrite(URI.fromFilePath(join(projectDir, name)).toString());
        try {
            await this.deferredLintBaseline.begin(projectDir, Object.keys(candidates));
            await writeProjectFilesGuarded(projectDir, candidates, {
                appVersion: await this.shellWriterVersion(),
                onDidWrite: (filePath, text) => this.notifyDidWrite(filePath, text),
                onLintResult: result => this.notifyDeferredLint(projectDir, result)
            });
        } catch (error) {
            for (const [path, original] of originals) {
                if (original === undefined) await fs.rm(join(projectDir, path), { force: true });
                else await writeAtomic(join(projectDir, path), original);
            }
            throw error;
        }
    }

    async restoreCutRange(request: RestoreCutRangeRequest): Promise<RestoreCutRangeResponse> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const result = restoreCutRangeInSource(source, request.range);
        if (!result.restored) return { restored: false, reason: result.reason };
        let updated = result.source;
        if (detectEditVersion(updated) === 2) {
            try {
                const captionsRaw = JSON.parse(await fs.readFile(timelineCaptionsPath(editPath), 'utf8')) as unknown;
                const refreshed = refreshItemAnchors(JSON.parse(updated) as EditableEditV2, toAnchorCaptions(captionsRaw));
                updated = `${JSON.stringify(refreshed.edit, null, 2)}\n`;
            } catch (error) {
                const code = error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined;
                if (code !== 'ENOENT') throw error;
            }
        }
        await this.writeProjectFileGuarded(editPath, updated);
        const root = this.fsPath(request.projectRootUri);
        this.queueEditCommit(root, request.label, [editPath]);
        return { restored: true };
    }

    async insertOverlay(request: InsertOverlayRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = insertOverlayInSource(source, request.overlay);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'オーバーレイを複製') };
    }

    async removeOverlay(request: RemoveOverlayRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = removeOverlayInSource(source, request.overlayId);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), 'オーバーレイの複製を取り消し') };
    }

    async moveLayer(request: MoveLayerRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = moveLayerInSource(
            source, request.layerId, request.t, request.duration, request.track, request.trackState
        );
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '素材を移動') };
    }

    async removeLayer(request: RemoveLayerRequest): Promise<RemoveLayerResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const { source: updated, removedText, layerIndex } = deleteLayerByIdInSource(source, request.layerId);
        await this.writeProjectFileGuarded(editPath, updated);
        const committed = await this.commitWrite(this.fsPath(request.projectRootUri), '素材を削除');
        return { committed, removedText, layerIndex };
    }

    async insertLayer(request: InsertLayerRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = insertLayerInSource(source, request.layerIndex, request.elementText);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '素材を挿入') };
    }

    async moveSfx(request: MoveSfxRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = moveSfxInSource(source, request.sfxIndex, request.t, request.track, request.trackState);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップを移動') };
    }

    async trimSfx(request: TrimSfxRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = trimSfxInSource(source, request.sfxIndex, request.in, request.out, request.t);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップをトリム') };
    }

    async removeSfx(request: RemoveSfxRequest): Promise<RemoveSfxResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const { source: updated, removedText } = deleteSfxInSource(source, request.sfxIndex);
        await this.writeProjectFileGuarded(editPath, updated);
        const committed = await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップを削除');
        return { committed, removedText, sfxIndex: request.sfxIndex };
    }

    async insertSfx(request: InsertSfxRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = insertSfxInSource(source, request.sfxIndex, request.elementText);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声クリップを挿入') };
    }

    private captionCommandPath(request: { projectRootUri: string; editUri?: string; captionsUri?: string }):
        { root: string; captionsName: string; editName: string } {
        const projectRoot = this.fsPath(request.projectRootUri);
        const editPath = request.editUri ? timelineEditPath(projectRoot, request.editUri)
            : request.captionsUri ? timelineEditPathForCaptions(this.fsPath(request.captionsUri), projectRoot)
                : timelineEditPath(projectRoot);
        const root = dirname(editPath);
        const captionsPath = request.captionsUri ? this.fsPath(request.captionsUri) : timelineCaptionsPath(editPath);
        this.requireWriteRequest(URI.fromFilePath(captionsPath).toString(), request.projectRootUri);
        if (relative(resolve(timelineEditPathForCaptions(captionsPath, projectRoot)), resolve(editPath)) !== '')
            throw new Error(t('annotationscommon.akariAnnotationsService.error.editDataCaptionsDoNotMatch'));
        return { root, captionsName: basename(captionsPath), editName: basename(editPath) };
    }

    private async runCaptionCommand(request: { projectRootUri: string; editUri?: string; captionsUri?: string;
        expectedHashes?: { edit?: string | null; captions?: string | null } },
        operation: (root: string, options: CaptionWriteOptions) => Promise<{
            written: string[]; notices: string[]; changed: string[]; recovered?: string;
            before: Record<string, { hash: string | null; text: string | null }>;
            after: Record<string, { hash: string | null; text: string | null }>;
            items?: unknown[]; diff?: unknown[] }>): Promise<CaptionCommandResult> {
        const { root, captionsName, editName } = this.captionCommandPath(request);
        const expectedHashes: Record<string, string | null> = {};
        if (request.expectedHashes && Object.prototype.hasOwnProperty.call(request.expectedHashes, 'captions'))
            expectedHashes[captionsName] = request.expectedHashes.captions ?? null;
        if (request.expectedHashes && Object.prototype.hasOwnProperty.call(request.expectedHashes, 'edit'))
            expectedHashes[editName] = request.expectedHashes.edit ?? null;
        return this.captionWrites.run(join(root, captionsName), async () => {
            try {
                const result = await operation(root, {
                    expectedHashes, files: { captions: captionsName, edit: editName },
                    appVersion: await this.shellWriterVersion(),
                    onWillWrite: path => { this.client?.onWillWrite(URI.fromFilePath(path).toString()); },
                    onDidWrite: (path, text) => this.notifyDidWrite(path, text),
                    onLintResult: lint => this.client?.onLintResult({
                        projectRootUri: request.projectRootUri, pass: lint.pass, errors: lint.errors,
                        writtenFiles: [captionsName], findings: lint.findings
                    })
                });
                return { ok: true, ...result };
            } catch (error) {
                if (error instanceof ConflictError) return { ok: false, conflict: true, files: error.files, message: error.message };
                if (error instanceof CaptionsInvalidError) return { ok: false, invalid: true,
                    diagnostics: error.diagnostics, message: error.message };
                throw error;
            }
        });
    }

    async applyCaptionStyle(request: ApplyCaptionStyleRequest): Promise<CaptionCommandResult> {
        const input = this.safeCaptionCommandInput(request.input);
        return this.runCaptionCommand(request, (root, options) => applyCaptionStyleWrite(root, input, options));
    }

    private safeCaptionCommandInput<T>(input: T): T {
        const safe = { ...(input as object) } as Record<string, unknown>;
        for (const name of ['legacy', 'catalog', 'captions', 'edit', 'assetReferences']) delete safe[name];
        return safe as T;
    }

    async clearCaptionStyle(request: ClearCaptionStyleRequest): Promise<CaptionCommandResult> {
        const input = this.safeCaptionCommandInput(request.input);
        return this.runCaptionCommand(request, (root, options) => clearCaptionStyleWrite(root, input, options));
    }

    async reapplyCaptionStyle(request: ReapplyCaptionStyleRequest): Promise<CaptionCommandResult> {
        const input = this.safeCaptionCommandInput(request.input);
        const entries = input.styles.entries;
        const styles = { lookup: (source: Record<string, unknown>) => entries.find(entry =>
            entry.source.kind === source.kind && entry.source.id === source.id
            && (entry.source.uid === undefined || entry.source.uid === source.uid)) };
        return this.runCaptionCommand(request, (root, options) => reapplyCaptionStyleWrite(root,
            { ...input, styles }, options));
    }

    async setCaptionSize(request: SetCaptionSizeRequest): Promise<CaptionCommandResult> {
        const input = this.safeCaptionCommandInput(request.input);
        return this.runCaptionCommand(request, (root, options) => setCaptionSizeWrite(root, input, options));
    }

    async migrateCaptionLook(request: MigrateCaptionLookRequest): Promise<CaptionCommandResult> {
        const input = this.safeCaptionCommandInput(request.input);
        return this.runCaptionCommand(request, (root, options) => applyCaptionLookMigration(root,
            { ...options, dryRun: input.dryRun }));
    }

    async recoverInterruptedWrite(request: { projectRootUri: string }): Promise<{ notice?: string }> {
        if (!request?.projectRootUri) throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyWriteBackDestination'));
        const root = this.fsPath(request.projectRootUri);
        if (!(await fs.stat(root)).isDirectory()) throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyWriteBackDestination'));
        this.requireWriteRequest(URI.fromFilePath(join(root, 'edit.json')).toString(), request.projectRootUri);
        const detail = await recoverInterruptedProjectWriteDetailed(root);
        if (!detail) return {};
        const notices = [
            ...(detail.broken ? [t('annotationscommon.akariAnnotationsService.recovery.broken')] : []),
            ...(detail.restored.length ? [t('annotationscommon.akariAnnotationsService.recovery.restored', {
                files: detail.restored.join(t('annotationscommon.akariAnnotationsService.recovery.fileSeparator'))
            })] : !detail.broken ? [t('annotationscommon.akariAnnotationsService.recovery.interrupted')] : []),
            ...detail.preserved.map(file => t('annotationscommon.akariAnnotationsService.recovery.preserved', { file })),
            ...detail.missing.map(file => t('annotationscommon.akariAnnotationsService.recovery.missing', { file }))
        ];
        return { notice: !detail.broken && !detail.restored.length && !detail.preserved.length && !detail.missing.length
            ? t('annotationscommon.akariAnnotationsService.recovery.unchanged')
            : notices.join(t('annotationscommon.akariAnnotationsService.recovery.sentenceSeparator')) };
    }

    /** Caption snapshots commit with both expected hashes when the edit file changes with them. */
    async writeEditSnapshot(request: WriteEditSnapshotRequest): Promise<WriteBackResult> {
        if (typeof request.captionsSource !== 'string' && !request.removeCaptions) return this.writeEditSnapshotUnlocked(request);
        const captionsPath = this.fsPath(request.captionsUri ?? URI.fromFilePath(
            timelineCaptionsPath(this.fsPath(request.editUri))).toString());
        return this.captionWrites.run(captionsPath, () => this.writeEditSnapshotUnlocked(request));
    }

    private async writeEditSnapshotUnlocked(request: WriteEditSnapshotRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        if (typeof request.editSource !== 'string' && typeof request.captionsSource !== 'string') {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.thereNothingWriteBack'));
        }
        const editPath = timelineEditPath(this.fsPath(request.projectRootUri), request.editUri);
        const projectDir = dirname(editPath);
        const captionsName = basename(timelineCaptionsPath(editPath));
        if (request.removeCaptions && (typeof request.captionsSource === 'string'
            || typeof request.expectedHashes?.captions !== 'string' || typeof request.expectedHashes.edit !== 'string')) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.thereNothingWriteBack'));
        }
        const candidates: Record<string, string> = {};
        if (typeof request.editSource === 'string') {
            assertNoCamelCaseTransitionOut(request.editSource);
            candidates[basename(editPath)] = request.editSource;
        }
        if (typeof request.captionsSource === 'string') {
            const captionsPath = request.captionsUri ? this.fsPath(request.captionsUri) : timelineCaptionsPath(editPath);
            if (relative(resolve(captionsPath), resolve(timelineCaptionsPath(editPath))) !== '') {
                throw new Error(t('annotationscommon.akariAnnotationsService.error.editDataCaptionsDoNotMatch'));
            }
            timelineEditPathForCaptions(captionsPath, this.fsPath(request.projectRootUri));
            candidates[basename(captionsPath)] = request.captionsSource;
        }
        if (typeof request.captionsSource === 'string') {
            return this.writeCaptionSnapshot(projectDir, basename(editPath), basename(timelineCaptionsPath(editPath)),
                candidates, request);
        }
        if (request.expectedHashes === undefined) for (const name of Object.keys(candidates)) {
            this.client?.onWillWrite(URI.fromFilePath(join(projectDir, name)).toString());
        }
        const notifyLint = (result: { pass: boolean; errors: string[]; findings: Array<{
            severity?: string; message?: string; check?: string; path?: string;
            range?: { start?: number; end?: number }; preexisting?: boolean }> }) => this.client?.onLintResult({
            projectRootUri: URI.fromFilePath(projectDir).toString(), pass: result.pass, errors: result.errors,
            writtenFiles: Object.keys(candidates), findings: result.findings
        });
        if (request.expectedHashes !== undefined) {
            await captureProjectLintBaseline(projectDir);
            try {
                const files: Record<string, { next: string | null; expectedHash?: string | null }> = {
                    [basename(editPath)]: { next: candidates[basename(editPath)], expectedHash: request.expectedHashes.edit }
                };
                if (request.expectedHashes.captions !== undefined) {
                    files[captionsName] = { next: null, expectedHash: request.expectedHashes.captions };
                }
                await writeProjectFilesTransactional(projectDir, { label: 'edit-snapshot', files }, {
                    ...(request.removeCaptions ? { prepareCommit: async () => async () => {
                        await fs.unlink(join(projectDir, captionsName));
                    }, writeUnchanged: true } : {}),
                    onWillWrite: path => this.client?.onWillWrite(URI.fromFilePath(path).toString()),
                    onDidWrite: async (path, text, name) => {
                        if (name === basename(editPath)) await writeSavedByStamp(projectDir, await this.shellWriterVersion());
                        this.notifyDidWrite(path, text);
                    } });
            } catch (error) {
                if (error instanceof ConflictError) return { committed: false, conflict: true,
                    files: error.files, message: error.message };
                throw error;
            }
            scheduleProjectLint(projectDir, { onLintResult: notifyLint });
            return { committed: false };
        }
        await writeProjectFilesGuarded(projectDir, candidates, {
            appVersion: await this.shellWriterVersion(),
            onDidWrite: (filePath, text) => this.notifyDidWrite(filePath, text),
            onLintResult: notifyLint
        });
        return { committed: false };
    }

    async snapshotEditHistory(request: EditHistoryProjectRequest & { label: string }): Promise<EditHistoryEntry | null> {
        if (!request?.projectRootUri || typeof request.label !== 'string') throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyWhereSaveHistory'));
        return snapshotHistory({ projectDir: this.fsPath(request.projectRootUri), label: request.label });
    }

    async listEditHistory(request: EditHistoryProjectRequest): Promise<EditHistoryEntry[]> {
        if (!request?.projectRootUri) throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyWhereSaveHistory'));
        return listHistory(this.fsPath(request.projectRootUri));
    }

    async restoreEditHistory(request: RestoreEditHistoryRequest): Promise<{ restored: EditHistoryEntry; snapshot: EditHistoryEntry | null }> {
        if (!request?.projectRootUri || !request.id) throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyHistoryEntryRestore'));
        const projectDir = this.fsPath(request.projectRootUri);
        return this.captionWrites.run(join(projectDir, 'captions.json'), async () => {
            const entry = (await listHistory(projectDir)).find(item => item.id === request.id);
            const originals = new Map(await Promise.all((entry?.files ?? []).map(async name =>
                [name, writeHash(await readWriteSource(join(projectDir, name)))] as const)));
            return restoreHistory(projectDir, request.id, {
                write: async candidates => {
                    const files = Object.fromEntries(Object.entries(candidates).map(([name, next]) => {
                        if (!originals.has(name)) throw new ConflictError([name]);
                        return [name, { next, expectedHash: originals.get(name)! }];
                    }));
                    await this.writeCaptionTransaction(projectDir, 'restore-history', files);
                }
            });
        });
    }

    private async writeCaptionSnapshot(projectDir: string, editName: string, captionsName: string,
        candidates: Record<string, string>, request: WriteEditSnapshotRequest): Promise<WriteBackResult> {
        const editHash = request.expectedHashes?.edit !== undefined
            ? request.expectedHashes.edit
            : editName in candidates ? writeHash(request.editBaseSource ?? await readWriteSource(join(projectDir, editName))) : undefined;
        const path = join(projectDir, captionsName);
        const snapshot = request.captionsBaseSource;
        let hash = request.expectedHashes?.captions !== undefined ? request.expectedHashes.captions
            : snapshot === undefined ? writeHash(await readWriteSource(path)) : projectFileHash(snapshot);
        let next = candidates[captionsName];
        let before = snapshot;
        for (let attempt = 1; ; attempt++) {
            const files: Record<string, CaptionFileWrite> = { [captionsName]: { expectedHash: hash, next } };
            if (editHash !== undefined) files[editName] = { expectedHash: editHash, next: candidates[editName] ?? null };
            const captionSnapshot = request.captionSnapshot && before !== undefined
                ? this.extendCaptionSnapshot(request.captionSnapshot, before, next, captionsName)
                : undefined;
            try {
                await this.writeCaptionTransaction(projectDir, 'caption-snapshot', files, {
                    draft: request.captionDraft && !(editName in candidates),
                    writeUnchanged: request.expectedHashes === undefined && snapshot === undefined
                });
                return { committed: false, ...(captionSnapshot ? { captionSnapshot } : {}) };
            } catch (error) {
                if (!(error instanceof ConflictError)) throw error;
                if (attempt < CAPTION_WRITE_ATTEMPTS && snapshot !== undefined && !(editName in candidates)
                    && error.files.every(name => name === captionsName)) {
                    const latest = await readWriteSource(path);
                    if (latest !== null) {
                        try {
                            next = rebaseCaptionSource(snapshot, candidates[captionsName], latest, captionsName);
                            if (request.lintRebasedCaptions && next !== candidates[captionsName]) {
                                // The preview already linted its candidate. Compare new errors only
                                // when the merge produced different bytes.
                                const lint = await lintProjectCandidates(projectDir, { [captionsName]: next });
                                if (lint.errors.length) {
                                    const { errors } = await lintProjectCandidates(projectDir, { [captionsName]: latest });
                                    const remaining = new Map<string, number>();
                                    for (const issue of errors) remaining.set(issue, (remaining.get(issue) ?? 0) + 1);
                                    for (const issue of lint.errors) {
                                        const count = remaining.get(issue) ?? 0;
                                        if (!count) throw new Error(issue);
                                        remaining.set(issue, count - 1);
                                    }
                                }
                            }
                            hash = projectFileHash(latest);
                            before = latest;
                            continue;
                        } catch (rebaseError) {
                            if (!(rebaseError instanceof ConflictError || rebaseError instanceof SyntaxError)) throw rebaseError;
                        }
                    }
                }
                return { committed: false, conflict: true, files: error.files, message: error.message };
            }
        }
    }

    private extendCaptionSnapshot(previous: true | CaptionWriteSnapshot, before: string,
        after: string, name: string): CaptionWriteSnapshot {
        const original = previous === true ? before : previous.after === before ? previous.before
            : rebaseCaptionSource(previous.after, previous.before, before, name);
        return { before: original, after };
    }

    private async updateCaptionFile<T>(path: string, plan: (source: string) => { next: string | null; value?: T },
        options: { draft?: boolean; create?: boolean; refreshAnchors?: boolean; removedId?: string;
            readDependency?: { name: string; source: string | null };
            captionSnapshot?: true | CaptionWriteSnapshot } = {}): Promise<{
                beforeSource: string; value?: T; captionSnapshot?: CaptionWriteSnapshot
            }> {
        const name = basename(path);
        const projectDir = dirname(path);
        const before = options.create ? await readWriteSource(path) : await fs.readFile(path, 'utf8');
        const original = plan(before ?? EMPTY_CAPTIONS);
        let current = before;
        let result = original;
        for (let attempt = 1; ; attempt++) {
            const related = options.refreshAnchors && result.next !== null
                ? await this.planCaptionAnchorRefresh(path, result.next, options.removedId) : undefined;
            const dependencies: Record<string, CaptionFileWrite> = {};
            if (related) dependencies[related.name] = related.file;
            if (options.readDependency) dependencies[options.readDependency.name] = {
                expectedHash: writeHash(options.readDependency.source), next: null
            };
            const hash = writeHash(current);
            const beforeSource = current ?? EMPTY_CAPTIONS;
            const captionSnapshot = options.captionSnapshot
                ? this.extendCaptionSnapshot(options.captionSnapshot, beforeSource, result.next ?? beforeSource, name)
                : undefined;
            try {
                if (result.next === null) {
                    await this.writeCaptionTransaction(projectDir, 'caption-edit', {
                        [name]: { expectedHash: hash, next: result.next }, ...dependencies
                    }, { draft: options.draft });
                } else {
                    await this.writeProjectFileGuarded(path, result.next,
                        { expectedHash: hash, draft: options.draft, dependencies });
                }
                return { beforeSource, value: result.value, captionSnapshot };
            } catch (error) {
                if (!(error instanceof ConflictError) || attempt >= CAPTION_WRITE_ATTEMPTS
                    || options.readDependency && error.files.includes(options.readDependency.name)) throw error;
                current = await readWriteSource(path);
                if (current === null) throw error;
                const base = before ?? EMPTY_CAPTIONS;
                try {
                    rebaseCaptionSource(base, original.next ?? base, current, name, true);
                    result = plan(current);
                    // An operation can touch a field that was already at the requested value in the first read.
                    rebaseCaptionSource(current, result.next ?? current, base, name, true);
                } catch {
                    throw error;
                }
            }
        }
    }

    private async writeCaptionTransaction(projectDir: string, label: string, files: Record<string, CaptionFileWrite>,
        { draft = false, writeUnchanged = true }: { draft?: boolean; writeUnchanged?: boolean } = {}): Promise<void> {
        const writes = Object.keys(files).filter(name => files[name].next !== null);
        for (const name of writes) {
            if (name.startsWith('edit.')) assertNoCamelCaseTransitionOut(files[name].next!);
        }
        if (!draft && writes.length) {
            await this.deferredLintBaseline.begin(projectDir, writes);
            await captureProjectLintBaseline(projectDir);
        }
        const result = await writeProjectFilesTransactional(projectDir, { files, label }, {
            waitTimeoutMs: CAPTION_LOCK_WAIT_MS, writeUnchanged,
            onRecovered: notice => console.warn(notice),
            onWillWrite: path => this.client?.onWillWrite(URI.fromFilePath(path).toString()),
            onDidWrite: async (path, content, name) => {
                if (name.startsWith('edit.')) await writeSavedByStamp(projectDir, await this.shellWriterVersion());
                this.notifyDidWrite(path, content);
            }
        });
        if (!draft && result.written.length) {
            scheduleProjectLint(projectDir, { onLintResult: lint => this.notifyDeferredLint(projectDir, lint) });
        }
    }

    private async notifyDeferredLint(projectDir: string, result: EditLintGateResult): Promise<void> {
        const writtenFiles = this.deferredLintBaseline.writtenFiles(projectDir);
        let blame: Awaited<ReturnType<DeferredLintBaseline['finish']>>;
        try {
            blame = await this.deferredLintBaseline.finish(projectDir, result);
        } catch (error) {
            console.warn('[akari-annotations] 保存後の指摘比較に失敗しました。', error);
            blame = { writtenFiles };
        }
        if (!blame) return;
        this.client?.onLintResult({
            projectRootUri: URI.fromFilePath(projectDir).toString(), pass: result.pass,
            errors: result.errors, findings: result.findings, ...blame
        });
    }

    protected requireWriteRequest(uri: string | undefined, projectRootUri: string | undefined): void {
        if (!uri || !projectRootUri) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotIdentifyWriteBackDestination'));
        }
        const target = this.fsPath(uri);
        const root = this.fsPath(projectRootUri);
        if (basename(target).startsWith('captions')) timelineEditPathForCaptions(target, root);
        else timelineEditPath(root, uri);
    }

    /**
     * 単一の編集操作を保存してから、
     * packages/edit-store の末尾 debounce でプロセス内 lint を走らせる。lint の失敗は
     * client 通知からフッター警告 + undo 導線として扱い、保存自体は fail-open で維持する。
     */
    protected async writeProjectFileGuarded(filePath: string, content: string,
        captionWrite?: { expectedHash: string | null; draft?: boolean;
            dependencies: Record<string, CaptionFileWrite> }): Promise<void> {
        const projectDir = dirname(filePath);
        if (captionWrite) {
            await this.writeCaptionTransaction(projectDir, 'caption-edit',
                { [basename(filePath)]: { expectedHash: captionWrite.expectedHash, next: content },
                    ...captionWrite.dependencies }, { draft: captionWrite.draft });
            return;
        }
        await this.deferredLintBaseline.begin(projectDir, [basename(filePath)]);
        this.client?.onWillWrite(URI.fromFilePath(filePath).toString());
        await writeProjectFilesGuarded(projectDir, { [basename(filePath)]: content }, {
            appVersion: await this.shellWriterVersion(),
            onDidWrite: (written, text) => this.notifyDidWrite(written, text),
            onLintResult: result => this.notifyDeferredLint(projectDir, result)
        });
    }

    private async planCaptionAnchorRefresh(captionsPath: string, next: string, removedId?: string):
        Promise<{ name: string; file: CaptionFileWrite } | undefined> {
        const editPath = timelineEditPathForCaptions(captionsPath, dirname(captionsPath));
        try {
            const source = await readWriteSource(editPath);
            let content: string | null = null;
            if (source !== null && detectEditVersion(source) === 2) {
                const parsed = JSON.parse(source);
                const edit = removedId ? removeStyleAttachedItems(parsed, removedId) : parsed;
                const refreshed = refreshItemAnchors(edit as EditableEditV2, toAnchorCaptions(JSON.parse(next)));
                for (const warning of refreshed.warnings) {
                    console.warn(`[akari-annotations] item anchor ${warning.id}: ${warning.reason}`);
                }
                if (edit !== parsed || refreshed.changes.length > 0) content = `${JSON.stringify(refreshed.edit, null, 2)}\n`;
            }
            return { name: basename(editPath), file: { expectedHash: writeHash(source), next: content } };
        } catch (error) {
            console.warn('[akari-annotations] 字幕保存後のアンカー更新をスキップしました。', error);
            return undefined;
        }
    }

    /**
     * atomic rename 完了の直後にフロントエンドへ全文つきで知らせる（onWillWrite の対）。
     * プレビュー拡張はこれを受けて file watcher を待たずに差分判定へ入る。
     * ここで投げても保存は完了済みなので、握りつぶして保存を維持する。
     */
    protected notifyDidWrite(filePath: string, content: string): void {
        try {
            this.client?.onDidWrite(URI.fromFilePath(filePath).toString(), content);
        } catch (error) {
            console.warn('[akari-annotations] onDidWrite の通知に失敗しました（保存は完了しています）。', error);
        }
    }

    /**
     * 編集 RPC は保存の臨界経路で commit しないため常に false を返す。
     * 字幕・edit の Git 記録は別キューで行い、応答時点の committed は false とする。
     * createAnnotation の承認ゲート記録と saveCanvas の記録は同期経路を維持する。
     * 書き出し経路の commit は本タスクのファイル境界外にあり、本タスクでは未実装。
     */
    protected commitWrite(_root: string, _message: string): boolean {
        return false;
    }

    private readonly pendingEditCommits = new Map<string, {
        paths: Set<string>; message: string; timer?: ReturnType<typeof setTimeout>; running: boolean;
        runningTask?: Promise<boolean>;
    }>();
    private stopping = false;

    async onStop(): Promise<void> {
        this.stopping = true;
        for (const pending of this.pendingEditCommits.values()) {
            if (pending.timer) clearTimeout(pending.timer);
            pending.timer = undefined;
        }
        for (const [root, pending] of this.pendingEditCommits) {
            while (pending.runningTask || pending.paths.size > 0) {
                if (pending.runningTask) await pending.runningTask.catch(() => false);
                else await this.flushEditCommit(root);
            }
        }
    }

    protected queueEditCommit(root: string, message: string, paths: string[]): void {
        let pending = this.pendingEditCommits.get(root);
        if (!pending) {
            pending = { paths: new Set(), message, running: false };
            this.pendingEditCommits.set(root, pending);
        }
        paths.forEach(path => pending!.paths.add(path));
        pending.message = message;
        if (pending.timer) clearTimeout(pending.timer);
        if (this.stopping) void this.flushEditCommit(root);
        else pending.timer = setTimeout(() => void this.flushEditCommit(root), 500);
    }

    private async flushEditCommit(root: string): Promise<void> {
        const pending = this.pendingEditCommits.get(root);
        if (!pending || pending.running) return;
        pending.timer = undefined;
        if (pending.paths.size === 0) return;
        const paths = [...pending.paths];
        const message = pending.message;
        pending.paths.clear();
        pending.running = true;
        try {
            pending.runningTask = this.commitIfOwnRoot(root, message, paths);
            await pending.runningTask;
        } catch (error) {
            console.warn('[akari-annotations] 編集の Git 記録に失敗しました。', error);
        } finally {
            pending.running = false;
            pending.runningTask = undefined;
            if (pending.paths.size > 0) {
                if (!this.stopping) {
                    if (pending.timer) clearTimeout(pending.timer);
                    pending.timer = setTimeout(() => void this.flushEditCommit(root), 500);
                }
            } else {
                this.pendingEditCommits.delete(root);
            }
        }
    }

    protected async recordGateEvent(root: string, reviewPath: string, annotationId: string, nudge = true): Promise<string> {
        const eventsDirectory = join(root, '.akari', 'events');
        await fs.mkdir(eventsDirectory, { recursive: true });
        const occurredAt = new Date().toISOString();
        const id = `${occurredAt.replace(/[:.]/g, '-')}-annotation-created-${Math.random().toString(36).slice(2, 8)}`;
        const event = {
            version: 1,
            id,
            type: 'annotation-created',
            occurredAt,
            path: relative(root, reviewPath).split(sep).join('/'),
            annotationId,
            ...(nudge === false ? { nudge: false } : {})
        };
        const eventPath = join(eventsDirectory, `${id}.json`);
        await this.writeAtomic(eventPath, `${JSON.stringify(event, null, 2)}\n`);
        return eventPath;
    }

    protected async commitIfOwnRoot(root: string, message: string, contractPaths: string[]): Promise<boolean> {
        if (!(await this.isOwnRoot(root))) {
            return false;
        }
        const relativePaths = contractPaths.map(filePath => relative(root, filePath).split(sep).join('/'));
        await this.runGit(root, ['add', '--', ...relativePaths]);
        const { stdout } = await this.runGit(root, ['status', '--porcelain', '--', ...relativePaths]);
        if (!stdout.trim()) {
            return false;
        }
        await this.runGit(root, [
            '-c', 'user.name=AKARI Video',
            '-c', 'user.email=local@akari.video',
            'commit', '-m', message, '--', ...relativePaths
        ]);
        return true;
    }

    protected async isOwnRoot(root: string): Promise<boolean> {
        try {
            const { stdout: inside } = await this.runGit(root, ['rev-parse', '--is-inside-work-tree']);
            if (inside.trim() !== 'true') {
                return false;
            }
            const { stdout: toplevel } = await this.runGit(root, ['rev-parse', '--show-toplevel']);
            const [top, target] = await Promise.all([fs.realpath(toplevel.trim()), fs.realpath(root)]);
            return top === target;
        } catch {
            return false;
        }
    }

    protected async runGit(root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
        return execFileAsync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    }

    protected async withReviewLock<T>(reviewPath: string, operation: () => Promise<T>): Promise<T> {
        const lockPath = `${reviewPath}.lock`;
        await fs.mkdir(dirname(reviewPath), { recursive: true });
        for (let attempt = 0; ; attempt++) {
            try {
                await fs.mkdir(lockPath);
                break;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                try {
                    const lock = await fs.stat(lockPath);
                    if (Date.now() - lock.mtimeMs > 60_000) {
                        await fs.rmdir(lockPath);
                        continue;
                    }
                } catch (inspectError) {
                    if ((inspectError as NodeJS.ErrnoException).code !== 'ENOENT') throw inspectError;
                    continue;
                }
                if (attempt >= 1200) {
                    throw new Error(t('annotationscommon.akariAnnotationsService.error.anotherProcessWritingReviewJson', { lockPath: String(lockPath) }));
                }
                await new Promise(resolve => setTimeout(resolve, 25));
            }
        }
        try {
            return await operation();
        } finally {
            await fs.rmdir(lockPath);
        }
    }

    protected async readReviewForWrite(reviewPath: string, allowMissing = false): Promise<string> {
        let source: string;
        try {
            source = await fs.readFile(reviewPath, 'utf8');
        } catch (error) {
            if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return emptyReviewSource();
            throw error;
        }
        const raw = JSON.parse(source) as { version?: unknown; annotations?: unknown[] };
        if (!raw || !Array.isArray(raw.annotations)) throw new Error(t('annotationscommon.akariAnnotationsService.error.reviewJsonHasNoAnnotationsArray'));
        if (Number.isInteger(raw.version) && (raw.version as number) > 0) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.reviewJsonVersionUsesNewerFormatUpdate', { version: String(raw.version) }));
        }
        return source;
    }

    protected async maximumRecordedAnnotationNumber(projectRoot: string): Promise<number> {
        let maximum = 0;
        for (const [directory, manifestName] of [
            [join(projectRoot, 'review', 'sessions'), 'session.json'],
            [join(projectRoot, 'review', 'canvas'), 'canvas.json']
        ]) {
            let entries;
            try {
                entries = await fs.readdir(directory, { withFileTypes: true });
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
                throw error;
            }
            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                let source: string;
                try {
                    source = await fs.readFile(join(directory, entry.name, manifestName), 'utf8');
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
                    throw error;
                }
                const manifest = JSON.parse(source) as { compiledAnnotations?: string[] };
                if (manifest.compiledAnnotations == null) continue;
                if (!Array.isArray(manifest.compiledAnnotations)) {
                    throw new Error(t('annotationscommon.akariAnnotationsService.error.compiledannotationsMustBeArray', { manifestName: String(manifestName) }));
                }
                for (const id of manifest.compiledAnnotations) {
                    const match = /^a-(\d{4,})$/.exec(id);
                    if (match) maximum = Math.max(maximum, Number(match[1]));
                }
            }
        }
        return maximum;
    }

    /** lint 対象外ファイル（review.json / canvas / events）用。edit.json / captions.json は writeProjectFileGuarded を使うこと。 */
    protected async writeAtomic(destination: string, content: string): Promise<void> {
        await writeAtomic(destination, content);
    }

    async listAdjustLuts({ projectRootUri }: ListAdjustLutsRequest): Promise<ListAdjustLutsResult> {
        if (typeof projectRootUri !== 'string' || !projectRootUri.trim()) throw new Error(t('annotationscommon.akariAnnotationsService.error.chooseProjectRoot'));
        try {
            const entries = await fs.readdir(join(this.fsPath(projectRootUri), 'assets', 'luts'), { withFileTypes: true });
            return { refs: entries.filter(entry => entry.isFile() && extname(entry.name).toLowerCase() === '.cube')
                .map(entry => entry.name).sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map(name => 'assets/luts/' + name) };
        } catch (error) {
            if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return { refs: [] };
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotLoadLutList'));
        }
    }

    async importAdjustLut({ projectRootUri, sourcePath }: ImportAdjustLutRequest): Promise<ImportAdjustLutResult> {
        if (typeof projectRootUri !== 'string' || !projectRootUri.trim()) throw new Error(t('annotationscommon.akariAnnotationsService.error.chooseProjectRoot'));
        if (typeof sourcePath !== 'string' || !sourcePath.trim() || !isAbsolute(sourcePath)) throw new Error(t('annotationscommon.akariAnnotationsService.error.provideAbsoluteLutPath'));
        if (extname(sourcePath).toLowerCase() !== '.cube') throw new Error(t('annotationscommon.akariAnnotationsService.error.selectCubeFile'));
        try {
            const stat = await fs.stat(sourcePath);
            if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error(t('annotationscommon.akariAnnotationsService.error.selectLutFileNoLargerThan8'));
            const data = await fs.readFile(sourcePath);
            if (data.length > 8 * 1024 * 1024) throw new Error(t('annotationscommon.akariAnnotationsService.error.lutFilesMustBeNoLargerThan'));
            const valid = data.toString('utf8').split(/\r?\n/u).slice(0, 64).some(line => {
                const match = /^\s*LUT_3D_SIZE\s+(\d+)\s*$/u.exec(line);
                return match && Number(match[1]) >= 2 && Number(match[1]) <= 65;
            });
            if (!valid) throw new Error(t('annotationscommon.akariAnnotationsService.error.lut3DSizeMustBeFrom'));
            const root = resolve(this.fsPath(projectRootUri));
            const folder = resolve(root, 'assets', 'luts');
            const within = (path: string, parent: string): boolean => path.startsWith(parent + sep);
            if (!within(folder, root)) throw new Error(t('annotationscommon.akariAnnotationsService.error.cannotSaveLutOutsideProject'));
            // 既存の assets がリンクでもプロジェクト外へ mkdir しない。
            const realRoot = await fs.realpath(root);
            for (const directory of [join(root, 'assets'), folder]) {
                try { await fs.mkdir(directory, { recursive: true }); } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                }
                if (!within(await fs.realpath(directory), realRoot)) throw new Error(t('annotationscommon.akariAnnotationsService.error.cannotSaveLutOutsideProject'));
            }
            const safe = basename(sourcePath, extname(sourcePath)).replace(/[^A-Za-z0-9_-]/gu, '-') || 'lut';
            for (let suffix = 1; ; suffix++) {
                const name = safe + (suffix === 1 ? '' : '-' + suffix) + '.cube';
                const dest = resolve(folder, name);
                if (!within(dest, root)) throw new Error(t('annotationscommon.akariAnnotationsService.error.cannotSaveLutOutsideProject'));
                try {
                    await fs.writeFile(dest, data, { flag: 'wx' });
                    return { ref: 'assets/luts/' + name };
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                }
            }
        } catch (error) {
            throw new Error(t('annotationscommon.akariAnnotationsService.error.couldNotImportLut') + (error instanceof Error ? error.message : String(error)));
        }
    }

    protected fsPath(uri: string): string {
        return new URI(uri).path.fsPath();
    }

    async setAudioDuck(request: SetAudioDuckRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setAudioDuckInSource(source, request.target, request.updates);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音声のダッキングを変更') };
    }

    async setAudioKeyframes(request: SetAudioKeyframesRequest): Promise<WriteBackResult> {
        this.requireWriteRequest(request?.editUri, request?.projectRootUri);
        const editPath = this.fsPath(request.editUri);
        const source = await fs.readFile(editPath, 'utf8');
        const updated = setAudioKeyframesInSource(source, request.target, request.keyframes);
        await this.writeProjectFileGuarded(editPath, updated);
        return { committed: await this.commitWrite(this.fsPath(request.projectRootUri), '音量キーフレームを変更') };
    }

    async measureAudioForLevel(request: MeasureAudioForLevelRequest): Promise<MeasureAudioForLevelResult> {
        return measureAudioForLevel(request);
    }
}
