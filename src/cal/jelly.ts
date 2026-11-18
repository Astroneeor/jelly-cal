/**
 * Jelly time: blocks with one fixed duration that settle into the free gaps between the day's fixed events.
 *
 * Placement is plain and predictable:
 *  1. Pinned blocks (dropped by the user) are reserved first, in list order. A pin that would overlap an event
 *     or an earlier block slides to the nearest free gap of the same day inside the block's window.
 *  2. The rest are placed greedily by list order, each into the earliest gap that fits inside its window.
 *  3. Anything that fits nowhere is reported as unplaced with a reason. Nothing is split or moved to another day.
 */
import { addDays, dayStartMs, hhmmToMin, instantAt } from './dates';
import type { JellyTask, JellyWindow } from './model';

export interface JellyBlock {
  readonly taskId: string;
  readonly startMs: number;
  readonly endMs: number;
  /** The user dropped it here (or it was pinned and had to slide, see `bumped`). */
  readonly pinned: boolean;
  /** Pinned, but an event was in the way so it slid to the nearest free gap. */
  readonly bumped: boolean;
}
export interface JellyDay {
  readonly blocks: readonly JellyBlock[];
  /** Tasks that found no room, with the reason in words. */
  readonly unplaced: readonly { taskId: string; reason: string }[];
}

export interface JellyInput {
  readonly date: string;
  readonly zone: string;
  readonly workStart: string;
  readonly workEnd: string;
  /** Timed events of that day as instants. */
  readonly busy: readonly { startMs: number; endMs: number }[];
  readonly tasks: readonly JellyTask[];
  readonly nowMs: number;
}

interface Span { s: number; e: number }
const MIN = 60_000;

export const WORK_WINDOW: JellyWindow = { kind: 'work' };
export const windowOf = (t: JellyTask): JellyWindow => t.window ?? WORK_WINDOW;

export function windowLabel(w: JellyWindow, workStart: string, workEnd: string): string {
  if (w.kind === 'anytime') return 'Anytime';
  if (w.kind === 'custom') return `${w.from}-${w.to}`;
  return `Work hours (${workStart}-${workEnd})`;
}

function merge(spans: readonly Span[]): Span[] {
  const sorted = spans.filter((x) => x.e > x.s).sort((a, b) => a.s - b.s);
  const out: Span[] = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last && x.s <= last.e) last.e = Math.max(last.e, x.e);
    else out.push({ ...x });
  }
  return out;
}

/** Free gaps inside [lo, hi] once `occ` (merged) is removed. */
export function gapsWithin(occ: readonly Span[], lo: number, hi: number): Span[] {
  const out: Span[] = [];
  let at = lo;
  for (const o of occ) {
    if (o.e <= at) continue;
    if (o.s >= hi) break;
    if (o.s > at) out.push({ s: at, e: Math.min(o.s, hi) });
    at = Math.max(at, o.e);
  }
  if (at < hi) out.push({ s: at, e: hi });
  return out;
}

export function solveJellyDay(input: JellyInput): JellyDay {
  const open = input.tasks.filter((t) => !t.done && t.date === input.date);
  if (open.length === 0) return { blocks: [], unplaced: [] };
  const { zone, date } = input;
  const dayLo = dayStartMs(date, zone);
  const dayHi = dayStartMs(addDays(date, 1), zone);
  let occ: Span[] = merge(input.busy.map((b) => ({ s: Math.max(dayLo, b.startMs), e: Math.min(dayHi, b.endMs) })));
  const blocks = new Map<string, JellyBlock>();
  const unplaced = new Map<string, string>();

  const windowSpan = (t: JellyTask): Span => {
    const w = windowOf(t);
    if (w.kind === 'anytime') return { s: dayLo, e: dayHi };
    const from = w.kind === 'custom' ? w.from : input.workStart;
    const to = w.kind === 'custom' ? w.to : input.workEnd;
    return { s: Math.max(dayLo, instantAt(date, hhmmToMin(from), zone)), e: Math.min(dayHi, instantAt(date, hhmmToMin(to), zone)) };
  };
  const place = (t: JellyTask, s: number, pinned: boolean, bumped: boolean) => {
    blocks.set(t.id, { taskId: t.id, startMs: s, endMs: s + t.durationMin * MIN, pinned, bumped });
    occ = merge([...occ, { s, e: s + t.durationMin * MIN }]);
  };
  const fail = (t: JellyTask, w: Span, from: number) => {
    const lo = Math.max(w.s, from);
    if (w.e <= lo) { unplaced.set(t.id, w.e <= w.s ? 'Its time window is empty' : 'Its time window has passed'); return; }
    const gaps = gapsWithin(occ, lo, w.e);
    const total = gaps.reduce((n, g) => n + (g.e - g.s), 0);
    unplaced.set(t.id, total >= t.durationMin * MIN ? 'No single gap is long enough' : 'No free time in its window');
  };

  // 1. pinned blocks first
  for (const t of open) {
    if (t.pinMin === undefined) continue;
    const len = t.durationMin * MIN;
    let s = Math.min(instantAt(date, t.pinMin, zone), dayHi - len);
    s = Math.max(s, dayLo);
    if (s + len <= dayHi && !occ.some((o) => o.s < s + len && o.e > s)) { place(t, s, true, false); continue; }
    const w = windowSpan(t);
    let best: number | null = null;
    for (const g of gapsWithin(occ, w.s, w.e)) {
      if (g.e - g.s < len) continue;
      const cand = Math.min(Math.max(s, g.s), g.e - len);
      if (best === null || Math.abs(cand - s) < Math.abs(best - s)) best = cand;
    }
    if (best === null) fail(t, w, w.s);
    else place(t, best, true, true);
  }

  // 2. the rest, first fit by order
  const nowFloor = input.nowMs > dayLo && input.nowMs < dayHi ? input.nowMs : dayLo;
  for (const t of open) {
    if (t.pinMin !== undefined) continue;
    const w = windowSpan(t);
    const lo = Math.max(w.s, nowFloor);
    const gap = gapsWithin(occ, lo, w.e).find((g) => g.e - g.s >= t.durationMin * MIN);
    if (gap) place(t, gap.s, false, false);
    else fail(t, w, lo);
  }

  return {
    blocks: [...blocks.values()].sort((a, b) => a.startMs - b.startMs),
    unplaced: open.filter((t) => unplaced.has(t.id)).map((t) => ({ taskId: t.id, reason: unplaced.get(t.id)! })),
  };
}

/** "Write report 90m", "read 1h30", "Gym 45" -> title and minutes. Falls back to 60. */
export function parseJellyInput(text: string): { title: string; durationMin: number } | null {
  const raw = text.trim();
  if (!raw) return null;
  const m = /^(.*?)[\s]+(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*m?(?:in(?:ute)?s?)?)?|(\d+)\s*m(?:in(?:ute)?s?)?|(\d+))$/i.exec(raw);
  if (!m || !m[1]?.trim()) return { title: raw, durationMin: 60 };
  const title = m[1].trim();
  let min: number;
  if (m[2] !== undefined) min = Math.round(Number(m[2]) * 60) + (m[3] ? Number(m[3]) : 0);
  else min = Number(m[4] ?? m[5]);
  if (!Number.isFinite(min) || min < 5) return { title: raw, durationMin: 60 };
  return { title, durationMin: Math.min(min, 600) };
}

/** Reads stored or imported tasks of any version. The earlier model had target/min/max minutes; the target becomes the one duration. */
export function normalizeJelly(raw: unknown): JellyTask[] {
  if (!Array.isArray(raw)) return [];
  const out: JellyTask[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || typeof r.title !== 'string' || typeof r.date !== 'string') continue;
    const d = typeof r.durationMin === 'number' ? r.durationMin : typeof r.targetMin === 'number' ? r.targetMin : NaN;
    if (!Number.isFinite(d) || d <= 0 || d > 1440) continue;
    const w = r.window as { kind?: unknown; from?: unknown; to?: unknown } | undefined;
    const window: JellyWindow | undefined = w?.kind === 'anytime' ? { kind: 'anytime' }
      : w?.kind === 'custom' && typeof w.from === 'string' && typeof w.to === 'string' ? { kind: 'custom', from: w.from, to: w.to } : undefined;
    const pin = typeof r.pinMin === 'number' && r.pinMin >= 0 && r.pinMin < 1440 ? r.pinMin : undefined;
    out.push({ id: r.id, title: r.title, date: r.date, durationMin: Math.round(d), done: r.done === true, ...(window ? { window } : {}), ...(pin !== undefined ? { pinMin: pin } : {}) });
  }
  return out;
}
