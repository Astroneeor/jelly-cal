/** A tiny history router: the app has a handful of routes and no nested data loading. */
import { useEffect, useState } from 'react';

export type Route = '/' | '/signin' | '/connect' | '/app' | '/settings' | '/privacy' | '/terms' | '/404';
const KNOWN: readonly Route[] = ['/', '/signin', '/connect', '/app', '/settings', '/privacy', '/terms'];

export function routeOf(pathname: string): Route {
  const p = pathname.replace(/\/+$/, '') || '/';
  return (KNOWN as readonly string[]).includes(p) ? (p as Route) : '/404';
}

const listeners = new Set<() => void>();
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (opts.replace) window.history.replaceState(null, '', to);
  else window.history.pushState(null, '', to);
  listeners.forEach((l) => l());
  window.scrollTo?.(0, 0);
}

export function useLocation(): { route: Route; search: URLSearchParams; hash: string } {
  const [, force] = useState(0);
  useEffect(() => {
    const on = () => force((n) => n + 1);
    listeners.add(on);
    window.addEventListener('popstate', on);
    return () => { listeners.delete(on); window.removeEventListener('popstate', on); };
  }, []);
  return { route: routeOf(window.location.pathname), search: new URLSearchParams(window.location.search), hash: window.location.hash };
}

/** <a> that navigates without a reload. */
export function linkProps(to: string): { href: string; onClick: (e: React.MouseEvent) => void } {
  return {
    href: to,
    onClick: (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigate(to);
    },
  };
}
