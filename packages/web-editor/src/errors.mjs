/** 共通 API のエラー。status と code は契約 contract-2026-12-24-web-editor-v0 §4 の表に従う。 */
export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const conflictError = (message, revision) => new ApiError(409, 'conflict', message, { revision });
export const invalidOperation = message => new ApiError(422, 'invalid_operation', message);
export const badRequest = message => new ApiError(400, 'bad_request', message);
