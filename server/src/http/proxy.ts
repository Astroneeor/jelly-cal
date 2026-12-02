/**
 * /auth/v1/* reverse proxy to GoTrue. Only an allowlist of endpoints and methods passes; /authorize also needs a
 * Turnstile pass. Raw request paths are checked for traversal and encoding tricks before any matching (the Node
 * adapter resolves `..` segments, so the check reads the raw request target).
 */

/** Paths with dot segments, encoded dots/slashes/backslashes/NUL/percent, backslashes, `;`, `//` or control characters are refused. */
export function isSafePath(rawTarget: string): boolean {
  const q = rawTarget.indexOf('?');
  const path = q === -1 ? rawTarget : rawTarget.slice(0, q);
  if (!path.startsWith('/') || path.length > 2048) return false;
  if (path.includes('..') || path.includes('//') || path.includes('\\') || path.includes(';')) return false;
  if (/%(2e|2f|5c|00|25)/i.test(path)) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return true;
}

export const AUTH_ALLOW: Readonly<Record<string, readonly string[]>> = {
  authorize: ['GET'],
  callback: ['GET', 'POST'],
  token: ['POST'],
  user: ['GET', 'PUT'],
  logout: ['POST'],
  settings: ['GET'],
};

/** The allowlisted endpoint name for a path like `/auth/v1/token`, or null. Exact match only: no sub-paths. */
export function authEndpoint(path: string, method: string): string | null {
  const m = /^\/auth\/v1\/([a-z]+)$/.exec(path);
  if (!m) return null;
  const name = m[1]!;
  const methods = AUTH_ALLOW[name];
  if (!methods) return null;
  const meth = method === 'HEAD' ? 'GET' : method;
  return methods.includes(meth) ? name : null;
}

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length']);

export interface ProxyOptions {
  readonly gotrueUrl: string;
  readonly fetch: typeof fetch;
  readonly publicOrigin: string;
  readonly clientIp: string | undefined;
  /** Our own cookies are not GoTrue's business. */
  readonly stripCookies: readonly string[];
}

/** Forwards a request to GoTrue and returns its response with hop-by-hop headers removed. */
export async function forward(req: Request, path: string, search: string, o: ProxyOptions): Promise<Response> {
  const headers = new Headers();
  req.headers.forEach((v, k) => {
    const key = k.toLowerCase();
    if (HOP.has(key) || key.startsWith('x-forwarded-') || key === 'forwarded') return;
    if (key === 'cookie') {
      const kept = v.split(/;\s*/).filter((c) => !o.stripCookies.some((n) => c.startsWith(`${n}=`))).join('; ');
      if (kept) headers.set('cookie', kept);
      return;
    }
    headers.set(k, v);
  });
  const pub = new URL(o.publicOrigin);
  const prior = req.headers.get('x-forwarded-for');
  if (o.clientIp) {
    headers.set('x-forwarded-for', prior ? `${prior}, ${o.clientIp}` : o.clientIp);
    headers.set('x-real-ip', o.clientIp);
    headers.set('cf-connecting-ip', o.clientIp);
  }
  headers.set('x-forwarded-proto', pub.protocol.replace(':', ''));
  headers.set('x-forwarded-host', pub.host);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let res: Response;
  try {
    res = await o.fetch(`${o.gotrueUrl}${path.replace(/^\/auth\/v1/, '')}${search}`, {
      method: req.method,
      headers,
      redirect: 'manual',
      ...(hasBody ? { body: await req.arrayBuffer() } : {}),
    });
  } catch {
    return new Response(JSON.stringify({ error: { code: 'upstream', message: 'Sign-in service is not reachable.' } }), { status: 502, headers: { 'content-type': 'application/json' } });
  }
  const out = new Headers();
  res.headers.forEach((v, k) => {
    const key = k.toLowerCase();
    if (HOP.has(key) || key === 'content-encoding' || key === 'set-cookie') return;
    out.set(k, v);
  });
  for (const c of res.headers.getSetCookie()) out.append('set-cookie', c);
  return new Response(req.method === 'HEAD' ? null : res.body, { status: res.status, statusText: res.statusText, headers: out });
}
