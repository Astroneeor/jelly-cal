/**
 * Google resources ⇄ mirror rows ⇄ API DTOs.
 *
 * API ids are opaque and URL-safe (no `/`, `@`, `#`, `%`), because Google calendar ids are e-mail-like and proxies
 * (Cloudflare, Traefik) may reject encoded slashes in paths:
 *   calendar  `gc_<base64url(googleCalendarId)>`
 *   event     `ge_<base64url(googleCalendarId + "\n" + googleEventId)>`
 * Task and task-list ids are Google's own (already URL-safe).
 */
import type { CalEvent } from '../../../src/cal/model';
import { parseRRule } from '../../../src/cal/recurrence';
import type { CalendarRow, EventRow, TaskRow } from '../db/types';
import type { GCalendarListEntry, GEvent, GTask } from './types';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s: string): string | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  const out = Buffer.from(s, 'base64url').toString('utf8');
  return b64(out) === s ? out : null;
};

export const calendarApiId = (googleCalId: string) => `gc_${b64(googleCalId)}`;
export function parseCalendarApiId(id: string): string | null {
  if (!id.startsWith('gc_')) return null;
  const v = unb64(id.slice(3));
  return v && v.length <= 1024 ? v : null;
}
export const eventApiId = (googleCalId: string, googleEventId: string) => `ge_${b64(`${googleCalId}\n${googleEventId}`)}`;
export function parseEventApiId(id: string): { calendarId: string; eventId: string } | null {
  if (!id.startsWith('ge_')) return null;
  const v = unb64(id.slice(3));
  if (!v) return null;
  const i = v.indexOf('\n');
  if (i <= 0 || i === v.length - 1) return null;
  return { calendarId: v.slice(0, i), eventId: v.slice(i + 1) };
}

const PAD_MS = 14 * 3_600_000;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const addDays = (d: string, n: number) => new Date(dayMs(d) + n * 86_400_000).toISOString().slice(0, 10);

/** A Google event as a mirror row; null for cancelled or unreadable items. */
export function eventRowFromGoogle(owner: string, calendarId: string, g: GEvent, calTz: string | null): EventRow | null {
  if (!g.id || g.status === 'cancelled' || !g.start || !g.end) return null;
  const tz = g.start.timeZone ?? calTz ?? 'UTC';
  const common = {
    ownerId: owner, calendarId, googleId: g.id, recurringEventId: g.recurringEventId ?? null, title: g.summary ?? '',
    tz, location: g.location || null, description: g.description || null, etag: g.etag ?? null, htmlLink: g.htmlLink ?? null,
    updated: g.updated ? new Date(g.updated).toISOString() : null, status: g.status ?? 'confirmed',
  };
  if (g.start.date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(g.start.date)) return null;
    const end = g.end.date && g.end.date > g.start.date ? g.end.date : addDays(g.start.date, 1);
    return { ...common, allDay: true, startAt: null, endAt: null, startDate: g.start.date, endDate: end,
      rangeStart: new Date(dayMs(g.start.date) - PAD_MS).toISOString(), rangeEnd: new Date(dayMs(end) + PAD_MS).toISOString() };
  }
  const s = Date.parse(g.start.dateTime ?? '');
  const e = Date.parse(g.end.dateTime ?? '');
  if (Number.isNaN(s) || Number.isNaN(e)) return null;
  const startAt = new Date(s).toISOString();
  const endAt = new Date(Math.max(e, s)).toISOString();
  return { ...common, allDay: false, startAt, endAt, startDate: null, endDate: null, rangeStart: startAt, rangeEnd: endAt };
}

export type EventDto = CalEvent & { readonly etag: string | null };

const readOnlyRole = (role: string) => role === 'reader' || role === 'freeBusyReader';

/** Mirror row → `CalEvent` of src/cal/model.ts plus etag. */
export function eventDto(e: EventRow, cal: Pick<CalendarRow, 'accessRole'> | undefined): EventDto {
  return {
    id: eventApiId(e.calendarId, e.googleId),
    calendarId: calendarApiId(e.calendarId),
    source: 'google',
    title: e.title.trim() || '(No title)',
    allDay: e.allDay,
    start: (e.allDay ? e.startDate : e.startAt) ?? '',
    end: (e.allDay ? e.endDate : e.endAt) ?? '',
    tz: e.tz,
    ...(e.description ? { description: e.description } : {}),
    ...(e.location ? { location: e.location } : {}),
    googleId: e.googleId,
    ...(e.recurringEventId ? { recurringEventId: e.recurringEventId } : {}),
    ...(cal && readOnlyRole(cal.accessRole) ? { readOnly: true } : {}),
    ...(e.htmlLink ? { htmlLink: e.htmlLink } : {}),
    etag: e.etag,
  };
}

export interface CalendarDto {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly colorOverride?: string;
  readonly readOnly: boolean;
  readonly primary: boolean;
  readonly hiddenInGoogle: boolean;
  readonly selected: boolean;
  readonly sync: 'idle' | 'syncing' | 'error';
}

export const calendarDto = (c: CalendarRow): CalendarDto => ({
  id: calendarApiId(c.googleId),
  name: c.summary,
  color: c.color,
  ...(c.colorOverride ? { colorOverride: c.colorOverride } : {}),
  readOnly: readOnlyRole(c.accessRole),
  primary: c.primary,
  hiddenInGoogle: c.hiddenInGoogle,
  selected: c.selected,
  sync: c.syncStatus,
});

const ROLES = new Set(['owner', 'writer', 'reader', 'freeBusyReader']);
export function calendarEntry(c: GCalendarListEntry) {
  return {
    googleId: c.id,
    summary: c.summaryOverride || c.summary || c.id,
    color: /^#[0-9a-fA-F]{6}$/.test(c.backgroundColor ?? '') ? c.backgroundColor! : '#7c9cff',
    accessRole: ROLES.has(c.accessRole ?? '') ? c.accessRole! : 'reader',
    primary: !!c.primary,
    hiddenInGoogle: !!c.hidden,
    timeZone: c.timeZone ?? null,
    // First sight: show what the user shows in Google (and always the primary calendar).
    defaultSelected: !!c.primary || (!!c.selected && !c.hidden),
  };
}

/** Google Tasks `due` is an RFC 3339 timestamp whose date part is the due date (the time is always discarded). */
export function taskFromGoogle(t: GTask): Omit<TaskRow, 'ownerId' | 'listId'> | null {
  if (!t.id || t.deleted) return null;
  return {
    googleId: t.id,
    title: t.title ?? '',
    notes: t.notes || null,
    due: t.due && /^\d{4}-\d{2}-\d{2}/.test(t.due) ? t.due.slice(0, 10) : null,
    completed: t.status === 'completed',
    position: t.position ?? null,
    parent: t.parent ?? null,
    updated: t.updated ? new Date(t.updated).toISOString() : null,
  };
}

/** Body for events.insert / events.patch from API fields. A patch names the unused half of start/end as null so an all-day ⇄ timed change is accepted. */
export function googleBody(ev: { title?: string; allDay?: boolean; start?: string; end?: string; tz?: string; location?: string; description?: string }, patch: boolean): GEvent {
  const body: GEvent = {};
  if (ev.title !== undefined) body.summary = ev.title;
  if (ev.location !== undefined) body.location = ev.location;
  if (ev.description !== undefined) body.description = ev.description;
  if (ev.start !== undefined && ev.end !== undefined && ev.allDay !== undefined) {
    if (ev.allDay) {
      const end = ev.end > ev.start ? ev.end : addDays(ev.start, 1);
      body.start = { date: ev.start, ...(patch ? { dateTime: null, timeZone: null } : {}) };
      body.end = { date: end, ...(patch ? { dateTime: null, timeZone: null } : {}) };
    } else {
      body.start = { dateTime: ev.start, ...(ev.tz ? { timeZone: ev.tz } : {}), ...(patch ? { date: null } : {}) };
      body.end = { dateTime: ev.end, ...(ev.tz ? { timeZone: ev.tz } : {}), ...(patch ? { date: null } : {}) };
    }
  }
  return body;
}

/** A Google event as the CalEvent shape used by src/cal/google/series.ts (master shifting and RRULE splitting). */
export function calEventFromGoogle(calendarId: string, g: GEvent, calTz: string | null): CalEvent | null {
  const row = eventRowFromGoogle('x', calendarId, g, calTz);
  if (!row) return null;
  const dto = eventDto(row, undefined);
  const { etag: _e, ...ev } = dto;
  const rule = g.recurrence?.map(parseRRule).find((r) => r !== null) ?? undefined;
  return { ...ev, ...(rule ? { recurrence: rule } : {}), ...(g.recurrence?.length ? { rawRecurrence: g.recurrence } : {}) };
}
