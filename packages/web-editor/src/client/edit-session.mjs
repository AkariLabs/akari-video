const RETRY_MS = 3000;

/**
 * 画面側の編集の流れ（自動保存・版の照合・競合）。DOM に触れない。
 *
 * 変更は、始めた時点の版（base）を持ったまま順に送る。base を進めるのは自分の保存が通ったときだけ。
 * ほかの人や AI の変更が間に入れば base は古いまま送られ、サーバーが競合として拒否する。
 */
export class EditSession {
  /** @param {{ client: import('./api-client.mjs').AkariClient, onChange: () => void, onError: (message: string) => void }} options */
  constructor({ client, onChange, onError }) {
    this.client = client;
    this.onChange = onChange;
    this.onError = onError;
    this.project = null;
    /** @type {'saved' | 'pending' | 'saving' | 'offline' | 'conflict'} */
    this.status = 'saved';
    this.pending = [];
    this.inFlight = null;
    this.timer = null;
    this.remoteRevision = null;
    this.loadSerial = 0;
    this.sameContent = new Map();
  }

  async load() {
    const serial = ++this.loadSerial;
    const project = await this.client.project();
    if (serial !== this.loadSerial) return;
    this.project = project;
    this.onChange();
  }

  /** key が同じ未送信の変更は、最初の base を保って新しい内容へ置き換える（文字の入力中など）。 */
  apply(operations, { key = null, delay = 0 } = {}) {
    const existing = key && this.pending.find(entry => entry.key === key && entry !== this.inFlight);
    if (existing) existing.operations = operations;
    else this.pending.push({ operations, key, base: this.project.revision });
    if (this.status === 'conflict') { this.onChange(); return; }
    if (!this.inFlight) this.status = 'pending';
    this.schedule(delay);
    this.onChange();
  }

  draft(key) { return this.pending.findLast(entry => entry.key === key)?.operations ?? null; }

  schedule(delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, delay);
  }

  async flush() {
    clearTimeout(this.timer);
    if (this.inFlight || this.status === 'conflict' || !this.pending.length) return;
    const entry = this.pending[0];
    this.inFlight = entry;
    this.status = 'saving';
    this.onChange();
    entry.base = this.currentBase(entry.base);
    const sentBase = entry.base;
    try {
      const result = await this.client.operate(sentBase, entry.operations);
      this.pending.shift();
      for (const other of this.pending) if (other.base === sentBase) other.base = result.revision;
      this.loadSerial += 1;
      this.project = result.project;
      this.status = this.pending.length ? 'pending' : 'saved';
    } catch (error) {
      if (error.code === 'conflict' && this.currentBase(sentBase) !== sentBase) {
        this.status = 'pending';
      } else if (error.code === 'conflict') {
        this.status = 'conflict';
      } else if (error.status === undefined) {
        this.status = 'offline';
        this.schedule(RETRY_MS);
      } else {
        this.pending.shift();
        this.status = this.pending.length ? 'pending' : 'saved';
        this.onError(error.message);
      }
    }
    this.inFlight = null;
    if (this.status === 'conflict' || (this.remoteRevision && this.remoteRevision !== this.project.revision)) {
      await this.load().catch(() => {});
    }
    this.onChange();
    if (this.status === 'pending') this.schedule(0);
  }

  /** 中身の同じ版（書き出しの登録だけの変更）は、前提の版をそのまま進めてよい。 */
  noticeSameContent(previousRevision, revision) { this.sameContent.set(previousRevision, revision); }

  currentBase(revision) {
    let current = revision;
    while (this.sameContent.has(current)) current = this.sameContent.get(current);
    return current;
  }

  /** ほかから届いた版の知らせ。自分の保存の途中なら、終わってから比べる。 */
  async noticeRemote(revision) {
    this.remoteRevision = revision;
    if (!this.inFlight && this.project?.revision !== revision) await this.load();
  }

  async resolveConflict(choice) {
    if (this.status !== 'conflict') return;
    await this.load();
    if (choice === 'reapply') for (const entry of this.pending) entry.base = this.project.revision;
    else this.pending = [];
    this.status = this.pending.length ? 'pending' : 'saved';
    this.onChange();
    if (this.pending.length) await this.flush();
  }
}
