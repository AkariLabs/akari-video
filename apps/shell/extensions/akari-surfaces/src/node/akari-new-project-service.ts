import { t } from '@akari-video/i18n';
import { inject, injectable } from '@theia/core/shared/inversify';
import { promises as fs } from 'fs';
import { dirname, resolve, join, basename, extname, isAbsolute, relative, win32 } from 'path';
import { homedir } from 'os';
import { pathToFileURL } from 'url';
import URI from '@theia/core/lib/common/uri';
import { detectInjectionSuspect } from 'akari-project/lib/common/external-text';
import { normalizeAkariUrl } from 'akari-video/src/service-urls.cjs';
import { AkariLabHandoffResult, AkariLibraryStatus, AkariNewProjectService, AkariPlaybook, AkariPlaybookListEntry, AkariToolId, AkariToolInstallProgress, AkariToolInstallResult } from '../common/akari-new-project-protocol';
import { LAB_HANDOFF_CODE_PATTERN, LAB_HANDOFF_MAX_BODY_BYTES, parseAndValidateHandoffEnvelope } from '../common/lab-handoff-link';
import { LibraryStorageItem, summarizeLibraryStorage } from '../common/library-storage';
import { selectLabCleanupTargets } from './library-cleanup';
import { LibraryMigrationContribution } from './library-migration-contribution';
import { measureLibraryBytes } from './library-measure';
import { detectTools } from './tool-detection';
import { installTool } from './tool-install';

/** `packages/project-scaffold/src/index.mjs` が export する部分のうち、このサービスが使う範囲だけの型。 */
interface ProjectScaffoldModule {
    createProject(
        destinationDir: string,
        templateDir: string,
        options?: { skillsSourceDir?: string; schemasSourceDir?: string }
    ): Promise<unknown>;
    applyPlaybook?(options: { projectDir: string; playbookDir: string }): Promise<unknown>;
    listPlaybooks(options: { akariHome: string; channelDir?: string }): Promise<Array<{
        dir: string; source: 'channel' | 'local' | 'lab' }>>;
}

/**
 * `packages/creator-root/src/index.mjs` が export する部分のうち、adopt メソッド
 * （U5・task 2026-08-03-home-v5-terms）と ensure メソッド（無 root 対応・
 * task 2026-08-04-home-no-root-flow）が使う範囲だけの型。
 */
interface CreatorRootModule {
    resolveCreatorRoot(options?: { cwd?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): Promise<{ rootDir: string } | null>;
    resolveAssetLibraryRoots(env?: NodeJS.ProcessEnv): { write: string; read: string[] };
    readLibraryLocation(env?: NodeJS.ProcessEnv): { root: string; state: string; previousRoot?: string } | null;
    writeLibraryLocation(value: { root: string; state: string; previousRoot?: string }, env?: NodeJS.ProcessEnv): Promise<void>;
    cloudSyncKind(root: string): string | null;
    migrateAssetLibrary(options?: { env?: NodeJS.ProcessEnv; dryRun?: boolean; allowCloud?: boolean; onProgress?: (value: { bytes: number; totalBytes: number }) => void }): Promise<{
        state: string | null; root: string | null; moved: number; bytes: number; totalBytes: number;
        skipped: string[]; failures: Array<{ path: string; message: string }>; cloud: string | null; busy?: boolean; skippedReason?: string;
    }>;
    changeAssetLibraryLocation(root: string, options?: { env?: NodeJS.ProcessEnv; onProgress?: (value: { bytes: number; totalBytes: number }) => void }): Promise<{
        state: string | null; moved: number; bytes: number; failures: Array<{ path: string; message: string }>;
        skipped?: string[]; busy?: boolean; skippedReason?: string;
    }>;
    adoptProject(
        rootDir: string,
        projectDir: string,
        options?: { channel?: string }
    ): Promise<{ destinationDir: string; channel: string; moveMethod: string }>;
    defaultRootPath(env?: NodeJS.ProcessEnv, options?: { platform?: NodeJS.Platform }): string;
    createCreatorRoot(
        targetDir: string,
        options?: { channelName?: string }
    ): Promise<{ rootDir: string; manifest: unknown; created: boolean }>;
    updateMachinePointer(
        rootDir: string,
        env?: NodeJS.ProcessEnv,
        options?: { platform?: NodeJS.Platform }
    ): Promise<{ lastRoot: string; updatedAt: string }>;
}

/**
 * `packages/project-scaffold` / `packages/creator-root` はどちらも pure ESM（`.mjs`）。
 * この拡張の tsconfig は `module: commonjs` のため、素の `import()` はコンパイル時に
 * `Promise.resolve(x).then(s => require(s))` へ変換されてしまい（実測で確認済み）、
 * `require()` は `.mjs` を読めず `MODULE_NOT_FOUND` になる。`Function` 経由で
 * 呼び出しを文字列として構築すると TypeScript の静的変換の対象から外れ、実行時は
 * Node 本体がネイティブにサポートする動的 `import()`（CJS コンテキストからでも可）が
 * そのまま働く — Node/TypeScript の CJS↔ESM 相互運用でよく使われる回避策。
 * 呼び出し側で型引数を指定して使う（`importEsm<ProjectScaffoldModule>(...)` 等）。
 */
const importEsm = new Function('specifier', 'return import(specifier)') as <T>(specifier: string) => Promise<T>;

const UPWARD_SEARCH_MAX_DEPTH = 12;
const PLAYBOOK_CATEGORIES = new Set(['film', 'short-drama', 'mv', 'explainer', 'product', 'vlog', 'cm', 'education', 'clip', 'logo']);
const PREVIEW_MAX_BYTES = 1024 * 1024;
const PREVIEW_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const STORE_CREDENTIALS_FILE = 'store-credentials.json';
const LAB_HANDOFF_DIRNAME = 'lab-handoff';
const LAB_HANDOFF_TIMEOUT_MS = 15_000;
const LAB_HANDOFF_RETENTION_MS = 24 * 60 * 60 * 1000;

interface PlaybookValidatorModule {
    validatePlaybookFiles(
        jsonPath: string,
        markdownPath?: string
    ): Promise<{ ok: boolean; errors: string[]; warnings: string[] }>;
}

/**
 * Enumerate playbook validator candidates strictly inside the application's own installation
 * (dev checkout `packages/schemas/`, packaged `<app.asar>/lib/schemas/`, and packaged/dev
 * `.../akari-launcher/vendor/packages/schemas/`), never consulting `process.cwd()` or generic
 * `schemas/` directories outside the application boundary.
 */
export function playbookValidatorCandidates(moduleDir: string, resourcesPath?: string): string[] {
    const candidates: string[] = [];
    const add = (candidate: string): void => {
        const resolved = resolve(candidate);
        if (!candidates.includes(resolved)) {
            candidates.push(resolved);
        }
    };

    if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
        add(join(resourcesPath, 'packages', 'akari-launcher', 'vendor', 'packages', 'schemas', 'validate-playbook.mjs'));
        add(join(resourcesPath, 'app.asar', 'lib', 'schemas', 'validate-playbook.mjs'));
    }

    let current = resolve(moduleDir);
    for (;;) {
        const name = basename(current);
        if (name === 'app.asar' || name === 'app.asar.unpacked') {
            const asarDir = name === 'app.asar.unpacked'
                ? join(dirname(current), 'app.asar')
                : current;
            add(join(dirname(asarDir), 'packages', 'akari-launcher', 'vendor', 'packages', 'schemas', 'validate-playbook.mjs'));
            add(join(asarDir, 'lib', 'schemas', 'validate-playbook.mjs'));
            break;
        }
        const parent = dirname(current);
        if (name === 'shell' && basename(parent) === 'apps') {
            const repoRoot = dirname(parent);
            if (repoRoot !== parent) {
                add(join(repoRoot, 'packages', 'schemas', 'validate-playbook.mjs'));
                add(join(repoRoot, 'packages', 'akari-launcher', 'vendor', 'packages', 'schemas', 'validate-playbook.mjs'));
            }
            add(join(current, 'lib', 'schemas', 'validate-playbook.mjs'));
            break;
        }
        if (parent === current) {
            break;
        }
        current = parent;
    }

    return candidates;
}

function buildHandoffEndpoint(storeUrl: string, code: string): string | undefined {
    let parsed: URL;
    try {
        parsed = new URL(storeUrl);
    } catch {
        return undefined;
    }
    const allowedHttps = parsed.protocol === 'https:';
    const allowedLoopbackHttp = parsed.protocol === 'http:'
        && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!allowedHttps && !allowedLoopbackHttp) {
        return undefined;
    }
    return `${storeUrl.replace(/\/+$/, '')}/v1/handoff/${encodeURIComponent(code)}`;
}

async function readResponseTextWithLimit(
    response: Response,
    maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; status: 'too-large' | 'network' }> {
    const contentLengthHeader = response.headers?.get?.('content-length');
    if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
            await response.body?.cancel?.().catch(() => undefined);
            return { ok: false, status: 'too-large' };
        }
    }
    if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) {
                    break;
                }
                const chunk = Buffer.isBuffer(value)
                    ? value
                    : value instanceof Uint8Array
                        ? Buffer.from(value.buffer, value.byteOffset, value.byteLength)
                        : Buffer.from(String(value), 'utf8');
                total += chunk.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    return { ok: false, status: 'too-large' };
                }
                chunks.push(chunk);
            }
            return { ok: true, text: Buffer.concat(chunks, total).toString('utf8') };
        } catch {
            await reader.cancel().catch(() => undefined);
            return { ok: false, status: 'network' };
        }
    }
    try {
        if (typeof response.arrayBuffer === 'function') {
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength > maxBytes) {
                return { ok: false, status: 'too-large' };
            }
            return { ok: true, text: Buffer.from(buffer).toString('utf8') };
        }
        if (typeof response.text === 'function') {
            const text = await response.text();
            if (Buffer.byteLength(text, 'utf8') > maxBytes) {
                return { ok: false, status: 'too-large' };
            }
            return { ok: true, text };
        }
        return { ok: false, status: 'network' };
    } catch {
        return { ok: false, status: 'network' };
    }
}

function hasSuspectInstruction(markdown: string): boolean {
    if (detectInjectionSuspect(markdown)) {
        return true;
    }
    for (let offset = 2500; offset < markdown.length; offset += 2500) {
        if (detectInjectionSuspect(markdown.slice(offset))) {
            return true;
        }
    }
    return false;
}

/** Resolve only small images inside the playbook directory, including after symlinks. */
async function playbookPreviewData(dir: string, preview: AkariPlaybook['preview']): Promise<{ coverUri?: string; frameUris?: string[] }> {
    const root = await fs.realpath(dir);
    const cache = new Map<string, string>();
    const read = async (name: unknown): Promise<string | undefined> => {
        if (typeof name !== 'string' || !name || isAbsolute(name) || win32.isAbsolute(name)
            || name.split(/[\\/]/).includes('..') || name.includes('\\')) return undefined;
        const mime = PREVIEW_MIME[extname(name).toLowerCase()];
        if (!mime) return undefined;
        const candidate = resolve(root, name);
        const real = await fs.realpath(candidate).catch(() => undefined);
        if (!real || relative(root, real).startsWith('..') || isAbsolute(relative(root, real))) return undefined;
        if (cache.has(real)) return cache.get(real);
        if (cache.size >= 5) return undefined;
        const stat = await fs.stat(real).catch(() => undefined);
        if (!stat?.isFile() || stat.size > PREVIEW_MAX_BYTES) return undefined;
        const data = await fs.readFile(real);
        if (data.byteLength > PREVIEW_MAX_BYTES) return undefined;
        const uri = `data:${mime};base64,${data.toString('base64')}`;
        cache.set(real, uri);
        return uri;
    };
    const coverUri = await read(preview?.cover ?? 'preview/cover.png');
    const frameUris: string[] = [];
    for (const frame of Array.isArray(preview?.frames) ? preview.frames : []) {
        const uri = await read(frame);
        if (uri && !frameUris.includes(uri)) frameUris.push(uri);
    }
    const firstCover = coverUri ?? frameUris[0];
    return { ...(firstCover ? { coverUri: firstCover } : {}), ...(frameUris.length ? { frameUris } : {}) };
}

/** browser/home/home-model.ts の validateChannelName と同じパス安全規則。 */
function safeChannelPathName(input: string | undefined): string | undefined {
    const name = input?.trim();
    if (!name || name === '.' || name.includes('..') || name.length > 64
        || /[/\\<>:"|?*]/.test(name) || [...name].some(char => char.charCodeAt(0) < 32)) return undefined;
    return name;
}

async function isInstalledPlaybookLink(dir: string, installedPath: string | undefined): Promise<boolean> {
    if (!installedPath) return false;
    try {
        const [actual, expected] = await Promise.all([fs.realpath(dir), fs.realpath(installedPath)]);
        return actual === expected;
    } catch {
        return false;
    }
}

function isPlaybook(value: unknown): value is AkariPlaybook {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Partial<AkariPlaybook>;
    return record.version === 0 && record.kind === 'akari-playbook'
        && typeof record.id === 'string' && typeof record.name === 'string'
        && typeof record.playbookVersion === 'number' && [1, 2, 3].includes(record.depth)
        && typeof record.category === 'string' && PLAYBOOK_CATEGORIES.has(record.category)
        && Array.isArray(record.steps) && record.steps.every(step => step && typeof step.id === 'string'
            && typeof step.title === 'string' && typeof step.what === 'string')
        && !!record.settings && typeof record.settings === 'object' && !Array.isArray(record.settings)
        && (!record.placeholders || Array.isArray(record.placeholders) && record.placeholders.every(slot =>
            slot && typeof slot.id === 'string' && typeof slot.role === 'string' && typeof slot.kind === 'string'))
        && (!record.parts || Array.isArray(record.parts) && record.parts.every(part =>
            part && typeof part.kind === 'string' && typeof part.id === 'string' && typeof part.source === 'string'))
        && (!record.requires || typeof record.requires === 'object' && (!record.requires.tools || Array.isArray(record.requires.tools)))
        && typeof record.license === 'string' && !!record.provenance && typeof record.provenance === 'object';
}

/**
 * F5 バックエンド実装（task 2026-08-03-shell-quickwins-feedback、専用パスにした
 * 経緯は common/akari-new-project-protocol.ts 参照）。
 *
 * ロジックは持たず `packages/project-scaffold` の `createProject()` を呼ぶだけ
 * （`packages/akari-launcher/src/new-command.mjs` と同じ呼び方）。
 *
 * テンプレ/スキル/スキーマ/project-scaffold 自体の場所は、`__dirname`（このファイルの
 * 実行時の場所）と `process.cwd()` の両方を起点に**上方探索**で見つける
 * （固定の相対パス候補だと dev 実行と `theia build --mode production` の webpack
 * バンドル実行で `__dirname`/`cwd` の深さが変わり実測で破綻したため — 実機検証で
 * dev 実行は解決できたが production ビルドの Electron 直起動では
 * `MODULE_NOT_FOUND` 相当で失敗した。`akari-project` 拡張の
 * `akari-project-service.ts` が使う固定候補リスト方式は踏襲していない）。
 */
@injectable()
export class AkariNewProjectServiceImpl implements AkariNewProjectService {
    @inject(LibraryMigrationContribution)
    protected readonly migration!: LibraryMigrationContribution;

    protected fetchImpl: typeof fetch = fetch;
    protected now: () => number = () => Date.now();
    protected akariHome?: string;
    protected validatorModuleDir: string = __dirname;
    protected validatorResourcesPath: string | undefined = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;

    protected resolveAkariHome(): string {
        return this.akariHome || process.env.AKARI_HOME || join(homedir(), '.akari');
    }

    async takeLibraryMigrationNotice(): Promise<string | undefined> {
        return this.migration.takeNotice();
    }
    protected libraryMoving = false;
    protected libraryProgress: { bytes: number; totalBytes: number } | undefined;
    async isLibraryMoving(): Promise<boolean> { return this.libraryMoving; }
    async libraryMoveProgress(): Promise<{ bytes: number; totalBytes: number } | undefined> { return this.libraryProgress; }

    protected async localLibraryItems(): Promise<LibraryStorageItem[]> {
        const modulePath = await this.findUpwardFile('packages/asset-resolver/src/state.mjs');
        if (!modulePath) throw new Error(t('surfaces.projects.localLibraryItemsListAssetsRead.message'));
        const resolver = await importEsm<{ composeState(options: { env: NodeJS.ProcessEnv; fetchImpl: () => Promise<never> }): Promise<{ items: LibraryStorageItem[] }> }>(pathToFileURL(modulePath).toString());
        const state = await resolver.composeState({ env: process.env, fetchImpl: async () => { throw new Error('offline'); } });
        return state.items;
    }

    async libraryStatus(): Promise<AkariLibraryStatus> {
        const creator = await this.loadCreatorRootModule();
        const roots = creator.resolveAssetLibraryRoots(process.env);
        const location = creator.readLibraryLocation(process.env);
        const preview = await creator.migrateAssetLibrary({ env: process.env, dryRun: true });
        const legacy = location?.previousRoot ?? roots.read[roots.read.length - 1];
        let count = 0;
        for (const category of await fs.readdir(legacy, { withFileTypes: true }).catch(() => [])) {
            if (!category.isDirectory()) continue;
            for (const entry of await fs.readdir(join(legacy, category.name), { withFileTypes: true }).catch(() => [])) {
                if (entry.isDirectory() && await fs.stat(join(legacy, category.name, entry.name, 'meta.json')).then(() => true, () => false)) count++;
            }
        }
        return {
            root: location?.state === 'declined' ? roots.write : location?.root ?? preview.root ?? roots.write,
            cloud: preview.cloud ?? creator.cloudSyncKind(location?.root ?? preview.root ?? roots.write),
            state: location?.state ?? preview.state,
            previous: { count, bytes: location?.state === 'declined' ? await measureLibraryBytes(legacy) : preview.totalBytes },
            moving: this.libraryMoving,
            usage: summarizeLibraryStorage(await this.localLibraryItems())
        };
    }

    async moveLibrary(root?: string): Promise<{ state: string | null; moved: number; bytes: number; failures: Array<{ path: string; message: string }> }> {
        if (this.libraryMoving) throw new Error(t('surfaces.projects.moveLibraryMovingAssetsWaitMoveFinish.message'));
        this.libraryMoving = true;
        this.libraryProgress = { bytes: 0, totalBytes: 0 };
        try {
            const creator = await this.loadCreatorRootModule();
            const onProgress = (value: { bytes: number; totalBytes: number }): void => { this.libraryProgress = value; };
            const result = root
                ? await creator.changeAssetLibraryLocation(root, { env: process.env, onProgress })
                : await creator.migrateAssetLibrary({ env: process.env, allowCloud: true, onProgress });
            if (result.busy || result.skippedReason || result.failures.length || result.skipped?.length
                || (result.state !== 'done' && !(root && result.state === 'pending'))) {
                throw new Error(t('surfaces.projects.moveLibraryMoveAllAssetsCheckDestinationTryAgain.message'));
            }
            return result;
        } finally { this.libraryMoving = false; this.libraryProgress = undefined; }
    }

    async declineLibraryMove(): Promise<void> {
        const creator = await this.loadCreatorRootModule();
        const status = await this.libraryStatus();
        const location = creator.readLibraryLocation(process.env);
        await creator.writeLibraryLocation({ root: status.root, state: 'declined', previousRoot: location?.previousRoot }, process.env);
    }

    async labCleanupTargets(directories: string[]): Promise<string[]> {
        if (this.libraryMoving) throw new Error(t('surfaces.projects.labCleanupTargetsMovingAssetsWaitMoveFinish.message'));
        const creator = await this.loadCreatorRootModule();
        const roots = await Promise.all(creator.resolveAssetLibraryRoots(process.env).read.map(root => fs.realpath(root).catch(() => resolve(root))));
        const candidates = [];
        for (const item of await this.localLibraryItems()) {
            if (!item.libraryDir || !directories.includes(item.libraryDir)) continue;
            const actualDir = await fs.realpath(item.libraryDir).catch(() => undefined);
            if (!actualDir || !(await fs.stat(actualDir).catch(() => undefined))?.isDirectory()) continue;
            candidates.push({ sourceKind: item.sourceKind, libraryDir: item.libraryDir, actualDir });
        }
        return selectLabCleanupTargets(candidates, roots, directories);
    }

    async createProject(destinationUri: string, title?: string): Promise<void> {
        const destination = new URI(destinationUri).path.fsPath();
        const scaffold = await this.loadScaffoldModule();
        const templateDir = await this.resolveTemplateDir();
        const skillsSourceDir = await this.resolveSkillsDir();
        const schemasSourceDir = skillsSourceDir ? await this.resolveSchemasDir() : undefined;
        await scaffold.createProject(
            destination,
            templateDir,
            skillsSourceDir ? { skillsSourceDir, schemasSourceDir } : {}
        );
        if (title?.trim()) {
            const intakePath = join(destination, '.akari', 'intake.json');
            const intake = JSON.parse(await fs.readFile(intakePath, 'utf8'));
            // Preserve the popup's existing draft target when moving the title write to this service.
            intake.target.keep_length = true;
            intake.title = title.trim();
            await fs.writeFile(intakePath, `${JSON.stringify(intake, null, 2)}\n`);
        }
    }

    async listPlaybooks(channel?: string): Promise<AkariPlaybookListEntry[]> {
        const scaffold = await this.loadScaffoldModule().catch(() => undefined);
        if (!scaffold?.listPlaybooks) return this.listPlaybooksLegacy(channel);
        const home = process.env.AKARI_HOME || join(homedir(), '.akari');
        const channelName = safeChannelPathName(channel);
        const creator = channelName ? await this.loadCreatorRootModule() : undefined;
        const root = creator ? await creator.resolveCreatorRoot({ env: process.env }) : undefined;
        const channelDir = root && channelName ? join(root.rootDir, 'channels', channelName, 'playbooks') : undefined;
        const entries = await scaffold.listPlaybooks({ akariHome: home, channelDir });
        const result: AkariPlaybookListEntry[] = [];
        for (const entry of entries) {
            try {
                const value: unknown = JSON.parse(await fs.readFile(join(entry.dir, 'playbook.json'), 'utf8'));
                if (!isPlaybook(value)) continue;
                result.push({ dir: entry.dir, source: entry.source, playbook: value,
                    ...await playbookPreviewData(entry.dir, value.preview) });
            } catch { /* tolerant reader */ }
        }
        return result;
    }

    /* Legacy shelf resolver retained below for older callers; listPlaybooks above is authoritative. */
    private async listPlaybooksLegacy(channel?: string): Promise<AkariPlaybookListEntry[]> {
        const home = process.env.AKARI_HOME || join(homedir(), '.akari');
        const installed = new Map<string, string>();
        try {
            const ledger = JSON.parse(await fs.readFile(join(home, 'kits', 'installed.json'), 'utf8'));
            if (ledger?.schema === 'akari-installed-kits/v0' && Array.isArray(ledger.kits)) {
                for (const kit of ledger.kits) {
                    if (typeof kit?.kitDir !== 'string' || !Array.isArray(kit.playbooks)) continue;
                    for (const id of kit.playbooks) {
                        if (typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(id)) installed.set(id, resolve(kit.kitDir, 'playbooks', id));
                    }
                }
            }
        } catch { /* A missing or invalid ledger leaves local playbooks available. */ }
        const dirs: Array<{ path: string; source: 'channel' | 'local' }> = [];
        const channelName = safeChannelPathName(channel);
        if (channelName) {
            const creator = await this.loadCreatorRootModule();
            const root = await creator.resolveCreatorRoot({ env: process.env });
            if (root) dirs.push({ path: join(root.rootDir, 'channels', channelName, 'playbooks'), source: 'channel' });
        }
        dirs.push({ path: join(home, 'playbooks'), source: 'local' });
        const result: AkariPlaybookListEntry[] = [];
        for (const location of dirs) {
            for (const child of await fs.readdir(location.path, { withFileTypes: true }).catch(() => [])) {
                if ((!child.isDirectory() && !child.isSymbolicLink()) || !/^[a-z0-9][a-z0-9-]*$/.test(child.name)) continue;
                const dir = join(location.path, child.name);
                try {
                    const stat = await fs.stat(dir);
                    if (!stat.isDirectory()) continue;
                    const value: unknown = JSON.parse(await fs.readFile(join(dir, 'playbook.json'), 'utf8'));
                    if (!isPlaybook(value) || value.id !== basename(dir)) continue;
                    const preview = await playbookPreviewData(dir, value.preview);
                    const source = location.source === 'local' && child.isSymbolicLink()
                        && await isInstalledPlaybookLink(dir, installed.get(child.name)) ? 'lab' : location.source;
                    result.push({ dir, source, playbook: value, ...preview });
                } catch { /* tolerant reader: one broken record does not hide the others */ }
            }
        }
        return result;
    }

    async createProjectFromPlaybook(destinationUri: string, playbookDir: string, title?: string): Promise<void> {
        const projectDir = new URI(destinationUri).path.fsPath();
        await this.createProject(destinationUri, title);
        const scaffold = await this.loadScaffoldModule();
        if (typeof scaffold.applyPlaybook === 'function') {
            await scaffold.applyPlaybook({ projectDir, playbookDir });
            return;
        }
        await fs.copyFile(join(playbookDir, 'playbook.md'), join(projectDir, 'planning', 'playbook.md'));
        await fs.copyFile(join(playbookDir, 'playbook.json'), join(projectDir, 'planning', 'playbook.json'));
        const report = join(projectDir, '.akari', 'reports', 'create-project-report.html');
        const html = await fs.readFile(report, 'utf8');
        const note = `<p>${t('surfaces.home.playbookFallbackNote.message')}</p>`;
        await fs.writeFile(report, html.includes('</body>') ? html.replace('</body>', `${note}</body>`) : `${html}\n${note}`);
    }

    async fetchLabHandoff(code: string): Promise<AkariLabHandoffResult> {
        if (typeof code !== 'string' || !LAB_HANDOFF_CODE_PATTERN.test(code)) {
            return { status: 'invalid' };
        }
        const home = this.resolveAkariHome();
        const handoffRoot = join(home, LAB_HANDOFF_DIRNAME);
        await this.cleanupStaleLabHandoffs(handoffRoot);

        const credentials = await this.readStoreCredentials(home);
        if (!credentials) {
            return { status: 'not-connected' };
        }
        const endpoint = buildHandoffEndpoint(credentials.url, code);
        if (!endpoint) {
            return { status: 'network' };
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), LAB_HANDOFF_TIMEOUT_MS);
        let response: Response;
        let bodyResult: { ok: true; text: string } | { ok: false; status: 'too-large' | 'network' };
        try {
            try {
                response = await this.fetchImpl(endpoint, {
                    method: 'GET',
                    headers: {
                        authorization: `Bearer ${credentials.token}`,
                        accept: 'application/json'
                    },
                    redirect: 'error',
                    signal: controller.signal
                });
            } catch {
                return { status: 'network' };
            }
            bodyResult = await readResponseTextWithLimit(response, LAB_HANDOFF_MAX_BODY_BYTES);
        } finally {
            clearTimeout(timer);
        }

        if (response.status !== 200) {
            if ('status' in bodyResult) {
                return { status: 'network' };
            }
            let errorCode: string | undefined;
            try {
                const parsedError: unknown = JSON.parse(bodyResult.text);
                if (parsedError && typeof parsedError === 'object' && 'error' in parsedError
                    && typeof (parsedError as { error?: unknown }).error === 'string') {
                    errorCode = (parsedError as { error: string }).error;
                }
            } catch {
                return { status: 'network' };
            }
            if (response.status === 401 && (errorCode === 'unauthorized' || errorCode === 'token_revoked')) {
                return { status: 'reconnect' };
            }
            if (response.status === 404 && errorCode === 'handoff_not_found') {
                return { status: 'not-found' };
            }
            if (response.status === 410) {
                if (errorCode === 'handoff_expired') {
                    return { status: 'expired' };
                }
                if (errorCode === 'handoff_used') {
                    return { status: 'used' };
                }
                return { status: 'network' };
            }
            if (response.status === 429 && errorCode === 'rate_limited') {
                return { status: 'rate-limited' };
            }
            return { status: 'network' };
        }

        if ('status' in bodyResult) {
            return { status: bodyResult.status };
        }

        let parsedBody: unknown;
        try {
            parsedBody = JSON.parse(bodyResult.text);
        } catch {
            return { status: 'network' };
        }

        const prepared = parseAndValidateHandoffEnvelope(parsedBody);
        if ('status' in prepared) {
            return { status: prepared.status };
        }
        if (!isPlaybook(prepared.playbook)) {
            return { status: 'invalid' };
        }

        const validator = await this.loadPlaybookValidator();
        if (!validator) {
            return { status: 'invalid' };
        }

        const playbook = prepared.playbook;
        const playbookMd = prepared.playbookMd;
        const hadHandoffRoot = await this.isDirectory(handoffRoot);
        const tempDir = join(handoffRoot, `.staging-${playbook.id}-${process.pid}-${this.now()}-${Math.random().toString(36).slice(2, 8)}`);
        const finalDir = join(handoffRoot, playbook.id);
        try {
            await fs.mkdir(tempDir, { recursive: true });
            const tempJsonPath = join(tempDir, 'playbook.json');
            const tempMdPath = join(tempDir, 'playbook.md');
            await fs.writeFile(tempJsonPath, `${JSON.stringify(playbook, null, 2)}\n`, 'utf8');
            await fs.writeFile(tempMdPath, playbookMd, 'utf8');

            const checked = await validator.validatePlaybookFiles(tempJsonPath, tempMdPath);
            if (!checked?.ok) {
                throw new Error('invalid-playbook');
            }

            const backupDir = `${tempDir}-prev`;
            let movedExisting = false;
            if (await fs.lstat(finalDir).then(() => true, () => false)) {
                try {
                    await fs.rename(finalDir, backupDir);
                    movedExisting = true;
                } catch {
                    await fs.rm(finalDir, { recursive: true, force: true });
                }
            }
            try {
                await fs.rename(tempDir, finalDir);
            } catch (renameError) {
                if (movedExisting) {
                    await fs.rename(backupDir, finalDir).catch(() => undefined);
                }
                throw renameError;
            }
            if (movedExisting) {
                await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
            }
        } catch {
            await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
            if (!hadHandoffRoot) {
                await fs.rmdir(handoffRoot).catch(() => undefined);
            }
            return { status: 'invalid' };
        }

        const warnings: Array<'suspect'> = hasSuspectInstruction(playbookMd) ? ['suspect'] : [];
        const entry: AkariPlaybookListEntry = {
            dir: finalDir,
            source: 'lab',
            playbook
        };
        return { status: 'ok', entry, warnings };
    }

    protected async readStoreCredentials(home: string): Promise<{ url: string; token: string } | undefined> {
        try {
            const raw = await fs.readFile(join(home, STORE_CREDENTIALS_FILE), 'utf8');
            const parsed = JSON.parse(raw) as { token?: unknown; url?: unknown };
            if (typeof parsed?.token !== 'string' || !parsed.token || typeof parsed?.url !== 'string' || !parsed.url) {
                return undefined;
            }
            return { token: parsed.token, url: normalizeAkariUrl(parsed.url) };
        } catch {
            return undefined;
        }
    }

    protected async cleanupStaleLabHandoffs(handoffRoot: string): Promise<void> {
        const cutoff = this.now() - LAB_HANDOFF_RETENTION_MS;
        const entries = await fs.readdir(handoffRoot, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            if (!entry.isDirectory() && !entry.isSymbolicLink()) {
                continue;
            }
            const candidate = join(handoffRoot, entry.name);
            try {
                const stat = await fs.lstat(candidate);
                if (stat.mtimeMs < cutoff) {
                    await fs.rm(candidate, { recursive: true, force: true });
                }
            } catch {
                // Ignore cleanup errors and continue receiving the current handoff.
            }
        }
    }

    protected async loadPlaybookValidator(): Promise<PlaybookValidatorModule | undefined> {
        const candidates = playbookValidatorCandidates(this.validatorModuleDir, this.validatorResourcesPath);
        for (const candidate of candidates) {
            if (!(await this.isFile(candidate)) || !(await this.isFile(join(dirname(candidate), 'playbook.schema.json')))) {
                continue;
            }
            try {
                const validator = await importEsm<PlaybookValidatorModule>(pathToFileURL(candidate).toString());
                if (typeof validator?.validatePlaybookFiles === 'function') {
                    return validator;
                }
            } catch {
                // Try the next candidate location.
            }
        }
        return undefined;
    }

    protected async loadScaffoldModule(): Promise<ProjectScaffoldModule> {
        const candidate = await this.findUpwardFile('packages/project-scaffold/src/index.mjs');
        if (!candidate) {
            throw new Error(t('surfaces.projects.scaffoldModuleProjectScaffoldPackagesProjectScaffoldSrcIndex.description'));
        }
        return importEsm<ProjectScaffoldModule>(pathToFileURL(candidate).toString());
    }

    // --- U5 チャンネルに入れる（task 2026-08-03-home-v5-terms） -----------------

    /**
     * `packages/creator-root` の `adoptProject()` をそのまま呼ぶだけ（ロジックは
     * 複製しない）。成功時は移動先ディレクトリの `file://` URI 文字列を返す。
     * 失敗時は `describeAdoptError` で 1 行の日本語メッセージに変換した `Error` を
     * 投げる（呼び出し側の `MessageService.error` にそのまま渡せる形）。
     */
    async adoptProject(rootUri: string, projectUri: string, channel: string): Promise<string> {
        const rootDir = new URI(rootUri).path.fsPath();
        const projectDir = new URI(projectUri).path.fsPath();
        const creatorRoot = await this.loadCreatorRootModule();
        try {
            const result = await creatorRoot.adoptProject(rootDir, projectDir, { channel });
            return pathToFileURL(result.destinationDir).toString();
        } catch (error) {
            throw new Error(this.describeAdoptError(error));
        }
    }

    protected async loadCreatorRootModule(): Promise<CreatorRootModule> {
        const candidate = await this.findUpwardFile('packages/creator-root/src/index.mjs');
        if (!candidate) {
            throw new Error(t('surfaces.projects.creatorRootModuleCreatorRootPackagesCreatorRootSrcIndex.description'));
        }
        return importEsm<CreatorRootModule>(pathToFileURL(candidate).toString());
    }

    // --- 無 root 対応（task 2026-08-04-home-no-root-flow） ----------------------

    /**
     * 作業場が 1 つも解決できない状態で「チャンネルに入れる」が押されたときの ensure。
     * `packages/creator-root` の `createCreatorRoot(defaultRootPath())` +
     * `updateMachinePointer()` を、`adoptProject` と同じ動的 import の流儀でそのまま
     * 呼ぶだけ（ロジックは複製しない・creator-root は読み取り専用の契約は不変）。
     * 既に有効な作業場が既定パスにあれば `createCreatorRoot` 自体が冪等に no-op で
     * 返す（新規作成の場合と同じ経路で安全に呼べる）。
     * 成功時は作成/解決した作業場ルートの `file://` URI 文字列を返す。
     */
    async ensureCreatorRoot(): Promise<string> {
        const creatorRoot = await this.loadCreatorRootModule();
        try {
            const targetDir = creatorRoot.defaultRootPath();
            const createResult = await creatorRoot.createCreatorRoot(targetDir);
            await creatorRoot.updateMachinePointer(createResult.rootDir);
            return pathToFileURL(createResult.rootDir).toString();
        } catch (error) {
            throw new Error(this.describeEnsureError(error));
        }
    }

    /**
     * 進捗バー（裁定 E1）の単一カレント状態。`installTool` の実行中だけ値を持つ
     * （同時実行は無い前提 — フロントは逐次呼ぶ）。
     */
    protected currentInstallProgress: AkariToolInstallProgress | undefined;

    async checkTools() {
        return detectTools();
    }

    /**
     * 初回セットアップ v2（裁定 A）。1 道具ずつ導入するインストールエンジン
     * （`tool-install.ts`）をそのまま呼ぶだけ。ロジックは複製しない。進捗（裁定 E1）は
     * `onProgress` フックで `currentInstallProgress` を更新し、`getToolInstallProgress()`
     * のポーリングから読めるようにする。実行前後で確実にクリアする（前回の値が次回の
     * 一瞬だけ古い値として見えないように）。
     */
    async installTool(id: AkariToolId): Promise<AkariToolInstallResult> {
        this.currentInstallProgress = undefined;
        try {
            return await installTool(id, {
                onProgress: progress => { this.currentInstallProgress = progress; }
            });
        } finally {
            this.currentInstallProgress = undefined;
        }
    }

    async getToolInstallProgress(): Promise<AkariToolInstallProgress | undefined> {
        return this.currentInstallProgress;
    }

    /**
     * 作業場ステップ v2（裁定 B）。`packages/creator-root` の `defaultRootPath()`
     * を読み取り専用で呼ぶだけ（作成はしない）。動的 import の流儀は
     * `loadCreatorRootModule()` と同じ。
     */
    async defaultCreatorRootPath(): Promise<string> {
        const creatorRoot = await this.loadCreatorRootModule();
        return creatorRoot.defaultRootPath();
    }

    /**
     * `CreatorRootError.code` を 1 行の日本語メッセージへ変換する（`describeAdoptError`
     * と同型）。UI から「作業場」の語を追放する裁定（U1）にあわせ、ここでは
     * 「チャンネルの置き場」と呼ぶ。
     */
    protected describeEnsureError(error: unknown): string {
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : undefined;
        switch (code) {
            case 'ROOT_MANIFEST_INVALID_JSON':
            case 'ROOT_MANIFEST_UNKNOWN_SCHEMA':
                return t('surfaces.projects.channelFolderInvalid.error');
            case 'EACCES':
            case 'EPERM':
                return t('surfaces.projects.describeEnsureErrorPermissionDeniedCreatingChannelFolder.message');
            default:
                return error instanceof Error
                    ? t('surfaces.projects.channelFolderCreateFailedWithDetail.error', { error: error.message })
                    : t('surfaces.projects.channelFolderCreateFailed.error');
        }
    }

    /**
     * `packages/creator-root` の `CreatorRootError.code`（判別可能なエラーコード）を
     * 1 行の日本語メッセージへ変換する。未知のコード・素の fs エラー（`EBUSY` 等）は
     * フォールバック文言に倒す（契約: adoptProject は失敗時に元の場所を残すので、
     * ここでは「何が起きたか」だけを 1 行で伝えれば足りる）。
     */
    protected describeAdoptError(error: unknown): string {
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? String((error as { code?: unknown }).code)
            : undefined;
        switch (code) {
            case 'ADOPT_DESTINATION_EXISTS':
                return t('surfaces.projects.describeAdoptErrorProjectSameNameAlreadyExistsChannel.message');
            case 'ADOPT_NOT_A_PROJECT':
                return t('surfaces.projects.describeAdoptErrorRecognizedAkariVideoProject.message');
            case 'ADOPT_COPY_VERIFY_FAILED':
                return t('surfaces.projects.describeAdoptErrorCopyValidationFailedLeavingOriginalLocationIntact.message');
            case 'ROOT_MANIFEST_NOT_FOUND':
            case 'ROOT_MANIFEST_INVALID_JSON':
            case 'ROOT_MANIFEST_UNKNOWN_SCHEMA':
                return t('surfaces.projects.describeAdoptErrorReadWorkspaceInformation.message');
            case 'EBUSY':
            case 'EPERM':
                return t('surfaces.projects.describeAdoptErrorFileMovedBecause.message');
            default:
                return error instanceof Error
                    ? t('surfaces.projects.channelMoveFailedWithDetail.error', { error: error.message })
                    : t('surfaces.projects.channelMoveFailed.error');
        }
    }

    protected async resolveTemplateDir(): Promise<string> {
        const candidate = await this.findUpwardDirectory('templates/project-default');
        if (!candidate) {
            throw new Error(t('surfaces.projects.resolveTemplateDirProjectTemplateTemplatesProjectDefaultFound.message'));
        }
        return candidate;
    }

    protected async resolveSkillsDir(): Promise<string | undefined> {
        const marker = await this.findUpwardFile('skills/analyze-footage/SKILL.md');
        return marker ? resolve(dirname(marker), '..') : undefined;
    }

    /**
     * スキーマ原本の場所。リポジトリでは `packages/schemas/`、パッケージ済み .app では
     * `prepackage`（copy-native-helpers.mjs）が写した `lib/schemas/` に居る
     * （`packages/` 階層は付かない = 前者のパターンでは当たらない）。両方を試す。
     * 見つからないと `createProject` は analysis.schema.json の同梱だけを黙って
     * 落とす（project-scaffold の installProjectSkills 側の契約）ため、ここが
     * 空振りしても作成自体は成功してしまう — だからこそ後段の検知が難しい。
     */
    protected async resolveSchemasDir(): Promise<string | undefined> {
        const marker = (await this.findUpwardFile('packages/schemas/analysis.schema.json'))
            ?? (await this.findUpwardFile('schemas/analysis.schema.json'));
        return marker ? dirname(marker) : undefined;
    }

    /** `startDir` から親方向へ辿りながら `relativeTarget`（ファイル）を探す。`__dirname` と `process.cwd()` の両方を起点に試す。 */
    protected async findUpwardFile(relativeTarget: string): Promise<string | undefined> {
        return (await this.searchUpward(__dirname, relativeTarget, path => this.isFile(path)))
            ?? (await this.searchUpward(process.cwd(), relativeTarget, path => this.isFile(path)));
    }

    protected async findUpwardDirectory(relativeTarget: string): Promise<string | undefined> {
        return (await this.searchUpward(__dirname, relativeTarget, path => this.isDirectory(path)))
            ?? (await this.searchUpward(process.cwd(), relativeTarget, path => this.isDirectory(path)));
    }

    protected async searchUpward(
        startDir: string,
        relativeTarget: string,
        check: (path: string) => Promise<boolean>
    ): Promise<string | undefined> {
        let dir = startDir;
        for (let depth = 0; depth < UPWARD_SEARCH_MAX_DEPTH; depth++) {
            const candidate = resolve(dir, relativeTarget);
            if (await check(candidate)) {
                return candidate;
            }
            const parent = dirname(dir);
            if (parent === dir) {
                return undefined;
            }
            dir = parent;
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
}
