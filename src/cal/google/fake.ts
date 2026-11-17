/** In-memory Google Calendar for tests and the offline demo (VITE_GOOGLE_MOCK=1). Not used in a normal build. */
import type { CalEvent } from '../model';
import { GoogleApiError, type AuthStatus, type GoogleApi, type GoogleAuth, type GoogleCalendarInfo, type TimeRange } from './types';

export class FakeGoogleApi implements GoogleApi {
  calendars: GoogleCalendarInfo[];
  events = new Map<string, CalEvent[]>();
  calls: string[] = [];
  /** Set to make the next call fail, once. */
  failNext: GoogleApiError | null = null;
  private seq = 1;

  constructor(calendars: GoogleCalendarInfo[], seed: Record<string, CalEvent[]> = {}) {
    this.calendars = calendars;
    for (const c of calendars) this.events.set(c.id, [...(seed[c.id] ?? [])]);
  }

  private gate(name: string) {
    this.calls.push(name);
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
  }
  listCalendars() { this.gate('listCalendars'); return Promise.resolve([...this.calendars]); }
  listEvents(calendarId: string, range: TimeRange) {
    this.gate('listEvents');
    const lo = Date.parse(range.timeMin);
    const hi = Date.parse(range.timeMax);
    return Promise.resolve((this.events.get(calendarId) ?? []).filter((e) => {
      const s = e.allDay ? Date.parse(`${e.start}T00:00:00Z`) : Date.parse(e.start);
      const en = e.allDay ? Date.parse(`${e.end}T00:00:00Z`) : Date.parse(e.end);
      return s < hi + 86_400_000 && en > lo - 86_400_000;
    }));
  }
  createEvent(calendarId: string, event: CalEvent) {
    this.gate('createEvent');
    const gid = `fake${this.seq++}`;
    const made: CalEvent = { ...event, googleId: gid, id: `google:${calendarId}/${gid}`, calendarId: `google:${calendarId}`, source: 'google' };
    this.events.set(calendarId, [...(this.events.get(calendarId) ?? []), made]);
    return Promise.resolve(made);
  }
  updateEvent(calendarId: string, googleId: string, event: CalEvent) {
    this.gate('updateEvent');
    const list = this.events.get(calendarId) ?? [];
    if (!list.some((e) => e.googleId === googleId)) throw new GoogleApiError('not-found', 'gone', 404);
    const next = { ...event, googleId, id: `google:${calendarId}/${googleId}` };
    this.events.set(calendarId, list.map((e) => (e.googleId === googleId ? next : e)));
    return Promise.resolve(next);
  }
  deleteEvent(calendarId: string, googleId: string) {
    this.gate('deleteEvent');
    this.events.set(calendarId, (this.events.get(calendarId) ?? []).filter((e) => e.googleId !== googleId));
    return Promise.resolve();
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
