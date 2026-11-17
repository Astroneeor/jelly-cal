/**
 * Local recurring series: edit and delete "this event / this and following / all events".
 *
 * Model (iCalendar-style). A series is one master event with a rule. A single occurrence that was changed
 * or removed is an exception: the master lists its date in `exdates` (EXDATE) and, if it was changed, a
 * separate non-recurring event with `recurringEventId` = master id and `originalDate` = that date
 * (RECURRENCE-ID) stands in for it. "This and following" splits the series: the master ends the day
 * before and a new master starts at the occurrence.
 *
 * Everything here is pure. A plan is a set of upserts and removals that the caller applies atomically.
 */
import { addDays } from './dates';
import { buildEvent, repeatKeyOf, type Draft } from './editing';
import type { CalEvent, Occurrence, RecurrenceRule } from './model';
import { occurrencesBefore, seriesBaseDate } from './recurrence';

export type Scope = 'this' | 'following' | 'all';

export interface SeriesOp {
  readonly upsert: readonly CalEvent[];
  readonly remove: readonly string[];
}

export const EMPTY_OP: SeriesOp = { upsert: [], remove: [] };

/** True when changing this event could mean "which ones": a series master, an exception of one, or an instance of a Google series. */
export function inSeries(ev: CalEvent, all: readonly CalEvent[]): boolean {
  if (ev.source === 'google') return !!ev.recurringEventId;
  if (ev.recurrence) return true;
  return !!ev.recurringEventId && all.some((m) => m.id === ev.recurringEventId && !!m.recurrence);
}

export function masterOf(ev: CalEvent, all: readonly CalEvent[]): CalEvent | null {
  if (ev.recurrence) return ev;
  if (!ev.recurringEventId) return null;
  return all.find((m) => m.id === ev.recurringEventId && !!m.recurrence) ?? null;
}

const instanceOf = (occ: Occurrence): string => occ.instanceDate ?? occ.startDate;
const withExdate = (m: CalEvent, d: string): CalEvent => ({ ...m, exdates: [...new Set([...(m.exdates ?? []), d])].sort() });

/** The rule shortened to end the day before `d`. COUNT becomes an UNTIL so the earlier occurrences stay exactly as they were. */
function endedBefore(rule: RecurrenceRule, d: string): RecurrenceRule {
  const until = addDays(d, -1);
  const { count: _c, until: u, ...rest } = rule;
  return { ...rest, until: u && u < until ? u : until };
}

/** Applies an op to a list and returns the op that undoes it. */
export function applyOp(list: readonly CalEvent[], op: SeriesOp): { list: CalEvent[]; inverse: SeriesOp } {
  const byId = new Map(list.map((e) => [e.id, e]));
  const inverseUpsert: CalEvent[] = [];
  const inverseRemove: string[] = [];
  for (const id of op.remove) {
    const prev = byId.get(id);
    if (prev) { inverseUpsert.push(prev); byId.delete(id); }
  }
  for (const e of op.upsert) {
    const prev = byId.get(e.id);
    if (prev) inverseUpsert.push(prev); else inverseRemove.push(e.id);
    byId.set(e.id, e);
  }
  // keep original order, new events at the end
  const order = new Map(list.map((e, i) => [e.id, i]));
  const next = [...byId.values()].sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
  return { list: next, inverse: { upsert: inverseUpsert, remove: inverseRemove } };
}

export function planDelete(all: readonly CalEvent[], occ: Occurrence, scope: Scope): SeriesOp {
  const ev = occ.event;
  const master = masterOf(ev, all);
  if (!master) return { upsert: [], remove: [ev.id] };
  const exceptions = all.filter((x) => x.recurringEventId === master.id && x.id !== master.id);
  const d = instanceOf(occ);
  const isException = ev.id !== master.id;
  if (scope === 'this') {
    return isException ? { upsert: [], remove: [ev.id] } : { upsert: [withExdate(master, d)], remove: [] };
  }
  if (scope === 'all' || d <= seriesBaseDate(master)) return { upsert: [], remove: [master.id, ...exceptions.map((x) => x.id)] };
  const head: CalEvent = { ...master, recurrence: endedBefore(master.recurrence!, d), exdates: (master.exdates ?? []).filter((x) => x < d) };
  return { upsert: [head], remove: exceptions.filter((x) => (x.originalDate ?? '') >= d).map((x) => x.id) };
}

export type PlanResult = { ok: true; op: SeriesOp; saved: CalEvent } | { ok: false; error: string };

export interface PlanCtx { readonly zone: string; readonly newId: () => string; readonly source: 'local' | 'google' }

/** Plans saving a draft over an occurrence of a local series (or over a plain event). `saved` is the event the draft ended up as. */
export function planEdit(all: readonly CalEvent[], occ: Occurrence, scope: Scope, draft: Draft, ctx: PlanCtx): PlanResult {
  const ev = occ.event;
  const master = masterOf(ev, all);
  const build = (over: Partial<Parameters<typeof buildEvent>[2]>, d: Draft = draft) => buildEvent(d, ctx.zone, { base: null, occ: null, newId: ctx.newId, source: ctx.source, ...over });

  if (!master) {
    const b = build({ base: ev });
    return b.ok ? { ok: true, op: { upsert: [b.event], remove: [] }, saved: b.event } : b;
  }
  const d = instanceOf(occ);
  const isException = ev.id !== master.id;
  const base = seriesBaseDate(master);

  if (scope === 'this') {
    const b = build({ base: isException ? ev : null }, { ...draft, repeat: 'none' });
    if (!b.ok) return b;
    const exc: CalEvent = { ...b.event, source: master.source, recurringEventId: master.id, originalDate: isException ? (ev.originalDate ?? d) : d };
    delete (exc as { recurrence?: unknown }).recurrence;
    return { ok: true, op: { upsert: isException ? [exc] : [exc, withExdate(master, d)], remove: [] }, saved: exc };
  }

  if (scope === 'all' || d <= base) {
    const b = build({ base: master, occ });
    return b.ok ? { ok: true, op: { upsert: [b.event], remove: [] }, saved: b.event } : b;
  }

  // this and following: split
  const sameRule = draft.repeat === repeatKeyOf(master.recurrence);
  const exceptions = all.filter((x) => x.recurringEventId === master.id && x.id !== master.id && (x.originalDate ?? '') >= d);
  const tailRule: RecurrenceRule | undefined = master.recurrence && sameRule
    ? { ...master.recurrence, ...(master.recurrence.count ? { count: Math.max(1, master.recurrence.count - occurrencesBefore(master.recurrence, base, d)) } : {}) }
    : undefined;
  const b = build({ base: null, source: master.source, ...(tailRule ? { existingRule: tailRule } : {}) });
  if (!b.ok) return b;
  const tail: CalEvent = { ...b.event, ...(sameRule ? { exdates: (master.exdates ?? []).filter((x) => x >= d) } : {}) };
  if (!sameRule) delete (tail as { exdates?: unknown }).exdates;
  if (tail.exdates && tail.exdates.length === 0) delete (tail as { exdates?: unknown }).exdates;
  const head: CalEvent = { ...master, recurrence: endedBefore(master.recurrence!, d), exdates: (master.exdates ?? []).filter((x) => x < d) };
  const moved = sameRule ? exceptions.filter((x) => x.id !== ev.id).map((x) => ({ ...x, recurringEventId: tail.id })) : [];
  const dropped = exceptions.filter((x) => !moved.some((m) => m.id === x.id)).map((x) => x.id);
  return { ok: true, op: { upsert: [head, tail, ...moved], remove: dropped }, saved: tail };
}
