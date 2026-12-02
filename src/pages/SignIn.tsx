/**
 * Sign in: Google only, behind Cloudflare Turnstile. Flow: Turnstile token -> POST /api/turnstile (sets a short-lived
 * cookie that the /auth/v1/authorize proxy requires) -> supabase-js signInWithOAuth against same-origin /auth/v1.
 */
import { useEffect, useRef, useState } from 'react';
import { API_MOCK, type Services } from '../api/index';
import { isApiError } from '../api/types';
import { renderTurnstile } from '../auth/turnstile';
import { Mascot } from '../design/Mascot';
import { IGoogle } from '../design/icons';
import { resolveTheme, storedTheme } from '../design/theme';
import { linkProps } from '../app/router';
import { Logo, ThemeToggle } from './PublicChrome';

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;

function TurnstileBox({ onToken, resetKey }: { onToken: (t: string | null) => void; resetKey: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [mockChecked, setMockChecked] = useState(false);
  const useMock = API_MOCK || !SITE_KEY;

  useEffect(() => {
    if (useMock) { setMockChecked(false); onToken(null); return; }
    const el = ref.current;
    if (!el) return;
    let handle: { remove(): void } | null = null;
    let live = true;
    setFailed(null);
    void renderTurnstile(el, {
      siteKey: SITE_KEY!, theme: resolveTheme(storedTheme()),
      onToken: (t) => onToken(t), onExpire: () => onToken(null), onError: () => { onToken(null); setFailed('The human check could not load. Check your connection or disable blockers for this site.'); },
    }).then((h) => { if (live) handle = h; else h.remove(); }).catch(() => { if (live) setFailed('The human check could not load. Check your connection or disable blockers for this site.'); });
    return () => { live = false; handle?.remove(); };
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (useMock) {
    return (
      <label className="turnstile-mock" data-testid="turnstile-mock">
        <input type="checkbox" checked={mockChecked} onChange={(e) => { setMockChecked(e.target.checked); onToken(e.target.checked ? 'mock-turnstile-token' : null); }} />
        <span className="tm-box" aria-hidden="true" />
        <span>{API_MOCK ? 'I am human (demo check)' : 'Turnstile is not configured: VITE_TURNSTILE_SITE_KEY is missing'}</span>
      </label>
    );
  }
  return (
    <div>
      <div ref={ref} className="turnstile-slot" />
      {failed ? <p className="form-error" role="alert">{failed}</p> : null}
    </div>
  );
}

export function SignIn({ services }: { services: Services }) {
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  const go = async () => {
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      await services.api.turnstile(token);
      await services.auth.signInWithGoogle(`${window.location.origin}/app`);
    } catch (e) {
      setBusy(false);
      setToken(null);
      setResetKey((k) => k + 1);
      if (isApiError(e) && e.code === 'offline') setError('You seem to be offline. Connect to the internet and try again.');
      else if (isApiError(e) && e.code === 'rate_limited') setError('Too many attempts. Wait a minute and try again.');
      else setError('The human check did not go through. Please try again.');
    }
  };

  return (
    <div className="signin-page">
      <header className="pub-head"><a className="pub-brand" {...linkProps('/?home')} aria-label="Jellytime home"><Logo /></a><ThemeToggle /></header>
      <main id="main" className="signin-wrap">
        <section className="signin glass" aria-labelledby="signin-h">
          <Mascot mood="happy" hue="lav" size={96} />
          <h1 id="signin-h">Sign in to Jellytime</h1>
          <p className="muted">Use your Google account. You will connect Google Calendar and Tasks in the next step.</p>
          <TurnstileBox onToken={setToken} resetKey={resetKey} />
          <button type="button" className="btn btn-google btn-lg" disabled={!token || busy} onClick={() => void go()} data-testid="google-signin">
            <IGoogle /> {busy ? 'Opening Google…' : 'Continue with Google'}
          </button>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <p className="fine">By continuing you agree to the <a {...linkProps('/terms')}>terms</a> and the <a {...linkProps('/privacy')}>privacy policy</a>.</p>
        </section>
      </main>
    </div>
  );
}
