import { useState } from 'react';
import type { CSSProperties } from 'react';
import { durationLabel, shortDate } from '../dates';
import { googleConfigured } from '../google';
import { parseJellyInput, windowLabel, windowOf } from '../jelly';
import type { CalApi } from '../useCalendar';
import { GoogleG, IconAlert, IconCheck, IconChevD, IconGear, IconJelly, IconOffline, IconPushpin, IconRefresh } from './icons';
import { MiniMonth } from './MiniMonth';

function CalendarList({ api }: { api: CalApi }) {
  const toggle = (id: string) => api.setPrefs({ hiddenCalendars: api.hidden.has(id) ? api.prefs.hiddenCalendars.filter((x) => x !== id) : [...api.prefs.hiddenCalendars, id] });
  const local = api.calendars.filter((c) => c.source === 'local');
  const google = api.calendars.filter((c) => c.source === 'google');
  const row = (c: (typeof local)[number]) => (
    <li key={c.id}>
      <label className="cal-row" style={{ '--ev': c.color } as CSSProperties}>
        <input type="checkbox" checked={!api.hidden.has(c.id)} onChange={() => toggle(c.id)} />
        <span className="cal-box" aria-hidden="true"><IconCheck /></span>
        <span className="cal-name">{c.name}</span>
        {c.readOnly && <span className="cal-tag">read-only</span>}
        <input type="color" className="cal-color" value={c.color} onChange={(e) => api.setPrefs({ calendarColors: { ...api.prefs.calendarColors, [c.id]: e.target.value } })} aria-label={`Colour of ${c.name}`} title="Calendar colour" />
      </label>
    </li>
  );
  return (
    <section className="side-sec" aria-label="Calendars">
      <h2 className="side-h">On this device</h2>
      <ul className="cal-list">{local.map(row)}</ul>
      {google.length > 0 && (<><h2 className="side-h"><GoogleG /> Google</h2><ul className="cal-list">{google.map(row)}</ul></>)}
    </section>
  );
}

function JellyPanel({ api, onJelly }: { api: CalApi; onJelly: (id: string, rect: DOMRect) => void }) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(true);
  const day = api.date;
  const tasks = api.jelly.filter((t) => t.date === day);
  const jd = api.jellyByDate.get(day);
  const solved = (id: string) => jd?.blocks.find((b) => b.taskId === id);
  const unplaced = (id: string) => jd?.unplaced.find((u) => u.taskId === id);
  const add = () => {
    const p = parseJellyInput(text);
    if (!p) return;
    api.addJelly(p.title, p.durationMin, day);
    setText('');
  };
  return (
    <section className="side-sec jelly-sec" aria-label="Jelly time">
      <button className="side-h side-h--btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        <IconJelly /> Jelly time <span className="side-h-date">{shortDate(day)}</span>
        <span className={`chev${open ? ' is-open' : ''}`}><IconChevD /></span>
      </button>
      {open && (
        <>
          {tasks.length === 0 && <p className="side-help">Blocks of a fixed length that settle into the first free gap of the day. Drag one onto the grid to pin it.</p>}
          <form className="jl-add" onSubmit={(e) => { e.preventDefault(); add(); }}>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Write report 90m" aria-label="Add jelly task" />
          </form>
          <ul className="jl-list">
            {tasks.map((t) => {
              const b = solved(t.id);
              const u = unplaced(t.id);
              return (
                <li key={t.id} className={t.done ? 'is-done' : ''}>
                  <button className="jl-check" onClick={() => api.updateJelly({ ...t, done: !t.done })} aria-label={t.done ? 'Mark not done' : 'Mark done'} aria-pressed={t.done}>{t.done && <IconCheck />}</button>
                  <button className="jl-main" onClick={(e) => onJelly(t.id, e.currentTarget.getBoundingClientRect())} title="Edit length, window and pin">
                    <b>{t.title}{t.pinMin !== undefined && <span className="jl-pin" aria-label="Pinned"><IconPushpin /></span>}</b>
                    <small>
                      {durationLabel(t.durationMin)} · {t.done ? 'Done' : u ? <span className="warn">Unscheduled: {u.reason}</span> : b ? `${b.bumped ? 'slid to ' : b.pinned ? 'pinned ' : ''}${new Date(b.startMs).toLocaleTimeString([], { timeZone: api.zone, hour: '2-digit', minute: '2-digit', hour12: api.prefs.hour12 })}` : !api.prefs.jelly ? 'Layer is off' : api.view === 'day' || api.view === 'week' ? 'Not placed' : 'Placed in day and week'}
                      {t.window ? ` · ${windowLabel(windowOf(t), api.prefs.workStart, api.prefs.workEnd)}` : ''}
                    </small>
                  </button>
                </li>
              );
            })}
            {tasks.length === 0 && <li className="jl-empty">No flexible tasks for this day. Type a name and a length, like <i>Read 45m</i>.</li>}
          </ul>
          <button className={`switch${api.prefs.jelly ? ' is-on' : ''}`} role="switch" aria-checked={api.prefs.jelly} onClick={() => api.setPrefs({ jelly: !api.prefs.jelly })}>
            <span className="switch-track"><i /></span> Show jelly layer <kbd>G</kbd>
          </button>
        </>
      )}
    </section>
  );
}

const SETUP_STEPS = [
  'Create an OAuth client of type "Web application" in Google Cloud Console.',
  'Authorized JavaScript origins: https://your-domain or http://localhost:5183.',
  'Enable the Google Calendar API and add your account as a test user.',
  'Build with VITE_GOOGLE_CLIENT_ID set to the client id.',
];

export function GoogleCard({ api }: { api: CalApi }) {
  const g = api.google;
  const s = api.gsnap;
  const [steps, setSteps] = useState(false);
  const insecure = typeof location !== 'undefined' && location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname);
  if (!googleConfigured || !g.sync) {
    return (
      <section className="gcard" aria-label="Google Calendar">
        <div className="gcard-head"><GoogleG /><b>Connect Google Calendar</b></div>
        <p>Google sync is not set up in this build. Everything else works: events are stored on this device.</p>
        <button className="btn btn--sm" onClick={() => setSteps(!steps)} aria-expanded={steps}>{steps ? 'Hide' : 'What is needed'}</button>
        {steps && (
          <ol className="gcard-steps">
            {SETUP_STEPS.map((x) => <li key={x}>{x}</li>)}
            <li>Google only accepts https:// or http://localhost origins, so sign-in cannot work from a plain LAN address such as http://10.0.0.201:18103.</li>
            <li>Full steps: <code>docs/GOOGLE-SETUP.md</code></li>
          </ol>
        )}
      </section>
    );
  }
  const status = s?.status ?? 'signed-out';
  return (
    <section className="gcard" aria-label="Google Calendar">
      <div className="gcard-head"><GoogleG /><b>Google Calendar</b>{g.mock && <span className="cal-tag">demo</span>}</div>
      {status === 'signed-out' && (
        <>
          <p>Sign in to see and edit your Google calendars next to your local ones.</p>
          {insecure && <p className="gcard-warn"><IconAlert /> Google blocks sign-in from this address (http, not localhost). Open the app over https or on localhost.</p>}
          <button className="btn btn--primary btn--sm" onClick={() => void g.sync!.connect()}>Connect Google Calendar</button>
        </>
      )}
      {status === 'connecting' && <p>Waiting for Google...</p>}
      {(status === 'expired' || status === 'error') && (
        <>
          <p className="gcard-warn"><IconAlert /> {status === 'error' ? 'Google sign-in failed.' : 'Your Google session expired.'}</p>
          <button className="btn btn--primary btn--sm" onClick={() => void g.sync!.connect()}>Reconnect</button>
        </>
      )}
      {status === 'connected' && (
        <>
          <p className="gcard-ok">
            {s?.offline ? <><IconOffline /> Offline, showing last synced events</> : s?.loading ? <><IconRefresh /> Syncing...</> : <><IconCheck /> Synced {s?.lastSync ? new Date(s.lastSync).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}</>}
          </p>
          <div className="gcard-actions">
            <button className="btn btn--sm" onClick={() => void g.sync!.refresh(true)}><IconRefresh /> Refresh</button>
            <button className="btn btn--sm btn--ghost" onClick={() => void g.sync!.disconnect()}>Disconnect</button>
          </div>
        </>
      )}
    </section>
  );
}

export function Sidebar({ api, onSettings, onJelly }: { api: CalApi; onSettings: () => void; onJelly: (id: string, rect: DOMRect) => void }) {
  return (
    <aside className="side" aria-label="Sidebar">
      <MiniMonth date={api.date} today={api.today} weekStart={api.prefs.weekStart} view={api.view} onPick={(d) => api.setDate(d)} />
      <div className="side-scroll">
        <CalendarList api={api} />
        <JellyPanel api={api} onJelly={onJelly} />
      </div>
      <div className="side-foot">
        <GoogleCard api={api} />
        <button className="btn btn--ghost btn--block" onClick={onSettings}><IconGear /> Settings</button>
      </div>
    </aside>
  );
}
