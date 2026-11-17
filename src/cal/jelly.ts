/**
 * Jelly time: flexible tasks (target, minimum, maximum) that settle into the free gaps between the
 * day's fixed events and stretch or squeeze as those events move. The placing itself is the existing
 * pure solver in src/domain; this file adapts calendar events to its anchors.
 */
import { solve } from '../domain/solve';
import type { Anchor, FlexTask, Horizon } from '../domain/types';
import { buildHorizon, nowMinFor } from '../time/zone';
import { hhmmToMin } from './dates';
import type { JellyTask } from './model';

export interface JellyBlock { readonly taskId: string; readonly startMs: number; readonly endMs: number; readonly atMax: boolean; readonly atMin: boolean }
export interface JellyDay {
  readonly blocks: readonly JellyBlock[];
  /** Tasks that found no room, with the reason in words. */
  readonly unplaced: readonly { taskId: string; reason: string }[];
  readonly freeMin: number;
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

const BREAK_MIN = 5;

const REASON: Record<string, string> = {
  'no-gap-assigned-fits': 'No gap fits',
  'no-contiguous-room': 'No gap is long enough',
  'lower-priority-overflow': 'Day is full',
  'needs-gap': 'Needs a gap',
  'blocked-by-order': 'Waits on another task',
};

export function solveJellyDay(input: JellyInput): JellyDay {
  const open = input.tasks.filter((t) => !t.done && t.date === input.date);
  const empty: JellyDay = { blocks: [], unplaced: [], freeMin: 0 };
  if (open.length === 0) return empty;
  const endWall = input.workEnd === '24:00' ? '00:00' : input.workEnd;
  const h = buildHorizon({ date: input.date, zone: input.zone, startWall: input.workStart, endWall });
  if (!h.ok) return empty;
  const hz: Horizon = { ...h.value, nowMin: nowMinFor(h.value, input.nowMs) };
  const t0 = Date.parse(hz.startInstant);

  // Merge overlapping busy spans into single anchors: overlapping events are not a solver problem here.
  const spans = input.busy
    .map((b) => ({ s: Math.max(0, Math.round((b.startMs - t0) / 60_000)), e: Math.min(hz.lengthMin, Math.round((b.endMs - t0) / 60_000)) }))
    .filter((b) => b.e > b.s)
    .sort((a, b) => a.s - b.s);
  const anchors: Anchor[] = [];
  for (const s of spans) {
    const last = anchors[anchors.length - 1];
    if (last && s.s <= last.endMin) anchors[anchors.length - 1] = { ...last, endMin: Math.max(last.endMin, s.e) };
    else anchors.push({ id: `busy-${anchors.length}`, title: 'Busy', startMin: s.s, endMin: s.e, source: 'manual' });
  }

  const tasks: FlexTask[] = open.map((t, i) => ({
    id: t.id,
    title: t.title,
    targetMin: t.targetMin,
    minMin: Math.min(t.minMin, t.targetMin),
    maxMin: Math.max(t.maxMin, t.targetMin),
    priority: i,
    weight: 1,
    splittable: false,
    placement: { kind: 'auto' },
  }));

  const res = solve({ horizon: hz, anchors, tasks, fixed: [], mode: 'proportional', breakFloorMin: BREAK_MIN });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const blocks: JellyBlock[] = res.allocations.map((a) => {
    const t = byId.get(a.taskId)!;
    const len = a.endMin - a.startMin;
    return { taskId: a.taskId, startMs: t0 + a.startMin * 60_000, endMs: t0 + a.endMin * 60_000, atMax: len >= t.maxMin, atMin: len <= t.minMin };
  });
  const unplaced = res.unscheduled.map((u) => ({ taskId: u.taskId, reason: REASON[u.reason] ?? 'No room' }));
  const freeMin = res.free.filter((f) => f.kind === 'free').reduce((n, f) => n + (f.endMin - f.startMin), 0);
  return { blocks, unplaced, freeMin };
}

export const workWindowMin = (start: string, end: string): number => hhmmToMin(end === '24:00' ? '24:00' : end) - hhmmToMin(start);

/** Sensible bounds for a task typed as just a title and a target. */
export function jellyBounds(targetMin: number): { minMin: number; maxMin: number } {
  const round = (n: number) => Math.max(15, Math.round(n / 15) * 15);
  return { minMin: Math.min(targetMin, round(targetMin * 0.5)), maxMin: Math.max(targetMin, round(targetMin * 1.75)) };
}

/** "Write report 90m", "read 1h30", "Gym 45" -> title and minutes. Falls back to 60. */
export function parseJellyInput(text: string): { title: string; targetMin: number } | null {
  const raw = text.trim();
  if (!raw) return null;
  const m = /^(.*?)[\s]+(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*m?(?:in(?:ute)?s?)?)?|(\d+)\s*m(?:in(?:ute)?s?)?|(\d+))$/i.exec(raw);
  if (!m || !m[1]?.trim()) return { title: raw, targetMin: 60 };
  const title = m[1].trim();
  let min: number;
  if (m[2] !== undefined) min = Math.round(Number(m[2]) * 60) + (m[3] ? Number(m[3]) : 0);
  else min = Number(m[4] ?? m[5]);
  if (!Number.isFinite(min) || min < 5) return { title: raw, targetMin: 60 };
  return { title, targetMin: Math.min(min, 600) };
}
