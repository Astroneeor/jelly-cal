import { useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { exportBackup, exportIcs, importBackup, importIcs, MAX_IMPORT_BYTES } from '../io';
import type { Scope } from '../series';
import type { CalApi } from '../useCalendar';
import { IconChevD, IconX } from './icons';
import { listZones, offsetLabel, searchZones, zoneCity } from '../zones';
import { TimeInput } from './TimeInput';

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [onClose]);
  return (
    <>
      <div className="scrim scrim--dim" onPointerDown={onClose} />
      <div className="modal" role="dialog" aria-label={title}>
        <header><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close"><IconX /></button></header>
        {children}
      </div>
    </>
  );
}

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ['T', 'Go to today'], ['D / W / M / A', 'Day, week, month, agenda'], ['← → or J K', 'Previous / next'], ['C', 'New event'],
  ['G', 'Toggle jelly layer'], ['Drag', 'Pin a jelly block'], ['[', 'Toggle sidebar'], ['Delete / Backspace', 'Delete the open or selected event'], ['Ctrl/⌘ Z', 'Undo'], ['Ctrl/⌘ Enter', 'Save in editor'], ['Esc', 'Close or cancel'], ['?', 'This list'],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <dl className="keys">{SHORTCUTS.map(([k, v]) => <div key={k}><dt>{k.split(' ').map((x, i) => (/^(or|\/)$/.test(x) ? <span key={i} className="keys-or">{x}</span> : <kbd key={i}>{x}</kbd>))}</dt><dd>{v}</dd></div>)}</dl>
    </Modal>
  );
}

function download(name: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Outcome { readonly kind: 'ok' | 'error'; readonly text: string; readonly issues: readonly string[] }

/** Export and import of what is stored on this device. Google events stay in Google and are not part of either. */
function DataSection({ api }: { api: CalApi }) {
  const file = useRef<HTMLInputElement>(null);
  const local = api.calendars.filter((c) => c.source === 'local');
  const [into, setInto] = useState(() => (local.some((c) => c.id === api.defaultCalendar) ? api.defaultCalendar : local[0]?.id ?? 'local:personal'));
  const [out, setOut] = useState<Outcome | null>(null);
  const stamp = new Date().toISOString().slice(0, 10);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_IMPORT_BYTES) { setOut({ kind: 'error', text: 'That file is larger than 4 MB, so nothing was imported.', issues: [] }); return; }
    try {
      const text = await f.text();
      if (/\.json$/i.test(f.name) || text.trimStart().startsWith('{')) {
        const r = importBackup(text);
        if (!r.ok) { setOut({ kind: 'error', text: r.error, issues: [] }); return; }
        const n = api.importLocal(r.data.events, { calendars: r.data.calendars, jelly: r.data.jelly });
        setOut({ kind: 'ok', text: `Imported ${n.added + n.replaced} events (${n.replaced} replaced) and ${r.data.jelly.length} flexible tasks from the backup.`, issues: r.issues });
      } else {
        const r = importIcs(text, { zone: api.zone, calendarId: into, calendarIds: local.map((c) => c.id) });
        if (r.events.length === 0) { setOut({ kind: 'error', text: 'No events were imported.', issues: r.issues }); return; }
        const n = api.importLocal(r.events);
        setOut({ kind: 'ok', text: `Imported ${n.added + n.replaced} events${n.replaced ? ` (${n.replaced} replaced)` : ''}.`, issues: r.issues });
      }
    } catch { setOut({ kind: 'error', text: 'That file could not be read.', issues: [] }); }
  };

  return (
    <section className="set-data" aria-label="Your data">
      <h3>Your data</h3>
      <div className="set-row">
        <span>Export</span>
        <span className="set-pair">
          <button className="btn btn--sm" onClick={() => download(`jelly-calendar-${stamp}.ics`, exportIcs(api.localEvents, { nowMs: Date.now() }), 'text/calendar')}>Calendar (.ics)</button>
          <button className="btn btn--sm" onClick={() => download(`jelly-calendar-backup-${stamp}.json`, exportBackup({ events: api.localEvents, calendars: api.localCalendars, jelly: api.jelly, prefs: null }, Date.now()), 'application/json')}>Backup (.json)</button>
        </span>
      </div>
      <div className="set-row">
        <span>Import</span>
        <span className="set-pair">
          <select value={into} onChange={(e) => setInto(e.target.value)} aria-label="Import calendar events into">{local.map((c) => <option key={c.id} value={c.id}>into {c.name}</option>)}</select>
          <button className="btn btn--sm" onClick={() => file.current?.click()}>Choose file</button>
          <input ref={file} type="file" accept=".ics,.json,text/calendar,application/json" hidden aria-label="Import file" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        </span>
      </div>
      {out && (
        <div className={`set-out set-out--${out.kind}`} role="status">
          <p>{out.text}</p>
          {out.issues.length > 0 && <ul>{out.issues.map((i, k) => <li key={k}>{i}</li>)}</ul>}
        </div>
      )}
      <small>Reads .ics from other calendars and the .json backup made here. Events from connected Google calendars stay in Google and are not included. Importing a file again replaces events instead of copying them.</small>
    </section>
  );
}

/** Extra time zones: searchable add, reorder and remove. They show as extra hour gutters in day and week view. */
function ZonesSetting({ api }: { api: CalApi }) {
  const [q, setQ] = useState('');
  const all = useMemo(() => listZones(), []);
  const extras = api.prefs.extraZones;
  const results = q.trim() ? searchZones(q, all, [...extras, api.zone], 8) : [];
  const set = (z: readonly string[]) => api.setPrefs({ extraZones: z });
  const move = (i: number, d: -1 | 1) => { const n = [...extras]; const j = i + d; if (j < 0 || j >= n.length) return; [n[i], n[j]] = [n[j]!, n[i]!]; set(n); };
  const now = api.nowMs;
  return (
    <div className="set-zones" aria-label="Extra time zones">
      <span className="set-zones-h">Extra time zones <small>Shown beside the hours in day and week view. Your own zone ({zoneCity(api.zone)}) stays the main one.</small></span>
      <ul className="zl">
        {extras.map((z, i) => (
          <li key={z} data-zone={z}>
            <span className="zl-name"><b>{zoneCity(z)}</b><small>{z} · {offsetLabel(z, now)}</small></span>
            <button type="button" className="icon-btn icon-btn--sm zl-up" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${zoneCity(z)} earlier`}><IconChevD /></button>
            <button type="button" className="icon-btn icon-btn--sm zl-down" onClick={() => move(i, 1)} disabled={i === extras.length - 1} aria-label={`Move ${zoneCity(z)} later`}><IconChevD /></button>
            <button type="button" className="icon-btn icon-btn--sm" onClick={() => set(extras.filter((x) => x !== z))} aria-label={`Remove ${zoneCity(z)}`}><IconX /></button>
          </li>
        ))}
      </ul>
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Add a zone: London, Tokyo, America/Denver" aria-label="Search time zones" />
      {results.length > 0 && (
        <ul className="zl zl--results" role="listbox" aria-label="Matching time zones">
          {results.map((z) => (
            <li key={z}><button type="button" role="option" aria-selected="false" onClick={() => { set([...extras, z]); setQ(''); }}><b>{zoneCity(z)}</b><small>{z} · {offsetLabel(z, now)}</small></button></li>
          ))}
        </ul>
      )}
      {q.trim() && results.length === 0 && <small className="zl-none">No zone matches "{q}".</small>}
    </div>
  );
}

export function Settings({ api, onClose }: { api: CalApi; onClose: () => void }) {
  const p = api.prefs;
  const zones = listZones();
  const zoneList = zones.includes(p.zone) ? zones : [p.zone, ...zones];
  const seg = <T extends string | number | boolean>(value: T, opts: readonly [T, string][], on: (v: T) => void, label: string) => (
    <div className="seg" role="radiogroup" aria-label={label}>{opts.map(([v, l]) => <button key={String(v)} role="radio" aria-checked={v === value} className={v === value ? 'is-on' : ''} onClick={() => on(v)}>{l}</button>)}</div>
  );
  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="set">
        <div className="set-row"><span>Theme</span>{seg(p.theme, [['dark', 'Dark'], ['light', 'Light']], (v) => api.setPrefs({ theme: v }), 'Theme')}</div>
        <div className="set-row"><span>Time format</span>{seg(p.hour12, [[false, '24-hour'], [true, '12-hour']], (v) => api.setPrefs({ hour12: v }), 'Time format')}</div>
        <div className="set-row"><span>Week starts</span>{seg<0 | 1>(p.weekStart, [[1, 'Monday'], [0, 'Sunday']], (v) => api.setPrefs({ weekStart: v }), 'Week starts')}</div>
        <label><span>Time zone</span>
          <select value={p.zone} onChange={(e) => api.setPrefs({ zone: e.target.value })}>{zoneList.map((z) => <option key={z}>{z}</option>)}</select>
        </label>
        <ZonesSetting api={api} />
        <div className="set-row"><span>Jelly window</span>
          <span className="set-pair"><TimeInput value={p.workStart} hour12={p.hour12} onChange={(v) => api.setPrefs({ workStart: v })} label="Jelly window start" up /> to <TimeInput value={p.workEnd} hour12={p.hour12} onChange={(v) => api.setPrefs({ workEnd: v })} label="Jelly window end" up /></span>
        </div>
        <label><span>Default calendar</span>
          <select value={p.defaultCalendarId} onChange={(e) => api.setPrefs({ defaultCalendarId: e.target.value })}>{api.calendars.filter((c) => !c.readOnly).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <DataSection api={api} />
        <div className="set-foot">
          <button className="btn" onClick={() => { api.loadSample(); onClose(); }}>Add sample events</button>
          <small>Stored in {api.storageKind === 'indexeddb' ? 'this browser (IndexedDB)' : api.storageKind === 'localstorage' ? 'this browser (localStorage)' : 'memory only: it will be lost on reload'}.</small>
        </div>
      </div>
    </Modal>
  );
}

const SCOPES: readonly [Scope, string][] = [['this', 'This event'], ['following', 'This and following events'], ['all', 'All events']];

/** "Which events?" for a repeating event: this one, this and the ones after it, or the whole series. */
export function ScopeDialog({ api }: { api: CalApi }) {
  const ask = api.scopeAsk!;
  const [scope, setScope] = useState<Scope>('this');
  const verb = ask.kind === 'delete' ? 'Delete' : ask.kind === 'move' ? 'Move' : 'Save';
  const close = () => api.answerScope(null);
  return (
    <Modal title={ask.title} onClose={close}>
      <form className="scope" onSubmit={(e) => { e.preventDefault(); api.answerScope(scope); }}>
        <div role="radiogroup" aria-label={ask.kind === 'delete' ? 'Delete which events' : 'Change which events'}>
          {SCOPES.map(([v, l]) => (
            <label key={v} className={`scope-opt${scope === v ? ' is-on' : ''}`}>
              <input type="radio" name="scope" value={v} checked={scope === v} onChange={() => setScope(v)} autoFocus={v === 'this'} />
              <span className="scope-dot" aria-hidden="true" />{l}
            </label>
          ))}
        </div>
        <footer><button type="button" className="btn btn--ghost" onClick={close}>Cancel</button><button type="submit" className={`btn ${ask.kind === 'delete' ? 'btn--danger' : 'btn--primary'}`}>{verb}</button></footer>
      </form>
    </Modal>
  );
}
