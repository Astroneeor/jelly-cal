import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { weekday } from '../dates';
import type { Draft, RepeatKey } from '../editing';
import { describeRule } from '../recurrence';
import { inSeries } from '../series';
import type { CalApi } from '../useCalendar';
import { IconClock, IconPin, IconRepeat, IconText, IconTrash, IconLock } from './icons';
import { Popover } from './Popover';
import { TimeInput } from './TimeInput';

const REPEATS: readonly [RepeatKey, string][] = [['none', 'Does not repeat'], ['daily', 'Every day'], ['weekdays', 'Every weekday'], ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year']];

export function EventEditor({ api }: { api: CalApi }) {
  const ed = api.editor!;
  const [d, setD] = useState<Draft>(ed.draft);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => { title.current?.focus(); if (ed.mode === 'new') title.current?.select(); }, [ed.mode]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const event = ed.occ?.event ?? null;
  const recurring = !!event && inSeries(event, api.allEvents);
  const googleSeries = recurring && event?.source === 'google';
  const locked = !!event?.readOnly;
  const cals = api.calendars.filter((c) => !c.readOnly || c.id === d.calendarId);
  const cal = api.calById.get(d.calendarId);
  const dirty = JSON.stringify(d) !== JSON.stringify(ed.draft);

  const save = async () => {
    if (locked) { api.closeEditor(); return; }
    setBusy(true);
    const r = await api.saveDraft(ed, d);
    setBusy(false);
    if (r.status === 'error') setError(r.error);
    else if (r.status === 'saved') api.closeEditor();
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (api.scopeAsk || document.querySelector('[data-timelist-open]')) return;
      if (e.key === 'Escape') { e.stopPropagation(); api.closeEditor(); }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  });

  const startRule = event?.recurrence ? describeRule(event.recurrence) : null;

  return (
    <Popover anchor={ed.anchor} onClose={api.closeEditor} label={ed.mode === 'new' ? 'New event' : 'Edit event'}>
      <form className="ed" onSubmit={(e) => { e.preventDefault(); void save(); }} style={{ '--ev': cal?.color ?? '#7c9cff' } as CSSProperties}>
        <div className="ed-top">
          <span className="ed-dot" />
          <input ref={title} className="ed-title" value={d.title} onChange={(e) => set('title', e.target.value)} placeholder="Event title" aria-label="Title" disabled={locked} />
        </div>
        {locked && <p className="ed-note"><IconLock /> Read-only calendar. You can look but not change it.</p>}

        <div className="ed-row">
          <IconClock />
          <div className="ed-fields">
            <div className="ed-pair">
              <input type="date" value={d.startDate} onChange={(e) => { const v = e.target.value; setD((x) => ({ ...x, startDate: v, endDate: x.endDate < v ? v : x.endDate })); }} aria-label="Start date" disabled={locked} />
              {!d.allDay && <TimeInput value={d.startTime} hour12={api.prefs.hour12} onChange={(v) => set('startTime', v)} label="Start time" disabled={locked} up />}
            </div>
            <div className="ed-pair">
              <input type="date" value={d.endDate} min={d.startDate} onChange={(e) => set('endDate', e.target.value)} aria-label="End date" disabled={locked} />
              {!d.allDay && <TimeInput value={d.endTime} hour12={api.prefs.hour12} onChange={(v) => set('endTime', v)} label="End time" disabled={locked} />}
            </div>
            <label className="ed-check"><input type="checkbox" checked={d.allDay} onChange={(e) => set('allDay', e.target.checked)} disabled={locked} /> All day</label>
          </div>
        </div>

        <div className="ed-row">
          <IconRepeat />
          <div className="ed-fields">
            {googleSeries ? <p className="ed-hint">Part of a repeating Google event. You choose which events to change when you save. Change the repeat pattern in Google Calendar.</p> : (
              <select value={d.repeat} onChange={(e) => set('repeat', e.target.value as RepeatKey)} aria-label="Repeat" disabled={locked || ed.mode === 'edit' && event?.source === 'google'}>
                {REPEATS.map(([k, l]) => <option key={k} value={k}>{k === 'weekly' ? `Every week on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday(d.startDate)]}` : l}</option>)}
                {d.repeat === 'custom' && <option value="custom">{startRule ?? 'Custom'}</option>}
              </select>
            )}
            {recurring && ed.mode === 'edit' && event?.source === 'local' && <p className="ed-hint">You choose which events to change when you save.</p>}
          </div>
        </div>

        <div className="ed-row">
          <IconPin />
          <div className="ed-fields"><input value={d.location} onChange={(e) => set('location', e.target.value)} placeholder="Add location" aria-label="Location" disabled={locked} /></div>
        </div>
        <div className="ed-row">
          <IconText />
          <div className="ed-fields"><textarea value={d.description} onChange={(e) => set('description', e.target.value)} placeholder="Add notes" rows={2} aria-label="Notes" disabled={locked} /></div>
        </div>

        <div className="ed-row">
          <span className="ed-cal-dot" />
          <div className="ed-fields">
            <select value={d.calendarId} onChange={(e) => set('calendarId', e.target.value)} aria-label="Calendar" disabled={locked}>
              {cals.map((c) => <option key={c.id} value={c.id}>{c.name}{c.source === 'google' ? ' (Google)' : ''}</option>)}
            </select>
          </div>
        </div>

        {error && <p className="ed-error" role="alert">{error}</p>}

        {askDelete && ed.occ && !recurring ? (
          <div className="ed-confirm">
            <span>Delete this event?</span>
            <div>
              <button type="button" className="btn btn--danger" onClick={() => { void api.deleteOccurrence(ed.occ!, 'all'); api.closeEditor(); }}>Delete</button>
              <button type="button" className="btn" onClick={() => setAskDelete(false)}>Keep</button>
            </div>
          </div>
        ) : (
          <div className="ed-foot">
            {ed.mode === 'edit' && !locked && <button type="button" className="btn btn--ghost btn--danger-text" onClick={() => (recurring ? void api.requestDelete(ed.occ!).then(() => api.closeEditor()) : setAskDelete(true))}><IconTrash /> Delete</button>}
            <span className="grow" />
            {event?.htmlLink && <a className="btn btn--ghost" href={event.htmlLink} target="_blank" rel="noreferrer noopener">Open in Google</a>}
            <button type="button" className="btn btn--ghost" onClick={api.closeEditor}>{dirty || ed.mode === 'new' ? 'Cancel' : 'Close'}</button>
            {!locked && <button type="submit" className="btn btn--primary" disabled={busy}>{ed.mode === 'new' ? 'Create' : 'Save'}</button>}
          </div>
        )}
      </form>
    </Popover>
  );
}
