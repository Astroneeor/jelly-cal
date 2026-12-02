/**
 * Static SPA files from STATIC_DIR. Real files first (also `<path>.html` and `<path>/index.html` for /privacy and
 * /terms), then the app shell for extension-less paths. Never for /api or /auth (handled before this). Paths are
 * resolved inside the root only.
 */
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json', '.xml': 'application/xml',
};

async function fileAt(root: string, rel: string): Promise<string | null> {
  const full = resolve(root, `.${rel}`);
  if (full !== root && !full.startsWith(root + sep)) return null;
  try { return (await stat(full)).isFile() ? full : null; } catch { return null; }
}

export async function serveStatic(rootDir: string, pathname: string, method: string): Promise<Response | null> {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const root = resolve(rootDir);
  let decoded: string;
  try { decoded = decodeURIComponent(pathname); } catch { return null; }
  if (decoded.includes('\0')) return null;
  // Supabase-style API prefixes are never the app shell: they answer 404 so nothing looks exposed.
  if (/^\/(api|auth|rest|storage|realtime|functions|graphql|pg)(\/|$)/i.test(decoded)) return null;
  // Never source maps, dotfiles (.env*), or package manifests, even if they ended up in STATIC_DIR.
  if (/\.map$/i.test(decoded) || /(^|\/)\./.test(decoded) || /(^|\/)package(-lock)?\.json$/i.test(decoded)) return null;
  const candidates = decoded.endsWith('/') ? [join(decoded, 'index.html')] : [decoded, `${decoded}.html`, join(decoded, 'index.html')];
  let file: string | null = null;
  for (const c of candidates) { file = await fileAt(root, c); if (file) break; }
  let shell = false;
  if (!file) {
    if (extname(decoded)) return null; // a missing asset is a 404, not the app shell
    file = await fileAt(root, '/index.html');
    shell = true;
    if (!file) return null;
  }
  const body = await readFile(file);
  const immutable = !shell && decoded.startsWith('/assets/');
  return new Response(method === 'HEAD' ? null : body, {
    status: 200,
    headers: {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-length': String(body.length),
    },
  });
}
