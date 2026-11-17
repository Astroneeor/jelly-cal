import { addDays, diffDays } from '../dates';
import type { CalEvent } from '../model';
import { formatRRule, parseRRule } from '../recurrence';
import type { GoogleCalendarInfo } from './types';

export const gcalCalendarId = (googleCalId: string): string => `google:${googleCalId}`;

export interface GEventTime { date?: string | null; dateTime?: string | null; timeZone?: string | null }
export interface GEvent {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: GEventTime;
  end?: GEventTime;
  recurrence?: string[];
  recurringEventId?: string;
}

export function fromGoogle(g: GEvent, cal: Pick<GoogleCalendarInfo, 'id' | 'accessRole' | 'timeZone'>, fallbackTz: string): CalEvent | null {
  if (!g.id || g.status === 'cancelled' || !g.start || !g.end) return null;
  const readOnly = cal.accessRole === 'reader' || cal.accessRole === 'freeBusyReader';
  const rule = g.recurrence?.map(parseRRule).find((r) => r !== null) ?? undefined;
  const base = {
    id: `${gcalCalendarId(cal.id)}/${g.id}`,
    googleId: g.id,
    calendarId: gcalCalendarId(cal.id),
    source: 'google' as const,
    title: g.summary?.trim() || '(No title)',
    ...(g.description ? { description: g.description } : {}),
    ...(g.location ? { location: g.location } : {}),
    ...(g.htmlLink ? { htmlLink: g.htmlLink } : {}),
    ...(g.recurringEventId ? { recurringEventId: g.recurringEventId } : {}),
    ...(rule ? { recurrence: rule } : {}),
    ...(g.recurrence?.length ? { rawRecurrence: g.recurrence } : {}),
    ...(readOnly ? { readOnly: true } : {}),
  };
  if (g.start.date) {
    return { ...base, allDay: true, start: g.start.date, end: g.end.date ?? addDays(g.start.date, 1), tz: g.start.timeZone ?? cal.timeZone ?? fallbackTz };
  }
  if (!g.start.dateTime || !g.end.dateTime) return null;
  const s = Date.parse(g.start.dateTime);
  const e = Date.parse(g.end.dateTime);
  if (Number.isNaN(s) || Number.isNaN(e)) return null;
  return { ...base, allDay: false, start: new Date(s).toISOString(), end: new Date(e).toISOString(), tz: g.start.timeZone ?? cal.timeZone ?? fallbackTz };
}

/**
 * Body for events.insert / events.patch. `withRecurrence` is only true for a brand-new series; `recurrence` (raw lines)
 * overrides it. A patch names the unused half of start/end as null so an all-day <-> timed change is accepted.
 */
export function toGoogle(ev: CalEvent, withRecurrence: boolean, recurrence?: readonly string[], patch = false): GEvent {
  const body: GEvent = { summary: ev.title, description: ev.description ?? '', location: ev.location ?? '' };
  if (ev.allDay) {
    body.start = { date: ev.start, ...(patch ? { dateTime: null, timeZone: null } : {}) };
    body.end = { date: diffDays(ev.start, ev.end) >= 1 ? ev.end : addDays(ev.start, 1), ...(patch ? { dateTime: null, timeZone: null } : {}) };
  } else {
    body.start = { dateTime: ev.start, timeZone: ev.tz, ...(patch ? { date: null } : {}) };
    body.end = { dateTime: ev.end, timeZone: ev.tz, ...(patch ? { date: null } : {}) };
  }
  if (recurrence) body.recurrence = [...recurrence];
  else if (withRecurrence && ev.recurrence) body.recurrence = [formatRRule(ev.recurrence)];
  return body;
}
