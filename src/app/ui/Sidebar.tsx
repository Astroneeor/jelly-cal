/** Sidebar: logo, mini month, calendar and task-list pickers, settings and account. Collapses to a rail on tablets. */
import { addMonths, dayNum, monthGrid, monthYear, weekdayShort } from '../../cal/dates';
import { HUE_HEX, HUES, HUE_LABEL } from '../../design/hues';
import { IChevL, IChevR, IGear, ILock, IRefresh } from '../../design/icons';
import { Logo } from '../../pages/PublicChrome';
import { linkProps } from '../router';
import type { Store } from '../store';
import { useState } from 'react';

export function MiniMonth({ store }: { store: Store }) {
  const [anchor, setAnchor] = useState<string | null>(null);
  const shown = anchor ?? store.date;
  const weeks = monthGrid(shown, store.prefs.weekStart);
  const sel = new Set(store.dates);
  return (
    <div className="mini" aria-label="Pick a date">
      <div className="mini-head">
        <span className="display">{monthYear(shown)}</span>
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => setAnchor(addMonths(shown, -1))} aria-label="Previous month"><IChevL /></button>
        <button type="button" className="icon-btn icon-btn-sm" onClick={() => setAnchor(addMonths(shown, 1))} aria-label="Next month"><IChevR /></button>
      </div>
      <div className="mini-grid" role="grid">
        {weeks[0]!.map((d) => <span key={d} className="mini-wd" aria-hidden="true">{weekdayShort(d).slice(0, 1)}</span>)}
        {weeks.flat().map((d) => (
          <button
            type="button" key={d}
            className={`mini-d ${d.slice(0, 7) !== shown.slice(0, 7) ? 'other' : ''} ${d === store.today ? 'today' : ''} ${sel.has(d) && store.view !== 'month' && store.view !== 'agenda' ? 'in' : ''}`}
            onClick={() => { setAnchor(null); store.goDate(d); }}
            aria-label={d}
            aria-current={d === store.today ? 'date' : undefined}
          >{dayNum(d)}</button>
        ))}
      </div>
    </div>
  );
}

export function CalendarPicker({ store }: { store: Store }) {
  const [colorFor, setColorFor] = useState<string | null>(null);
  if (store.googleStatus === 'none' && store.calViews.length === 0) {
    return (
      <section className="picker">
        <h3 className="picker-h">Calendars</h3>
        <p className="muted small">Connect Google to see your calendars here.</p>
        <button type="button" className="btn btn-sm" onClick={() => void store.connectGoogle('/app')}>Connect Google</button>
      </section>
    );
  }
  return (
    <>
      <section className="picker" aria-labelledby="cal-picker-h">
        <h3 className="picker-h" id="cal-picker-h">Calendars {store.calViews.some((c) => c.sync === 'syncing') ? <IRefresh className="spin" aria-label="Syncing" /> : null}</h3>
        <ul>
          {store.calViews.map((c) => (
            <li key={c.id} className={`pick hue-${c.hue}`}>
              <label>
                <input type="checkbox" className="bead" checked={c.selected} onChange={(e) => void store.toggleCalendar(c.id, e.target.checked)} disabled={store.readOnly} />
                <span className="pick-name">{c.name}</span>
              </label>
              {c.readOnly ? <span className="pick-flag" title="Read-only"><ILock aria-label="read-only" /></span> : null}
              {c.hiddenInGoogle ? <span className="badge" title="Hidden in Google Calendar's list">hidden</span> : null}
              {c.sync === 'error' ? <span className="badge warn" title="Last sync failed">sync error</span> : null}
              <button type="button" className="pick-color" aria-label={`Colour for ${c.name}`} aria-expanded={colorFor === c.id} onClick={() => setColorFor(colorFor === c.id ? null : c.id)} />
              {colorFor === c.id ? (
                <div className="swatches" role="group" aria-label={`Colours for ${c.name}`}>
                  {HUES.map((h) => <button type="button" key={h} className={`swatch hue-${h} ${c.hue === h ? 'on' : ''}`} aria-label={HUE_LABEL[h]} aria-pressed={c.hue === h} onClick={() => { void store.setCalendarColor(c.id, HUE_HEX[h]); setColorFor(null); }} />)}
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => { void store.setCalendarColor(c.id, null); setColorFor(null); }}>Reset</button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      {store.taskLists.length ? (
        <section className="picker" aria-labelledby="list-picker-h">
          <h3 className="picker-h" id="list-picker-h">Task lists</h3>
          <ul>
            {store.taskLists.map((l) => (
              <li key={l.id} className="pick hue-lav">
                <label>
                  <input type="checkbox" className="bead" checked={l.selected} onChange={(e) => void store.toggleTaskList(l.id, e.target.checked)} disabled={store.readOnly} />
                  <span className="pick-name">{l.title}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export function UserChip({ store }: { store: Store }) {
  const u = store.me?.user ?? store.session.user;
  return (
    <a className="user-chip" {...linkProps('/settings')} aria-label={`Settings, signed in as ${u.name || u.email}`}>
      {u.avatarUrl ? <img src={u.avatarUrl} alt="" width={32} height={32} referrerPolicy="no-referrer" /> : <span className="avatar" aria-hidden="true">{(u.name || u.email).slice(0, 1).toUpperCase()}</span>}
      <span className="uc-text"><b>{u.name || 'You'}</b><small className="muted">{u.email}</small></span>
      <IGear className="uc-gear" />
    </a>
  );
}

export function Sidebar({ store }: { store: Store }) {
  return (
    <nav className="sidebar" aria-label="Calendars and navigation">
      <a className="side-brand" {...linkProps('/app')} aria-label="Jellytime, calendar"><Logo /></a>
      <MiniMonth store={store} />
      <div className="side-scroll">
        <CalendarPicker store={store} />
      </div>
      <UserChip store={store} />
    </nav>
  );
}
