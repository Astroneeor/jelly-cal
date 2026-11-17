/** Zone-aware date helpers. Dates are 'YYYY-MM-DD' strings in the display zone; instants are epoch ms. */
import { addDays, localDateOf, wallToInstant } from '../time/zone';

export { addDays, localDateOf };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function wallFmt(zone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
    fmtCache.set(zone, f);
  }
  return f;
}

/** Wall-clock minutes since local midnight for an instant in the zone. */
export function wallMinutes(ms: number, zone: string): number {
  const parts = wallFmt(zone).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

export const dayStartMs = (date: string, zone: string): number => wallToInstant(date, '00:00', zone).epochMs;

export function hhmmToMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
export const minToHhmm = (min: number): string => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Instant for a local date and minutes-from-midnight (may be 1440 = next midnight). */
export function instantAt(date: string, min: number, zone: string): number {
  const extra = Math.floor(min / 1440);
  const rem = min - extra * 1440;
  return wallToInstant(extra ? addDays(date, extra) : date, minToHhmm(rem), zone).epochMs;
}

export function weekday(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

export function startOfWeek(date: string, weekStart: 0 | 1): string {
  const diff = (weekday(date) - weekStart + 7) % 7;
  return addDays(date, -diff);
}

export const daysFrom = (start: string, n: number): string[] => Array.from({ length: n }, (_, i) => addDays(start, i));

export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = y! * 12 + (m! - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d!, last)).padStart(2, '0')}`;
}

export const startOfMonth = (date: string): string => `${date.slice(0, 7)}-01`;

/** Six weeks starting at the week that contains the first of the month. */
export function monthGrid(date: string, weekStart: 0 | 1): string[][] {
  const first = startOfWeek(startOfMonth(date), weekStart);
  return Array.from({ length: 6 }, (_, w) => daysFrom(addDays(first, w * 7), 7));
}

export function diffDays(a: string, b: string): number {
  const p = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y!, m! - 1, d!); };
  return Math.round((p(b) - p(a)) / 86_400_000);
}

export type NavUnit = 'day' | 'week' | 'month' | 'agenda';
/** Previous (-1) or next (+1) anchor date for the view. */
export function navigate(date: string, view: NavUnit, dir: 1 | -1): string {
  if (view === 'day') return addDays(date, dir);
  if (view === 'week') return addDays(date, 7 * dir);
  if (view === 'agenda') return addDays(date, 7 * dir);
  return addMonths(date, dir);
}

/** The local dates the view shows (for month: the full 6 week grid). */
export function visibleDates(date: string, view: NavUnit, weekStart: 0 | 1): string[] {
  if (view === 'day') return [date];
  if (view === 'week') return daysFrom(startOfWeek(date, weekStart), 7);
  if (view === 'agenda') return daysFrom(date, 14);
  return monthGrid(date, weekStart).flat();
}

/** [start, end) in epoch ms covering the visible dates in the zone. */
export function visibleRange(date: string, view: NavUnit, weekStart: 0 | 1, zone: string): { startMs: number; endMs: number } {
  const ds = visibleDates(date, view, weekStart);
  return { startMs: dayStartMs(ds[0]!, zone), endMs: dayStartMs(addDays(ds[ds.length - 1]!, 1), zone) };
}

const fmtMemo = new Map<string, Intl.DateTimeFormat>();
function fmt(key: string, zone: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const k = `${key}|${zone}`;
  let f = fmtMemo.get(k);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, ...opts }); fmtMemo.set(k, f); }
  return f;
}
/** Noon UTC keeps date-only formatting stable regardless of zone. */
const dateObj = (date: string): Date => new Date(`${date}T12:00:00Z`);

export const monthYear = (date: string): string => fmt('my', 'UTC', { month: 'long', year: 'numeric' }).format(dateObj(date));
export const monthName = (date: string): string => fmt('m', 'UTC', { month: 'long' }).format(dateObj(date));
export const weekdayShort = (date: string): string => fmt('wd', 'UTC', { weekday: 'short' }).format(dateObj(date));
export const weekdayLong = (date: string): string => fmt('wl', 'UTC', { weekday: 'long' }).format(dateObj(date));
export const longDate = (date: string): string => fmt('ld', 'UTC', { weekday: 'long', month: 'long', day: 'numeric' }).format(dateObj(date));
export const shortDate = (date: string): string => fmt('sd', 'UTC', { month: 'short', day: 'numeric' }).format(dateObj(date));
export const dayNum = (date: string): number => Number(date.slice(8, 10));

export function timeLabel(ms: number, zone: string, hour12: boolean): string {
  const min = wallMinutes(ms, zone);
  return minLabel(min, hour12);
}
export function minLabel(min: number, hour12: boolean): string {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  if (!hour12) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${suffix}` : `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/** Title for the toolbar: "November 2026", "Nov 9 – 15, 2026", "Thursday, November 12". */
export function rangeTitle(date: string, view: NavUnit, weekStart: 0 | 1): string {
  if (view === 'month') return monthYear(date);
  if (view === 'day') return longDate(date);
  const ds = visibleDates(date, view === 'agenda' ? 'agenda' : 'week', weekStart);
  const a = ds[view === 'agenda' ? 0 : 0]!;
  const b = ds[view === 'agenda' ? 13 : 6]!;
  const sameMonth = a.slice(0, 7) === b.slice(0, 7);
  const y = b.slice(0, 4);
  return sameMonth ? `${shortDate(a)} – ${dayNum(b)}, ${y}` : `${shortDate(a)} – ${shortDate(b)}, ${y}`;
}

/** ISO week number (Monday based) for the week containing the date. */
export function isoWeek(date: string): number {
  const d = dateObj(date);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((d.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
}

export function durationLabel(min: number): string {
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Time as typed into a field: "2:30 PM" or "14:30", following the app's 12/24 hour setting. */
export function timeText(min: number, hour12: boolean): string {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  if (!hour12) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/**
 * Reads what a person types: "14:30", "1430", "9", "2pm", "2:30 p.m.", "9.15", "12a". Returns minutes from midnight,
 * or null when it is not a time. Works the same in both modes, so a 24-hour habit still parses in 12-hour mode.
 */
export function parseTimeText(text: string): number | null {
  const m = /^\s*(\d{1,2})(?:\s*[:.h]?\s*(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?\s*$/i.exec(text) ?? /^\s*(\d{1,2})(\d{2})\s*(?:([ap])\.?\s*m?\.?)?\s*$/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  const mer = m[3]?.toLowerCase();
  if (mi > 59) return null;
  if (mer) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (mer === 'p' ? 12 : 0);
  } else if (h > 23) return null;
  return h * 60 + mi;
}
