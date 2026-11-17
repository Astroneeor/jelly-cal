/** App state: local events and prefs (persisted), Google events (via GoogleSync), derived occurrences, jelly layout and undo. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { addDays, dayStartMs, localDateOf, navigate, visibleDates, visibleRange } from './dates';
import { buildEvent, type Draft } from './editing';
import { createGoogle, type GoogleWiring } from './google';
import { GoogleApiError } from './google/types';
import { gcalCalendarId } from './google/mapping';
import { jellyBounds, solveJellyDay, type JellyDay } from './jelly';
import { LOCAL_CALENDARS, type CalEvent, type CalendarInfo, type JellyTask, type Occurrence, type Prefs, type View } from './model';
import { expandAll } from './recurrence';
import { emptyPersisted, openStorage, type CalStorage } from './storage';

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function defaultPrefs(): Prefs {
  const hc = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
  return {
    view: typeof window !== 'undefined' && window.matchMedia('(max-width: 759px)').matches ? 'day' : 'week',
    theme: 'dark', weekStart: 1, hour12: hc === 'h12' || hc === 'h11', zone: browserZone(), sidebar: true, jelly: true,
    workStart: '08:00', workEnd: '20:00', hiddenCalendars: [], defaultCalendarId: 'local:personal',
  };
}

export const newId = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);

export interface Toast { readonly id: number; readonly text: string; readonly kind: 'info' | 'error'; readonly undo?: () => void }

export interface EditorState {
  readonly mode: 'new' | 'edit';
  readonly draft: Draft;
  readonly occ: Occurrence | null;
  /** Anchor rectangle (viewport coords) the popover opens beside; null centres it. */
  readonly anchor: { left: number; top: number; right: number; bottom: number } | null;
}

export type CalApi = ReturnType<typeof useCalendar>;

export function useCalendar() {
  const [ready, setReady] = useState(false);
  const [storageKind, setStorageKind] = useState<CalStorage['kind']>('memory');
  const storage = useRef<CalStorage | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(defaultPrefs);
  const [localEvents, setLocalEvents] = useState<readonly CalEvent[]>([]);
  const [localCalendars, setLocalCalendars] = useState<readonly CalendarInfo[]>(LOCAL_CALENDARS);
  const [jelly, setJelly] = useState<readonly JellyTask[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [date, setDate] = useState(() => localDateOf(Date.now(), browserZone()));
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const [preview, setPreview] = useState<{ key: string; startMs: number; endMs: number } | null>(null);
  const undoStack = useRef<(() => void)[]>([]);
  const toastSeq = useRef(1);

  const zone = prefs.zone;
  const wiring = useMemo<GoogleWiring>(() => createGoogle(zone, localDateOf(Date.now(), zone)), []); // eslint-disable-line react-hooks/exhaustive-deps
  const gsnap = useSyncExternalStore(
    wiring.sync?.subscribe ?? ((_cb: () => void) => () => {}),
    wiring.sync?.getSnapshot ?? (() => null),
  );

  // load
  useEffect(() => {
    let live = true;
    void openStorage().then(async (st) => {
      storage.current = st;
      const p = await st.load().catch(() => emptyPersisted());
      if (!live) return;
      setStorageKind(st.kind);
      setLocalEvents(p.events);
      setLocalCalendars(p.calendars.length ? p.calendars : LOCAL_CALENDARS);
      setJelly(p.jelly);
      if (p.prefs) { setPrefsState({ ...defaultPrefs(), ...p.prefs }); setDate(localDateOf(Date.now(), p.prefs.zone || browserZone())); }
      setReady(true);
    });
    return () => { live = false; };
  }, []);

  const persist = useCallback(<K extends 'events' | 'calendars' | 'jelly' | 'prefs'>(key: K, value: Parameters<CalStorage['save']>[1]) => {
    void storage.current?.save(key, value as never);
  }, []);

  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((p) => { const n = { ...p, ...patch }; persist('prefs', n); return n; });
  }, [persist]);

  const commitLocal = useCallback((fn: (l: readonly CalEvent[]) => readonly CalEvent[]) => {
    setLocalEvents((l) => { const n = fn(l); persist('events', n); return n; });
  }, [persist]);
  const commitJelly = useCallback((fn: (l: readonly JellyTask[]) => readonly JellyTask[]) => {
    setJelly((l) => { const n = fn(l); persist('jelly', n); return n; });
  }, [persist]);

  // clock
  useEffect(() => { const t = window.setInterval(() => setNowMs(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
  const today = localDateOf(nowMs, zone);

  // theme
  useEffect(() => { document.documentElement.dataset.theme = prefs.theme; }, [prefs.theme]);

  const view = prefs.view;
  const range = useMemo(() => visibleRange(date, view, prefs.weekStart, zone), [date, view, prefs.weekStart, zone]);
  const dates = useMemo(() => visibleDates(date, view, prefs.weekStart), [date, view, prefs.weekStart]);

  // Google: range and hidden calendars
  useEffect(() => { wiring.sync?.setRange(range); }, [wiring, range]);
  useEffect(() => { wiring.sync?.setHidden(prefs.hiddenCalendars); }, [wiring, prefs.hiddenCalendars]);
  useEffect(() => { if (wiring.hadSession) void wiring.sync?.restore(); }, [wiring]);
  useEffect(() => {
    const on = () => { void wiring.sync?.refresh(true); };
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [wiring]);

  const calendars = useMemo<readonly CalendarInfo[]>(() => [
    ...localCalendars,
    ...(gsnap?.calendars ?? []).map((c): CalendarInfo => ({ id: gcalCalendarId(c.id), name: c.name, color: c.color, source: 'google', readOnly: c.accessRole === 'reader' || c.accessRole === 'freeBusyReader', primary: c.primary })),
  ], [localCalendars, gsnap?.calendars]);
  const calById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const hidden = useMemo(() => new Set(prefs.hiddenCalendars), [prefs.hiddenCalendars]);

  const allEvents = useMemo(() => [...localEvents, ...(gsnap?.events ?? [])], [localEvents, gsnap?.events]);
  const occurrences = useMemo<readonly Occurrence[]>(
    () => expandAll(allEvents.filter((e) => !hidden.has(e.calendarId)), range.startMs - 86_400_000, range.endMs + 86_400_000, zone),
    [allEvents, hidden, range, zone],
  );

  const jellyByDate = useMemo(() => {
    const map = new Map<string, JellyDay>();
    if (!prefs.jelly || (view !== 'day' && view !== 'week')) return map;
    for (const d of dates) {
      const ds = dayStartMs(d, zone);
      const de = dayStartMs(addDays(d, 1), zone);
      const busy = occurrences
        .filter((o) => !o.allDay && o.endMs > ds && o.startMs < de)
        .map((o) => (preview && o.key === preview.key ? { startMs: preview.startMs, endMs: preview.endMs } : { startMs: o.startMs, endMs: o.endMs }));
      map.set(d, solveJellyDay({ date: d, zone, workStart: prefs.workStart, workEnd: prefs.workEnd, busy, tasks: jelly, nowMs }));
    }
    return map;
  }, [prefs.jelly, prefs.workStart, prefs.workEnd, view, dates, occurrences, jelly, zone, nowMs, preview]);

  // toasts / undo
  const toast = useCallback((text: string, kind: Toast['kind'] = 'info', undo?: () => void) => {
    const id = toastSeq.current++;
    setToasts((t) => [...t.slice(-2), { id, text, kind, ...(undo ? { undo } : {}) }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 5000);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const pushUndo = useCallback((label: string, fn: () => void) => {
    undoStack.current.push(fn);
    toast(label, 'info', () => { const f = undoStack.current.pop(); f?.(); });
  }, [toast]);
  const undo = useCallback(() => { const f = undoStack.current.pop(); if (f) f(); }, []);

  const reportError = useCallback((e: unknown) => {
    if (!(e instanceof GoogleApiError)) toast(e instanceof Error ? e.message : 'Something went wrong.', 'error');
    // GoogleApiError is already shown by the Google status banner.
  }, [toast]);

  // event operations (local and Google share one path)
  const putEvent = useCallback(async (ev: CalEvent, isNew: boolean): Promise<CalEvent | null> => {
    try {
      if (ev.source === 'google') {
        if (!wiring.sync) return null;
        return isNew ? await wiring.sync.create(ev) : await wiring.sync.update(ev);
      }
      commitLocal((l) => (l.some((x) => x.id === ev.id) ? l.map((x) => (x.id === ev.id ? ev : x)) : [...l, ev]));
      return ev;
    } catch (e) { reportError(e); return null; }
  }, [wiring, commitLocal, reportError]);

  const dropEvent = useCallback(async (ev: CalEvent): Promise<boolean> => {
    try {
      if (ev.source === 'google') await wiring.sync?.remove(ev);
      else commitLocal((l) => l.filter((x) => x.id !== ev.id));
      return true;
    } catch (e) { reportError(e); return false; }
  }, [wiring, commitLocal, reportError]);

  const sourceFor = useCallback((calendarId: string): 'local' | 'google' => (calById.get(calendarId)?.source ?? 'local'), [calById]);

  const defaultCalendar = useMemo(() => {
    const pick = calById.get(prefs.defaultCalendarId);
    if (pick && !pick.readOnly && !hidden.has(pick.id)) return pick.id;
    return localCalendars.find((c) => !hidden.has(c.id))?.id ?? localCalendars[0]?.id ?? 'local:personal';
  }, [calById, prefs.defaultCalendarId, hidden, localCalendars]);

  const saveDraft = useCallback(async (ed: EditorState, draft: Draft): Promise<string | null> => {
    const base = ed.occ?.event ?? null;
    const target = calById.get(draft.calendarId);
    if (target?.readOnly) return 'That calendar is read-only.';
    const built = buildEvent(draft, zone, { base, occ: ed.occ, newId, source: sourceFor(draft.calendarId) });
    if (!built.ok) return built.error;
    let ev = built.event;
    // Moving an existing event to a calendar of the other kind: create there, delete here.
    if (base && sourceFor(draft.calendarId) !== base.source) {
      const created = await putEvent({ ...ev, id: newId(), source: sourceFor(draft.calendarId), calendarId: draft.calendarId, googleId: undefined } as unknown as CalEvent, true);
      if (created) await dropEvent(base);
      return null;
    }
    if (base && base.calendarId !== draft.calendarId && base.source === 'google') {
      toast('Moving an event between Google calendars is not supported yet. Duplicate it instead.', 'error');
      return null;
    }
    ev = { ...ev, source: base?.source ?? sourceFor(draft.calendarId) };
    const before = base;
    const saved = await putEvent(ev, !base);
    if (saved) {
      setSelected(saved.id);
      if (before) pushUndo('Event updated', () => { void putEvent(before, false); });
      else pushUndo('Event created', () => { void dropEvent(saved); });
    }
    return null;
  }, [calById, zone, sourceFor, putEvent, dropEvent, pushUndo, toast]);

  const moveOccurrence = useCallback(async (occ: Occurrence, startMs: number, endMs: number) => {
    const e = occ.event;
    if (e.readOnly || occ.allDay) return;
    const bs = Date.parse(e.start);
    const be = Date.parse(e.end);
    const next: CalEvent = e.recurrence && e.source === 'local'
      ? { ...e, start: new Date(bs + (startMs - occ.startMs)).toISOString(), end: new Date(be + (endMs - occ.endMs)).toISOString() }
      : { ...e, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
    const saved = await putEvent(next, false);
    if (saved) pushUndo('Event moved', () => { void putEvent(e, false); });
  }, [putEvent, pushUndo]);

  const deleteOccurrence = useCallback(async (occ: Occurrence, scope: 'this' | 'all') => {
    const e = occ.event;
    if (e.readOnly) return;
    if (e.recurrence && e.source === 'local' && scope === 'this') {
      const d = occ.startDate;
      const next = { ...e, exdates: [...(e.exdates ?? []), d] };
      commitLocal((l) => l.map((x) => (x.id === e.id ? next : x)));
      pushUndo('Occurrence deleted', () => commitLocal((l) => l.map((x) => (x.id === e.id ? e : x))));
      return;
    }
    if (await dropEvent(e)) pushUndo('Event deleted', () => { void putEvent(e, true); });
  }, [commitLocal, dropEvent, putEvent, pushUndo]);

  // editor
  const openNew = useCallback((draft: Draft, anchor: EditorState['anchor']) => { setEditor({ mode: 'new', draft, occ: null, anchor }); }, []);
  const openEdit = useCallback((occ: Occurrence, draft: Draft, anchor: EditorState['anchor']) => { setSelected(occ.event.id); setEditor({ mode: 'edit', draft, occ, anchor }); }, []);
  const closeEditor = useCallback(() => setEditor(null), []);

  // jelly tasks
  const addJelly = useCallback((title: string, targetMin: number, onDate: string) => {
    const b = jellyBounds(targetMin);
    commitJelly((l) => [...l, { id: newId(), title, date: onDate, targetMin, ...b, done: false }]);
  }, [commitJelly]);
  const updateJelly = useCallback((t: JellyTask) => commitJelly((l) => l.map((x) => (x.id === t.id ? t : x))), [commitJelly]);
  const removeJelly = useCallback((id: string) => commitJelly((l) => l.filter((x) => x.id !== id)), [commitJelly]);

  const loadSample = useCallback(() => {
    const t = localDateOf(Date.now(), zone);
    const ws = (n: number) => addDays(t, n);
    const at = (d: string, h: number, m = 0) => dayStartMs(d, zone) + (h * 60 + m) * 60_000;
    const mk = (title: string, d: string, h1: number, m1: number, h2: number, m2: number, cal: string, extra: Partial<CalEvent> = {}): CalEvent =>
      ({ id: newId(), calendarId: cal, source: 'local', title, allDay: false, start: new Date(at(d, h1, m1)).toISOString(), end: new Date(at(d, h2, m2)).toISOString(), tz: zone, ...extra });
    const evs: CalEvent[] = [
      mk('Morning practice', t, 6, 0, 6, 45, 'local:faith', { recurrence: { freq: 'DAILY', interval: 1 } }),
      mk('Deep work', ws(0), 9, 0, 10, 30, 'local:work'),
      mk('Lunch', ws(0), 12, 30, 13, 15, 'local:personal'),
      mk('Sprint review', ws(0), 14, 0, 15, 0, 'local:work'),
      mk('Sync with Alex', ws(0), 14, 30, 15, 0, 'local:work'),
      mk('Gym', ws(1), 17, 30, 18, 30, 'local:personal', { recurrence: { freq: 'WEEKLY', interval: 1, byDay: [2, 4] } }),
      mk('Planning', ws(1), 10, 0, 11, 30, 'local:work'),
      mk('Dinner with family', ws(2), 19, 0, 21, 0, 'local:personal'),
      { id: newId(), calendarId: 'local:personal', source: 'local', title: 'Trip', allDay: true, start: ws(3), end: ws(5), tz: zone },
    ];
    commitLocal((l) => [...l, ...evs]);
    commitJelly((l) => [...l,
      { id: newId(), title: 'Write proposal', date: t, targetMin: 90, minMin: 45, maxMin: 150, done: false },
      { id: newId(), title: 'Read', date: t, targetMin: 45, minMin: 30, maxMin: 90, done: false },
    ]);
  }, [zone, commitLocal, commitJelly]);

  const go = useCallback((dir: 1 | -1) => setDate((d) => navigate(d, view, dir)), [view]);
  const toToday = useCallback(() => setDate(localDateOf(Date.now(), zone)), [zone]);

  return {
    ready, storageKind, prefs, setPrefs, zone, date, setDate, today, nowMs, view, range, dates,
    calendars, calById, hidden, defaultCalendar, occurrences, jelly, jellyByDate, localCalendars,
    google: wiring, gsnap,
    editor, openNew, openEdit, closeEditor, saveDraft, moveOccurrence, deleteOccurrence,
    selected, setSelected, preview, setPreview,
    toasts, toast, dismissToast, undo, go, toToday,
    addJelly, updateJelly, removeJelly, loadSample,
    putEvent, hasEvents: localEvents.length > 0,
  };
}
