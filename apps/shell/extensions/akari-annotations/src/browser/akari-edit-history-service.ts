import { t } from '@akari-video/i18n';
import { MaterialTrialHistory } from '../common/material-trial-history';
import { Emitter, Event } from '@theia/core/lib/common';
import { injectable, postConstruct } from '@theia/core/shared/inversify';
import { isEditableEventTarget } from 'akari-preview/lib/common/review-tool-mode';
import type { PreviewCaptionWrite } from 'akari-preview/lib/common/preview-caption-write';

import { HistoryConflictError } from './caption-snapshot-write';

const HISTORY_LIMIT = 50;

export interface HistoryEntry {
    before?: string;
    after?: string;
    undo: () => Promise<void>;
    redo: () => Promise<void>;
    label: string;
}

export interface HistoryExecution {
    readonly kind: 'undo' | 'redo';
    readonly entry: HistoryEntry;
    readonly error?: unknown;
    readonly skipped?: true;
}

export interface PreviewCaptionHistoryIO {
    read: (captionsUri: string) => Promise<string>;
    write: (change: PreviewCaptionWrite, content: string) => Promise<void>;
}

@injectable()
export class AkariEditHistoryService {

    readonly materialTrial = new MaterialTrialHistory();
    protected trialUndo?: () => Promise<void>;

    setMaterialTrial(entry: HistoryEntry, cancel: () => Promise<void>, replace = false): void {
        if (replace) this.materialTrial.replace(entry);
        else this.materialTrial.set(entry);
        this.trialUndo = cancel;
        this.onDidChangeEmitter.fire();
    }

    async finishMaterialTrial(confirm: boolean): Promise<void> {
        if (confirm) this.materialTrial.confirm(entry => this.push(entry));
        else await this.materialTrial.cancel();
        this.trialUndo = undefined;
        this.onDidChangeEmitter.fire();
    }

    protected past: HistoryEntry[] = [];
    protected future: HistoryEntry[] = [];
    protected executionTail = Promise.resolve();
    protected historyGeneration = 0;
    protected failedExecution?: Pick<HistoryExecution, 'kind' | 'entry'>;

    protected readonly onDidChangeEmitter = new Emitter<void>();
    readonly onDidChange: Event<void> = this.onDidChangeEmitter.event;

    protected readonly onDidExecuteEmitter = new Emitter<HistoryExecution>();
    readonly onDidExecute: Event<HistoryExecution> = this.onDidExecuteEmitter.event;

    protected readonly onDidPushEmitter = new Emitter<HistoryEntry>();
    readonly onDidPush: Event<HistoryEntry> = this.onDidPushEmitter.event;

    @postConstruct()
    protected init(): void {
        window.addEventListener('keydown', this.handleKeydown, true);
    }

    readonly handleKeydown = (event: KeyboardEvent): void => {
        if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') {
            return;
        }
        if (isEditableEventTarget(event.target as HTMLElement | null)
            || isEditableEventTarget(document.activeElement as HTMLElement | null)) {
            return;
        }
        // 履歴は共有サービスが所有するため、特定ウィジェットの attach 状態では制限しない。
        event.preventDefault();
        event.stopPropagation();
        const execution = event.shiftKey ? this.redo() : this.undo();
        void execution.catch(error => {
            console.warn('[akari-annotations] history shortcut is no longer applicable', error);
        });
    };

    push(entry: HistoryEntry): HistoryEntry {
        this.past = [...this.past, entry].slice(-HISTORY_LIMIT);
        this.future = [];
        this.failedExecution = undefined;
        this.onDidChangeEmitter.fire();
        this.onDidPushEmitter.fire(entry);
        return entry;
    }

    /** A stale snapshot rejects through the shared history failure path without overwriting a newer file. */
    pushPreviewCaptionWrite(change: PreviewCaptionWrite, io: PreviewCaptionHistoryIO): HistoryEntry {
        const restore = async (expected: string, content: string): Promise<void> => {
            if (await io.read(change.captionsUri) !== expected) {
                throw new HistoryConflictError(t('annotations.editHistoryService.text.theSubtitleFileHasBeenChangedSince'));
            }
            await io.write(change, content);
        };
        return this.push({
            label: change.label,
            before: change.before,
            after: change.after,
            undo: () => restore(change.after, change.before),
            redo: () => restore(change.before, change.after)
        });
    }

    clear(): void {
        this.historyGeneration++;
        this.past = [];
        this.future = [];
        this.failedExecution = undefined;
        this.onDidChangeEmitter.fire();
    }

    undo(): Promise<void> {
        return this.executeHistory('undo');
    }

    redo(): Promise<void> {
        return this.executeHistory('redo');
    }

    protected executeHistory(kind: HistoryExecution['kind']): Promise<void> {
        const generation = this.historyGeneration;
        const run = this.executionTail.then(async () => {
            if (generation !== this.historyGeneration) return;
            if (this.materialTrial.entry) {
                if (kind === 'redo') return;
                if (this.trialUndo) { await this.trialUndo(); return; }
            }
            const source = kind === 'undo' ? this.past : this.future;
            const entry = source[source.length - 1];
            if (!entry) return;
            const future = this.future;
            try {
                await entry[kind]();
                this.failedExecution = undefined;
                if (kind === 'undo') {
                    const index = this.past.lastIndexOf(entry);
                    if (index >= 0) this.past.splice(index, 1);
                    if (index >= 0 && this.future === future) this.future = [...future, entry].slice(-HISTORY_LIMIT);
                } else if (this.future === future) {
                    future.pop();
                    this.past = [...this.past, entry].slice(-HISTORY_LIMIT);
                }
                this.onDidExecuteEmitter.fire({ kind, entry });
            } catch (error) {
                const current = kind === 'undo' ? this.past : this.future;
                const stillTop = generation === this.historyGeneration && current[current.length - 1] === entry;
                const conflict = error instanceof HistoryConflictError;
                const skipped = conflict && stillTop && this.failedExecution?.kind === kind && this.failedExecution.entry === entry;
                if (skipped) current.pop();
                this.failedExecution = conflict && stillTop && !skipped ? { kind, entry } : undefined;
                this.onDidExecuteEmitter.fire({ kind, entry, error, ...(skipped ? { skipped: true } : {}) });
                throw error;
            } finally {
                this.onDidChangeEmitter.fire();
            }
        });
        this.executionTail = run.catch(() => undefined);
        return run;
    }

    isTop(entry: HistoryEntry): boolean {
        return this.past[this.past.length - 1] === entry;
    }

    get canUndo(): boolean {
        return !!this.materialTrial.entry || this.past.length > 0;
    }

    get canRedo(): boolean {
        return !this.materialTrial.entry && this.future.length > 0;
    }
}
