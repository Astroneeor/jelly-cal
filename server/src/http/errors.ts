/** API error envelope: `{ error: { code, message, current? } }` with the status codes of API contract v1. */

export type ErrorCode =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'google_reconnect_required'
  | 'google_not_connected'
  | 'upstream'
  | 'invalid';

export const STATUS: Record<ErrorCode, 400 | 401 | 403 | 404 | 409 | 412 | 429 | 502> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 412,
  rate_limited: 429,
  google_reconnect_required: 409,
  google_not_connected: 409,
  upstream: 502,
  invalid: 400,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly current: object | undefined;
  readonly retryAfterSec: number | undefined;
  constructor(code: ErrorCode, message: string, opts: { current?: object; retryAfterSec?: number } = {}) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.current = opts.current;
    this.retryAfterSec = opts.retryAfterSec;
  }
  get status() { return STATUS[this.code]; }
  toBody() {
    return { error: { code: this.code, message: this.message, ...(this.current ? { current: this.current } : {}) } };
  }
}

export const invalid = (message: string) => new ApiError('invalid', message);
export const notFound = (message = 'Not found.') => new ApiError('not_found', message);
