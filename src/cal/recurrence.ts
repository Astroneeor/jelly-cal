/** Recurrence: RRULE parse/format and expansion of events into occurrences, keeping wall-clock time across DST. */
import type { CalEvent, Freq, Occurrence, RecurrenceRule } from './model';
import { addDays, dayStartMs, diffDays, localDateOf, minToHhmm, weekday, wallMinutes } from './dates';
import { wallToInstant } from '../time/zone';

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const FREQS: readonly Freq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const MAX_STEPS = 4000;

export function formatRRule(rule: RecurrenceRule): string {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.byDay && rule.byDay.length > 0) parts.push(`BYDAY=${[...rule.byDay].sort((a, b) => a - b).map((d) => DAY_CODES[d]).join(',')}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  else if (rule.until) parts.push(`UNTIL=${rule.until.replace(/-/g, '')}`);
  return `RRULE:${parts.join(';')}`;
}

/** Returns null for rules this app cannot represent faithfully (BYSETPOS, BYMONTHDAY lists, ordinal BYDAY ...). */
export function parseRRule(text: string): RecurrenceRule | null {
  const body = text.replace(/^RRULE:/i, '');
  const kv = new Map<string, string>();
  for (const part of body.split(';')) {
    const [k, v] = part.split('=');
    if (k && v) kv.set(k.toUpperCase(), v);
  }
  const freq = kv.get('FREQ') as Freq | undefined;
  if (!freq || !FREQS.includes(freq)) return null;
  for (const k of kv.keys()) if (!['FREQ', 'INTERVAL', 'BYDAY', 'UNTIL', 'COUNT', 'WKST'].includes(k)) return null;
  const interval = Math.max(1, Number(kv.get('INTERVAL') ?? 1) || 1);
  let byDay: number[] | undefined;
  const bd = kv.get('BYDAY');
  if (bd) {
    byDay = [];
    for (const c of bd.split(',')) {
      const i = DAY_CODES.indexOf(c.toUpperCase() as (typeof DAY_CODES)[number]);
      if (i < 0) return null;
      byDay.push(i);
    }
  }
  const u = kv.get('UNTIL');
  const until = u && /^\d{8}/.test(u) ? `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}` : undefined;
  const count = kv.get('COUNT') ? Number(kv.get('COUNT')) : undefined;
  return { freq, interval, ...(byDay ? { byDay } : {}), ...(until ? { until } : {}), ...(count ? { count } : {}) };
}

export function describeRule(rule: RecurrenceRule): string {
  const n = rule.interval;
  const unit = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' }[rule.freq];
  const base = n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`;
  if (rule.freq === 'WEEKLY' && rule.byDay?.length) {
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return `${base} on ${rule.byDay.map((d) => names[d]).join(', ')}`;
  }
  return base;
}

/** Local dates on which the rule fires, ascending, starting at base. Stops after `endDate` (inclusive). */
export function* ruleDates(rule: RecurrenceRule, base: string, from: string, endDate: string): Generator<string> {
  const last = rule.until && rule.until < endDate ? rule.until : endDate;
  let emitted = 0;
  const countLimit = rule.count ?? Infinity;
  const interval = Math.max(1, rule.interval);
  const baseWd = weekday(base);
  const [by, bm, bd] = base.split('-').map(Number) as [number, number, number];
  // Jump ahead only when no COUNT: otherwise every earlier occurrence has to be counted.
  const canSkip = rule.count === undefined;

  if (rule.freq === 'DAILY') {
    let k = canSkip && from > base ? Math.floor(diffDays(base, from) / interval) : 0;
    for (let steps = 0; steps < MAX_STEPS; steps += 1, k += 1) {
      const d = addDays(base, k * interval);
      if (d > last || emitted >= countLimit) return;
      emitted += 1;
      if (d >= from) yield d;
    }
    return;
  }
  if (rule.freq === 'WEEKLY') {
    const days = rule.byDay && rule.byDay.length ? [...rule.byDay].sort((a, b) => a - b) : [baseWd];
    const weekOne = addDays(base, -baseWd); // Sunday of the base week
    let w = canSkip && from > base ? Math.max(0, Math.floor(diffDays(weekOne, from) / 7 / interval) - 1) : 0;
    for (let steps = 0; steps < MAX_STEPS; steps += 1, w += 1) {
      const ws = addDays(weekOne, w * interval * 7);
      if (ws > last) return;
      for (const dow of days) {
        const d = addDays(ws, dow);
        if (d < base) continue;
        if (d > last || emitted >= countLimit) return;
        emitted += 1;
        if (d >= from) yield d;
      }
    }
    return;
  }
  if (rule.freq === 'MONTHLY') {
    let k = canSkip && from > base ? Math.max(0, Math.floor(((Number(from.slice(0, 4)) - by) * 12 + Number(from.slice(5, 7)) - bm) / interval) - 1) : 0;
    for (let steps = 0; steps < MAX_STEPS; steps += 1, k += 1) {
      const total = by * 12 + (bm - 1) + k * interval;
      const y = Math.floor(total / 12);
      const m = (total % 12) + 1;
      const first = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
      if (first > last) return;
      if (new Date(Date.UTC(y, m, 0)).getUTCDate() < bd) continue; // month too short: skipped, per RFC 5545
      const d = `${first.slice(0, 8)}${String(bd).padStart(2, '0')}`;
      if (d > last || emitted >= countLimit) return;
      emitted += 1;
      if (d >= from) yield d;
    }
    return;
  }
  // YEARLY
  let k = canSkip && from > base ? Math.max(0, Math.floor((Number(from.slice(0, 4)) - by) / interval) - 1) : 0;
  for (let steps = 0; steps < MAX_STEPS; steps += 1, k += 1) {
    const y = by + k * interval;
    const first = `${String(y).padStart(4, '0')}-01-01`;
    if (first > last) return;
    if (new Date(Date.UTC(y, bm, 0)).getUTCDate() < bd) continue;
    const d = `${String(y).padStart(4, '0')}-${String(bm).padStart(2, '0')}-${String(bd).padStart(2, '0')}`;
    if (d > last || emitted >= countLimit) return;
    emitted += 1;
    if (d >= from) yield d;
  }
}

/**
 * Occurrences of an event that touch [rangeStart, rangeEnd) (epoch ms), in the display zone.
 * Recurring timed events keep their wall-clock time in the zone they were created in, so a 09:00
 * Toronto meeting stays 09:00 Toronto across DST while the display zone's wall time may shift.
 */
export function expandEvent(event: CalEvent, rangeStart: number, rangeEnd: number, displayZone: string): Occurrence[] {
  const make = (startMs: number, endMs: number, key: string, instanceDate?: string): Occurrence => {
    const inst = instanceDate ?? event.originalDate;
    const extra = inst ? { instanceDate: inst } : {};
    if (event.allDay) {
      const startDate = localDateOf(startMs, displayZone);
      return { key, event, allDay: true, startMs, endMs, startDate, endDate: localDateOf(endMs, displayZone), ...extra };
    }
    return { key, event, allDay: false, startMs, endMs, startDate: localDateOf(startMs, displayZone), endDate: localDateOf(Math.max(startMs, endMs - 1), displayZone), ...extra };
  };
  const overlaps = (s: number, e: number) => s < rangeEnd && Math.max(e, s + 1) > rangeStart;

  if (event.allDay) {
    const spanDays = Math.max(1, diffDays(event.start, event.end));
    const toMs = (d: string) => dayStartMs(d, displayZone);
    if (!event.recurrence) {
      const s = toMs(event.start);
      const e = toMs(addDays(event.start, spanDays));
      return overlaps(s, e) ? [make(s, e, event.id)] : [];
    }
    const from = addDays(localDateOf(rangeStart, displayZone), -spanDays);
    const to = localDateOf(rangeEnd, displayZone);
    const out: Occurrence[] = [];
    for (const d of ruleDates(event.recurrence, event.start, from, to)) {
      if (event.exdates?.includes(d)) continue;
      const s = toMs(d);
      const e = toMs(addDays(d, spanDays));
      if (overlaps(s, e)) out.push(make(s, e, `${event.id}@${d}`, d));
    }
    return out;
  }

  const startMs = Date.parse(event.start);
  const endMs = Date.parse(event.end);
  const dur = Math.max(0, endMs - startMs);
  if (!event.recurrence) return overlaps(startMs, endMs) ? [make(startMs, endMs, event.id)] : [];

  const baseDate = localDateOf(startMs, event.tz);
  const hhmm = minToHhmm(wallMinutes(startMs, event.tz));
  const from = addDays(localDateOf(rangeStart, event.tz), -Math.ceil(dur / 86_400_000) - 1);
  const to = addDays(localDateOf(rangeEnd, event.tz), 1);
  const out: Occurrence[] = [];
  for (const d of ruleDates(event.recurrence, baseDate, from, to)) {
    if (event.exdates?.includes(d)) continue;
    const s = wallToInstant(d, hhmm, event.tz).epochMs;
    if (overlaps(s, s + dur)) out.push(make(s, s + dur, `${event.id}@${d}`, d));
  }
  return out;
}

export function expandAll(events: readonly CalEvent[], rangeStart: number, rangeEnd: number, displayZone: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (const e of events) out.push(...expandEvent(e, rangeStart, rangeEnd, displayZone));
  return out.sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || (a.key < b.key ? -1 : 1));
}

/** Local date the series' first occurrence falls on, in the series' zone. */
export function seriesBaseDate(e: CalEvent): string {
  return e.allDay ? e.start : localDateOf(Date.parse(e.start), e.tz);
}

/** How many occurrences a rule produces strictly before `beforeDate` (used to shorten COUNT when a series is split). */
export function occurrencesBefore(rule: RecurrenceRule, base: string, beforeDate: string): number {
  let n = 0;
  for (const _ of ruleDates(rule, base, base, addDays(beforeDate, -1))) n += 1;
  return n;
}
