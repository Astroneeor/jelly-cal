/** First run, after sign-in: connect Google Calendar & Tasks (incremental consent), then pick what to show. */
import { useEffect } from 'react';
import { Mascot } from '../../design/Mascot';
import { ICal, ICheck, IGoogle, IJelly, ILock } from '../../design/icons';
import { Logo, ThemeToggle } from '../../pages/PublicChrome';
import { navigate } from '../router';
import type { Store } from '../store';
import { CalendarPicker } from './Sidebar';

export const SKIP_KEY = 'jt.skipConnect';

export function Connect({ store }: { store: Store }) {
  const g = store.me?.google;
  const connected = g?.status === 'ok';
  useEffect(() => { if (connected) void store.refreshEvents(); }, [connected]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = !store.me ? 0 : connected ? 3 : 2;

  return (
    <div className="connect-page">
      <header className="pub-head"><Logo /><ThemeToggle value={store.prefs.theme} onChange={(t) => store.setPrefs({ theme: t })} /></header>
      <main id="main" className="connect-wrap">
        <ol className="steps" aria-label="Setup steps">
          <li className="done"><span className="step-dot"><ICheck /></span>Signed in</li>
          <li className={step > 2 ? 'done' : 'on'}><span className="step-dot">{step > 2 ? <ICheck /> : 2}</span>Connect Google</li>
          <li className={step === 3 ? 'on' : ''}><span className="step-dot">3</span>Pick calendars</li>
        </ol>

        {step < 3 ? (
          <section className="connect glass" aria-labelledby="connect-h">
            <Mascot mood={g?.status === 'needs_reconnect' ? 'oops' : 'wink'} hue="sky" size={96} />
            <h1 id="connect-h">{g?.status === 'needs_reconnect' ? 'Reconnect Google Calendar & Tasks' : 'Connect Google Calendar & Tasks'}</h1>
            <p className="muted">Jellytime asks Google for permission to <b>see and edit events on your calendars, see your calendar list, and read your Google Tasks</b>. Nothing else.</p>
            <ul className="perm-list">
              <li className="hue-sky"><span className="card-icon"><ICal /></span><span><b>Calendar events</b> are shown and kept in sync both ways: what you move here moves in Google.</span></li>
              <li className="hue-lav"><span className="card-icon"><IJelly /></span><span><b>Google Tasks</b> become jelly blocks. Jellytime only reads them and never changes your lists.</span></li>
              <li className="hue-mint"><span className="card-icon"><ILock /></span><span>Access stays on Jellytime’s server, encrypted. Disconnect any time in Settings.</span></li>
            </ul>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => void store.connectGoogle('/connect')} data-testid="connect-google" disabled={store.readOnly}><IGoogle /> Continue to Google</button>
            <button type="button" className="btn btn-ghost" onClick={() => { try { sessionStorage.setItem(SKIP_KEY, '1'); } catch { /* ignore */ } navigate('/app'); }}>Skip for now</button>
          </section>
        ) : (
          <section className="connect glass pick" aria-labelledby="pick-h">
            <Mascot mood="happy" hue="mint" size={80} />
            <h1 id="pick-h">Pick what to show</h1>
            <p className="muted">All your Google calendars are listed, including ones hidden in Google. You can change this later in the sidebar.</p>
            <div className="connect-picker"><CalendarPicker store={store} /></div>
            <button type="button" className="btn btn-primary btn-lg" onClick={() => navigate('/app')} data-testid="open-calendar">Open my calendar</button>
          </section>
        )}
      </main>
    </div>
  );
}
