import { useEffect, useState, useSyncExternalStore } from 'react';
import { draftFromRange } from './editing';
import { dayStartMs, isoWeek, rangeTitle, shortDate, weekdayShort } from './dates';
import type { View } from './model';
import { useCalendar } from './useCalendar';
import type { CalApi } from './useCalendar';
import { AgendaView } from './ui/AgendaView';
import { ScopeDialog, Settings, Shortcuts } from './ui/Dialogs';
import { EventEditor } from './ui/EventEditor';
import { IconAlert, IconChevL, IconChevR, IconJelly, IconMenu, IconOffline, IconPlus, IconX } from './ui/icons';
import { JellyEditor } from './ui/JellyEditor';
import { useJellyDrag } from './ui/jellyDrag';
import { JellyTray } from './ui/JellyTray';
import { MonthView } from './ui/MonthView';
import { Sidebar } from './ui/Sidebar';
import { TimeGrid } from './ui/TimeGrid';

const PHONE = '(max-width: 759px)';
function usePhone(): boolean {
  return useSyncExternalStore((cb) => { const m = window.matchMedia(PHONE); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); }, () => window.matchMedia(PHONE).matches);
}

const VIEWS: readonly [View, string, string][] = [['day', 'Day', 'D'], ['week', 'Week', 'W'], ['month', 'Month', 'M'], ['agenda', 'Agenda', 'A']];

function Toolbar({ api, phone, onMenu }: { api: CalApi; phone: boolean; onMenu: () => void }) {
  const view = api.view;
  const views = phone ? VIEWS.filter(([v]) => v !== 'week') : VIEWS;
  const title = phone && view === 'day' ? `${weekdayShort(api.date)}, ${shortDate(api.date)}` : rangeTitle(api.date, view, api.prefs.weekStart);
  const newEvent = () => {
    const now = Date.now();
    const start = Math.ceil(now / 900_000) * 900_000 + 900_000;
    const base = api.dates.includes(api.today) ? start : dayStartMs(api.date, api.zone) + 9 * 3_600_000;
    api.openNew(draftFromRange(base, base + 3_600_000, false, api.zone, api.defaultCalendar), null);
  };
  return (
    <header className="bar">
      <button className="icon-btn" onClick={onMenu} aria-label="Toggle sidebar" title="Sidebar ["><IconMenu /></button>
      <h1 className="bar-title" aria-live="polite" onClick={phone ? api.toToday : undefined}>{title}{(view === 'week' || view === 'day') && <small>W{isoWeek(api.date)}</small>}</h1>
      <div className="bar-nav">
        <button className="btn btn--sm" onClick={api.toToday} title="Today (T)">Today</button>
        <button className="icon-btn" onClick={() => api.go(-1)} aria-label="Previous" title="Previous (←)"><IconChevL /></button>
        <button className="icon-btn" onClick={() => api.go(1)} aria-label="Next" title="Next (→)"><IconChevR /></button>
      </div>
      <span className="grow" />
      <button className={`btn btn--sm btn--toggle${api.prefs.jelly ? ' is-on' : ''}`} onClick={() => api.setPrefs({ jelly: !api.prefs.jelly })} aria-pressed={api.prefs.jelly} title="Jelly layer (G)">
        <IconJelly /><span className="hide-narrow"> Jelly</span>
      </button>
      <div className="seg" role="radiogroup" aria-label="View">
        {views.map(([v, l, k]) => <button key={v} role="radio" aria-checked={view === v} className={view === v ? 'is-on' : ''} onClick={() => api.setPrefs({ view: v })} title={`${l} (${k})`}>{l}</button>)}
      </div>
      <button className="btn btn--primary btn--sm hide-phone" onClick={newEvent}><IconPlus /> New</button>
      <button className="fab" onClick={newEvent} aria-label="New event"><IconPlus /></button>
    </header>
  );
}

function Notices({ api }: { api: CalApi }) {
  const n = api.gsnap?.notice;
  if (!n) return null;
  return (
    <div className={`notice notice--${n.kind}`} role="status">
      {api.gsnap?.offline ? <IconOffline /> : <IconAlert />}
      <span>{n.text}</span>
      {n.action === 'reconnect' && <button className="btn btn--sm" onClick={() => void api.google.sync?.connect()}>Reconnect</button>}
      {n.action === 'retry' && <button className="btn btn--sm" onClick={() => void api.google.sync?.refresh(true)}>Retry</button>}
      <button className="icon-btn icon-btn--sm" onClick={() => api.google.sync?.dismissNotice()} aria-label="Dismiss"><IconX /></button>
    </div>
  );
}

export function App() {
  const api = useCalendar();
  const phone = usePhone();
  const [help, setHelp] = useState(false);
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState(false);
  const [jellyEdit, setJellyEdit] = useState<{ id: string; rect: DOMRect } | null>(null);
  const dnd = useJellyDrag(api);

  const sidebarOpen = phone ? menu : api.prefs.sidebar;
  const toggleSidebar = () => (phone ? setMenu((m) => !m) : api.setPrefs({ sidebar: !api.prefs.sidebar }));

  // phone: week is not offered
  useEffect(() => { if (phone && api.view === 'week') api.setPrefs({ view: 'day' }); }, [phone]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      // Never act on keys meant for a field: typing, caret movement and Backspace in text all stay with the field.
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); api.undo(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!settings && !help && !api.scopeAsk && (e.key === 'Delete' || e.key === 'Backspace')) {
        // The open editor's event, else the open jelly block, else the selected event.
        const occ = api.editor?.mode === 'edit' ? api.editor.occ : api.editor ? null : api.occurrences.find((o) => o.event.id === api.selected) ?? null;
        if (occ && !occ.event.readOnly) { e.preventDefault(); void api.requestDelete(occ); api.closeEditor(); api.setSelected(null); return; }
        if (!api.editor && jellyEdit) { e.preventDefault(); api.removeJelly(jellyEdit.id); setJellyEdit(null); return; }
      }
      if (api.editor || settings || help || jellyEdit || api.scopeAsk) { if (e.key === '?' ) setHelp(true); return; }
      const k = e.key;
      const views: Record<string, View> = { d: 'day', w: 'week', m: 'month', a: 'agenda' };
      if (k === 't') api.toToday();
      else if (k.toLowerCase() in views && k.length === 1) { const v = views[k.toLowerCase()]!; if (!(phone && v === 'week')) api.setPrefs({ view: v }); }
      else if (k === 'ArrowLeft' || k === 'k') api.go(-1);
      else if (k === 'ArrowRight' || k === 'j') api.go(1);
      else if (k === 'c') {
        e.preventDefault();
        const base = api.dates.includes(api.today) ? Math.ceil(Date.now() / 900_000) * 900_000 + 900_000 : dayStartMs(api.date, api.zone) + 9 * 3_600_000;
        api.openNew(draftFromRange(base, base + 3_600_000, false, api.zone, api.defaultCalendar), null);
      }
      else if (k === 'g') api.setPrefs({ jelly: !api.prefs.jelly });
      else if (k === '[') toggleSidebar();
      else if (k === '?') setHelp(true);
      else if (k === 'Escape') api.setSelected(null);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  // keep a date change on phone from leaving the drawer open
  useEffect(() => { setMenu(false); }, [api.date]);

  if (!api.ready) return <div className="boot" aria-busy="true" />;

  return (
    <div className={`app${sidebarOpen ? ' has-side' : ''}${phone ? ' is-phone' : ''}`}>
      <Sidebar api={api} onSettings={() => { setSettings(true); setMenu(false); }} onJelly={(id, rect) => setJellyEdit({ id, rect })} />
      {phone && sidebarOpen && <div className="side-scrim" onPointerDown={() => setMenu(false)} />}
      <main className="main">
        <Toolbar api={api} phone={phone} onMenu={toggleSidebar} />
        <Notices api={api} />
        <JellyTray api={api} dnd={dnd} onEdit={(id, rect) => setJellyEdit({ id, rect })} />
        <div className="stage">
          {api.view === 'month' ? <MonthView api={api} /> : api.view === 'agenda' ? <AgendaView api={api} /> : <TimeGrid api={api} dnd={dnd} onJellyClick={(id, rect) => setJellyEdit({ id, rect })} />}
          {!api.hasEvents && !api.gsnap?.events.length && (api.view === 'week' || api.view === 'day') && (
            <div className="empty" aria-hidden={false}>
              <b>Nothing here yet</b>
              <span>Click or drag on the grid to add an event, or</span>
              <button className="btn btn--sm" onClick={api.loadSample}>Add sample events</button>
            </div>
          )}
        </div>
      </main>
      {api.editor && <EventEditor key={`${api.editor.occ?.key ?? 'new'}-${api.editor.mode}-${api.editor.draft.startDate}-${api.editor.draft.startTime}`} api={api} />}
      {jellyEdit && !api.editor && <JellyEditor api={api} id={jellyEdit.id} anchor={jellyEdit.rect} onClose={() => setJellyEdit(null)} />}
      {dnd.ghost}
      {api.scopeAsk && <ScopeDialog key={api.scopeAsk.kind} api={api} />}
      {help && <Shortcuts onClose={() => setHelp(false)} />}
      {settings && <Settings api={api} onClose={() => setSettings(false)} />}
      <div className="toasts" aria-live="polite">
        {api.toasts.map((t) => (
          <div key={t.id} className={`toast toast--${t.kind}`}>
            <span>{t.text}</span>
            {t.undo && <button onClick={() => { t.undo!(); api.dismissToast(t.id); }}>Undo</button>}
            <button className="toast-x" onClick={() => api.dismissToast(t.id)} aria-label="Dismiss"><IconX /></button>
          </div>
        ))}
      </div>
    </div>
  );
}
