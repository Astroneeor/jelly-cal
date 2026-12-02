/**
 * App state for the signed-in calendar: loads from the ApiClient, keeps the visible range fresh (SSE + refetch),
 * applies edits optimistically, surfaces conflicts / reconnect / rate limits, and falls back to the IndexedDB
 * snapshot (read-only) when offline.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openCache, type OfflineCache } from '../api/cache';
import type { Services } from '../api/index';
import { ApiError, isApiError, type ApiEvent, type CalendarDto, type EventPatch, type MeDto, type PrefsDto, type Scope, type TaskJellyPatch, type TasksDto, type JellyPatch } from '../api/types';
import type { Session } from '../auth/types';
import { addDays, dayStartMs, instantAt, localDateOf, minToHhmm } from '../cal/dates';
import type { Draft, MoveTarget } from '../cal/editing';
import { solveJellyDay, parseJellyInput, type JellyDay } from '../cal/jelly';
import type { JellyTask, JellyWindow, Occurrence } from '../cal/model';
import { expandAll } from '../cal/recurrence';
import { applyTheme, watchSystemTheme } from '../design/theme';
import {
  applyPatch, bodyFromDraft, calView, datesFor, defaultCalendar, fallbackPrefs, isRecurringInstance, jellyItems, mergeEvents, patchForMove, patchFromDraft,
  rangeOf, solverTasks, step, syncProblem as findSyncProblem, type CalView, type JellyItem,
} from './logic';

export const browserZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const DAY = 86_400_000;
const EMPTY_TASKS: TasksDto = { lists: [], tasks: [] };

export interface Toast { readonly id: number; readonly text: string; readonly kind: 'info' | 'error'; readonly action?: { label: string; run: () => void } }
export interface ScopeAsk { readonly kind: 'edit' | 'delete' | 'move'; readonly title: string; readonly resolve: (s: Scope | null) => void }
export interface ConflictAsk { readonly mine: EventPatch; readonly base: ApiEvent; readonly current: ApiEvent; readonly resolve: (c: 'theirs' | 'mine' | null) => void }
export type Anchor = { left: number; top: number; right: number; bottom: number } | null;
export interface EditorState { readonly mode: 'new' | 'edit'; readonly draft: Draft; readonly occ: Occurrence | null; readonly anchor: Anchor }
export interface OfflineState { readonly savedAt: number | null }
export type Phase = 'loading' | 'ready' | 'error';

export type Store = ReturnType<typeof useStore>;

export function useStore(services: Services, session: Session, width: number) {
  const { api } = services;
  const zoneGuess = browserZone();
  const [phase, setPhase] = useState<Phase>('loading');
  const [fatal, setFatal] = useState<string | null>(null);
  const [me, setMe] = useState<MeDto | null>(null);
  const [prefs, setPrefsState] = useState<PrefsDto>(() => fallbackPrefs(zoneGuess));
  const [calendars, setCalendars] = useState<readonly CalendarDto[]>([]);
  const [events, setEvents] = useState<readonly ApiEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [tasks, setTasks] = useState<TasksDto>(EMPTY_TASKS);
  const [own, setOwn] = useState<readonly JellyTask[]>([]);
  const [offline, setOffline] = useState<OfflineState | null>(null);
  const [live, setLive] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [date, setDate] = useState(() => localDateOf(Date.now(), zoneGuess));
  const [navDir, setNavDir] = useState<0 | 1 | -1>(0);
  const [toasts, setToasts] = useState<readonly Toast[]>([]);
  const [scopeAsk, setScopeAsk] = useState<ScopeAsk | null>(null);
  const [conflict, setConflict] = useState<ConflictAsk | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [rateLimitedUntil, setRateLimitedUntil] = useState(0);

  const cache = useRef<OfflineCache | null>(null);
  const loaded = useRef<{ from: number; to: number }[]>([]);
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const undoStack = useRef<{ label: string; run: () => Promise<void> }[]>([]);
  const toastSeq = useRef(1);

  const zone = prefs.zone || zoneGuess;
  const view = width < 900 && prefs.view === 'week' ? '3day' : prefs.view;
  const readOnly = offline !== null;
  const googleStatus = me?.google.status ?? 'none';

  // ---------------------------------------------------------------- toasts and errors
  const toast = useCallback((text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) => {
    const id = toastSeq.current++;
    setToasts((t) => [...t.slice(-2), { id, text, kind, ...(action ? { action } : {}) }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 7000 : 4500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const goOffline = useCallback(async () => {
    const snap = await cache.current?.load(session.user.id).catch(() => null);
    setOffline({ savedAt: snap?.savedAt ?? null });
    if (snap) {
      setCalendars(snap.calendars);
      setEvents(snap.events);
      setTasks(snap.tasks);
      setOwn(snap.jelly);
      if (snap.prefs) setPrefsState(snap.prefs);
      if (snap.me) setMe(snap.me);
      loaded.current = [{ from: Date.parse(snap.from), to: Date.parse(snap.to) }];
    }
    return snap;
  }, [session.user.id]);

  /** Turns any failure into the right state change and words. Returns true when it was handled as a state (offline etc.). */
  const report = useCallback((e: unknown, what: string) => {
    if (!isApiError(e)) { toast(`${what} failed.`, 'error'); return; }
    switch (e.code) {
      case 'offline': void goOffline(); toast('You are offline. Showing what was loaded last; editing is paused.', 'error'); return;
      case 'rate_limited': setRateLimitedUntil(Date.now() + (e.retryAfter ?? 20) * 1000); toast(`Easy there: too many changes at once. Try again in ${e.retryAfter ?? 20} s.`, 'error'); return;
      case 'google_reconnect_required': setMe((m) => (m ? { ...m, google: { ...m.google, status: 'needs_reconnect' } } : m)); toast('Google needs you to reconnect before changes can be saved.', 'error'); return;
      case 'google_not_connected': setMe((m) => (m ? { ...m, google: { ...m.google, connected: false, status: 'none' } } : m)); toast('Connect Google Calendar first.', 'error'); return;
      case 'forbidden': toast('That calendar is read-only.', 'error'); return;
      case 'not_found': toast('It was already deleted somewhere else.', 'error'); return;
      case 'upstream': toast('Google did not answer. Try again in a moment.', 'error'); return;
      case 'invalid': toast(e.message || `${what}: something in it is not valid.`, 'error'); return;
      case 'unauthenticated': toast('Your session ended. Please sign in again.', 'error'); return;
      default: toast(`${what} failed. ${e.message}`.trim(), 'error');
    }
  }, [goOffline, toast]);

  const guard = useCallback((): boolean => {
    if (offline) { toast('Offline: changes are paused until you are back online.', 'error'); return false; }
    if (Date.now() < rateLimitedUntil) { toast('Still cooling down after too many changes. Try again shortly.', 'error'); return false; }
    return true;
  }, [offline, rateLimitedUntil, toast]);

  // ---------------------------------------------------------------- boot
  const softGoogle = <T,>(p: Promise<T>, empty: T): Promise<T> => p.catch((e) => { if (isApiError(e) && e.code === 'google_not_connected') return empty; throw e; });

  const loadAll = useCallback(async () => {
    setFatal(null);
    if (!cache.current) cache.current = await openCache().catch(() => null);
    try {
      const [m, p, cals, t, j] = await Promise.all([
        api.me(), api.getPrefs(), softGoogle(api.listCalendars(), [] as CalendarDto[]), softGoogle(api.getTasks(), EMPTY_TASKS), api.listJelly(),
      ]);
      setMe(m);
      setPrefsState(p);
      setCalendars(cals);
      setTasks(t);
      setOwn(j);
      setOffline(null);
      setDate((d) => (phase === 'loading' ? localDateOf(Date.now(), p.zone || zoneGuess) : d));
      setPhase('ready');
    } catch (e) {
      if (isApiError(e) && e.code === 'offline') {
        const snap = await goOffline();
        if (snap) { setPhase('ready'); return; }
        setPhase('error');
        setFatal('offline');
        return;
      }
      setPhase('error');
      setFatal(isApiError(e) ? e.code : 'unknown');
    }
  }, [api, goOffline]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void loadAll(); }, [loadAll]);

  // theme follows prefs
  useEffect(() => { applyTheme(prefs.theme); }, [prefs.theme]);
  useEffect(() => watchSystemTheme(() => prefsRef.current.theme), []);

  // clock
  useEffect(() => { const t = window.setInterval(() => setNowMs(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
  const today = localDateOf(nowMs, zone);

  // ---------------------------------------------------------------- events for the visible range
  const dates = useMemo(() => datesFor(view, date, prefs.weekStart), [view, date, prefs.weekStart]);
  const range = useMemo(() => rangeOf(view, date, prefs.weekStart, zone), [view, date, prefs.weekStart, zone]);

  const fetchRange = useCallback(async (from: number, to: number, opts: { replace?: boolean } = {}) => {
    setEventsLoading(true);
    try {
      const got = await api.listEvents(new Date(from).toISOString(), new Date(to).toISOString());
      setEvents((cur) => mergeEvents(cur, got, from, to, prefsRef.current.zone || zoneGuess));
      loaded.current = opts.replace ? [{ from, to }] : [...loaded.current, { from, to }];
      setOffline(null);
    } catch (e) {
      if (isApiError(e) && e.code === 'google_not_connected') return;
      report(e, 'Loading events');
    } finally {
      setEventsLoading(false);
    }
  }, [api, report, zoneGuess]);

  const covered = (from: number, to: number) => loaded.current.some((r) => r.from <= from && r.to >= to);
  useEffect(() => {
    if (phase !== 'ready' || offline) return;
    if (!me?.google.connected) return;
    if (covered(range.startMs, range.endMs)) return;
    void fetchRange(range.startMs - 7 * DAY, range.endMs + 7 * DAY);
  }, [phase, offline, range.startMs, range.endMs, fetchRange, me?.google.connected]);

  // save the snapshot for offline use whenever fresh data arrives
  useEffect(() => {
    if (phase !== 'ready' || offline || !cache.current || loaded.current.length === 0) return;
    const t = window.setTimeout(() => {
      const from = Math.min(...loaded.current.map((r) => r.from));
      const to = Math.max(...loaded.current.map((r) => r.to));
      void cache.current?.save(session.user.id, { savedAt: Date.now(), from: new Date(from).toISOString(), to: new Date(to).toISOString(), calendars: [...calendars], events: [...events], tasks, jelly: [...own], prefs, me }).catch(() => {});
    }, 800);
    return () => window.clearTimeout(t);
  }, [phase, offline, events, calendars, tasks, own, prefs, me, session.user.id]);

  const refreshEvents = useCallback(() => {
    const r = rangeOf(view, date, prefsRef.current.weekStart, prefsRef.current.zone || zoneGuess);
    return fetchRange(r.startMs - 7 * DAY, r.endMs + 7 * DAY, { replace: true });
  }, [view, date, fetchRange, zoneGuess]);
  const refreshRef = useRef(refreshEvents);
  refreshRef.current = refreshEvents;

  /** Retry after a sync error: reload calendars (their sync state) and the visible events. */
  const [retrying, setRetrying] = useState(false);
  const retrySync = useCallback(async () => {
    setRetrying(true);
    try {
      loaded.current = [];
      await loadAll();
      await refreshRef.current();
    } finally {
      setRetrying(false);
    }
  }, [loadAll]);

  const refreshTasks = useCallback(async () => {
    try {
      const [t, j] = await Promise.all([softGoogle(api.getTasks(), EMPTY_TASKS), api.listJelly()]);
      setTasks(t);
      setOwn(j);
    } catch (e) { report(e, 'Loading tasks'); }
  }, [api, report]); // eslint-disable-line react-hooks/exhaustive-deps

  // live updates
  useEffect(() => {
    if (phase !== 'ready') return;
    const h = api.stream((m) => {
      if (m.type === 'events-changed') void refreshRef.current();
      else if (m.type === 'tasks-changed') void refreshTasks();
      else if (m.type === 'google-status') {
        void api.me().then(setMe).catch(() => {});
        void api.listCalendars().then(setCalendars).catch(() => {});
      }
    }, setLive);
    return () => h.close();
  }, [api, phase, refreshTasks]);

  // back online: reload everything
  useEffect(() => {
    const on = () => { loaded.current = []; void loadAll(); };
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [loadAll]);

  // ---------------------------------------------------------------- derived
  const calViews = useMemo(() => calendars.map(calView), [calendars]);
  const syncProblem = useMemo(() => findSyncProblem(googleStatus, calendars), [googleStatus, calendars]);
  const calById = useMemo(() => new Map<string, CalView>(calViews.map((c) => [c.id, c])), [calViews]);
  const shownIds = useMemo(() => new Set(calendars.filter((c) => c.selected).map((c) => c.id)), [calendars]);
  const occurrences = useMemo<readonly Occurrence[]>(
    () => expandAll(events.filter((e) => shownIds.has(e.calendarId)), range.startMs - DAY, range.endMs + DAY, zone),
    [events, shownIds, range, zone],
  );
  const defaultCal = useMemo(() => defaultCalendar(calendars, prefs.defaultCalendarId), [calendars, prefs.defaultCalendarId]);

  const items = useMemo(() => jellyItems(tasks, own), [tasks, own]);
  const itemByKey = useMemo(() => new Map(items.map((i) => [i.key, i])), [items]);
  const jellyByDate = useMemo(() => {
    const map = new Map<string, JellyDay>();
    if (!prefs.jelly) return map;
    const st = solverTasks(items);
    for (const d of dates) {
      const busy = occurrences.filter((o) => !o.allDay && o.startMs < dayStartMs(addDays(d, 1), zone) && o.endMs > dayStartMs(d, zone)).map((o) => ({ startMs: o.startMs, endMs: o.endMs }));
      map.set(d, solveJellyDay({ date: d, zone, workStart: prefs.workStart, workEnd: prefs.workEnd, busy, tasks: st, nowMs }));
    }
    return map;
  }, [items, dates, occurrences, zone, prefs.workStart, prefs.workEnd, prefs.jelly, nowMs]);

  // ---------------------------------------------------------------- navigation and prefs
  const setPrefs = useCallback((patch: Partial<PrefsDto>) => {
    setPrefsState((p) => ({ ...p, ...patch }));
    if (offline) return;
    // Local values win over a late reply, so quick successive changes never snap back.
    void api.putPrefs(patch).then((p) => setPrefsState((cur) => ({ ...p, ...cur }))).catch((e) => report(e, 'Saving settings'));
  }, [api, offline, report]);
  const setView = useCallback((v: PrefsDto['view']) => { setNavDir(0); setPrefs({ view: v }); }, [setPrefs]);
  const go = useCallback((dir: 1 | -1) => { setNavDir(dir); setDate((d) => step(view, d, dir)); }, [view]);
  const goToday = useCallback(() => { setNavDir(0); setDate(localDateOf(Date.now(), zone)); }, [zone]);
  const goDate = useCallback((d: string, v?: PrefsDto['view']) => { setNavDir(0); setDate(d); if (v) setPrefs({ view: v }); }, [setPrefs]);

  // ---------------------------------------------------------------- dialogs as promises
  const askScope = useCallback((kind: ScopeAsk['kind'], title: string) => new Promise<Scope | null>((resolve) => setScopeAsk({ kind, title, resolve: (s) => { setScopeAsk(null); resolve(s); } })), []);
  const askConflict = useCallback((base: ApiEvent, mine: EventPatch, current: ApiEvent) => new Promise<'theirs' | 'mine' | null>((resolve) => setConflict({ base, mine, current, resolve: (c) => { setConflict(null); resolve(c); } })), []);

  const replaceEvent = (id: string, next: ApiEvent | null) => setEvents((cur) => (next ? cur.map((e) => (e.id === id ? next : e)) : cur.filter((e) => e.id !== id)));
  const latest = (id: string): ApiEvent | undefined => eventsRef.current.find((e) => e.id === id);
  const pushUndo = (label: string, run: () => Promise<void>) => { undoStack.current = [...undoStack.current.slice(-19), { label, run }]; };

  /** PATCH with conflict handling. Returns the saved event or null. */
  const patchWithConflict = useCallback(async (base: ApiEvent, patch: EventPatch, scope: Scope | undefined): Promise<ApiEvent | null> => {
    replaceEvent(base.id, applyPatch(base, patch));
    try {
      const saved = await api.patchEvent(base.id, { patch, etag: base.etag, ...(scope ? { scope } : {}) });
      replaceEvent(base.id, saved);
      if (scope && scope !== 'this') void refreshRef.current();
      return saved;
    } catch (e) {
      if (isApiError(e) && e.code === 'conflict' && e.current && typeof e.current === 'object') {
        const current = e.current as ApiEvent;
        replaceEvent(base.id, current);
        const choice = await askConflict(base, patch, current);
        if (choice !== 'mine') return null;
        return patchWithConflict(current, patch, scope);
      }
      replaceEvent(base.id, base);
      report(e, 'Saving the event');
      return null;
    }
  }, [api, askConflict, report]);

  // ---------------------------------------------------------------- event actions
  const createEvent = useCallback(async (draft: Draft): Promise<boolean> => {
    if (!guard()) return false;
    const r = bodyFromDraft(draft, zone);
    if (!r.ok) { toast(r.error, 'error'); return false; }
    const tempId = `temp-${toastSeq.current++}`;
    const temp: ApiEvent = { id: tempId, source: 'google', etag: '', ...r.body };
    setEvents((cur) => [...cur, temp]);
    try {
      const saved = await api.createEvent(r.body);
      replaceEvent(tempId, saved);
      setSelected(null);
      pushUndo('Create', async () => { const l = latest(saved.id); if (l) { await api.deleteEvent(l.id, { etag: l.etag }); replaceEvent(l.id, null); } });
      return true;
    } catch (e) {
      replaceEvent(tempId, null);
      report(e, 'Creating the event');
      return false;
    }
  }, [api, guard, report, toast, zone]);

  const saveEvent = useCallback(async (occ: Occurrence, draft: Draft): Promise<boolean> => {
    if (!guard()) return false;
    const base = latest(occ.event.id) ?? (occ.event as ApiEvent);
    const r = patchFromDraft(base, draft, zone);
    if (!r.ok) { toast(r.error, 'error'); return false; }
    if (Object.keys(r.patch).length === 0) return true;
    let scope: Scope | undefined;
    if (isRecurringInstance(base)) { const s = await askScope('edit', base.title); if (!s) return false; scope = s; }
    const before = base;
    const saved = await patchWithConflict(base, r.patch, scope);
    if (saved && (!scope || scope === 'this')) {
      const inverse: EventPatch = Object.fromEntries(Object.keys(r.patch).map((k) => [k, (before as unknown as Record<string, unknown>)[k] ?? ''])) as EventPatch;
      pushUndo('Edit', async () => { const l = latest(saved.id); if (l) await patchWithConflict(l, inverse, undefined); });
    }
    return !!saved;
  }, [askScope, guard, patchWithConflict, toast, zone]);

  const moveEvent = useCallback(async (occ: Occurrence, target: MoveTarget): Promise<void> => {
    if (!guard()) return;
    const base = latest(occ.event.id) ?? (occ.event as ApiEvent);
    if (base.readOnly || calById.get(base.calendarId)?.readOnly) { toast('That calendar is read-only.', 'error'); return; }
    const patch = patchForMove(occ, target, zone);
    let scope: Scope | undefined;
    if (isRecurringInstance(base)) { const s = await askScope('move', base.title); if (!s) return; scope = s; }
    const saved = await patchWithConflict(base, patch, scope);
    if (saved && (!scope || scope === 'this')) {
      const inverse: EventPatch = { allDay: base.allDay, start: base.start, end: base.end };
      pushUndo('Move', async () => { const l = latest(saved.id); if (l) await patchWithConflict(l, inverse, undefined); });
      toast(`Moved “${base.title}”`, 'info', { label: 'Undo', run: () => { void undo(); } });
    }
  }, [askScope, calById, guard, patchWithConflict, toast, zone]); // eslint-disable-line react-hooks/exhaustive-deps

  const deleteEvent = useCallback(async (occ: Occurrence): Promise<boolean> => {
    if (!guard()) return false;
    const base = latest(occ.event.id) ?? (occ.event as ApiEvent);
    let scope: Scope | undefined;
    if (isRecurringInstance(base)) { const s = await askScope('delete', base.title); if (!s) return false; scope = s; }
    replaceEvent(base.id, null);
    try {
      await api.deleteEvent(base.id, { etag: base.etag, ...(scope ? { scope } : {}) });
      if (scope && scope !== 'this') void refreshRef.current();
      if (!scope) {
        const { id: _i, etag: _e, source: _s, ...rest } = base;
        pushUndo('Delete', async () => { const again = await api.createEvent({ calendarId: rest.calendarId, title: rest.title, allDay: rest.allDay, start: rest.start, end: rest.end, tz: rest.tz, ...(rest.location ? { location: rest.location } : {}), ...(rest.description ? { description: rest.description } : {}) }); setEvents((c) => [...c, again]); });
        toast(`Deleted “${base.title}”`, 'info', { label: 'Undo', run: () => { void undo(); } });
      }
      return true;
    } catch (e) {
      if (isApiError(e) && e.code === 'not_found') return true;
      setEvents((c) => [...c, base]);
      report(e, 'Deleting the event');
      return false;
    }
  }, [api, askScope, guard, report, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const undo = useCallback(async () => {
    const last = undoStack.current.pop();
    if (!last) { toast('Nothing to undo.'); return; }
    if (!guard()) return;
    try { await last.run(); toast(`Undone: ${last.label.toLowerCase()}`); } catch (e) { report(e, 'Undo'); }
  }, [guard, report, toast]);

  // ---------------------------------------------------------------- jelly actions
  const updateItem = useCallback(async (item: JellyItem, patch: { durationMin?: number; window?: JellyWindow | null; date?: string | null; pinMin?: number | null; done?: boolean; title?: string }) => {
    if (!guard()) return;
    const apply = <T extends { durationMin: number }>(x: T): T => {
      const n: Record<string, unknown> = { ...x };
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete n[k]; else if (v !== undefined) n[k] = v; }
      return n as T;
    };
    if (item.kind === 'own') {
      const prev = own;
      setOwn((l) => l.map((j) => (j.id === item.id ? apply(j) : j)));
      const body: JellyPatch = { ...patch, ...(patch.date === null ? {} : {}) } as JellyPatch;
      try { const saved = await api.patchJelly(item.id, body); setOwn((l) => l.map((j) => (j.id === item.id ? saved : j))); } catch (e) { setOwn(prev); report(e, 'Saving the jelly block'); }
    } else {
      const prev = tasks;
      const { title: _t, ...jp } = patch;
      setTasks((t) => ({ ...t, tasks: t.tasks.map((x) => (x.id === item.id ? { ...x, jelly: apply({ ...x.jelly }) } : x)) }));
      try { const saved = await api.putTaskJelly(item.id, jp as TaskJellyPatch); setTasks((t) => ({ ...t, tasks: t.tasks.map((x) => (x.id === item.id ? saved : x)) })); } catch (e) { setTasks(prev); report(e, 'Saving the task'); }
    }
  }, [api, guard, own, report, tasks]);

  const quickJelly = useCallback(async (text: string, onDate: string): Promise<boolean> => {
    if (!guard()) return false;
    const p = parseJellyInput(text);
    if (!p) return false;
    try {
      const j = await api.createJelly({ title: p.title, date: onDate, durationMin: p.durationMin });
      setOwn((l) => [...l, j]);
      return true;
    } catch (e) { report(e, 'Adding the jelly block'); return false; }
  }, [api, guard, report]);

  const deleteItem = useCallback(async (item: JellyItem) => {
    if (item.kind !== 'own') { await updateItem(item, { done: true }); return; }
    if (!guard()) return;
    const prev = own;
    setOwn((l) => l.filter((j) => j.id !== item.id));
    try { await api.deleteJelly(item.id); } catch (e) { setOwn(prev); report(e, 'Deleting the jelly block'); }
  }, [api, guard, own, report, updateItem]);

  /** Pins a jelly block into a real calendar event at its current (or given) place. */
  const commitItem = useCallback(async (item: JellyItem, at?: { startMs: number; endMs: number }, calendarId?: string): Promise<boolean> => {
    if (!guard()) return false;
    const cal = calendarId ?? defaultCal;
    if (!cal) { toast('Connect Google Calendar to pin jelly blocks as events.', 'error'); return false; }
    let slot = at;
    if (!slot && item.date) {
      const b = jellyByDate.get(item.date)?.blocks.find((x) => x.taskId === item.key);
      if (b) slot = { startMs: b.startMs, endMs: b.endMs };
    }
    if (!slot) {
      const d = item.date ?? date;
      const s = instantAt(d, 9 * 60, zone);
      slot = { startMs: s, endMs: s + item.durationMin * 60_000 };
    }
    try {
      const ev = await api.commitJelly(item.kind, item.id, { calendarId: cal, start: new Date(slot.startMs).toISOString(), end: new Date(slot.endMs).toISOString(), tz: zone });
      setEvents((c) => [...c, ev]);
      if (item.kind === 'own') setOwn((l) => l.map((j) => (j.id === item.id ? { ...j, done: true } : j)));
      else setTasks((t) => ({ ...t, tasks: t.tasks.map((x) => (x.id === item.id ? { ...x, jelly: { ...x.jelly, done: true } } : x)) }));
      toast(`Pinned “${item.title}” to ${calById.get(cal)?.name ?? 'your calendar'}`);
      return true;
    } catch (e) { report(e, 'Pinning to the calendar'); return false; }
  }, [api, calById, date, defaultCal, guard, jellyByDate, report, toast, zone]);

  /** Drops a jelly block on a day (and optionally a time): it stays flexible, just held there. */
  const placeItem = useCallback((item: JellyItem, onDate: string | null, pinMin: number | null) => updateItem(item, { date: onDate, pinMin }), [updateItem]);

  // ---------------------------------------------------------------- calendars, lists, Google, account
  const toggleCalendar = useCallback(async (id: string, sel: boolean) => {
    if (!guard()) return;
    setCalendars((c) => c.map((x) => (x.id === id ? { ...x, selected: sel } : x)));
    try {
      const saved = await api.patchCalendar(id, { selected: sel });
      setCalendars((c) => c.map((x) => (x.id === id ? saved : x)));
      if (sel) { loaded.current = []; void refreshRef.current(); }
    } catch (e) { setCalendars((c) => c.map((x) => (x.id === id ? { ...x, selected: !sel } : x))); report(e, 'Changing the calendar'); }
  }, [api, guard, report]);
  const setCalendarColor = useCallback(async (id: string, color: string | null) => {
    if (!guard()) return;
    setCalendars((c) => c.map((x) => (x.id === id ? { ...x, colorOverride: color } : x)));
    try { const saved = await api.patchCalendar(id, { colorOverride: color }); setCalendars((c) => c.map((x) => (x.id === id ? saved : x))); } catch (e) { report(e, 'Changing the colour'); }
  }, [api, guard, report]);
  const toggleTaskList = useCallback(async (id: string, sel: boolean) => {
    if (!guard()) return;
    setTasks((t) => ({ ...t, lists: t.lists.map((l) => (l.id === id ? { ...l, selected: sel } : l)) }));
    try { await api.patchTaskList(id, { selected: sel }); void refreshTasks(); } catch (e) { setTasks((t) => ({ ...t, lists: t.lists.map((l) => (l.id === id ? { ...l, selected: !sel } : l)) })); report(e, 'Changing the task list'); }
  }, [api, guard, refreshTasks, report]);

  const connectGoogle = useCallback(async (returnTo = '/app') => {
    try { const { url } = await api.googleConnect(returnTo); window.location.assign(url); } catch (e) { report(e, 'Connecting Google'); }
  }, [api, report]);
  const disconnectGoogle = useCallback(async () => {
    try {
      await api.googleDisconnect();
      setMe((m) => (m ? { ...m, google: { connected: false, scopes: [], status: 'none' } } : m));
      setCalendars([]); setEvents([]); setTasks(EMPTY_TASKS); loaded.current = [];
      toast('Google disconnected. Your Google data was removed from Jellytime.');
    } catch (e) { report(e, 'Disconnecting Google'); }
  }, [api, report, toast]);
  const deleteAccount = useCallback(async (): Promise<boolean> => {
    try {
      await api.deleteAccount();
      await cache.current?.clear(session.user.id).catch(() => {});
      await services.auth.signOut();
      return true;
    } catch (e) { report(e, 'Deleting the account'); return false; }
  }, [api, report, services.auth, session.user.id]);
  const signOut = useCallback(async () => {
    await cache.current?.clear(session.user.id).catch(() => {});
    await services.auth.signOut();
  }, [services.auth, session.user.id]);

  // ---------------------------------------------------------------- editor
  const openNew = useCallback((draft: Draft, anchor: Anchor = null) => { if (!defaultCal) { toast('Connect Google Calendar to add events.', 'error'); return; } setEditor({ mode: 'new', draft: { ...draft, calendarId: draft.calendarId || defaultCal }, occ: null, anchor }); }, [defaultCal, toast]);
  const openEdit = useCallback((occ: Occurrence, draft: Draft, anchor: Anchor = null) => { setSelected(occ.key); setEditor({ mode: 'edit', draft, occ, anchor }); }, []);
  const closeEditor = useCallback(() => setEditor(null), []);
  const newDraftAt = useCallback((d: string, startMin = 9 * 60, len = 60): Draft => ({
    title: '', calendarId: defaultCal ?? '', allDay: false, startDate: d, startTime: minToHhmm(startMin), endDate: startMin + len >= 1440 ? addDays(d, 1) : d, endTime: minToHhmm((startMin + len) % 1440), location: '', description: '', repeat: 'none',
  }), [defaultCal]);

  return {
    services, session, phase, fatal, reload: loadAll, me, googleStatus, prefs, setPrefs, zone, view, setView, date, navDir, go, goToday, goDate, dates, range, nowMs, today,
    calendars, calViews, calById, defaultCal, toggleCalendar, setCalendarColor, taskLists: tasks.lists, toggleTaskList,
    events, occurrences, eventsLoading, refreshEvents, createEvent, saveEvent, moveEvent, deleteEvent, undo,
    items, itemByKey, jellyByDate, quickJelly, updateItem, deleteItem, commitItem, placeItem, tasks,
    offline, readOnly, live, syncProblem, retrySync, retrying, connectGoogle, disconnectGoogle, deleteAccount, signOut,
    toasts, toast, dismissToast, scopeAsk, conflict, editor, openNew, openEdit, closeEditor, newDraftAt, selected, setSelected,
  };
}

export { ApiError };
