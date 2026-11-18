/** App state: local events and prefs (persisted), Google events (via GoogleSync), derived occurrences, jelly layout and undo. */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { addDays, dayStartMs, localDateOf, minToHhmm, navigate, visibleDates, visibleRange, wallMinutes } from './dates';
import { buildEvent, draftFromOccurrence, type Draft, type MoveTarget } from './editing';
import { createGoogle, type GoogleWiring } from './google';
import { GoogleApiError } from './google/types';
import { gcalCalendarId } from './google/mapping';
import { solveJellyDay, type JellyDay } from './jelly';
import { LOCAL_CALENDARS, type CalEvent, type CalendarInfo, type JellyTask, type JellyWindow, type Occurrence, type Prefs, type View } from './model';
import { expandAll } from './recurrence';
import { applyOp, inSeries, planDelete, planEdit, type Scope, type SeriesOp } from './series';
import { emptyPersisted, openStorage, type CalStorage } from './storage';

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function defaultPrefs(): Prefs {
  const hc = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle;
  return {
    view: typeof window !== 'undefined' && window.matchMedia('(max-width: 759px)').matches ? 'day' : 'week',
    theme: 'dark', weekStart: 1, hour12: hc === 'h12' || hc === 'h11', zone: browserZone(), sidebar: true, jelly: true,
    workStart: '08:00', workEnd: '20:00', hiddenCalendars: [], defaultCalendarId: 'local:personal', extraZones: [], calendarColors: {},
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

export type SaveResult = { status: 'saved' } | { status: 'cancelled' } | { status: 'error'; error: string };
export interface ScopeAsk { readonly kind: 'edit' | 'delete' | 'move'; readonly title: string; readonly resolve: (s: Scope | null) => void }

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
  const [scopeAsk, setScopeAsk] = useState<ScopeAsk | null>(null);
  const localRef = useRef<readonly CalEvent[]>([]);
  const jellyRef = useRef<readonly JellyTask[]>([]);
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
      localRef.current = p.events;
      setLocalEvents(p.events);
      setLocalCalendars(p.calendars.length ? p.calendars : LOCAL_CALENDARS);
      jellyRef.current = p.jelly;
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
    const n = fn(localRef.current);
    localRef.current = n;
    setLocalEvents(n);
    persist('events', n);
  }, [persist]);
  /** Applies a series plan to the local events and returns the op that reverses it. */
  const applyLocalOp = useCallback((op: SeriesOp): SeriesOp => {
    const r = applyOp(localRef.current, op);
    commitLocal(() => r.list);
    return r.inverse;
  }, [commitLocal]);
  const commitJelly = useCallback((fn: (l: readonly JellyTask[]) => readonly JellyTask[]) => {
    const n = fn(jellyRef.current);
    jellyRef.current = n;
    setJelly(n);
    persist('jelly', n);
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
  ].map((c) => (prefs.calendarColors[c.id] ? { ...c, color: prefs.calendarColors[c.id]! } : c)), [localCalendars, gsnap?.calendars, prefs.calendarColors]);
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

  /** Adds imported events (and optionally calendars and jelly tasks). Events with an id already present are replaced. One undo restores everything. */
  const importLocal = useCallback((events: readonly CalEvent[], extra?: { calendars?: readonly CalendarInfo[]; jelly?: readonly JellyTask[] }): { added: number; replaced: number } => {
    const have = new Set(localRef.current.map((e) => e.id));
    const replaced = events.filter((e) => have.has(e.id)).length;
    const inverse = applyLocalOp({ upsert: events, remove: [] });
    const prevCals = localCalendars;
    const prevJelly = jelly;
    if (extra?.calendars?.length) {
      const known = new Set(prevCals.map((c) => c.id));
      const add = extra.calendars.filter((c) => !known.has(c.id));
      if (add.length) { const n = [...prevCals, ...add]; setLocalCalendars(n); persist('calendars', n); }
    }
    if (extra?.jelly?.length) commitJelly((l) => [...l.filter((x) => !extra.jelly!.some((j) => j.id === x.id)), ...extra.jelly!]);
    pushUndo(`Imported ${events.length} event${events.length === 1 ? '' : 's'}`, () => {
      applyLocalOp(inverse);
      setLocalCalendars(prevCals); persist('calendars', prevCals);
      commitJelly(() => prevJelly);
    });
    return { added: events.length - replaced, replaced };
  }, [applyLocalOp, localCalendars, jelly, persist, commitJelly, pushUndo]);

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

  const askScope = useCallback((kind: ScopeAsk['kind'], _occ?: Occurrence): Promise<Scope | null> => new Promise((resolve) => {
    setScopeAsk({ kind, title: kind === 'delete' ? 'Delete recurring event' : kind === 'move' ? 'Move recurring event' : 'Edit recurring event', resolve });
  }), []);
  const answerScope = useCallback((s: Scope | null) => { setScopeAsk((a) => { a?.resolve(s); return null; }); }, []);

  /** Writes a draft over an occurrence (or creates a new event when occ is null). `scope` only matters for repeating events. */
  const applyDraft = useCallback(async (occ: Occurrence | null, draft: Draft, scope: Scope): Promise<string | null> => {
    const base = occ?.event ?? null;
    const target = calById.get(draft.calendarId);
    if (target?.readOnly) return 'That calendar is read-only.';
    const destSource = sourceFor(draft.calendarId);
    const all = localRef.current;

    if (!base || !occ) {
      const built = buildEvent(draft, zone, { base: null, occ: null, newId, source: destSource });
      if (!built.ok) return built.error;
      const saved = await putEvent(built.event, true);
      if (saved) { setSelected(saved.id); pushUndo('Event created', () => { void dropEvent(saved); }); }
      return null;
    }
    const series = inSeries(base, all);

    // local -> local (including series)
    if (base.source === 'local' && destSource === 'local') {
      const r = planEdit(all, occ, series ? scope : 'all', draft, { zone, newId, source: 'local' });
      if (!r.ok) return r.error;
      const inverse = applyLocalOp(r.op);
      setSelected(r.saved.id);
      pushUndo('Event updated', () => { applyLocalOp(inverse); });
      return null;
    }

    // between kinds: create in the target, delete from the source (a Google instance moves as a single event)
    if (base.source !== destSource) {
      const built = buildEvent(draft, zone, series && base.source === 'local' ? { base, occ, newId, source: destSource } : { base: null, occ: null, newId, source: destSource });
      if (!built.ok) return built.error;
      const made = await putEvent({ ...built.event, id: newId(), source: destSource, calendarId: draft.calendarId } as unknown as CalEvent, true);
      if (!made) return null;
      await deleteOccurrence(occ, series && base.source === 'local' ? 'all' : 'this', true);
      setSelected(made.id);
      return null;
    }

    // Google -> Google
    const sync = wiring.sync;
    if (!sync) return null;
    const built = buildEvent(draft, zone, { base, occ: null, newId, source: 'google' });
    if (!built.ok) return built.error;
    let origin = base;
    let edited: CalEvent = built.event;
    const moved = base.calendarId !== draft.calendarId;
    try {
      if (moved) {
        await sync.move(base, draft.calendarId);
        const id = `${draft.calendarId}/${base.googleId}`;
        origin = { ...base, id, calendarId: draft.calendarId };
        edited = { ...edited, id, calendarId: draft.calendarId };
      }
      const orig = draftFromOccurrence(occ, zone);
      const changed = JSON.stringify({ ...orig, calendarId: '' }) !== JSON.stringify({ ...draft, calendarId: '' });
      if (!moved || changed) {
        if (series) { await sync.updateScoped(edited, origin, scope); toast('Repeating event updated'); }
        else { await sync.update(edited); pushUndo('Event updated', () => { void putEvent(base, false); }); }
      } else toast('Event moved');
      setSelected(edited.id);
    } catch (e) { reportError(e); }
    return null;
  }, [calById, zone, sourceFor, putEvent, dropEvent, pushUndo, toast, reportError, wiring, applyLocalOp]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveDraft = useCallback(async (ed: EditorState, draft: Draft): Promise<SaveResult> => {
    let scope: Scope = 'all';
    if (ed.occ && inSeries(ed.occ.event, localRef.current)) {
      const s = await askScope('edit', ed.occ);
      if (!s) return { status: 'cancelled' };
      scope = s;
    }
    const err = await applyDraft(ed.occ, draft, scope);
    return err ? { status: 'error', error: err } : { status: 'saved' };
  }, [askScope, applyDraft]);

  /** Drag and drop: move an occurrence to a new place, possibly switching between all-day and timed. */
  const moveOccurrence = useCallback(async (occ: Occurrence, to: MoveTarget) => {
    const e = occ.event;
    if (e.readOnly) return;
    let scope: Scope = 'all';
    if (inSeries(e, localRef.current)) {
      const s = await askScope('move', occ);
      if (!s) return;
      scope = s;
    }
    const d = draftFromOccurrence(occ, zone);
    const draft: Draft = to.allDay
      ? { ...d, allDay: true, startDate: to.startDate, endDate: addDays(to.endDate, -1) < to.startDate ? to.startDate : addDays(to.endDate, -1) }
      : { ...d, allDay: false, startDate: localDateOf(to.startMs, zone), startTime: minToHhmm(wallMinutes(to.startMs, zone)), endDate: localDateOf(to.endMs, zone), endTime: minToHhmm(wallMinutes(to.endMs, zone)) };
    const err = await applyDraft(occ, draft, scope);
    if (err) toast(err, 'error');
  }, [zone, askScope, applyDraft, toast]);

  const deleteOccurrence = useCallback(async (occ: Occurrence, scope: Scope, quiet = false) => {
    const e = occ.event;
    if (e.readOnly) return;
    const series = inSeries(e, localRef.current);
    if (e.source === 'local') {
      const inverse = applyLocalOp(planDelete(localRef.current, occ, series ? scope : 'all'));
      if (!quiet) pushUndo(series && scope !== 'all' ? 'Recurring event updated' : 'Event deleted', () => { applyLocalOp(inverse); });
      return;
    }
    try {
      if (series && wiring.sync) await wiring.sync.removeScoped(e, scope);
      else if (!(await dropEvent(e))) return;
      if (!quiet) { if (series) toast('Repeating event updated'); else pushUndo('Event deleted', () => { void putEvent(e, true); }); }
    } catch (err) { reportError(err); }
  }, [applyLocalOp, pushUndo, wiring, dropEvent, putEvent, toast, reportError]);

  /** Asks which events to delete when the event repeats; otherwise deletes it. */
  const requestDelete = useCallback(async (occ: Occurrence) => {
    if (occ.event.readOnly) return;
    let scope: Scope = 'all';
    if (inSeries(occ.event, localRef.current)) {
      const s = await askScope('delete', occ);
      if (!s) return;
      scope = s;
    }
    await deleteOccurrence(occ, scope);
  }, [askScope, deleteOccurrence]);

  // editor
  const openNew = useCallback((draft: Draft, anchor: EditorState['anchor']) => { setSelected(null); setEditor({ mode: 'new', draft, occ: null, anchor }); }, []);
  const openEdit = useCallback((occ: Occurrence, draft: Draft, anchor: EditorState['anchor']) => { setSelected(occ.event.id); setEditor({ mode: 'edit', draft, occ, anchor }); }, []);
  const closeEditor = useCallback(() => setEditor(null), []);

  // jelly tasks
  const addJelly = useCallback((title: string, durationMin: number, onDate: string, window?: JellyWindow) => {
    commitJelly((l) => [...l, { id: newId(), title, date: onDate, durationMin, done: false, ...(window && window.kind !== 'work' ? { window } : {}) }]);
  }, [commitJelly]);
  const updateJelly = useCallback((t: JellyTask) => commitJelly((l) => l.map((x) => (x.id === t.id ? t : x))), [commitJelly]);
  const removeJelly = useCallback((id: string) => {
    const gone = jellyRef.current.find((x) => x.id === id);
    commitJelly((l) => l.filter((x) => x.id !== id));
    if (gone) pushUndo('Jelly block deleted', () => { commitJelly((l) => (l.some((x) => x.id === gone.id) ? l : [...l, gone])); });
  }, [commitJelly, pushUndo]);
  /** Dropping a block on the grid pins it at that day and time (wall-clock minutes from midnight). Ctrl/Cmd+Z puts it back. */
  const pinJelly = useCallback((id: string, onDate: string, startMin: number) => {
    const before = jellyRef.current.find((x) => x.id === id);
    if (!before) return;
    undoStack.current.push(() => commitJelly((l) => l.map((x) => (x.id === id ? before : x))));
    commitJelly((l) => l.map((x) => (x.id === id ? { ...x, date: onDate, pinMin: Math.max(0, Math.min(1440 - x.durationMin, Math.round(startMin))) } : x)));
  }, [commitJelly]);
  const unpinJelly = useCallback((id: string) => commitJelly((l) => l.map((x) => { if (x.id !== id) return x; const { pinMin: _p, ...rest } = x; return rest; })), [commitJelly]);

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
      { id: newId(), title: 'Write proposal', date: t, durationMin: 90, done: false },
      { id: newId(), title: 'Read', date: t, durationMin: 45, done: false },
      { id: newId(), title: 'Evening reading', date: t, durationMin: 30, done: false, window: { kind: 'custom', from: '18:00', to: '22:00' } },
    ]);
  }, [zone, commitLocal, commitJelly]);

  const go = useCallback((dir: 1 | -1) => setDate((d) => navigate(d, view, dir)), [view]);
  const toToday = useCallback(() => setDate(localDateOf(Date.now(), zone)), [zone]);

  return {
    ready, storageKind, prefs, setPrefs, zone, date, setDate, today, nowMs, view, range, dates,
    calendars, calById, hidden, defaultCalendar, occurrences, allEvents, jelly, jellyByDate, localCalendars,
    google: wiring, gsnap,
    editor, openNew, openEdit, closeEditor, saveDraft, moveOccurrence, deleteOccurrence, requestDelete, scopeAsk, answerScope,
    selected, setSelected, preview, setPreview,
    toasts, toast, dismissToast, undo, go, toToday,
    addJelly, updateJelly, removeJelly, pinJelly, unpinJelly, loadSample,
    putEvent, hasEvents: localEvents.length > 0, localEvents, importLocal,
  };
}
