import type { AssetTranslation } from '@akari-video/i18n';
import { LibraryImportPlan, LibraryImportResult } from './library-import';
import { CatalogPack } from './catalog-packs';
import { PresetShowcase } from './preset-showcase';
import type { MyStyle } from './my-style';
import type { ShapeShelfPreset } from './shape-shelf';
export type { MyStyle } from './my-style';
export { PresetShowcase, PresetShowcaseItem, PresetShowcaseKind } from './preset-showcase';
import type { LibraryTextstylePreset } from '@akari-video/edit-store';
import type { GateRequestedEvent } from './automation-events';

export const AKARI_PROJECT_SERVICE_PATH = '/services/akari-project';
export const AkariProjectService = Symbol('AkariProjectService');

export interface DroppedVideo {
    name: string;
    sourcePath?: string;
}

export type DroppedVideoFailureReason =
    | 'source-path-unavailable'
    | 'unsupported-video'
    | 'copy-failed'
    | 'size-mismatch'
    | 'event-write-failed';

export type DroppedVideoImportResult =
    | { name: string; success: true; eventUri: string }
    | { name: string; success: false; reason: DroppedVideoFailureReason };

export interface DiffResourcePair {
    leftUri: string;
    rightUri: string;
    label: string;
}

export interface DiffPreparationResult {
    capable: boolean;
    pairs: DiffResourcePair[];
}

export interface ActionHistoryEntry {
    sha: string;
    occurredAt: string;
    actor: 'human' | 'partner' | 'external' | 'unattended';
    summary: string;
    fileCount: number;
}

export interface ActionHistoryResult { capable: boolean; entries: ActionHistoryEntry[] }

export type ProjectGitEligibility = 'own-root' | 'inside-parent-repository' | 'none';

/**
 * 同梱スキルの同期（開いたとき / コマンドパレットから）の結果。
 * `synced: false` は署名が同じで何も書かなかった場合。`failed` は書けなかった項目の
 * `.claude/skills` からの相対パス（読み取り専用・EPERM・EBUSY 等）。同期自体は続行する。
 */
export interface ProjectSkillsSyncOutcome {
    synced: boolean;
    added: string[];
    updated: string[];
    failed: string[];
    /**
     * Old-name copies left in place because the user changed them (i18n text, one line each).
     * Absent when there is nothing to report so older consumers keep their exact shape.
     */
    warnings?: string[];
}

/** 左パネルの素材タブが持つ「どこへドロップしても取り込める」ドロップゾーン向け。 */
export interface DroppedAsset {
    name: string;
    sourcePath?: string;
}

export type DroppedAssetKind = 'video' | 'audio' | 'image';

export type DroppedAssetFailureReason =
    | 'source-path-unavailable'
    | 'unsupported-type'
    | 'copy-failed'
    | 'size-mismatch'
    | 'event-write-failed';

export type DroppedAssetImportResult =
    | { name: string; success: true; kind: DroppedAssetKind; assetPath: string; eventUri: string }
    | { name: string; success: false; reason: DroppedAssetFailureReason };

export interface VoiceRecordingStartResult { recordingId: string; relativePath: string }
export interface VoiceRecordingFinishResult { assetPath: string; durationSec: number; eventUri: string }

/** edit-lint の指摘 1 件。 */
export interface EditLintFinding {
    severity: 'error' | 'warning' | 'info';
    check: string;
    message: string;
    path?: string;
}

/** edit-lint CLI 単体実行の結果を要約したもの。available=false は edit.json 不在（バッジ非表示）。 */
export interface EditLintOutcome {
    available: boolean;
    issueCount?: number;
    findings?: EditLintFinding[];
}

/**
 * 未分析サムネキャッシュ解決の結果。available=false は「プレースホルダのまま運用する」の意で、
 * ffmpeg 不在・生成失敗のどちらでも例外を投げず常にこの形で返す。
 */
export interface MaterialThumbnailOutcome {
    available: boolean;
    /** `.akari/cache/thumbnails/` 配下のプロジェクト相対パス（available=true のときのみ）。 */
    cacheRelativePath?: string;
}

export interface MaterialStripOptions { cells: number; cellWidth: number; }
export interface MaterialStripOutcome extends MaterialThumbnailOutcome { cells?: number; }

export interface MaterialMetaEntry {
    durationSeconds?: number;
    createdAt?: string;
    importedAt: string;
    width?: number;
    height?: number;
}

/**
 * プロジェクトカードのサムネ解決の結果（プロジェクト選択画面のカード 1 枚ぶん）。
 * `MaterialThumbnailOutcome` と同じく available=false は「プレースホルダのまま運用する」の意で、
 * ffmpeg 不在・元動画不在・生成失敗のいずれでも例外を投げず常にこの形で返す。
 */
export interface ProjectCardThumbnailsOutcome {
    available: boolean;
    /**
     * 絵の由来。プロジェクトの進み具合そのままの 3 段で、良いほうが勝つ:
     * `export`（書き出し済みの完成品）> `edit`（`edit.json` で組んだタイムラインの絵。
     * ただしテロップ等の重ね物は乗らない）> `material`（まだ素材だけ）。
     */
    origin?: 'export' | 'edit' | 'material';
    /**
     * `.akari/cache/project-card/<key>/` 配下のプロジェクト相対パス（available=true のときのみ）。
     * 先頭がポスター、以降がホバー時にループさせるコマ。最大 5 枚だが、
     * 一部のコマ抜きだけ失敗したときは取れたぶんだけが入る（fail-soft）。
     */
    frames?: string[];
}

/** カタログカードの由来。resolver 系だけが取得状態バッジ + 「使う」を持つ。 */
export type AssetCatalogItemOrigin = 'resolver' | 'local';

/**
 * resolver 系アイテムのアカウント視点の取得状態（設計契約 §8）。
 * cached=ローカルに実体あり / available=無料 or 未取得だが取得可 / locked=有料未購入。
 * ローカル catalog/ 由来（origin='local'）のアイテムはこの概念を持たず undefined。
 */
export type AssetCatalogItemState = 'cached' | 'available' | 'locked';

/**
 * カタログ面「1 ビュー」の 1 行。resolver 合成カタログ（無料 + 購入済み）と
 * ローカル catalog/（外部ソース系の参照カタログ）を同じ形へ正規化したもの。
 * origin='resolver' のみ price/state/prompt を持つ。origin='local' のみ
 * description/whenToUse/sourceUrl を持つ（catalog-context-packet.ts の
 * 「取り込む」「頼む」が要る語彙）。previewUrl はどちらの origin でも
 * <img src> に直接渡せる形（http(s) URL または file: URI）に正規化済み。
 */
export interface AssetCatalogViewItem {
    origin: AssetCatalogItemOrigin;
    /** resolver が確定した出どころ。外部索引・プリセットの分類は表示側で補う。 */
    sourceKind?: 'lab' | 'site' | 'own';
    folder?: string;
    addedAt?: string;
    libraryDir?: string;
    mediaFile?: string | null;
    /**
     * 取り寄せ前に置き先を当てるための、配置後の主メディアのファイル名。resolver は
     * カタログの files[] の name をそのまま置くので、その中からカテゴリの主メディアを
     * 一意に選べたときだけ入る（selectResolverPlannedMediaName）。
     */
    plannedMediaName?: string;
    width?: number;
    height?: number;
    usageCount?: number;
    lastUsedAt?: string;
    favorite?: boolean;
    /** パック所属等にだけ使う。表示・検索には含めない。 */
    machineTags?: string[];
    /** `${category}/${id}`。一覧の React key・カード DOM の data 属性に使う。 */
    key: string;
    id: string;
    product_id?: string;
    category: string;
    title: string;
    aliases?: string[];
    baseTitle?: string;
    baseAliases?: string[];
    baseDescription?: string;
    baseWhenToUse?: string;
    i18n?: Record<string, AssetTranslation>;
    fontAvailability?: { status: 'available' | 'download' | 'source' | 'pending' | 'failed'; family: string; source?: 'bundled' | 'library' | 'system'; bytes?: number };
    tags: string[];
    licenseSpdx?: string;
    /** meta.json license.scope（自由文字列。ライセンスの 2 軸は library-license.ts が導出する）。 */
    licenseScope?: string;
    /** meta.json license.attribution_required。 */
    licenseAttributionRequired?: boolean;
    /** meta.json author（情報カードの「作成」）。 */
    author?: string;
    /** resolver の置き場素材の CREDIT.txt 1 行目（クレジットをコピー）。 */
    creditText?: string;
    previewUrl?: string;
    /** カタログが配る縮小画像。あればカードの previewUrl より優先する。 */
    thumbUrl?: string;
    /** カタログが配る 5 コマの見本。あれば小窓で再生する。 */
    previewStripUrl?: string;
    /**
     * origin='resolver' の実体 URL（http(s) URL または file: URI）。
     * 置き場では libraryDir + mediaFile、リモート音源では files[] から組み立てる。
     * previewUrl（サムネ画像）とは別物。state（locked 含む）に関わらず
     * 試聴自体は独立して行える（「使う」= resolveAsset とは無関係）。
     */
    mediaUrl?: string;
    /** origin='resolver' のみ。円建て価格（0 = 無料）。 */
    price?: number;
    /** resolver が確定したアクセス区分。 */
    tier?: 'free' | 'pro';
    /** origin='resolver' のみ。 */
    state?: AssetCatalogItemState;
    /** origin='resolver' のみ。provenance.prompt（生成プロンプト）。 */
    prompt?: string;
    /** origin='local' のみ。 */
    description?: string;
    /** origin='local' のみ。meta.json の when_to_use。 */
    whenToUse?: string;
    /** origin='local' のみ。meta.json の source.url。 */
    sourceUrl?: string;
    /** origin='local' のみ。`assets/<category>/<id>/` の実体有無。true なら「取り込む」ボタンを出さない。 */
    installed?: boolean;
    /**
     * origin='local' のみ。分類バッジの表示区分（asset-catalog-view.ts の
     * deriveAssetDistribution が導出。カテゴリ非依存）。
     * bundled=同梱済み / subscription=サブスク / paid=各自入手（有料） / free=無料 DL。
     */
    distribution?: 'bundled' | 'subscription' | 'paid' | 'free';
    /** origin='local' のみ。meta.json の source.acquisition。distribution='free' の「要登録」表示に使う。 */
    sourceAcquisition?: string;
}

/**
 * resolver（アカウントの素材 = 無料 + 購入済み）取得状態。フロントはこれを見て
 * 「未取得（オフライン初回等）」と「取得できたが 0 件」を区別する
 * （catalog-account-first-ux task.md §1）。ローカル catalog/ 未設定はここに含まれない
 * （一般ユーザーの正常系であり resolver の取得失敗とは別の概念のため）。
 */
export interface AssetCatalogResolverStatus {
    status: 'ok' | 'failed';
    /** status='ok' のとき resolver 合成分の件数。'failed' のときは常に 0。 */
    itemCount: number;
    /** status='failed' のときのみ。開発者向け折りたたみでの手がかり用（通常表示には出さない）。 */
    error?: string;
}

/** resolver が entitlements API を取得した結果。素材の locked 判定とは独立した UI 可視化用。 */
export type AssetEntitlementsStatus = 'ok' | 'no_credentials' | 'unauthorized' | 'error';

export interface EntitledProduct {
    id: string;
    kind: string | null;
    currentVersion: number | null;
}

/**
 * カタログ面「1 ビュー」の応答本体。items は従来どおりの 1 ビュー配列、packs は
 * `catalog/packs.json`（無ければ空配列）。パック棚のグループ化・内訳集計は
 * asset-catalog-view.ts の groupCatalogItemsByPack / summarizeCatalogPackDistribution が
 * フロント側の純関数として担う（バックエンドはグルーピングしない — 検索/カテゴリ絞り込みの
 * 結果内でグループ化する必要があるため、フロント側の状態を見ないと組めない）。
 * resolver は取得状態（成功/失敗 + リモート由来の件数）— 空状態の原因分岐に使う。
 */
export interface AssetCatalogView {
    items: AssetCatalogViewItem[];
    packs: CatalogPack[];
    resolver: AssetCatalogResolverStatus;
    entitlementsStatus: AssetEntitlementsStatus;
    entitledProducts?: EntitledProduct[];
}

/** 置き場の素材を配置する入力。実パスと置き場の照合は node 側で行う。 */
export interface LibraryAssetPlacementSource {
    category: string;
    id: string;
    libraryDir: string;
}

export type AssetResolveOutcome =
    | { success: true; projectAssetPath: string; reference?: boolean; libraryDir?: string }
    | { success: false; error: string };

export interface ProjectAssetReference {
    category: string;
    id: string;
    libraryDir?: string;
    title?: string;
    tags: string[];
    sourceKind?: 'lab' | 'site' | 'own';
    files: Array<{ name: string; path: string; bytes: number }>;
}

export interface AssetBundleOutcome {
    planned: ProjectAssetReference[];
    bytes: number;
    unknownSizeCount: number;
    restrictedCount: number;
    materialized: string[];
    failures: Array<{ key: string; message: string }>;
}

export interface StoreConnectionStatus {
    connected: boolean;
    identifier?: string;
    email?: string;
    url?: string;
}

export type StoreDeviceStartOutcome =
    | {
        status: 'started';
        baseUrl: string;
        deviceCode: string;
        userCode: string;
        verificationUrl: string;
        intervalMs: number;
        expiresAt: number;
    }
    | { status: 'network-error' | 'error'; error: string };

export interface StoreDevicePollRequest {
    baseUrl: string;
    deviceCode: string;
}

export type StoreDevicePollOutcome =
    | { status: 'pending' }
    | { status: 'approved'; connection: StoreConnectionStatus }
    | { status: 'expired' }
    | { status: 'network-error' | 'error'; error: string };

export type TranscriptState = 'none' | 'running' | 'done';
export interface TranscribeOptions {
    backend?: string;
    compareSet?: string[];
    autoCuts?: boolean;
    diarize?: boolean;
    speakers?: 'auto' | '1' | '2' | '3' | '4';
    identify?: boolean;
    people?: string[];
    /** One UI confirmation, before any audio is sent to the selected cloud engines. */
    approved?: boolean;
}
export interface TranscribeArtifactRequest { projectRoot: string; relativePath: string }
export interface CancelTranscribeRequest extends TranscribeArtifactRequest {}
export interface TranscribeMaterialRequest extends TranscribeArtifactRequest, TranscribeOptions {}
export interface MaterialTranscriptEvent {
    type: 'material-transcript'; id: string; relativePath: string;
    status: 'running' | 'completed' | 'failed' | 'cancelled';
    stage: 'transcribing' | 'diffing' | 'cutting' | 'completed' | 'failed';
    backend?: string; error?: string; elapsed_sec?: number;
}
export interface EngineTranscript {
    backend: string; generated_at: string; elapsed_sec: number; cost_usd: number | null;
    segments: { start: number; end: number; text: string; [key: string]: unknown }[];
}
export interface TranscribeDiff {
    engines: string[]; agreement: number;
    items: { id: string; start: number; end: number; kind: string; texts: Record<string, string> }[];
}
export interface TranscribeCuts {
    basis: string;
    candidates: { id: string; kind: 'filler' | 'redo' | 'silence' | 'unrecognized'; start: number; end: number;
        text: string | null; on: boolean; default_on: boolean; reason: string; [key: string]: unknown }[];
    hand_edited: { candidate: string; line: number }[];
    [key: string]: unknown;
}
export interface TranscribeArtifacts { transcripts: EngineTranscript[]; diff: TranscribeDiff | null; cuts: TranscribeCuts | null }
export interface TranscriptStatesRequest { projectRoot: string; relativePaths: string[] }
export interface BuildCaptionsRequest extends TranscribeOptions { projectRoot: string; editUri?: string; source?: string; force?: boolean; transcribeFirst?: boolean; dryRun?: boolean; retime?: boolean }
export type BuildCaptionsResult = { needsForce: true } | { needsForce?: false; [key: string]: unknown };

export interface AkariProjectService {
    getCatalogFontAvailability(preferenceRoot: string | undefined, items: Array<{ id: string; title: string; aliases?: string[] }>):
        Promise<{ phase: 'ready' | 'pending' | 'failed'; statuses: Record<string, AssetCatalogViewItem['fontAvailability']> }>;
    checkCatalogFontAvailability(id: string, preferenceRoot: string | undefined): Promise<AssetCatalogViewItem['fontAvailability']>;
    downloadCatalogFont(id: string, preferenceRoot: string | undefined): Promise<void>;
    getAssetSiteListings(): Promise<import('./asset-sites').AssetSiteListing[]>;
    planLibraryImport(paths: string[]): Promise<LibraryImportPlan>;
    applyLibraryImport(plan: LibraryImportPlan): Promise<LibraryImportResult>;
    previewLibraryImportAudio(path: string): Promise<{ image?: string; error?: string }>;
    listProjectAssetReferences(projectUri: string): Promise<ProjectAssetReference[]>;
    removeProjectAssetReference(projectUri: string, reference: { category: string; id: string }): Promise<void>;
    bundleProjectAssets(projectUri: string, dryRun: boolean): Promise<AssetBundleOutcome>;
    readTranscribeArtifacts(request: TranscribeArtifactRequest): Promise<TranscribeArtifacts>;
    transcribeMaterial(request: TranscribeMaterialRequest): Promise<void>;
    cancelTranscribe(request: CancelTranscribeRequest): Promise<void>;
    transcriptStates(request: TranscriptStatesRequest): Promise<Record<string, TranscriptState>>;
    buildCaptions(request: BuildCaptionsRequest): Promise<BuildCaptionsResult>;
    createProject(destinationUri: string): Promise<void>;
    watchProject(projectUri: string): Promise<void>;
    /**
     * 同梱スキルをプロジェクトの `.claude/skills` へ同期する（コマンドパレット「同梱スキルを更新」）。
     * 開いたときの同期と同じ処理を force で呼ぶ（署名が同じでも上書き）。開く処理は止めない。
     */
    syncProjectSkills(projectUri: string, options?: { force?: boolean }): Promise<ProjectSkillsSyncOutcome>;
    recordDroppedVideos(projectUri: string, videos: DroppedVideo[]): Promise<DroppedVideoImportResult[]>;
    recordDroppedAssets(projectUri: string, assets: DroppedAsset[]): Promise<DroppedAssetImportResult[]>;
    startVoiceRecording(projectUri: string): Promise<VoiceRecordingStartResult>;
    appendVoiceRecording(request: { recordingId: string; pcmBase64: string }): Promise<void>;
    finishVoiceRecording(request: { recordingId: string; discard?: boolean }): Promise<VoiceRecordingFinishResult | undefined>;
    runEditLint(projectUri: string): Promise<EditLintOutcome>;
    prepareDiffs(projectUri: string): Promise<DiffPreparationResult>;
    pendingGates(projectUri: string): Promise<GateRequestedEvent[]>;
    resolveGate(projectUri: string, requestId: string, decision: 'approved' | 'declined'): Promise<void>;
    actionHistory(projectUri: string): Promise<ActionHistoryResult>;
    prepareHistoryDiffs(projectUri: string, sha: string): Promise<DiffPreparationResult>;
    restoreBeforeAction(projectUri: string, sha: string): Promise<void>;
    isAkariProject(projectUri: string): Promise<boolean>;
    convertToProject(projectUri: string): Promise<void>;
    getGitEligibility(projectUri: string): Promise<ProjectGitEligibility>;
    /**
     * カタログタブのデータ源解決。preferenceRoot（akari.catalog.root）が
     * 設定されていればそのディレクトリを検証し、未設定ならリポ開発配置
     * （アプリ相対の固定候補 → 見つからなければ上方探索）にフォールバックする。
     * どちらも見つからなければ undefined（呼び出し側は空状態文言を出す）。
     */
    resolveCatalogRoot(preferenceRoot: string | undefined): Promise<string | undefined>;
    /**
     * 未分析の動画/画像/音声素材のサムネイルキャッシュを解決する。`.akari/cache/thumbnails/` に
     * 既存キャッシュ（path+size+mtime 由来のキー）があればそれを返し、なければ ffmpeg
     * （環境変数 → PATH → 同梱バイナリから解決）で非同期生成する（音声は波形 PNG）。ffmpeg が見つからない・生成に失敗した場合も例外を
     * 投げず available=false を返す（呼び出し側はプレースホルダ表示へ黙ってフォールバックする）。
     */
    resolveMaterialThumbnail(projectUri: string, relativePath: string, kind: 'video' | 'image' | 'audio'): Promise<MaterialThumbnailOutcome>;
    resolveMaterialStrip(projectUri: string, relativePath: string, options: MaterialStripOptions): Promise<MaterialStripOutcome>;
    materialMeta(projectUri: string, relativePaths: string[]): Promise<Record<string, MaterialMetaEntry>>;
    readUiState(projectUri: string): Promise<Record<string, unknown>>;
    writeUiState(projectUri: string, patch: Record<string, unknown>): Promise<void>;
    readMaterialRanges(projectUri: string): Promise<Record<string, import('./material-range').MaterialRange>>;
    writeMaterialRange(projectUri: string, relativePath: string, range: import('./material-range').MaterialRange | null): Promise<void>;
    /**
     * プロジェクト選択画面のカード用サムネ（ポスター + ホバーでループするコマ）を解決する。
     * 元動画は「`.akari/render.json` が記録した検収済み出力 → `exports/` の最新動画 →
     * `assets/` の最新動画」の順で選び、`.akari/cache/project-card/<key>/` に JPEG で貯める。
     * キーは元動画の path+size+mtime 由来（`resolveMaterialThumbnail` と同じ規約）なので、
     * **書き出し直せばキーが変わって自動で作り直る** — これが「出力完了で更新される」の実体で、
     * render-cut 側には一切手を入れていない。ffmpeg 不在・元動画不在・生成失敗はすべて
     * available=false（プレースホルダ運用）へ黙って落ちる。
     */
    resolveProjectCardThumbnails(projectUri: string): Promise<ProjectCardThumbnailsOutcome>;
    /**
     * カタログ面「1 ビュー」。resolver の合成カタログ（packages/asset-resolver。
     * 無料 + 購入済み + 取得状態）と、ローカル catalog/（外部ソース系。preferenceRoot /
     * 開発配置フォールバックの解決規約は resolveCatalogRoot と同じ）をマージして返す。
     * id 重複（`${category}/${id}`）時は resolver 側を優先する。resolver 側が
     * 到達不能（未デプロイ・開発配置なし等）でもローカル分は表示を継続する（fail-soft）。
     * intent 省略時は automatic。利用者が開く・再読み込みする経路だけ user を明示する。
     */
    getAssetCatalogView(preferenceRoot: string | undefined, intent?: 'automatic' | 'user', language?: 'ja' | 'en'): Promise<AssetCatalogView>;
    /** Already generated local thumbnails for catalog item keys; pending means another poll may find more. */
    getLibraryThumbnails(keys: string[]): Promise<{ urls: Record<string, string>; pending: boolean }>;
    /** テロップ / LUT の参照表を、素材カタログとは別系統の読み取り専用棚として返す。 */
    getPresetShowcase(language?: 'ja' | 'en'): Promise<PresetShowcase>;
    getLibraryTextstylePresets(): Promise<LibraryTextstylePreset[]>;
    getTransitionPreviewUrls(): Promise<Record<string, { preview: string; strip: string; name?: string; category?: string; i18n?: Record<string, Record<string, string>> }>>;
    /** 図形の棚（presets/shapes/index.jsonl）。読めなければ空配列。 */
    getShapeShelf(): Promise<ShapeShelfPreset[]>;
    listMyStyles(): Promise<MyStyle[]>;
    saveMyStyle(style: MyStyle): Promise<void>;
    renameMyStyle(id: string, name: string): Promise<void>;
    deleteMyStyle(id: string): Promise<void>;
    /**
     * resolver 直行（エージェント非経由）で素材を解決し、指定プロジェクトの assets/ 配下へ
     * 配置する。無料 or 購入済み（entitlements 保有）のみ成功する。未購入は
     * success=false + 購入案内メッセージで返る（resolver 自体の fail-closed をそのまま透過）。
     * ref は category/id を指定する。bare id はカタログ内で一意な場合だけ互換解決する。
     */
    resolveAsset(ref: string, projectUri: string, options?: { force?: boolean }): Promise<AssetResolveOutcome>;
    /** 動画の設計図を ID から取得してプロジェクトの planning/refs/ に配置する（読むだけ）。 */
    fetchRefPlaybook(id: string, projectUri: string): Promise<RefPlaybookFetchOutcome>;
    /** カタログ外の置き場素材を検証し、既存の CoW コピーで assets/ へ配置する。 */
    placeLibraryAsset(source: LibraryAssetPlacementSource, projectUri: string): Promise<AssetResolveOutcome>;
    recordLibraryUsage(category: string, id: string, projectUri: string): Promise<void>;
    getLibraryUsage(): Promise<Record<string, { count: number; lastUsedAt: string; projects: string[] }>>;
    /** ★ お気に入りの key 一覧（利用者ごと。library-favorites.ts）。 */
    getLibraryFavorites(): Promise<string[]>;
    /** ★ を付ける / 外す。保存後の一覧を返す。 */
    setLibraryFavorite(key: string, favorite: boolean): Promise<string[]>;
    /** ブランドキットの色（利用者ごと。brand-kit.ts）。 */
    getBrandKitColors(): Promise<string[]>;
    /** ブランドカラーを足す / 外す。保存後の一覧を返す。 */
    updateBrandKitColor(op: 'add' | 'remove', color: string): Promise<string[]>;
    checkLibrary(projectUri?: string): Promise<{ ok: number; warnings: LibraryCheckFinding[]; errors: LibraryCheckFinding[] }>;
    projectCredits(projectUri: string): Promise<string[]>;
    getStoreConnectionStatus(): Promise<StoreConnectionStatus>;
    startStoreDeviceConnection(): Promise<StoreDeviceStartOutcome>;
    pollStoreDeviceConnection(request: StoreDevicePollRequest): Promise<StoreDevicePollOutcome>;
    disconnectStoreAccount(): Promise<boolean>;
}

export interface LibraryCheckFinding {
    level: 'warning' | 'error'; category: string; id: string; dir: string; code: string; message: string;
}

export type RefPlaybookErrorReason =
    | 'bad_id'
    | 'no_project'
    | 'conflict'
    | 'not_connected'
    | 'bad_store_url'
    | 'unauthorized'
    | 'token_revoked'
    | 'lifetime_required'
    | 'ticket_required'
    | 'not_found'
    | 'pending'
    | 'rate_limited'
    | 'unsupported'
    | 'network'
    | 'too_large'
    | 'invalid_response'
    | 'write_failed';

export type RefPlaybookFetchOutcome =
    | {
        ok: true;
        status: 'fetched' | 'already';
        id: string;
        title: string;
        version: string;
        path: string;
        chars: number;
    }
    | {
        ok: false;
        error: RefPlaybookErrorReason;
        id: string | null;
        labUrl?: string;
    };
