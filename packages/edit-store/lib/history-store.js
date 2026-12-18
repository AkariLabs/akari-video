"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_HISTORY_KEEP = exports.DEFAULT_HISTORY_FILES = void 0;
exports.snapshot = snapshot;
exports.captureSnapshot = captureSnapshot;
exports.list = list;
exports.renameRetryWarningLogged = renameRetryWarningLogged;
exports.renameWithRetry = renameWithRetry;
exports.restore = restore;
const crypto_1 = require("crypto");
const fs_1 = require("fs");
const path_1 = require("path");
exports.DEFAULT_HISTORY_FILES = ['edit.json', 'captions.json'];
exports.DEFAULT_HISTORY_KEEP = 100;
const historyDir = (projectDir) => (0, path_1.join)(projectDir, '.akari', 'history');
function isInsideOrSame(root, target) {
    const rel = (0, path_1.relative)(root, target);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path_1.sep}`) && !(0, path_1.isAbsolute)(rel));
}
/**
 * 履歴の置き場（.akari / .akari/history）の実体がプロジェクト内にあることを確かめる。
 * .akari/history 自体がリンクの場合や、実体がプロジェクト外の場合は履歴として扱わない。
 * プロジェクト自体がリンク配下にある場合は実体どうしで比べるので拒否しない。
 */
async function assertHistoryDirectoryInsideProject(projectDir) {
    let realRoot;
    try {
        realRoot = await fs_1.promises.realpath(projectDir);
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return;
        throw error;
    }
    let current = projectDir;
    for (const segment of ['.akari', 'history']) {
        current = (0, path_1.join)(current, segment);
        let stat;
        try {
            stat = await fs_1.promises.lstat(current);
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return;
            throw error;
        }
        if (stat.isSymbolicLink()) {
            const real = await fs_1.promises.realpath(current);
            if (!isInsideOrSame(realRoot, real)) {
                throw new Error(`History directory resolves outside the project: ${(0, path_1.relative)(projectDir, current)}`);
            }
            if (segment === 'history')
                throw new Error('History directory is a symbolic link');
        }
    }
}
const HISTORY_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[\p{Letter}\p{Number}-]+$/u;
const hash = (content) => (0, crypto_1.createHash)('sha256').update(content).digest('hex');
function safeFiles(files) {
    return [...new Set(files)].filter(file => (0, path_1.basename)(file) === file && file !== '.' && file !== '..');
}
function slug(label) {
    const value = label.normalize('NFKC').toLowerCase()
        .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    return value || 'history';
}
async function exists(path) {
    try {
        await fs_1.promises.access(path);
        return true;
    }
    catch {
        return false;
    }
}
async function reserveId(directory, base) {
    for (let serial = 1;; serial += 1) {
        const id = serial === 1 ? base : `${base}-${serial}`;
        try {
            await fs_1.promises.mkdir((0, path_1.join)(directory, id));
            return id;
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
    }
}
async function prune(directory, keep) {
    const names = await fs_1.promises.readdir(directory, { withFileTypes: true });
    const entries = await Promise.all(names.filter(entry => entry.isDirectory() && HISTORY_ID.test(entry.name))
        .map(entry => readDirectoryEntry(directory, entry.name)));
    const directories = entries.flatMap(entry => entry ? [entry.id] : []).sort();
    for (const name of directories.slice(0, Math.max(0, directories.length - keep))) {
        await fs_1.promises.rm((0, path_1.join)(directory, name), { recursive: true, force: true });
    }
}
async function snapshot(options) {
    const publish = await captureSnapshot(options);
    return publish ? publish() : null;
}
/** 確定前に正本を読み取り、保存の成功後に世代を公開できるようにする。 */
async function captureSnapshot(options) {
    await assertHistoryDirectoryInsideProject(options.projectDir);
    const files = safeFiles(options.files ?? exports.DEFAULT_HISTORY_FILES);
    const contents = new Map();
    for (const file of files) {
        try {
            contents.set(file, await fs_1.promises.readFile((0, path_1.join)(options.projectDir, file)));
        }
        catch (error) {
            if (error.code !== 'ENOENT')
                throw error;
        }
    }
    if (contents.size === 0)
        return null;
    const at = (options.now ?? new Date()).toISOString();
    return async () => {
        await assertHistoryDirectoryInsideProject(options.projectDir);
        const directory = historyDir(options.projectDir);
        await fs_1.promises.mkdir(directory, { recursive: true });
        const stamp = at.replace(/[:.]/g, '-');
        const id = await reserveId(directory, `${stamp}-${slug(options.label)}`);
        const destination = (0, path_1.join)(directory, id);
        const savedFiles = [...contents.keys()];
        const meta = {
            id,
            label: options.label,
            at,
            files: savedFiles,
            sha256: Object.fromEntries([...contents].map(([file, content]) => [file, hash(content)]))
        };
        try {
            await Promise.all([...contents].map(([file, content]) => fs_1.promises.writeFile((0, path_1.join)(destination, file), content)));
            await fs_1.promises.writeFile((0, path_1.join)(destination, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
        }
        catch (error) {
            await fs_1.promises.rm(destination, { recursive: true, force: true });
            throw error;
        }
        await prune(directory, Math.max(1, options.keep ?? exports.DEFAULT_HISTORY_KEEP));
        return meta;
    };
}
async function readDirectoryEntry(directory, id) {
    try {
        if (!HISTORY_ID.test(id))
            return null;
        const metaPath = (0, path_1.join)(directory, id, 'meta.json');
        if (!(await fs_1.promises.lstat(metaPath)).isFile())
            return null;
        const value = JSON.parse(await fs_1.promises.readFile(metaPath, 'utf8'));
        if (value.id !== id || typeof value.label !== 'string' || typeof value.at !== 'string'
            || !id.startsWith(`${value.at.replace(/[:.]/g, '-')}-`) || !Array.isArray(value.files)
            || value.files.length === 0 || !value.files.every(file => typeof file === 'string')
            || safeFiles(value.files).length !== value.files.length)
            return null;
        for (const file of value.files) {
            if (!(await fs_1.promises.lstat((0, path_1.join)(directory, id, file))).isFile())
                return null;
        }
        return {
            id,
            label: value.label,
            at: value.at,
            files: value.files,
            sha256: value.sha256 && typeof value.sha256 === 'object' ? value.sha256 : {}
        };
    }
    catch {
        return null;
    }
}
async function readLegacyEntry(directory, name) {
    try {
        const content = await fs_1.promises.readFile((0, path_1.join)(directory, name));
        const stat = await fs_1.promises.stat((0, path_1.join)(directory, name));
        return {
            id: name,
            label: '旧プレビュー履歴',
            at: stat.mtime.toISOString(),
            files: ['edit.json'],
            sha256: { 'edit.json': hash(content) },
            legacy: true,
            bytes: stat.size
        };
    }
    catch {
        return null;
    }
}
async function list(projectDir) {
    const directory = historyDir(projectDir);
    let entries;
    try {
        await assertHistoryDirectoryInsideProject(projectDir);
        entries = await fs_1.promises.readdir(directory, { withFileTypes: true });
    }
    catch {
        return [];
    }
    const loaded = await Promise.all(entries.map(entry => {
        if (entry.isDirectory())
            return readDirectoryEntry(directory, entry.name);
        if (entry.isFile() && /^edit-[\w.-]+\.json$/.test(entry.name))
            return readLegacyEntry(directory, entry.name);
        return Promise.resolve(null);
    }));
    return loaded.filter((entry) => entry !== null)
        .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320];
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const renameRetryWarnedErrors = new WeakSet();
function renameRetryWarningLogged(error) {
    return error !== null && typeof error === 'object' && renameRetryWarnedErrors.has(error);
}
/** 一時的な共有違反などで rename が拒まれたときだけ再試行する。 */
async function renameWithRetry(source, destination) {
    let retries = 0;
    let waitedMs = 0;
    let failed = false;
    try {
        for (;;) {
            try {
                await fs_1.promises.rename(source, destination);
                return;
            }
            catch (error) {
                if (!RENAME_RETRY_CODES.has(error?.code ?? '')
                    || retries === RENAME_RETRY_DELAYS_MS.length) {
                    failed = true;
                    if (retries > 0 && error !== null && typeof error === 'object') {
                        renameRetryWarnedErrors.add(error);
                    }
                    throw error;
                }
                const delay = RENAME_RETRY_DELAYS_MS[retries++];
                await new Promise(resolve => setTimeout(resolve, delay));
                waitedMs += delay;
            }
        }
    }
    finally {
        if (retries > 0) {
            console.warn(`[edit-store] ${(0, path_1.basename)(destination)} の rename を ${retries} 回再試行しました（待機合計 ${waitedMs} ms、${failed ? '失敗' : '成功'}）。`);
        }
    }
}
async function atomicWrite(filePath, content) {
    const temporary = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    try {
        await fs_1.promises.writeFile(temporary, content);
        await renameWithRetry(temporary, filePath);
    }
    catch (error) {
        await fs_1.promises.rm(temporary, { force: true }).catch(() => undefined);
        throw error;
    }
}
async function restore(projectDir, id, options = {}) {
    if (typeof id !== 'string' || (0, path_1.basename)(id) !== id || id === '.' || id === '..') {
        throw new Error('Invalid history id');
    }
    await assertHistoryDirectoryInsideProject(projectDir);
    const directory = historyDir(projectDir);
    const entryStat = await fs_1.promises.lstat((0, path_1.join)(directory, id)).catch(() => null);
    if (entryStat?.isSymbolicLink())
        throw new Error('History entry not found');
    const legacy = /^edit-[\w.-]+\.json$/.test(id) && await exists((0, path_1.join)(directory, id));
    const entry = legacy ? await readLegacyEntry(directory, id) : await readDirectoryEntry(directory, id);
    if (!entry)
        throw new Error('History entry not found');
    const candidates = {};
    if (legacy) {
        candidates['edit.json'] = await fs_1.promises.readFile((0, path_1.join)(directory, id), 'utf8');
    }
    else {
        for (const file of safeFiles(entry.files)) {
            const content = await fs_1.promises.readFile((0, path_1.join)(directory, id, file));
            if (entry.sha256[file] && hash(content) !== entry.sha256[file]) {
                throw new Error(`History file checksum mismatch: ${file}`);
            }
            candidates[file] = content.toString('utf8');
        }
    }
    if (Object.keys(candidates).length === 0)
        throw new Error('History entry contains no files');
    if (options.writeWithSnapshot) {
        const before = await options.writeWithSnapshot(candidates, `restore-from-${id}`);
        return { restored: entry, snapshot: before };
    }
    const before = await snapshot({
        projectDir,
        label: `restore-from-${id}`,
        files: options.files ?? exports.DEFAULT_HISTORY_FILES
    });
    if (options.write)
        await options.write(candidates);
    else
        await Promise.all(Object.entries(candidates).map(([file, content]) => atomicWrite((0, path_1.join)(projectDir, file), content)));
    return { restored: entry, snapshot: before };
}
