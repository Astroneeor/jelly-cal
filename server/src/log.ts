/**
 * Structured JSON logs, one line each. Callers pass only safe fields (ids, statuses, counts, durations).
 * As a second line of defence any key that looks like it could hold a secret or user content is redacted,
 * and string values that look like tokens are masked.
 */

export type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY = /token|secret|password|authorization|cookie|code|state|verifier|key|summary|title|description|location|notes|body|email|query|search/i;
const TOKENISH = /(ya29\.[\w-]+|1\/\/[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]*|GOCSPX-[\w-]+|0x4AAA[\w-]+)/g;

export type Fields = Record<string, unknown>;

export function scrub(fields: Fields): Fields {
  const out: Fields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SECRET_KEY.test(k) && !SAFE_KEYS.has(k)) { out[k] = '[redacted]'; continue; }
    if (typeof v === 'string') out[k] = v.replace(TOKENISH, '[redacted]');
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) out[k] = v;
    else if (v instanceof Error) out[k] = { name: v.name, message: v.message.replace(TOKENISH, '[redacted]') };
    else out[k] = '[object]';
  }
  return out;
}

/** Keys that match the secret pattern but are known to carry only safe values. */
const SAFE_KEYS = new Set(['code_kind', 'errorCode', 'status_code']);

export interface Logger {
  debug(msg: string, f?: Fields): void;
  info(msg: string, f?: Fields): void;
  warn(msg: string, f?: Fields): void;
  error(msg: string, f?: Fields): void;
}

export function createLogger(level: Level = 'info', write: (line: string) => void = (l) => process.stdout.write(`${l}\n`)): Logger {
  const emit = (lv: Level, msg: string, f?: Fields) => {
    if (ORDER[lv] < ORDER[level]) return;
    write(JSON.stringify({ t: new Date().toISOString(), level: lv, msg, ...(f ? scrub(f) : {}) }));
  };
  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
