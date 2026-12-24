import { execFile } from 'node:child_process';
import { createReadStream, promises as fs, statSync, watch as watchPath } from 'node:fs';
import path from 'node:path';
import { projectFileHash } from '../../../edit-store/lib/write-gate.js';
import { serializeEdit } from '../../../edit-store/lib/canonical.js';
import { resolveFfprobe } from '../../../media-bin/src/index.mjs';
import { resolveProjectRealPath } from '../../../preview-server/src/project-real-path.mjs';
import { t } from '../../../i18n/index.mjs';
import { ApiError, badRequest, conflictError } from '../errors.mjs';

const EDIT_FILE = 'edit.json';
const POLL_MS = 2000;

/**
 * ローカルのフォルダーを正本にするストレージ。
 * 保存は preview-server の PUT /api/edit.json に期待ハッシュつきで渡す。検査・編集履歴・ロック・
 * 中断した保存の回復を、既存の保存処理のまま使うため。
 *
 * @param {{ projectRoot: string, previewOrigin: string, pollMs?: number }} options
 * @returns {import('./contract.mjs').StorageAdapter}
 */
export function createLocalFolderStorage({ projectRoot, previewOrigin, pollMs = POLL_MS }) {
  const root = path.resolve(projectRoot);
  const editPath = path.join(root, EDIT_FILE);
  const durations = new Map();
  const locate = relative => {
    try {
      return resolveProjectRealPath(root, relative);
    } catch (error) {
      throw badRequest(error.message);
    }
  };

  async function readEdit() {
    const bytes = await fs.readFile(editPath);
    return { edit: JSON.parse(bytes.toString('utf8')), revision: projectFileHash(bytes) };
  }

  async function writeEdit({ edit, expectedRevision }) {
    const response = await fetch(`${previewOrigin}/api/edit.json`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-akari-expected-edit-hash': expectedRevision },
      body: JSON.stringify(edit),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      return { revision: body.historyHashes?.[EDIT_FILE] ?? projectFileHash(Buffer.from(serializeEdit(edit))) };
    }
    if (response.status === 409 && body.conflict) {
      throw conflictError(t('web-editor.api.error.conflict'), (await readEdit()).revision);
    }
    if (response.status === 422) {
      const findings = (body.findings ?? []).filter(finding => finding.severity === 'error');
      const detail = findings.map(finding => finding.message).filter(Boolean).join(' / ') || body.error;
      throw new ApiError(422, 'lint_failed', t('web-editor.api.error.lintFailed', { detail }), { findings });
    }
    throw new ApiError(response.status === 409 ? 409 : 502, 'storage_failed',
      t('web-editor.api.error.storageFailed', { detail: body.error ?? `HTTP ${response.status}` }));
  }

  async function readText(relative) {
    try {
      return await fs.readFile(locate(relative), 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function createText(relative, text) {
    const target = locate(relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.writeFile(target, text, { flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST') return { created: false, undo: async () => {} };
      throw error;
    }
    return { created: true, undo: () => fs.rm(target, { force: true }) };
  }

  async function stat(relative) {
    try {
      const info = await fs.stat(locate(relative));
      return info.isFile() ? { size: info.size } : null;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function mediaDuration(reference) {
    if (typeof reference !== 'string' || !reference) return null;
    const file = path.resolve(root, reference);
    let info;
    try { info = await fs.stat(file); } catch { return null; }
    const key = `${file}:${info.size}:${info.mtimeMs}`;
    if (!durations.has(key)) durations.set(key, probeDuration(file));
    return durations.get(key);
  }

  function watch(listener) {
    let timer = null;
    const notify = () => {
      clearTimeout(timer);
      timer = setTimeout(listener, 80);
    };
    let watcher = null;
    try {
      watcher = watchPath(root, (_event, filename) => { if (!filename || String(filename) === EDIT_FILE) notify(); });
      watcher.on('error', () => watcher.close());
    } catch { /* 通知の無いファイルシステムでは、下の定期確認だけで気づく。 */ }
    const signature = () => {
      try {
        const info = statSync(editPath);
        return `${info.size}:${info.mtimeMs}`;
      } catch { return 'missing'; }
    };
    let last = signature();
    const poll = setInterval(() => {
      const next = signature();
      if (next !== last) { last = next; notify(); }
    }, pollMs);
    poll.unref();
    return () => { clearTimeout(timer); clearInterval(poll); watcher?.close(); };
  }

  return {
    kind: 'local-folder',
    readEdit, writeEdit, readText, createText, stat, mediaDuration, watch,
    openRead: (relative, range) => createReadStream(locate(relative), range),
  };
}

function probeDuration(file) {
  return new Promise(resolve => {
    let command;
    try { command = resolveFfprobe(); } catch { resolve(null); return; }
    execFile(command, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000 },
      (error, stdout) => {
        const seconds = Number.parseFloat(stdout);
        resolve(!error && Number.isFinite(seconds) && seconds > 0 ? seconds : null);
      });
  });
}
