/** Editor draft <-> event conversion. Draft fields are wall-clock values in the display zone. */
import { addDays, diffDays, instantAt, hhmmToMin, localDateOf, minToHhmm, wallMinutes, weekday } from './dates';
import type { CalEvent, Occurrence, RecurrenceRule } from './model';

export type RepeatKey = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export interface Draft {
  title: string;
  calendarId: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  /** Inclusive last day for all-day events. */
  endDate: string;
  endTime: string;
  location: string;
  description: string;
  repeat: RepeatKey;
}

export function repeatKeyOf(rule: RecurrenceRule | undefined): RepeatKey {
  if (!rule) return 'none';
  if (rule.until || rule.count || rule.interval !== 1) return 'custom';
  if (rule.freq === 'DAILY') return 'daily';
  if (rule.freq === 'WEEKLY') {
    const d = rule.byDay ?? [];
    if (d.length === 5 && [1, 2, 3, 4, 5].every((x) => d.includes(x))) return 'weekdays';
    return d.length <= 1 ? 'weekly' : 'custom';
  }
  if (rule.freq === 'MONTHLY') return 'monthly';
  return 'yearly';
}

export function ruleFor(key: RepeatKey, startDate: string, existing?: RecurrenceRule): RecurrenceRule | undefined {
  switch (key) {
    case 'none': return undefined;
    case 'daily': return { freq: 'DAILY', interval: 1 };
    case 'weekdays': return { freq: 'WEEKLY', interval: 1, byDay: [1, 2, 3, 4, 5] };
    case 'weekly': return { freq: 'WEEKLY', interval: 1, byDay: [weekday(startDate)] };
    case 'monthly': return { freq: 'MONTHLY', interval: 1 };
    case 'yearly': return { freq: 'YEARLY', interval: 1 };
    case 'custom': return existing;
  }
}

export function draftFromOccurrence(o: Occurrence, zone: string): Draft {
  const e = o.event;
  if (o.allDay) {
    return { title: e.title, calendarId: e.calendarId, allDay: true, startDate: o.startDate, startTime: '09:00', endDate: addDays(o.endDate, -1) < o.startDate ? o.startDate : addDays(o.endDate, -1), endTime: '10:00', location: e.location ?? '', description: e.description ?? '', repeat: repeatKeyOf(e.recurrence) };
  }
  return {
    title: e.title, calendarId: e.calendarId, allDay: false,
    startDate: localDateOf(o.startMs, zone), startTime: minToHhmm(wallMinutes(o.startMs, zone)),
    endDate: localDateOf(o.endMs, zone), endTime: minToHhmm(wallMinutes(o.endMs, zone)),
    location: e.location ?? '', description: e.description ?? '', repeat: repeatKeyOf(e.recurrence),
  };
}

export function draftFromRange(startMs: number, endMs: number, allDay: boolean, zone: string, calendarId: string): Draft {
  const sd = localDateOf(startMs, zone);
  if (allDay) return { title: '', calendarId, allDay, startDate: sd, startTime: '09:00', endDate: localDateOf(Math.max(startMs, endMs - 1), zone), endTime: '10:00', location: '', description: '', repeat: 'none' };
  return { title: '', calendarId, allDay, startDate: sd, startTime: minToHhmm(wallMinutes(startMs, zone)), endDate: localDateOf(endMs, zone), endTime: minToHhmm(wallMinutes(endMs, zone)), location: '', description: '', repeat: 'none' };
}

export type BuildResult = { ok: true; event: CalEvent } | { ok: false; error: string };

/**
 * Builds the stored event from a draft. For an occurrence of a recurring local series the whole series
 * moves by the same offset the user applied to this occurrence.
 */
export function buildEvent(draft: Draft, zone: string, ctx: { base: CalEvent | null; occ: Occurrence | null; newId: () => string; source: 'local' | 'google'; existingRule?: RecurrenceRule }): BuildResult {
  const { base, occ } = ctx;
  const title = draft.title.trim() || '(No title)';
  const common = {
    id: base?.id ?? ctx.newId(),
    calendarId: draft.calendarId,
    source: base?.source ?? ctx.source,
    title,
    ...(draft.location.trim() ? { location: draft.location.trim() } : {}),
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    ...(base?.googleId ? { googleId: base.googleId } : {}),
    ...(base?.recurringEventId ? { recurringEventId: base.recurringEventId } : {}),
    ...(base?.originalDate ? { originalDate: base.originalDate } : {}),
    ...(base?.htmlLink ? { htmlLink: base.htmlLink } : {}),
    ...(base?.exdates ? { exdates: base.exdates } : {}),
  };
  const rule = ruleFor(draft.repeat, draft.startDate, ctx.existingRule ?? base?.recurrence);
  const recur = rule ? { recurrence: rule } : {};

  if (draft.allDay) {
    if (draft.endDate < draft.startDate) return { ok: false, error: 'The end date is before the start date.' };
    const ev: CalEvent = { ...common, allDay: true, start: draft.startDate, end: addDays(draft.endDate, 1), tz: base?.tz ?? zone, ...recur };
    if (occ && base?.recurrence && !base.allDay) {
      // series changes from timed to all-day: keep it on the same dates, moved by what the user did to this occurrence
      const baseDate = localDateOf(Date.parse(base.start), base.tz);
      const start = addDays(baseDate, diffDays(occ.startDate, draft.startDate));
      return { ok: true, event: { ...ev, start, end: addDays(start, diffDays(draft.startDate, addDays(draft.endDate, 1))), tz: base.tz } };
    }
    if (occ && base?.recurrence && base.allDay) {
      const shift = diffDays(occ.startDate, draft.startDate);
      return { ok: true, event: { ...ev, start: addDays(base.start, shift), end: addDays(base.start, shift + diffDays(draft.startDate, addDays(draft.endDate, 1))) } };
    }
    return { ok: true, event: ev };
  }
  const startMs = instantAt(draft.startDate, hhmmToMin(draft.startTime), zone);
  const endMs = instantAt(draft.endDate, hhmmToMin(draft.endTime), zone);
  if (endMs <= startMs) return { ok: false, error: 'The event must end after it starts.' };
  if (occ && base?.recurrence && base.allDay) {
    // series changes from all-day to timed
    const sd = addDays(base.start, diffDays(occ.startDate, draft.startDate));
    const s = instantAt(sd, hhmmToMin(draft.startTime), zone);
    return { ok: true, event: { ...common, allDay: false, start: new Date(s).toISOString(), end: new Date(s + (endMs - startMs)).toISOString(), tz: zone, ...recur } };
  }
  if (occ && base?.recurrence && !base.allDay) {
    const bs = Date.parse(base.start);
    const be = Date.parse(base.end);
    const ns = bs + (startMs - occ.startMs);
    const ne = be + (endMs - occ.endMs);
    return { ok: true, event: { ...common, allDay: false, start: new Date(ns).toISOString(), end: new Date(ne).toISOString(), tz: base.tz, ...recur } };
  }
  return { ok: true, event: { ...common, allDay: false, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), tz: base?.tz ?? zone, ...recur } };
}

/** Snap minutes to a grid step. */
export const snap = (min: number, step = 15): number => Math.round(min / step) * step;

/** Where a drag drops an occurrence: a day span (all-day) or an exact time range. */
export type MoveTarget = { allDay: true; startDate: string; /** exclusive */ endDate: string } | { allDay: false; startMs: number; endMs: number };

/** The same occurrence moved by whole days, keeping its time of day. */
export function shiftByDays(o: Occurrence, days: number, zone: string): MoveTarget {
  if (o.allDay) return { allDay: true, startDate: addDays(o.startDate, days), endDate: addDays(o.endDate, days) };
  const startMs = instantAt(addDays(localDateOf(o.startMs, zone), days), wallMinutes(o.startMs, zone), zone);
  return { allDay: false, startMs, endMs: startMs + (o.endMs - o.startMs) };
}
