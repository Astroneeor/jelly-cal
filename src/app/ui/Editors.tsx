/** Event editor, jelly editor, and the small decision dialogs (recurring scope, conflict, confirm, shortcuts). */
import { useState } from 'react';
import type { ApiEvent, EventPatch, Scope } from '../../api/types';
import { addDays, durationLabel, hhmmToMin, instantAt, localDateOf, minToHhmm, timeLabel, wallMinutes } from '../../cal/dates';
import type { Draft } from '../../cal/editing';
import { windowLabel } from '../../cal/jelly';
import type { JellyWindow } from '../../cal/model';
import { ICal, IClock, IExternal, ILock, IMapPin, IPin, ITrash, ICheck } from '../../design/icons';
import { Mascot } from '../../design/Mascot';
import { DURATIONS, relDay, type JellyItem } from '../logic';
import type { ConflictAsk, ScopeAsk, Store } from '../store';
import { Dialog } from './Dialog';
import { jellyStyle } from './jellyDrag';
import { TimeInput } from './TimeInput';

// ------------------------------------------------------------------ event editor

export function EventEditor({ store }: { store: Store }) {
  const ed = store.editor!;
  const [d, setD] = useState<Draft>(ed.draft);
  const [busy, setBusy] = useState(false);
  const occ = ed.occ;
  const ev = occ?.event as ApiEvent | undefined;
  const cal = store.calById.get(d.calendarId);
  const ro = !!ev && (!!ev.readOnly || !!store.calById.get(ev.calendarId)?.readOnly);
  const locked = ro || store.readOnly;
  const writable = store.calViews.filter((c) => !c.readOnly && (c.selected || c.id === d.calendarId));
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  const hour12 = store.prefs.hour12;

  const save = async () => {
    setBusy(true);
    const ok = ed.mode === 'new' ? await store.createEvent(d) : await store.saveEvent(occ!, d);
    setBusy(false);
    if (ok) store.closeEditor();
  };
  const remove = async () => {
    setBusy(true);
    const ok = await store.deleteEvent(occ!);
    setBusy(false);
    if (ok) store.closeEditor();
  };
  const setStartTime = (t: string) => {
    const len = hhmmToMin(d.endTime) - hhmmToMin(d.startTime);
    const end = hhmmToMin(t) + (len > 0 ? len : 60);
    set({ startTime: t, endTime: minToHhmm(Math.min(end, 1439)) });
  };

  return (
    <Dialog title={ed.mode === 'new' ? 'New event' : ro ? 'Event' : 'Edit event'} onClose={store.closeEditor} anchor={ed.anchor} labelHidden testId="event-editor">
      <form className={`editor hue-${cal?.hue ?? 'lav'}`} onSubmit={(e) => { e.preventDefault(); if (!locked) void save(); }}>
        <div className="editor-title-row">
          <span className="editor-swatch" aria-hidden="true" />
          <input className="editor-title" data-autofocus aria-label="Title" placeholder={ed.mode === 'new' ? 'Add a title' : '(No title)'} value={d.title} onChange={(e) => set({ title: e.target.value })} readOnly={locked} />
        </div>
        {ro ? <p className="editor-note"><ILock /> {cal?.name ?? 'This calendar'} is read-only.</p> : null}
        {ev?.recurringEventId ? <p className="editor-note">Repeats. The series is managed in Google; saving asks which events to change.</p> : null}

        <div className="editor-grid">
          <span className="editor-ic" aria-hidden="true"><IClock /></span>
          <div className="editor-when">
            <div className="row">
              <input className="input" type="date" aria-label="Start date" value={d.startDate} disabled={locked} onChange={(e) => { const nd = e.target.value; if (!nd) return; const span = Math.max(0, (Date.parse(d.endDate) - Date.parse(d.startDate)) / 86400000); set({ startDate: nd, endDate: addDays(nd, span) }); }} />
              {!d.allDay ? <TimeInput label="Start time" value={d.startTime} onChange={setStartTime} hour12={hour12} disabled={locked} /> : null}
            </div>
            <div className="row">
              <input className="input" type="date" aria-label="End date" value={d.endDate} disabled={locked} onChange={(e) => e.target.value && set({ endDate: e.target.value })} />
              {!d.allDay ? <TimeInput label="End time" value={d.endTime} onChange={(t) => set({ endTime: t })} hour12={hour12} disabled={locked} up /> : null}
            </div>
            <label className="switch small"><input type="checkbox" checked={d.allDay} disabled={locked} onChange={(e) => set({ allDay: e.target.checked })} /><span className="track" /> All day</label>
          </div>

          <span className="editor-ic" aria-hidden="true"><ICal /></span>
          {locked ? <span className="editor-static">{cal?.name}</span> : (
            <select className="select" aria-label="Calendar" value={d.calendarId} onChange={(e) => set({ calendarId: e.target.value })} disabled={ed.mode === 'edit' && !!ev?.recurringEventId}>
              {writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}

          <span className="editor-ic" aria-hidden="true"><IMapPin /></span>
          <input className="input" aria-label="Location" placeholder="Add a location" value={d.location} readOnly={locked} onChange={(e) => set({ location: e.target.value })} />

          <span className="editor-ic" aria-hidden="true" />
          <textarea className="textarea" aria-label="Description" placeholder="Notes" value={d.description} readOnly={locked} onChange={(e) => set({ description: e.target.value })} rows={3} />
        </div>

        <div className="actions editor-actions">
          {ev?.htmlLink ? <a className="btn btn-ghost btn-sm" href={ev.htmlLink} target="_blank" rel="noopener noreferrer"><IExternal /> Open in Google</a> : null}
          <span className="grow" />
          {ed.mode === 'edit' && !locked ? <button type="button" className="btn btn-danger" onClick={() => void remove()} disabled={busy}><ITrash /> Delete</button> : null}
          {!locked ? <button type="submit" className="btn btn-primary" disabled={busy} data-testid="editor-save">{busy ? 'Saving…' : ed.mode === 'new' ? 'Create' : 'Save'}</button> : <button type="button" className="btn" onClick={store.closeEditor}>Close</button>}
        </div>
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------------------ jelly editor

export function JellyEditor({ store, item, anchor, onClose }: { store: Store; item: JellyItem; anchor: DOMRect | null; onClose: () => void }) {
  const live = store.itemByKey.get(item.key) ?? item;
  const [title, setTitle] = useState(live.title);
  const [custom, setCustom] = useState(!DURATIONS.includes(live.durationMin));
  const [cal, setCal] = useState(store.defaultCal ?? '');
  const block = live.date ? store.jellyByDate.get(live.date)?.blocks.find((b) => b.taskId === live.key) : undefined;
  const unplaced = live.date ? store.jellyByDate.get(live.date)?.unplaced.find((u) => u.taskId === live.key) : undefined;
  const win: JellyWindow = live.window ?? { kind: 'work' };
  const writable = store.calViews.filter((c) => !c.readOnly && c.selected);
  const zone = store.zone;
  const ro = store.readOnly;

  return (
    <Dialog title={live.kind === 'task' ? 'Google task' : 'Jelly block'} onClose={onClose} anchor={anchor ? { left: anchor.left, right: anchor.right, top: anchor.top, bottom: anchor.bottom } : null} testId="jelly-editor" labelHidden>
      <div className="jelly-ed">
        <div className="jelly-ed-head">
          <span className="jb-swatch" style={jellyStyle(live.key)} aria-hidden="true" />
          {live.kind === 'own'
            ? <input className="editor-title" aria-label="Title" value={title} readOnly={ro} onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title.trim() && title !== live.title) void store.updateItem(live, { title: title.trim() }); }} />
            : <h3 className="editor-title static">{live.title}</h3>}
        </div>
        <p className="muted small">
          {live.kind === 'task' ? <>From Google Tasks{live.listId ? ` · ${store.taskLists.find((l) => l.id === live.listId)?.title ?? ''}` : ''}. Duration and placement live in Jellytime only.</> : 'Your own flexible task.'}
        </p>
        {live.notes ? <p className="jelly-notes">{live.notes}</p> : null}
        <p className="jelly-place" role="status">
          {block ? <>Settles {relDay(live.date!, store.today).toLowerCase()} at <b className="mono">{timeLabel(block.startMs, zone, store.prefs.hour12)}–{timeLabel(block.endMs, zone, store.prefs.hour12)}</b>{block.pinned ? ' (held there)' : ''}{block.bumped ? ', nudged to the nearest gap' : ''}.</>
            : unplaced ? <>No room on {relDay(live.date!, store.today).toLowerCase()}: {unplaced.reason.toLowerCase()}.</>
            : live.date ? <>On {relDay(live.date, store.today).toLowerCase()}.</> : <>No day yet: it waits in the tray. Drag it onto a day, or pick one below.</>}
        </p>

        <fieldset className="jelly-field">
          <legend className="label">Duration</legend>
          <div className="chips">
            {DURATIONS.map((m) => <button type="button" key={m} className="chip" aria-pressed={!custom && live.durationMin === m} disabled={ro} onClick={() => { setCustom(false); void store.updateItem(live, { durationMin: m }); }}>{durationLabel(m)}</button>)}
            <button type="button" className="chip" aria-pressed={custom} disabled={ro} onClick={() => setCustom(true)}>Other</button>
          </div>
          {custom ? (
            <label className="inline-field"><input className="input mono" type="number" min={5} max={600} step={5} defaultValue={live.durationMin} disabled={ro} onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (v >= 5 && v <= 600 && v !== live.durationMin) void store.updateItem(live, { durationMin: v }); }} /> minutes</label>
          ) : null}
        </fieldset>

        <fieldset className="jelly-field">
          <legend className="label">When it may settle</legend>
          <div className="chips">
            <button type="button" className="chip" aria-pressed={win.kind === 'work'} disabled={ro} onClick={() => void store.updateItem(live, { window: null })}>Work hours</button>
            <button type="button" className="chip" aria-pressed={win.kind === 'anytime'} disabled={ro} onClick={() => void store.updateItem(live, { window: { kind: 'anytime' } })}>Anytime</button>
            <button type="button" className="chip" aria-pressed={win.kind === 'custom'} disabled={ro} onClick={() => void store.updateItem(live, { window: { kind: 'custom', from: win.kind === 'custom' ? win.from : '18:00', to: win.kind === 'custom' ? win.to : '22:00' } })}>Between…</button>
          </div>
          {win.kind === 'custom' ? (
            <div className="row">
              <TimeInput label="From" value={win.from} hour12={store.prefs.hour12} disabled={ro} onChange={(t) => void store.updateItem(live, { window: { kind: 'custom', from: t, to: win.to } })} />
              <TimeInput label="To" value={win.to} hour12={store.prefs.hour12} disabled={ro} onChange={(t) => void store.updateItem(live, { window: { kind: 'custom', from: win.from, to: t } })} />
            </div>
          ) : <p className="muted small">{windowLabel(win, store.prefs.workStart, store.prefs.workEnd)}</p>}
        </fieldset>

        <fieldset className="jelly-field">
          <legend className="label">Day</legend>
          <div className="row">
            <input className="input" type="date" aria-label="Day" value={live.date ?? ''} disabled={ro} onChange={(e) => void store.updateItem(live, { date: e.target.value || null, pinMin: null })} />
            {live.date ? <button type="button" className="btn btn-sm btn-ghost" disabled={ro} onClick={() => void store.updateItem(live, { date: null, pinMin: null })}>Back to tray</button> : null}
            {live.pinMin !== undefined ? <button type="button" className="btn btn-sm btn-ghost" disabled={ro} onClick={() => void store.updateItem(live, { pinMin: null })}>Let it float</button> : null}
          </div>
        </fieldset>

        <div className="pin-box">
          <div className="pin-row">
            <select className="select" aria-label="Calendar to pin to" value={cal} onChange={(e) => setCal(e.target.value)} disabled={ro || writable.length === 0}>
              {writable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="button" className="btn btn-primary" disabled={ro || !cal} data-testid="jelly-commit" onClick={async () => { const ok = await store.commitItem(live, block ? { startMs: block.startMs, endMs: block.endMs } : undefined, cal); if (ok) onClose(); }}>
              <IPin /> Pin to calendar
            </button>
          </div>
          <p className="muted small">Pinning makes a real Google Calendar event {block ? `at ${timeLabel(block.startMs, zone, store.prefs.hour12)}` : live.date ? 'on that day' : 'today at 9:00'} and marks this block done.</p>
        </div>

        <div className="actions">
          <button type="button" className="btn btn-ghost" disabled={ro} onClick={() => { void store.updateItem(live, { done: true }); onClose(); }}><ICheck /> Mark done</button>
          <span className="grow" />
          {live.kind === 'own' ? <button type="button" className="btn btn-danger" disabled={ro} onClick={() => { void store.deleteItem(live); onClose(); }}><ITrash /> Delete</button> : null}
        </div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ scope

export function ScopeDialog({ ask }: { ask: ScopeAsk }) {
  const [scope, setScope] = useState<Scope>('this');
  const verb = ask.kind === 'delete' ? 'Delete' : ask.kind === 'move' ? 'Move' : 'Change';
  return (
    <Dialog title={`${verb} a repeating event`} onClose={() => ask.resolve(null)} testId="scope-dialog">
      <p className="muted">“{ask.title}” repeats. Which events should this apply to?</p>
      <div className="radio-list" role="radiogroup" aria-label="Which events">
        {([['this', 'This event'], ['following', 'This and following events'], ['all', 'All events in the series']] as [Scope, string][]).map(([v, l]) => (
          <label key={v} className={`radio ${scope === v ? 'on' : ''}`}>
            <input type="radio" name="scope" value={v} checked={scope === v} onChange={() => setScope(v)} />
            <span className="radio-dot" aria-hidden="true" /> {l}
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" className="btn btn-ghost" onClick={() => ask.resolve(null)}>Cancel</button>
        <button type="button" className={`btn ${ask.kind === 'delete' ? 'btn-danger' : 'btn-primary'}`} onClick={() => ask.resolve(scope)} data-testid="scope-ok">{verb}</button>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ conflict (412)

function describe(e: Pick<ApiEvent, 'title' | 'allDay' | 'start' | 'end' | 'location'>, zone: string, hour12: boolean): { title: string; when: string; where?: string } {
  if (e.allDay) return { title: e.title, when: `${relDay(e.start, localDateOf(Date.now(), zone))}, all day`, ...(e.location ? { where: e.location } : {}) };
  const s = Date.parse(e.start);
  const en = Date.parse(e.end);
  return { title: e.title, when: `${relDay(localDateOf(s, zone), localDateOf(Date.now(), zone))}, ${timeLabel(s, zone, hour12)} – ${timeLabel(en, zone, hour12)}`, ...(e.location ? { where: e.location } : {}) };
}

export function ConflictDialog({ ask, store }: { ask: ConflictAsk; store: Store }) {
  const theirs = describe(ask.current, store.zone, store.prefs.hour12);
  const mine = describe({ ...ask.base, ...(ask.mine as EventPatch) } as ApiEvent, store.zone, store.prefs.hour12);
  const changed = (k: 'title' | 'when' | 'where') => theirs[k] !== mine[k];
  return (
    <Dialog title="Changed in Google meanwhile" onClose={() => ask.resolve(null)} wide testId="conflict-dialog">
      <div className="conflict-intro">
        <Mascot mood="oops" hue="peach" size={64} />
        <p className="muted">Someone (maybe you, on another device) changed this event in Google after Jellytime loaded it. Nothing was overwritten. Pick the version to keep.</p>
      </div>
      <div className="conflict-cols">
        <section className="conflict-card theirs" aria-label="Version in Google now">
          <h3>In Google now</h3>
          <p className={changed('title') ? 'diff' : ''}><b>{theirs.title}</b></p>
          <p className={`mono ${changed('when') ? 'diff' : ''}`}>{theirs.when}</p>
          {theirs.where ? <p className={changed('where') ? 'diff' : ''}>{theirs.where}</p> : null}
        </section>
        <section className="conflict-card mine" aria-label="Your change">
          <h3>Your change</h3>
          <p className={changed('title') ? 'diff' : ''}><b>{mine.title}</b></p>
          <p className={`mono ${changed('when') ? 'diff' : ''}`}>{mine.when}</p>
          {mine.where ? <p className={changed('where') ? 'diff' : ''}>{mine.where}</p> : null}
        </section>
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={() => ask.resolve('theirs')} data-testid="conflict-theirs">Keep Google’s version</button>
        <button type="button" className="btn btn-primary" onClick={() => ask.resolve('mine')} data-testid="conflict-mine">Use my change</button>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------ confirm and shortcuts

export function ConfirmDialog({ title, body, confirm, danger, requireText, onConfirm, onClose }: { title: string; body: React.ReactNode; confirm: string; danger?: boolean; requireText?: string; onConfirm: () => void | Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ok = !requireText || text.trim().toLowerCase() === requireText.toLowerCase();
  return (
    <Dialog title={title} onClose={onClose} testId="confirm-dialog">
      <div className="muted confirm-body">{body}</div>
      {requireText ? <label className="field"><span>Type “{requireText}” to confirm</span><input className="input" value={text} onChange={(e) => setText(e.target.value)} data-autofocus autoComplete="off" /></label> : null}
      <div className="actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={!ok || busy} onClick={async () => { setBusy(true); await onConfirm(); setBusy(false); }} data-testid="confirm-ok">{confirm}</button>
      </div>
    </Dialog>
  );
}

export const SHORTCUTS: readonly [string, string][] = [
  ['T', 'Go to today'], ['D', 'Day view'], ['X', '3-day view'], ['W', 'Week view'], ['M', 'Month view'], ['A', 'Agenda'],
  ['← → or J K', 'Previous / next'], ['C', 'New event'], ['G', 'Show or hide jelly blocks'], ['[', 'Show or hide the sidebar'], [']', 'Show or hide the jelly tray'],
  ['Ctrl/⌘ Z', 'Undo'], ['Delete', 'Delete the focused event'], ['?', 'This list'],
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} testId="help-dialog">
      <dl className="shortcuts">
        {SHORTCUTS.map(([k, v]) => <div key={k}><dt>{k.split(' ').map((p, i) => (p === 'or' ? <span key={i} className="muted"> or </span> : <kbd key={i}>{p}</kbd>))}</dt><dd>{v}</dd></div>)}
      </dl>
    </Dialog>
  );
}

