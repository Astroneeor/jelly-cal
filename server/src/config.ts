/** Server configuration from the environment. Secrets are read once here and never logged. */

export interface Config {
  readonly nodeEnv: string;
  readonly port: number;
  readonly staticDir: string;
  readonly databaseUrl: string;
  /** Expected `iss` of GoTrue access tokens (default `${PUBLIC_ORIGIN}/auth/v1`). */
  readonly jwtIssuer: string;
  /** GoTrue's JWKS (ES256 public keys). Default `${GOTRUE_URL}/.well-known/jwks.json`. */
  readonly jwksUrl: string;
  readonly gotrueUrl: string;
  readonly serviceRoleKey: string | undefined;
  readonly publicOrigin: string;
  readonly googleClientId: string;
  readonly googleClientSecret: string;
  /** 32 raw bytes: AES-256-GCM key for Google refresh tokens. */
  readonly tokenEncKey: Buffer;
  /** 32 raw bytes: HMAC key for signed cookies (Turnstile pass). */
  readonly cookieSecret: Buffer;
  readonly turnstileSecret: string;
  readonly turnstileDisabled: boolean;
  /** Request header that carries the real client IP (set by Cloudflare). */
  readonly clientIpHeader: string;
  /** Turn off the background poller and push channels (tests, one-off tools). */
  readonly workerDisabled: boolean;
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function req(env: Env, name: string, problems: string[]): string {
  const v = env[name];
  if (!v) { problems.push(`${name} is required`); return ''; }
  return v;
}

export function decodeKey(b64: string): Buffer | null {
  try {
    const buf = Buffer.from(b64, 'base64');
    return buf.length === 32 ? buf : null;
  } catch {
    return null;
  }
}

export function loadConfig(env: Env = process.env): Config {
  const problems: string[] = [];
  const nodeEnv = env.NODE_ENV ?? 'development';
  const prod = nodeEnv === 'production';
  const turnstileDisabled = env.TURNSTILE_DISABLED === '1';
  if (turnstileDisabled && prod) problems.push('TURNSTILE_DISABLED=1 is refused when NODE_ENV=production');

  const keyB64 = req(env, 'TOKEN_ENC_KEY', problems);
  const key = keyB64 ? decodeKey(keyB64) : null;
  if (keyB64 && !key) problems.push('TOKEN_ENC_KEY must be 32 bytes, base64 encoded (openssl rand -base64 32)');

  const cookieB64 = req(env, 'COOKIE_SECRET', problems);
  const cookieKey = cookieB64 ? decodeKey(cookieB64) : null;
  if (cookieB64 && !cookieKey) problems.push('COOKIE_SECRET must be 32 bytes, base64 encoded (openssl rand -base64 32)');
  if (key && cookieKey && key.equals(cookieKey)) problems.push('COOKIE_SECRET must differ from TOKEN_ENC_KEY');

  const publicOrigin = req(env, 'PUBLIC_ORIGIN', problems).replace(/\/+$/, '');
  if (publicOrigin) {
    try {
      const u = new URL(publicOrigin);
      if (u.origin !== publicOrigin) problems.push('PUBLIC_ORIGIN must be an origin like https://jelly.example.dev (no path)');
      if (prod && u.protocol !== 'https:') problems.push('PUBLIC_ORIGIN must be https in production');
    } catch {
      problems.push('PUBLIC_ORIGIN is not a URL');
    }
  }
  const gotrueUrl = req(env, 'GOTRUE_URL', problems).replace(/\/+$/, '');
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('PORT must be a port number');
  const turnstileSecret = turnstileDisabled ? (env.TURNSTILE_SECRET ?? '') : req(env, 'TURNSTILE_SECRET', problems);
  const level = env.LOG_LEVEL ?? 'info';
  const logLevel = (['debug', 'info', 'warn', 'error'] as const).find((l) => l === level) ?? 'info';

  const cfg: Config = {
    nodeEnv,
    port,
    staticDir: env.STATIC_DIR ?? '../dist',
    databaseUrl: req(env, 'DATABASE_URL', problems),
    jwtIssuer: (env.SUPABASE_JWT_ISSUER || `${publicOrigin}/auth/v1`).replace(/\/+$/, ''),
    jwksUrl: env.SUPABASE_JWKS_URL || `${gotrueUrl}/.well-known/jwks.json`,
    gotrueUrl,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || undefined,
    publicOrigin,
    googleClientId: req(env, 'GOOGLE_CLIENT_ID', problems),
    googleClientSecret: req(env, 'GOOGLE_CLIENT_SECRET', problems),
    tokenEncKey: key ?? Buffer.alloc(32),
    cookieSecret: cookieKey ?? Buffer.alloc(32),
    turnstileSecret,
    turnstileDisabled,
    clientIpHeader: (env.CLIENT_IP_HEADER ?? 'cf-connecting-ip').toLowerCase(),
    workerDisabled: env.WORKER_DISABLED === '1',
    logLevel,
  };
  if (problems.length) throw new ConfigError(`Invalid configuration:\n- ${problems.join('\n- ')}`);
  return cfg;
}
