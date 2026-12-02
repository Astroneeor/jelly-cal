/** Side-by-side layout for overlapping events in one day column, day clipping, and month rows. */
import { addDays, dayStartMs, wallMinutes } from './dates';
import type { Occurrence } from './model';

export interface Span { readonly id: string; readonly start: number; readonly end: number }
export interface Placed { readonly id: string; readonly col: number; readonly cols: number; readonly span: number }

/** Events shorter than this are laid out (and drawn) as if they were this long, so they stay clickable. */
export const MIN_LAYOUT_MIN = 20;

export function layoutColumns(items: readonly Span[]): Placed[] {
  const eff = items
    .map((i) => ({ id: i.id, start: i.start, end: Math.max(i.end, i.start + MIN_LAYOUT_MIN) }))
    .sort((a, b) => a.start - b.start || b.end - a.end || (a.id < b.id ? -1 : 1));
  const out: Placed[] = [];
  let cluster: { id: string; start: number; end: number; col: number }[] = [];
  let colEnds: number[] = [];
  let clusterEnd = -Infinity;

  const flush = () => {
    const cols = colEnds.length;
    for (const it of cluster) {
      // Grow to the right while no other event in the cluster occupies the next column during this one.
      let span = 1;
      while (it.col + span < cols && !cluster.some((o) => o.col === it.col + span && o.start < it.end && o.end > it.start)) span += 1;
      out.push({ id: it.id, col: it.col, cols, span });
    }
    cluster = [];
    colEnds = [];
  };

  for (const it of eff) {
    if (it.start >= clusterEnd && cluster.length) flush();
    let col = colEnds.findIndex((end) => end <= it.start);
    if (col < 0) { col = colEnds.length; colEnds.push(it.end); } else colEnds[col] = it.end;
    cluster.push({ ...it, col });
    clusterEnd = Math.max(clusterEnd === -Infinity ? it.end : clusterEnd, it.end);
  }
  if (cluster.length) flush();
  return out;
}

/** Where an event sits in its day column: `col`/`cols`/`span` split the width, `indent` offsets it to the right (it starts
 * well after an event it overlaps, or the column is too narrow to split), `depth` is the deepest indent in its cluster. */
export interface Cascaded extends Placed { readonly indent: number; readonly depth: number }

export interface CascadeOptions {
  /** Width of the day column in px. */
  readonly colPx: number;
  /** Below this width per side-by-side column, the cluster is stacked with offsets instead (titles stay readable). */
  readonly minPx?: number;
  /** Events whose starts are this many minutes apart or more cascade (the later one on top, indented) instead of splitting the width. */
  readonly cascadeMin?: number;
  /** Shorter events are laid out as if they were this long (default MIN_LAYOUT_MIN). */
  readonly minLen?: number;
}

/**
 * Notion/Google-style overlap layout. Events that start at about the same time share the width side by side; an event
 * that starts well after one it overlaps is drawn on top of it, indented, so both titles stay visible. When the column
 * is too narrow to split readably, every overlap cascades instead of squeezing titles down to "1:…".
 */
export function layoutCascade(items: readonly Span[], opts: CascadeOptions): Cascaded[] {
  const minPx = opts.minPx ?? 72;
  const cascadeMin = opts.cascadeMin ?? 30;
  const minLen = opts.minLen ?? MIN_LAYOUT_MIN;
  const eff = items
    .map((i) => ({ id: i.id, start: i.start, end: Math.max(i.end, i.start + minLen) }))
    .sort((a, b) => a.start - b.start || b.end - a.end || (a.id < b.id ? -1 : 1));
  const out: Cascaded[] = [];
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

  // clusters of transitively overlapping events
  const clusters: (typeof eff)[] = [];
  let end = -Infinity;
  for (const it of eff) {
    if (it.start >= end || !clusters.length) { clusters.push([it]); end = it.end; } else { clusters[clusters.length - 1]!.push(it); end = Math.max(end, it.end); }
  }

  for (const cl of clusters) {
    type P = { id: string; start: number; end: number; col: number; indent: number };
    const placed: P[] = [];
    for (const it of cl) {
      let col = 0;
      for (;;) {
        const clash = placed.some((p) => p.col === col && overlaps(p, it) && it.start - p.start < cascadeMin);
        if (!clash) break;
        col += 1;
      }
      const under = placed.filter((p) => p.col === col && overlaps(p, it));
      placed.push({ ...it, col, indent: under.length ? Math.max(...under.map((p) => p.indent)) + 1 : 0 });
    }
    const cols = Math.max(...placed.map((p) => p.col)) + 1;
    if (cols > 1 && opts.colPx / cols < minPx) {
      // too narrow to split: stack every overlap with an offset, later starts on top
      const stacked: P[] = [];
      for (const it of cl) {
        const under = stacked.filter((p) => overlaps(p, it));
        stacked.push({ ...it, col: 0, indent: under.length ? Math.max(...under.map((p) => p.indent)) + 1 : 0 });
      }
      const depth = Math.max(...stacked.map((p) => p.indent));
      for (const p of stacked) out.push({ id: p.id, col: 0, cols: 1, span: 1, indent: p.indent, depth });
      continue;
    }
    const depth = Math.max(...placed.map((p) => p.indent));
    for (const p of placed) {
      let span = 1;
      while (p.col + span < cols && !placed.some((o) => o.col === p.col + span && overlaps(o, p))) span += 1;
      out.push({ id: p.id, col: p.col, cols, span, indent: p.indent, depth });
    }
  }
  return out;
}

/** The part of [startMs, endMs) that falls on a local date, in minutes from that day's midnight, and whether it holds the true start / end. */
export function clip(startMs: number, endMs: number, date: string, zone: string): { startMin: number; endMin: number; first: boolean; last: boolean } | null {
  const ds = dayStartMs(date, zone);
  const de = dayStartMs(addDays(date, 1), zone);
  if (endMs <= ds || startMs >= de) return null;
  const startMin = startMs < ds ? 0 : wallMinutes(startMs, zone);
  let endMin = endMs >= de ? 1440 : wallMinutes(endMs, zone);
  if (endMin === 0) endMin = 1440;
  return { startMin, endMin: Math.max(endMin, startMin + 1), first: startMs >= ds, last: endMs <= de };
}


// ---------------------------------------------------------------- month rows

/** An occurrence in one day cell of a month row. `l`/`r`: it continues from the previous / into the next cell of the row. */
export interface LaneItem { readonly occ: Occurrence; readonly l: boolean; readonly r: boolean; /** Draw the title here: its first day, or the first cell of the row. */ readonly label: boolean }
export interface MonthDay { readonly date: string; readonly lanes: readonly (LaneItem | null)[]; readonly singles: readonly Occurrence[] }

/** Last local day an occurrence touches (inclusive). */
export const lastDayOf = (o: Occurrence): string => (o.allDay ? addDays(o.endDate, -1) : o.endDate);
/** All-day events and timed events that cross midnight are drawn as bars; the rest are listed under them. */
export const isBar = (o: Occurrence): boolean => o.allDay || lastDayOf(o) > o.startDate;

/**
 * Lays one week row of the month grid. Bars get a lane (the same row in every cell they cross, so they read as one
 * continuous bar), timed single-day events follow in start order.
 */
export function layoutMonthWeek(occs: readonly Occurrence[], week: readonly string[]): MonthDay[] {
  const first = week[0]!;
  const last = week[week.length - 1]!;
  const inWeek = occs.filter((o) => o.startDate <= last && lastDayOf(o) >= first);
  const bars = inWeek.filter(isBar).sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : lastDayOf(b) < lastDayOf(a) ? -1 : lastDayOf(b) > lastDayOf(a) ? 1 : a.startMs - b.startMs));
  const laneEnd: string[] = [];
  const laneOf = new Map<string, number>();
  for (const o of bars) {
    const s = o.startDate < first ? first : o.startDate;
    let i = laneEnd.findIndex((end) => end < s);
    if (i < 0) { i = laneEnd.length; laneEnd.push(''); }
    laneEnd[i] = lastDayOf(o) > last ? last : lastDayOf(o);
    laneOf.set(o.key, i);
  }
  const singles = inWeek.filter((o) => !isBar(o)).sort((a, b) => a.startMs - b.startMs || (a.key < b.key ? -1 : 1));
  return week.map((d, di) => {
    const lanes: (LaneItem | null)[] = laneEnd.map(() => null);
    for (const o of bars) {
      if (o.startDate <= d && d <= lastDayOf(o)) lanes[laneOf.get(o.key)!] = { occ: o, l: o.startDate < d, r: lastDayOf(o) > d, label: o.startDate === d || di === 0 };
    }
    return { date: d, lanes, singles: singles.filter((o) => o.startDate === d) };
  });
}
