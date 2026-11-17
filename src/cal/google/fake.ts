/** In-memory Google Calendar for tests and the offline demo (VITE_GOOGLE_MOCK=1). Not used in a normal build. */
import { addDays, diffDays } from '../dates';
import type { CalEvent } from '../model';
import { expandEvent, formatRRule, parseRRule } from '../recurrence';
import { GoogleApiError, type AuthStatus, type GoogleApi, type GoogleAuth, type GoogleCalendarInfo, type TimeRange } from './types';

const INSTANCE = /^(.+)_(\d{8}(?:T\d{6}Z)?)$/;
const stampOf = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/**
 * Models what matters of Calendar v3 for series: a master holds RRULE lines; listing with singleEvents expands it into
 * instances with ids `<masterId>_<start>` and `recurringEventId`; patching an instance id records an exception;
 * deleting one cancels it; the master id changes or deletes the whole series; move keeps the id.
 */
export class FakeGoogleApi implements GoogleApi {
  calendars: GoogleCalendarInfo[];
  /** Stored records per calendar: plain events, series masters and recorded exceptions. */
  events = new Map<string, CalEvent[]>();
  cancelled = new Set<string>();
  calls: string[] = [];
  /** Set to make the next call fail, once. */
  failNext: GoogleApiError | null = null;
  private seq = 1;

  constructor(calendars: GoogleCalendarInfo[], seed: Record<string, CalEvent[]> = {}) {
    this.calendars = calendars;
    for (const c of calendars) this.events.set(c.id, (seed[c.id] ?? []).map((e) => (e.recurrence && !e.rawRecurrence ? { ...e, rawRecurrence: [formatRRule(e.recurrence)] } : e)));
  }

  private gate(name: string) {
    this.calls.push(name);
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
  }
  private list(calendarId: string): CalEvent[] { return this.events.get(calendarId) ?? []; }
  private withRule(e: CalEvent, recurrence: readonly string[] | undefined): CalEvent {
    if (!recurrence) return e;
    const rule = recurrence.map(parseRRule).find((r) => r !== null) ?? undefined;
    const { recurrence: _r, rawRecurrence: _w, ...rest } = e;
    return { ...rest, ...(rule ? { recurrence: rule } : {}), ...(recurrence.length ? { rawRecurrence: [...recurrence] } : {}) };
  }
  private clean(e: CalEvent): CalEvent { const { recurrence: _r, rawRecurrence: _w, exdates: _x, ...rest } = e; return rest; }

  listCalendars() { this.gate('listCalendars'); return Promise.resolve([...this.calendars]); }
  listEvents(calendarId: string, range: TimeRange) {
    this.gate('listEvents');
    const lo = Date.parse(range.timeMin);
    const hi = Date.parse(range.timeMax);
    const out: CalEvent[] = [];
    const stored = this.list(calendarId);
    for (const e of stored) {
      if (e.recurrence) {
        // UNTIL with a time (what Google writes for timed series) cuts at that instant, not at the end of its date.
        const u = /UNTIL=(\d{8})T(\d{2})(\d{2})(\d{2})Z/i.exec((e.rawRecurrence ?? []).join(';'));
        const untilMs = u ? Date.parse(`${u[1]!.slice(0, 4)}-${u[1]!.slice(4, 6)}-${u[1]!.slice(6, 8)}T${u[2]}:${u[3]}:${u[4]}Z`) : Infinity;
        for (const o of expandEvent(e, lo, hi, e.tz)) {
          if (o.startMs > untilMs) continue;
          const day = o.instanceDate ?? o.startDate;
          const gid = `${e.googleId}_${e.allDay ? day.replace(/-/g, '') : stampOf(o.startMs)}`;
          if (this.cancelled.has(gid) || stored.some((x) => x.googleId === gid)) continue;
          out.push({ ...this.clean(e), id: `google:${calendarId}/${gid}`, googleId: gid, recurringEventId: e.googleId!, start: e.allDay ? day : new Date(o.startMs).toISOString(), end: e.allDay ? addDays(day, Math.max(1, diffDays(e.start, e.end))) : new Date(o.endMs).toISOString() });
        }
        continue;
      }
      const s = e.allDay ? Date.parse(`${e.start}T00:00:00Z`) : Date.parse(e.start);
      const en = e.allDay ? Date.parse(`${e.end}T00:00:00Z`) : Date.parse(e.end);
      if (s < hi + 86_400_000 && en > lo - 86_400_000) out.push(e);
    }
    return Promise.resolve(out);
  }
  getEvent(calendarId: string, googleId: string) {
    this.gate('getEvent');
    const e = this.list(calendarId).find((x) => x.googleId === googleId);
    if (!e) throw new GoogleApiError('not-found', 'gone', 404);
    return Promise.resolve(e);
  }
  createEvent(calendarId: string, event: CalEvent, recurrence?: readonly string[]) {
    this.gate('createEvent');
    const gid = `fake${this.seq++}`;
    const made = this.withRule({ ...event, googleId: gid, id: `google:${calendarId}/${gid}`, calendarId: `google:${calendarId}`, source: 'google' }, recurrence ?? (event.recurrence ? [formatRRule(event.recurrence)] : undefined));
    this.events.set(calendarId, [...this.list(calendarId), made]);
    return Promise.resolve(made);
  }
  updateEvent(calendarId: string, googleId: string, event: CalEvent, recurrence?: readonly string[]) {
    this.gate('updateEvent');
    const list = this.list(calendarId);
    const found = list.find((e) => e.googleId === googleId);
    const id = `google:${calendarId}/${googleId}`;
    if (!found) {
      const m = INSTANCE.exec(googleId);
      const master = m ? list.find((e) => e.googleId === m[1] && e.recurrence) : undefined;
      if (!master) throw new GoogleApiError('not-found', 'gone', 404);
      const exc: CalEvent = { ...this.clean(event), googleId, id, recurringEventId: master.googleId! };
      this.events.set(calendarId, [...list, exc]);
      return Promise.resolve(exc);
    }
    const next = this.withRule({ ...found, ...event, googleId, id, calendarId: found.calendarId }, recurrence ?? found.rawRecurrence);
    this.events.set(calendarId, list.map((e) => (e.googleId === googleId ? next : e)));
    return Promise.resolve(next);
  }
  deleteEvent(calendarId: string, googleId: string) {
    this.gate('deleteEvent');
    const list = this.list(calendarId);
    const found = list.find((e) => e.googleId === googleId);
    if (found) this.events.set(calendarId, list.filter((e) => e.googleId !== googleId && e.recurringEventId !== googleId));
    else if (INSTANCE.test(googleId)) this.cancelled.add(googleId);
    return Promise.resolve();
  }
  moveEvent(calendarId: string, googleId: string, destinationCalendarId: string) {
    this.gate('moveEvent');
    const list = this.list(calendarId);
    const found = list.find((e) => e.googleId === googleId);
    if (!found) throw new GoogleApiError('not-found', 'gone', 404);
    const re = (e: CalEvent): CalEvent => ({ ...e, calendarId: `google:${destinationCalendarId}`, id: `google:${destinationCalendarId}/${e.googleId}` });
    this.events.set(calendarId, list.filter((e) => e.googleId !== googleId && e.recurringEventId !== googleId));
    this.events.set(destinationCalendarId, [...this.list(destinationCalendarId), ...list.filter((e) => e.googleId === googleId || e.recurringEventId === googleId).map(re)]);
    return Promise.resolve(re(found));
  }
}

export class FakeAuth implements GoogleAuth {
  readonly configured = true;
  private s: AuthStatus;
  private subs = new Set<() => void>();
  constructor(initial: AuthStatus = 'signed-out') { this.s = initial; }
  status() { return this.s; }
  set(s: AuthStatus) { this.s = s; this.subs.forEach((f) => f()); }
  signIn() { this.set('connected'); return Promise.resolve(); }
  silent() { this.set('connected'); return Promise.resolve(); }
  signOut() { this.set('signed-out'); return Promise.resolve(); }
  getToken() { return this.s === 'connected' ? Promise.resolve('fake-token') : Promise.reject(new GoogleApiError('auth', 'Not connected')); }
  subscribe(fn: () => void) { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
}
