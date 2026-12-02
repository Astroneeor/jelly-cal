/** Theme: 'system' follows the OS. The resolved theme lands on <html data-theme>; the choice is remembered locally so
 * the public pages and the first paint use it before prefs arrive from the server. */
import type { ThemePref } from '../api/types';

const KEY = 'jt.theme';
const media = (): MediaQueryList | null => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null);

export function storedTheme(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch { /* private mode */ }
  return 'system';
}

export const resolveTheme = (pref: ThemePref): 'light' | 'dark' => (pref === 'system' ? (media()?.matches ? 'dark' : 'light') : pref);

export function applyTheme(pref: ThemePref): void {
  try { localStorage.setItem(KEY, pref); } catch { /* ignore */ }
  const t = resolveTheme(pref);
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0b0e2a' : '#fbf6f1');
}

/** Re-applies when the OS theme changes while the preference is 'system'. */
export function watchSystemTheme(get: () => ThemePref): () => void {
  const m = media();
  if (!m) return () => {};
  const on = () => { if (get() === 'system') applyTheme('system'); };
  m.addEventListener('change', on);
  return () => m.removeEventListener('change', on);
}
