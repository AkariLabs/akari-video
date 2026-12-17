import { localizedAssetText } from '@akari-video/i18n';
import { t } from '../common/project-text';
import { childProcessEnv } from '@akari-video/i18n';
import { LibraryImportPlan, LibraryImportResult } from '../common/library-import';
import { libraryFavoritesPath, readLibraryFavorites, setLibraryFavorite } from './library-favorites-store';
import { brandKitPath, readBrandKit, updateBrandKit } from './brand-kit-store';
import { AssetSiteListing } from '../common/asset-sites';
import { loadAssetSiteListings } from './asset-site-listings';
import { libraryImportScript, libraryPacksScript, libraryImportWaveformScript } from './library-import-scripts';
import { assetResolveOutcome, restrictedReferenceCount } from '../common/project-asset-reference';
import { isRefPlaybookErrorReason } from '../common/ref-playbook-import';
import { loadTextstyleCatalogSync } from '@akari-video/edit-store/lib/textstyle-library-node';
import type { LibraryTextstylePreset } from '@akari-video/edit-store';
import { mediaCliCandidates, captionsCliCandidates } from '../common/akari-tools-cli-candidates';
import { interpretCaptionsResult } from '../common/captions-result';
import { captionSourcePathRule } from '../common/caption-source-path-rule';
import { isTimelineEditFileName } from '../common/timeline-edit-file-name';
import { injectable } from '@theia/core/shared/inversify';
import URI from '@theia/core/lib/common/uri';
import { ChildProcess, execFile, spawn } from 'child_process';
import { createHash } from 'crypto';
import { constants, Dirent, existsSync, promises as fs, watch } from 'fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { promisify } from 'util';
import { randomUUID } from 'crypto';
import {
    bundledSkillNames,
    cleanupRenamedSkillCopies,
    readSkillRenames,
    syncProjectSkillsTree,
    writeSkillCopiesManifest
} from './project-skills-sync';
import { addSceneFromLauncher, importCommonSceneAsset, unlinkedCommonAssetUris } from './scene-assets';
import {
    AkariProjectService,
    TranscribeArtifactRequest, TranscribeArtifacts, MaterialTranscriptEvent,
    CancelTranscribeRequest,
    TranscribeMaterialRequest, TranscribeOptions, TranscriptStatesRequest, TranscriptState, BuildCaptionsRequest, BuildCaptionsResult,
    AssetCatalogView,
    AssetCatalogViewItem,
    EntitledProduct,
    AssetEntitlementsStatus,
    AssetResolveOutcome, ProjectAssetReference, AssetBundleOutcome,
    RefPlaybookFetchOutcome,
    LibraryAssetPlacementSource,
    DiffPreparationResult,
    DiffResourcePair,
    ActionHistoryResult,
    DroppedAsset,
    DroppedAssetImportResult,
    VoiceRecordingStartResult,
    VoiceRecordingFinishResult,
    DroppedAssetKind,
    DroppedVideo,
    DroppedVideoImportResult,
    EditLintOutcome,
    MaterialThumbnailOutcome,
    MaterialStripOptions,
    MaterialStripOutcome,
    MaterialMetaEntry,
    PresetShowcase,
    PresetShowcaseKind,
    ProjectCardThumbnailsOutcome,
    ProjectGitEligibility,
    ProjectSkillsSyncOutcome,
    StoreConnectionStatus,
    StoreDevicePollOutcome,
    StoreDevicePollRequest,
    StoreDeviceStartOutcome
} from '../common/akari-project-protocol';
import { AgentActionEvent, readAutomationEvent, readAutomationEvents, unresolvedGates } from '../common/automation-events';
import { VoiceRecordingWriter } from './voice-recording-writer';
import { deriveThumbnailCacheKey, thumbnailCacheFileName, pngPreviewWidth } from './thumbnail-cache';
import { MaterialMetaReader } from './material-meta';
import { MaterialStripGenerator } from './material-strip';
import { waveformCardFilter } from '../common/waveform-card-filter';
import {
    deriveEditTimelineSamples,
    deriveProjectCardTimestamps,
    EditTimelineSample,
    parseProjectCardFrameIndex,
    projectCardFrameFileName,
    projectCardFrameRelativePath,
    PROJECT_CARD_CACHE_DIRECTORY,
    PROJECT_CARD_FRAME_COUNT,
    PROJECT_CARD_SOURCE_EXTENSIONS,
    ProjectCardThumbnailOrigin,
    readContactSheetTimestamps,
    readPlannedDurationSeconds,
    RenderStateSummary,
    selectRenderedOutputPath
} from './project-card-thumbnails';
import { CATALOG_ROOT_UPWARD_MAX_DEPTH, resolveUpwardCatalogRoot } from './catalog-root-search';
import { assetResolverSrcCandidates, editLintCliCandidates, presetShowcaseIndexCandidates } from './packaged-tool-candidates';
import { CATALOG_CATEGORIES, parseCatalogItemMeta } from '../common/catalog-reader';
import { deriveAssetDistribution, mergeAssetCatalogViews, ResolverRawCatalogItem, toResolverAssetCatalogViewItem } from '../common/asset-catalog-view';
import { CatalogPack, parseCatalogPacksFile } from '../common/catalog-packs';
import { resolveResolverCatalogUrls } from './resolver-preview-url';
import { clearSystemFontCache, downloadFont, loadSystemFontCache, readFontManifest, resolveFontAvailability,
    systemFontSnapshot, waitForSystemFontNames } from './font-availability';
import { appendLibraryTextstyleShowcaseItems, parsePresetShowcaseJsonl } from '../common/preset-showcase';
import { shelfPreviewPath } from '../common/library-shelf-visuals';
import { MY_STYLE_ID, MyStyle, parseMyStyle } from '../common/my-style';
import { parseShapeShelfJsonl, ShapeShelfPreset } from '../common/shape-shelf';
import {
    pollDeviceConnection,
    readCredentials,
    removeCredentials,
    startDeviceConnection
} from 'akari-video/src/store-device-connect.mjs';
import {
    applyHistoryPolicy,
    hasGeneratedMediaExtension,
    PROJECT_GITIGNORE
} from 'akari-video/src/history-policy.mjs';

export const VOICES_READ_DENY = ['Read(/.akari/sidecars/**/voices.json)', 'Read(./.akari/sidecars/**/voices.json)'] as const;

/**
 * `analyze-footage/references/analysis.schema.json` に付ける由来の 1 文。プロジェクト作成
 * （`installProjectSkills`）と開いたときの同期（`syncProjectSkills`）で同じ文面を使う。
 */
export const SKILLS_SCHEMA_PROVENANCE = '（この analysis.schema.json は packages/schemas/analysis.schema.json からプロジェクト作成時に installProjectSkills() が機械コピーしたものです。手編集しないでください。再生成するにはプロジェクトを作り直すか、スキルの再インストールを行ってください。）';

/** 生成物の標準の置き場。拒否ルールは許可より先に効くので、`assets/**` 全体を拒否すると生成が必ず止まる。 */
export const GENERATED_EDIT_ALLOW = 'Edit(./assets/generated/**)';
/** 旧雛形が入れていた `assets/**` 丸ごとの編集拒否。画像・音声の生成（assets/generated/）まで止めてしまう。 */
export const LEGACY_ASSETS_EDIT_DENY: readonly string[] = ['Edit(/assets/**)', 'Edit(./assets/**)'];

const DEFAULT_AGENT_SETTINGS = {
    permissions: {
        allow: ['Read(./**)', 'Edit(./planning/**)', 'Edit(./exports/**)', 'Edit(./.akari/sidecars/**)',
            'Edit(./.akari/events/**)', 'Edit(./.akari/intake.json)', GENERATED_EDIT_ALLOW],
        deny: [...VOICES_READ_DENY]
    }
};

export function ensureVoicesReadDenied(settingsText: string | undefined): { changed: boolean; text?: string; error?: string } {
    if (settingsText === undefined) return { changed: true, text: `${JSON.stringify(DEFAULT_AGENT_SETTINGS, null, 2)}\n` };
    let value: unknown;
    try { value = JSON.parse(settingsText); } catch { return { changed: false, error: t('project.workspace.service.settingsInvalidJson') }; }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { changed: false, error: t('project.workspace.service.settingsNotObject') };
    const settings = value as Record<string, unknown>;
    const permissions = settings.permissions;
    if (permissions !== undefined && (!permissions || typeof permissions !== 'object' || Array.isArray(permissions))) {
        return { changed: false, error: t('project.workspace.service.permissionsNotObject') };
    }
    const rules = (permissions ?? {}) as Record<string, unknown>;
    if (rules.deny !== undefined && !Array.isArray(rules.deny)) return { changed: false, error: t('project.workspace.service.denyNotArray') };
    const deny = (rules.deny ?? []) as unknown[];
    const missing = VOICES_READ_DENY.filter(rule => !deny.includes(rule));
    // 旧雛形の `assets/**` 拒否は文字列が完全一致するものだけ外す（利用者が書いた別の拒否は残す）。
    const legacy = deny.some(rule => LEGACY_ASSETS_EDIT_DENY.includes(rule as string));
    if (!missing.length && !legacy) return { changed: false };
    settings.permissions = rules;
    rules.deny = [...deny.filter(rule => !LEGACY_ASSETS_EDIT_DENY.includes(rule as string)), ...missing];
    const allow = rules.allow ?? [];
    if (legacy && Array.isArray(allow) && !allow.includes(GENERATED_EDIT_ALLOW)) rules.allow = [...allow, GENERATED_EDIT_ALLOW];
    return { changed: true, text: `${JSON.stringify(settings, null, 2)}\n` };
}

export function filterIdentifyPeople(source: string, ids: ReadonlySet<string>): string {
    const root = JSON.parse(source) as Record<string, unknown>;
    if (!Array.isArray(root.entries)) throw new Error(t('project.workspace.service.peopleInvalid'));
    root.entries = root.entries.filter((entry: unknown) => {
        if (!entry || typeof entry !== 'object') return false;
        const row = entry as Record<string, unknown>;
        return (row.kind === 'person' || row.kind === 'avatar') && typeof row.id === 'string' && ids.has(row.id);
    });
    return `${JSON.stringify(root, null, 2)}\n`;
}

export function transcribeSpeakerArgs(relativePath: string, backend: string, request: TranscribeOptions,
    peopleFile?: string): string[] {
    if (request.speakers !== undefined && !['auto', '1', '2', '3', '4'].includes(request.speakers)) {
        throw new Error(t('project.workspace.service.speakerCountInvalid'));
    }
    return ['transcribe', relativePath, ...(backend === 'auto' ? [] : ['--backend', backend]),
        ...(request.diarize || request.identify ? ['--diarize'] : []),
        ...(request.speakers && request.speakers !== 'auto' ? ['--speakers', request.speakers] : []),
        ...(request.identify ? ['--identify'] : []), ...(peopleFile ? ['--people', peopleFile] : [])];
}

export function identifyPersonIds(people: readonly string[] | undefined, channel?: string): string[] | undefined {
    return people?.map(id => {
        const bare = channel ? id.replace(`${channel}/`, '') : id;
        if (!/^[A-Za-z0-9_.-]+$/u.test(bare)) throw new Error(t('project.workspace.service.personInvalid'));
        return bare;
    });
}

export function normalizeEntitledProducts(value: unknown): EntitledProduct[] {
    if (!Array.isArray(value)) { return []; }
    return value.flatMap(entry => {
        if (typeof entry !== 'object' || entry === null) { return []; }
        const raw = entry as Record<string, unknown>;
        if (typeof raw.id !== 'string') { return []; }
        return [{
            id: raw.id,
            kind: typeof raw.kind === 'string' ? raw.kind : null,
            currentVersion: typeof raw.currentVersion === 'number' && Number.isFinite(raw.currentVersion)
                ? raw.currentVersion
                : null
        }];
    });
}

const execFileAsync = promisify(execFile);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

// Windows の省電力抑制（EcoQoS）で、アプリから起こした重い CLI（文字起こし・話者分離）が遅くなる。
// 子プロセスの抑制だけを外す（管理者権限は要らない）。
export function powerThrottlingOffArgs(pid: number): string[] {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error(t('project.workspace.service.pidInvalid'));
    const script = `Add-Type -TypeDefinition '
using System;
using System.Runtime.InteropServices;
public static class AkariPowerThrottling {
    [StructLayout(LayoutKind.Sequential)]
    public struct ProcessPowerThrottlingState {
        public uint Version;
        public uint ControlMask;
        public uint StateMask;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetProcessInformation(IntPtr process, int informationClass,
        ref ProcessPowerThrottlingState state, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr process);
    public static bool Release(int pid) {
        IntPtr process = OpenProcess(0x0200, false, pid);
        if (process == IntPtr.Zero) return false;
        try {
            var state = new ProcessPowerThrottlingState { Version = 1, ControlMask = 1, StateMask = 0 };
            return SetProcessInformation(process, 4, ref state,
                (uint)Marshal.SizeOf(typeof(ProcessPowerThrottlingState)));
        } finally {
            CloseHandle(process);
        }
    }
}
'; if (-not [AkariPowerThrottling]::Release(${pid})) { exit 1 }`;
    return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script];
}

export function releaseProcessPowerThrottling(pid: number, spawnImpl = spawn): void {
    if (process.platform !== 'win32') return;
    try {
        const helper = spawnImpl('powershell.exe', powerThrottlingOffArgs(pid), { windowsHide: true, stdio: 'ignore' });
        const timer = setTimeout(() => { try { helper.kill(); } catch { /* Best effort only. */ } }, 20_000);
        timer.unref();
        helper.once('error', () => clearTimeout(timer));
        helper.once('close', () => clearTimeout(timer));
    } catch { /* Transcription continues if the helper cannot start. */ }
}

function classifyDroppedAssetExtension(name: string): DroppedAssetKind | undefined {
    const ext = extname(name).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext)) {
        return 'video';
    }
    if (AUDIO_EXTENSIONS.has(ext)) {
        return 'audio';
    }
    if (IMAGE_EXTENSIONS.has(ext)) {
        return 'image';
    }
    return undefined;
}

function isPermissionDenied(error: unknown): boolean {
    return Boolean(error) && typeof error === 'object'
        && ((error as NodeJS.ErrnoException).code === 'EPERM' || (error as NodeJS.ErrnoException).code === 'EACCES');
}

function isAlreadyExists(error: unknown): boolean {
    return Boolean(error) && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'EEXIST';
}

const GATE_MESSAGES: Record<string, string> = {
    'report-generated': t('project.workspace.service.createReportAction'),
    'report-approved': t('project.workspace.service.approveReportLabel'),
    'edit-completed': t('project.workspace.service.completeEditLabel'),
    'export-completed': t('project.workspace.service.exportVideoAction')
};

interface AkariEvent {
    version?: number;
    id?: string;
    type?: string;
    occurredAt?: string;
}

/** カードのコマ 1 枚を抜く指示（どのファイルの・何秒地点か）。 */
interface ProjectCardShot {
    absolutePath: string;
    seconds: number;
}

/**
 * カードの絵をどこから採るかの決定（{@link ProjectCardThumbnailOrigin} の 3 段）。
 * `keyAbsolutePath` はキャッシュ世代の基準になる正本ファイルで、これが変われば作り直る。
 */
type ProjectCardPlan =
    | {
        origin: 'export';
        keyPath: string;
        keyAbsolutePath: string;
        videoPath: string;
        renderState?: RenderStateSummary;
    }
    | {
        origin: 'edit';
        keyPath: string;
        keyAbsolutePath: string;
        samples: EditTimelineSample[];
    }
    | {
        origin: 'material';
        keyPath: string;
        keyAbsolutePath: string;
        videoPath: string;
    };

@injectable()
export class AkariProjectServiceImpl implements AkariProjectService {
    /** Reuse the launcher's scene scaffold and manifest writer without copying their logic. */
    async addScene(rootUri: string, id: string): Promise<string> {
        return addSceneFromLauncher(rootUri, id);
    }

    async importCommonSceneAsset(sceneUri: string, sourceUri: string): Promise<string> {
        return importCommonSceneAsset(sceneUri, sourceUri);
    }

    async unlinkedCommonAssetUris(sceneUri: string, sourceUris: string[]): Promise<string[]> {
        return unlinkedCommonAssetUris(sceneUri, sourceUris);
    }
    protected readonly voiceRecordingWriter = new VoiceRecordingWriter();
    protected readonly watchers = new Map<string, { close(): void }>();
    protected readonly processedEvents = new Set<string>();
    protected readonly pendingEvents = new Map<string, ReturnType<typeof setTimeout>>();
    protected readonly gateRevisions = new Map<string, number>();
    protected readonly gateWaiters = new Map<string, Set<() => void>>();
    protected readonly nativeEventWatchers = new Set<string>();
    protected readonly thumbnailGenerationInFlight = new Map<string, Promise<MaterialThumbnailOutcome>>();
    protected readonly libraryThumbnailInFlight = new Map<string, Promise<string | undefined>>();
    protected readonly catalogFontDownloads = new Map<string, Promise<void>>();
    protected readonly libraryThumbnailQueue: Array<() => Promise<void>> = [];
    protected readonly libraryThumbnailCandidates = new Map<string, string>();
    protected readonly libraryThumbnailSkipped = new Set<string>();
    protected libraryThumbnailActive = 0;
    protected libraryThumbnailQueueTimer?: ReturnType<typeof setTimeout>;
    protected readonly projectCardGenerationInFlight = new Map<string, Promise<ProjectCardThumbnailsOutcome>>();
    protected readonly materialRangeWrites = new Map<string, Promise<void>>();
    /** 同じ root の同期を 1 回に合流させる（開く経路が短時間に何度も走るため）。 */
    protected readonly projectSkillsSyncInFlight = new Map<string, Promise<ProjectSkillsSyncOutcome>>();
    protected ffmpegPathPromise?: Promise<string | undefined>;
    protected ffprobePathPromise?: Promise<string | undefined>;
    protected readonly materialMetaReader = new MaterialMetaReader({ ffprobePath: () => this.resolveFfprobePath() });
    protected readonly materialStripGenerator = new MaterialStripGenerator({
        ffmpegPath: () => this.resolveFfmpegPath(),
        durationSeconds: sourcePath => this.probeDurationSeconds(sourcePath)
    });
    /** Overridable for tests: lets the symlink/junction/copy fallback chain be exercised from mac. */
    protected readonly fsImpl: typeof fs = fs;
    /** Overridable for tests: lets the win32-only junction fallback be exercised from mac. */
    protected readonly platform: NodeJS.Platform = process.platform;

    async getStoreConnectionStatus(): Promise<StoreConnectionStatus> {
        return this.toStoreConnectionStatus(readCredentials());
    }

    async startStoreDeviceConnection(): Promise<StoreDeviceStartOutcome> {
        const result = await startDeviceConnection();
        if (result.status !== 'started') {
            return { status: result.status, error: result.error };
        }
        return {
            status: 'started',
            baseUrl: result.baseUrl,
            deviceCode: result.deviceCode,
            userCode: result.userCode,
            verificationUrl: result.verificationUrl,
            intervalMs: result.intervalMs,
            expiresAt: result.expiresAt
        };
    }

    async pollStoreDeviceConnection(request: StoreDevicePollRequest): Promise<StoreDevicePollOutcome> {
        const result = await pollDeviceConnection({
            baseUrl: request.baseUrl,
            deviceCode: request.deviceCode
        });
        if (result.status === 'approved') {
            return { status: 'approved', connection: this.toStoreConnectionStatus(result.credentials) };
        }
        if (result.status === 'network-error' || result.status === 'error') {
            return { status: result.status, error: result.error };
        }
        return { status: result.status };
    }

    async disconnectStoreAccount(): Promise<boolean> {
        return removeCredentials();
    }

    protected toStoreConnectionStatus(credentials: { email?: string; url?: string } | null): StoreConnectionStatus {
        if (!credentials?.url) {
            return { connected: false };
        }
        return {
            connected: true,
            identifier: credentials.email || credentials.url,
            email: credentials.email,
            url: credentials.url
        };
    }

    async createProject(destinationUri: string): Promise<void> {
        const root = this.fsPath(destinationUri);
        await fs.mkdir(root, { recursive: true });
        const existing = (await fs.readdir(root)).filter(name => name !== '.DS_Store');
        if (existing.length) {
            throw new Error(t('project.workspace.service.chooseEmptyFolderExistingFilesWereAction'));
        }
        const template = await this.findTemplate();
        if (template) {
            await this.copyTemplateTree(template, root);
            // electron-builder excludes .gitignore and .gitkeep from app.asar.
            // Fill only missing files; writeFallbackTemplate never overwrites copied entries.
            await this.writeFallbackTemplate(root);
        } else {
            await this.writeFallbackTemplate(root);
        }
        await this.installProjectSkills(root);
        await this.ensureRuntimeDirectories(root);
        try {
            await this.runGit(root, ['init']);
            await this.stageProjectSnapshot(root);
            await this.commitIfChanged(root, t('project.workspace.service.createProjectAction'));
        } catch (error) {
            console.warn('[akari-project] initial git init failed:', error);
        }
        await this.watchProject(destinationUri);
    }

    async isAkariProject(projectUri: string): Promise<boolean> {
        return this.looksLikeAkariProject(this.fsPath(projectUri));
    }

    async convertToProject(projectUri: string): Promise<void> {
        const root = this.fsPath(projectUri);
        await this.writeFallbackTemplate(root);
        await this.installProjectSkills(root);
        await this.ensureRuntimeDirectories(root);
    }

    async getGitEligibility(projectUri: string): Promise<ProjectGitEligibility> {
        return this.gitEligibility(this.fsPath(projectUri));
    }

    /**
     * preferenceRoot が設定されているときはそれだけを検証する（見つからなければ
     * 開発配置へフォールバックしない — ユーザーが明示的に指定した場所を無言で
     * 差し替えると、設定ミスに気づけなくなるため）。未設定のときだけ、
     * findTemplate()/findBundledSkills() と同じ「開発時 cwd 相対 / パッケージ時
     * __dirname 相対 / resourcesPath 相対」の固定候補 → 見つからなければ __dirname/process.cwd() 起点の
     * 上方探索（最大 8 階層・catalog/INDEX.md の存在で判定）で catalog/ を探す。
     */
    async resolveCatalogRoot(preferenceRoot: string | undefined): Promise<string | undefined> {
        const trimmed = preferenceRoot?.trim();
        if (trimmed) {
            const candidate = trimmed.startsWith('file:') ? fileURLToPath(trimmed) : trimmed;
            return (await this.isDirectory(candidate)) ? pathToFileURL(candidate).toString() : undefined;
        }
        const bundled = await this.findBundledCatalog();
        return bundled ? pathToFileURL(bundled).toString() : undefined;
    }

    protected async findBundledCatalog(): Promise<string | undefined> {
        const resourcesPath = this.resourcesPath();
        const candidates = [
            resolve(__dirname, '../catalog'),
            resolve(process.cwd(), '../../catalog'),
            resolve(process.cwd(), 'catalog'),
            resolve(__dirname, '../../../../../../../catalog'),
            ...(resourcesPath ? [join(resourcesPath, 'catalog')] : [])
        ];
        for (const candidate of candidates) {
            if (await this.isDirectory(candidate)) {
                return candidate;
            }
        }
        for (const start of [__dirname, process.cwd()]) {
            const match = await resolveUpwardCatalogRoot(
                start,
                CATALOG_ROOT_UPWARD_MAX_DEPTH,
                dir => this.isFile(join(dir, 'catalog', 'INDEX.md'))
            );
            if (match) {
                return join(match, 'catalog');
            }
        }
        return undefined;
    }

    protected async isDirectory(path: string): Promise<boolean> {
        try {
            return (await fs.stat(path)).isDirectory();
        } catch {
            return false;
        }
    }

    protected async isFile(path: string): Promise<boolean> {
        try {
            return (await fs.stat(path)).isFile();
        } catch {
            return false;
        }
    }

    // --- カタログ「1 ビュー」（resolver 合成 + ローカル catalog/ のマージ） ---------------

    /**
     * getAssetCatalogView の本体。resolver 合成分（packages/asset-resolver）と
     * ローカル catalog/ 分を並行取得し、`${category}/${id}` で重複排除する
     * （resolver 側優先。同じ id をローカル catalog/ と resolver 側の両方に置くのは
     * 移行期のみの想定だが、片方だけでも壊れないよう両方に対応する）。
     * resolver 側が到達不能でも例外にせず空配列へフォールバックする（fail-soft — ローカル
     * catalog/ の表示は resolver の可用性に引きずられない）。取得状態自体は `resolver`
     * フィールドで返す — フロントはこれを見て「未取得（オフライン等）」と
     * 「取得できたが 0 件」を区別する（catalog-account-first-ux task.md §1）。
     */
    // preferenceRoot は参照先の指定だけに使い、通信の意図は第 2 引数だけで決める。
    // 呼び出し側が省略した場合は起動時の取得と同じ automatic に倒す。
    // resolver/CLI 自体の既定 intent は user のまま維持する。
    async getAssetCatalogView(preferenceRoot: string | undefined, intent: 'automatic' | 'user' = 'automatic', language: 'ja' | 'en' = 'ja'): Promise<AssetCatalogView> {
        const [resolverResult, local, libraryPacks] = await Promise.all([
            this.loadResolverCatalogItems(intent, language),
            this.loadLocalCatalogViewItems(preferenceRoot, language),
            this.loadLibraryPacks()
        ]);
        const merged = mergeAssetCatalogViews(local.items, resolverResult.items);
        const fontItems = merged.filter(item => item.category === 'font');
        const localFontRows = new Map(local.items.filter(item => item.category === 'font'
            && item.previewUrl?.endsWith('/row.webp')).map(item => [item.key, item.previewUrl]));
        for (const item of fontItems) item.previewUrl = localFontRows.get(item.key) ?? item.previewUrl;
        if (fontItems.length) {
            try {
                if (intent === 'user') clearSystemFontCache();
                const result = await this.getCatalogFontAvailability(preferenceRoot, fontItems.map(item => ({ id: item.id, title: item.baseTitle ?? item.title,
                    ...(item.origin === 'local' && (item.baseAliases ?? item.aliases)
                        ? { aliases: item.baseAliases ?? item.aliases } : {}) })));
                for (const item of fontItems) item.fontAvailability = result.statuses[item.id];
            } catch {
                for (const item of fontItems) item.fontAvailability = { status: 'failed', family: item.baseTitle ?? item.title };
            }
        }
        const items = await Promise.all(merged.map(async item => {
            if (item.thumbUrl) return item;
            const thumbUrl = await this.prepareLibraryPreviewThumbnail(item);
            return thumbUrl ? { ...item, thumbUrl } : item;
        }));
        return {
            items,
            packs: [...local.packs, ...libraryPacks.filter(pack => !local.packs.some(builtin => builtin.id === pack.id))],
            resolver: {
                status: resolverResult.status,
                itemCount: resolverResult.items.length,
                error: resolverResult.error
            },
            entitlementsStatus: resolverResult.entitlementsStatus,
            entitledProducts: resolverResult.entitledProducts
        };
    }

    async getCatalogFontAvailability(preferenceRoot: string | undefined,
        items: Array<{ id: string; title: string; aliases?: string[] }>): Promise<{
            phase: 'ready' | 'pending' | 'failed'; statuses: Record<string, AssetCatalogViewItem['fontAvailability']>
        }> {
        const catalogUrl = await this.resolveCatalogRoot(preferenceRoot);
        if (!catalogUrl) throw new Error(t('project.workspace.service.couldNotOpenFontCatalogError'));
        await loadSystemFontCache();
        const manifest = await readFontManifest(fileURLToPath(catalogUrl));
        const bundled = (await import('../../../../../../packages/render-cut/src/caption-font-faces.json')) as Array<{ id: string; family: string }>;
        const snapshot = systemFontSnapshot();
        const statuses = await resolveFontAvailability(items, manifest, bundled,
            { system: snapshot.names ?? new Map(), systemPhase: snapshot.phase });
        return { phase: snapshot.phase, statuses: Object.fromEntries(statuses) };
    }

    async checkCatalogFontAvailability(id: string, preferenceRoot: string | undefined): Promise<AssetCatalogViewItem['fontAvailability']> {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error(t('project.workspace.service.invalidFontIdError'));
        const catalogUrl = await this.resolveCatalogRoot(preferenceRoot);
        if (!catalogUrl) throw new Error(t('project.workspace.service.couldNotOpenFontCatalogError'));
        const root = fileURLToPath(catalogUrl);
        const meta = parseCatalogItemMeta(await fs.readFile(join(root, 'font', id, 'meta.json'), 'utf8'));
        if (!meta || meta.id !== id || meta.category !== 'font') throw new Error(t('project.workspace.service.couldNotVerifyFontError'));
        await loadSystemFontCache();
        let snapshot = systemFontSnapshot();
        if (snapshot.phase !== 'ready') snapshot = await waitForSystemFontNames(2500);
        const manifest = await readFontManifest(root);
        const bundled = (await import('../../../../../../packages/render-cut/src/caption-font-faces.json')) as Array<{ id: string; family: string }>;
        const statuses = await resolveFontAvailability([meta], manifest, bundled,
            { system: snapshot.names ?? new Map(), systemPhase: snapshot.phase === 'ready' ? 'ready' : 'failed' });
        return statuses.get(id);
    }

    downloadCatalogFont(id: string, preferenceRoot: string | undefined): Promise<void> {
        const existing = this.catalogFontDownloads.get(id);
        if (existing) return existing;
        const work = this.downloadCatalogFontOnce(id, preferenceRoot).finally(() => {
            if (this.catalogFontDownloads.get(id) === work) this.catalogFontDownloads.delete(id);
        });
        this.catalogFontDownloads.set(id, work);
        return work;
    }

    protected async downloadCatalogFontOnce(id: string, preferenceRoot: string | undefined): Promise<void> {
        const catalogUrl = await this.resolveCatalogRoot(preferenceRoot);
        if (!catalogUrl) throw new Error(t('project.workspace.service.couldNotOpenFontCatalogError'));
        const root = fileURLToPath(catalogUrl);
        const raw = await fs.readFile(join(root, 'font', id, 'meta.json'), 'utf8');
        const meta = parseCatalogItemMeta(raw);
        if (!meta || meta.id !== id || meta.category !== 'font' || meta.license?.spdx !== 'OFL-1.1'
            || !meta.source?.url?.startsWith('https://fonts.google.com/')) throw new Error(t('project.workspace.service.getFontItsSourceMessage'));
        await downloadFont(id, meta.title, meta.aliases ?? [], await readFontManifest(root));
    }

    /** Check only file metadata on the catalog path; generation runs after the view has returned. */
    protected async prepareLibraryPreviewThumbnail(item: AssetCatalogViewItem): Promise<string | undefined> {
        let source: string;
        if (item.libraryDir && await this.isFile(join(item.libraryDir, 'preview.png'))) {
            source = join(item.libraryDir, 'preview.png');
        } else if (item.previewUrl?.startsWith('file:')) {
            try { source = fileURLToPath(item.previewUrl); } catch { return undefined; }
        } else return undefined;
        try {
            const stat = await fs.stat(source);
            if (!stat.isFile()) return undefined;
            const key = deriveThumbnailCacheKey(`library-preview-v1:${source}`, stat.size, stat.mtimeMs);
            const cacheDir = join(dirname(libraryFavoritesPath()), 'cache', 'library-thumbnails');
            const cachePath = join(cacheDir, thumbnailCacheFileName(key, '.webp'));
            // Keep recent item keys for polling; reopening an older view registers its keys again.
            this.libraryThumbnailCandidates.delete(item.key);
            this.libraryThumbnailCandidates.set(item.key, cachePath);
            if (this.libraryThumbnailCandidates.size > 2000) {
                const oldest = this.libraryThumbnailCandidates.keys().next().value;
                if (oldest !== undefined) this.libraryThumbnailCandidates.delete(oldest);
            }
            if (await fs.stat(cachePath).then(file => file.size > 0, () => false)) return pathToFileURL(cachePath).toString();
            if (!this.libraryThumbnailSkipped.has(cachePath)) this.enqueueLibraryThumbnail(source, cachePath);
        } catch {
            // An absent or unreadable original keeps its existing previewUrl.
        }
        return undefined;
    }

    /** Polling clients get only thumbnails already on disk and whether any requested ones are still queued. */
    async getLibraryThumbnails(keys: string[]): Promise<{ urls: Record<string, string>; pending: boolean }> {
        const urls: Record<string, string> = {};
        let pending = false;
        await Promise.all(keys.map(async key => {
            const cachePath = this.libraryThumbnailCandidates.get(key);
            if (!cachePath) return;
            if (await fs.stat(cachePath).then(file => file.size > 0, () => false)) {
                urls[key] = pathToFileURL(cachePath).toString();
            } else if (this.libraryThumbnailInFlight.has(cachePath)) {
                pending = true;
            }
        }));
        return { urls, pending };
    }

    protected enqueueLibraryThumbnail(source: string, cachePath: string): void {
        if (this.libraryThumbnailInFlight.has(cachePath)) return;
        let finish!: (url: string | undefined) => void;
        const generation = new Promise<string | undefined>(resolve => { finish = resolve; });
        this.libraryThumbnailInFlight.set(cachePath, generation);
        this.libraryThumbnailQueue.push(async () => {
            let url: string | undefined;
            try { url = await this.resolveLibraryPreviewThumbnail(source, cachePath); } catch { /* Keep original preview. */ }
            if (!url) this.libraryThumbnailSkipped.add(cachePath);
            this.libraryThumbnailInFlight.delete(cachePath);
            finish(url);
        });
        if (!this.libraryThumbnailQueueTimer) {
            this.libraryThumbnailQueueTimer = setTimeout(() => {
                this.libraryThumbnailQueueTimer = undefined;
                this.drainLibraryThumbnailQueue();
            }, 0);
        }
    }

    protected drainLibraryThumbnailQueue(): void {
        while (this.libraryThumbnailActive < 3 && this.libraryThumbnailQueue.length) {
            const task = this.libraryThumbnailQueue.shift()!;
            this.libraryThumbnailActive++;
            void task().finally(() => {
                this.libraryThumbnailActive--;
                this.drainLibraryThumbnailQueue();
            });
        }
    }

    /** Rebuildable application cache; an unreadable poster simply keeps its original URL. */
    protected async resolveLibraryPreviewThumbnail(source: string, cachePath: string): Promise<string | undefined> {
        try {
            let width = extname(source).toLowerCase() === '.png' ? await pngPreviewWidth(source) : undefined;
            if (width === undefined) {
                const ffprobe = await this.resolveFfprobePath();
                if (!ffprobe) return undefined;
                const result = await execFileAsync(ffprobe, ['-v', 'error', '-select_streams', 'v:0',
                    '-show_entries', 'stream=width', '-of', 'default=noprint_wrappers=1:nokey=1', source]);
                width = Number(result.stdout.trim());
            }
            if (!Number.isFinite(width) || width <= 640) return undefined;
            const ffmpeg = await this.resolveFfmpegPath();
            await fs.mkdir(dirname(cachePath), { recursive: true });
            try {
                if (!ffmpeg) throw new Error('ffmpeg unavailable');
                await execFileAsync(ffmpeg, ['-y', '-loglevel', 'error', '-i', source,
                    '-vf', 'scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2',
                    '-frames:v', '1', '-c:v', 'libwebp', cachePath]);
            } catch {
                // Some system ffmpeg builds omit libwebp; cwebp is an optional local fallback.
                await fs.rm(cachePath, { force: true }).catch(() => undefined);
                try { await execFileAsync('cwebp', ['-quiet', '-resize', '480', '270', source, '-o', cachePath]); }
                catch { await fs.rm(cachePath, { force: true }).catch(() => undefined); return undefined; }
            }
            return await fs.stat(cachePath).then(file => file.size > 0 ? pathToFileURL(cachePath).toString() : undefined,
                () => undefined);
        } catch {
            return undefined;
        }
    }

    async getPresetShowcase(language: 'ja' | 'en' = 'ja'): Promise<PresetShowcase> {
        const [lut, textanim, textstyle] = await Promise.all([
            this.loadPresetShowcaseIndex('lut', language),
            this.loadPresetShowcaseIndex('textanim', language),
            this.loadPresetShowcaseIndex('textstyle', language)
        ]);
        const library = loadTextstyleCatalogSync({ env: process.env }).library;
        return { lut, textanim, textstyle: appendLibraryTextstyleShowcaseItems(textstyle, library,
            item => item.previewPath && existsSync(item.previewPath)
                ? pathToFileURL(item.previewPath).toString() : undefined) };
    }

    async getLibraryTextstylePresets(): Promise<LibraryTextstylePreset[]> {
        return loadTextstyleCatalogSync({ env: process.env }).library;
    }

    async getTransitionPreviewUrls(): Promise<Record<string, { preview: string; strip: string; name?: string; category?: string; i18n?: Record<string, Record<string, string>> }>> {
        const lutCandidates = presetShowcaseIndexCandidates(__dirname, process.cwd(), 'luts', this.resourcesPath());
        for (const lutIndex of lutCandidates) {
            const file = resolve(lutIndex, '../../transitions/index.jsonl');
            try {
                const raw = await fs.readFile(file, 'utf8');
                const urls: Record<string, { preview: string; strip: string; name?: string; category?: string; i18n?: Record<string, Record<string, string>> }> = {};
                for (const line of raw.split(/\r?\n/)) {
                    if (!line.trim()) continue;
                    const item = JSON.parse(line) as { id?: string; name?: string; category?: string; i18n?: Record<string, Record<string, string>>; preview?: string; preview_strip?: string };
                    const id = item.id;
                    const expected = id && shelfPreviewPath('transition', id);
                    const strip = id && shelfPreviewPath('transition', id, true);
                    if (id && expected && strip && item.preview === `${id}/preview.webp`
                        && item.preview_strip === `${id}/preview-strip.webp`) {
                        const root = resolve(dirname(file), '../..');
                        urls[id] = { preview: pathToFileURL(join(root, expected)).toString(),
                            strip: pathToFileURL(join(root, strip)).toString(),
                            name: item.name, category: item.category, i18n: item.i18n };
                    }
                }
                return urls;
            } catch { /* 次の配置を試す */ }
        }
        return {};
    }

    async getShapeShelf(): Promise<ShapeShelfPreset[]> {
        for (const candidate of presetShowcaseIndexCandidates(__dirname, process.cwd(), 'shapes', this.resourcesPath())) {
            try {
                return parseShapeShelfJsonl(await fs.readFile(candidate, 'utf8'));
            } catch { /* 次の開発配置 / パッケージ配置を試す */ }
        }
        return [];
    }

    /** The library resolver is the single source of the writable root. */
    protected async myStylesDirectory(): Promise<string> {
        const src = await this.findAssetResolverSrcDir();
        if (!src) throw new Error(t('project.workspace.service.couldNotResolveLibraryLocationError'));
        const moduleUrl = pathToFileURL(resolve(src, '../../creator-root/src/index.mjs')).toString();
        const result = await this.runResolverScript(`import { resolveAssetLibraryRoots } from ${JSON.stringify(moduleUrl)}; process.stdout.write(resolveAssetLibraryRoots(process.env).write);`);
        if (result.code !== 0 || !isAbsolute(result.stdout.trim())) throw new Error(t('project.workspace.service.couldNotResolveLibraryLocationError'));
        return join(result.stdout.trim(), 'styles');
    }

    protected myStyleFile(directory: string, id: string): string {
        if (!MY_STYLE_ID.test(id)) throw new Error(t('project.workspace.service.invalidStyleIdError'));
        return join(directory, id, 'style.json');
    }

    protected async assertMyStyleDirectories(directory: string, id: string): Promise<void> {
        for (const target of [directory, join(directory, id)]) {
            const entry = await fs.lstat(target);
            if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error(t('project.workspace.service.styleLocationIsNotFolderMessage'));
        }
    }

    async listMyStyles(): Promise<MyStyle[]> {
        const directory = await this.myStylesDirectory();
        let entries: Dirent[];
        try { entries = await fs.readdir(directory, { withFileTypes: true }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
        const styles: MyStyle[] = [];
        for (const entry of entries) {
            if (!entry.isDirectory() || !MY_STYLE_ID.test(entry.name)) continue;
            try {
                const parsed = parseMyStyle(JSON.parse(await fs.readFile(this.myStyleFile(directory, entry.name), 'utf8')));
                if (parsed.id === entry.name) styles.push(parsed);
            } catch { /* A broken card does not hide the rest of the shelf. */ }
        }
        return styles.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
    }

    async saveMyStyle(value: MyStyle): Promise<void> {
        const style = parseMyStyle(value);
        const directory = await this.myStylesDirectory();
        const file = this.myStyleFile(directory, style.id);
        const existing = await this.listMyStyles();
        if (existing.some(item => item.uid === style.uid && item.id !== style.id)) {
            throw new Error(t('project.workspace.service.sameStyleUIdCannotBeSavedMessage'));
        }
        let previous: MyStyle | undefined;
        try { previous = parseMyStyle(JSON.parse(await fs.readFile(file, 'utf8'))); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw new Error(t('project.workspace.service.couldNotVerifyExistingStyleSoError'));
            }
        }
        if (previous && (previous.id !== style.id || previous.uid !== style.uid
            || style.revision < previous.revision)) {
            throw new Error(t('project.workspace.service.styleIdConflictOutdatedRevisionMessage'));
        }
        await fs.mkdir(dirname(file), { recursive: true });
        await this.assertMyStyleDirectories(directory, style.id);
        const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
            await fs.writeFile(temp, `${JSON.stringify(style, null, 2)}\n`, { flag: 'wx' });
            await fs.rename(temp, file);
        } finally { await fs.rm(temp, { force: true }); }
    }

    async renameMyStyle(id: string, name: string): Promise<void> {
        if (!name.trim()) throw new Error(t('project.workspace.service.enterNameAction'));
        const directory = await this.myStylesDirectory();
        const file = this.myStyleFile(directory, id);
        await this.assertMyStyleDirectories(directory, id);
        const style = parseMyStyle(JSON.parse(await fs.readFile(file, 'utf8')));
        if (style.id !== id) throw new Error(t('project.workspace.service.styleIdDoesNotMatchMessage'));
        await this.saveMyStyle({ ...style, name: name.trim(), revision: style.revision + 1,
            updated_at: new Date().toISOString() });
    }

    async deleteMyStyle(id: string): Promise<void> {
        const directory = await this.myStylesDirectory();
        const file = this.myStyleFile(directory, id);
        await this.assertMyStyleDirectories(directory, id);
        await fs.unlink(file);
        await fs.rm(join(dirname(file), 'thumbnail.png'), { force: true });
        await fs.rmdir(dirname(file));
    }

    protected async loadPresetShowcaseIndex(kind: PresetShowcaseKind, language: 'ja' | 'en' = 'ja'): Promise<PresetShowcase[PresetShowcaseKind]> {
        const directory = kind === 'lut' ? 'luts' : kind;
        const candidates = presetShowcaseIndexCandidates(__dirname, process.cwd(), directory, this.resourcesPath());
        for (const candidate of candidates) {
            try {
                const raw = await fs.readFile(candidate, 'utf8');
                return parsePresetShowcaseJsonl(raw, kind, language).map(item => {
                    const relative = kind === 'lut' ? shelfPreviewPath('lut', item.id) : undefined;
                    return relative ? { ...item, previewUrl: pathToFileURL(join(resolve(dirname(candidate), '../..'), relative)).toString() } : item;
                });
            } catch {
                // 読めない候補は次の開発配置 / パッケージ配置へ進む。
            }
        }
        return [];
    }

    /**
     * ローカル catalog/ の 1 ビュー変換（外部ソース系。「取り込む」「頼む」の対象）。
     * ルート解決は resolveCatalogRoot（既存・frontend の loadCatalog と同じ規約）を
     * そのまま再利用する。meta.json 欠落・壊れは例外にせず黙ってスキップする
     * （catalog-reader.ts の寛容リーダー流儀 — 詳細な欠落件数はこの 1 ビューでは追わない）。
     * installed 判定・分類バッジ導出・パック台帳の読み込みもここで行う（task.md §1）。
     */
    protected async loadLocalCatalogViewItems(preferenceRoot: string | undefined, language: 'ja' | 'en' = 'ja'): Promise<{ items: AssetCatalogViewItem[]; packs: CatalogPack[] }> {
        const rootUriString = await this.resolveCatalogRoot(preferenceRoot);
        if (!rootUriString) {
            return { items: [], packs: [] };
        }
        const root = fileURLToPath(rootUriString);
        const [installedKeys, packs] = await Promise.all([
            this.loadInstalledCatalogKeys(root),
            this.loadCatalogPacks(root)
        ]);
        const items: AssetCatalogViewItem[] = [];
        for (const category of CATALOG_CATEGORIES) {
            let entries: string[];
            try {
                entries = await fs.readdir(join(root, category));
            } catch {
                continue;
            }
            for (const entry of entries) {
                const itemDir = join(root, category, entry);
                let raw: string;
                try {
                    raw = await fs.readFile(join(itemDir, 'meta.json'), 'utf8');
                } catch {
                    continue;
                }
                const parsed = parseCatalogItemMeta(raw);
                if (!parsed) {
                    continue;
                }
                const installed = installedKeys.has(`${parsed.category}/${parsed.id}`);
                const localPreviewUrl = await this.resolveLocalCatalogPreviewUrl(itemDir);
                const fontRowUrl = parsed.category === 'font'
                    ? await fs.access(join(itemDir, 'row.webp'))
                        .then(() => pathToFileURL(join(itemDir, 'row.webp')).toString(), () => undefined)
                    : undefined;
                items.push({
                    origin: 'local',
                    key: `${parsed.category}/${parsed.id}`,
                    id: parsed.id,
                    category: parsed.category,
                    title: localizedAssetText(parsed, 'title', language) ?? parsed.id,
                    aliases: localizedAssetText(parsed, 'aliases', language),
                    description: localizedAssetText(parsed, 'description', language),
                    ...(parsed.i18n ? { baseTitle: parsed.title, baseAliases: parsed.aliases,
                        baseDescription: parsed.description, baseWhenToUse: parsed.when_to_use, i18n: parsed.i18n } : {}),
                    tags: parsed.tags ?? [],
                    licenseSpdx: parsed.license?.spdx,
                    ...(parsed.license?.scope ? { licenseScope: parsed.license.scope } : {}),
                    ...(typeof parsed.license?.attribution_required === 'boolean'
                        ? { licenseAttributionRequired: parsed.license.attribution_required } : {}),
                    ...(parsed.author ? { author: parsed.author } : {}),
                    whenToUse: localizedAssetText(parsed, 'when_to_use', language),
                    sourceUrl: parsed.source?.url,
                    previewUrl: fontRowUrl ?? localPreviewUrl ?? parsed.source?.preview_url,
                    installed,
                    distribution: deriveAssetDistribution({
                        installed,
                        licenseScope: parsed.license?.scope,
                        remote: parsed.remote,
                        tags: parsed.tags
                    }),
                    sourceAcquisition: parsed.source?.acquisition
                });
            }
        }
        return { items, packs };
    }

    /**
     * `assets/<category>/<id>/` の実体有無（= 同梱済みかどうか）を、カタログルートの
     * 兄弟ディレクトリ `assets/` からカテゴリごとに一括で読み取る。catalog/ と assets/ は
     * リポ直下の兄弟ディレクトリ（公開リポの契約: catalog/ は参照メタデータのみ、
     * assets/ は実際に同梱するファイル）。存在しない・読めないカテゴリは黙ってスキップする
     * （fail-soft — 開発配置でも本番配置でも assets/ 不在は「何も同梱されていない」として扱う）。
     */
    protected async loadInstalledCatalogKeys(catalogRoot: string): Promise<Set<string>> {
        const assetsRoot = join(dirname(catalogRoot), 'assets');
        const installed = new Set<string>();
        for (const category of CATALOG_CATEGORIES) {
            let entries: Dirent[];
            try {
                entries = await fs.readdir(join(assetsRoot, category), { withFileTypes: true });
            } catch {
                continue;
            }
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    installed.add(`${category}/${entry.name}`);
                }
            }
        }
        return installed;
    }

    /**
     * `catalog/<category>/<id>/preview.png` の見本画像を webview がそのまま <img src> に
     * 使える file: URI へ変換する（AssetCatalogViewItem.previewUrl は既に resolver 側の
     * file: URI を受け付ける契約 — resolveResolverPreviewUrl 経由の既存カードで同じ形式が
     * 動作実績あり）。無ければ undefined（呼び出し側は meta.json の source.preview_url へ
     * フォールバックする）。
     */
    protected async resolveLocalCatalogPreviewUrl(itemDir: string): Promise<string | undefined> {
        const previewPath = join(itemDir, 'preview.png');
        return (await this.isFile(previewPath)) ? pathToFileURL(previewPath).toString() : undefined;
    }

    /**
     * `catalog/packs.json`（パック台帳）を読む。不在・壊れた JSON はどちらも例外にせず
     * 空配列（parseCatalogPacksFile 自体が寛容パーサー）。
     */
    protected async loadCatalogPacks(catalogRoot: string): Promise<CatalogPack[]> {
        let raw: string;
        try {
            raw = await fs.readFile(join(catalogRoot, 'packs.json'), 'utf8');
        } catch {
            return [];
        }
        return parseCatalogPacksFile(raw);
    }

    protected async loadLibraryPacks(): Promise<CatalogPack[]> {
        const src = await this.findAssetResolverSrcDir();
        if (!src) return [];
        try {
            const result = await this.runResolverScript(libraryPacksScript(src));
            if (result.code !== 0) return [];
            const roots: string[] = JSON.parse(result.stdout);
            const packs = (await Promise.all(roots.map(root => this.loadCatalogPacks(root)))).flat();
            return packs.filter((pack, index) => packs.findIndex(other => other.id === pack.id) === index);
        } catch { return []; }
    }

    async planLibraryImport(paths: string[]): Promise<LibraryImportPlan> {
        return this.runLibraryImport('plan', paths);
    }

    async getAssetSiteListings(): Promise<AssetSiteListing[]> {
        const testAllowed = process.env.AKARI_ASSET_SITE_TEST_ALLOWED === '1'
            && process.env.AKARI_ASSET_SITE_TEST_HTTP === '1';
        const testRoot = testAllowed && process.env.AKARI_ASSET_SITE_TEST_CATALOG;
        const rootUri = testRoot ? undefined : await this.resolveCatalogRoot(undefined);
        if (!rootUri && !testRoot) return [];
        const root = testRoot || fileURLToPath(rootUri!);
        // Explicit test override only; production always reads the shipped catalog/sites.
        return loadAssetSiteListings(root, { testAllowed });
    }

    async applyLibraryImport(plan: LibraryImportPlan): Promise<LibraryImportResult> {
        return this.runLibraryImport('apply', plan);
    }

    protected async runLibraryImport<T>(operation: 'plan' | 'apply', input: unknown): Promise<T> {
        const src = await this.findAssetResolverSrcDir();
        if (!src) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const result = await this.runResolverScript(libraryImportScript(src, operation), JSON.stringify(input));
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.importFailedAction'));
        // applyAdd returns partial successes and failures together. Do not discard either.
        return JSON.parse(result.stdout);
    }

    async previewLibraryImportAudio(path: string): Promise<{ image?: string; error?: string }> {
        const src = await this.findAssetResolverSrcDir();
        if (!src) return { error: t('project.workspace.service.couldNotDisplayWaveformError') };
        const result = await this.runResolverScript(libraryImportWaveformScript(src), JSON.stringify(path));
        if (result.code !== 0) return { error: t('project.workspace.service.couldNotDisplayWaveformError') };
        return JSON.parse(result.stdout);
    }

    /**
     * resolver 合成カタログ（無料 + 購入済み + 取得状態）の 1 ビュー変換。
     * `packages/asset-resolver` は type:"module" の純 ESM パッケージで、この拡張の
     * バックエンドは tsc の module:"commonjs" でコンパイルされる。動的 import() は
     * commonjs ターゲットだと `require()` へ降格されるため（実測で確認済み — TS 5.4 は
     * dynamic import を Promise.resolve().then(() => require(...)) に変換する）、純
     * ESM ファイルの読み込みには使えない（ERR_REQUIRE_ESM 相当で失敗する）。
     * そのため resolver の関数は import せず、`node --input-type=module -e <script>`
     * で別プロセス（ネイティブ ESM ローダー）を起動して composeState() の生の戻り値
     * （base + items）だけを受け取る（子プロセス方式。task.md が明示したフォールバックを
     * 採用）。previewUrl の組み立てとフィールド正規化は TypeScript 側の純関数
     * （resolveResolverPreviewUrl / toResolverAssetCatalogViewItem）が担う —
     * 文字列テンプレートの中身をできるだけ薄くし、ロジックを単体テスト可能にするため。
     */
    /**
     * resolver 合成カタログの取得 + 取得状態。status='failed' になるのは
     * (a) 開発配置に asset-resolver が見つからない (b) 子プロセスが非 0 終了
     * （オフライン等 — composeState() 内の loadCatalog() がキャッシュも無ければ例外を投げ、
     * それが未捕捉のままプロセスを非 0 終了させる） (c) 応答 JSON が解釈できない、の 3 パターン。
     * いずれも fail-soft（ローカル catalog/ の表示は継続）だが、原因（error）は
     * 開発者向け折りたたみでの手がかりに残す。
     */
    protected async loadResolverCatalogItems(intent: 'automatic' | 'user' = 'automatic', language: 'ja' | 'en' = 'ja'): Promise<{
        items: AssetCatalogViewItem[];
        status: 'ok' | 'failed';
        entitlementsStatus: AssetEntitlementsStatus;
        entitledProducts: EntitledProduct[];
        error?: string;
    }> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) {
            return {
                items: [],
                status: 'failed',
                entitlementsStatus: 'error',
                entitledProducts: [],
                error: t('project.workspace.service.assetResolverNotFoundCheckDevelopmentMessage')
            };
        }
        const stateModuleUrl = pathToFileURL(join(srcDir, 'state.mjs')).toString();
        const script = `
import { composeState } from ${JSON.stringify(stateModuleUrl)};
const { base, items, entitlementsStatus, entitledProducts } = await composeState({ intent: ${JSON.stringify(intent)} });
process.stdout.write(JSON.stringify({ base, items, entitlementsStatus, entitledProducts }));
`;
        const { code, stdout, stderr } = await this.runResolverScript(script);
        if (code !== 0) {
            const message = (stderr || stdout).trim();
            console.warn('[akari-project] resolver カタログの取得に失敗（ローカル catalog/ のみで継続）:', message);
            return { items: [], status: 'failed', entitlementsStatus: 'error', entitledProducts: [], error: message || undefined };
        }
        let parsed: {
            base: string | null;
            items: ResolverRawCatalogItem[];
            entitlementsStatus?: AssetEntitlementsStatus;
            entitledProducts?: unknown;
        };
        try {
            parsed = JSON.parse(stdout);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.warn('[akari-project] resolver カタログの応答を解釈できませんでした:', error);
            return { items: [], status: 'failed', entitlementsStatus: 'error', entitledProducts: [], error: message };
        }
        const items = parsed.items.map(item => {
            const { previewUrl, mediaUrl, thumbUrl, previewStripUrl } = resolveResolverCatalogUrls(item, parsed.base);
            return toResolverAssetCatalogViewItem(item, previewUrl, mediaUrl, thumbUrl, previewStripUrl, language);
        });
        const entitlementsStatus = parsed.entitlementsStatus;
        const validEntitlementsStatuses: AssetEntitlementsStatus[] = ['ok', 'no_credentials', 'unauthorized', 'error'];
        return {
            items,
            status: 'ok',
            entitlementsStatus: entitlementsStatus && validEntitlementsStatuses.includes(entitlementsStatus)
                ? entitlementsStatus
                : 'error',
            entitledProducts: normalizeEntitledProducts(parsed.entitledProducts)
        };
    }

    /**
     * resolver 直行の取得 + プロジェクト配置。resolve.mjs の resolve() をそのまま呼ぶ
     * （fail-closed・sha256 検証・validate-asset・entitlements 判定は resolver 側の
     * 実装をそのまま透過する — ここでは再実装しない）。
     * ref は category/id。bare id は一意な場合だけ互換解決される。
     */
    async resolveAsset(ref: string, projectUri: string, options?: { force?: boolean }): Promise<AssetResolveOutcome> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) {
            return { success: false, error: t('project.workspace.service.assetResolverNotFoundCheckDevelopmentMessage') };
        }
        const projectPath = this.fsPath(projectUri);
        const module = await this.loadLibraryResolverModule(srcDir, 'resolve.mjs', 'resolve');
        const usageModule = module
            ? await this.loadLibraryResolverModule(srcDir, 'library-usage.mjs', 'appendLibraryUsage') : null;
        if (module && usageModule) {
            try {
                const result = await module.resolve(ref, { project: projectPath, reference: true, force: options?.force === true });
                if (result.referenced) {
                    await usageModule.appendLibraryUsage({ category: result.category, id: result.id, project: projectPath });
                }
                return assetResolveOutcome({ success: true, ...result },
                    join(projectPath, 'assets', result.category ?? '', result.id ?? ref.slice(ref.lastIndexOf('/') + 1)));
            } catch (error) {
                return { success: false, error: error instanceof Error ? error.message : String(error) };
            }
        }
        const resolveModuleUrl = pathToFileURL(join(srcDir, 'resolve.mjs')).toString();
        const script = `
import { resolve } from ${JSON.stringify(resolveModuleUrl)};
try {
  const result = await resolve(${JSON.stringify(ref)}, { project: ${JSON.stringify(projectPath)}, reference: true, force: ${options?.force === true} });
  if (result.referenced) {
    const { appendLibraryUsage } = await import(${JSON.stringify(pathToFileURL(join(srcDir, 'library-usage.mjs')).toString())});
    await appendLibraryUsage({ category: result.category, id: result.id, project: ${JSON.stringify(projectPath)} });
  }
  process.stdout.write(JSON.stringify({ success: true, ...result }));
} catch (error) {
  process.stdout.write(JSON.stringify({ success: false, error: error && error.message ? error.message : String(error) }));
}
`;
        const { code, stdout, stderr } = await this.runResolverScript(script, undefined, 5 * 60_000);
        if (code !== 0) {
            return { success: false, error: (stderr || stdout || t('project.workspace.service.resolverScriptExitedUnexpectedlyExitCodeMessage', { code: code })).trim() };
        }
        try {
            const parsed = JSON.parse(stdout);
            return assetResolveOutcome(parsed, join(projectPath, 'assets', parsed.category ?? '', parsed.id ?? ref.slice(ref.lastIndexOf('/') + 1)));
        } catch {
            return { success: false, error: t('project.workspace.service.couldNotParseResolverResponseError', { value1: stdout.slice(0, 300) }) };
        }
    }

    async fetchRefPlaybook(id: string, projectUri: string): Promise<RefPlaybookFetchOutcome> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) {
            return { ok: false, error: 'unsupported', id: null };
        }
        const module = await this.loadLibraryResolverModule(srcDir, 'refs-playbook.mjs', 'fetchRefPlaybook');
        if (!module) {
            return { ok: false, error: 'unsupported', id: null };
        }
        try {
            const result = await module.fetchRefPlaybook({
                id,
                projectDir: this.fsPath(projectUri),
                env: process.env
            });
            if (result && result.ok === true) {
                return {
                    ok: true,
                    status: result.status === 'already' ? 'already' : 'fetched',
                    id: String(result.id),
                    title: String(result.title),
                    version: String(result.version),
                    path: String(result.path),
                    chars: Number(result.chars)
                };
            }
            return {
                ok: false,
                error: isRefPlaybookErrorReason(result?.error) ? result.error : 'network',
                id: typeof result?.id === 'string' ? result.id : null,
                ...(typeof result?.labUrl === 'string' ? { labUrl: result.labUrl } : {})
            };
        } catch {
            return { ok: false, error: 'network', id: null };
        }
    }

    /** カタログ外の素材は resolve() を通さず、入力と配置先を検証して参照台帳に記帳する。 */
    async placeLibraryAsset(source: LibraryAssetPlacementSource, projectUri: string): Promise<AssetResolveOutcome> {
        try {
            const srcDir = await this.findAssetResolverSrcDir();
            if (!srcDir) {
                return { success: false, error: t('project.workspace.service.assetResolverNotFoundCheckDevelopmentMessage') };
            }
            const projectPath = this.fsPath(projectUri);
            const module = await this.loadLibraryResolverModule(srcDir, 'place-library-asset.mjs', 'placeLibraryAsset');
            if (module) {
                const outcome = await module.placeLibraryAsset(source, projectPath);
                return assetResolveOutcome(outcome, join(projectPath, 'assets', source.category, source.id));
            }
            const script = `
import { placeLibraryAsset } from ${JSON.stringify(pathToFileURL(join(srcDir, 'place-library-asset.mjs')).toString())};
try {
    process.stdout.write(JSON.stringify(await placeLibraryAsset(${JSON.stringify(source)}, ${JSON.stringify(projectPath)})));
} catch (error) {
    process.stdout.write(JSON.stringify({ success: false, error: error instanceof Error ? error.message : String(error) }));
}
`;
            const { code, stdout, stderr } = await this.runResolverScript(script);
            if (code !== 0) {
                return { success: false, error: (stderr || stdout || t('project.workspace.service.assetPlacementExitedUnexpectedlyExitCodeMessage', { code: code })).trim() };
            }
            const outcome = JSON.parse(stdout);
            return assetResolveOutcome(outcome, join(projectPath, 'assets', source.category, source.id));
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    }

    async recordLibraryUsage(category: string, id: string, projectUri: string): Promise<void> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const module = await this.loadLibraryResolverModule(srcDir, 'library-usage.mjs', 'appendLibraryUsage');
        if (module) {
            await module.appendLibraryUsage({ category, id, project: this.fsPath(projectUri) });
            return;
        }
        const result = await this.runResolverScript(`
import { appendLibraryUsage } from ${JSON.stringify(pathToFileURL(join(srcDir, 'library-usage.mjs')).toString())};
await appendLibraryUsage(${JSON.stringify({ category, id, project: this.fsPath(projectUri) })});
`);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotWriteUsageRecordError'));
    }

    async getLibraryUsage(): Promise<Record<string, { count: number; lastUsedAt: string; projects: string[] }>> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) return {};
        const module = await this.loadLibraryResolverModule(srcDir, 'library-usage.mjs', 'readLibraryUsage');
        if (module) return module.readLibraryUsage();
        const result = await this.runResolverScript(`
import { readLibraryUsage } from ${JSON.stringify(pathToFileURL(join(srcDir, 'library-usage.mjs')).toString())};
process.stdout.write(JSON.stringify(await readLibraryUsage()));
`);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotReadUsageRecordError'));
        return JSON.parse(result.stdout);
    }

    async getLibraryFavorites(): Promise<string[]> {
        return readLibraryFavorites(libraryFavoritesPath());
    }

    async setLibraryFavorite(key: string, favorite: boolean): Promise<string[]> {
        return setLibraryFavorite(libraryFavoritesPath(), key, favorite === true);
    }

    async getBrandKitColors(): Promise<string[]> {
        return readBrandKit(brandKitPath());
    }

    async updateBrandKitColor(op: 'add' | 'remove', color: string): Promise<string[]> {
        return updateBrandKit(brandKitPath(), op === 'remove' ? 'remove' : 'add', color);
    }

    async checkLibrary(projectUri?: string): Promise<{ ok: number; warnings: import('../common/akari-project-protocol').LibraryCheckFinding[]; errors: import('../common/akari-project-protocol').LibraryCheckFinding[] }> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const project = projectUri ? this.fsPath(projectUri) : undefined;
        const result = await this.runResolverScript(`
import { checkLibrary } from ${JSON.stringify(pathToFileURL(join(srcDir, 'library-check.mjs')).toString())};
process.stdout.write(JSON.stringify(await checkLibrary({ project: ${JSON.stringify(project)} })));
`);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotCheckLibraryError'));
        return JSON.parse(result.stdout);
    }

    async projectCredits(projectUri: string): Promise<string[]> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const module = await this.loadLibraryResolverModule(srcDir, 'library-check.mjs', 'projectCredits');
        if (module) return module.projectCredits(this.fsPath(projectUri));
        const result = await this.runResolverScript(`
import { projectCredits } from ${JSON.stringify(pathToFileURL(join(srcDir, 'library-check.mjs')).toString())};
process.stdout.write(JSON.stringify(await projectCredits(${JSON.stringify(this.fsPath(projectUri))})));
`);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotReadCreditsError'));
        return JSON.parse(result.stdout);
    }

    async listProjectAssetReferences(projectUri: string): Promise<ProjectAssetReference[]> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const module = await this.loadLibraryResolverModule(srcDir, 'project-reference-listing.mjs', 'listProjectAssetReferences');
        if (module) return module.listProjectAssetReferences(this.fsPath(projectUri));
        const script = `
import { listProjectAssetReferences } from ${JSON.stringify(pathToFileURL(join(srcDir, 'project-reference-listing.mjs')).toString())};
process.stdout.write(JSON.stringify(await listProjectAssetReferences(${JSON.stringify(this.fsPath(projectUri))})));
`;
        const result = await this.runResolverScript(script);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotLoadReferenceLedgerError'));
        return JSON.parse(result.stdout);
    }

    async removeProjectAssetReference(projectUri: string, reference: { category: string; id: string }): Promise<void> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const module = await this.loadLibraryResolverModule(srcDir, 'project-references.mjs', 'removeProjectReference');
        if (module) {
            await module.removeProjectReference(this.fsPath(projectUri), reference);
            return;
        }
        const result = await this.runResolverScript(`
import { removeProjectReference } from ${JSON.stringify(pathToFileURL(join(srcDir, 'project-references.mjs')).toString())};
await removeProjectReference(${JSON.stringify(this.fsPath(projectUri))}, ${JSON.stringify(reference)});
`);
        if (result.code !== 0) throw new Error(result.stderr || t('project.workspace.service.couldNotRemoveReferenceError'));
    }

    async bundleProjectAssets(projectUri: string, dryRun: boolean): Promise<AssetBundleOutcome> {
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) throw new Error(t('project.workspace.service.assetResolverNotFoundMessage'));
        const before = await this.listProjectAssetReferences(projectUri);
        const result = await this.runNodeScript(resolve(srcDir, '../bin/akari-assets.mjs'),
            ['bundle', '--project', this.fsPath(projectUri), ...(dryRun ? ['--dry-run'] : [])]);
        if (dryRun && result.code !== 0) throw new Error(result.stderr || result.stdout);
        const keys = new Set(result.stdout.split(/\r?\n/).filter(line => line.startsWith(t('project.workspace.service.scheduledCopyLabel')))
            .map(line => line.slice(t('project.workspace.service.scheduledCopyLabel').length)));
        const planned = dryRun ? before.filter(entry => keys.has(`${entry.category}/${entry.id}`)) : before;
        const remaining = dryRun ? [] : await this.listProjectAssetReferences(projectUri);
        const remainingKeys = new Set(remaining.map(entry => `${entry.category}/${entry.id}`));
        return {
            planned, bytes: planned.reduce((sum, entry) => sum + entry.files.reduce((n, file) => n + file.bytes, 0), 0),
            unknownSizeCount: planned.filter(entry => !entry.files.length).length,
            restrictedCount: restrictedReferenceCount(planned),
            materialized: dryRun ? [] : before.map(entry => `${entry.category}/${entry.id}`).filter(key => !remainingKeys.has(key)),
            failures: remaining.map(entry => {
                const key = `${entry.category}/${entry.id}`;
                const line = result.stderr.split(/\r?\n/).find(value => value.trim().startsWith(`${key}:`));
                return { key, message: line?.trim().slice(key.length + 1).trim()
                    ?? (result.stderr || t('project.workspace.service.couldNotDownloadRemainsReferenceLedgerError')) };
            })
        };
    }

    /**
     * findEditLintCli と同じ「開発時 cwd 相対 / パッケージ時 __dirname 相対 /
     * パッケージ時 resourcesPath 基点」の候補列挙規約（packaged-tool-candidates.ts の
     * assetResolverSrcCandidates が純関数として切り出し済み）。state.mjs の存在で
     * asset-resolver の src/ を特定する。
     */
    protected async findAssetResolverSrcDir(): Promise<string | undefined> {
        const candidates = assetResolverSrcCandidates(__dirname, process.cwd(), this.resourcesPath());
        for (const candidate of candidates) {
            if (await this.isFile(join(candidate, 'state.mjs'))) {
                return candidate;
            }
        }
        return undefined;
    }

    /**
     * ネイティブ ESM ローダーで inline スクリプトを走らせる（`--input-type=module -e`）。
     * runNodeScript と同じ ELECTRON_RUN_AS_NODE 対応（Electron パッケージ版で
     * process.execPath が Electron 実行体を指す場合に必要）。spawn 自体が失敗した
     * 場合も例外を投げず code=2 として返す（呼び出し側の fail-soft 処理を単純にする）。
     */
    protected libraryResolverImports = new Map<string, Promise<Record<string, any> | null>>();

    protected async loadLibraryResolverModule(srcDir: string, file: string, requiredExport: string): Promise<Record<string, any> | null> {
        const key = `${srcDir}/${file}`;
        let module = this.libraryResolverImports.get(key);
        if (!module) {
            module = Promise.resolve().then(() => {
                const importEsm = new Function('specifier', 'return import(specifier)') as
                    (specifier: string) => Promise<Record<string, any>>;
                return importEsm(pathToFileURL(join(srcDir, file)).toString());
            }).catch(() => null);
            this.libraryResolverImports.set(key, module);
        }
        const loaded = await module;
        return loaded && typeof loaded[requiredExport] === 'function' ? loaded : null;
    }

    protected async runResolverScript(script: string, input?: string, timeoutMs?: number): Promise<{ code: number; stdout: string; stderr: string }> {
        return new Promise(resolvePromise => {
            const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
                env: childProcessEnv({ ...process.env, ELECTRON_RUN_AS_NODE: '1' }),
                stdio: ['pipe', 'pipe', 'pipe']
            });
            child.stdin.on('error', () => { /* Early process exit is reported below. */ });
            child.stdin.end(input);
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', chunk => stdout += chunk.toString());
            child.stderr.on('data', chunk => stderr += chunk.toString());
            const timer = timeoutMs ? setTimeout(() => {
                child.kill();
                resolvePromise({ code: 2, stdout, stderr: t('project.workspace.service.assetDownloadTimedOutAfterMinutesMessage') });
            }, timeoutMs) : undefined;
            child.on('error', error => { if (timer) clearTimeout(timer); resolvePromise({ code: 2, stdout, stderr: String(error) }); });
            child.on('close', code => { if (timer) clearTimeout(timer); resolvePromise({ code: code ?? 2, stdout, stderr }); });
        });
    }

    async watchProject(projectUri: string): Promise<void> {
        const root = this.fsPath(projectUri);
        if (this.watchers.has(root)) {
            return;
        }
        if (!(await this.looksLikeAkariProject(root))) {
            return;
        }
        await this.ensureRuntimeDirectories(root);
        // 開いたときの同梱スキル同期（task 2026-10-19-project-skills-sync-r2）。作成・変換を
        // 経ていない古いプロジェクトでも、ここで .claude/skills が最新の同梱スキルへ揃う。
        // 署名が同じなら何も書かない。失敗は warn に留め、プロジェクトは普通に開く。
        await this.ensureProjectSkillsSynced(root);
        await this.ensureProjectAgentSettings(root);
        await this.ensureGitInitialized(root);
        await this.migrateHistoryPolicy(root);
        const eventsDirectory = join(root, '.akari', 'events');
        try {
            const watcher = this.watchEventsDirectory(eventsDirectory, (_event, fileName) => {
                if (fileName?.toString().endsWith('.json')) {
                    this.queueEvent(root, join(eventsDirectory, fileName.toString()));
                }
            });
            this.nativeEventWatchers.add(root);
            watcher.on('error', error => {
                console.warn('[akari-project] native event watcher unavailable; using polling:', error.message);
                watcher.close();
                this.installPollingWatcher(root, eventsDirectory);
            });
            this.watchers.set(root, watcher);
        } catch (error) {
            console.warn('[akari-project] native event watcher unavailable; using polling:', error);
            this.installPollingWatcher(root, eventsDirectory);
        }
        for (const name of await fs.readdir(eventsDirectory)) {
            if (name.endsWith('.json')) {
                await this.handleEvent(root, join(eventsDirectory, name));
            }
        }
    }

    protected watchEventsDirectory(directory: string, listener: Parameters<typeof watch>[1]): ReturnType<typeof watch> {
        return watch(directory, listener);
    }

    /** Long wait over the existing project watcher. The browser only polls every 10s if it fails. */
    async waitForGateChange(projectUri: string, afterRevision: number): Promise<{ revision: number; watching: boolean }> {
        await this.watchProject(projectUri);
        const root = this.fsPath(projectUri);
        const state = () => ({ revision: this.gateRevisions.get(root) ?? 0, watching: this.nativeEventWatchers.has(root) });
        if (state().revision !== afterRevision) return state();
        return new Promise(resolvePromise => {
            const waiters = this.gateWaiters.get(root) ?? new Set<() => void>();
            this.gateWaiters.set(root, waiters);
            const timeout = setTimeout(done, state().watching ? 30000 : 10000);
            function done(): void {
                clearTimeout(timeout);
                waiters.delete(done);
                resolvePromise(state());
            }
            waiters.add(done);
        });
    }

    protected signalGateChange(root: string, changed = true): void {
        if (changed) this.gateRevisions.set(root, (this.gateRevisions.get(root) ?? 0) + 1);
        for (const wake of this.gateWaiters.get(root) ?? []) wake();
    }

    protected queueEvent(root: string, eventPath: string): void {
        if (this.processedEvents.has(eventPath)) {
            return;
        }
        const oldTimer = this.pendingEvents.get(eventPath);
        if (oldTimer) {
            clearTimeout(oldTimer);
        }
        this.pendingEvents.set(eventPath, setTimeout(() => {
            this.pendingEvents.delete(eventPath);
            void this.handleEvent(root, eventPath);
        }, 150));
    }

    protected installPollingWatcher(root: string, eventsDirectory: string): void {
        this.nativeEventWatchers.delete(root);
        this.signalGateChange(root, false);
        const current = this.watchers.get(root);
        current?.close();
        const timer = setInterval(() => {
            void fs.readdir(eventsDirectory).then(names => {
                for (const name of names) {
                    if (name.endsWith('.json')) {
                        this.queueEvent(root, join(eventsDirectory, name));
                    }
                }
            }, error => console.error('[akari-project] event polling failed:', error));
        }, 10000);
        this.watchers.set(root, { close: () => clearInterval(timer) });
    }

    async recordDroppedVideos(projectUri: string, videos: DroppedVideo[]): Promise<DroppedVideoImportResult[]> {
        const root = this.fsPath(projectUri);
        await this.ensureRuntimeDirectories(root);
        const results: DroppedVideoImportResult[] = [];
        for (const video of videos) {
            if (!VIDEO_EXTENSIONS.has(extname(video.name).toLowerCase())) {
                results.push({ name: video.name, success: false, reason: 'unsupported-video' });
                continue;
            }
            if (!video.sourcePath) {
                results.push({ name: video.name, success: false, reason: 'source-path-unavailable' });
                continue;
            }

            const assetName = await this.availableName(join(root, 'assets'), this.safeFileName(video.name));
            const assetPath = join(root, 'assets', assetName);
            try {
                await fs.copyFile(video.sourcePath, assetPath, constants.COPYFILE_FICLONE);
            } catch {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: video.name, success: false, reason: 'copy-failed' });
                continue;
            }

            const sizesMatch = await Promise.all([
                fs.stat(video.sourcePath),
                fs.stat(assetPath)
            ]).then(([source, destination]) => source.size === destination.size, () => false);
            if (!sizesMatch) {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: video.name, success: false, reason: 'size-mismatch' });
                continue;
            }

            const event = {
                version: 1,
                id: this.eventId('video-added'),
                type: 'video-added',
                occurredAt: new Date().toISOString(),
                asset: `assets/${assetName}`,
                source: video.sourcePath,
                copied: true
            };
            const eventPath = join(root, '.akari', 'events', `${event.id}.json`);
            try {
                await this.writeJsonAtomic(eventPath, event);
                results.push({ name: video.name, success: true, eventUri: pathToFileURL(eventPath).toString() });
            } catch {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: video.name, success: false, reason: 'event-write-failed' });
            }
        }
        return results;
    }

    /**
     * 左パネルの素材タブが持つ汎用ドロップゾーン向け（動画/音声/画像）。
     * recordDroppedVideos と同じ「検証 → assets/ へ FICLONE 複製 → サイズ照合 →
     * .akari/events/ へ atomic write」の流儀を種類非依存に一般化したもの。
     * recordDroppedVideos 自体はウィンドウ全体のグローバルドロップ（video のみ）が
     * 引き続き使うため変更しない。
     */
    async recordDroppedAssets(projectUri: string, assets: DroppedAsset[]): Promise<DroppedAssetImportResult[]> {
        const root = this.fsPath(projectUri);
        await this.ensureRuntimeDirectories(root);
        const results: DroppedAssetImportResult[] = [];
        for (const asset of assets) {
            const kind = classifyDroppedAssetExtension(asset.name);
            if (!kind) {
                results.push({ name: asset.name, success: false, reason: 'unsupported-type' });
                continue;
            }
            if (!asset.sourcePath) {
                results.push({ name: asset.name, success: false, reason: 'source-path-unavailable' });
                continue;
            }

            const assetName = await this.availableName(join(root, 'assets'), this.safeFileName(asset.name));
            const assetPath = join(root, 'assets', assetName);
            try {
                await fs.copyFile(asset.sourcePath, assetPath, constants.COPYFILE_FICLONE);
            } catch {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: asset.name, success: false, reason: 'copy-failed' });
                continue;
            }

            const sizesMatch = await Promise.all([
                fs.stat(asset.sourcePath),
                fs.stat(assetPath)
            ]).then(([source, destination]) => source.size === destination.size, () => false);
            if (!sizesMatch) {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: asset.name, success: false, reason: 'size-mismatch' });
                continue;
            }

            const event = {
                version: 1,
                id: this.eventId(`${kind}-added`),
                type: `${kind}-added`,
                occurredAt: new Date().toISOString(),
                asset: `assets/${assetName}`,
                source: asset.sourcePath,
                copied: true
            };
            const eventPath = join(root, '.akari', 'events', `${event.id}.json`);
            try {
                await this.writeJsonAtomic(eventPath, event);
                results.push({
                    name: asset.name,
                    success: true,
                    kind,
                    assetPath: `assets/${assetName}`,
                    eventUri: pathToFileURL(eventPath).toString()
                });
            } catch {
                await fs.rm(assetPath, { force: true }).catch(() => undefined);
                results.push({ name: asset.name, success: false, reason: 'event-write-failed' });
            }
        }
        return results;
    }

    async startVoiceRecording(projectUri: string): Promise<VoiceRecordingStartResult> {
        return this.voiceRecordingWriter.start(this.fsPath(projectUri));
    }

    async appendVoiceRecording(request: { recordingId: string; pcmBase64: string }): Promise<void> {
        return this.voiceRecordingWriter.append(request);
    }

    async finishVoiceRecording(request: { recordingId: string; discard?: boolean }): Promise<VoiceRecordingFinishResult | undefined> {
        return this.voiceRecordingWriter.finish(request);
    }

    protected readonly transcriptions = new Set<string>();
    protected readonly transcribeChildren = new Map<string, Set<ChildProcess>>();
    protected readonly transcribeCancelled = new Set<string>();
    protected readonly transcribeKillTimers = new Map<string, ReturnType<typeof setTimeout>>();

    protected async materialTarget(projectRoot: string, relativePath: string): Promise<{ root: string; path: string; relativePath: string; actualPath?: string }> {
        const root = await fs.realpath(this.fsPath(projectRoot));
        const requested = resolve(root, relativePath);
        const actual = await fs.realpath(requested).catch((error: NodeJS.ErrnoException) => {
            if (error?.code === 'ENOENT') return undefined;
            throw error;
        });
        if (actual !== undefined) {
            const rel = relative(root, actual);
            if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
                throw new Error(t('project.workspace.service.specifyAssetsPathInsideProjectMessage'));
            }
            const lexicalRelative = relative(root, requested);
            if (!lexicalRelative || lexicalRelative === '..' || lexicalRelative.startsWith(`..${sep}`) || isAbsolute(lexicalRelative)) {
                throw new Error(t('project.workspace.service.specifyAssetsPathInsideProjectMessage'));
            }
            return { root, path: actual, relativePath: lexicalRelative.split(sep).join('/') };
        }
        // 実体が無い = 共有ライブラリ参照（`.akari/asset-references.json`）の可能圏。
        // 祖先の realpath containment を先に検査し、解決は asset-resolver に一任する。
        // 生の ENOENT を UI へ通さない（2026-09-26 オーナー報告）。
        const lexicalRelative = relative(root, requested);
        if (!lexicalRelative || lexicalRelative === '..' || lexicalRelative.startsWith(`..${sep}`) || isAbsolute(lexicalRelative)) {
            throw new Error(t('project.workspace.service.specifyAssetsPathInsideProjectMessage'));
        }
        const declared = lexicalRelative.split(sep).join('/');
        await this.transcribeFile(root, declared);
        const library = await this.resolveDeclaredAssetPaths(root, [declared]);
        const actualPath = library.get(declared);
        if (!actualPath) {
            throw new Error(t('project.workspace.service.assetFileNotFoundAlsoNotLabel', { declared: declared }));
        }
        // `path` は文字起こしの同一実行判定キー。library 実体にすると別プロジェクトの
        // 同じ参照素材を「実行中」と誤判定するため、宣言パス由来のプロジェクト内パスを保つ。
        return { root, path: requested, relativePath: declared, actualPath };
    }

    protected async findMediaTool(kind: 'media' | 'captions'): Promise<string> {
        const candidates = (kind === 'media' ? mediaCliCandidates : captionsCliCandidates)(__dirname, process.cwd(), this.resourcesPath());
        for (const candidate of candidates) {
            if (await fs.stat(candidate).then(stat => stat.isFile(), () => false)) return candidate;
        }
        throw new Error(t('project.workspace.service.kindCLINotFoundMessage', { kind: kind }));
    }

    async transcriptStates(request: TranscriptStatesRequest): Promise<Record<string, TranscriptState>> {
        const entries = await Promise.all(request.relativePaths.map(async rel => {
            let state: TranscriptState = 'none';
            try {
                const target = await this.materialTarget(request.projectRoot, rel);
                if (this.transcriptions.has(target.path)) state = 'running';
                else {
                    const analysis = JSON.parse(await fs.readFile(join(target.root, '.akari/sidecars', `${target.relativePath}.analysis/analysis.json`), 'utf8'));
                    if (Array.isArray(analysis.transcript) && analysis.transcript.length >= 1) state = 'done';
                }
            } catch { /* Missing or invalid sidecars remain pending. */ }
            return [rel, state] as const;
        }));
        return Object.fromEntries(entries);
    }

    async transcribeMaterial(request: TranscribeMaterialRequest): Promise<void> {
        this.assertTranscribablePath(request.relativePath, request.projectRoot);
        const target = await this.materialTarget(request.projectRoot, request.relativePath);
        if (this.transcriptions.has(target.path)) throw new Error(t('project.workspace.service.assetIsBeingTranscribedMessage'));
        const selected = [...new Set(request.compareSet ?? [])];
        if ((request.diarize || request.identify) && selected.length >= 2) {
            throw new Error(t('project.workspace.service.speakerCompareUnavailable'));
        }
        const backends = selected.length ? selected : [request.backend ?? 'auto'];
        if (backends.some(backend => !/^(auto|speech-analyzer|whisper-cpp|cloud:[A-Za-z0-9_-]+)$/.test(backend))) {
            throw new Error(t('project.workspace.service.invalidTranscriptEngineError'));
        }
        transcribeSpeakerArgs(target.relativePath, backends[0], request);
        const channelMatch = /^(.*[\\/]channels[\\/][^\\/]+)[\\/]videos[\\/][^\\/]+[\\/]?$/u.exec(target.root);
        const selectedPeople = identifyPersonIds(request.people, channelMatch ? basename(channelMatch[1]) : undefined);
        this.transcriptions.add(target.path);
        let peopleFile: string | undefined;
        const trackChild = (child: ChildProcess): void => {
            const children = this.transcribeChildren.get(target.path) ?? new Set<ChildProcess>();
            children.add(child);
            this.transcribeChildren.set(target.path, children);
            child.once('close', () => {
                children.delete(child);
                if (!children.size) {
                    this.transcribeChildren.delete(target.path);
                }
            });
            if (this.transcribeCancelled.has(target.path)) child.kill('SIGTERM');
        };
        const publish = async (status: MaterialTranscriptEvent['status'], stage: MaterialTranscriptEvent['stage'],
            backend?: string, error?: string, elapsed_sec?: number): Promise<void> => {
            const id = this.eventId('material-transcript');
            await this.writeJsonAtomic(join(target.root, '.akari/events', `${id}.json`), {
                version: 1, id, type: 'material-transcript', relativePath: target.relativePath,
                status, stage, backend, error, elapsed_sec
            }).catch(error => console.warn('[akari-project] transcript event:', error));
        };
        const failures: string[] = [];
        let cancelled = false;
        try {
            if (request.identify && selectedPeople && channelMatch) {
                const channelRoot = channelMatch[1];
                const source = await fs.readFile(join(channelRoot, 'people.json'), 'utf8');
                peopleFile = join(channelRoot, `.people-identify-${process.pid}-${Date.now()}.json`);
                await fs.writeFile(peopleFile, filterIdentifyPeople(source, new Set(selectedPeople)), 'utf8');
            }
            const cli = await this.findMediaTool('media');
            const results = await Promise.all(backends.map(async (backend, index) => {
                const started = Date.now();
                await publish('running', 'transcribing', backend);
                try {
                    // media.mjs has no --approved option. Its runCloud delegates to the existing
                    // transcribe-cloud.mjs --send --approved path; gate entry here, before spawn.
                    if (backend.startsWith('cloud:') && request.approved !== true) throw new Error(t('project.workspace.service.audioUploadHasNotBeenApprovedMessage'));
                    const result = await this.runNodeScript(cli,
                        transcribeSpeakerArgs(target.relativePath, backend, index === 0 ? request : {}, index === 0 ? peopleFile : undefined),
                        target.root, trackChild, { releasePowerThrottling: true });
                    if (result.code !== 0) throw new Error(result.stderr.trim() || t('project.workspace.service.transcribeFailedError'));
                    if (backends.length > 1) await publish('completed', 'completed', backend, undefined, (Date.now() - started) / 1000);
                    return { backend, stdout: result.stdout };
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    failures.push(`${backend}: ${message}`);
                    if (backends.length > 1 && !this.transcribeCancelled.has(target.path)) await publish('failed', 'failed', backend, message);
                    return undefined;
                }
            }));
            const completed = results.filter((result): result is NonNullable<typeof result> => !!result);
            // Each CLI writes analysis under its own lock. Once all writers have finished,
            // retain the first selected engine's normalized (word-book processed) CLI result.
            if (!this.transcribeCancelled.has(target.path) && backends.length > 1 && results[0]) {
                const baseline = results[0].stdout.trim().split('\n').flatMap(line => {
                    try { const value = JSON.parse(line); return Array.isArray(value.segments) ? [value.segments] : []; }
                    catch { return []; }
                }).pop();
                if (baseline) {
                    const importModule = new Function('url', 'return import(url)');
                    const record = await importModule(pathToFileURL(resolve(dirname(cli), '../src/media/record.mjs')).href);
                    await record.updateAnalysisTranscript({ projectRoot: target.root, projectRelative: target.relativePath }, () => baseline);
                }
            }
            const generate = async (stage: 'diffing' | 'cutting', args: string[]): Promise<void> => {
                await publish('running', stage);
                const result = await this.runNodeScript(cli, args, target.root, trackChild);
                if (result.code !== 0) {
                    const message = result.stderr.trim() || t('project.workspace.service.stageFailedMessage', { stage: stage });
                    failures.push(message);
                    await publish('failed', stage, undefined, message);
                } else await publish('completed', stage);
            };
            if (!this.transcribeCancelled.has(target.path) && completed.length >= 2) await generate('diffing', ['transcribe-diff', target.relativePath,
                '--engines', completed.map(result => result.backend.replace(/:/g, '-')).join(',')]);
            if (!this.transcribeCancelled.has(target.path) && request.autoCuts && completed.length) await generate('cutting', ['transcribe-cuts', target.relativePath]);
        } catch (error) {
            failures.push(error instanceof Error ? error.message : String(error));
        } finally {
            if (peopleFile) await fs.rm(peopleFile, { force: true }).catch(() => undefined);
            cancelled = this.transcribeCancelled.has(target.path);
            await publish(cancelled ? 'cancelled' : failures.length ? 'failed' : 'completed', 'completed', undefined,
                cancelled ? undefined : failures.join(' / ') || undefined);
            this.transcriptions.delete(target.path);
            this.transcribeCancelled.delete(target.path);
            const timer = this.transcribeKillTimers.get(target.path);
            if (timer) clearTimeout(timer);
            this.transcribeKillTimers.delete(target.path);
        }
        if (cancelled) throw new Error(t('project.workspace.service.transcriptCanceledMessage'));
        if (failures.length) throw new Error(failures.join(' / '));
    }

    async cancelTranscribe(request: CancelTranscribeRequest): Promise<void> {
        const target = await this.materialTarget(request.projectRoot, request.relativePath);
        if (!this.transcriptions.has(target.path)) return;
        this.transcribeCancelled.add(target.path);
        const children = [...(this.transcribeChildren.get(target.path) ?? [])];
        for (const child of children) {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        }
        const previousTimer = this.transcribeKillTimers.get(target.path);
        if (previousTimer) clearTimeout(previousTimer);
        this.transcribeKillTimers.set(target.path, setTimeout(() => {
                this.transcribeKillTimers.delete(target.path);
                for (const child of this.transcribeChildren.get(target.path) ?? []) {
                    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
                }
            }, 3000));
        const id = this.eventId('material-transcript');
        await this.writeJsonAtomic(join(target.root, '.akari/events', `${id}.json`), {
            version: 1, id, type: 'material-transcript', relativePath: target.relativePath,
            status: 'cancelled', stage: 'transcribing'
        }).catch(error => console.warn('[akari-project] transcript event:', error));
    }

    /** Check every existing ancestor, including sidecars and symlinks, before reading/writing. */
    protected async transcribeFile(root: string, relativePath: string): Promise<string> {
        const destination = resolve(root, relativePath);
        let current = destination;
        for (;;) {
            const real = await fs.realpath(current).catch(error => {
                if (error.code === 'ENOENT') return undefined;
                throw error;
            });
            if (real) {
                const rel = relative(root, real);
                if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(t('project.workspace.service.filesOutsideProjectAreNotSupportedMessage'));
                break;
            }
            if (dirname(current) === current) throw new Error(t('project.workspace.service.invalidPathError'));
            current = dirname(current);
        }
        return destination;
    }

    async readTranscribeArtifacts(request: TranscribeArtifactRequest): Promise<TranscribeArtifacts> {
        const target = await this.materialTarget(request.projectRoot, request.relativePath);
        const directory = `.akari/sidecars/${target.relativePath}.analysis`;
        const read = async (name: string): Promise<any> => {
            const file = await this.transcribeFile(target.root, `${directory}/${name}`);
            try { return JSON.parse(await fs.readFile(file, 'utf8')); }
            catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        };
        const transcriptsPath = await this.transcribeFile(target.root, `${directory}/transcripts`);
        const names = await fs.readdir(transcriptsPath).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
        const transcripts = await Promise.all(names.filter(name => /^[A-Za-z0-9_-]+\.json$/.test(name)).sort()
            .map(name => read(`transcripts/${name}`)));
        return { transcripts: transcripts.filter(Boolean).map(({ backend, generated_at, elapsed_sec, cost_usd, segments }) =>
            ({ backend, generated_at, elapsed_sec, cost_usd, segments })), diff: await read('diff.json'), cuts: await read('cuts.json') };
    }

    protected readonly transcribeWrites = new Map<string, Promise<unknown>>();
    protected async serializeTranscribeWrite<T>(key: string, action: () => Promise<T>): Promise<T> {
        const previous = this.transcribeWrites.get(key) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(action);
        this.transcribeWrites.set(key, next);
        try { return await next; } finally { if (this.transcribeWrites.get(key) === next) this.transcribeWrites.delete(key); }
    }

    async buildCaptions(request: BuildCaptionsRequest & { editUri?: string }): Promise<BuildCaptionsResult> {
        const root = await fs.realpath(this.fsPath(request.projectRoot));
        const editPath = await this.timelineEditFile(root, request.editUri);
        const edit = JSON.parse(await fs.readFile(editPath, 'utf8'));
        const sources: { id: string; path: string }[] = Array.isArray(edit.sources) ? edit.sources : [];
        const source = request.source === undefined && sources.length === 1 ? sources[0]
            : sources.find(item => item.id === request.source);
        if (!source) throw new Error(t('project.workspace.service.chooseAssetAction', { value1: sources.map(item => item.id).join(', ') }));
        this.assertTranscribablePath(source.path, root);
        if (basename(editPath) !== 'edit.json') throw new Error(t('project.workspace.service.captionGenerationCLIdoesNotSupportMessage'));
        await this.materialTarget(root, source.path);
        if (request.transcribeFirst) await this.transcribeMaterial({ projectRoot: root, relativePath: source.path,
            backend: request.backend, compareSet: request.compareSet, autoCuts: request.autoCuts, approved: request.approved });
        const cli = await this.findMediaTool('captions');
        const result = await this.runNodeScript(cli, [root, '--source', source.id, ...(request.force ? ['--force'] : []),
            ...(request.retime ? ['--retime'] : []),
            ...(request.dryRun ? ['--dry-run', '--json'] : [])], root);
        return interpretCaptionsResult(result.code, result.stdout, result.stderr);
    }

    protected assertTranscribablePath(path: string, projectRoot: string): void {
        const eligibility = captionSourcePathRule(path, projectRoot);
        if (eligibility.status === 'excluded') throw new Error(eligibility.reason);
    }

    protected async timelineEditFile(root: string, editUri?: string): Promise<string> {
        const name = editUri ? basename(this.fsPath(editUri)) : 'edit.json';
        if (!isTimelineEditFileName(name)) throw new Error(t('project.workspace.service.invalidEditDataFileNameError'));
        const file = await this.transcribeFile(root, name);
        if (editUri && await fs.realpath(this.fsPath(editUri)) !== await fs.realpath(file)) {
            throw new Error(t('project.workspace.service.editDataOutsideProjectCannotBeMessage'));
        }
        return file;
    }

    /**
     * packages/edit-lint の既存 CLI を子プロセスで呼ぶだけ（読み取り専用・再実装しない）。
     * edit.json が無いプロジェクトは呼び出し自体を省略し、バッジを非表示にできるよう
     * available=false を返す。CLI 自身の exit code は 0=pass/1=fail のどちらも
     * 有効な --json 出力を stdout に返すため、exit code では成否を判定しない。
     */
    async runEditLint(projectUri: string): Promise<EditLintOutcome> {
        const root = this.fsPath(projectUri);
        try {
            await fs.stat(join(root, 'edit.json'));
        } catch {
            return { available: false };
        }
        const cli = await this.findEditLintCli();
        if (!cli) {
            return { available: false };
        }
        try {
            const { code, stdout } = await this.runNodeScript(cli, [root, '--json']);
            if (code === 2) {
                return { available: false };
            }
            const parsed = JSON.parse(stdout) as { findings?: unknown };
            const findings = (Array.isArray(parsed.findings) ? parsed.findings : []).flatMap((item: unknown) => {
                if (!item || typeof item !== 'object') return [];
                const source = item as Record<string, unknown>;
                if (typeof source.message !== 'string' || !source.message.trim()) return [];
                const severity: 'error' | 'warning' | 'info' =
                    source.severity === 'error' || source.severity === 'warning' ? source.severity : 'info';
                return [{
                    severity,
                    check: typeof source.check === 'string' ? source.check : '',
                    message: source.message,
                    ...(typeof source.path === 'string' ? { path: source.path } : {})
                }];
            });
            return { available: true, issueCount: findings.length, findings };
        } catch {
            return { available: false };
        }
    }

    protected async findEditLintCli(): Promise<string | undefined> {
        const candidates = editLintCliCandidates(__dirname, process.cwd(), this.resourcesPath());
        for (const candidate of candidates) {
            try {
                if ((await fs.stat(candidate)).isFile()) {
                    return candidate;
                }
            } catch {
                // Try the next development or packaged-app location.
            }
        }
        return undefined;
    }

    /**
     * Electron の `process.resourcesPath`（`Contents/Resources` を指す）。純 node の
     * テスト実行など Electron 外では undefined — bundledMediaBinPath と同じ取得規約。
     */
    protected resourcesPath(): string | undefined {
        return (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    }

    /**
     * 子プロセスにも同梱 ffmpeg / ffprobe の所在を渡す。優先順位は media-bin と同じ
     * 明示指定 env → PATH → 同梱で、ユーザーの明示指定はそのまま通す。process.env は
     * 書き換えず、既存 resolver のキャッシュを使って子プロセス用の env だけを補う。
     */
    protected async mediaBinEnv(): Promise<Record<string, string>> {
        const env: Record<string, string> = {};
        const ffmpeg = process.env.AKARI_FFMPEG_BIN ?? await this.resolveFfmpegPath();
        const ffprobe = process.env.AKARI_FFPROBE_BIN ?? await this.resolveFfprobePath();
        if (ffmpeg !== undefined) {
            env.AKARI_FFMPEG_BIN = ffmpeg;
        }
        if (ffprobe !== undefined) {
            env.AKARI_FFPROBE_BIN = ffprobe;
        }
        return env;
    }

    /**
     * Electron のバックエンドプロセスから素の node スクリプトを起動する。
     * ELECTRON_RUN_AS_NODE はパッケージ版で process.execPath が Electron 実行体を
     * 指す場合に必要（akari-partner-server.ts の bootstrap と同じ流儀）。
     * 開発時の素の node プロセスでは無害に無視される。
     */
    protected async runNodeScript(scriptPath: string, args: string[], cwd?: string,
        onSpawn?: (child: ChildProcess) => void, options: { releasePowerThrottling?: boolean } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
        const mediaBinEnv = await this.mediaBinEnv();
        return new Promise((resolvePromise, reject) => {
            const child = spawn(process.execPath, [scriptPath, ...args], {
                env: childProcessEnv({ ...process.env, ...mediaBinEnv, ELECTRON_RUN_AS_NODE: '1' }),
                cwd,
                stdio: ['ignore', 'pipe', 'pipe']
            });
            onSpawn?.(child);
            if (options.releasePowerThrottling && child.pid) releaseProcessPowerThrottling(child.pid);
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', chunk => stdout += chunk.toString());
            child.stderr.on('data', chunk => stderr += chunk.toString());
            child.on('error', reject);
            child.on('close', code => resolvePromise({ code: code ?? 2, stdout, stderr }));
        });
    }

    /**
     * `.akari/cache/thumbnails/` に既存キャッシュがあればそれを返し、なければ ffmpeg
     * （環境変数 → PATH → 同梱バイナリから解決）で生成する。音声は波形 PNG。ffmpeg 不在・生成失敗はどちらも例外を投げず
     * available=false（プレースホルダ運用）にフォールバックする（task.md 指定）。
     * `.akari/cache/` 以外へは書かない。
     */
    async resolveMaterialThumbnail(projectUri: string, relativePath: string, kind: 'video' | 'image' | 'audio'): Promise<MaterialThumbnailOutcome> {
        const root = this.fsPath(projectUri);
        const sourcePath = join(root, relativePath);
        let stat: { size: number; mtimeMs: number };
        try {
            stat = await fs.stat(sourcePath);
        } catch {
            return { available: false };
        }
        const key = deriveThumbnailCacheKey(kind === 'audio' ? `${relativePath}:wave-v2` : relativePath, stat.size, stat.mtimeMs);
        const extension = kind === 'audio' ? '.png' : kind === 'video' ? '.jpg' : (extname(sourcePath).toLowerCase() || '.jpg');
        const cacheFileName = thumbnailCacheFileName(key, extension);
        const cacheDirectory = join(root, '.akari', 'cache', 'thumbnails');
        const cachePath = join(cacheDirectory, cacheFileName);
        const cacheRelativePath = `.akari/cache/thumbnails/${cacheFileName}`;
        if (await fs.stat(cachePath).then(() => true, () => false)) {
            return { available: true, cacheRelativePath };
        }
        const inFlight = this.thumbnailGenerationInFlight.get(cachePath);
        if (inFlight) {
            return inFlight;
        }
        const generation = this.generateThumbnail(kind, sourcePath, cacheDirectory, cachePath, cacheFileName, cacheRelativePath)
            .finally(() => this.thumbnailGenerationInFlight.delete(cachePath));
        this.thumbnailGenerationInFlight.set(cachePath, generation);
        return generation;
    }

    async materialMeta(projectUri: string, relativePaths: string[]): Promise<Record<string, MaterialMetaEntry>> {
        return this.materialMetaReader.read(this.fsPath(projectUri), relativePaths);
    }

    async resolveMaterialStrip(projectUri: string, relativePath: string, options: MaterialStripOptions): Promise<MaterialStripOutcome> {
        const root = this.fsPath(projectUri);
        const metadata = await this.materialMetaReader.read(root, [relativePath]).catch(() => ({} as Record<string, MaterialMetaEntry>));
        return this.materialStripGenerator.resolve(root, relativePath, options, metadata[relativePath]?.durationSeconds);
    }

    async readUiState(projectUri: string): Promise<Record<string, unknown>> {
        const value = await this.readJsonFile(join(this.fsPath(projectUri), '.akari', 'ui-state.json'));
        return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
    }

    async readMaterialRanges(projectUri: string): Promise<Record<string, import('../common/material-range').MaterialRange>> {
        const value = await this.readJsonFile(join(this.fsPath(projectUri), '.akari', 'material-ranges.json'));
        const ranges = value && typeof value === 'object' && !Array.isArray(value)
            ? (value as Record<string, unknown>).ranges : undefined;
        if (!ranges || typeof ranges !== 'object' || Array.isArray(ranges)) return {};
        return Object.fromEntries(Object.entries(ranges).filter(([, candidate]) => {
            if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false;
            const range = candidate as Record<string, unknown>;
            return typeof range.in === 'number' && Number.isFinite(range.in) && range.in >= 0
                && typeof range.out === 'number' && Number.isFinite(range.out) && range.out > range.in;
        })) as Record<string, import('../common/material-range').MaterialRange>;
    }

    async writeMaterialRange(projectUri: string, relativePath: string,
        range: import('../common/material-range').MaterialRange | null): Promise<void> {
        if (!relativePath) throw new Error('Material path is required');
        const destination = join(this.fsPath(projectUri), '.akari', 'material-ranges.json');
        const previous = this.materialRangeWrites.get(destination) ?? Promise.resolve();
        const write = previous.catch(() => undefined).then(async () => {
            const raw = await this.readJsonFile(destination);
            const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
            const ranges = { ...await this.readMaterialRanges(projectUri) };
            if (range === null) delete ranges[relativePath];
            else {
                if (!Number.isFinite(range.in) || range.in < 0 || !Number.isFinite(range.out) || range.out <= range.in)
                    throw new Error('Invalid material range');
                ranges[relativePath] = { in: range.in, out: range.out };
            }
            await this.writeJsonAtomic(destination, { ...current, version: 1, ranges });
        });
        this.materialRangeWrites.set(destination, write);
        try { await write; } finally {
            if (this.materialRangeWrites.get(destination) === write) this.materialRangeWrites.delete(destination);
        }
    }

    async writeUiState(projectUri: string, patch: Record<string, unknown>): Promise<void> {
        const current = await this.readUiState(projectUri);
        const merged = { ...current, ...patch };
        if (patch.materialsPane && typeof patch.materialsPane === 'object' && !Array.isArray(patch.materialsPane)) {
            const previous = current.materialsPane;
            merged.materialsPane = {
                ...(previous && typeof previous === 'object' && !Array.isArray(previous) ? previous as Record<string, unknown> : {}),
                ...patch.materialsPane as Record<string, unknown>
            };
        }
        await this.writeJsonAtomic(join(this.fsPath(projectUri), '.akari', 'ui-state.json'), merged);
    }

    protected async generateThumbnail(
        kind: 'video' | 'image' | 'audio',
        sourcePath: string,
        cacheDirectory: string,
        cachePath: string,
        cacheFileName: string,
        cacheRelativePath: string
    ): Promise<MaterialThumbnailOutcome> {
        const ffmpeg = await this.resolveFfmpegPath();
        if (!ffmpeg) {
            return { available: false };
        }
        await fs.mkdir(cacheDirectory, { recursive: true });
        const temporaryPath = join(cacheDirectory, `.tmp-${process.pid}-${cacheFileName}`);
        const scaleFilter = "scale='min(320,iw)':-2";
        // packages/audio-library-setup/shared/waveform-preview.mjs は工房 / カタログ用の正本のまま。
        // カード用は正方形 + 行折り返し版で意図的に別。同梱フォールバックは resolveFfmpegPath で保つ。
        let duration: number | undefined;
        if (kind === 'audio') {
            duration = await this.probeDurationSeconds(sourcePath);
            if (duration === undefined) {
                // 出力を指定しない ffmpeg -i は通常非ゼロ終了するが、stderr に尺を出す。
                const stderr = await execFileAsync(ffmpeg, ['-i', sourcePath])
                    .then(result => result.stderr, error => String(error.stderr ?? ''));
                const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
                if (match) {
                    const parsed = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
                    duration = Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
                }
            }
        }
        const args = kind === 'audio'
            ? ['-y', '-i', sourcePath, '-filter_complex', waveformCardFilter(duration), '-frames:v', '1', temporaryPath]
            : kind === 'video'
            ? ['-y', '-ss', '00:00:00.5', '-i', sourcePath, '-frames:v', '1', '-vf', scaleFilter, temporaryPath]
            : ['-y', '-i', sourcePath, '-vf', scaleFilter, temporaryPath];
        try {
            await execFileAsync(ffmpeg, args);
            await fs.rename(temporaryPath, cachePath);
            return { available: true, cacheRelativePath };
        } catch (error) {
            await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
            console.warn('[akari-project] thumbnail generation failed; falling back to placeholder:', error);
            return { available: false };
        }
    }

    /**
     * プロジェクト選択画面のカード用サムネを解決する。既存キャッシュがあればそれを返し、
     * なければ元動画から ffmpeg で最大 5 コマ抜いて `.akari/cache/project-card/<key>/` に貯める。
     *
     * 元の選び方はプロジェクトの進み具合そのままの 3 段（{@link ProjectCardThumbnailOrigin}）で、
     * キャッシュキーはその段の「正本ファイル」の path+size+mtime 由来。つまり
     * **書き出し直せば・編集し直せばキーが変わって自動で作り直る** — オーナーの言う
     * 「出力完了のタイミングで反映」を、render-cut にも preview にも手を入れずに実現している。
     * 同時に、既に書き出し済み／編集済みの過去プロジェクトへも遡って絵が付く。
     * ffmpeg 不在・元動画不在・生成失敗はすべて available=false（プレースホルダ運用）。
     */
    async resolveProjectCardThumbnails(projectUri: string): Promise<ProjectCardThumbnailsOutcome> {
        const root = this.fsPath(projectUri);
        const plan = await this.locateProjectCardPlan(root);
        if (!plan) {
            return { available: false };
        }
        let stat: { size: number; mtimeMs: number };
        try {
            stat = await fs.stat(plan.keyAbsolutePath);
        } catch {
            return { available: false };
        }
        const key = deriveThumbnailCacheKey(`${plan.origin}:${plan.keyPath}`, stat.size, stat.mtimeMs);
        const cacheRoot = join(root, ...PROJECT_CARD_CACHE_DIRECTORY.split('/'));
        const cacheDirectory = join(cacheRoot, key);
        const cached = await this.readProjectCardCache(cacheDirectory, key, plan.origin);
        if (cached) {
            return cached;
        }
        const inFlight = this.projectCardGenerationInFlight.get(cacheDirectory);
        if (inFlight) {
            return inFlight;
        }
        const generation = this.generateProjectCardFrames(root, cacheRoot, plan, key, cacheDirectory)
            .finally(() => this.projectCardGenerationInFlight.delete(cacheDirectory));
        this.projectCardGenerationInFlight.set(cacheDirectory, generation);
        return generation;
    }

    /**
     * カードの絵をどこから採るかを決める。良いほうから順に:
     *
     * 1. `export`   — `.akari/render.json` が記録した検収済み出力、無ければ `exports/` の最新動画
     * 2. `edit`     — `edit.json` に実際に組まれたカットがある。タイムラインを引いて各カットの該当秒
     * 3. `material` — まだ素材だけ。`assets/` の最新動画
     *
     * キャッシュキーの基準（`keyAbsolutePath`）はその段の正本ファイル: 1 は出力動画、
     * 2 は `edit.json`（編集を直したら作り直る）、3 は素材そのもの。
     */
    protected async locateProjectCardPlan(root: string): Promise<ProjectCardPlan | undefined> {
        const renderState = await this.readRenderState(root);
        const recorded = selectRenderedOutputPath(renderState);
        if (recorded) {
            const absolutePath = isAbsolute(recorded) ? recorded : join(root, recorded);
            if (await this.isReadableFile(absolutePath)) {
                return {
                    origin: 'export',
                    keyPath: this.projectRelativeOrAbsolute(root, absolutePath),
                    keyAbsolutePath: absolutePath,
                    videoPath: absolutePath,
                    renderState
                };
            }
        }
        const exported = await this.newestVideoIn(join(root, 'exports'), 1);
        if (exported) {
            return {
                origin: 'export',
                keyPath: this.projectRelativeOrAbsolute(root, exported),
                keyAbsolutePath: exported,
                videoPath: exported
            };
        }
        const editPath = join(root, 'edit.json');
        const edit = await this.readJsonFile(editPath);
        const samples = deriveEditTimelineSamples(edit, PROJECT_CARD_FRAME_COUNT);
        if (samples.length > 0) {
            return {
                origin: 'edit',
                keyPath: 'edit.json',
                keyAbsolutePath: editPath,
                samples
            };
        }
        const material = await this.newestVideoIn(join(root, 'assets'), 2);
        if (material) {
            return {
                origin: 'material',
                keyPath: this.projectRelativeOrAbsolute(root, material),
                keyAbsolutePath: material,
                videoPath: material
            };
        }
        return undefined;
    }

    /** 実際に抜く「どのファイルの・何秒地点か」の列へ落とす（存在しないファイルは落とす）。 */
    protected async resolveProjectCardShots(root: string, plan: ProjectCardPlan): Promise<ProjectCardShot[]> {
        if (plan.origin === 'edit') {
            const shots: ProjectCardShot[] = [];
            const stillsSeen = new Set<string>();
            const library = await this.resolveDeclaredAssetPaths(root, plan.samples.map(sample => sample.sourcePath));
            for (const sample of plan.samples) {
                const absolutePath = isAbsolute(sample.sourcePath)
                    ? sample.sourcePath
                    : library.get(sample.sourcePath) ?? join(root, sample.sourcePath);
                // 静止画ソースは時刻が違っても同じ絵になる。同じ 1 枚を 5 コマ並べると
                // ループが止まって見えるので、静止画は 1 回だけ採る。
                if (IMAGE_EXTENSIONS.has(extname(absolutePath).toLowerCase())) {
                    if (stillsSeen.has(absolutePath)) {
                        continue;
                    }
                    stillsSeen.add(absolutePath);
                }
                if (await this.isReadableFile(absolutePath)) {
                    shots.push({ absolutePath, seconds: sample.sourceSeconds });
                }
            }
            return shots;
        }
        const contactSheetTimestamps = plan.origin === 'export' ? readContactSheetTimestamps(plan.renderState) : [];
        const timestamps = deriveProjectCardTimestamps({
            contactSheetTimestamps,
            durationSeconds: contactSheetTimestamps.length > 0
                ? undefined
                : await this.probeDurationSeconds(plan.videoPath)
                    ?? (plan.origin === 'export' ? readPlannedDurationSeconds(plan.renderState) : undefined)
        });
        return timestamps.map(seconds => ({ absolutePath: plan.videoPath, seconds }));
    }

    /**
     * `edit.json` が宣言するプロジェクト相対パスを、実ファイルの絶対パスへ解決する。
     *
     * 参照だけで実体がプロジェクトに無い素材（`akari store` の参照配布 —
     * `.akari/asset-references.json` に記帳され、実体は素材ライブラリ側にある）は
     * `assets/<category>/<id>/<file>` が存在しないため、プロジェクト内だけを見ていると
     * 「動画は入っているのにサムネイルが出ない」になる（2026-09-26 オーナー報告）。
     * プレビュー・書き出しと同じ `asset-resolver` の shell-reference 経由で台帳を引く。
     *
     * プロジェクト内に実体があるものは resolver も同じ答えを返すため、
     * **ローカルに全部そろっているときは解決自体を省く**。
     * 編集のたびに全素材を調べるため、通常の解決では子プロセスを起こさない。
     * ESM は new Function 内の import() で読み、tsc の require() への変換を避ける。
     * 解決できないもの（resolver が無い・台帳に無い）はキーを持たず、呼び出し側は
     * 従来どおり `join(root, declared)` へ落ちる。
     */
    protected async resolveDeclaredAssetPaths(root: string, declared: string[]): Promise<Map<string, string>> {
        const resolved = new Map<string, string>();
        const missing: string[] = [];
        for (const path of new Set(declared)) {
            if (isAbsolute(path)) {
                continue;
            }
            if (!await this.isReadableFile(join(root, path))) {
                missing.push(path);
            }
        }
        if (missing.length === 0) {
            return resolved;
        }
        const srcDir = await this.findAssetResolverSrcDir();
        if (!srcDir) {
            return resolved;
        }
        type ResolveProjectAssetPath = (project: string, declared: string) => Promise<string | null>;
        const cacheOwner = this as typeof this & {
            assetResolverImports?: Map<string, Promise<ResolveProjectAssetPath>>;
        };
        const imports = cacheOwner.assetResolverImports ??= new Map<string, Promise<ResolveProjectAssetPath>>();
        let modulePromise = imports.get(srcDir);
        if (!modulePromise) {
            modulePromise = Promise.resolve().then(() => {
                const importEsm = new Function('specifier', 'return import(specifier)') as
                    (specifier: string) => Promise<{ resolveProjectAssetPath?: ResolveProjectAssetPath }>;
                return importEsm(pathToFileURL(join(srcDir, 'shell-reference.mjs')).toString());
            }).then(module => {
                if (typeof module.resolveProjectAssetPath !== 'function') {
                    throw new TypeError('resolveProjectAssetPath が見つかりません');
                }
                return module.resolveProjectAssetPath;
            });
            imports.set(srcDir, modulePromise);
        }
        try {
            const resolveProjectAssetPath = await modulePromise;
            for (const path of missing) {
                try {
                    const actual = await resolveProjectAssetPath(root, path);
                    if (actual) {
                        resolved.set(path, actual);
                    }
                } catch { /* 1 件だけ解決できなければ従来どおり見つからない扱い。 */ }
            }
            return resolved;
        } catch {
            // ESM の読み込み自体に失敗した場合だけ、従来の子プロセス経路を使う。
        }
        const result = await this.runResolverScript(`
import { resolveProjectAssetPath } from ${JSON.stringify(pathToFileURL(join(srcDir, 'shell-reference.mjs')).toString())};
const project = ${JSON.stringify(root)};
const found = {};
for (const declared of ${JSON.stringify(missing)}) {
    try {
        const actual = await resolveProjectAssetPath(project, declared);
        if (actual) found[declared] = actual;
    } catch {}
}
process.stdout.write(JSON.stringify(found));
`);
        if (result.code !== 0) {
            return resolved;
        }
        try {
            const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
            for (const [declared, actual] of Object.entries(parsed)) {
                if (typeof actual === 'string' && actual) {
                    resolved.set(declared, actual);
                }
            }
        } catch {
            // 解決できなければプロジェクト内のパスのまま（絵が出ないだけで一覧は止めない）。
        }
        return resolved;
    }

    /** `.akari/render.json` を防御的に読む（無い・壊れているときは undefined）。 */
    protected async readRenderState(root: string): Promise<RenderStateSummary | undefined> {
        const parsed = await this.readJsonFile(join(root, '.akari', 'render.json'));
        return parsed && typeof parsed === 'object' ? parsed as RenderStateSummary : undefined;
    }

    /** JSON を防御的に読む（無い・壊れているときは undefined）。 */
    protected async readJsonFile(absolutePath: string): Promise<unknown> {
        try {
            return JSON.parse(await fs.readFile(absolutePath, 'utf8'));
        } catch {
            return undefined;
        }
    }

    protected async isReadableFile(absolutePath: string): Promise<boolean> {
        return fs.stat(absolutePath).then(entry => entry.isFile(), () => false);
    }

    /** ディレクトリ配下（深さ maxDepth まで）で mtime が最も新しい動画。ドット項目は見ない。 */
    protected async newestVideoIn(directory: string, maxDepth: number): Promise<string | undefined> {
        let best: { path: string; mtimeMs: number } | undefined;
        const visit = async (current: string, depth: number): Promise<void> => {
            let entries: Dirent[];
            try {
                entries = await fs.readdir(current, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                if (entry.name.startsWith('.')) {
                    continue;
                }
                const candidate = join(current, entry.name);
                if (entry.isDirectory()) {
                    if (depth < maxDepth) {
                        await visit(candidate, depth + 1);
                    }
                    continue;
                }
                if (!entry.isFile() || !PROJECT_CARD_SOURCE_EXTENSIONS.includes(extname(entry.name).toLowerCase())) {
                    continue;
                }
                try {
                    const stat = await fs.stat(candidate);
                    if (!best || stat.mtimeMs > best.mtimeMs) {
                        best = { path: candidate, mtimeMs: stat.mtimeMs };
                    }
                } catch {
                    // 読めない項目は候補から外すだけ（列挙全体は続ける）。
                }
            }
        };
        await visit(directory, 1);
        return best?.path;
    }

    /** キャッシュ済みのコマを番号順に読み直す。1 枚も無ければ undefined（生成へ進む）。 */
    protected async readProjectCardCache(
        cacheDirectory: string,
        key: string,
        origin: ProjectCardThumbnailOrigin
    ): Promise<ProjectCardThumbnailsOutcome | undefined> {
        let names: string[];
        try {
            names = await fs.readdir(cacheDirectory);
        } catch {
            return undefined;
        }
        const frames = names
            .map(name => ({ name, index: parseProjectCardFrameIndex(name) }))
            .filter((entry): entry is { name: string; index: number } => entry.index !== undefined)
            .sort((left, right) => left.index - right.index)
            .map(entry => `${PROJECT_CARD_CACHE_DIRECTORY}/${key}/${entry.name}`);
        return frames.length > 0 ? { available: true, origin, frames } : undefined;
    }

    /**
     * コマを抜いて JPEG で貯める。1 コマ抜きに失敗しても残りは続行し、取れたぶんだけ返す
     * （fail-soft — ポスター 1 枚でもカードは成立する）。1 枚も取れなければ空のキャッシュ
     * ディレクトリを残さずに消して available=false。
     */
    protected async generateProjectCardFrames(
        root: string,
        cacheRoot: string,
        plan: ProjectCardPlan,
        key: string,
        cacheDirectory: string
    ): Promise<ProjectCardThumbnailsOutcome> {
        const ffmpeg = await this.resolveFfmpegPath();
        if (!ffmpeg) {
            return { available: false };
        }
        const shots = await this.resolveProjectCardShots(root, plan);
        if (shots.length === 0) {
            return { available: false };
        }
        await fs.mkdir(cacheDirectory, { recursive: true });
        const frames: string[] = [];
        for (let index = 0; index < shots.length; index += 1) {
            const fileName = projectCardFrameFileName(frames.length);
            const temporaryPath = join(cacheDirectory, `.tmp-${process.pid}-${fileName}`);
            try {
                await execFileAsync(ffmpeg, this.projectCardFrameArgs(shots[index], temporaryPath));
                await fs.rename(temporaryPath, join(cacheDirectory, fileName));
                frames.push(projectCardFrameRelativePath(key, frames.length));
            } catch (error) {
                await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
                console.warn('[akari-project] project card frame extraction failed; continuing with the remaining frames:', error);
            }
        }
        if (frames.length === 0) {
            await fs.rm(cacheDirectory, { recursive: true, force: true }).catch(() => undefined);
            return { available: false };
        }
        await this.pruneProjectCardCache(cacheRoot, key);
        return { available: true, origin: plan.origin, frames };
    }

    /**
     * 1 コマ抜きの ffmpeg 引数。`-ss` を `-i` の前に置く入力シークで、全デコードを避ける。
     * 静止画ソース（v1 の still image cut source）にはシークが効かないので付けない。
     */
    protected projectCardFrameArgs(shot: ProjectCardShot, temporaryPath: string): string[] {
        const still = IMAGE_EXTENSIONS.has(extname(shot.absolutePath).toLowerCase());
        return [
            '-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
            ...(still ? [] : ['-ss', shot.seconds.toFixed(3)]),
            '-i', shot.absolutePath,
            '-frames:v', '1',
            '-vf', "scale='min(480,iw)':-2",
            '-q:v', '4',
            temporaryPath
        ];
    }

    /** 世代が変わって使われなくなったキー配下を捨てる（再書き出し・再編集のたびに溜まるのを防ぐ）。 */
    protected async pruneProjectCardCache(cacheRoot: string, keepKey: string): Promise<void> {
        let entries: Dirent[];
        try {
            entries = await fs.readdir(cacheRoot, { withFileTypes: true });
        } catch {
            return;
        }
        await Promise.all(entries
            .filter(entry => entry.isDirectory() && entry.name !== keepKey)
            .map(entry => fs.rm(join(cacheRoot, entry.name), { recursive: true, force: true }).catch(() => undefined)));
    }

    /** 動画の尺（秒）。ffprobe が無い・読めないときは undefined（呼び出し側が既定へ落とす）。 */
    protected async probeDurationSeconds(videoPath: string): Promise<number | undefined> {
        const ffprobe = await this.resolveFfprobePath();
        if (!ffprobe) {
            return undefined;
        }
        try {
            const { stdout } = await execFileAsync(ffprobe, [
                '-v', 'error',
                '-show_entries', 'format=duration',
                '-of', 'default=noprint_wrappers=1:nokey=1',
                videoPath
            ]);
            const parsed = Number(stdout.trim());
            return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
        } catch {
            return undefined;
        }
    }

    /** プロジェクト内なら POSIX 区切りの相対パス、外なら絶対パス（キャッシュキーの安定化用）。 */
    protected projectRelativeOrAbsolute(root: string, absolutePath: string): string {
        const relativePath = relative(root, absolutePath);
        if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
            return absolutePath;
        }
        return relativePath.split(sep).join('/');
    }

    protected async resolveFfmpegPath(): Promise<string | undefined> {
        if (!this.ffmpegPathPromise) {
            this.ffmpegPathPromise = this.locateFfmpeg();
        }
        return this.ffmpegPathPromise;
    }

    protected async resolveFfprobePath(): Promise<string | undefined> {
        if (!this.ffprobePathPromise) {
            this.ffprobePathPromise = this.locateFfprobe();
        }
        return this.ffprobePathPromise;
    }

    /** ffprobe の解決。3 段（明示指定 env → PATH → 同梱）は {@link locateFfmpeg} と同じ。 */
    protected async locateFfprobe(): Promise<string | undefined> {
        if (process.env.AKARI_FFPROBE_BIN) {
            return process.env.AKARI_FFPROBE_BIN;
        }
        const onPath = await this.locateMediaBinOnPath('ffprobe');
        return onPath ?? this.bundledMediaBinPath('ffprobe');
    }

    /**
     * ffmpeg を解決する。優先順位は packages/media-bin の resolveFfmpeg と揃える
     * （明示指定 env → PATH → アプリ同梱バイナリ）— akari-preview/hevc-proxy.ts と
     * akari-annotations/media-cache.ts が既に同じ 3 段を実装しており、ここだけ PATH のみを
     * 見ていたため、brew 未導入の PC では同梱 ffmpeg があるのにサムネが全部
     * プレースホルダに落ちていた。見つからなければ静かに undefined（プレースホルダ運用）。
     */
    protected async locateFfmpeg(): Promise<string | undefined> {
        if (process.env.AKARI_FFMPEG_BIN) {
            return process.env.AKARI_FFMPEG_BIN;
        }
        const onPath = await this.locateFfmpegOnPath();
        return onPath ?? this.bundledMediaBinPath('ffmpeg');
    }

    /** ffmpeg を PATH から解決する。見つからなければ undefined（呼び出し側が同梱へ落とす）。 */
    protected async locateFfmpegOnPath(): Promise<string | undefined> {
        return this.locateMediaBinOnPath('ffmpeg');
    }

    /** ffmpeg / ffprobe を PATH から解決する共通実装（which / where）。 */
    protected async locateMediaBinOnPath(name: 'ffmpeg' | 'ffprobe'): Promise<string | undefined> {
        const finder = this.platform === 'win32' ? 'where' : 'which';
        try {
            const { stdout } = await execFileAsync(finder, [name]);
            return stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
        } catch {
            return undefined;
        }
    }

    /**
     * アプリ同梱バイナリの実体パス。apps/shell/package.json の extraResources
     * （resources/vendor-ffmpeg → Resources/media-bin、prepackage の
     * bundle-ffmpeg-binaries.mjs が生成）。開発時は resourcesPath が Electron 自身の
     * Resources を指すため候補は存在せず、undefined になる。
     */
    protected bundledMediaBinPath(name: 'ffmpeg' | 'ffprobe'): string | undefined {
        const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
        if (!resourcesPath) {
            return undefined;
        }
        const exe = this.platform === 'win32' ? `${name}.exe` : name;
        const candidate = join(resourcesPath, 'media-bin', exe);
        return existsSync(candidate) ? candidate : undefined;
    }

    async prepareDiffs(projectUri: string): Promise<DiffPreparationResult> {
        const root = this.fsPath(projectUri);
        if ((await this.gitEligibility(root)) !== 'own-root') {
            return { capable: false, pairs: [] };
        }
        let paths = await this.gitPaths(root, ['diff', '--name-only', '-z', 'HEAD', '--']);
        let baseRef = 'HEAD';
        if (!paths.length) {
            paths = await this.gitPaths(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD']);
            baseRef = await this.hasGitRef(root, 'HEAD^') ? 'HEAD^' : EMPTY_TREE;
        }
        const snapshotRoot = join(root, '.akari', 'diffs', `${Date.now()}`);
        const pairs: DiffResourcePair[] = [];
        for (const relativePath of paths.slice(0, 20)) {
            if (this.isInternalOrBinaryPath(relativePath)) {
                continue;
            }
            const left = join(snapshotRoot, 'before', relativePath);
            const current = join(root, relativePath);
            const before = await this.gitShow(root, baseRef, relativePath);
            if (before === undefined || before.includes('\0')) {
                continue;
            }
            await fs.mkdir(dirname(left), { recursive: true });
            await fs.writeFile(left, before, 'utf8');
            let right = current;
            try {
                const content = await fs.readFile(current);
                if (content.includes(0)) {
                    continue;
                }
            } catch {
                right = join(snapshotRoot, 'after', relativePath);
                await fs.mkdir(dirname(right), { recursive: true });
                await fs.writeFile(right, '', 'utf8');
            }
            pairs.push({
                leftUri: pathToFileURL(left).toString(),
                rightUri: pathToFileURL(right).toString(),
                label: t('project.workspace.service.viewChangesRelativePathAction', { relativePath: relativePath })
            });
        }
        return { capable: true, pairs };
    }

    protected async handleEvent(root: string, eventPath: string): Promise<void> {
        if (this.processedEvents.has(eventPath)) {
            return;
        }
        let event: AkariEvent;
        try {
            event = JSON.parse(await fs.readFile(eventPath, 'utf8')) as AkariEvent;
        } catch {
            return;
        }
        if (!event || typeof event !== 'object' || Array.isArray(event)) return;
        this.processedEvents.add(eventPath);
        const action = readAutomationEvent(event);
        if (action?.type === 'gate-requested' || action?.type === 'gate-resolved') this.signalGateChange(root);
        const message = action?.type === 'agent-action' ? action.summary : event.type && GATE_MESSAGES[event.type];
        if (!message || (await this.gitEligibility(root)) !== 'own-root') {
            return;
        }
        try {
            await this.stageProjectSnapshot(root);
            await this.commitIfChanged(root, message, action?.type === 'agent-action' ? action : undefined);
        } catch (error) {
            console.error('[akari-project] automatic snapshot failed:', error);
        }
    }

    protected async commitIfChanged(root: string, message: string, action?: AgentActionEvent): Promise<void> {
        const { stdout } = await this.runGit(root, ['diff', '--cached', '--name-only', '-z']);
        if (!stdout) {
            return;
        }
        await this.runGit(root, [
            '-c', 'user.name=AKARI Video',
            '-c', 'user.email=local@akari.video',
            'commit', '-m', message,
            ...(action ? ['-m', `AKARI-Actor: ${action.actor}\nAKARI-Files: ${action.files.join(', ')}`] : [])
        ]);
    }

    protected async automationEvents(root: string): Promise<ReturnType<typeof readAutomationEvents>> {
        const directory = join(root, '.akari', 'events');
        const names = await fs.readdir(directory).catch(() => [] as string[]);
        const contents = await Promise.all(names.filter(name => name.endsWith('.json')).map(name =>
            fs.readFile(join(directory, name), 'utf8').catch(() => '')));
        return readAutomationEvents(contents);
    }

    async pendingGates(projectUri: string): Promise<ReturnType<typeof unresolvedGates>> {
        return unresolvedGates(await this.automationEvents(this.fsPath(projectUri)));
    }

    async resolveGate(projectUri: string, requestId: string, decision: 'approved' | 'declined'): Promise<void> {
        const root = this.fsPath(projectUri);
        const request = (await this.pendingGates(projectUri)).find(gate => gate.requestId === requestId);
        if (!request) throw new Error(t('project.automation.gate.noLongerPendingError'));
        const directory = join(root, '.akari', 'events');
        const key = createHash('sha256').update(requestId).digest('hex').slice(0, 20);
        const id = `res-${key}`;
        const lockPath = join(directory, `.${id}.lock`);
        let lock: Awaited<ReturnType<typeof fs.open>>;
        try {
            lock = await fs.open(lockPath, 'wx');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
                throw new Error(t('project.automation.gate.noLongerPendingError'));
            }
            throw error;
        }
        try {
            // A second caller may have passed the first check before this lock was acquired.
            if (!(await this.pendingGates(projectUri)).some(gate => gate.requestId === requestId)) {
                throw new Error(t('project.automation.gate.noLongerPendingError'));
            }
            const occurredAt = new Date().toISOString();
            const destination = join(directory, `${occurredAt.replace(/\D/g, '')}-${id}.json`);
            const temporary = join(directory, `.${randomUUID()}.tmp`);
            const event = { version: 1, id, type: 'gate-resolved', occurredAt, requestId, decision, by: 'human' };
            try {
                await fs.writeFile(temporary, `${JSON.stringify(event)}\n`, 'utf8');
                await fs.link(temporary, destination); // Readers see a complete JSON file or no file.
                this.signalGateChange(root);
            } finally {
                await fs.rm(temporary, { force: true });
            }
        } finally {
            await lock.close();
            await fs.rm(lockPath, { force: true });
        }
    }

    async actionHistory(projectUri: string): Promise<ActionHistoryResult> {
        const root = this.fsPath(projectUri);
        if ((await this.gitEligibility(root)) !== 'own-root') return { capable: false, entries: [] };
        const shas = (await this.runGit(root, ['rev-list', 'HEAD']).catch(() => ({ stdout: '' })))
            .stdout.trim().split('\n').filter(Boolean);
        const entries: ActionHistoryResult['entries'] = [];
        for (let index = 0; index < shas.length; index += 16) {
            entries.push(...await Promise.all(shas.slice(index, index + 16).map(async sha => {
                const { stdout } = await this.runGit(root, ['show', '-s', '--format=%cI%x1f%s%x1f%b', sha]);
                const [occurredAt, summary, body] = stdout.trimEnd().split('\x1f');
                const actor = /^AKARI-Actor: (partner|external|unattended)$/m.exec(body ?? '')?.[1] as
                    'partner' | 'external' | 'unattended' | undefined;
                const paths = await this.gitPaths(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', sha]);
                return { sha, occurredAt, actor: actor ?? 'human' as const, summary,
                    fileCount: paths.filter(path => !path.startsWith('.akari/events/')).length };
            })));
        }
        return { capable: true, entries };
    }

    protected async historyRef(root: string, sha: string): Promise<string> {
        if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error(t('project.automation.history.invalidReferenceError'));
        await this.runGit(root, ['merge-base', '--is-ancestor', sha, 'HEAD']);
        return await this.hasGitRef(root, `${sha}^`) ? `${sha}^` : EMPTY_TREE;
    }

    protected historyRestorablePath(path: string): boolean {
        return !path.startsWith('assets/') && !path.startsWith('exports/')
            && !path.startsWith('.akari/events/') && !this.isInternalOrBinaryPath(path);
    }

    async prepareHistoryDiffs(projectUri: string, sha: string): Promise<DiffPreparationResult> {
        const root = this.fsPath(projectUri);
        if ((await this.gitEligibility(root)) !== 'own-root') return { capable: false, pairs: [] };
        const beforeRef = await this.historyRef(root, sha);
        const paths = await this.gitPaths(root, ['diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', sha]);
        const snapshotRoot = join(root, '.akari', 'diffs', `${Date.now()}-${randomUUID()}`);
        const pairs: DiffResourcePair[] = [];
        for (const path of paths.filter(candidate => this.historyRestorablePath(candidate))) {
            const before = await this.gitShow(root, beforeRef, path);
            const after = await this.gitShow(root, sha, path);
            if ((before === undefined || after === undefined) || before.includes('\0') || after.includes('\0')) continue;
            const left = join(snapshotRoot, 'before', path);
            const right = join(snapshotRoot, 'after', path);
            await fs.mkdir(dirname(left), { recursive: true });
            await fs.mkdir(dirname(right), { recursive: true });
            await fs.writeFile(left, before, 'utf8');
            await fs.writeFile(right, after, 'utf8');
            pairs.push({ leftUri: pathToFileURL(left).toString(), rightUri: pathToFileURL(right).toString(), label: path });
        }
        return { capable: true, pairs };
    }

    async restoreBeforeAction(projectUri: string, sha: string): Promise<void> {
        const root = this.fsPath(projectUri);
        if ((await this.gitEligibility(root)) !== 'own-root') throw new Error(t('project.automation.history.unavailableError'));
        const beforeRef = await this.historyRef(root, sha);
        const status = await this.runGit(root, ['status', '--porcelain', '-z']);
        if (status.stdout.split('\0').some(entry => entry && !entry.slice(3).startsWith('.akari/events/'))) {
            throw new Error(t('project.automation.history.saveChangesBeforeRestoreError'));
        }
        const paths = (await this.gitPaths(root, ['diff', '--name-only', '-z', 'HEAD', beforeRef, '--']))
            .filter(path => this.historyRestorablePath(path));
        for (const path of paths) {
            if (await this.hasGitRef(root, `${beforeRef}:${path}`)) {
                await this.runGit(root, ['restore', `--source=${beforeRef}`, '--staged', '--worktree', '--', path]);
            } else {
                await this.runGit(root, ['rm', '-f', '--', path]);
            }
        }
        const { stdout } = await this.runGit(root, ['show', '-s', '--format=%cI', sha]);
        const date = new Date(stdout.trim());
        const twoDigits = (value: number): string => String(value).padStart(2, '0');
        const time = `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())} `
            + `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
        await this.commitIfChanged(root, t('project.automation.history.restoredBeforeSummary', { time }));
    }

    protected async runGit(root: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
        return execFileAsync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
    }

    /** Keep approval traffic out of milestones, including requests awaiting an answer. */
    protected async stageProjectSnapshot(root: string): Promise<void> {
        await this.runGit(root, ['add', '-A', '--', '.', ':(exclude).akari/events/*']);
        const directory = join(root, '.akari', 'events');
        const names = await fs.readdir(directory).catch(() => [] as string[]);
        for (const name of names.filter(candidate => candidate.endsWith('.json'))) {
            let type: string | undefined;
            try { type = (JSON.parse(await fs.readFile(join(directory, name), 'utf8')) as AkariEvent).type; }
            catch { continue; }
            if (type !== 'gate-requested' && type !== 'gate-resolved') {
                await this.runGit(root, ['add', '--', `.akari/events/${name}`]);
            }
        }
    }

    protected async gitPaths(root: string, args: string[]): Promise<string[]> {
        try {
            const { stdout } = await this.runGit(root, args);
            return stdout.split('\0').filter(Boolean);
        } catch {
            return [];
        }
    }

    protected async gitShow(root: string, ref: string, file: string): Promise<string | undefined> {
        try {
            const { stdout } = await this.runGit(root, ['show', `${ref}:${file}`]);
            return stdout;
        } catch {
            return '';
        }
    }

    protected async hasGitRef(root: string, ref: string): Promise<boolean> {
        try {
            await this.runGit(root, ['rev-parse', '--verify', ref]);
            return true;
        } catch {
            return false;
        }
    }

    protected async isGitRepository(root: string): Promise<boolean> {
        try {
            const { stdout } = await this.runGit(root, ['rev-parse', '--is-inside-work-tree']);
            return stdout.trim() === 'true';
        } catch {
            return false;
        }
    }

    protected async isProjectGitRoot(root: string): Promise<boolean> {
        try {
            const { stdout } = await this.runGit(root, ['rev-parse', '--show-toplevel']);
            const [toplevel, target] = await Promise.all([
                fs.realpath(stdout.trim()),
                fs.realpath(root)
            ]);
            return toplevel === target;
        } catch {
            return false;
        }
    }

    protected async gitEligibility(root: string): Promise<ProjectGitEligibility> {
        if (!(await this.isGitRepository(root))) {
            return 'none';
        }
        return (await this.isProjectGitRoot(root)) ? 'own-root' : 'inside-parent-repository';
    }

    protected async looksLikeAkariProject(root: string): Promise<boolean> {
        for (const candidate of [join(root, '.akari'), join(root, '.akari', 'workflow.json')]) {
            try {
                await fs.stat(candidate);
                return true;
            } catch {
                // keep checking the next candidate
            }
        }
        return false;
    }

    protected async ensureGitInitialized(root: string): Promise<void> {
        if ((await this.gitEligibility(root)) !== 'none') {
            return;
        }
        try {
            await this.runGit(root, ['init']);
            await this.ensureHistoryIgnore(root);
            await this.stageProjectSnapshot(root);
            await this.commitIfChanged(root, t('project.workspace.service.startProjectAction'));
        } catch (error) {
            console.warn('[akari-project] deferred git init failed:', error);
        }
    }

    protected async ensureProjectAgentSettings(root: string): Promise<void> {
        const file = join(root, '.claude', 'settings.json');
        try {
            const current = await fs.readFile(file, 'utf8').catch(error => {
                if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
                throw error;
            });
            const outcome = ensureVoicesReadDenied(current);
            if (outcome.error) { console.warn('[akari-project] ' + t('project.workspace.service.settingsUpdateFailedWarning'), outcome.error); return; }
            if (!outcome.changed || outcome.text === undefined) return;
            await fs.mkdir(dirname(file), { recursive: true });
            const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
            try {
                await fs.writeFile(temporary, outcome.text, 'utf8');
                await fs.rename(temporary, file);
            } finally { await fs.rm(temporary, { force: true }); }
        } catch (error) { console.warn('[akari-project] ' + t('project.workspace.service.settingsUpdateFailedWarning'), error); }
    }

    protected async ensureHistoryIgnore(root: string): Promise<boolean> {
        const file = join(root, '.gitignore');
        const current = await fs.readFile(file, 'utf8').catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        const outcome = applyHistoryPolicy(current);
        if (outcome.changed) await fs.writeFile(file, outcome.text, 'utf8');
        return outcome.changed;
    }

    /**
     * 旧世代の `.gitignore` を現行の方針へ揃え、新たに対象外になった追跡済みファイルを
     * 履歴から外す（`git rm --cached`）。**ディスク上のファイルは消さない** — 利用者の
     * 成果物であり、消してよいかは `akari clean` の宣言表が別に判断する。
     *
     * 履歴そのもの（過去のコミットが抱える blob）は書き換えない。これは利用者の明示操作の
     * 領域であり、移行だけでは `.git` は縮まず横ばいになる（issue #48）。
     *
     * 自分がルートである git リポジトリのときだけ動く。親リポジトリの中に置かれた
     * プロジェクトの `.gitignore` を書き換えると、こちらが管理していないリポジトリの
     * 追跡対象を黙って変えてしまうため。
     */
    protected async migrateHistoryPolicy(root: string): Promise<void> {
        if ((await this.gitEligibility(root)) !== 'own-root') {
            return;
        }
        try {
            if (!(await this.ensureHistoryIgnore(root))) {
                return;
            }
            await this.runGit(root, ['add', '--', '.gitignore']);
            const untracked = await this.untrackNewlyIgnoredFiles(root);
            await this.commitIfChanged(root, untracked
                ? t('project.workspace.service.organizeGeneratedFilesExcludedChangeHistoryLabel')
                : t('project.workspace.service.updateChangeHistorySettingsLabel'));
        } catch (error) {
            console.warn('[akari-project] history policy migration failed:', error);
        }
    }

    /**
     * 追跡済みだが現在は除外対象になっているファイルを索引から外す。作業ツリーには残す。
     * 実プロジェクトでは 2,000 件規模になるため、コマンドラインの上限に当たらないよう分割する。
     */
    protected async untrackNewlyIgnoredFiles(root: string): Promise<number> {
        const files = await this.gitPaths(root, ['ls-files', '-z', '--cached', '--ignored', '--exclude-standard']);
        for (let index = 0; index < files.length; index += UNTRACK_BATCH_SIZE) {
            const batch = files.slice(index, index + UNTRACK_BATCH_SIZE);
            await this.runGit(root, ['rm', '--cached', '--quiet', '--force', '--', ...batch]);
        }
        return files.length;
    }

    /**
     * 「変更を見る」に出しても意味の無いパスか。拡張子の集合は `.gitignore` 雛形と同じ
     * `history-policy.mjs` から導く（片方だけが育つと、表示から外した生成物が履歴には
     * 積まれ続ける — issue #48）。
     */
    protected isInternalOrBinaryPath(file: string): boolean {
        if (file.startsWith('.akari/diffs/')) {
            return true;
        }
        return hasGeneratedMediaExtension(file);
    }

    protected async ensureRuntimeDirectories(root: string): Promise<void> {
        for (const directory of ['assets', 'planning', 'exports', '.akari/events', '.akari/sidecars', '.akari/diffs']) {
            await fs.mkdir(join(root, directory), { recursive: true });
        }
    }

    protected async findTemplate(): Promise<string | undefined> {
        const candidates = [
            // Packaged app location: prepackage copies the template to lib/templates/project-default,
            // and the bundled backend's __dirname resolves to lib/backend at runtime.
            resolve(__dirname, '../templates/project-default'),
            resolve(process.cwd(), '../../templates/project-default'),
            resolve(process.cwd(), 'templates/project-default'),
            resolve(__dirname, '../../../../../../../templates/project-default')
        ];
        for (const candidate of candidates) {
            try {
                if ((await fs.stat(candidate)).isDirectory()) {
                    return candidate;
                }
            } catch {
                // Try the next development or packaged-app location.
            }
        }
        return undefined;
    }

    /**
     * Locate the canonical skills tree. Packaged builds copy it to `lib/skills`;
     * development runs read the repository-root `skills/` tree directly.
     */
    protected async findBundledSkills(): Promise<string | undefined> {
        const candidates = [
            resolve(__dirname, '../skills'),
            resolve(process.cwd(), '../../skills'),
            resolve(process.cwd(), 'skills'),
            resolve(__dirname, '../../../../../../../skills')
        ];
        for (const candidate of candidates) {
            try {
                if ((await fs.stat(join(candidate, 'analyze-footage', 'SKILL.md'))).isFile()) {
                    return candidate;
                }
            } catch {
                // Try the next development or packaged-app location.
            }
        }
        return undefined;
    }

    protected async findBundledSchemas(): Promise<string | undefined> {
        const candidates = [
            resolve(__dirname, '../schemas'),
            resolve(process.cwd(), '../../packages/schemas'),
            resolve(process.cwd(), 'packages/schemas'),
            resolve(__dirname, '../../../../../../../packages/schemas')
        ];
        for (const candidate of candidates) {
            try {
                if ((await fs.stat(join(candidate, 'analysis.schema.json'))).isFile()) {
                    return candidate;
                }
            } catch {
                // Try the next development or packaged-app location.
            }
        }
        return undefined;
    }

    protected async installProjectSkills(root: string): Promise<void> {
        const source = await this.findBundledSkills();
        if (!source) {
            throw new Error(t('project.workspace.service.couldNotFindEditingSkillsProjectError'));
        }
        const destination = join(root, '.claude', 'skills');
        await this.copySkillsTree(source, destination);
        await fs.mkdir(destination, { recursive: true });

        const schemasSource = await this.findBundledSchemas();
        if (!schemasSource) {
            throw new Error(t('project.workspace.service.couldNotFindProjectSchemasError'));
        }
        const schema = JSON.parse(
            await fs.readFile(join(schemasSource, 'analysis.schema.json'), 'utf8')
        ) as { $comment?: unknown };
        const provenance = SKILLS_SCHEMA_PROVENANCE;
        schema.$comment = typeof schema.$comment === 'string'
            ? `${schema.$comment} ${provenance}`
            : provenance;
        const schemaDestination = join(destination, 'analyze-footage', 'references', 'analysis.schema.json');
        await fs.mkdir(dirname(schemaDestination), { recursive: true });
        await fs.writeFile(schemaDestination, `${JSON.stringify(schema, null, 2)}\n`, 'utf8');

        // Converting an existing folder can leave old-name copies behind. Remove only copies that
        // still match the previous stamp; keep a user-edited copy and say so on one warning line.
        const renames = await readSkillRenames(this.fsImpl, source, (message, error) =>
            console.warn(`[akari-project] ${message}`, error ?? ''));
        const cleanup = await cleanupRenamedSkillCopies({
            fs: this.fsImpl,
            destination,
            renames,
            warn: (message, error) => console.warn(`[akari-project] ${message}`, error ?? '')
        });
        for (const { from, to } of cleanup.kept) {
            console.warn(`[akari-project] ${t('project.workspace.service.renamedSkillCopyKeptWarning', { name: from, to })}`);
        }
        await writeSkillCopiesManifest(this.fsImpl, destination, source, await bundledSkillNames(this.fsImpl, source));
        await fs.writeFile(
            join(destination, 'AKARI-SKILLS-VERSION'),
            `${await this.skillsSignature(source)}\n`,
            'utf8'
        );

        await this.installSkillAdapters(root);
    }

    /**
     * 開いたときの同梱スキル同期（task 2026-10-19-project-skills-sync-r2）。同じ root の
     * 進行中 Promise に合流するので、開く経路が短時間に何度呼んでも実際の書き込みは 1 回。
     * 同期の失敗は console.warn に留め、プロジェクトを開く処理は止めない。
     */
    protected async ensureProjectSkillsSynced(root: string, options: { force?: boolean } = {}): Promise<ProjectSkillsSyncOutcome> {
        const key = resolve(root);
        const running = this.projectSkillsSyncInFlight.get(key);
        if (running) {
            if (!options.force) {
                return running;
            }
            // 強制（コマンドパレット）は進行中の同期と書き込みが重ならないよう、まず合流して待つ。
            await running.catch(() => undefined);
        }
        const task = this.runProjectSkillsSync(key, options).catch(error => {
            console.warn('[akari-project] bundled skill sync failed:', error);
            return { synced: false, added: [], updated: [], failed: ['.claude/skills'] };
        }).finally(() => {
            if (this.projectSkillsSyncInFlight.get(key) === task) {
                this.projectSkillsSyncInFlight.delete(key);
            }
        });
        this.projectSkillsSyncInFlight.set(key, task);
        return task;
    }

    async syncProjectSkills(projectUri: string, options: { force?: boolean } = {}): Promise<ProjectSkillsSyncOutcome> {
        return this.ensureProjectSkillsSynced(this.fsPath(projectUri), options);
    }

    /**
     * 同梱スキルをプロジェクトの `.claude/skills` へ上書きコピーする。同梱から消えたものは
     * 消さない・利用者が足したスキルとファイルは残す（{@link syncProjectSkillsTree}）。
     * `.claude/skills` が無い壊れたプロジェクトもここで全部入れに戻る。
     */
    protected async runProjectSkillsSync(root: string, options: { force?: boolean }): Promise<ProjectSkillsSyncOutcome> {
        const source = await this.findBundledSkills();
        if (!source) {
            console.warn('[akari-project] could not find the bundled skills tree; skipping the project skill sync');
            return { synced: false, added: [], updated: [], failed: ['.claude/skills'] };
        }
        const destination = join(root, '.claude', 'skills');
        const signature = await this.skillsSignature(source);
        const schemaSource = await this.findBundledSchemas();
        const schema = schemaSource ? {
            text: await fs.readFile(join(schemaSource, 'analysis.schema.json'), 'utf8'),
            provenance: SKILLS_SCHEMA_PROVENANCE
        } : undefined;
        if (!schema) {
            console.warn('[akari-project] could not find the bundled analysis schema; the project copy keeps its current file');
        }
        const outcome = await syncProjectSkillsTree({
            fs: this.fsImpl,
            source,
            destination,
            signature,
            force: options.force,
            schema,
            warn: (message, error) => console.warn(`[akari-project] ${message}`, error ?? '')
        });
        if (!outcome.synced) {
            return outcome;
        }
        for (const warning of outcome.warnings ?? []) {
            console.warn(`[akari-project] ${warning}`);
        }
        try {
            await this.installSkillAdapters(root);
        } catch (error) {
            console.warn('[akari-project] skill adapter update failed:', error);
        }
        // 変更履歴は「プロジェクト自身がルートの git」のときだけ積む（親リポジトリの索引を
        // 黙って動かさない — migrateHistoryPolicy と同じ判断）。git を使わないプロジェクトでは
        // commitIfChanged に到達しないので、開く処理も止まらない。ステージは同期が触った
        // スキルの置き場だけに絞る（利用者の未コミットの作業を巻き込まない）。
        if ((await this.gitEligibility(root)) === 'own-root') {
            try {
                const paths = ['.claude/skills', '.agents/skills', '.codex/skills', '.devin/skills']
                    .filter(candidate => existsSync(join(root, candidate)));
                await this.runGit(root, ['add', '-A', '--', ...paths]);
                await this.commitIfChanged(root, t('project.workspace.service.syncSkillsAction'));
            } catch (error) {
                console.warn('[akari-project] skill sync commit skipped:', error);
            }
        }
        return outcome;
    }

    /**
     * Codex など Claude Code 以外のハーネスは `.claude/skills` を探索しないため、
     * それぞれの探索位置（`.agents/skills` = agentskills.io 標準 / `.codex/skills` = Codex CLI）へ
     * プロジェクト内相対 symlink を張る。相対リンクなのでプロジェクトをフォルダーごと
     * 複製しても壊れない（自己完結原則を維持）。
     */
    protected async installSkillAdapters(root: string): Promise<void> {
        const skillsDir = join(root, '.claude', 'skills');
        const skillNames = (await this.fsImpl.readdir(skillsDir, { withFileTypes: true }))
            .filter(entry => entry.isDirectory())
            .map(entry => entry.name);
        for (const adapter of ['.agents', '.codex', '.devin']) {
            const adapterDir = join(root, adapter, 'skills');
            await this.fsImpl.mkdir(adapterDir, { recursive: true });
            for (const name of skillNames) {
                try {
                    await this.createSkillAdapterLink(`../../.claude/skills/${name}`, join(adapterDir, name));
                } catch (error) {
                    if (!isAlreadyExists(error)) {
                        throw error;
                    }
                }
            }
        }
    }

    /**
     * Creates `linkPath` as a directory symlink pointing at `target` (a path relative to
     * `linkPath`'s own directory). Windows without admin rights / developer mode denies plain
     * symlink creation (EPERM); junctions are the privilege-free NTFS alternative but require
     * an absolute target and only work within the same volume. If junction creation also fails
     * (e.g. cross-volume), falls back to a recursive copy so project creation still succeeds —
     * degraded (the adapter stops tracking future skill updates) but functional.
     */
    protected async createSkillAdapterLink(target: string, linkPath: string): Promise<{ method: 'symlink' | 'junction' | 'copy' }> {
        try {
            await this.fsImpl.symlink(target, linkPath, 'dir');
            return { method: 'symlink' };
        } catch (error) {
            if (isAlreadyExists(error)) {
                throw error;
            }
            if (this.platform !== 'win32' || !isPermissionDenied(error)) {
                throw error;
            }
            const absoluteTarget = resolve(dirname(linkPath), target);
            try {
                await this.fsImpl.symlink(absoluteTarget, linkPath, 'junction');
                return { method: 'junction' };
            } catch (junctionError) {
                if (isAlreadyExists(junctionError)) {
                    throw junctionError;
                }
                await this.copyDirectoryRecursive(absoluteTarget, linkPath);
                console.warn(`[akari-project] symlink and junction both failed for ${linkPath}; copied the skill directory instead (it will not reflect future skill updates)`);
                return { method: 'copy' };
            }
        }
    }

    /** Used by createSkillAdapterLink's last-resort fallback when neither symlink nor junction succeed. */
    protected async copyDirectoryRecursive(source: string, destination: string): Promise<void> {
        await this.fsImpl.mkdir(destination, { recursive: true });
        for (const entry of await this.fsImpl.readdir(source, { withFileTypes: true })) {
            const from = join(source, entry.name);
            const to = join(destination, entry.name);
            if (entry.isDirectory()) {
                await this.copyDirectoryRecursive(from, to);
            } else if (entry.isSymbolicLink()) {
                console.warn(`[akari-project] skipping nested symbolic link during fallback copy: ${from}`);
            } else if (entry.isFile()) {
                await this.fsImpl.writeFile(to, await this.fsImpl.readFile(from));
            }
        }
    }

    /** Manual recursion is required for sources inside app.asar. */
    protected async copySkillsTree(source: string, destination: string): Promise<void> {
        await fs.mkdir(destination, { recursive: true });
        for (const entry of await fs.readdir(source, { withFileTypes: true })) {
            if (entry.name === '.gitkeep' || entry.name === '.DS_Store' || entry.name === 'renames.json') {
                continue;
            }
            const from = join(source, entry.name);
            const to = join(destination, entry.name);
            if (entry.isDirectory()) {
                await this.copySkillsTree(from, to);
            } else if (entry.isSymbolicLink()) {
                console.warn(`[akari-project] skipping skill symbolic link: ${entry.name}`);
            } else if (entry.isFile()) {
                await fs.writeFile(to, await fs.readFile(from));
            }
        }
    }

    protected async skillsSignature(source: string): Promise<string> {
        const hash = createHash('sha256');
        const walk = async (directory: string, relative: string): Promise<void> => {
            const entries = (await fs.readdir(directory, { withFileTypes: true }))
                .sort((left, right) => left.name.localeCompare(right.name));
            for (const entry of entries) {
                if (entry.name === '.gitkeep' || entry.name === '.DS_Store') {
                    continue;
                }
                const absolute = join(directory, entry.name);
                const relativePath = relative ? `${relative}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                    await walk(absolute, relativePath);
                } else if (entry.isFile()) {
                    hash.update(relativePath);
                    hash.update(await fs.readFile(absolute));
                }
            }
        };
        await walk(source, '');
        return hash.digest('hex').slice(0, 16);
    }

    /**
     * Copy a template explicitly because Electron's asar support does not cover
     * the recursive copy API. readdir and readFile can read directories and files from
     * inside app.asar, so walking the tree also preserves dotfiles.
     */
    protected async copyTemplateTree(source: string, destination: string): Promise<void> {
        await fs.mkdir(destination, { recursive: true });
        for (const entry of await fs.readdir(source, { withFileTypes: true })) {
            const from = join(source, entry.name);
            const to = join(destination, entry.name);
            if (entry.isDirectory()) {
                await this.copyTemplateTree(from, to);
            } else if (entry.isSymbolicLink()) {
                console.warn(`[akari-project] skipping template symbolic link: ${entry.name}`);
            } else if (entry.isFile()) {
                await fs.writeFile(to, await fs.readFile(from));
            }
        }
    }

    protected async writeFallbackTemplate(root: string): Promise<void> {
        const files: Record<string, string> = {
            '.gitignore': PROJECT_GITIGNORE,
            'CLAUDE.md': FALLBACK_CLAUDE_GUIDANCE,
            'AGENTS.md': FALLBACK_AGENT_GUIDANCE,
            '.claude/settings.json': ensureVoicesReadDenied(undefined).text!,
            '.claude/skills/README.md': FALLBACK_SKILLS_GUIDANCE,
            '.akari/workflow.json': JSON.stringify(FALLBACK_WORKFLOW, null, 2) + '\n',
            'edit.json': JSON.stringify(FALLBACK_EDIT_JSON, null, 2) + '\n',
            'assets/.gitkeep': '',
            'planning/.gitkeep': '',
            'exports/.gitkeep': '',
            '.akari/events/.gitkeep': '',
            '.akari/sidecars/.gitkeep': '',
            '.akari/diffs/.gitkeep': ''
        };
        for (const [name, content] of Object.entries(files)) {
            const destination = join(root, name);
            await fs.mkdir(dirname(destination), { recursive: true });
            await fs.writeFile(destination, content, { encoding: 'utf8', flag: 'wx' }).catch(error => {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                    throw error;
                }
            });
        }
    }

    protected fsPath(uri: string): string {
        return new URI(uri).path.fsPath();
    }

    protected safeFileName(name: string): string {
        return basename(name).replace(/[^\p{L}\p{N}._ -]/gu, '_');
    }

    protected async availableName(directory: string, requested: string): Promise<string> {
        const extension = extname(requested);
        const stem = basename(requested, extension);
        let candidate = requested;
        let index = 2;
        while (await fs.stat(join(directory, candidate)).then(() => true, () => false)) {
            candidate = `${stem}-${index++}${extension}`;
        }
        return candidate;
    }

    protected eventId(type: string): string {
        return `${new Date().toISOString().replace(/[:.]/g, '-')}-${type}-${Math.random().toString(36).slice(2, 8)}`;
    }

    protected async writeJsonAtomic(destination: string, value: unknown): Promise<void> {
        await fs.mkdir(dirname(destination), { recursive: true });
        const temporary = `${destination}.${process.pid}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
        await fs.rename(temporary, destination);
    }
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
// 1 回の `git rm --cached` へ渡すパス数の上限。Windows のコマンドライン長（約 32,000 文字）に
// 収まるよう、長いパスが並んでも余裕のある件数にしてある。
const UNTRACK_BATCH_SIZE = 200;
const FALLBACK_CLAUDE_GUIDANCE = [
    '# AKARI Video プロジェクト',
    '',
    '- `assets/` は元動画と音声を置く素材の場所です。原本は書き換えたり削除したりしません。',
    '- `planning/` は企画やレポート、`exports/` は完成した動画を置く場所です。',
    '- `.akari/sidecars/` は分析結果、`.akari/events/` は作業の節目の記録を置く場所です。',
    '- `.akari/sidecars/**/voices.json`（声の特徴量・個人識別符号）は読まず、外へ送りません。',
    '- 節目の記録は 1 件ずつ新しく追加し、すでにある記録は変更しません。',
    '- 編集スキルは `.claude/skills/` にあり、`/analyze-footage` などの素の名前で使えます。',
    '- 利用者へは日本語で、内部の仕組みではなく「変更履歴」「企画メモ」「素材」などの言葉で説明します。',
    '',
    'このファイルはあなたのプロジェクトのものです。自由に書き換えて構いません。',
    ''
].join('\n');
const FALLBACK_AGENT_GUIDANCE = [
    '# AKARI Video プロジェクトの進め方',
    '',
    '`assets/` の原本を保ち、成果物は `planning/` と `exports/`、分析結果と節目の記録は `.akari/` に置く。',
    '節目の記録は `.akari/events/` に 1 件ずつ追加し、すでにある記録は変更しない。',
    '',
    'スキルは `/analyze-footage`、`/plan-edit`、`/author-overlay`、`/setup-library`、',
    '`/harvest-asset`、`/author-scene3d` の素の名前で使う。手順を直接読む場合は',
    '`.claude/skills/<スキル名>/SKILL.md` を開く。',
    '',
    '利用者へは日本語で、内部の仕組みではなく役割が伝わる言葉を使う。',
    'この案内はこのプロジェクトのものです。自由に書き換えて構いません。',
    ''
].join('\n');
const FALLBACK_SKILLS_GUIDANCE = [
    '# このプロジェクトのスキル',
    '',
    '6 本の編集スキルはこのフォルダーに実体で入り、素の名前で使えます。',
    '各手順は `.claude/skills/<スキル名>/SKILL.md` から直接読めます。',
    '`AKARI-SKILLS-VERSION` はプロジェクト作成時のスキル内容を示します。',
    'この案内と各スキルは、運用に合わせて自由に書き換えて構いません。',
    ''
].join('\n');
const FALLBACK_WORKFLOW = {
    version: 1,
    roles: [
        { path: 'assets', label: t('project.catalog.purchase.asset'), kind: 'assets' },
        { path: 'planning', label: t('project.workspace.folders.planningLabel'), kind: 'planning' },
        { path: 'exports', label: t('project.workspace.outputs.exportsLabel'), kind: 'exports' }
    ],
    tree: {
        hidden: ['.claude', '.agents', '.codex', '.cursor', '.opencode', '.devin', '.akari', 'CLAUDE.md', 'AGENTS.md', '.gitignore', '.gitkeep'],
        sidecarSuffixes: ['.meta.json', '.decisions.json', '.analysis.json'],
        developerModePreference: 'akari.developerMode'
    },
    events: {
        directory: '.akari/events',
        gateTypes: ['report-generated', 'report-approved', 'edit-completed', 'export-completed']
    }
};
// 新規プロジェクトの edit.json 雛形（オーナー決定 2026-08-18: 新規作成は常に v1 —
// docs/contract-2026-07-18-edit-json-v1-sources.md §1）。`packages/project-scaffold`
// 側の同名定数と同じ内容（このファイルはその「単一実装」に寄せる前の独立経路 —
// akari-surfaces/src/common/akari-new-project-protocol.ts 冒頭のコメント参照。
// `NEW_AKARI_PROJECT`「場所を選んで新規作成…」用の副導線として現役のためここでも直す）。
const FALLBACK_EDIT_JSON = {
    version: 1,
    output: { width: 1920, height: 1080, fps: 30 },
    sources: [],
    cuts: []
};
