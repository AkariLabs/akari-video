/** 共通 API のクライアント。画面と Node のスクリプトが同じものを使う。 */
export class AkariApiError extends Error {
  constructor(status, body) {
    super(body?.error ?? `HTTP ${status}`);
    this.name = 'AkariApiError';
    this.status = status;
    this.code = body?.code ?? 'unknown';
    this.revision = body?.revision ?? null;
    this.findings = body?.findings ?? [];
  }
}

export class AkariClient {
  /** @param {{ url?: string, token?: string, actor: { kind: 'human' | 'ai', name: string } }} options */
  constructor({ url = '', token = '', actor }) {
    this.base = `${url.replace(/\/$/u, '')}/akari/v0`;
    this.token = token;
    this.actor = actor;
  }

  async request(path, body) {
    const response = await fetch(`${this.base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new AkariApiError(response.status, result);
    return result;
  }

  project() { return this.request('/project'); }
  changes() { return this.request('/changes'); }
  /** baseRevision が今の版と違えば code: 'conflict' の AkariApiError になり、何も書かれない。 */
  operate(baseRevision, operations) {
    return this.request('/operations', { baseRevision, operations, actor: this.actor });
  }
  render(revision) { return this.request('/renders', { revision, actor: this.actor }); }
  renders() { return this.request('/renders'); }
  renderJob(id) { return this.request(`/renders/${id}`); }
  cancelRender(id) { return this.request(`/renders/${id}/cancel`, {}); }
}
