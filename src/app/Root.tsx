/** Top level: session, routing between the public pages and the signed-in app. */
import { lazy, Suspense, useEffect, useState } from 'react';
import { createServices, type Services } from '../api/index';
import type { Session } from '../auth/types';
import { Backdrop } from '../design/Backdrop';
import { Mascot } from '../design/Mascot';
import { Home } from '../pages/Home';
import { Legal } from '../pages/Legal';
import { NotFound } from '../pages/NotFound';
import { SignIn } from '../pages/SignIn';
import { navigate, useLocation } from './router';

const AppRoot = lazy(() => import('./AppRoot').then((m) => ({ default: m.AppRoot })));

let services: Services | null = null;
const getServices = (): Services => (services ??= createServices());

export function Splash({ label = 'Loading Jellytime' }: { label?: string }) {
  return (
    <div className="splash" role="status" aria-live="polite">
      <Mascot mood="loading" size={88} />
      <span className="sr-only">{label}</span>
    </div>
  );
}

function Redirect({ to }: { to: string }) {
  useEffect(() => { navigate(to, { replace: true }); }, [to]);
  return <Splash />;
}

export function Root() {
  const { route, search } = useLocation();
  const svc = getServices();
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void svc.auth.getSession().then((s) => { if (live) setSession(s); }).catch(() => { if (live) setSession(null); });
    const off = svc.auth.onChange((s) => setSession(s));
    return () => { live = false; off(); };
  }, [svc]);

  // Public pages scroll like documents; the app is a fixed viewport.
  const isApp = route === '/app' || route === '/settings' || route === '/connect';
  useEffect(() => { document.body.classList.toggle('scroll-page', !isApp || route === '/connect'); }, [isApp, route]);

  const page = (() => {
    switch (route) {
      case '/privacy': return <Legal which="privacy" />;
      case '/terms': return <Legal which="terms" />;
      case '/404': return <NotFound />;
      case '/':
        if (session && !search.has('home')) return <Redirect to="/app" />;
        return <Home signedIn={!!session} />;
      case '/signin':
        if (session) return <Redirect to="/app" />;
        return <SignIn services={svc} />;
      default:
        if (session === undefined) return <Splash />;
        if (session === null) return <Redirect to="/signin" />;
        return (
          <Suspense fallback={<Splash />}>
            <AppRoot services={svc} session={session} route={route} />
          </Suspense>
        );
    }
  })();

  return (
    <>
      {route === '/' || route === '/signin' ? <Backdrop /> : null}
      {page}
    </>
  );
}
