/**
 * The scheduling engine (ADR-0001). A pure function over integer minutes: no Date, no zones,
 * no storage, no randomness. Same input, same output.
 *
 * Shape of the method (greedy first-fit, not a global optimum; the limits are stated to the user
 * through `explanations`):
 *   1. Obstacles. Anchors, fixed allocations and everything before `nowMin` are unavailable.
 *      What is left of each gap is a list of open SEGMENTS.
 *   2. Placement pass. Tasks reserve time one at a time in a total order; later tasks see what is left.
 *   3. Spare pass (proportional mode only). Unreserved time in a segment is shared by weight
 *      among the tasks placed there, capped at each task's maximum. A segment nobody was placed in
 *      is then shared by weight among splittable tasks that may use it and are still under their
 *      maximum (a new piece each, no smaller than its chunk).
 *   4. Layout. Blocks are packed toward the start of their segment in the same order, with the
 *      break floor between blocks of different tasks. The rest is returned as free time.
 */
import { cmpId, deriveGaps } from './gaps';
import type {
  Allocation, AnchorCollision, Deficit, Explanation, FlexTask, FreeInterval, Gap, Minutes,
  SolveInput, SolveResult, Unscheduled, UnscheduledReason,
} from './types';

/**
 * No-sliver rule. A block the user's minimum does not ask for (a remnant once history already covers
 * the minimum, or a short block for a minimum that can never fit) is only worth making if it is at
 * least this long. It never overrides the user's own minimum: a 10-minute minimum fits a 12-minute gap.
 */
export const DEFICIT_FLOOR_MIN = 15;
/** Smallest piece of a splittable task that does not say otherwise. */
export const DEFAULT_CHUNK_MIN = 15;

interface Piece { readonly taskId: string; len: Minutes; gain: Minutes; spare: Minutes; weightSum: number }
interface Segment { readonly idx: number; readonly gap: Gap; readonly start: Minutes; readonly end: Minutes; readonly pieces: Piece[] }

const span = (x: { startMin: Minutes; endMin: Minutes }) => x.endMin - x.startMin;

/** h and minutes, the way the ribbon prints them. Kept here so explanations need nothing from the UI. */
export function durationText(min: Minutes): string {
  const m = Math.abs(min);
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r}`;
}

/**
 * Total order of the placement pass: priority, then explicitly assigned tasks before auto ones
 * (SPEC: explicit gap assignment comes before auto placement), then id. An `after` constraint
 * overrides it: a task is never taken before the tasks it must follow. Tasks caught in a cycle,
 * or waiting on an unknown task, come last and are reported as blocked.
 */
export function placementOrder(tasks: readonly FlexTask[]): { ordered: FlexTask[]; blocked: FlexTask[] } {
  const rank = (a: FlexTask, b: FlexTask) =>
    a.priority - b.priority || Number(a.placement.kind === 'auto') - Number(b.placement.kind === 'auto') || cmpId(a.id, b.id);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const waiting = [...byId.values()].sort(rank);
  const done = new Set<string>();
  const ordered: FlexTask[] = [];
  for (;;) {
    const i = waiting.findIndex((t) => (t.after ?? []).every((d) => done.has(d)));
    if (i < 0) break;
    const [t] = waiting.splice(i, 1);
    ordered.push(t!);
    done.add(t!.id);
  }
  return { ordered, blocked: waiting };
}

/**
 * Water-fill `spare` minutes by weight: anyone whose share would reach their cap takes the cap and
 * leaves, the rest re-share. Whole minutes by largest remainder; ties go to the lower id.
 */
function shareByWeight(spare: Minutes, members: readonly { id: string; w: number; cap: Minutes }[]): Map<string, Minutes> {
  const out = new Map<string, Minutes>();
  let left = spare;
  let pool = members.filter((x) => x.w > 0 && x.cap > 0);
  for (;;) {
    const w = pool.reduce((n, x) => n + x.w, 0);
    const capped = pool.filter((x) => left * x.w >= x.cap * w);
    if (capped.length === 0) break;
    for (const x of capped) { out.set(x.id, x.cap); left -= x.cap; }
    pool = pool.filter((x) => !capped.includes(x));
    if (pool.length === 0) break;
  }
  if (pool.length > 0 && left > 0) {
    const w = pool.reduce((n, x) => n + x.w, 0);
    const shares = pool.map((x) => ({ x, whole: Math.floor((left * x.w) / w), rem: (left * x.w) % w }));
    let extra = left - shares.reduce((n, sh) => n + sh.whole, 0);
    for (const sh of [...shares].sort((a, b) => b.rem - a.rem || cmpId(a.x.id, b.x.id))) {
      if (extra <= 0) break;
      sh.whole += 1;
      extra -= 1;
    }
    for (const sh of shares) out.set(sh.x.id, sh.whole);
  }
  return out;
}

export function findCollisions(input: Pick<SolveInput, 'anchors'>): AnchorCollision[] {
  const sorted = [...input.anchors].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin || cmpId(a.id, b.id));
  const out: AnchorCollision[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i]!;
      const b = sorted[j]!;
      if (b.startMin >= a.endMin) break;
      const ids = [a.id, b.id].sort(cmpId) as [string, string];
      out.push({ anchorIds: ids, overlapMin: Math.min(a.endMin, b.endMin) - b.startMin });
    }
  }
  return out.sort((x, y) => cmpId(x.anchorIds[0], y.anchorIds[0]) || cmpId(x.anchorIds[1], y.anchorIds[1]));
}

/** Open time of each gap once fixed blocks and the past are taken out. */
function openSegments(input: SolveInput, gaps: readonly Gap[]): Segment[] {
  const from = Math.min(Math.max(input.horizon.nowMin ?? 0, 0), input.horizon.lengthMin);
  const walls = [...input.fixed].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const segments: Segment[] = [];
  for (const gap of gaps) {
    let cursor = Math.max(gap.startMin, from);
    const push = (end: Minutes) => {
      if (end > cursor) segments.push({ idx: segments.length, gap, start: cursor, end, pieces: [] });
    };
    for (const w of walls) {
      if (w.endMin <= cursor || w.startMin >= gap.endMin) continue;
      push(Math.min(w.startMin, gap.endMin));
      cursor = Math.max(cursor, w.endMin);
    }
    push(gap.endMin);
  }
  return segments;
}

export function solve(input: SolveInput): SolveResult {
  const breakFloor = Math.max(0, input.breakFloorMin);
  const collisions = findCollisions(input);
  const gaps = deriveGaps(input.horizon.lengthMin, input.anchors);
  const segments = openSegments(input, gaps);
  const anchorTitle = new Map(input.anchors.map((a) => [a.id, a.title]));
  const gapName = (g: Gap) => `${g.afterAnchorId ? anchorTitle.get(g.afterAnchorId) : 'Start of day'} → ${g.beforeAnchorId ? anchorTitle.get(g.beforeAnchorId) : 'end of day'}`;

  const fixedOf = new Map<string, Allocation[]>();
  for (const f of input.fixed) fixedOf.set(f.taskId, [...(fixedOf.get(f.taskId) ?? []), f]);
  const fixedTotal = (id: string) => (fixedOf.get(id) ?? []).reduce((n, f) => n + span(f), 0);

  /** Room for one more task in a segment: a break floor is owed for every block already there. */
  const room = (s: Segment) => Math.max(0, s.end - s.start - s.pieces.reduce((n, p) => n + p.len, 0) - s.pieces.length * breakFloor);
  const placedIn = new Map<string, { seg: Segment; piece: Piece }[]>();
  const reserve = (t: FlexTask, seg: Segment, len: Minutes) => {
    const piece: Piece = { taskId: t.id, len, gain: 0, spare: 0, weightSum: 0 };
    seg.pieces.push(piece);
    placedIn.set(t.id, [...(placedIn.get(t.id) ?? []), { seg, piece }]);
  };
  const release = (t: FlexTask) => {
    for (const { seg, piece } of placedIn.get(t.id) ?? []) seg.pieces.splice(seg.pieces.indexOf(piece), 1);
    placedIn.delete(t.id);
  };
  const plannedTotal = (id: string) => (placedIn.get(id) ?? []).reduce((n, p) => n + p.piece.len, 0);

  const unscheduled: Unscheduled[] = [];
  const notes = new Map<string, string[]>();
  const cause = new Map<string, Explanation['cause']>();
  const say = (id: string, text: string) => notes.set(id, [...(notes.get(id) ?? []), text]);
  /** A task that already has history on the ribbon is never listed as unscheduled; it is short instead. */
  const giveUp = (t: FlexTask, reason: UnscheduledReason, c: Explanation['cause'], text: string) => {
    if (!fixedOf.has(t.id)) unscheduled.push({ taskId: t.id, reason });
    cause.set(t.id, c);
    say(t.id, text);
  };

  const { ordered, blocked } = placementOrder(input.tasks);
  /** Where a splittable task may take pieces and how small they may be, kept for the spare pass. */
  const rule = new Map<string, { allows: (s: Segment) => boolean; chunk: Minutes }>();
  const taskById = new Map(input.tasks.map((t) => [t.id, t]));
  const titleOf = (id: string) => taskById.get(id)?.title ?? id;

  for (const t of ordered) {
    const had = fixedTotal(t.id);
    if (had > 0) say(t.id, `${durationText(had)} already done or under way is kept exactly as it happened.`);
    const need = t.targetMin - had;
    if (need <= 0) {
      if (had > 0) cause.set(t.id, 'fixed');
      else giveUp(t, 'lower-priority-overflow', 'no-room', 'Has no length to place.');
      continue;
    }
    // A contiguous task whose block was frozen by the now boundary is that one block. Booking the
    // rest elsewhere would split a task that may not be split; a frozen block is history and is not
    // stretched either. What it lacks of its minimum is reported as a deficit below.
    if (!t.splittable && (fixedOf.get(t.id) ?? []).some((f) => f.state === 'frozen')) {
      cause.set(t.id, 'fixed');
      say(t.id, `It may not be split, and its block is already under way, so the remaining ${durationText(need)} of its target is not booked as a second block.`);
      continue;
    }

    // Order: everything this task must follow has to be on the ribbon, and this task starts after it.
    let earliest = 0;
    let firstSeg = 0;
    let waitsOn: string | null = null;
    for (const dep of t.after ?? []) {
      const pieces = placedIn.get(dep) ?? [];
      const history = fixedOf.get(dep) ?? [];
      if (pieces.length === 0 && history.length === 0) { waitsOn = dep; break; }
      for (const f of history) earliest = Math.max(earliest, f.endMin);
      for (const p of pieces) firstSeg = Math.max(firstSeg, p.seg.idx);
    }
    if (waitsOn !== null) {
      giveUp(t, 'blocked-by-order', 'order', `Comes after “${titleOf(waitsOn)}”, which is not placed today.`);
      continue;
    }

    const assigned = t.placement.kind === 'gaps' ? t.placement.gapIds : null;
    const liveGaps = assigned ? gaps.filter((g) => assigned.includes(g.id)) : gaps;
    if (assigned && liveGaps.length === 0) {
      giveUp(t, 'needs-gap', 'no-room', 'The gap you assigned it to no longer exists because the fixed points around it changed. Choose a gap for it.');
      continue;
    }
    const where = assigned ? liveGaps.map(gapName).join(' or ') : 'the day';
    const cands = segments.filter((s) => liveGaps.includes(s.gap) && s.idx >= firstSeg && s.start >= earliest);
    // The user's minimum is the floor. Only when history already covers it does the no-sliver rule apply.
    const minMet = t.minMin - had <= 0;
    const floor = minMet ? Math.min(need, DEFICIT_FLOOR_MIN) : Math.min(need, t.minMin - had);
    const floorText = minMet ? `${durationText(floor)} (its ${durationText(t.minMin)} minimum is already met, and a shorter extra block is not worth placing)` : durationText(floor);
    const failReason: UnscheduledReason = assigned ? 'no-gap-assigned-fits' : t.splittable ? 'lower-priority-overflow' : 'no-contiguous-room';
    const longest = cands.reduce((n, s) => Math.max(n, room(s)), 0);

    if (!t.splittable) {
      const whole = cands.find((s) => room(s) >= need);
      if (whole) {
        reserve(t, whole, need);
        cause.set(t.id, assigned ? 'assigned-gap' : 'first-fit');
        say(t.id, assigned ? `You assigned this to ${where}. Its ${durationText(need)} target fits in ${gapName(whole.gap)}.` : `Needs ${durationText(need)} unbroken. ${gapName(whole.gap)} is the first gap with that much room.`);
        continue;
      }
      if (input.mode === 'overflow') {
        giveUp(t, 'lower-priority-overflow', 'no-room', `Overflow mode keeps targets whole. Its ${durationText(need)} does not fit unbroken in ${where} (longest open stretch: ${durationText(longest)}), so it is listed here rather than shortened.`);
        continue;
      }
      const reduced = cands.find((s) => room(s) >= floor);
      if (reduced) {
        const got = room(reduced);
        reserve(t, reduced, got);
        cause.set(t.id, 'hit-min');
        say(t.id, `${assigned ? `You assigned this to ${where}. ` : ''}Its ${durationText(need)} target does not fit unbroken anywhere it may go. ${gapName(reduced.gap)} holds ${durationText(got)}, which is at least its minimum.`);
        continue;
      }
      // Impossible minimum: the user pinned it to a gap that is too short even when empty. It is placed
      // there short and the deficit is reported. An auto task that fits nowhere unbroken is not forced
      // into a stretch nobody chose; it is reported as unscheduled instead.
      const everFits = cands.some((s) => s.end - s.start >= floor);
      const best = cands.find((s) => room(s) === longest);
      if (assigned && !everFits && best && longest >= DEFICIT_FLOOR_MIN) {
        reserve(t, best, longest);
        cause.set(t.id, 'hit-min');
        say(t.id, `No gap it may use is ${durationText(floor)} long, even empty. It takes the ${durationText(longest)} open in ${gapName(best.gap)} and is shown as short.`);
        continue;
      }
      giveUp(t, failReason, 'no-room', everFits
        ? `Needs ${floorText} unbroken in ${where}. Higher-priority work leaves ${durationText(longest)} there, so it waits here instead of shrinking something else.`
        : `Needs ${floorText} unbroken in ${where}, and the longest open stretch is ${durationText(longest)}${assigned && longest > 0 && longest < DEFICIT_FLOOR_MIN ? `, under ${durationText(DEFICIT_FLOOR_MIN)}, which is too short to place it short` : ''}.`);
      continue;
    }

    // Splittable: walk the candidate segments in time order, in pieces no smaller than the chunk.
    const chunk = t.minChunkMin ?? Math.min(DEFAULT_CHUNK_MIN, need);
    // An extra piece is never smaller than a normal chunk of the whole task, even when only a remnant was needed here.
    rule.set(t.id, { allows: (s) => liveGaps.includes(s.gap) && s.idx >= firstSeg && s.start >= earliest, chunk: t.minChunkMin ?? Math.min(DEFAULT_CHUNK_MIN, t.targetMin) });
    let left = need;
    for (const s of cands) {
      if (left <= 0) break;
      const r = room(s);
      let take = Math.min(r, left);
      if (take < chunk) {
        if (r < chunk) continue;
        // The remainder is smaller than a chunk: move minutes over from an earlier piece that can spare them.
        const lend = chunk - left;
        const donor = [...(placedIn.get(t.id) ?? [])].reverse().find((p) => p.piece.len - lend >= chunk);
        if (!donor) continue;
        donor.piece.len -= lend;
        left += lend;
        take = chunk;
      }
      reserve(t, s, take);
      left -= take;
    }
    const got = need - left;
    const pieces = placedIn.get(t.id) ?? [];
    const listing = pieces.map((p) => `${durationText(p.piece.len)} in ${gapName(p.seg.gap)}`).join(', then ');
    if (left <= 0) {
      cause.set(t.id, assigned ? 'assigned-gap' : 'first-fit');
      say(t.id, `${assigned ? `You assigned this to ${where}. ` : ''}Splittable, so it takes the first open time it may use: ${listing}.`);
      continue;
    }
    if (input.mode === 'overflow') {
      release(t);
      giveUp(t, 'lower-priority-overflow', 'no-room', `Overflow mode keeps targets whole. Only ${durationText(got)} of its ${durationText(need)} fits in ${where}, so it is listed here rather than shortened.`);
      continue;
    }
    if (got >= t.minMin - had && got > 0) {
      cause.set(t.id, 'hit-min');
      say(t.id, `${assigned ? `You assigned this to ${where}. ` : ''}Only ${durationText(got)} of its ${durationText(need)} target fits: ${listing}. That is at least its minimum.`);
      continue;
    }
    const everFits = cands.filter((s) => s.end - s.start >= chunk).reduce((n, s) => n + s.end - s.start, 0) >= t.minMin - had;
    if (!everFits && got > 0) {
      cause.set(t.id, 'hit-min');
      say(t.id, `The open time it may use is shorter than its minimum, even with nothing else placed. It takes what there is (${listing}) and is shown as short.`);
      continue;
    }
    release(t);
    giveUp(t, failReason, 'no-room', everFits
      ? `Needs at least ${durationText(t.minMin - had)} in ${where}. Higher-priority work leaves ${durationText(got)} it can use, so it waits here instead of shrinking something else.`
      : `Needs at least ${durationText(t.minMin - had)} in ${where}, in pieces of ${durationText(chunk)} or more, and there is no open time that size.`);
  }
  for (const t of blocked) {
    const dep = (t.after ?? []).find((d) => !taskById.has(d));
    giveUp(t, 'blocked-by-order', 'order', dep !== undefined ? `Comes after a task that no longer exists. Edit its order to place it.` : 'Its “comes after” rules form a loop, so there is no order to place it in.');
  }

  // Spare pass: share what nobody reserved, by weight, up to each task's maximum.
  if (input.mode === 'proportional') {
    const capOf = (id: string) => Math.max(0, taskById.get(id)!.maxMin - fixedTotal(id) - plannedTotal(id));
    for (const s of segments) {
      if (s.pieces.length === 0) continue;
      const spare = s.end - s.start - s.pieces.reduce((n, p) => n + p.len, 0) - (s.pieces.length - 1) * breakFloor;
      if (spare <= 0) continue;
      const pool = s.pieces.filter((p) => taskById.get(p.taskId)!.weight > 0 && capOf(p.taskId) > 0)
        .map((p) => ({ id: p.taskId, w: taskById.get(p.taskId)!.weight, cap: capOf(p.taskId) }));
      const weightSum = pool.reduce((n, x) => n + x.w, 0);
      const got = shareByWeight(spare, pool);
      for (const p of s.pieces) {
        const g = got.get(p.taskId) ?? 0;
        p.len += g;
        p.gain += g;
        p.spare = spare;
        p.weightSum = weightSum;
      }
    }

    // Open stretches nobody was placed in. A splittable task may take another piece, so a weighted one
    // still under its maximum shares such a stretch by weight, within the same rules as its first pieces:
    // gaps it may use, its order constraints, its chunk size, break floors between pieces. Tasks placed
    // in a stretch already had their share there, so the hand-worked fixture days do not change.
    for (const s of segments) {
      if (s.pieces.length > 0) continue;
      let pool = ordered.filter((t) => {
        const r = rule.get(t.id);
        if (!r || !t.splittable || t.weight <= 0 || !placedIn.has(t.id) || !r.allows(s) || capOf(t.id) < r.chunk) return false;
        // A remnant piece shorter than a chunk is only acceptable as the task's single piece.
        if (placedIn.get(t.id)!.some((p) => p.piece.len < r.chunk)) return false;
        // Anything that must come after it is already placed earlier: a later piece would break the order.
        return !input.tasks.some((d) => (d.after ?? []).includes(t.id) && (placedIn.get(d.id) ?? []).some((p) => p.seg.idx <= s.idx));
      });
      while (pool.length > 0) {
        const spare = s.end - s.start - (pool.length - 1) * breakFloor;
        if (spare <= 0) { pool = pool.slice(0, -1); continue; }
        const got = shareByWeight(spare, pool.map((t) => ({ id: t.id, w: t.weight, cap: capOf(t.id) })));
        // A share smaller than the task's chunk cannot be placed; the last such task in placement order leaves.
        const tooSmall = pool.filter((t) => (got.get(t.id) ?? 0) < rule.get(t.id)!.chunk);
        if (tooSmall.length > 0) { pool = pool.filter((t) => t !== tooSmall[tooSmall.length - 1]); continue; }
        const weightSum = pool.reduce((n, t) => n + t.weight, 0);
        for (const t of pool) {
          const g = got.get(t.id)!;
          reserve(t, s, g);
          const piece = s.pieces[s.pieces.length - 1]!;
          piece.gain = g;
          piece.spare = spare;
          piece.weightSum = weightSum;
        }
        break;
      }
    }
  }

  // Layout: pack toward the start of each segment in placement order.
  const usedIds = new Set(input.fixed.map((f) => f.id));
  const planned: Allocation[] = [];
  const free: FreeInterval[] = [];
  const drafts: { taskId: string; startMin: Minutes; endMin: Minutes }[] = [];
  for (const s of segments) {
    let cursor = s.start;
    s.pieces.forEach((p, i) => {
      if (i > 0 && breakFloor > 0) {
        free.push({ startMin: cursor, endMin: cursor + breakFloor, kind: 'break' });
        cursor += breakFloor;
      }
      drafts.push({ taskId: p.taskId, startMin: cursor, endMin: cursor + p.len });
      cursor += p.len;
    });
    if (cursor < s.end) free.push({ startMin: cursor, endMin: s.end, kind: 'free' });
  }
  // Ids are stable across solves: `al-<task>` for one piece, `al-<task>-<n>` for several, in time order.
  for (const t of [...input.tasks].sort((a, b) => cmpId(a.id, b.id))) {
    const mine = drafts.filter((d) => d.taskId === t.id);
    const stem = `al-${t.id.startsWith('t-') ? t.id.slice(2) : t.id}`;
    mine.forEach((d, i) => {
      let id = mine.length === 1 ? stem : `${stem}-${i + 1}`;
      for (let n = 2; usedIds.has(id); n++) id = `${mine.length === 1 ? stem : `${stem}-${i + 1}`}~${n}`;
      usedIds.add(id);
      planned.push({ id, taskId: t.id, startMin: d.startMin, endMin: d.endMin, state: 'planned' });
    });
  }
  const allocations = [...input.fixed, ...planned].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin || cmpId(a.id, b.id));

  const listed = new Set(unscheduled.map((u) => u.taskId));
  const deficits: Deficit[] = [];
  const explanations: Explanation[] = [];
  for (const t of [...ordered, ...blocked]) {
    const total = fixedTotal(t.id) + plannedTotal(t.id);
    const pieces = placedIn.get(t.id) ?? [];
    for (const { seg, piece } of pieces) {
      if (piece.gain > 0) {
        say(t.id, `Plus ${durationText(piece.gain)} of the ${durationText(piece.spare)} spare in ${gapName(seg.gap)}${piece.gain < piece.spare ? ` (weight ${t.weight} of ${piece.weightSum})` : ''}.`);
        if (cause.get(t.id) !== 'hit-min') cause.set(t.id, 'weight-share');
      }
    }
    if (pieces.length > 0 && total >= t.maxMin) {
      say(t.id, `It is at its ${durationText(t.maxMin)} maximum, so it takes no more.`);
      if (pieces.some((p) => p.piece.gain > 0)) cause.set(t.id, 'hit-max');
    }
    if (pieces.length > 0 && input.mode === 'proportional' && t.weight === 0 && pieces.some((p) => p.piece.spare > 0)) say(t.id, 'Its weight is 0, so it takes none of the spare time.');
    if (!listed.has(t.id) && total < t.minMin) {
      deficits.push({ taskId: t.id, shortByMin: t.minMin - total });
      say(t.id, `${durationText(t.minMin - total)} short of its ${durationText(t.minMin)} minimum.`);
    }
    explanations.push({ subjectId: t.id, cause: cause.get(t.id) ?? 'first-fit', detail: (notes.get(t.id) ?? []).join(' ') });
  }

  return { status: collisions.length > 0 ? 'collision' : 'ok', allocations, free: free.sort((a, b) => a.startMin - b.startMin), unscheduled, deficits, collisions, explanations };
}
