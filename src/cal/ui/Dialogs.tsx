import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import type { Scope } from '../series';
import type { CalApi } from '../useCalendar';
import { IconX } from './icons';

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
  ['G', 'Toggle jelly layer'], ['[', 'Toggle sidebar'], ['Delete', 'Delete selected event'], ['Ctrl/⌘ Z', 'Undo'], ['Ctrl/⌘ Enter', 'Save in editor'], ['Esc', 'Close or cancel'], ['?', 'This list'],
];

export function Shortcuts({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <dl className="keys">{SHORTCUTS.map(([k, v]) => <div key={k}><dt>{k.split(' ').map((x, i) => (/^(or|\/)$/.test(x) ? <span key={i} className="keys-or">{x}</span> : <kbd key={i}>{x}</kbd>))}</dt><dd>{v}</dd></div>)}</dl>
    </Modal>
  );
}

export function Settings({ api, onClose }: { api: CalApi; onClose: () => void }) {
  const p = api.prefs;
  const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return [p.zone]; } })();
  const zoneList = zones.includes(p.zone) ? zones : [p.zone, ...zones];
  const seg = <T extends string | number | boolean>(value: T, opts: readonly [T, string][], on: (v: T) => void, label: string) => (
    <div className="seg" role="radiogroup" aria-label={label}>{opts.map(([v, l]) => <button key={String(v)} role="radio" aria-checked={v === value} className={v === value ? 'is-on' : ''} onClick={() => on(v)}>{l}</button>)}</div>
  );
  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="set">
        <label><span>Theme</span>{seg(p.theme, [['dark', 'Dark'], ['light', 'Light']], (v) => api.setPrefs({ theme: v }), 'Theme')}</label>
        <label><span>Time format</span>{seg(p.hour12, [[false, '24-hour'], [true, '12-hour']], (v) => api.setPrefs({ hour12: v }), 'Time format')}</label>
        <label><span>Week starts</span>{seg<0 | 1>(p.weekStart, [[1, 'Monday'], [0, 'Sunday']], (v) => api.setPrefs({ weekStart: v }), 'Week starts')}</label>
        <label><span>Time zone</span>
          <select value={p.zone} onChange={(e) => api.setPrefs({ zone: e.target.value })}>{zoneList.map((z) => <option key={z}>{z}</option>)}</select>
        </label>
        <label><span>Jelly window</span>
          <span className="set-pair"><input type="time" value={p.workStart} onChange={(e) => e.target.value && api.setPrefs({ workStart: e.target.value })} aria-label="Jelly window start" /> to <input type="time" value={p.workEnd} onChange={(e) => e.target.value && api.setPrefs({ workEnd: e.target.value })} aria-label="Jelly window end" /></span>
        </label>
        <label><span>Default calendar</span>
          <select value={p.defaultCalendarId} onChange={(e) => api.setPrefs({ defaultCalendarId: e.target.value })}>{api.calendars.filter((c) => !c.readOnly).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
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
