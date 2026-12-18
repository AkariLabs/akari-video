export declare const DEFAULT_HISTORY_FILES: readonly ["edit.json", "captions.json"];
export declare const DEFAULT_HISTORY_KEEP = 100;
export interface HistoryMeta {
    id: string;
    label: string;
    at: string;
    files: string[];
    sha256: Record<string, string>;
    legacy?: boolean;
    bytes?: number;
}
export interface SnapshotOptions {
    projectDir: string;
    label: string;
    files?: readonly string[];
    keep?: number;
    now?: Date;
}
export interface RestoreOptions {
    files?: readonly string[];
    write?: (files: Record<string, string>) => Promise<void>;
    writeWithSnapshot?: (files: Record<string, string>, label: string) => Promise<HistoryMeta | null>;
}
export interface RestoreResult {
    restored: HistoryMeta;
    snapshot: HistoryMeta | null;
}
export declare function snapshot(options: SnapshotOptions): Promise<HistoryMeta | null>;
/** 確定前に正本を読み取り、保存の成功後に世代を公開できるようにする。 */
export declare function captureSnapshot(options: SnapshotOptions): Promise<(() => Promise<HistoryMeta>) | null>;
export declare function list(projectDir: string): Promise<HistoryMeta[]>;
export declare function renameRetryWarningLogged(error: unknown): boolean;
/** 一時的な共有違反などで rename が拒まれたときだけ再試行する。 */
export declare function renameWithRetry(source: string, destination: string): Promise<void>;
export declare function restore(projectDir: string, id: string, options?: RestoreOptions): Promise<RestoreResult>;
