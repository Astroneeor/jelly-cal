/** Pure helpers between the API shapes and the calendar UI. No React here, so all of it is unit tested. */
import type { ApiEvent, CalendarDto, EventPatch, GoogleStatus, NewEventBody, PrefsDto, TaskDto, TasksDto, ViewKind } from '../api/types';
import { addDays, addMonths, dayNum, daysFrom, dayStartMs, diffDays, hhmmToMin, instantAt, longDate, monthYear, shortDate, startOfWeek, visibleDates } from '../cal/dates';
import type { Draft, MoveTarget } from '../cal/editing';
import type { CalEvent, JellyTask, JellyWindow, Occurrence } from '../cal/model';
import { hueOf, type Hue } from '../design/hues';

// ------------------------------------------------------------------ views and ranges

export function datesFor(view: ViewKind, date: string, weekStart: 0 | 1): string[] {
  if (view === '3day') return daysFrom(date, 3);
  return visibleDates(date, view, weekStart);
}

export function step(view: ViewKind, date: string, dir: 1 | -1): string {
  switch (view) {
    case 'day': return addDays(date, dir);
    case '3day': return addDays(date, 3 * dir);
    case 'week': return addDays(date, 7 * dir);
    case 'agenda': return addDays(date, 14 * dir);
    case 'month': return addMonths(date, dir);
  }
}

export function rangeOf(view: ViewKind, date: string, weekStart: 0 | 1, zone: string): { startMs: number; endMs: number } {
  const ds = datesFor(view, date, weekStart);
  return { startMs: dayStartMs(ds[0]!, zone), endMs: dayStartMs(addDays(ds[ds.length - 1]!, 1), zone) };
}

/** "December 2026", "Dec 1 – 7", "Tuesday, December 1". */
export function titleFor(view: ViewKind, date: string, weekStart: 0 | 1): { main: string; sub: string } {
  if (view === 'month') return { main: monthYear(date).split(' ')[0]!, sub: date.slice(0, 4) };
  if (view === 'day') { const [wd, ...rest] = longDate(date).split(', '); return { main: rest.join(', '), sub: wd ?? '' }; }
  const ds = datesFor(view, date, weekStart);
  const a = ds[0]!;
  const b = ds[ds.length - 1]!;
  const main = a.slice(0, 7) === b.slice(0, 7) ? `${shortDate(a)} – ${dayNum(b)}` : `${shortDate(a)} – ${shortDate(b)}`;
  return { main, sub: b.slice(0, 4) };
}

/** Phones show day or 3-day; a stored week view falls back to 3-day there. */
export function viewForWidth(view: ViewKind, width: number): ViewKind {
  if (width < 900 && view === 'week') return '3day';
  return view;
}

export const startOfView = (view: ViewKind, date: string, weekStart: 0 | 1): string => (view === 'week' ? startOfWeek(date, weekStart) : date);

// ------------------------------------------------------------------ events

/** Replaces everything the fetch covered with what it returned, keeps the rest. */
export function mergeEvents(existing: readonly ApiEvent[], fetched: readonly ApiEvent[], fromMs: number, toMs: number, zone: string): ApiEvent[] {
  const covered = (e: ApiEvent): boolean => {
    const s = e.allDay ? dayStartMs(e.start, zone) : Date.parse(e.start);
    const en = e.allDay ? dayStartMs(e.end, zone) : Date.parse(e.end);
    return s < toMs && en > fromMs;
  };
  const ids = new Set(fetched.map((e) => e.id));
  return [...existing.filter((e) => !ids.has(e.id) && !covered(e)), ...fetched];
}

export const isRecurringInstance = (e: CalEvent): boolean => !!e.recurringEventId;

/** The patch a drag produces: new start/end (and all-day flag when it crossed between the grid and the all-day row). */
export function patchForMove(o: Occurrence, t: MoveTarget, zone: string): EventPatch {
  if (t.allDay) return { allDay: true, start: t.startDate, end: t.endDate, ...(o.allDay ? {} : { tz: o.event.tz || zone }) };
  return { allDay: false, start: new Date(t.startMs).toISOString(), end: new Date(t.endMs).toISOString(), ...(o.allDay ? { tz: zone } : {}) };
}

export type DraftBody = { ok: true; body: NewEventBody } | { ok: false; error: string };

/** Converts an editor draft (wall-clock fields in the display zone) to the create body. */
export function bodyFromDraft(d: Draft, zone: string): DraftBody {
  const title = d.title.trim() || '(No title)';
  const extra = { ...(d.location.trim() ? { location: d.location.trim() } : {}), ...(d.description.trim() ? { description: d.description.trim() } : {}) };
  if (d.allDay) {
    if (d.endDate < d.startDate) return { ok: false, error: 'The end date is before the start date.' };
    return { ok: true, body: { calendarId: d.calendarId, title, allDay: true, start: d.startDate, end: addDays(d.endDate, 1), tz: zone, ...extra } };
  }
  const s = instantAt(d.startDate, hhmmToMin(d.startTime), zone);
  const e = instantAt(d.endDate, hhmmToMin(d.endTime), zone);
  if (e <= s) return { ok: false, error: 'The event must end after it starts.' };
  return { ok: true, body: { calendarId: d.calendarId, title, allDay: false, start: new Date(s).toISOString(), end: new Date(e).toISOString(), tz: zone, ...extra } };
}

/** Only the fields that changed, so a recurring "all events" edit does not rewrite what the user left alone. */
export function patchFromDraft(base: CalEvent, d: Draft, zone: string): { ok: true; patch: EventPatch } | { ok: false; error: string } {
  const r = bodyFromDraft(d, zone);
  if (!r.ok) return r;
  const b = r.body;
  const patch: Record<string, unknown> = {};
  if (b.title !== base.title) patch.title = b.title;
  if ((b.location ?? '') !== (base.location ?? '')) patch.location = b.location ?? '';
  if ((b.description ?? '') !== (base.description ?? '')) patch.description = b.description ?? '';
  if (b.allDay !== base.allDay) patch.allDay = b.allDay;
  const sameInstant = (x: string, y: string) => (b.allDay ? x === y : Date.parse(x) === Date.parse(y));
  if (b.allDay !== base.allDay || !sameInstant(b.start, base.start) || !sameInstant(b.end, base.end)) { patch.start = b.start; patch.end = b.end; if (b.allDay !== base.allDay) patch.tz = b.tz; }
  if (b.calendarId !== base.calendarId) patch.calendarId = b.calendarId;
  return { ok: true, patch: patch as EventPatch };
}

/** Applies a patch to a local copy (optimistic update). */
export const applyPatch = (e: ApiEvent, p: EventPatch): ApiEvent => ({ ...e, ...p } as ApiEvent);

// ------------------------------------------------------------------ calendars

export interface CalView { readonly id: string; readonly name: string; readonly hue: Hue; readonly readOnly: boolean; readonly primary: boolean; readonly selected: boolean; readonly hiddenInGoogle: boolean; readonly sync: CalendarDto['sync'] }
export const calView = (c: CalendarDto): CalView => ({ id: c.id, name: c.name, hue: hueOf(c.colorOverride || c.color, c.id), readOnly: c.readOnly, primary: c.primary, selected: c.selected, hiddenInGoogle: c.hiddenInGoogle, sync: c.sync });

// ------------------------------------------------------------------ sync problems

/** What to tell the user when Google sync is broken: Google wants a reconnect, or refused access to some or all calendars. */
export interface SyncProblem {
  readonly kind: 'reconnect' | 'refused' | 'partial';
  /** Names of the calendars whose last sync failed (shown ones only). */
  readonly calendars: readonly string[];
  readonly title: string;
  readonly detail: string;
}

const listNames = (names: readonly string[]): string => {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
};

/**
 * Reads the server's signals: `/api/me` google.status `needs_reconnect`, and `sync: 'error'` on calendars (the server
 * sets it when Google refuses a calendar sync, e.g. the Calendar API is disabled for the app or access was revoked).
 */
export function syncProblem(status: GoogleStatus, calendars: readonly Pick<CalendarDto, 'name' | 'selected' | 'sync'>[]): SyncProblem | null {
  const failed = calendars.filter((c) => c.selected && c.sync === 'error').map((c) => c.name);
  if (status === 'needs_reconnect') {
    return { kind: 'reconnect', calendars: failed, title: 'Google needs you to reconnect.', detail: 'Your calendar is shown as last synced; changes cannot be saved until you reconnect.' };
  }
  if (!failed.length) return null;
  const shown = calendars.filter((c) => c.selected).length;
  if (failed.length === shown) {
    return {
      kind: 'refused', calendars: failed,
      title: 'Google refused access to your calendars.',
      detail: 'Events shown are from the last successful sync. If you manage this app, make sure the Google Calendar API is enabled, then retry.',
    };
  }
  return {
    kind: 'partial', calendars: failed,
    title: `Couldn't sync ${listNames(failed)}.`,
    detail: `Google refused access to ${failed.length === 1 ? 'this calendar' : 'these calendars'}, so ${failed.length === 1 ? 'it shows' : 'they show'} what was synced last. If you manage this app, make sure the Google Calendar API is enabled, then retry.`,
  };
}

/** The calendar new events go to: the preference if writable and shown, else the primary, else any writable one. */
export function defaultCalendar(cals: readonly CalendarDto[], pref: string | null): string | null {
  const writable = cals.filter((c) => !c.readOnly);
  return (writable.find((c) => c.id === pref && c.selected) ?? writable.find((c) => c.primary) ?? writable.find((c) => c.selected) ?? writable[0])?.id ?? null;
}

// ------------------------------------------------------------------ jelly

export type JellyKind = 'task' | 'own';
/** A Google Task or an app-native jelly task, seen the same way by the tray, the grid and the solver. */
export interface JellyItem {
  readonly kind: JellyKind;
  readonly id: string;
  /** Unique across kinds: "task:<id>" / "own:<id>". Used as the solver's task id. */
  readonly key: string;
  readonly title: string;
  readonly durationMin: number;
  readonly window?: JellyWindow;
  readonly date?: string;
  readonly pinMin?: number;
  readonly done: boolean;
  readonly listId?: string;
  readonly notes?: string;
  readonly due?: string;
}

export const keyOf = (kind: JellyKind, id: string): string => `${kind}:${id}`;
export function parseKey(key: string): { kind: JellyKind; id: string } | null {
  const i = key.indexOf(':');
  const kind = key.slice(0, i);
  return kind === 'task' || kind === 'own' ? { kind, id: key.slice(i + 1) } : null;
}

export function taskItem(t: TaskDto): JellyItem {
  const date = t.jelly.date ?? t.due;
  return {
    kind: 'task', id: t.id, key: keyOf('task', t.id), title: t.title || '(Untitled task)', durationMin: t.jelly.durationMin || 30,
    done: t.completed || t.jelly.done, listId: t.listId,
    ...(t.jelly.window ? { window: t.jelly.window } : {}), ...(date ? { date } : {}), ...(t.jelly.pinMin !== undefined && t.jelly.pinMin !== null ? { pinMin: t.jelly.pinMin } : {}),
    ...(t.notes ? { notes: t.notes } : {}), ...(t.due ? { due: t.due } : {}),
  };
}

export function ownItem(j: JellyTask): JellyItem {
  return { kind: 'own', id: j.id, key: keyOf('own', j.id), title: j.title, durationMin: j.durationMin, done: j.done, date: j.date, ...(j.window ? { window: j.window } : {}), ...(j.pinMin !== undefined ? { pinMin: j.pinMin } : {}) };
}

export function jellyItems(tasks: TasksDto, own: readonly JellyTask[]): JellyItem[] {
  const selected = new Set(tasks.lists.filter((l) => l.selected).map((l) => l.id));
  return [...own.map(ownItem), ...tasks.tasks.filter((t) => selected.has(t.listId)).map(taskItem)];
}

/** What the solver sees: open, dated items. */
export const solverTasks = (items: readonly JellyItem[]): JellyTask[] =>
  items.filter((i) => !i.done && i.date).map((i) => ({ id: i.key, title: i.title, date: i.date!, durationMin: i.durationMin, done: false, ...(i.window ? { window: i.window } : {}), ...(i.pinMin !== undefined ? { pinMin: i.pinMin } : {}) }));

/** Tray groups: the focused day, undated waiting tasks per list, and own tasks on other days. */
export function trayGroups(items: readonly JellyItem[], tasks: TasksDto, focusDate: string): { day: JellyItem[]; waiting: { listId: string; title: string; items: JellyItem[] }[]; later: JellyItem[]; overdue: JellyItem[] } {
  const open = items.filter((i) => !i.done);
  const day = open.filter((i) => i.date === focusDate);
  const overdue = open.filter((i) => i.date && i.date < focusDate && diffDays(i.date, focusDate) <= 30);
  const later = open.filter((i) => i.date && i.date > focusDate).sort((a, b) => (a.date! < b.date! ? -1 : 1));
  const waiting = tasks.lists.filter((l) => l.selected).map((l) => ({ listId: l.id, title: l.title, items: open.filter((i) => !i.date && i.kind === 'task' && i.listId === l.id) })).filter((g) => g.items.length > 0);
  return { day, waiting, later, overdue };
}

export const DURATIONS: readonly number[] = [15, 30, 45, 60, 90, 120, 180];

/** Default prefs before the server answers. */
export function fallbackPrefs(zone: string): PrefsDto {
  return { view: 'week', theme: 'system', weekStart: 1, hour12: false, zone, extraZones: [], workStart: '09:00', workEnd: '18:00', defaultCalendarId: null, jelly: true };
}

/** A friendly relative label for a date: "Today", "Tomorrow", "Yesterday" or "Thu, Dec 3". */
export function relDay(date: string, today: string): string {
  const d = diffDays(today, date);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  return shortDate(date);
}
