/** Pure helpers for editing a Google series through its instances: shifting the master and splitting RRULE lines. */
import { addDays, diffDays, hhmmToMin, instantAt, localDateOf, minToHhmm, wallMinutes } from '../dates';
import type { CalEvent } from '../model';
import { occurrencesBefore, parseRRule, seriesBaseDate } from '../recurrence';

const stamp = (ms: number): string => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** The series master after the same change the user made to one instance is applied to the whole series. */
export function shiftMaster(master: CalEvent, original: CalEvent, edited: CalEvent): CalEvent {
  const text = { title: edited.title, ...(edited.description !== undefined ? { description: edited.description } : {}), ...(edited.location !== undefined ? { location: edited.location } : {}) };
  const sameType = master.allDay === edited.allDay && original.allDay === edited.allDay;
  if (sameType && edited.allDay) {
    const shift = diffDays(original.start, edited.start);
    const span = diffDays(edited.start, edited.end);
    const start = addDays(master.start, shift);
    return { ...master, ...text, start, end: addDays(start, span) };
  }
  if (sameType) {
    const ds = Date.parse(edited.start) - Date.parse(original.start);
    const de = Date.parse(edited.end) - Date.parse(original.end);
    return { ...master, ...text, start: new Date(Date.parse(master.start) + ds).toISOString(), end: new Date(Date.parse(master.end) + de).toISOString() };
  }
  // all-day <-> timed: keep the series on its dates, take the time of day from the edited instance
  const tz = original.tz;
  const origDate = original.allDay ? original.start : localDateOf(Date.parse(original.start), tz);
  const editDate = edited.allDay ? edited.start : localDateOf(Date.parse(edited.start), tz);
  const baseDate = seriesBaseDate(master);
  const start = addDays(baseDate, diffDays(origDate, editDate));
  if (edited.allDay) return { ...master, ...text, allDay: true, start, end: addDays(start, Math.max(1, diffDays(edited.start, edited.end))), tz };
  const s = instantAt(start, hhmmToMin(minToHhmm(wallMinutes(Date.parse(edited.start), tz))), tz);
  return { ...master, ...text, allDay: false, start: new Date(s).toISOString(), end: new Date(s + (Date.parse(edited.end) - Date.parse(edited.start))).toISOString(), tz };
}

const isRule = (l: string) => /^RRULE:/i.test(l);
const setPart = (line: string, drop: readonly string[], add: string | null): string => {
  const parts = line.replace(/^RRULE:/i, '').split(';').filter((p) => !drop.includes(p.split('=')[0]!.toUpperCase()));
  if (add) parts.push(add);
  return `RRULE:${parts.join(';')}`;
};

/**
 * Splits a series' recurrence lines at one instance: `head` ends just before it, `tail` continues from it.
 * Returns null when the series has a COUNT this app cannot count (a rule it does not model), because a
 * wrong count would silently change how many events exist.
 */
export function splitRecurrence(master: CalEvent, raw: readonly string[], cut: { allDay: boolean; date: string; startMs: number }): { head: string[]; tail: string[] } | null {
  const head = raw.map((l) => (isRule(l) ? setPart(l, ['UNTIL', 'COUNT'], cut.allDay ? `UNTIL=${addDays(cut.date, -1).replace(/-/g, '')}` : `UNTIL=${stamp(cut.startMs - 1000)}`) : l));
  let ok = true;
  const tail = raw.map((l) => {
    if (!isRule(l)) return l;
    const m = /COUNT=(\d+)/i.exec(l);
    if (!m) return l;
    const rule = parseRRule(l);
    if (!rule) { ok = false; return l; }
    const left = Number(m[1]) - occurrencesBefore(rule, seriesBaseDate(master), cut.date);
    if (left < 1) { ok = false; return l; }
    return setPart(l, ['COUNT'], `COUNT=${left}`);
  });
  return ok ? { head, tail } : null;
}
