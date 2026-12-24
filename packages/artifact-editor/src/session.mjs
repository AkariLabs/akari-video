import { apply, emptyEdit } from './operations.mjs';
import { t } from '../../i18n/index.mjs';

const SAVE_DELAY_MS = 700;
const RETRY_MS = 4000;
const LOAD_TIMEOUT_MS = 10000;
const UNDO_LIMIT = 80;
const LOG_LIMIT = 30;
const SAME_EDIT_MS = 1500;
export const SCHEMA = 'akari-artifact-project/1';

/**
 * 1 プロジェクトの編集の流れ（自動保存・版の照合・取り消し）。DOM に触れない。
 *
 * 正本は保存先の projects/<id>.edit（edit.json version 2 そのもの）。
 * まだ保存していない操作は pending に持ち、ほかの端末や AI の変更が先に入っていたら、
 * 上書きせずに最新の上へ当て直す。当てられない操作は捨てて知らせる。
 */
export class Session {
  constructor({ id, name, db, clientId, media, onChange, onNotice }) {
    Object.assign(this, { id, name, db, clientId, media, onChange, onNotice });
    this.base = emptyEdit();
    this.edit = this.base;
    this.rev = 0;
    this.log = [];
    this.pending = [];
    this.undoStack = [];
    this.redoStack = [];
    this.status = db ? 'loading' : 'local';
    this.loaded = !db;
    this.nameDirty = false;
  }

  get ref() { return this.db.doc(`projects/${this.id}`); }

  start() {
    if (!this.db) return;
    this.loadTimer = setTimeout(() => { if (!this.loaded) this.setStatus('offline'); }, LOAD_TIMEOUT_MS);
    this.unsubscribe = this.ref.onSnapshot(snapshot => {
      if (snapshot.metadata?.fromCache) return;
      clearTimeout(this.loadTimer);
      const first = !this.loaded;
      this.loaded = true;
      if (first) this.setStatus('saved');
      if (snapshot.exists) this.receive(snapshot.data(), first);
      if (first && this.pending.length) this.schedule(0);
      this.onChange();
    }, () => { clearTimeout(this.loadTimer); this.loaded = false; this.setStatus('offline'); });
  }

  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.loadTimer);
    this.unsubscribe?.();
  }

  setStatus(status) { this.status = status; this.onChange(); }

  receive(data, first = false) {
    if (this.settle(data)) return;
    if (!(data.rev > this.rev) || data.edit?.version !== 2 || !Array.isArray(data.edit.tracks)) return;
    const before = this.edit;
    this.base = structuredClone(data.edit);
    this.rev = data.rev;
    this.log = structuredClone(data.log ?? []);
    if (!this.nameDirty) this.name = data.name ?? this.name;
    this.rebase();
    if (first) return;
    this.pushUndo(before);
    const latest = this.log[0];
    this.onNotice(t(latest?.by === 'ai' ? 'artifact-editor.core.notice.aiChanged' : 'artifact-editor.core.notice.otherChanged', { note: latest?.note ?? '' }));
  }

  /**
   * 失敗と返ってきた保存が、実際には届いていた場合の後始末。
   * 送った操作を保存済みにして、同じ操作を 2 度当てないようにする。
   */
  settle(data) {
    const attempt = this.attempt;
    if (!attempt || this.saving === 'set' || data.clientId !== this.clientId || data.rev !== attempt.rev || data.updatedAt !== attempt.at) return false;
    this.attempt = null;
    this.rev = attempt.rev;
    this.base = attempt.edit;
    this.log = attempt.log;
    this.pending = this.pending.filter(entry => !attempt.sending.includes(entry));
    if (this.name === attempt.name) this.nameDirty = false;
    return true;
  }

  rebase() {
    let current = this.base;
    const kept = [];
    for (const entry of this.pending) {
      try {
        // 取り消しは編集全体の差し替えなので、ほかの変更を消さないように当て直さない。
        if (entry.operations.some(operation => operation.type === 'replace')) throw new Error('replace');
        current = apply(current, entry.operations, this.media).edit;
        kept.push(entry);
      } catch { this.onNotice(t('artifact-editor.core.notice.dropped', { note: entry.note })); }
    }
    this.pending = kept;
    this.edit = current;
  }

  pushUndo(edit) {
    this.undoStack.push(edit);
    if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
    this.redoStack = [];
  }

  /** 操作を当てる。key が同じ続けての変更（文字の入力中など）は 1 回の取り消しにまとめる。 */
  commit(operations, { note = '', key = null, by = 'human' } = {}) {
    let result;
    try { result = apply(this.edit, operations, this.media); }
    catch (error) { this.onNotice(error.message, 'error'); return null; }
    const now = Date.now();
    const continuing = key && this.lastKey === key && now - this.lastAt < SAME_EDIT_MS;
    if (!continuing) this.pushUndo(this.edit);
    this.lastKey = key;
    this.lastAt = now;
    this.edit = result.edit;
    const last = this.pending.at(-1);
    if (key && last?.key === key && !last.sending) last.operations = operations;
    else this.pending.push({ operations, note, key, by });
    if (this.db && this.status !== 'offline') this.status = 'pending';
    this.schedule(SAVE_DELAY_MS);
    this.onChange();
    return result;
  }

  step(from, to, note) {
    if (!from.length) return;
    const undo = [...this.undoStack];
    const redo = [...this.redoStack];
    const target = (from === this.undoStack ? undo : redo).pop();
    (to === this.undoStack ? undo : redo).push(this.edit);
    this.commit([{ type: 'replace', edit: target }], { note });
    this.undoStack = undo;
    this.redoStack = redo;
    this.onChange();
  }

  undo() { this.step(this.undoStack, this.redoStack, t('artifact-editor.core.note.undo')); }
  redo() { this.step(this.redoStack, this.undoStack, t('artifact-editor.core.note.redo')); }

  rename(name) {
    this.name = name;
    this.nameDirty = true;
    this.schedule(SAVE_DELAY_MS);
    this.onChange();
  }

  schedule(delay) {
    if (!this.db) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, delay);
  }

  async flush() {
    clearTimeout(this.timer);
    if (!this.db || !this.loaded || this.saving || (!this.pending.length && !this.nameDirty)) return;
    this.saving = true;
    this.setStatus('saving');
    try {
      const snapshot = await this.ref.get();
      if (snapshot.exists) this.receive(snapshot.data());
      if (!this.pending.length && !this.nameDirty) { this.saving = false; this.setStatus('saved'); return; }
      const sending = [...this.pending];
      for (const entry of sending) entry.sending = true;
      const edit = this.edit;
      const name = this.name;
      const at = Date.now();
      const entries = sending.filter(entry => entry.note).map(({ note, by }) => ({ at, by, note })).reverse();
      const log = [...entries, ...this.log].slice(0, LOG_LIMIT);
      const rev = this.rev + 1;
      // 自分の保存の知らせを、ほかからの変更と取り違えないよう、先に版を進める。
      this.rev = rev;
      this.attempt = { rev, at, edit, name, log, sending };
      this.saving = 'set';
      try {
        await this.ref.set({ schema: SCHEMA, name, edit, rev, log, updatedAt: at, updatedBy: sending.at(-1)?.by ?? 'human', clientId: this.clientId });
      } catch (error) {
        this.rev = rev - 1;
        this.saving = true;
        throw error;
      }
      this.attempt = null;
      if (this.rev === rev) { this.base = edit; this.log = log; }
      this.pending = this.pending.filter(entry => !sending.includes(entry));
      if (this.name === name) this.nameDirty = false;
      this.status = this.pending.length || this.nameDirty ? 'pending' : 'saved';
    } catch (error) {
      this.status = 'offline';
      this.schedule(RETRY_MS);
      console.warn('save failed', error);
    }
    this.saving = false;
    this.onChange();
    if (this.status === 'pending') this.schedule(0);
  }
}
