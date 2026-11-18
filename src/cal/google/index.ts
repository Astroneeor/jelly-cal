/** Wires the Google pieces from build configuration. With no client id there is nothing to wire: the app is a local calendar. */
import { addDays, instantAt, weekday } from '../dates';
import type { CalEvent } from '../model';
import { GisAuth, readClientId } from './auth';
import { FakeAuth, FakeGoogleApi } from './fake';
import { RestGoogleApi } from './rest';
import { GoogleSync } from './sync';

export interface GoogleWiring {
  readonly configured: boolean;
  readonly mock: boolean;
  readonly sync: GoogleSync | null;
  /** True when the last browser session was connected, so a silent reconnect is worth trying. */
  readonly hadSession: boolean;
}

// Read by name so the bundler inlines only these two values. A Google OAuth *client id* is public by design; there is no secret.
const CLIENT_ID = readClientId(import.meta.env.VITE_GOOGLE_CLIENT_ID);
const MOCK = import.meta.env.VITE_GOOGLE_MOCK === '1';
export const googleConfigured = CLIENT_ID !== '' || MOCK;

function demoEvents(zone: string, today: string): Record<string, CalEvent[]> {
  const mk = (n: number, id: string, title: string, date: string, from: number, to: number, extra: Partial<CalEvent> = {}): CalEvent => ({
    id: `google:work@example.com/${id}`, googleId: id, calendarId: 'google:work@example.com', source: 'google', title, allDay: false,
    start: new Date(instantAt(addDays(date, n), from, zone)).toISOString(), end: new Date(instantAt(addDays(date, n), to, zone)).toISOString(), tz: zone, ...extra,
  });
  const out: CalEvent[] = [];
  for (let d = -14; d < 28; d += 1) out.push(mk(d, `sd${d}`, 'Team standup', today, 9 * 60 + 30, 9 * 60 + 45));
  out.push(mk(0, 'rev', 'Design review', today, 14 * 60, 15 * 60 + 30), mk(0, 'sam', '1:1 with Sam', today, 14 * 60 + 30, 15 * 60), mk(1, 'plan', 'Quarter planning', today, 10 * 60, 12 * 60));
  out.push({ id: 'google:work@example.com/off', googleId: 'off', calendarId: 'google:work@example.com', source: 'google', title: 'Offsite', allDay: true, start: addDays(today, 3), end: addDays(today, 5), tz: zone });
  // A repeating event, so series editing can be tried in the demo: every week on today's weekday.
  out.push({
    id: 'google:work@example.com/wk', googleId: 'wk', calendarId: 'google:work@example.com', source: 'google', title: 'Weekly review', allDay: false,
    start: new Date(instantAt(addDays(today, -21), 16 * 60, zone)).toISOString(), end: new Date(instantAt(addDays(today, -21), 16 * 60 + 30, zone)).toISOString(), tz: zone,
    recurrence: { freq: 'WEEKLY', interval: 1, byDay: [weekday(today)] },
  });
  // Secondary, shared and subscribed calendars, so listing, toggling and picking a calendar can be tried without a Google account.
  const other = (cal: string, id: string, title: string, day: number, allDay: boolean, from = 0, to = 0): CalEvent => ({
    id: `google:${cal}/${id}`, googleId: id, calendarId: `google:${cal}`, source: 'google', title, allDay, tz: zone,
    start: allDay ? addDays(today, day) : new Date(instantAt(addDays(today, day), from, zone)).toISOString(),
    end: allDay ? addDays(today, day + 1) : new Date(instantAt(addDays(today, day), to, zone)).toISOString(),
  });
  return {
    'work@example.com': out,
    'home@example.com': [other('home@example.com', 'hm1', 'Groceries', 0, false, 17 * 60, 17 * 60 + 45), other('home@example.com', 'hm2', 'Plumber visit', 2, false, 9 * 60, 10 * 60)],
    'family@group.calendar.google.com': [other('family@group.calendar.google.com', 'fm1', 'Family dinner', 1, false, 18 * 60, 19 * 60 + 30), other('family@group.calendar.google.com', 'fm2', 'School concert', 4, false, 19 * 60, 20 * 60 + 30)],
    'en.canadian#holiday@group.v.calendar.google.com': [other('en.canadian#holiday@group.v.calendar.google.com', 'hol1', 'Public holiday (demo)', 2, true)],
    'addressbook#contacts@group.v.calendar.google.com': [other('addressbook#contacts@group.v.calendar.google.com', 'bd1', "Sam's birthday", 3, true)],
  };
}

export function createGoogle(zone: string, today: string): GoogleWiring {
  if (MOCK) {
    const auth = new FakeAuth('signed-out');
    const api = new FakeGoogleApi([
      { id: 'work@example.com', name: 'Work (demo Google)', color: '#e5848b', primary: true, accessRole: 'owner', timeZone: zone },
      { id: 'home@example.com', name: 'Home (demo Google)', color: '#59c3d6', primary: false, accessRole: 'owner', timeZone: zone },
      { id: 'family@group.calendar.google.com', name: 'Family (shared, demo Google)', color: '#e8b05c', primary: false, accessRole: 'writer', timeZone: zone },
      { id: 'en.canadian#holiday@group.v.calendar.google.com', name: 'Holidays (subscribed, demo Google)', color: '#6fcf97', primary: false, accessRole: 'reader', timeZone: zone },
      { id: 'addressbook#contacts@group.v.calendar.google.com', name: 'Birthdays (subscribed, demo Google)', color: '#b58cf0', primary: false, accessRole: 'reader', timeZone: zone },
    ], demoEvents(zone, today));
    return { configured: true, mock: true, sync: new GoogleSync(auth, api), hadSession: false };
  }
  if (!CLIENT_ID) return { configured: false, mock: false, sync: null, hadSession: false };
  const auth = new GisAuth(CLIENT_ID);
  let sync: GoogleSync | null = null;
  const api = new RestGoogleApi({
    fetch: (...a) => fetch(...a),
    getToken: (force) => auth.getToken(force),
    fallbackTz: zone,
    onRetry: (i) => sync?.announce(`${i.reason}. Retrying in ${Math.ceil(i.waitMs / 1000)}s (attempt ${i.attempt}).`),
  });
  sync = new GoogleSync(auth, api);
  return { configured: true, mock: false, sync, hadSession: auth.hadSession() };
}
