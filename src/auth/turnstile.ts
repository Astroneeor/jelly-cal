/**
 * Cloudflare Turnstile, explicit rendering. Note for deploy: the CSP must allow https://challenges.cloudflare.com
 * in script-src and frame-src for the widget to load.
 */
export interface TurnstileRenderOptions {
  sitekey: string;
  theme?: 'light' | 'dark' | 'auto';
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
}
export interface TurnstileApi {
  render(el: HTMLElement | string, opts: TurnstileRenderOptions): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global { interface Window { turnstile?: TurnstileApi } }

export const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | null = null;

export function loadTurnstile(timeoutMs = 15_000): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = TURNSTILE_SRC;
    s.async = true;
    s.defer = true;
    const timer = window.setTimeout(() => fail(new Error('Turnstile took too long to load')), timeoutMs);
    const fail = (e: Error) => { window.clearTimeout(timer); loading = null; s.remove(); reject(e); };
    s.onload = () => {
      window.clearTimeout(timer);
      if (window.turnstile) resolve(window.turnstile);
      else fail(new Error('Turnstile did not start'));
    };
    s.onerror = () => fail(new Error('Turnstile could not be loaded'));
    document.head.appendChild(s);
  });
  return loading;
}

export interface TurnstileWidget { reset(): void; remove(): void }

export async function renderTurnstile(
  el: HTMLElement,
  opts: { siteKey: string; theme: 'light' | 'dark' | 'auto'; onToken: (t: string) => void; onExpire?: () => void; onError?: () => void },
): Promise<TurnstileWidget> {
  const ts = await loadTurnstile();
  const id = ts.render(el, {
    sitekey: opts.siteKey,
    theme: opts.theme,
    callback: opts.onToken,
    'expired-callback': () => opts.onExpire?.(),
    'error-callback': () => opts.onError?.(),
  });
  return { reset: () => ts.reset(id), remove: () => ts.remove(id) };
}
