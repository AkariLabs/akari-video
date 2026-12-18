import { writeCaptionSnapshot } from './caption-snapshot-write';
import { projectFileContentHash } from '@akari-video/edit-store/lib/caption-hash';
import { t } from '@akari-video/i18n';
import type { PlaceTextOptions } from '../common/place-text';
import { QuickInputService } from '@theia/core/lib/browser';
import type { MaterialSwapTarget } from '../common/material-replacement';
import type { OnWillStopAction } from '@theia/core/lib/browser/frontend-application-contribution';
import { guardInitLayout } from 'akari-theme/lib/browser/init-layout-guard';
import URI from '@theia/core/lib/common/uri';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { AkariTimelineCreateDialog } from './akari-timeline-create-dialog';
import { createTimelineEditContent, isTimelineEditFileName, sortTimelineEditFileNames, timelineCaptionsFileName, timelineDisplayName, timelineEditFileName, timelineReviewFileName, timelineSlugFromEditFileName, timelineWidgetId, uniqueTimelineSlug } from '../common/timeline-files';
import {
    Command,
    CommandContribution,
    CommandRegistry,
    MenuContribution,
    MenuModelRegistry,
    MenuPath,
    MessageService
} from '@theia/core/lib/common';
import { DisposableCollection } from '@theia/core/lib/common/disposable';
import { KeybindingContribution, KeybindingRegistry } from '@theia/core/lib/browser/keybinding';
import { ContextKeyService } from '@theia/core/lib/browser/context-key-service';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { AkariEditHistoryService } from './akari-edit-history-service';
import { AkariPreviewOpenHandler } from 'akari-preview/lib/browser/akari-preview-open-handler';
import { sameProjectFile } from 'akari-preview/lib/common/preview-drop-geometry';
import { AkariAnnotationsService, type WriteEditSnapshotRequest } from '../common/akari-annotations-protocol';
import { AkariShortcutKeybindings } from './akari-shortcut-keybindings';
import {
    ApplicationShell,
    CommonMenus,
    FrontendApplication,
    FrontendApplicationContribution,
    StorageService,
    WidgetManager
} from '@theia/core/lib/browser';
import { FileChangeType, FileStat } from '@theia/filesystem/lib/common/files';
import { FileDialogService } from '@theia/filesystem/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { PreferenceService } from '@theia/core/lib/common/preferences';
import { AkariVoiceCloneDialog } from './voice-clone/akari-voice-clone-dialog';
import { voiceDefaultAvatar } from '../common/voice-clone-model';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WebviewWidget } from '@theia/plugin-ext/lib/main/browser/webview/webview';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { ClipboardService } from '@theia/core/lib/browser/clipboard-service';
import { TimelineSelectionModel } from './timeline-selection-model';
import { ContextBarController } from './context-bar-controller';
import type { SlotRoute } from '../common/slot-creation';
import {
    NEW_SLOT_COMMANDS,
    PLACE_TEXT,
    READ_ALOUD,
    VOICE_CREATE,
    ADD_MATERIAL_AT_PLAYHEAD,
    ADD_SHAPE_AT,
    ADD_MATERIAL_AT_POINT,
    ATTACH_AKARI_ANNOTATIONS_PASSIVE,
    OPEN_AKARI_ANNOTATIONS,
    OPEN_AKARI_CANVAS,
    CREATE_TIMELINE_CANVAS,
    PUT_INTO_TIMELINE_CANVAS,
    TAKE_OUT_OF_TIMELINE_CANVAS,
    OPEN_AKARI_INSPECTOR,
    REVEAL_AKARI_INSPECTOR_FIELD,
    OPEN_AKARI_INSPECTOR_COLOR_PANEL,
    CLOSE_AKARI_INSPECTOR_COLOR_PANEL,
    OPEN_AKARI_REVIEW_BOARD,
    OPEN_AKARI_REVIEW_PANEL,
    OPEN_AKARI_SESSION_VIEWER,
    SELECT_DOC_BLOCK,
    SELECT_IMAGE_BLOCK
} from './akari-annotations-commands';
import { Annotation } from '../common/akari-annotations-protocol';
import { parseDocTarget } from '../common/doc-target';
import { AkariCanvasDialog } from './akari-canvas-dialog';
import { AkariImageAnnotationDialog } from './akari-image-annotation-dialog';
import { AkariAnnotationsWidget, PreviewPlaybackTick } from './akari-annotations-widget';
import { TRANSITION_OPEN_PICKER_COMMAND_ID, TRANSITION_APPLY_TO_ACTIVE_BOUNDARY_COMMAND_ID,
    TRANSITION_REMOVE_COMMAND_ID, TRANSITION_REVEAL_IN_INSPECTOR_COMMAND_ID } from '../common/transition-boundary-model';
import { AkariInspectorWidget } from './akari-inspector-widget';
import { captionPanelSelection } from './inspector/caption-panel-selection';
import { editUriForVisibleTimeline, setActiveTimelineEditUri } from './active-timeline';
import { AkariReviewBoardWidget } from './akari-review-board-widget';
import { AkariReviewPanelWidget } from './akari-review-panel-widget';
import { AkariSessionViewerWidget } from './akari-session-viewer-widget';
import { ProjectLocation } from './project-location';
import { computeRightPanelOrder, defaultRightRailGroup, RightRailGroup } from './right-panel-order';
import { installRightPanelTabStyle } from './right-panel-tab-style';
import { ReviewModel } from './review-model';
import { coalesceReviewOpens, shouldOpenReviewPanelFor } from '../common/review-watch';
import { storedTimelineHidden, shouldRevealTimeline, TIMELINE_HIDDEN_STORAGE_KEY } from '../common/timeline-visibility';

export { OPEN_AKARI_ANNOTATIONS, OPEN_AKARI_CANVAS, OPEN_AKARI_INSPECTOR, OPEN_AKARI_REVIEW_BOARD, OPEN_AKARI_REVIEW_PANEL };

/** キャンバスのアスペクトが取れない場合の既定値（task.md 指示 1）。 */
const DEFAULT_CANVAS_ASPECT = { w: 1920, h: 1080 };

// ドットディレクトリ（.git/.akari/.claude 等）と node_modules は名前探索の対象外。
// スキル同梱の開発用フィクスチャ（.claude/skills/**/dev-fixtures/）を拾わないための除外。
const isSkippedSearchDirectory = (name: string): boolean => name.startsWith('.') || name === 'node_modules';
export function shouldSkipSceneEditSearch(children: readonly { name: string; isFile: boolean; isDirectory: boolean }[]): boolean {
    return children.some(child => child.name === 'scenes' && child.isDirectory)
        && !children.some(child => child.name === 'edit.json' && child.isFile);
}
const CANONICAL_ANALYSIS_SUFFIX = '.analysis/analysis.json';
// akari-preview 側の PREVIEW_PLAYBACK_TICK_EVENT とミラー。
const PREVIEW_PLAYBACK_TICK_EVENT = 'akari.preview.playbackTick';
const PREVIEW_OVERLAY_SELECTED_EVENT = 'akari.preview.overlaySelected';
// akari-preview 側の PREVIEW_LAYER_SELECTED_EVENT とミラー（CF-select）。
const PREVIEW_LAYER_SELECTED_EVENT = 'akari.preview.layerSelected';
const PREVIEW_CUT_SELECTED_EVENT = 'akari.preview.cutSelected';
// akari-preview 側の PREVIEW_SLOT_SELECTED_EVENT とミラー（仮枠カードの選択）。
const PREVIEW_SLOT_SELECTED_EVENT = 'akari.preview.slotSelected';
// akari-preview 側の PREVIEW_SLOT_FRAME_WRITE_EVENT とミラー（仮枠カードの選択枠で動かした frame）。
const PREVIEW_SLOT_FRAME_WRITE_EVENT = 'akari.preview.slotFrameWrite';
const PREVIEW_CAPTION_SELECTED_EVENT = 'akari.preview.captionSelected';
/** 台本 → タイムラインの字幕選択同期（label なし内部コマンド）。 */
const SELECT_TIMELINE_CAPTIONS: Command = { id: 'akari.timeline.selectCaptions' };

/** 「＋ 仮枠」のサブメニューの位置（ファイルメニューの末尾）。 */
const NEW_SLOT_MENU: MenuPath = ['file', 'z24-new-slot'];

// akari-annotations-widget.ts の同名定数とミラー（拡張内で完結させ、他拡張への npm 依存を作らない）。
const PARTNER_WIDGET_ID = 'akari-partner-onboarding';
// Keep in sync with AkariAudioMeterWidget.FACTORY_ID without importing the preview browser module.
const AUDIO_METER_WIDGET_ID = 'akari-audio-meter-widget';
// Keep in sync with AkariDaihonWidget.FACTORY_ID without importing the transcript browser module.
const DAIHON_WIDGET_ID = 'akari-daihon-widget';
// 右ドック固定配置: 注釈を台本とインスペクターの間の rank に置く。
const REVIEW_PANEL_RANK = 195;
const SESSION_VIEWER_PANEL_RANK = 197;
const INSPECTOR_PANEL_RANK = 200;
// Theia の SidePanelHandler.setLayoutData()（node_modules/@theia/core 実装を実測）は保存済み
// レイアウトのタブ順をそのまま tabBar.addTab() で再生するだけで、rank による再ソートをしない。
// そのため rank 指定だけでは、注釈タブを知らない古い保存済みレイアウトを持つ既存ユーザーで
// 並びが崩れる（reconcileRightPanelOrder で起動のたびに明示的に揃え直す）。
const RIGHT_PANEL_FIXED_ORDER: readonly string[] = [
    PARTNER_WIDGET_ID,
    DAIHON_WIDGET_ID,
    AkariReviewPanelWidget.FACTORY_ID,
    AkariInspectorWidget.FACTORY_ID,
    AUDIO_METER_WIDGET_ID
];

interface PreviewOverlaySelection {
    videoUri?: string;
    overlayId?: string | null;
    overlayIds?: string[];
}

interface PreviewLayerSelection {
    editUri?: string;
    layerId?: string | null;
}

interface PreviewCutSelection {
    editUri?: string;
    cutId?: string | null;
}

interface PreviewSlotSelection {
    editUri?: string;
    itemId?: string | null;
}

interface PreviewSlotFrameWrite {
    editUri?: string;
    itemId?: string;
    frame?: { x: number; y: number; w: number; h: number };
}

interface PreviewCaptionSelection {
    editUri?: string;
    captionId?: string | null;
}

interface AkariInspectorOpenOptions {
    attachOnly?: boolean;
    tabId?: string;
    sectionId?: string;
    fieldName?: string;
    solo?: boolean;
}

@injectable()
export class AkariAnnotationsContribution implements CommandContribution, FrontendApplicationContribution, MenuContribution, KeybindingContribution {

    @inject(WidgetManager)
    protected readonly widgetManager!: WidgetManager;

    @inject(CommandRegistry)
    protected readonly commands!: CommandRegistry;

    @inject(KeybindingRegistry)
    protected readonly keybindings!: KeybindingRegistry;

    @inject(ContextKeyService)
    protected readonly contextKeys!: ContextKeyService;

    @inject(AkariEditHistoryService)
    protected readonly history!: AkariEditHistoryService;

    @inject(AkariPreviewOpenHandler)
    protected readonly previewHandler!: AkariPreviewOpenHandler;

    @inject(AkariAnnotationsService)
    protected readonly annotationsService!: AkariAnnotationsService;

    @inject(TimelineSelectionModel)
    protected readonly selectionModel!: TimelineSelectionModel;

    @inject(ClipboardService) @optional()
    protected readonly clipboard?: ClipboardService;

    protected shortcutKeybindings?: AkariShortcutKeybindings;
    protected contextBar?: ContextBarController;

    /** 出力プレビューの上のバー・小さなメニュー（B-1）の書き込み口。 */
    protected getContextBar(): ContextBarController {
        return this.contextBar ??= new ContextBarController({
            widget: () => this.selectionModel.inspectorOwner instanceof AkariAnnotationsWidget
                ? this.selectionModel.inspectorOwner : this.getShortcutKeybindings().shortcutTimelineWidget(),
            selectionModel: this.selectionModel, commands: this.commands, messages: this.messages, clipboard: this.clipboard
        });
    }

    protected getShortcutKeybindings(): AkariShortcutKeybindings {
        return this.shortcutKeybindings ??= new AkariShortcutKeybindings({
            contextKeys: this.contextKeys,
            history: this.history,
            widgetManager: this.widgetManager,
            currentTimeline: () => this.timelineWidget,
            activeWidget: () => this.shell.activeWidget,
            trackedTimelines: () => this.timelineWidgets
        });
    }

    @inject(ApplicationShell)
    protected readonly shell!: ApplicationShell;

    @inject(StorageService)
    protected readonly storage!: StorageService;

    @inject(FrontendApplicationStateService)
    protected readonly stateService!: FrontendApplicationStateService;

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(PreferenceService)
    protected readonly preferences!: PreferenceService;

    @inject(WorkspaceService)
    protected readonly workspaceService!: WorkspaceService;

    @inject(ReviewModel)
    protected readonly review!: ReviewModel;

    @inject(FileDialogService)
    protected readonly fileDialogService!: FileDialogService;

    @inject(MessageService)
    protected readonly messages!: MessageService;

    @inject(QuickInputService)
    protected readonly quickInputService!: QuickInputService;

    protected readonly toDispose = new DisposableCollection();

    /** 自動アタッチの重複判定・dispose 監視の対象として追跡中のタイムライン widget インスタンス。 */
    protected timelineWidget?: AkariAnnotationsWidget;
    protected materialSwapOwner?: AkariAnnotationsWidget;
    /** ワークスペースと edit.json の配置はセッション中不変として、再帰探索結果を共有する。 */
    protected projectLocationsPromise?: Promise<ProjectLocation[]>;
    protected readonly timelineWidgets = new Set<AkariAnnotationsWidget>();
    protected openTimelinePromise?: Promise<AkariAnnotationsWidget | undefined>;
    /** セッション内でユーザーがタイムラインを明示的に閉じたら true。以降の自動アタッチを抑止する（アプリ再起動でリセット）。 */
    protected timelineDismissedThisSession = false;
    protected timelineHidden = false;

    /**
     * レポート面のブロック選択導線（doc-annotation-ui タスク）で使う、開いている akari-surface
     * webview（akari-surfaces の AkariSurfaceOpenHandler が生成・所有）を widget.id で追跡する。
     * WidgetManager は共有サービスであり、生成元の拡張（akari-surfaces・編集禁止）を変更せずに
     * 同一インスタンスへ setContentOptions / onMessage / sendMessage できる（report.md §統合点調査）。
     */
    protected readonly trackedSurfaces = new Map<string, WebviewWidget>();
    protected reconcileHandle?: ReturnType<typeof setInterval>;
    /** ReviewModel.annotations の直近プッシュ済み参照（不要な再送を避ける差分検知に使う）。 */
    protected lastPushedAnnotations?: readonly Annotation[];

    onWillStop(): OnWillStopAction | undefined {
        const owner = this.materialSwapOwner;
        if (!owner?.hasMaterialSwap) return undefined;
        return { reason: t('annotations.annotationsContribution.text.restoringTheMaterialBeingTested'), action: async () => {
            await owner.finishMaterialSwap(false);
            return true;
        } };
    }

    async onStart(): Promise<void> {
        this.timelineHidden = storedTimelineHidden(await this.storage.getData<unknown>(TIMELINE_HIDDEN_STORAGE_KEY));
        this.syncTimelineVisibility();
        this.toDispose.push(this.previewHandler.onDidWriteCaption(change => {
            this.history.pushPreviewCaptionWrite(change, {
                read: captionsUri => this.readText(new URI(captionsUri)),
                write: async (entry, content) => {
                    const editUri = new URI(entry.editUri);
                    await writeCaptionSnapshot(this.annotationsService, {
                        editUri: entry.editUri,
                        projectRootUri: editUri.parent.toString(),
                        captionsUri: entry.captionsUri,
                        captionsSource: content,
                        expectedHashes: { captions: projectFileContentHash(content === entry.before ? entry.after : entry.before) }
                    });
                    this.previewHandler.refreshCaptionsAfterHistoryWrite(entry.captionsUri);
                }
            });
        }));
        this.toDispose.push(this.getShortcutKeybindings().start());
        this.toDispose.push(this.getContextBar().start());
        this.registerKeybindings(this.keybindings);
        installRightPanelTabStyle(this.shell.rightPanelHandler.tabBar);
        this.toDispose.push(this.shell.onDidChangeCurrentWidget(({ newValue }) => {
            const previewEdit = (newValue as { akariPreviewEditUri?: URI } | undefined)?.akariPreviewEditUri;
            if (previewEdit && this.materialSwapOwner?.hasMaterialSwap
                && previewEdit.toString() !== this.materialSwapOwner.timelineLocation?.editUri?.toString()) {
                void this.materialSwapOwner.finishMaterialSwap(false);
            }
            if (newValue instanceof AkariAnnotationsWidget) {
                newValue.activateInspectorSelection();
                if (this.materialSwapOwner && this.materialSwapOwner !== newValue) void this.materialSwapOwner.finishMaterialSwap(false);
                this.trackTimelineWidget(newValue);
                this.timelineWidget = newValue;
                this.review.location = newValue.timelineLocation;
                const editUri = newValue.timelineLocation?.editUri?.toString();
                // akari-preview 側の出力プレビュー識別プロパティ akariPreviewEditUri のミラー（実体は URI オブジェクトで、文字列ではない）。
                const hasOutputPreview = this.shell.widgets.some(widget =>
                    !!(widget as { akariPreviewEditUri?: unknown }).akariPreviewEditUri);
                if (editUri && hasOutputPreview) {
                    void this.commands.executeCommand('akari.preview.ensureVisible', { editUri }).catch(() => undefined);
                }
            }
        }));
        this.toDispose.push(this.fileService.onDidFilesChange(event => {
            if (event.changes.some(change => change.type !== FileChangeType.UPDATED
                && isTimelineEditFileName(change.resource.path.base))) {
                this.projectLocationsPromise = undefined;
            }
        }));
        // Restored widgets already have their URI identity, but still need project context.
        this.toDispose.push(this.shell.onDidAddWidget(widget => {
            if (this.timelineHidden && widget instanceof AkariAnnotationsWidget) {
                void this.shell.collapsePanel('bottom');
            }
            if (widget instanceof AkariAnnotationsWidget) {
                this.trackTimelineWidget(widget);
                if (!widget.timelineLocation) void this.configureRestoredTimeline(widget);
                else if (editUriForVisibleTimeline(widget)) setActiveTimelineEditUri(widget.timelineLocation?.editUri);
            }
        }));
        const keepTimelineHidden = (): void => {
            if (this.timelineHidden && !this.shell.bottomPanel.isHidden) void this.shell.collapsePanel('bottom');
        };
        this.shell.bottomPanel.layoutModified.connect(keepTimelineHidden);
        this.toDispose.push({ dispose: () => this.shell.bottomPanel.layoutModified.disconnect(keepTimelineHidden) });
        void this.stateService.reachedState('initialized_layout').then(keepTimelineHidden);
        await this.workspaceService.ready;
        for (const widget of this.widgetManager.getWidgets(AkariAnnotationsWidget.FACTORY_ID)) {
            if (widget instanceof AkariAnnotationsWidget) {
                this.trackTimelineWidget(widget);
                if (!widget.timelineLocation) await this.configureRestoredTimeline(widget);
                else if (editUriForVisibleTimeline(widget)) setActiveTimelineEditUri(widget.timelineLocation?.editUri);
            }
        }
        for (const root of await this.workspaceService.roots) {
            await this.watchForReview(root.resource);
        }
        await this.ensureReviewPanelTab();
        keepTimelineHidden();
        // プロジェクトを開いた直後の既定は「編集データのタイムラインが見えている」
        // （2026-09-26 オーナー指摘）。レイアウト復元が終わってから 1 回だけ試す。
        void this.stateService.reachedState('initialized_layout').then(() => this.revealTimelineOnOpen());
        this.widgetManager.onDidCreateWidget(event => {
            if (event.factoryId !== WebviewWidget.FACTORY_ID || !(event.widget instanceof WebviewWidget)) {
                return;
            }
            const { id, viewId } = event.widget.identifier;
            if (!id.startsWith('akari-surface-') || !viewId) {
                return;
            }
            const widget = event.widget;
            this.trackedSurfaces.set(id, widget);
            widget.disposed.connect(() => this.trackedSurfaces.delete(id));
            this.applyDocBlockSelectionBridge(widget);
            void this.pushDocAnnotationPins(widget);
            this.ensureReconcileLoop();
        });
        this.toDispose.push(this.review.onChanged(() => {
            // ReviewModel.annotations の setter は変更のたびに新しい配列参照を作るため、
            // 参照比較だけで「注釈内容が実際に変わったか」を安く判定できる（statusFilter /
            // selectedSourceT / docSelection の変更では参照が変わらないため再送しない）。
            if (this.review.annotations === this.lastPushedAnnotations) {
                return;
            }
            this.lastPushedAnnotations = this.review.annotations;
            for (const widget of this.trackedSurfaces.values()) {
                if (!widget.isDisposed) {
                    void this.pushDocAnnotationPins(widget);
                }
            }
        }));
    }

    onStop(): void {
        this.toDispose.dispose();
        if (this.reconcileHandle) {
            clearInterval(this.reconcileHandle);
            this.reconcileHandle = undefined;
        }
    }

    protected syncTimelineVisibility(): void {
        document.documentElement.dataset.akariTimelineHidden = String(this.timelineHidden);
    }

    protected async setTimelineHidden(hidden: boolean): Promise<void> {
        this.timelineHidden = hidden;
        await this.storage.setData(TIMELINE_HIDDEN_STORAGE_KEY, hidden);
        this.syncTimelineVisibility();
        if (hidden) {
            await this.shell.collapsePanel('bottom');
        } else {
            const widget = await this.attach();
            this.shell.expandPanel('bottom');
            if (widget) await this.shell.revealWidget(widget.id);
        }
    }

    /**
     * task.md 指示2・制約「アイコンの並び位置は毎回変わらないこと」。rank だけでは保存済み
     * レイアウトの復元後に順序を保証できない（reconcileRightPanelOrder の JSDoc 参照）ため、
     * レイアウト初期化の直後と、対象 widget が追加されるたびに明示的に並べ直す。
     */
    onDidInitializeLayout(app: FrontendApplication): Promise<void> {
        return guardInitLayout('akari-annotations', () => {
            this.reconcileRightPanelOrder();
            app.shell.onDidAddWidget(widget => {
                if (RIGHT_PANEL_FIXED_ORDER.includes(widget.id)) {
                    this.reconcileRightPanelOrder();
                }
            });
        });
    }

    registerCommands(commands: CommandRegistry): void {
        commands.registerCommand({ id: 'akari.annotations.writePreviewCaptionSnapshot' }, {
            execute: (editUri: string, request: Pick<WriteEditSnapshotRequest, 'captionsUri' | 'captionsSource'
                | 'captionsBaseSource' | 'captionSnapshot' | 'captionDraft' | 'lintRebasedCaptions'>) =>
                this.annotationsService.writeEditSnapshot({
                    ...request, editUri, projectRootUri: new URI(editUri).parent.toString()
                })
        });
        this.getShortcutKeybindings().registerCommands(commands);
        const activeTransition = (): AkariAnnotationsWidget | undefined => {
            const widget = this.timelineWidget;
            if (widget?.isVisible && widget.isAttached && widget.node.isConnected && widget.activeBoundaryRef) return widget;
            if (widget?.isVisible && widget.isAttached && widget.node.isConnected) widget.showTransitionSelectionPrompt();
            this.messages.info(t('transition.picker.notice.selectBoundaryFirst'));
            return undefined;
        };
        commands.registerCommand({ id: TRANSITION_OPEN_PICKER_COMMAND_ID,
            label: t('transition.picker.command.openPicker'), category: t('transition.picker.command.category') }, {
            execute: () => activeTransition()?.openActiveTransitionPicker()
        });
        commands.registerCommand({ id: TRANSITION_APPLY_TO_ACTIVE_BOUNDARY_COMMAND_ID,
            label: t('transition.picker.command.applyToActiveBoundary'), category: t('transition.picker.command.category') }, {
            execute: (argument?: { type?: unknown }) => activeTransition()?.applyToActiveTransitionBoundary(argument?.type)
        });
        commands.registerCommand({ id: TRANSITION_REMOVE_COMMAND_ID,
            label: t('transition.picker.command.remove'), category: t('transition.picker.command.category') }, {
            execute: () => activeTransition()?.removeActiveTransition()
        });
        commands.registerCommand({ id: TRANSITION_REVEAL_IN_INSPECTOR_COMMAND_ID,
            label: t('transition.picker.command.revealInInspector'), category: t('transition.picker.command.category') }, {
            execute: async () => {
                const widget = activeTransition();
                if (!widget?.revealActiveTransitionInInspector()) return false;
                await this.openInspectorPanel();
                return true;
            }
        });
        commands.registerCommand({ id: 'akari.timeline.toggleVisibility', label: t('annotations.annotationsContribution.text.hideShowTimeline'), category: t('annotations.annotationsContribution.text.timeline') }, {
            execute: () => this.setTimelineHidden(!this.timelineHidden),
            isToggled: () => this.timelineHidden
        });
        this.getContextBar().registerCommands(commands);
        commands.registerCommand(CREATE_TIMELINE_CANVAS, {
            execute: async (options?: { at?: number; duration?: number }) => {
                const widget = this.timelineWidget ?? await this.attach();
                return widget?.createCanvasAt(options?.at, options?.duration);
            }
        });
        commands.registerCommand(PUT_INTO_TIMELINE_CANVAS, {
            execute: async (options: { itemIds: string[]; canvasId: string }) => {
                const widget = this.timelineWidget ?? await this.attach();
                return widget?.putItemsIntoCanvas(options?.itemIds ?? [], options?.canvasId);
            }
        });
        commands.registerCommand(TAKE_OUT_OF_TIMELINE_CANVAS, {
            execute: async (options: { itemIds: string[] }) => {
                const widget = this.timelineWidget ?? await this.attach();
                return widget?.takeItemsOutOfCanvas(options?.itemIds ?? []);
            }
        });
        commands.registerCommand(VOICE_CREATE, {
            execute: async (options: { avatar?: string } = {}) => {
                const { avatars } = await this.annotationsService.voiceAvatars();
                const avatar = voiceDefaultAvatar(avatars, options.avatar);
                if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(avatar)) throw new Error(t('annotations.annotationsContribution.text.avatarIdIsInvalid'));
                return new AkariVoiceCloneDialog(this.annotationsService, this.fileService, this.preferences,
                    avatar, avatars.find(item => item.id === avatar)?.displayName).open();
            }
        });
        commands.registerCommand(PLACE_TEXT, {
            execute: async (options: PlaceTextOptions = {}, editUri?: string) => {
                const location = editUri ? await this.findProjectLocation(editUri) : undefined;
                const widget = editUri ? (location ? await this.configureQuietTimeline(location) : undefined)
                    : this.getShortcutKeybindings().shortcutTimelineWidget() ?? await this.attach();
                if (!widget) {
                    this.messages.warn(t('annotations.annotationsContribution.text.pleaseOpenTheTimelineAndPlaceThe'));
                    return;
                }
                return widget.placeText(options);
            }
        });
        commands.registerCommand(READ_ALOUD, {
            execute: async (options: { captionIds?: string[] } = {}, editUri?: string) => {
                const location = editUri ? await this.findProjectLocation(editUri) : undefined;
                const widget = editUri ? (location ? await this.configureQuietTimeline(location) : undefined) : await this.attach();
                if (widget) await widget.openReadAloud({ captionIds: options.captionIds ?? [] });
            }
        });
        commands.registerCommand(OPEN_AKARI_ANNOTATIONS, {
            execute: (options?: { editUri?: string }) => this.open(options?.editUri)
        });
        commands.registerCommand(OPEN_AKARI_REVIEW_PANEL, {
            execute: () => this.openReviewPanel()
        });
        commands.registerCommand(OPEN_AKARI_INSPECTOR, {
            execute: (options?: AkariInspectorOpenOptions) => this.openInspectorPanel(options)
        });
        commands.registerCommand({ id: 'akari.captionPanel.toggle' }, {
            execute: async (argument?: { panel?: 'font' | 'style' }): Promise<boolean> => {
                if (argument?.panel !== 'font' && argument?.panel !== 'style') return false;
                const selection = this.selectionModel.snapshot;
                if (!captionPanelSelection(selection, this.selectionModel.selectedCaptionIds, argument.panel)) return false;
                const widget = await this.openInspectorPanel();
                return widget?.toggleCaptionPanel(argument.panel) ?? false;
            }
        });
        commands.registerCommand({ id: 'akari.captionPanel.close' }, {
            execute: (): void => this.widgetManager.tryGetWidget<AkariInspectorWidget>(AkariInspectorWidget.FACTORY_ID)
                ?.closeCaptionPanel()
        });
        commands.registerCommand(REVEAL_AKARI_INSPECTOR_FIELD, {
            execute: async (argument?: unknown) => {
                const widget = await this.openInspectorPanel();
                widget?.revealCaptionField(argument);
            }
        });
        commands.registerCommand(OPEN_AKARI_INSPECTOR_COLOR_PANEL, {
            execute: async (argument?: unknown): Promise<boolean> => {
                const widget = await this.openInspectorPanel();
                return widget?.openColorPanel(argument) ?? false;
            }
        });
        commands.registerCommand(CLOSE_AKARI_INSPECTOR_COLOR_PANEL, {
            execute: () => this.widgetManager.tryGetWidget<AkariInspectorWidget>(AkariInspectorWidget.FACTORY_ID)?.closeColorPanel()
        });
        commands.registerCommand(OPEN_AKARI_REVIEW_BOARD, {
            execute: () => this.openBoard()
        });
        commands.registerCommand(OPEN_AKARI_SESSION_VIEWER, {
            execute: (options?: { projectRootUri?: string; editUri?: string; sessionId?: string }) =>
                this.openSessionViewer(options)
        });
        commands.registerCommand(OPEN_AKARI_CANVAS, {
            execute: () => {
                try {
                    if (window.localStorage.getItem('akari.vibePreview.enabled') === '1')
                        return this.commands.executeCommand('akari.sketch.open');
                } catch { /* 設定の写しが読めなければ旧キャンバスを開く。 */ }
                return this.openCanvas();
            }
        });
        commands.registerCommand(ATTACH_AKARI_ANNOTATIONS_PASSIVE, {
            execute: () => this.attachPassively()
        });
        commands.registerCommand(SELECT_TIMELINE_CAPTIONS, {
            execute: (request: unknown) => {
                const detail = request as { editUri?: unknown; captionIds?: unknown;
                    primaryCaptionId?: unknown; origin?: unknown } | undefined;
                if (typeof detail?.editUri !== 'string' || !Array.isArray(detail.captionIds)) return;
                const ids = detail.captionIds.filter((id): id is string => typeof id === 'string');
                this.timelineWidget?.selectCaptions(detail.editUri, ids,
                    typeof detail.primaryCaptionId === 'string' ? detail.primaryCaptionId : null,
                    detail.origin === 'daihon' ? 'daihon' : undefined);
            }
        });
        commands.registerCommand(SELECT_DOC_BLOCK, {
            execute: (blockId: unknown) => this.handleSelectDocBlock(blockId)
        });
        commands.registerCommand(SELECT_IMAGE_BLOCK, {
            execute: (blockId: unknown, imageSrc: unknown) => this.handleSelectImageBlock(blockId, imageSrc)
        });
        commands.registerCommand(ADD_MATERIAL_AT_PLAYHEAD, {
            execute: (request: unknown) => this.addMaterialAtPlayhead(request)
        });
        commands.registerCommand(ADD_SHAPE_AT, {
            execute: async (request: unknown) => {
                const editUri = (request as { editUri?: unknown } | undefined)?.editUri;
                // コマンド登録部分だけを切り出すユニットテストは locateAll だけの owner で呼ぶため。
                const location = typeof editUri === 'string'
                    ? this.findProjectLocation ? await this.findProjectLocation(editUri)
                        : (await this.locateAll()).find(item => item.editUri?.toString() === editUri) : undefined;
                const widget = typeof editUri === 'string'
                    ? (location ? await this.configureQuietTimeline(location) : undefined)
                    : this.getShortcutKeybindings().shortcutTimelineWidget() ?? await this.attach();
                if (!widget) {
                    this.messages.warn(typeof editUri === 'string'
                        ? t('annotations.annotationsContribution.text.unableToIdentifyProject') : t('annotations.annotationsContribution.text.pleaseOpenTheTimelineAndPlaceTheAlternate'));
                    return undefined;
                }
                return widget.addShapeAt(request);
            }
        });
        commands.registerCommand({ id: 'akari.timeline.beginMaterialSwap' }, {
            execute: async (request: MaterialSwapTarget) => {
                await this.materialSwapOwner?.finishMaterialSwap(false);
                const widget = this.timelineWidget;
                if (!widget) return false;
                const target = await widget.beginMaterialSwap(request);
                if (!target) return false;
                this.materialSwapOwner = widget;
                return target;
            }
        });
        // 「＋ 仮枠」（contract-2026-10-21-placeholder-v1.md §10）。作り方の 5 列ごとに 1 コマンド。
        for (const entry of NEW_SLOT_COMMANDS) {
            commands.registerCommand(entry.command, {
                execute: (request: unknown) => this.insertSlot(entry.route, request)
            });
        }
        commands.registerCommand({ id: 'akari.timeline.isMaterialSwapActive' }, {
            execute: (target: MaterialSwapTarget) => this.materialSwapOwner?.isMaterialSwapActive(target) === true
        });
        commands.registerCommand({ id: 'akari.timeline.tryMaterialSwap' }, {
            execute: (candidate: { key: string; title: string; originalTitle: string }) => this.materialSwapOwner?.tryMaterialSwap(candidate)
        });
        commands.registerCommand({ id: 'akari.timeline.finishMaterialSwap' }, {
            execute: (confirm = false) => this.materialSwapOwner?.finishMaterialSwap(confirm)
        });
        commands.registerCommand({ id: 'akari.timeline.replayMaterialSwap' }, {
            execute: () => this.materialSwapOwner?.replayMaterialSwap()
        });
        commands.registerCommand(ADD_MATERIAL_AT_POINT, {
            execute: (request: unknown) => this.addMaterialAtPoint(request)
        });
        commands.registerCommand({ id: 'akari.timeline.addMaterialAtOutputPoint' }, {
            execute: async (request: { relativePath?: string; kind?: string; t?: number; in?: number; out?: number;
                transform?: { x: number; y: number }; editUri?: string;
                outsideCanvas?: boolean; canvasAware?: boolean; sourceWidth?: number;
                voiceTrack?: boolean; audio?: { in?: number; denoise?: { method: 'fft' | 'nlm'; strength: number };
                    script?: string; captionRef?: string; provenance?: Record<string, unknown> } }) => {
                const location = request?.editUri ? await this.findProjectLocation(request.editUri) : undefined;
                if (!location) { this.messages.warn(t('annotations.annotationsContribution.text.unableToIdentifyProject')); return undefined; }
                const widget = await this.configureQuietTimeline(location);
                // 置いた要素の id を返す。取り寄せに失敗した楽観配置を消すのに要る。
                return widget.addMaterialAtOutputPoint(request?.relativePath ?? '', request?.kind ?? '', request?.t ?? NaN,
                    request?.transform, request?.outsideCanvas === true, request?.canvasAware === true,
                    request?.sourceWidth, request?.voiceTrack, request?.audio, request?.in, request?.out);
            }
        });
        // 取り寄せに失敗した楽観配置の後始末。
        commands.registerCommand({ id: 'akari.timeline.removePlacedMaterial' }, {
            execute: async (request: { editUri?: string; itemId?: string }) => {
                if (!request?.editUri || !request.itemId) return;
                const location = await this.findProjectLocation(request.editUri);
                if (!location) return;
                const widget = await this.configureQuietTimeline(location);
                await widget.removePlacedMaterial(request.itemId);
            }
        });
        // 取り寄せが終わった素材を拾い直す（edit.json は変わらないので保存通知が来ない）。
        commands.registerCommand({ id: 'akari.timeline.refreshPlacedMaterial' }, {
            execute: async (request: { editUri?: string; relativePath?: string }) => {
                if (!request?.editUri || !request.relativePath) return;
                const location = await this.findProjectLocation(request.editUri);
                if (!location) return;
                const widget = await this.configureQuietTimeline(location);
                await widget.refreshPlacedMaterial(request.relativePath);
            }
        });
        commands.registerCommand({ id: 'akari.timeline.applyLibraryItem' }, {
            execute: async (request: { payload?: import('./library-apply-plan').ApplyPayload;
                target?: import('./library-apply-plan').ApplyTarget; editUri?: string }) => {
                if (!request?.payload) { this.messages.info(t('annotations.annotationsContribution.text.iCouldnTReadWhatYouMeant')); return false; }
                try {
                    const location = request.editUri
                        ? this.findProjectLocation ? await this.findProjectLocation(request.editUri)
                            : (await this.locateAll()).find(item => item.editUri?.toString() === request.editUri)
                        : undefined;
                    if (request.editUri && !location) { this.messages.warn(t('annotations.annotationsContribution.text.unableToIdentifyProject')); return false; }
                    const widget = request.editUri ? await this.configureQuietTimeline(location!)
                        : this.getShortcutKeybindings().shortcutTimelineWidget() ?? await this.attach();
                    if (!widget) { this.messages.info(t('annotations.annotationsContribution.text.pleaseOpenTheTimelineAndTakeYour')); return false; }
                    return await widget.applyLibraryItem(request.payload, request.target);
                } catch (error) {
                    this.messages.warn(t('annotations.annotationsContribution.text.couldNotGuess', { reason: error instanceof Error ? error.message : String(error) }));
                    return false;
                }
            }
        });
        commands.registerCommand({ id: 'akari.timeline.addOverlayAtOutputPoint' }, {
            execute: async (request: { editUri?: string } | undefined) => {
                const location = request?.editUri
                    ? await this.findProjectLocation(request.editUri)
                    : undefined;
                const widget = request?.editUri
                    ? (location ? await this.configureQuietTimeline(location) : undefined)
                    : this.getShortcutKeybindings().shortcutTimelineWidget() ?? await this.attach();
                if (!widget) { this.messages.warn(t('annotations.annotationsContribution.text.unableToIdentifyProject')); return undefined; }
                return widget.addOverlayAtOutputPoint(location?.editUri
                    ? { ...request, editUri: location.editUri.toString() } : request);
            }
        });
        const onPlaybackTick = (event: Event): void => {
            const request = (event as CustomEvent<PreviewPlaybackTick>).detail;
            if (request && this.timelineWidget?.canHandlePlaybackTick(request.videoUri)) {
                this.timelineWidget.handlePlaybackTick(request);
            }
        };
        window.addEventListener(PREVIEW_PLAYBACK_TICK_EVENT, onPlaybackTick);
        this.toDispose.push({ dispose: () => window.removeEventListener(PREVIEW_PLAYBACK_TICK_EVENT, onPlaybackTick) });
        const onOverlaySelected = (event: Event): void => {
            const request = (event as CustomEvent<PreviewOverlaySelection>).detail;
            if (request?.videoUri && (typeof request.overlayId === 'string' || request.overlayId === null)) {
                if (Array.isArray(request.overlayIds)) {
                    this.timelineWidget?.handleOverlayMultiSelection(request.videoUri, request.overlayIds);
                } else {
                    this.timelineWidget?.handleOverlaySelection(request.videoUri, request.overlayId);
                }
            }
        };
        window.addEventListener(PREVIEW_OVERLAY_SELECTED_EVENT, onOverlaySelected);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_OVERLAY_SELECTED_EVENT, onOverlaySelected)
        });
        const onPreviewGroupCommand = (event: Event): void => {
            const request = (event as CustomEvent<{
                editUri: string; kind: 'group' | 'ungroup'; selectedIds: string[]
            }>).detail;
            if (request && (request.kind === 'group' || request.kind === 'ungroup')
                && Array.isArray(request.selectedIds)) {
                this.timelineWidget?.runPreviewGroupCommand(request.editUri, request.kind, request.selectedIds);
            }
        };
        window.addEventListener('akari.preview.groupCommand', onPreviewGroupCommand);
        this.toDispose.push({ dispose: () => window.removeEventListener('akari.preview.groupCommand', onPreviewGroupCommand) });
        const onPreviewZOrderCommand = (event: Event): void => {
            const request = (event as CustomEvent<{
                editUri: string; op: 'front' | 'forward' | 'backward' | 'back'; selectedIds: string[]
            }>).detail;
            if (request?.editUri && ['front', 'forward', 'backward', 'back'].includes(request.op)
                && Array.isArray(request.selectedIds) && request.selectedIds.length === 1
                && typeof request.selectedIds[0] === 'string') {
                this.timelineWidget?.runPreviewZOrderCommand(request.editUri, request.op, request.selectedIds);
            }
        };
        window.addEventListener('akari.preview.zOrderCommand', onPreviewZOrderCommand);
        this.toDispose.push({ dispose: () => window.removeEventListener('akari.preview.zOrderCommand', onPreviewZOrderCommand) });
        const onPreviewGroupUnavailable = (event: Event): void => {
            const request = (event as CustomEvent<{ editUri: string }>).detail;
            if (request?.editUri) this.timelineWidget?.notifyPreviewBagGrouping(request.editUri);
        };
        window.addEventListener('akari.preview.groupUnavailable', onPreviewGroupUnavailable);
        this.toDispose.push({ dispose: () => window.removeEventListener('akari.preview.groupUnavailable', onPreviewGroupUnavailable) });
        const onLayerSelected = (event: Event): void => {
            const request = (event as CustomEvent<PreviewLayerSelection>).detail;
            if (request?.editUri && (typeof request.layerId === 'string' || request.layerId === null)) {
                this.timelineWidget?.handleLayerSelection(request.editUri, request.layerId);
            }
        };
        window.addEventListener(PREVIEW_LAYER_SELECTED_EVENT, onLayerSelected);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_LAYER_SELECTED_EVENT, onLayerSelected)
        });
        const onCutSelected = (event: Event): void => {
            const request = (event as CustomEvent<PreviewCutSelection>).detail;
            if (request?.editUri && (typeof request.cutId === 'string' || request.cutId === null)) {
                this.timelineWidget?.handleCutSelection(request.editUri, request.cutId);
            }
        };
        window.addEventListener(PREVIEW_CUT_SELECTED_EVENT, onCutSelected);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_CUT_SELECTED_EVENT, onCutSelected)
        });
        const onSlotSelected = (event: Event): void => {
            const request = (event as CustomEvent<PreviewSlotSelection>).detail;
            if (request?.editUri && (typeof request.itemId === 'string' || request.itemId === null)) {
                this.timelineWidget?.handleSlotSelection(request.editUri, request.itemId);
            }
        };
        window.addEventListener(PREVIEW_SLOT_SELECTED_EVENT, onSlotSelected);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_SLOT_SELECTED_EVENT, onSlotSelected)
        });
        const onSlotFrameWrite = (event: Event): void => {
            const request = (event as CustomEvent<PreviewSlotFrameWrite>).detail;
            const frame = request?.frame;
            if (request?.editUri && typeof request.itemId === 'string' && frame
                && [frame.x, frame.y, frame.w, frame.h].every(value => typeof value === 'number' && Number.isFinite(value))) {
                void this.timelineWidget?.handleSlotFrameWrite(request.editUri, request.itemId, frame);
            }
        };
        window.addEventListener(PREVIEW_SLOT_FRAME_WRITE_EVENT, onSlotFrameWrite);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_SLOT_FRAME_WRITE_EVENT, onSlotFrameWrite)
        });
        const onCaptionSelected = (event: Event): void => {
            const request = (event as CustomEvent<PreviewCaptionSelection>).detail;
            if (request?.editUri && (typeof request.captionId === 'string' || request.captionId === null)) {
                this.timelineWidget?.handleCaptionSelection(request.editUri, request.captionId);
            }
        };
        window.addEventListener(PREVIEW_CAPTION_SELECTED_EVENT, onCaptionSelected);
        this.toDispose.push({
            dispose: () => window.removeEventListener(PREVIEW_CAPTION_SELECTED_EVENT, onCaptionSelected)
        });
    }

    registerKeybindings(keybindings: KeybindingRegistry): void {
        this.getShortcutKeybindings().registerKeybindings(keybindings);
    }

    registerMenus(menus: MenuModelRegistry): void {
        menus.registerMenuAction(CommonMenus.FILE, {
            commandId: OPEN_AKARI_ANNOTATIONS.id,
            label: OPEN_AKARI_ANNOTATIONS.label,
            order: 'z20'
        });
        menus.registerMenuAction(CommonMenus.FILE, {
            commandId: OPEN_AKARI_REVIEW_PANEL.id,
            label: OPEN_AKARI_REVIEW_PANEL.label,
            order: 'z21'
        });
        menus.registerMenuAction(CommonMenus.FILE, {
            commandId: OPEN_AKARI_REVIEW_BOARD.id,
            label: OPEN_AKARI_REVIEW_BOARD.label,
            order: 'z22'
        });
        menus.registerMenuAction(CommonMenus.FILE, {
            commandId: OPEN_AKARI_CANVAS.id,
            label: OPEN_AKARI_CANVAS.label,
            order: 'z23'
        });
        // 「＋ 仮枠」の下に作り方の 5 列を並べる（撮る・手持ち / コードで書く / AI で作る / 外のソフト / 未定）。
        menus.registerSubmenu(NEW_SLOT_MENU, t('annotations.slotPanel.label.menu'));
        NEW_SLOT_COMMANDS.forEach((entry, index) => {
            menus.registerMenuAction(NEW_SLOT_MENU, {
                commandId: entry.command.id,
                label: entry.command.label,
                order: String(index).padStart(2, '0')
            });
        });
    }

    /**
     * 「＋ 仮枠」のコマンド受け側。タイムラインを開き（editUri 指定ならそのプロジェクト）、
     * ウィジェットの `insertSlotAt` へ渡す。作り方はコマンド id から決まる。
     */
    protected async insertSlot(route: SlotRoute, request: unknown): Promise<string | undefined> {
        const detail = request && typeof request === 'object' && !Array.isArray(request)
            ? request as Record<string, unknown> : {};
        const editUri = typeof detail.editUri === 'string' ? detail.editUri : undefined;
        const location = editUri
            ? this.findProjectLocation ? await this.findProjectLocation(editUri)
                : (await this.locateAll()).find(item => item.editUri?.toString() === editUri) : undefined;
        const widget = editUri
            ? (location ? await this.configureQuietTimeline(location) : undefined)
            : this.getShortcutKeybindings().shortcutTimelineWidget() ?? await this.attach();
        if (!widget) {
            this.messages.warn(editUri
                ? t('annotations.annotationsContribution.text.unableToIdentifyProject')
                : t('annotations.annotationsContribution.text.pleaseOpenTheTimelineAndPlaceTheAlternate'));
            return undefined;
        }
        return widget.insertSlotAt({ ...detail, route });
    }

    /**
     * 注釈パネルのタブを縦アイコンバーへ常時固定する（task.md 指示2）。プロジェクトの有無に
     * 関わらずアイコン自体は毎回同じ位置に存在させ、クリックで開閉できる状態にする —
     * データ読み込み（location 解決）は開いた後に ReviewModel 側で解決される（widget 側は
     * location 未設定を許容する設計、akari-review-panel-widget.ts 参照）。activate はしない
     * （AI パネルの既定表示を奪わない — 排他切り替えの維持、task.md 指示3）。
     */
    protected async ensureReviewPanelTab(): Promise<AkariReviewPanelWidget> {
        const widget = await this.widgetManager.getOrCreateWidget<AkariReviewPanelWidget>(AkariReviewPanelWidget.FACTORY_ID);
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'right', rank: REVIEW_PANEL_RANK });
        }
        return widget;
    }

    /**
     * 縦アイコンバーの並び順を「エージェント端末群（現在の相対順を保持）→ AI・注釈・インスペクター
     * の固定 3 枚」に揃える（RIGHT_PANEL_FIXED_ORDER の JSDoc 参照）。固定 3 枚を絶対 index 0..2 へ
     * insertTab すると、既存のエージェント端末タブ（owner.id が RIGHT_PANEL_FIXED_ORDER に含まれない
     * もの — 右パネルには他に住人がいない）がその下へ押し出されてしまう不具合があったため
     * （task 2026-08-17-shell-right-panel-order-and-focus 指示1）、固定 3 枚は先頭を奪わず「末尾」へ
     * 寄せる方式に変えた。並び計算そのものは computeRightPanelOrder（純関数・right-panel-order.ts）
     * に切り出してあり、ここでは計算結果を `TabBar.insertTab()`（@lumino/widgets 実装を実測確認 —
     * 対象の title が既にバーにあれば移動するだけで複製しないため、安全に何度でも呼べる冪等な操作）
     * で反映するだけ。
     */
    protected reconcileRightPanelOrder(): void {
        const handler = this.shell.rightPanelHandler as typeof this.shell.rightPanelHandler & {
            railGroupOf?(id: string): RightRailGroup;
            railOrder?(ids: readonly string[]): string[];
        };
        const tabBar = handler.tabBar;
        const titles = Array.from(tabBar.titles).filter(title => !title.owner.isDisposed);
        const titlesById = new Map(titles.map(title => [title.owner.id, title]));
        // 追記（task 2026-09-22-right-rail-regroup）: レールは真ん中の区切り線で上 = エージェント / 下 = それ以外に分かれ、
        // 所属はドラッグで入れ替わる。所属は akari-shell-strip の右パネルハンドラーが持つので、それに合わせて 2 区画で並べる
        // （ハンドラーが居ない構成では既定の所属）。
        const groupOf = (id: string) => handler.railGroupOf?.(id) ?? defaultRightRailGroup(id);
        const targetOrder = handler.railOrder?.(titles.map(title => title.owner.id))
            ?? computeRightPanelOrder(titles.map(title => title.owner.id), RIGHT_PANEL_FIXED_ORDER, groupOf);
        targetOrder.forEach((id, index) => {
            const title = titlesById.get(id);
            if (title) {
                tabBar.insertTab(index, title);
            }
        });
    }

    protected async watchForReview(root: URI): Promise<void> {
        const state = this as typeof this & {
            reviewWatchRoots?: Set<string>;
            reviewWatchSubscribed?: boolean;
            scheduleReviewOpen?: (openReviewPanel: () => void) => void;
        };
        const rootPaths = state.reviewWatchRoots ??= new Set<string>();
        rootPaths.add(root.path.toString());
        this.toDispose.push(await this.fileService.watch(root, { recursive: true, excludes: [] }));
        if (state.reviewWatchSubscribed) {
            return;
        }
        state.reviewWatchSubscribed = true;
        const scheduleReviewOpen = state.scheduleReviewOpen ??= coalesceReviewOpens();
        this.toDispose.push(this.fileService.onDidFilesChange(event => {
            for (const change of event.changes) {
                if (change.type === FileChangeType.ADDED
                    && change.resource.path.base === 'review.json'
                    && shouldOpenReviewPanelFor(change.resource.path.toString(), [...rootPaths]).reason === 'ok') {
                    scheduleReviewOpen(() => void this.openReviewPanel(true));
                }
            }
        }));
    }

    /**
     * `command:akari.annotations.selectDocBlock?["<blockId>"]` リンク（template.html 側が
     * data-block-id クリックで合成する）から着地する。webview 内は acquireVsCodeApi() の
     * 単一取得制約（akari-surfaces のブリッジ script が既に取得済み）で postMessage による
     * 直接通知ができないため、Theia core の CommandOpenHandler + WebviewContentOptions.
     * enableCommandUris を bridge として採用した（report.md §統合点調査に詳細）。
     */
    protected async handleSelectDocBlock(blockId: unknown): Promise<void> {
        if (typeof blockId !== 'string' || !blockId) {
            return;
        }
        const widget = this.resolveActiveSurfaceWidget();
        const viewId = widget?.identifier.viewId;
        if (!viewId) {
            return;
        }
        const location = await this.locate();
        if (!location) {
            return;
        }
        const relative = location.root.relative(new URI(viewId).normalizePath());
        if (!relative) {
            return;
        }
        this.review.docSelection = { path: relative.toString(), blockId };
    }

    /**
     * `command:akari.annotations.selectImage?["<blockId>","<imageSrc>"]` リンク（template.html
     * 側が `<img data-block-id>` クリックで合成する）から着地する。doc: と異なりレポート面には
     * 選択チップ + パネル入力の導線を設けず（契約 §4-1: ペンは文書面ではなく画像面）、クリック
     * 直後にポップアップ（AkariImageAnnotationDialog・作成モード）を開く。
     * `imageSrc` は render-analysis-report.mjs が `toPosixRelative(outDir, kfAbsolutePath)` で
     * 埋め込んだ「レポート HTML 自身からの相対パス」— レポートの絶対 URI（viewId）を起点に解決し、
     * プロジェクト相対パスへ変換してから `image:<path>` として使う（doc: 解決と同じ規律）。
     */
    protected async handleSelectImageBlock(blockId: unknown, imageSrc: unknown): Promise<void> {
        if (typeof imageSrc !== 'string' || !imageSrc) {
            return;
        }
        const widget = this.resolveActiveSurfaceWidget();
        const viewId = widget?.identifier.viewId;
        if (!viewId) {
            return;
        }
        const location = await this.locate();
        if (!location) {
            return;
        }
        // doc: 経路（addDocAnnotation）はパネル（openReviewPanel が先に attach() を通す）経由でのみ
        // 呼ばれるため ReviewModel.location は既に設定済みだが、画像ポップアップはパネルを介さず
        // 直接開くため、ここで明示的に設定しないとタイムライン/パネルを一度も開いていないセッションで
        // 「プロジェクトを特定できません」になる（実機 L1 で検出）。
        this.review.location = location;
        const reportUri = new URI(viewId).normalizePath();
        const imageUri = reportUri.parent.resolve(imageSrc).normalizePath();
        const relative = location.root.relative(imageUri);
        if (!relative) {
            return;
        }
        if (!await this.fileService.exists(imageUri)) {
            return;
        }
        const dialog = new AkariImageAnnotationDialog(
            { title: t('annotations.annotationsContribution.text.annotateImages'), mode: 'create', imageUri, relativePath: relative.toString(), maxWidth: 960 },
            this.fileService,
            this.review
        );
        await dialog.open();
    }

    /**
     * command: URI 実行時点でどのレポートタブが対象かを ApplicationShell.activeWidget から解決する
     * （WebviewWidget は ApplicationShellMouseTracker 経由でクリックをフォーカスとしてシェルへ
     * 報告するため、リンククリック時点で対象の webview が activeWidget になっている想定）。
     * 一致しない場合のフォールバックとして、追跡中の akari-surface が 1 つだけならそれを使う。
     */
    protected resolveActiveSurfaceWidget(): WebviewWidget | undefined {
        const active = this.shell.activeWidget;
        if (active instanceof WebviewWidget && active.identifier.id.startsWith('akari-surface-')) {
            return active;
        }
        return this.trackedSurfaces.size === 1 ? [...this.trackedSurfaces.values()][0] : undefined;
    }

    /**
     * akari-surfaces（編集禁止）の setContentOptions 呼び出しは enableCommandUris を含まないため、
     * このメソッドの呼び出し（widget 生成時 + 再調整ループ）で上書きし直す。setContentOptions は
     * 内容が deep-equal なら no-op なので、定常状態では実質コストゼロ。
     */
    protected applyDocBlockSelectionBridge(widget: WebviewWidget): void {
        const viewId = widget.identifier.viewId;
        if (!viewId) {
            return;
        }
        widget.setContentOptions({
            allowScripts: true,
            allowForms: true,
            localResourceRoots: [new URI(viewId).parent.toString()],
            enableCommandUris: [SELECT_DOC_BLOCK.id, SELECT_IMAGE_BLOCK.id]
        });
    }

    /**
     * この report.html（widget の viewId）を対象とする doc: 注釈の一覧を webview へ push する
     * （指示 5・6: レポート再表示時のピン表示。host → webview のみで完結し、webview からの
     * 応答は不要 — template.html 側は window の 'message' イベントで受け取るだけでよい）。
     */
    protected async pushDocAnnotationPins(widget: WebviewWidget): Promise<void> {
        const viewId = widget.identifier.viewId;
        if (!viewId || widget.isDisposed) {
            return;
        }
        const location = await this.locate();
        if (!location) {
            return;
        }
        const relativePath = location.root.relative(new URI(viewId).normalizePath())?.toString();
        if (!relativePath || widget.isDisposed) {
            return;
        }
        const blocks = this.review.annotations
            .map(annotation => ({ annotation, doc: parseDocTarget(annotation.target) }))
            .filter((entry): entry is { annotation: Annotation; doc: { path: string; blockId: string } } => Boolean(entry.doc))
            .filter(entry => entry.doc.path === relativePath)
            .map(entry => ({ blockId: entry.doc.blockId, status: entry.annotation.status }));
        widget.sendMessage({ type: 'akari-doc-annotations', blocks });
    }

    /**
     * akari-surfaces が configureSurface() を再実行する（再オープン・別ファイルからの遷移等）たびに
     * enableCommandUris が上書きされ得る。setContentOptions/setHTML の再実行を検知できる公開
     * イベントが WebviewWidget に無いため、短い間隔で再付与して自己修復する
     * （report.md §統合点調査「採った bridge 方式」参照）。
     */
    protected ensureReconcileLoop(): void {
        if (this.reconcileHandle) {
            return;
        }
        this.reconcileHandle = setInterval(() => {
            for (const widget of this.trackedSurfaces.values()) {
                if (!widget.isDisposed) {
                    this.applyDocBlockSelectionBridge(widget);
                    // ファイル変更等で akari-surfaces が setHTML を再実行すると DOM ごと作り直され、
                    // 前回 push したピンも消える。ピン再送も同じ間隔で自己修復する。
                    void this.pushDocAnnotationPins(widget);
                }
            }
        }, 1500);
    }

    async open(editUri?: string): Promise<AkariAnnotationsWidget | undefined> {
        if (editUri) return this.openOrCreateTimeline(editUri);
        if (this.timelineHidden) {
            await this.setTimelineHidden(false);
            const widget = await this.attach();
            if (widget) {
                await this.shell.activateWidget(widget.id);
                return widget;
            }
        }
        this.openTimelinePromise ??= this.openOrCreateTimeline();
        try {
            return await this.openTimelinePromise;
        } finally {
            this.openTimelinePromise = undefined;
        }
    }

    protected async openOrCreateTimeline(editUri?: string): Promise<AkariAnnotationsWidget | undefined> {
        const locations = await this.locateAll();
        let location: ProjectLocation | undefined;
        if (editUri) {
            location = await this.findProjectLocation(editUri);
        } else {
            if (!locations.length) return undefined;
            const empty = locations.find(candidate => !candidate.editUri && !this.findTimelineWidget(candidate)?.isAttached);
            if (empty) {
                location = empty;
            } else {
                const closed = locations.filter(candidate => candidate.editUri && !this.findTimelineWidget(candidate)?.isAttached);
                if (closed.length) {
                    const picked = await this.quickInputService.pick([
                        ...closed.map(candidate => ({
                            id: candidate.editUri!.toString(),
                            label: candidate.displayName ?? timelineDisplayName(candidate.slug),
                            description: candidate.editUri!.path.base
                        })),
                        { id: 'new', label: t('annotations.annotationsContribution.text.newTimeline') }
                    ], { title: t('annotations.annotationsContribution.text.openTimeline') });
                    if (!picked) return undefined;
                    location = picked.id === 'new' ? await this.createTimeline(locations)
                        : closed.find(candidate => candidate.editUri?.toString() === picked.id);
                } else {
                    location = await this.createTimeline(locations);
                }
            }
        }
        if (!location) return undefined;
        if (this.timelineHidden) await this.setTimelineHidden(false);
        const widget = await this.attachAt(location);
        this.timelineDismissedThisSession = false;
        this.timelineWidget = widget;
        this.review.location = widget.timelineLocation;
        await this.shell.activateWidget(widget.id);
        return widget;
    }

    protected async createTimeline(locations: ProjectLocation[]): Promise<ProjectLocation | undefined> {
        const first = locations[0];
        const current = this.timelineWidget?.timelineLocation ?? first;
        const { aspect } = await this.resolveCanvasAspect(current);
        const taken = locations.flatMap(location => location.slug ? [location.slug] : []);
        const result = await new AkariTimelineCreateDialog({
            title: t('annotations.annotationsContribution.text.createTimeline'), defaultTitle: t('annotations.annotationsContribution.text.timeline'),
            defaultAspect: { width: aspect.w, height: aspect.h },
            takenSlugs: taken, firstTimeline: !first.editUri
        }).open();
        if (!result) return undefined;
        const base = first.editUri?.parent ?? first.root.resolve('project');
        // Include files created while the dialog was open; never overwrite any existing file.
        this.projectLocationsPromise = undefined;
        const latest = await this.locateAll();
        const latestTaken = latest.flatMap(location => location.slug ? [location.slug] : []);
        const slug = !first.editUri && !latest[0]?.editUri ? undefined : uniqueTimelineSlug(result.slug, latestTaken);
        const uri = base.resolve(timelineEditFileName(slug));
        await this.fileService.createFolder(base);
        await this.fileService.createFile(uri,
            BinaryBuffer.fromString(JSON.stringify(createTimelineEditContent({ width: result.width, height: result.height }), null, 2) + '\n'),
            { overwrite: false });
        const location = await this.refreshLocationEditUri(uri);
        return location;
    }

    /** Internal callers reopen the current timeline without starting the creation flow. */
    protected async openCurrentTimeline(): Promise<AkariAnnotationsWidget | undefined> {
        const widget = await this.attach();
        if (widget && shouldRevealTimeline(this.timelineHidden)) {
            this.timelineDismissedThisSession = false;
            await this.shell.activateWidget(widget.id);
        }
        return widget;
    }

    /**
     * 素材追加コマンド（ADD_MATERIAL_AT_PLAYHEAD）の受け側（task 2026-08-10-timeline-clip-menu
     * 指示4・司令塔裁定6）。widget が未オープンなら `open()`（= akari.annotations.open と同じ経路）
     * で開いてから挿入する。それでも edit.json のロケーションが取れない場合は widget 側の
     * addMaterialAtPlayhead が messages.warn 1文で誘導する（ここでは「プロジェクト自体が
     * 見つからない」場合のみ warn する）。引数の型検証（kind/relativePath）は widget 側で行う
     * （司令塔裁定4・5）。
     */
    protected async addMaterialAtPlayhead(request: unknown): Promise<void> {
        const payload = request as { relativePath?: unknown; kind?: unknown; voiceTrack?: boolean;
            in?: unknown; out?: unknown } | undefined;
        const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : '';
        const kind = typeof payload?.kind === 'string' ? payload.kind : '';
        const range = typeof payload?.in === 'number' && Number.isFinite(payload.in) && payload.in >= 0
            && typeof payload.out === 'number' && Number.isFinite(payload.out) && payload.out > payload.in
            ? { in: payload.in, out: payload.out } : undefined;
        const widget = await this.openCurrentTimeline();
        if (!widget) {
            this.messages.warn(t('annotations.annotationsContribution.text.unableToIdentifyProjectPleaseOpenThe'));
            return;
        }
        if (kind === 'audio' && payload?.voiceTrack === true) {
            await widget.addMaterialAtPlayhead(relativePath, kind, { createAudioTrack: true, voiceTrack: true, ...range });
        } else {
            await widget.addMaterialAtPlayhead(relativePath, kind, range);
        }
    }

    /**
     * ドロップ座標つき素材追加コマンド（ADD_MATERIAL_AT_POINT）の受け側
     * （task 2026-09-08-timeline-file-drop 指示6）。受け方は addMaterialAtPlayhead と同じ流儀 —
     * widget が未オープンなら `open()` で開いてから委譲し、relativePath / kind の型検証は widget 側に任せる。
     * 座標だけはここで検証する（無いと「落とした位置」が決まらないため。不正なら warn 1 文で終わり）。
     */
    protected async addMaterialAtPoint(request: unknown): Promise<void> {
        const payload = request as {
            relativePath?: unknown; kind?: unknown; clientX?: unknown; clientY?: unknown;
        } | undefined;
        const relativePath = typeof payload?.relativePath === 'string' ? payload.relativePath : '';
        const kind = typeof payload?.kind === 'string' ? payload.kind : '';
        const clientX = payload?.clientX;
        const clientY = payload?.clientY;
        if (typeof clientX !== 'number' || !Number.isFinite(clientX)
            || typeof clientY !== 'number' || !Number.isFinite(clientY)) {
            this.messages.warn(t('annotations.annotationsContribution.text.unableToAddMaterialDropPositionIs'));
            return;
        }
        const widget = await this.openCurrentTimeline();
        if (!widget) {
            this.messages.warn(t('annotations.annotationsContribution.text.unableToIdentifyProjectPleaseOpenThe'));
            return;
        }
        await widget.addMaterialAtPoint(relativePath, kind, clientX, clientY);
    }

    /**
     * akari-preview の動画オープンから呼ばれる自動アタッチ。フォーカスは奪わない（reveal のみ）。
     * 既にタイムラインが開いていれば何もしない。ユーザーが直近のセッションで明示的に閉じていた
     * 場合も何もしない（アプリ再起動でリセットされる in-memory フラグで判定）。
     * `open()`（コマンドパレット等からの明示オープン）と異なり、edit.json が実在するプロジェクトに限る。
     */
    async attachPassively(): Promise<void> {
        if (this.timelineDismissedThisSession) return;
        const locations = (await this.locateAll()).filter(location => location.editUri);
        if (!shouldRevealTimeline(this.timelineHidden)) {
            const location = this.timelineWidget?.timelineLocation ?? locations[0];
            if (location) await this.configureQuietTimeline(location);
            return;
        }
        const current = this.timelineWidget;
        let first: AkariAnnotationsWidget | undefined;
        for (const location of locations) {
            const widget = await this.attachAt(location);
            first ??= widget;
        }
        if (current && !current.isDisposed) {
            this.timelineWidget = current;
            this.review.location = current.timelineLocation;
        }
        if (first && !current?.isAttached) await this.shell.revealWidget(first.id);
    }

    /**
     * 起動直後（レイアウト復元後）に 1 回だけ走る既定表示。
     *
     * 2026-09-26 オーナー指摘「開いたプロジェクトは、デフォルトで編集データの
     * タイムラインが見える状態にしておくといい」。これまでタイムラインが出るのは
     * 出力プレビューを開いたとき（akari-preview → {@link attachPassively}）だけで、
     * ホームから普通に開いただけでは下パネルが空のままだった。
     *
     * 人の意思は上書きしない: ⌘⇧L で畳んである（`timelineHidden`）ときと、
     * レイアウト復元で既にタイムラインが付いているときは何もしない。実処理は
     * {@link attachPassively} をそのまま使う（edit.json のあるプロジェクトに限る・
     * フォーカスは奪わない、という性質をここでも共有する）。
     */
    protected async revealTimelineOnOpen(): Promise<void> {
        if (this.timelineHidden) { return; }
        for (const widget of this.timelineWidgets) {
            if (widget.isAttached && !widget.isDisposed) { return; }
        }
        try {
            const location = (await this.locateAll()).find(candidate => candidate.editUri);
            if (location?.editUri) {
                const edit = JSON.parse(await this.readText(location.editUri)) as { tracks?: unknown };
                if (Array.isArray(edit.tracks) && edit.tracks.length === 0) {
                    const hasMedia = async (directory: URI): Promise<boolean> => {
                        const stat: FileStat = await this.fileService.resolve(directory);
                        if (stat.isFile) return /\.(mp4|mov|m4v|webm|mkv|avi|mp3|wav|m4a|flac|aac|ogg|png|jpe?g|webp|gif|bmp)$/i.test(stat.resource.path.base);
                        for (const child of stat.children ?? []) {
                            if (await hasMedia(child.resource)) return true;
                        }
                        return false;
                    };
                    if (!await hasMedia(location.root.resolve('assets'))) return;
                }
            }
        } catch { /* 読み取れない編集内容は従来どおり表示する。 */ }
        await this.attachPassively();
    }

    protected async attach(): Promise<AkariAnnotationsWidget | undefined> {
        if (this.timelineWidget && !this.timelineWidget.isDisposed
            && (this.timelineHidden || this.timelineWidget.isAttached)) return this.timelineWidget;
        const location = this.timelineWidget?.timelineLocation ?? await this.locate();
        return location ? (this.timelineHidden ? this.configureQuietTimeline(location) : this.attachAt(location)) : undefined;
    }

    protected findTimelineWidget(location: ProjectLocation): AkariAnnotationsWidget | undefined {
        return this.widgetManager.getWidgets(AkariAnnotationsWidget.FACTORY_ID)
            .find((widget): widget is AkariAnnotationsWidget => widget instanceof AkariAnnotationsWidget
                && !widget.isDisposed && widget.id === timelineWidgetId(location.slug));
    }

    protected async configureRestoredTimeline(widget: AkariAnnotationsWidget): Promise<void> {
        const location = (await this.locateAll()).find(candidate => timelineWidgetId(candidate.slug) === widget.id);
        if (location && !widget.isDisposed) {
            this.trackTimelineWidget(widget);
            await widget.configure(location, uri => this.refreshLocationEditUri(uri));
            if (editUriForVisibleTimeline(widget)) setActiveTimelineEditUri(widget.timelineLocation?.editUri);
        }
    }

    protected async attachAt(location: ProjectLocation): Promise<AkariAnnotationsWidget> {
        const widget = this.findTimelineWidget(location)
            ?? await this.widgetManager.getOrCreateWidget<AkariAnnotationsWidget>(AkariAnnotationsWidget.FACTORY_ID,
                { editUri: location.editUri?.toString() });
        this.trackTimelineWidget(widget);
        await widget.configure(location, uri => this.refreshLocationEditUri(uri));
        if (!this.timelineWidget || this.timelineWidget.isDisposed) this.timelineWidget = widget;
        if (editUriForVisibleTimeline(widget)) setActiveTimelineEditUri(widget.timelineLocation?.editUri);
        this.review.location = this.timelineWidget.timelineLocation;
        if (!widget.isAttached && shouldRevealTimeline(this.timelineHidden)) this.shell.addWidget(widget, { area: 'bottom' });
        return widget;
    }

    protected async configureQuietTimeline(location: ProjectLocation): Promise<AkariAnnotationsWidget> {
        const widget = this.findTimelineWidget(location)
            ?? await this.widgetManager.getOrCreateWidget<AkariAnnotationsWidget>(AkariAnnotationsWidget.FACTORY_ID,
                { editUri: location.editUri?.toString() });
        this.trackTimelineWidget(widget);
        await widget.configure(location, uri => this.refreshLocationEditUri(uri));
        if (editUriForVisibleTimeline(widget)) setActiveTimelineEditUri(widget.timelineLocation?.editUri);
        if (this.timelineHidden || !this.timelineWidget || this.timelineWidget.isDisposed || !this.timelineWidget.isAttached) {
            this.timelineWidget = widget;
            this.review.location = widget.timelineLocation;
        }
        return widget;
    }

    /** Subscribe once per instance; closing any timeline suppresses passive reopening for this session. */
    protected trackTimelineWidget(widget: AkariAnnotationsWidget): void {
        if (this.timelineWidgets.has(widget)) return;
        this.timelineWidgets.add(widget);
        this.toDispose.push(widget.onDidChangeVisibility(visible => {
            if (!visible) return;
            const editUri = editUriForVisibleTimeline(widget);
            if (!editUri) return;
            this.timelineWidget = widget;
            this.review.location = widget.timelineLocation;
            setActiveTimelineEditUri(editUri);
        }));
        widget.disposed.connect(() => {
            this.timelineWidgets.delete(widget);
            this.timelineDismissedThisSession = true;
            if (this.timelineWidget === widget) {
                const visible = [...this.timelineWidgets].find(candidate => editUriForVisibleTimeline(candidate) && !candidate.isDisposed);
                this.timelineWidget = visible ?? [...this.timelineWidgets].find(candidate => candidate.isAttached && !candidate.isDisposed);
                this.review.location = this.timelineWidget?.timelineLocation;
                setActiveTimelineEditUri(visible?.timelineLocation?.editUri);
            }
        });
    }

    /**
     * 注釈パネルを右サイドへ開く。データの読み込み主体はタイムライン側なので、
     * 先にタイムラインを構成して ReviewModel を満たしてからパネルを出す。
     */
    async openReviewPanel(attachOnly = false): Promise<AkariReviewPanelWidget | undefined> {
        const timeline = attachOnly ? await this.attach() : await this.openCurrentTimeline();
        if (!timeline) {
            return undefined;
        }
        const widget = await this.ensureReviewPanelTab();
        if (!attachOnly) await this.shell.activateWidget(widget.id);
        return widget;
    }

    /**
     * レビューボードをエディタ領域（main）のタブとして開く。分析レポートタブと同じ流儀
     * （WidgetManager.getOrCreateWidget → shell.addWidget({area:'main'}) → activateWidget）。
     * データ読み込みはタイムライン側（ReviewModel）に相乗りするため、先に `attach()` で
     * タイムラインを構成する（ただし `open()` と異なりタイムライン自体は activate/reveal しない
     * — ボードを開いた際にボトムパネルが勝手にせり出さないようにするため）。
     */
    async openBoard(): Promise<AkariReviewBoardWidget | undefined> {
        const timeline = await this.attach();
        if (!timeline) {
            return undefined;
        }
        const widget = await this.widgetManager.getOrCreateWidget<AkariReviewBoardWidget>(AkariReviewBoardWidget.FACTORY_ID);
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'main' });
        }
        await this.shell.activateWidget(widget.id);
        return widget;
    }

    async openSessionViewer(options?: {
        projectRootUri?: string; editUri?: string; sessionId?: string;
    }): Promise<AkariSessionViewerWidget | undefined> {
        if (!options?.projectRootUri || !options.sessionId) return undefined;
        const widget = await this.widgetManager.getOrCreateWidget<AkariSessionViewerWidget>(
            AkariSessionViewerWidget.FACTORY_ID
        );
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'right', rank: SESSION_VIEWER_PANEL_RANK });
        }
        await this.shell.activateWidget(widget.id);
        await widget.showSession({
            projectRootUri: options.projectRootUri,
            ...(options.editUri ? { editUri: options.editUri } : {}),
            sessionId: options.sessionId
        });
        return widget;
    }

    /**
     * インスペクターを右サイドへ開く。選択のたびタイムライン側から呼ばれる想定のため、
     * フォーカスは奪わず reveal のみに留める（一度開けば常駐し、内容だけが更新される）。
     */
    async openInspectorPanel(options?: AkariInspectorOpenOptions): Promise<AkariInspectorWidget | undefined> {
        const timeline = this.timelineWidget?.isAttached ? this.timelineWidget : await this.attach();
        if (!timeline) {
            return undefined;
        }
        const widget = await this.widgetManager.getOrCreateWidget<AkariInspectorWidget>(AkariInspectorWidget.FACTORY_ID);
        if (!widget.isAttached) {
            this.shell.addWidget(widget, { area: 'right', rank: INSPECTOR_PANEL_RANK });
        }
        // attachOnly: パートナー AI 等の別タブ作業中に呼ばれる経路。タブとして常駐させるだけで
        // reveal（タブ切替 = 焦点強奪）はしない（right-pane-sync の 'attach-inspector'）。
        if (!options?.attachOnly) {
            await this.shell.revealWidget(widget.id);
        }
        widget.focusField({
            tabId: options?.tabId,
            sectionId: options?.sectionId,
            fieldName: options?.fieldName,
            solo: options?.solo
        });
        return widget;
    }

    /**
     * 「キャンバスを開く」（contract-2026-07-26-canvas-surface）: 出力アスペクトの白板を
     * ダイアログで開き、閉じたら review/canvas/c-NNNN/ に記録原本を書く（review.json への着地は
     * 別途 skills/review-from-recording を実行する — §4）。
     */
    protected async openCanvas(): Promise<void> {
        const location = await this.locate();
        if (!location) {
            this.messages.error(t('annotations.annotationsContribution.text.unableToIdentifyProjectOpenYourTimeline'));
            return;
        }
        this.review.location = location;
        const { aspect, aspectSource } = await this.resolveCanvasAspect(location);
        const dialog = new AkariCanvasDialog(
            { title: t('annotations.annotationsContribution.text.openCanvas'), mode: 'create', aspect, aspectSource, maxWidth: 1200 },
            this.fileService,
            this.review,
            this.fileDialogService
        );
        const id = await dialog.open();
        if (id) {
            this.messages.info(t('annotations.annotationsContribution.text.iRecordedTheCanvasItLandsAs', { id: id }));
        }
    }

    /**
     * プロジェクトの出力解像度からキャンバスのアスペクトを導出する（task.md 指示 1）。
     * edit.json（v0/v1 共通 `output.width`/`output.height` — packages/schemas/edit.schema.json）
     * から読めればそれを使い、読めなければ 1920x1080 既定へ落とし、導出元を canvas.json に残す
     * （呼び出し側 = AkariCanvasDialog.isValid → saveCanvas）。
     */
    protected async resolveCanvasAspect(
        location: ProjectLocation
    ): Promise<{ aspect: { w: number; h: number }; aspectSource: 'edit.json' | 'default' }> {
        if (location.editUri) {
            try {
                const parsed = JSON.parse(await this.readText(location.editUri)) as {
                    output?: { width?: unknown; height?: unknown };
                };
                const width = parsed?.output?.width;
                const height = parsed?.output?.height;
                if (typeof width === 'number' && Number.isFinite(width) && width > 0
                    && typeof height === 'number' && Number.isFinite(height) && height > 0) {
                    return { aspect: { w: width, h: height }, aspectSource: 'edit.json' };
                }
            } catch (error) {
                console.warn('[akari-annotations] failed to resolve output aspect from edit.json', error);
            }
        }
        return { aspect: { ...DEFAULT_CANVAS_ASPECT }, aspectSource: 'default' };
    }

    protected async locate(): Promise<ProjectLocation | undefined> {
        return (await this.locateAll())[0];
    }

    protected async locateAll(): Promise<ProjectLocation[]> {
        this.projectLocationsPromise ??= this.resolveProjectLocations();
        return this.projectLocationsPromise;
    }

    /** Preview commands resolve sidecars through the same timeline lookup as the panel. */
    async findReviewLocationForProjectRoot(root: URI): Promise<ProjectLocation | undefined> {
        const find = (locations: ProjectLocation[]): ProjectLocation | undefined =>
            locations.find(location => location.root.normalizePath().toString() === root.normalizePath().toString());
        const cached = find(await this.locateAll());
        if (cached) return cached;
        return find(await this.resolveProjectLocations(root));
    }

    protected async findProjectLocation(editUri: string): Promise<ProjectLocation | undefined> {
        const find = (locations: ProjectLocation[]): ProjectLocation | undefined =>
            locations.find(item => item.editUri && sameProjectFile(item.editUri.toString(), editUri));
        const cached = find(await this.locateAll());
        if (cached) return cached;
        this.projectLocationsPromise = undefined;
        return find(await this.locateAll());
    }

    /** Resolve the newly created file with its own infix sidecars, including the first empty tab. */
    async refreshLocationEditUri(uri: URI): Promise<ProjectLocation | undefined> {
        this.projectLocationsPromise = undefined;
        const location = (await this.locateAll()).find(candidate => candidate.editUri?.isEqual(uri));
        if (location) this.review.location = location;
        return location;
    }

    protected async resolveProjectLocations(requestedRoot?: URI): Promise<ProjectLocation[]> {
        const roots = await this.workspaceService.roots;
        for (const root of roots) {
            if (requestedRoot && root.resource.normalizePath().toString() !== requestedRoot.normalizePath().toString()) {
                continue;
            }
            const analysisUri = await this.findFirstCanonicalAnalysis(root.resource);
            const editUri = await this.findFirstNamed(root.resource, 'edit.json', true);
            let videoUri = '';
            if (analysisUri) {
                try {
                    const analysis = JSON.parse(await this.readText(analysisUri));
                    videoUri = typeof analysis?.source === 'string'
                        ? analysisUri.parent.resolve(analysis.source).normalizePath().toString() : '';
                } catch { /* An unreadable analysis must not hide timelines. */ }
            }
            const base = editUri ? editUri.parent : root.resource.resolve('project');
            const shared = { root: root.resource, analysisUri, videoUri };
            if (!editUri) return [{ ...shared, editUri: undefined,
                captionsUri: base.resolve('captions.json'), reviewUri: base.resolve('review.json') }];
            const directory = await this.fileService.resolve(base);
            const names = sortTimelineEditFileNames((directory.children ?? [])
                .filter(child => child.isFile && isTimelineEditFileName(child.resource.path.base))
                .map(child => child.resource.path.base));
            return names.map(name => {
                const slug = timelineSlugFromEditFileName(name);
                const uri = base.resolve(name);
                return { ...shared, slug, displayName: timelineDisplayName(slug), editUri: uri,
                    captionsUri: base.resolve(timelineCaptionsFileName(slug)),
                    reviewUri: base.resolve(timelineReviewFileName(slug)) };
            });
        }
        return [];
    }

    protected async findFirstCanonicalAnalysis(root: URI): Promise<URI | undefined> {
        const sidecars = root.resolve('.akari/sidecars');
        let found: URI | undefined;
        const visit = async (directory: URI): Promise<void> => {
            if (found) {
                return;
            }
            let stat: FileStat;
            try {
                stat = await this.fileService.resolve(directory);
            } catch {
                return;
            }
            if (!stat.isDirectory) {
                return;
            }
            if (stat.resource.path.base.toLowerCase().endsWith('.analysis')) {
                const analysisUri = stat.resource.resolve('analysis.json');
                if (await this.fileService.exists(analysisUri)) {
                    const relative = sidecars.relative(analysisUri)?.toString();
                    if (relative?.endsWith(CANONICAL_ANALYSIS_SUFFIX)) {
                        found = analysisUri;
                    }
                }
                return;
            }
            const children = [...(stat.children ?? [])]
                .filter(child => child.isDirectory)
                .sort((left, right) => left.resource.toString().localeCompare(right.resource.toString()));
            for (const child of children) {
                await visit(child.resource);
            }
        };
        await visit(sidecars);
        return found;
    }

    protected async findFirstNamed(directory: URI, name: string, workspaceRoot = false): Promise<URI | undefined> {
        let stat: FileStat;
        try {
            stat = await this.fileService.resolve(directory);
        } catch {
            return undefined;
        }
        if (stat.isFile) {
            return stat.resource.path.base === name ? stat.resource : undefined;
        }
        const entries = stat.children ?? [];
        const skipScenes = workspaceRoot && name === 'edit.json' && shouldSkipSceneEditSearch(entries.map(child => ({
            name: child.resource.path.base, isFile: child.isFile, isDirectory: child.isDirectory
        })));
        const children = [...entries]
            .filter(child => !isSkippedSearchDirectory(child.resource.path.base)
                && !(skipScenes && child.isDirectory && child.resource.path.base === 'scenes'))
            .sort((left, right) => left.resource.toString().localeCompare(right.resource.toString()));
        for (const child of children) {
            const found = await this.findFirstNamed(child.resource, name);
            if (found) {
                return found;
            }
        }
        return undefined;
    }

    protected async readText(uri: URI): Promise<string> {
        return (await this.fileService.readFile(uri)).value.toString();
    }
}
