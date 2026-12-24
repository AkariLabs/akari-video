import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { t } from '../../../i18n/index.mjs';
import { ApiError } from '../errors.mjs';

const EDIT_LINT = fileURLToPath(new URL('../../../edit-lint/bin/edit-lint.mjs', import.meta.url));
const RENDER_CUT = fileURLToPath(new URL('../../../render-cut/bin/render-cut.mjs', import.meta.url));
const TAIL_LIMIT = 4000;

/**
 * 同じマシンの CLI（edit-lint → render-cut）で書き出すレンダーアダプター。
 *
 * @param {{ projectRoot: string, engine?: string, env?: NodeJS.ProcessEnv,
 *   commands?: { lint: string, render: string } }} options commands はテストの差し替え口
 * @returns {import('./contract.mjs').RenderAdapter}
 */
export function createLocalCliRenderer({ projectRoot, engine = 'auto', env = process.env, commands = {} }) {
  const jobs = [];
  const listeners = new Set();
  const children = new Map();
  const cancelled = new Set();
  let serial = 0;

  const emit = job => { for (const listener of listeners) listener({ ...job }); };
  const update = (job, patch) => { Object.assign(job, patch); emit(job); };

  function run(job, script, args, onLine) {
    return new Promise((resolve, reject) => {
      // 書き出しは Electron と ffmpeg を起こす。止めるときに孫まで届くよう、独立したグループにする。
      const child = spawn(process.execPath, [script, ...args], {
        env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32',
      });
      children.set(job.id, child);
      let tail = '';
      const read = stream => {
        let rest = '';
        stream.setEncoding('utf8');
        stream.on('data', chunk => {
          const lines = (rest + chunk).split(/\r?\n/u);
          rest = lines.pop();
          for (const line of lines) if (!onLine?.(line)) tail = `${tail}${line}\n`.slice(-TAIL_LIMIT);
        });
        stream.on('end', () => { if (rest) tail = `${tail}${rest}`.slice(-TAIL_LIMIT); });
      };
      read(child.stdout);
      read(child.stderr);
      child.on('error', reject);
      child.on('close', code => { children.delete(job.id); resolve({ code, tail: tail.trim() }); });
    });
  }

  async function execute(job) {
    const lint = await run(job, commands.lint ?? EDIT_LINT, [projectRoot]);
    if (cancelled.has(job.id)) return;
    if (lint.code !== 0) throw new Error(t('web-editor.render.error.lint', { detail: lint.tail }));
    update(job, { status: 'rendering' });
    const rendered = await run(job, commands.render ?? RENDER_CUT, [projectRoot, '--engine', engine], line => {
      const match = /^PROGRESS frame=(\d+) total=(\d+)/u.exec(line);
      if (match) update(job, { progress: { frame: Number(match[1]), total: Number(match[2]) } });
      return line.startsWith('PROGRESS ');
    });
    if (cancelled.has(job.id)) return;
    if (rendered.code !== 0) throw new Error(t('web-editor.render.error.failed', { detail: rendered.tail }));
    const receipt = JSON.parse(await fs.readFile(path.join(projectRoot, '.akari', 'render.json'), 'utf8'));
    if (`sha256:${receipt.inputs?.['edit.json']?.sha256}` !== job.revision) {
      throw new Error(t('web-editor.render.error.revisionChanged'));
    }
    update(job, {
      status: 'done',
      output: receipt.artifacts?.[0]?.path ?? receipt.plan?.output ?? null,
      contactSheet: receipt.contact_sheet?.path ?? null,
      measured: receipt.verify?.measured ?? null,
    });
  }

  function kill(child) {
    try {
      if (process.platform === 'win32') child.kill();
      else process.kill(-child.pid, 'SIGTERM');
    } catch { /* 既に終わっている。 */ }
  }

  return {
    kind: 'local-cli',
    start({ revision }) {
      if (jobs.some(job => !job.finishedAt)) {
        throw new ApiError(409, 'busy', t('web-editor.render.error.busy'));
      }
      const job = {
        id: `r-${Date.now().toString(36)}-${++serial}`, status: 'checking', revision,
        startedAt: new Date().toISOString(), finishedAt: null, progress: null,
        error: null, output: null, contactSheet: null, measured: null,
      };
      jobs.unshift(job);
      emit(job);
      execute(job)
        .catch(error => Object.assign(job, { status: 'failed', error: error.message }))
        .finally(() => update(job, {
          finishedAt: new Date().toISOString(),
          ...(cancelled.has(job.id) ? { status: 'cancelled', error: null } : {}),
        }));
      return { ...job };
    },
    get(id) {
      const job = jobs.find(candidate => candidate.id === id);
      return job ? { ...job } : null;
    },
    list: () => jobs.map(job => ({ ...job })),
    cancel(id) {
      const job = jobs.find(candidate => candidate.id === id);
      if (!job || job.finishedAt) return false;
      cancelled.add(id);
      const child = children.get(id);
      if (child) kill(child);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      for (const [id, child] of children) { cancelled.add(id); kill(child); }
    },
  };
}
