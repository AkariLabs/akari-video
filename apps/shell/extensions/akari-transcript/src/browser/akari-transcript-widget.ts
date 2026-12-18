import { writeCaptionSnapshot } from 'akari-annotations/lib/browser/caption-snapshot-write';
import { projectFileContentHash } from '@akari-video/edit-store/lib/caption-hash';
import URI from '@theia/core/lib/common/uri';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { CommandService, MessageService } from '@theia/core/lib/common';
import { ApplicationShell, BaseWidget } from '@theia/core/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Message } from '@theia/core/shared/@lumino/messaging';
import * as monaco from '@theia/monaco-editor-core';
import { AkariAnnotationsService } from 'akari-annotations/lib/common/akari-annotations-protocol';
import { createAkariNoticeBanner } from 'akari-annotations/lib/browser/akari-notice-banner';
import { currentTimelineCaptionsUri, currentTimelineEditUri, onActiveTimelineEditUriChange } from 'akari-annotations/lib/browser/active-timeline';
import { diffCaptionLines, type CaptionLineOp } from '@akari-video/edit-store/lib/caption-line-diff';
import {
    applyCaptionLineOps,
    Caption,
    CaptionLineOpsResult,
    parseCaptions,
    regenerateCaptions
} from './caption-store';
import { AKARI_TRANSCRIPT_SEEK_REQUESTED } from './akari-transcript-commands';
import { t } from './transcript-text';

// ドットディレクトリ（.git/.akari/.claude 等）と node_modules は名前探索の対象外。
// スキル同梱の開発用フィクスチャ（.claude/skills/**/dev-fixtures/）を拾わないための除外。
const isSkippedSearchDirectory = (name: string): boolean => name.startsWith('.') || name === 'node_modules';

interface KeepRange {
    in: number;
    out: number;
}

@injectable()
export class AkariTranscriptWidget extends BaseWidget {
    static readonly FACTORY_ID = 'akari-transcript-widget';

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(CommandService)
    protected readonly commands: CommandService;

    @inject(MessageService)
    protected readonly messages: MessageService;

    // captions.json の lint ゲート付き書き込み（writeEditSnapshot RPC）。バインドは
    // akari-annotations の frontend module（同一アプリコンテナ）に相乗りする
    @inject(AkariAnnotationsService)
    protected readonly annotationsService: AkariAnnotationsService;
    @inject(ApplicationShell)
    protected readonly shell: ApplicationShell;

    protected readonly toolbar = document.createElement('div');
    protected readonly generateButton = document.createElement('button');
    protected readonly notice = createAkariNoticeBanner({ dataAttribute: 'data-akari-transcript-notice' });
    protected readonly editorContainer = document.createElement('div');
    protected readonly editorHost = document.createElement('div');
    protected readonly emptyGuide = document.createElement('div');
    protected readonly footer = document.createElement('div');
    protected editor: monaco.editor.IStandaloneCodeEditor | undefined;
    protected decorations: string[] = [];
    protected analysisUri: URI | undefined;
    protected captionsUri: URI | undefined;
    protected editUri: URI | undefined;
    protected analysisSource = '';
    protected videoUri = '';
    protected captions: Caption[] = [];
    protected baselineLines: string[] = [];
    protected readonly showingDisplayText = new Set<string>();
    protected keepRanges: KeepRange[] = [];
    protected applyingModel = false;
    protected saveTimer = 0;
    protected saveTail = Promise.resolve();
    protected lastAppliedCaptionsSource: string | undefined;
    protected lastAppliedEditSource: string | undefined;
    protected watchedCaptionsPending = false;
    protected watchedCaptionsRunning = false;
    protected watchedEditPending = false;
    protected watchedEditRunning = false;
    protected configured = false;

    @postConstruct()
    protected init(): void {
        this.id = `${AkariTranscriptWidget.FACTORY_ID}-unconfigured`;
        this.title.label = t('transcript.editor.title.label');
        this.title.caption = t('transcript.editor.title.caption');
        this.title.iconClass = 'codicon codicon-comment-discussion';
        this.title.closable = true;
        this.node.classList.add('akari-transcript-widget');
        Object.assign(this.node.style, {
            display: 'grid',
            gridTemplateRows: 'auto auto minmax(0, 1fr) auto',
            height: '100%',
            overflow: 'hidden',
            background: 'var(--theia-editor-background)'
        });

        Object.assign(this.toolbar.style, {
            alignItems: 'center',
            display: 'flex',
            gap: '10px',
            gridRow: '1',
            minHeight: '38px',
            padding: '6px 10px',
            borderBottom: '1px solid var(--theia-widget-border)',
            boxSizing: 'border-box'
        });
        const heading = document.createElement('strong');
        heading.textContent = t('transcript.editor.title.label');
        heading.style.marginRight = 'auto';
        this.generateButton.type = 'button';
        this.generateButton.className = 'theia-button secondary';
        this.generateButton.textContent = t('transcript.editor.generate.button');
        this.generateButton.addEventListener('click', () => void this.generate());
        this.toolbar.append(heading, this.generateButton);

        // 帯の見た目は akari-notice-banner が持つ。ここで足すのはこの widget 固有の配置だけ。
        this.notice.node.style.gridRow = '2';
        Object.assign(this.editorContainer.style, {
            gridRow: '3',
            minHeight: '0',
            overflow: 'hidden',
            position: 'relative'
        });
        Object.assign(this.editorHost.style, {
            height: '100%',
            minHeight: '0'
        });
        Object.assign(this.emptyGuide.style, {
            alignItems: 'center',
            boxSizing: 'border-box',
            color: 'var(--theia-descriptionForeground)',
            display: 'flex',
            fontSize: '15px',
            inset: '0',
            justifyContent: 'center',
            lineHeight: '1.7',
            padding: '32px',
            pointerEvents: 'none',
            position: 'absolute',
            textAlign: 'center',
            zIndex: '2'
        });
        this.emptyGuide.textContent = t('transcript.editor.generate.empty');
        this.editorContainer.append(this.editorHost, this.emptyGuide);
        Object.assign(this.footer.style, {
            gridRow: '4',
            height: '26px',
            minHeight: '26px',
            maxHeight: '26px',
            padding: '5px 10px',
            boxSizing: 'border-box',
            borderTop: '1px solid var(--theia-widget-border)',
            color: 'var(--theia-descriptionForeground)',
            fontSize: '11px',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis'
        });
        this.footer.textContent = t('transcript.editor.seek.hint');
        this.toDispose.push(this.notice);
        this.node.append(this.toolbar, this.notice.node, this.editorContainer, this.footer);

        const style = document.createElement('style');
        style.textContent = `
            .akari-transcript-widget .akari-transcript-cut {
                color: var(--theia-disabledForeground, #888) !important;
                opacity: .72;
                text-decoration: line-through !important;
            }
            .akari-transcript-widget .akari-transcript-cut-line {
                background: color-mix(in srgb, var(--theia-editor-background) 82%, var(--theia-disabledForeground, #888));
            }
            .akari-transcript-widget .akari-transcript-displaytext-off::before,
            .akari-transcript-widget .akari-transcript-displaytext-on::before {
                content: 'A';
                display: inline-block;
                width: 14px;
                text-align: center;
                font-size: 10px;
                line-height: 18px;
                cursor: pointer;
            }
            .akari-transcript-widget .akari-transcript-displaytext-off::before {
                color: var(--theia-descriptionForeground, #888);
            }
            .akari-transcript-widget .akari-transcript-displaytext-on::before {
                color: var(--theia-focusBorder, #4dabf7);
                font-weight: bold;
            }
        `;
        this.node.appendChild(style);
    }

    async configure(analysisUri: URI): Promise<void> {
        if (this.configured) {
            return;
        }
        this.configured = true;
        this.analysisUri = analysisUri;
        this.id = `${AkariTranscriptWidget.FACTORY_ID}-${this.hash(analysisUri.toString())}`;
        this.title.caption = analysisUri.toString();

        const root = await this.workspaceRootFor(analysisUri);
        if (!root) {
            this.showNotice(t('transcript.editor.project.required'));
            return;
        }
        await this.configureCaptionStorage(root);
        try {
            this.analysisSource = await this.readText(analysisUri);
            const analysis = JSON.parse(this.analysisSource);
            this.videoUri = typeof analysis?.source === 'string'
                ? analysisUri.parent.resolve(analysis.source).normalizePath().toString()
                : '';
        } catch (error) {
            this.showNotice(t('transcript.editor.read.error', { detail: this.errorMessage(error) }));
            return;
        }

        await this.reloadAll();
        this.toDispose.push(onActiveTimelineEditUriChange(() => {
            void this.saveTail.then(async () => {
                const selected = currentTimelineEditUri(root);
                if (selected.toString() === this.editUri?.toString()) return;
                await this.configureCaptionStorage(root);
                await this.reloadAll();
            }).catch(error => this.showNotice(this.errorMessage(error)));
        }));
        this.toDispose.push(this.fileService.onDidFilesChange(event => {
            if (this.editUri && event.contains(this.editUri)) {
                void this.reloadWatchedEdit();
            }
            if (this.captionsUri && event.contains(this.captionsUri)) {
                void this.reloadWatchedCaptions();
            }
        }));
        try {
            this.toDispose.push(await this.fileService.watch(root, { recursive: true, excludes: [] }));
        } catch (error) {
            console.warn('[akari-transcript] file watching is unavailable', error);
        }
    }

    protected override onAfterAttach(message: Message): void {
        super.onAfterAttach(message);
        if (this.editor) {
            this.editor.layout();
            return;
        }
        this.editor = monaco.editor.create(this.editorHost, {
            value: this.baselineLines.join('\n'),
            language: 'plaintext',
            automaticLayout: true,
            glyphMargin: true,
            lineDecorationsWidth: 8,
            lineNumbersMinChars: 4,
            minimap: { enabled: false },
            padding: { top: 10, bottom: 10 },
            renderLineHighlight: 'line',
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            wrappingIndent: 'same'
        });
        this.editor.updateOptions({ readOnly: this.captions.length === 0 });
        this.toDispose.push(this.editor);
        this.toDispose.push(this.editor.onDidChangeModelContent(() => this.onEditorChanged()));
        this.toDispose.push(this.editor.onMouseDown(event => {
            const lineNumber = event.target.position?.lineNumber;
            if (event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) {
                if (lineNumber) {
                    this.toggleDisplayMode(lineNumber - 1);
                }
                return;
            }
            if (lineNumber) {
                void this.requestSeek(lineNumber - 1);
            }
        }));
        this.applyDecorations();
    }

    protected async reloadAll(): Promise<void> {
        await Promise.all([this.reloadCaptions(), this.reloadEdit()]);
    }

    protected async reloadWatchedCaptions(): Promise<void> {
        this.watchedCaptionsPending = true;
        if (this.watchedCaptionsRunning) return;
        this.watchedCaptionsRunning = true;
        try {
            while (this.watchedCaptionsPending) {
                this.watchedCaptionsPending = false;
                const source = this.captionsUri ? await this.readText(this.captionsUri).catch(() => undefined) : undefined;
                if (source !== this.lastAppliedCaptionsSource) await this.reloadCaptions(source);
            }
        } finally { this.watchedCaptionsRunning = false; }
    }

    protected async reloadWatchedEdit(): Promise<void> {
        this.watchedEditPending = true;
        if (this.watchedEditRunning) return;
        this.watchedEditRunning = true;
        try {
            while (this.watchedEditPending) {
                this.watchedEditPending = false;
                const source = this.editUri ? await this.readText(this.editUri).catch(() => undefined) : undefined;
                if (source !== this.lastAppliedEditSource) await this.reloadEdit(source);
            }
        } finally { this.watchedEditRunning = false; }
    }

    protected async reloadCaptions(sourceOverride?: string): Promise<void> {
        if (!this.captionsUri) {
            return;
        }
        try {
            const source = sourceOverride ?? await this.readText(this.captionsUri);
            const parsed = parseCaptions(source);
            this.lastAppliedCaptionsSource = source;
            this.captions = parsed.captions;
            const availableDisplayTextIds = new Set(this.captions
                .filter(caption => caption.displayText !== undefined)
                .map(caption => caption.id));
            for (const id of this.showingDisplayText) {
                if (!availableDisplayTextIds.has(id)) {
                    this.showingDisplayText.delete(id);
                }
            }
            this.baselineLines = this.captions.map(
                caption => this.displayText(this.captionLineSource(caption))
            );
            this.generateButton.textContent = t('transcript.editor.generate.update');
            this.setEditorValue(this.baselineLines.join('\n'), false);
            this.showWarnings(parsed.warnings);
        } catch (error) {
            if (await this.fileService.exists(this.captionsUri)) {
                this.captions = [];
                this.baselineLines = [];
                this.showingDisplayText.clear();
                this.setEditorValue('', true);
                this.showNotice(t('transcript.editor.captions.readError', { detail: this.errorMessage(error) }));
            } else {
                this.captions = [];
                this.baselineLines = [];
                this.showingDisplayText.clear();
                this.generateButton.textContent = t('transcript.editor.generate.button');
                this.setEditorValue('', true);
                this.showNotice(t('transcript.editor.captions.empty'));
            }
        }
        this.updateEmptyGuide();
        this.applyDecorations();
        await this.checkOverlayCoverage();
    }

    protected async reloadEdit(sourceOverride?: string): Promise<void> {
        this.keepRanges = [];
        if (this.editUri) {
            try {
                const source = sourceOverride ?? await this.readText(this.editUri);
                const edit = JSON.parse(source);
                this.lastAppliedEditSource = source;
                if (Array.isArray(edit?.cuts)) {
                    this.keepRanges = edit.cuts.flatMap((value: any) => {
                        const input = Number(value?.in);
                        const output = Number(value?.out);
                        return Number.isFinite(input) && Number.isFinite(output) && input < output
                            ? [{ in: input, out: output }]
                            : [];
                    });
                }
            } catch {
                // A missing edit file means the full source is retained.
            }
        }
        this.applyDecorations();
        await this.checkOverlayCoverage();
    }

    protected async generate(): Promise<void> {
        if (!this.captionsUri || !this.analysisUri) {
            return;
        }
        this.generateButton.disabled = true;
        try {
            this.analysisSource = await this.readText(this.analysisUri);
            const existing = await this.fileService.exists(this.captionsUri)
                ? await this.readText(this.captionsUri)
                : undefined;
            const generated = regenerateCaptions(this.analysisSource, existing);
            await this.fileService.createFolder(this.captionsUri.parent, { fromUserGesture: false });
            await this.writeCaptionsGuarded(generated.source, existing);
            await this.reloadCaptions();
            this.showWarnings(generated.warnings);
            this.footer.textContent = t('transcript.editor.captions.updated');
        } catch (error) {
            const detail = this.errorMessage(error);
            this.showNotice(t('transcript.editor.captions.createError', { detail }));
            this.messages.error(t('transcript.editor.captions.createError', { detail }));
        } finally {
            this.generateButton.disabled = false;
        }
    }

    /** 編集後の表示行。空の本文は「字幕 0 行」であって「空行 1 行」ではない。 */
    protected editorLines(): string[] {
        const value = this.editor?.getValue() ?? '';
        return value === '' ? [] : value.split('\n');
    }

    protected onEditorChanged(): void {
        if (this.applyingModel || !this.editor) {
            return;
        }
        window.clearTimeout(this.saveTimer);
        let ops: CaptionLineOp[];
        try {
            // 行数が変わる編集（分割・結合・削除・追加）もここで操作列へ落とす。
            // 2026-09-08 以前はここで行数の一致を早期 return していたため保存が止まっていた（issue #66）。
            ops = diffCaptionLines(this.baselineLines, this.editorLines(), this.captions);
        } catch (error) {
            this.showNotice(t('transcript.editor.save.error', { detail: this.errorMessage(error) }));
            return;
        }
        this.hideNotice();
        if (ops.length === 0) {
            return;
        }
        this.saveTimer = window.setTimeout(() => {
            this.saveTail = this.saveTail.then(() => this.saveLineOps(ops));
        }, 450);
    }

    protected async saveLineOps(ops: readonly CaptionLineOp[]): Promise<void> {
        if (!this.editor || !this.captionsUri || ops.length === 0) {
            return;
        }
        try {
            const source = await this.readText(this.captionsUri);
            // 司令塔裁定 3: 操作列は 1 回の writeCaptionsGuarded（lint ゲート）で一括適用する。
            const result = applyCaptionLineOps(source, ops, { displayTextIds: this.showingDisplayText });
            if (result.applied === 0) {
                this.showWarnings(result.notices);
                return;
            }
            await this.writeCaptionsGuarded(result.source, source, true);
            this.rebuildFromSource(await this.readText(this.captionsUri));
            this.footer.textContent = this.savedFooterText(result);
            this.showWarnings(result.notices);
        } catch (error) {
            const detail = this.errorMessage(error);
            this.showNotice(t('transcript.editor.save.error', { detail }));
            this.messages.error(t('transcript.editor.save.error', { detail }));
        }
    }

    /**
     * 保存した本文から内部状態を作り直す。行数が変わるので baselineLines は差分更新せず
     * **全面再構築**する（task 2026-09-08-caption-line-ops 指示 13）。
     */
    protected rebuildFromSource(source: string): void {
        this.captions = parseCaptions(source).captions;
        this.lastAppliedCaptionsSource = source;
        const availableDisplayTextIds = new Set(this.captions
            .filter(caption => caption.displayText !== undefined)
            .map(caption => caption.id));
        for (const id of this.showingDisplayText) {
            if (!availableDisplayTextIds.has(id)) {
                this.showingDisplayText.delete(id);
            }
        }
        this.baselineLines = this.captions.map(
            caption => this.displayText(this.captionLineSource(caption))
        );
        this.updateEmptyGuide();
        this.applyDecorations();
    }

    protected savedFooterText(result: CaptionLineOpsResult): string {
        if (!result.lineCountChanged) {
            return result.applied === 1
                ? t('transcript.editor.save.single')
                : t('transcript.editor.save.multiple', { n: result.applied });
        }
        const { counts } = result;
        return t('transcript.editor.save.count', { n: result.applied })
            + t('transcript.editor.save.breakdown', { ...counts });
    }

    protected applyDecorations(): void {
        if (!this.editor) {
            return;
        }
        const model = this.editor.getModel();
        const decorations: monaco.editor.IModelDeltaDecoration[] = this.captions.map((caption, index) => {
            const isCut = this.keepRanges.length > 0
                && !this.keepRanges.some(range => caption.end > range.in && caption.start < range.out);
            const hasDisplayText = caption.displayText !== undefined;
            const showingDisplay = hasDisplayText && this.showingDisplayText.has(caption.id);
            return {
                range: new monaco.Range(index + 1, 1, index + 1, model?.getLineMaxColumn(index + 1) ?? 1),
                options: {
                    isWholeLine: true,
                    className: isCut ? 'akari-transcript-cut-line' : undefined,
                    inlineClassName: isCut ? 'akari-transcript-cut' : undefined,
                    glyphMarginClassName: hasDisplayText
                        ? showingDisplay
                            ? 'akari-transcript-displaytext-on'
                            : 'akari-transcript-displaytext-off'
                        : undefined,
                    glyphMarginHoverMessage: hasDisplayText ? {
                        value: showingDisplay
                            ? t('transcript.editor.display.showing')
                            : t('transcript.editor.display.original')
                    } : undefined,
                    hoverMessage: {
                        value: `**${t('transcript.editor.caption.start')}** ${this.formatTimestamp(caption.start)}  \n**${t('transcript.editor.caption.end')}** ${this.formatTimestamp(caption.end)}`
                    },
                    overviewRuler: isCut ? {
                        color: 'rgba(128, 128, 128, 0.7)',
                        position: monaco.editor.OverviewRulerLane.Right
                    } : undefined
                }
            };
        });
        this.decorations = this.editor.deltaDecorations(this.decorations, decorations);
    }

    protected async requestSeek(index: number): Promise<void> {
        const caption = this.captions[index];
        if (!caption) {
            return;
        }
        const result = await this.commands.executeCommand<'seeked' | 'mismatched-asset' | 'no-preview'>(
            AKARI_TRANSCRIPT_SEEK_REQUESTED.id,
            { videoUri: this.videoUri, time: caption.start, captionId: caption.id }
        );
        const timestamp = this.formatTimestamp(caption.start);
        this.footer.textContent = result === 'seeked'
            ? t('transcript.editor.seek.done', { time: timestamp })
            : result === 'mismatched-asset'
                ? t('transcript.editor.seek.otherAsset', { time: timestamp })
                : t('transcript.editor.seek.noPreview', { time: timestamp });
    }

    protected async checkOverlayCoverage(): Promise<void> {
        if (!this.editUri || this.captions.length === 0) {
            return;
        }
        try {
            const edit = JSON.parse(await this.readText(this.editUri));
            const overlayIds = new Set((Array.isArray(edit?.overlays) ? edit.overlays : [])
                .map((overlay: any) => String(overlay?.id ?? ''))
                .filter(Boolean));
            const missing = this.captions.filter(caption => !overlayIds.has(caption.id));
            if (missing.length > 0) {
                this.showNotice(t('transcript.editor.overlay.missing', { n: missing.length }));
            }
        } catch {
            // Overlay coverage is advisory and never blocks transcript editing.
        }
    }

    protected setEditorValue(value: string, readOnly: boolean): void {
        if (!this.editor) {
            return;
        }
        this.applyingModel = true;
        try {
            this.editor.setValue(value);
            this.editor.updateOptions({ readOnly });
        } finally {
            this.applyingModel = false;
        }
    }

    protected setLineValue(lineNumber: number, text: string): void {
        const model = this.editor?.getModel();
        if (!model) {
            return;
        }
        this.applyingModel = true;
        try {
            model.pushEditOperations([], [{
                range: new monaco.Range(lineNumber, 1, lineNumber, model.getLineMaxColumn(lineNumber)),
                text
            }], () => null);
            this.baselineLines[lineNumber - 1] = text;
        } finally {
            this.applyingModel = false;
        }
    }

    protected toggleDisplayMode(index: number): void {
        const caption = this.captions[index];
        if (!caption || caption.displayText === undefined) {
            return;
        }
        if (this.showingDisplayText.has(caption.id)) {
            this.showingDisplayText.delete(caption.id);
        } else {
            this.showingDisplayText.add(caption.id);
        }
        this.setLineValue(index + 1, this.displayText(this.captionLineSource(this.captions[index])));
        this.applyDecorations();
    }

    protected showWarnings(warnings: readonly string[]): void {
        if (warnings.length > 0) {
            this.showNotice(warnings.join(' '));
        } else {
            this.hideNotice();
        }
    }

    protected showNotice(message: string): void {
        this.notice.setMessage(message);
    }

    protected hideNotice(): void {
        this.notice.clear();
    }

    protected updateEmptyGuide(): void {
        this.emptyGuide.style.display = this.captions.length === 0 ? 'flex' : 'none';
    }

    protected displayText(text: string): string {
        return text.replace(/\r?\n/g, ' ');
    }

    protected captionLineSource(caption: Caption): string {
        return this.showingDisplayText.has(caption.id) && caption.displayText !== undefined
            ? caption.displayText
            : caption.text;
    }

    protected formatTimestamp(value: number): string {
        const milliseconds = Math.max(0, Math.round(value * 1000));
        const hours = Math.floor(milliseconds / 3_600_000);
        const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
        const seconds = Math.floor((milliseconds % 60_000) / 1000);
        const fraction = milliseconds % 1000;
        return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:` +
            `${String(seconds).padStart(2, '0')}.${String(fraction).padStart(3, '0')}`;
    }

    protected async workspaceRootFor(uri: URI): Promise<URI | undefined> {
        const roots = await this.workspaceService.roots;
        return roots.find(root => root.resource.isEqualOrParent(uri))?.resource ?? roots[0]?.resource;
    }

    /**
     * captions.json の書き込み。edit.json が特定できるプロジェクトでは annotations の
     * writeEditSnapshot RPC（lint ゲート付き — パリティ契約 §2.7、audit §5 の残り 2 箇所）を
     * 通す。edit.json の無い作業場（root 直下 captions.json 等）は edit-lint が実行できない
     * （edit.json 必須で実行エラー = fail-closed になってしまう）ため従来どおり直書き。
     */
    protected async writeCaptionsGuarded(source: string, before?: string, reapply = false): Promise<void> {
        if (!this.captionsUri) {
            return;
        }
        if (this.editUri && await this.fileService.exists(this.editUri)) {
            const root = await this.workspaceRootFor(this.captionsUri);
            if (root) {
                await writeCaptionSnapshot(this.annotationsService, {
                    editUri: this.editUri.toString(),
                    projectRootUri: root.toString(),
                    captionsUri: this.captionsUri.toString(),
                    captionsSource: source,
                    expectedHashes: { captions: before === undefined ? null : projectFileContentHash(before) },
                    ...(reapply ? { captionsBaseSource: before } : {})
                });
                return;
            }
        }
        await this.fileService.writeFile(this.captionsUri, BinaryBuffer.fromString(source));
    }

    protected async configureCaptionStorage(root: URI): Promise<void> {
        const selected = currentTimelineEditUri(root);
        if (await this.fileService.exists(selected)) {
            this.editUri = selected;
            this.captionsUri = currentTimelineCaptionsUri(root);
            return;
        }
        const legacyCaptions = root.resolve('project/captions.json');
        if (await this.fileService.exists(legacyCaptions)) {
            this.captionsUri = legacyCaptions;
            this.editUri = root.resolve('project/edit.json');
            return;
        }

        const edits = await this.findNamedFiles(root, 'edit.json');
        const edit = edits[0];
        if (edit) {
            this.captionsUri = edit.parent.resolve('captions.json');
            this.editUri = edit;
            return;
        }

        this.captionsUri = root.resolve('captions.json');
        this.editUri = undefined;
    }

    protected async findNamedFiles(directory: URI, name: string): Promise<URI[]> {
        const found: URI[] = [];
        const visit = async (uri: URI): Promise<void> => {
            let stat: FileStat;
            try {
                stat = await this.fileService.resolve(uri);
            } catch {
                return;
            }
            if (stat.isFile) {
                if (stat.resource.path.base === name) {
                    found.push(stat.resource);
                }
                return;
            }
            const children = [...(stat.children ?? [])]
                .filter(child => !isSkippedSearchDirectory(child.resource.path.base))
                .sort((left, right) => left.resource.toString().localeCompare(right.resource.toString()));
            for (const child of children) {
                await visit(child.resource);
            }
        };
        await visit(directory);
        return found.sort((left, right) => left.toString().localeCompare(right.toString()));
    }

    protected async readText(uri: URI): Promise<string> {
        return (await this.fileService.readFile(uri)).value.toString();
    }

    protected hash(value: string): string {
        let hash = 2166136261;
        for (let index = 0; index < value.length; index++) {
            hash ^= value.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(36);
    }

    protected errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
