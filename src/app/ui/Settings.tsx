/** Settings: appearance, calendar behaviour, time zones, Google connection, account. */
import { useEffect, useMemo, useState } from 'react';
import type { ThemePref } from '../../api/types';
import { listZones, offsetLabel, searchZones, zoneCity } from '../../cal/zones';
import { Mascot } from '../../design/Mascot';
import { IAuto, IClose, IGoogle, ILogout, IMoon, IPlus, ISun, ITrash } from '../../design/icons';
import { navigate } from '../router';
import type { Store } from '../store';
import { Segmented } from './Chrome';
import { ConfirmDialog } from './Editors';
import { TimeInput } from './TimeInput';

const SCOPE_WORDS = 'see and edit events on your calendars, see your calendar list, and read your Google Tasks';

function ZonePicker({ value, onPick, exclude, label }: { value?: string; onPick: (z: string) => void; exclude: readonly string[]; label: string }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const all = useMemo(() => listZones(), []);
  const hits = useMemo(() => searchZones(q, all, exclude, 8), [q, all, exclude]);
  return (
    <div className="zone-pick">
      <input className="input" aria-label={label} placeholder={value ? `${zoneCity(value)} (${value})` : 'Search a city or zone'} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => window.setTimeout(() => setOpen(false), 150)} />
      {open && q ? (
        <ul className="zone-list" role="listbox" aria-label={`${label} results`}>
          {hits.map((z) => <li key={z} role="option" aria-selected="false" onMouseDown={(e) => { e.preventDefault(); onPick(z); setQ(''); setOpen(false); }}><b>{zoneCity(z)}</b> <span className="muted">{z} · {offsetLabel(z, Date.now())}</span></li>)}
          {hits.length === 0 ? <li className="muted">No zone matches “{q}”.</li> : null}
        </ul>
      ) : null}
    </div>
  );
}

export function Settings({ store }: { store: Store }) {
  const { prefs, setPrefs } = store;
  const [ask, setAsk] = useState<'disconnect' | 'delete' | null>(null);
  const g = store.me?.google;
  const u = store.me?.user ?? store.session.user;

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('google') === 'connected') { store.toast('Google connected. Your calendars are syncing.'); navigate('/settings', { replace: true }); }
    if (window.location.hash === '#account') document.getElementById('account')?.scrollIntoView();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const themeOpts: readonly { v: ThemePref; label: string }[] = [{ v: 'system', label: 'System' }, { v: 'light', label: 'Light' }, { v: 'dark', label: 'Dark' }];
  const writable = store.calViews.filter((c) => !c.readOnly);

  return (
    <div className="settings" data-testid="settings">
      <header className="settings-head">
        <h1>Settings</h1>
        <p className="muted">Saved to your account, so every device feels the same.</p>
      </header>

      <section className="set-card glass" aria-labelledby="s-look">
        <h2 id="s-look">Appearance</h2>
        <div className="set-row">
          <div><b>Theme</b><p className="muted small">Light is cream paper; dark is deep jellyfish water.</p></div>
          <div className="theme-pick">
            <Segmented value={prefs.theme} options={themeOpts} onChange={(t) => setPrefs({ theme: t })} label="Theme" />
            <span className="theme-icons" aria-hidden="true">{prefs.theme === 'system' ? <IAuto /> : prefs.theme === 'light' ? <ISun /> : <IMoon />}</span>
          </div>
        </div>
        <div className="set-row">
          <div><b>Jelly blocks on the calendar</b><p className="muted small">Show flexible tasks in the free gaps of each day.</p></div>
          <label className="switch"><input type="checkbox" checked={prefs.jelly} onChange={(e) => setPrefs({ jelly: e.target.checked })} /><span className="track" /><span className="sr-only">Show jelly blocks</span></label>
        </div>
      </section>

      <section className="set-card glass" aria-labelledby="s-cal">
        <h2 id="s-cal">Calendar</h2>
        <div className="set-row">
          <div><b>Week starts on</b></div>
          <Segmented value={String(prefs.weekStart) as '0' | '1'} options={[{ v: '1', label: 'Monday' }, { v: '0', label: 'Sunday' }]} onChange={(v) => setPrefs({ weekStart: v === '1' ? 1 : 0 })} label="Week starts on" />
        </div>
        <div className="set-row">
          <div><b>Time format</b></div>
          <Segmented value={prefs.hour12 ? '12' : '24'} options={[{ v: '24', label: '14:30' }, { v: '12', label: '2:30 PM' }]} onChange={(v) => setPrefs({ hour12: v === '12' })} label="Time format" />
        </div>
        <div className="set-row">
          <div><b>Working hours</b><p className="muted small">Jelly blocks settle inside these unless told otherwise.</p></div>
          <div className="row">
            <TimeInput label="Work starts" value={prefs.workStart} hour12={prefs.hour12} onChange={(t) => setPrefs({ workStart: t })} />
            <span className="muted">to</span>
            <TimeInput label="Work ends" value={prefs.workEnd} hour12={prefs.hour12} onChange={(t) => setPrefs({ workEnd: t })} />
          </div>
        </div>
        <div className="set-row">
          <div><b>New events go to</b></div>
          <select className="select narrow" aria-label="Default calendar" value={store.defaultCal ?? ''} onChange={(e) => setPrefs({ defaultCalendarId: e.target.value })} disabled={writable.length === 0}>
            {writable.length === 0 ? <option value="">No calendar yet</option> : null}
            {writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </section>

      <section className="set-card glass" aria-labelledby="s-zones">
        <h2 id="s-zones">Time zones</h2>
        <div className="set-row">
          <div><b>Your time zone</b><p className="muted small">{zoneCity(prefs.zone)} · {offsetLabel(prefs.zone, Date.now())}</p></div>
          <ZonePicker value={prefs.zone} onPick={(z) => setPrefs({ zone: z })} exclude={[]} label="Your time zone" />
        </div>
        <div className="set-row">
          <div><b>Extra zones</b><p className="muted small">Shown as more hour columns beside the day and week grids.</p></div>
          <div className="zones">
            <ul className="zone-chips">
              {prefs.extraZones.map((z) => (
                <li key={z} className="chip">{zoneCity(z)} <span className="muted">{offsetLabel(z, Date.now())}</span>
                  <button type="button" className="icon-btn icon-btn-sm" aria-label={`Remove ${z}`} onClick={() => setPrefs({ extraZones: prefs.extraZones.filter((x) => x !== z) })}><IClose /></button>
                </li>
              ))}
            </ul>
            {prefs.extraZones.length < 3 ? <ZonePicker onPick={(z) => setPrefs({ extraZones: [...prefs.extraZones, z] })} exclude={[prefs.zone, ...prefs.extraZones]} label="Add a time zone" /> : null}
          </div>
        </div>
      </section>

      <section className="set-card glass" aria-labelledby="s-google">
        <h2 id="s-google"><IGoogle className="h-ic" /> Google</h2>
        <div className="google-status">
          <Mascot mood={g?.status === 'ok' ? 'happy' : g?.status === 'needs_reconnect' ? 'oops' : 'sleepy'} hue={g?.status === 'ok' ? 'mint' : g?.status === 'needs_reconnect' ? 'peach' : 'lav'} size={64} />
          <div className="grow">
            {g?.status === 'ok' ? <><b>Connected</b>{g.email ? <span className="muted"> as {g.email}</span> : null}<p className="muted small">Jellytime can {SCOPE_WORDS}.</p></>
              : g?.status === 'needs_reconnect' ? <><b>Needs reconnecting</b><p className="muted small">Google stopped accepting Jellytime’s access (password change, revoked access, or expiry). Reconnect to keep syncing.</p></>
              : <><b>Not connected</b><p className="muted small">Connect to let Jellytime {SCOPE_WORDS}.</p></>}
          </div>
        </div>
        <div className="set-actions">
          {g?.status !== 'ok' ? <button type="button" className="btn btn-primary" onClick={() => void store.connectGoogle('/settings?google=connected')}><IGoogle /> {g?.status === 'needs_reconnect' ? 'Reconnect Google' : 'Connect Google'}</button> : <button type="button" className="btn" onClick={() => void store.connectGoogle('/settings?google=connected')}>Reconnect</button>}
          {g?.connected ? <button type="button" className="btn btn-danger" onClick={() => setAsk('disconnect')}>Disconnect</button> : null}
        </div>
      </section>

      <section className="set-card glass" aria-labelledby="account" id="account-card">
        <h2 id="account">Account</h2>
        <div className="set-row">
          <div><b>{u.name || 'Signed in'}</b><p className="muted small">{u.email}</p></div>
          <button type="button" className="btn" onClick={() => void store.signOut()}><ILogout /> Sign out</button>
        </div>
        <div className="set-row danger-zone">
          <div><b>Delete account</b><p className="muted small">Removes your Jellytime account, settings and jelly blocks, revokes Google access and deletes the synced copy of your Google data. Your Google Calendar and Tasks themselves are not touched.</p></div>
          <button type="button" className="btn btn-danger" onClick={() => setAsk('delete')} data-testid="delete-account"><ITrash /> Delete account</button>
        </div>
      </section>
      <p className="set-foot muted small"><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms</a> · Press <kbd>?</kbd> for keyboard shortcuts</p>

      {ask === 'disconnect' ? (
        <ConfirmDialog title="Disconnect Google?" confirm="Disconnect" danger onClose={() => setAsk(null)} onConfirm={async () => { await store.disconnectGoogle(); setAsk(null); }}
          body={<p>Jellytime revokes its access and deletes its synced copy of your calendars and tasks. Nothing in Google changes. You can connect again any time.</p>} />
      ) : null}
      {ask === 'delete' ? (
        <ConfirmDialog title="Delete your account?" confirm="Delete forever" danger requireText="delete" onClose={() => setAsk(null)} onConfirm={async () => { const ok = await store.deleteAccount(); if (ok) navigate('/?home', { replace: true }); }}
          body={<p>This cannot be undone. Your settings and jelly blocks are deleted, Google access is revoked, and you are signed out.</p>} />
      ) : null}
    </div>
  );
}

