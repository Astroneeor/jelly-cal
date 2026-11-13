/**
 * Planner state (ADR-0004): one committed document, at most one draft, and whole-document undo.
 * Everything here is pure. Persistence and the clock are effects of the UI shell, which feeds
 * `tick` actions in and writes `committed` out whenever its revision changes.
 */
import { diff } from '../domain/diff';
import { durationText, solve } from '../domain/solve';
import type { Allocation, Anchor, FlexTask, Minutes, ScheduleDelta, ScheduleDoc, SolveInput, SolveMode, SolveResult } from '../domain/types';

export const SNAP_MIN = 5;
export const UNDO_LIMIT = 50;

export interface Solved { readonly input: SolveInput; readonly result: SolveResult }
export interface DraftStep { readonly label: string; readonly subjectId: string | null }
export interface Draft {
  readonly doc: ScheduleDoc;
  /** What the user did, in their words: "Gym 17:00 → 16:30". Several pending edits are joined with " · ". */
  readonly label: string;
  /** The thing being edited; its own change is the cause, not a consequence. Null once the draft holds edits to several things. */
  readonly subjectId: string | null;
  /** Every edit stacked into this preview, oldest first. Keep commits them all; Cancel drops them all. */
  readonly steps: readonly DraftStep[];
}
export interface Notice { readonly tone: 'done' | 'refused'; readonly text: string; readonly canUndo: boolean }
export interface PlannerState {
  readonly committed: ScheduleDoc;
  readonly draft: Draft | null;
  readonly undo: readonly ScheduleDoc[];
  readonly redo: readonly ScheduleDoc[];
  readonly nowMin: Minutes | null;
  readonly notice: Notice | null;
}

export type Edit = (doc: ScheduleDoc) => ScheduleDoc;
export type Action =
  | { readonly type: 'tick'; readonly nowMin: Minutes | null }
  /** `hold`: keep it as a preview even if nothing else would move (pointer and keyboard moves of an anchor). */
  | { readonly type: 'propose'; readonly label: string; readonly subjectId: string | null; readonly edit: Edit; readonly hold?: boolean }
  | { readonly type: 'keep' }
  | { readonly type: 'cancel' }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' }
  /** A whole document arriving from outside (JSON import, "take theirs"). Undoable. */
  | { readonly type: 'adopt'; readonly doc: ScheduleDoc; readonly text: string }
  | { readonly type: 'dismiss' };

export function inputOf(doc: ScheduleDoc, nowMin: Minutes | null): SolveInput {
  return {
    horizon: { ...doc.horizon, nowMin },
    anchors: doc.anchors,
    tasks: doc.tasks,
    fixed: doc.allocations.filter((a) => a.state !== 'planned'),
    mode: doc.mode,
    breakFloorMin: doc.breakFloorMin,
  };
}

export function solveDoc(doc: ScheduleDoc, nowMin: Minutes | null): Solved {
  const input = inputOf(doc, nowMin);
  return { input, result: solve(input) };
}

/**
 * Bring a document up to `nowMin`: a planned block that has started is frozen where it was planned
 * (so the past is never re-planned), then the rest of the day is solved again. Idempotent.
 */
export function settle(doc: ScheduleDoc, nowMin: Minutes | null): ScheduleDoc {
  const known = new Set(doc.tasks.map((t) => t.id));
  const kept = doc.allocations.filter((a) => known.has(a.taskId));
  const frozen: Allocation[] = kept.map((a) => (a.state === 'planned' && nowMin !== null && a.startMin < nowMin ? { ...a, state: 'frozen' } : a));
  const next = { ...doc, allocations: frozen };
  return { ...next, allocations: solveDoc(next, nowMin).result.allocations };
}

export function initialState(doc: ScheduleDoc, nowMin: Minutes | null, history: readonly ScheduleDoc[] = []): PlannerState {
  return { committed: settle(doc, nowMin), draft: null, undo: history.slice(-UNDO_LIMIT), redo: [], nowMin, notice: null };
}

export interface Preview { readonly before: Solved; readonly after: Solved; readonly delta: ScheduleDelta; readonly consequences: number }

/** Blocks other than the edited one that would move, plus anything that would newly fall off the day. */
function consequencesOf(delta: ScheduleDelta, subjectId: string | null): number {
  return delta.changed.filter((c) => c.subjectId !== subjectId).length + delta.newlyUnscheduled.filter((id) => id !== subjectId).length + delta.newlyScheduled.filter((id) => id !== subjectId).length;
}

export function previewOf(state: PlannerState): Preview | null {
  if (!state.draft) return null;
  const before = solveDoc(state.committed, state.nowMin);
  const after = solveDoc(state.draft.doc, state.nowMin);
  const delta = diff(before, after);
  return { before, after, delta, consequences: consequencesOf(delta, state.draft.subjectId) };
}

export function collisionText(s: Solved): string | null {
  const c = s.result.collisions[0];
  if (!c) return null;
  const title = (id: string) => s.input.anchors.find((a) => a.id === id)?.title ?? id;
  return `${title(c.anchorIds[0])} overlaps ${title(c.anchorIds[1])} by ${durationText(c.overlapMin)}`;
}

/** Same user-authored content: everything except planned blocks, which the solver derives. */
function sameContent(a: ScheduleDoc, b: ScheduleDoc): boolean {
  const key = (d: ScheduleDoc) => JSON.stringify([d.horizon, d.mode, d.breakFloorMin, d.anchors, d.tasks, d.allocations.filter((x) => x.state !== 'planned')]);
  return key(a) === key(b);
}

/** Blocks that have started or been marked, in a stable form: what "the past" is for comparisons. */
const pastKey = (d: ScheduleDoc) => JSON.stringify(d.allocations.filter((a) => a.state !== 'planned'));

/**
 * Undo and redo restore the user's edits, not the clock: a block frozen since the target revision
 * stays frozen where it happened. Explicit history edits in the target (marked done, cleared) win
 * for blocks the target also records as past; blocks the target only had as planned keep their
 * current, real history.
 */
function withPast(target: ScheduleDoc, current: ScheduleDoc): ScheduleDoc {
  const targetPast = new Map(target.allocations.filter((a) => a.state !== 'planned').map((a) => [a.id, a]));
  const currentPast = current.allocations.filter((a) => a.state !== 'planned');
  const past: Allocation[] = [...currentPast.map((a) => targetPast.get(a.id) ?? a), ...[...targetPast.values()].filter((a) => !currentPast.some((c) => c.id === a.id))];
  const pastIds = new Set(past.map((a) => a.id));
  return { ...target, allocations: [...past, ...target.allocations.filter((a) => a.state === 'planned' && !pastIds.has(a.id))] };
}

function commit(state: PlannerState, doc: ScheduleDoc, text: string): PlannerState {
  const committed = { ...settle(doc, state.nowMin), revision: state.committed.revision + 1 };
  return { ...state, committed, draft: null, undo: [...state.undo, state.committed].slice(-UNDO_LIMIT), redo: [], notice: { tone: 'done', text, canUndo: true } };
}

export function reduce(state: PlannerState, action: Action): PlannerState {
  switch (action.type) {
    case 'tick': {
      if (action.nowMin === state.nowMin) return state;
      const settled = settle(state.committed, action.nowMin);
      // A block starting is history: it is saved (and synced) as a new revision so a reload or another
      // device sees it frozen exactly where it was. It is not an undo step; nothing the user did changed.
      const froze = pastKey(settled) !== pastKey(state.committed);
      return {
        ...state,
        nowMin: action.nowMin,
        committed: froze ? { ...settled, revision: state.committed.revision + 1 } : settled,
        draft: state.draft && { ...state.draft, doc: settle(state.draft.doc, action.nowMin) },
      };
    }
    case 'propose': {
      // An edit made while a preview is open is stacked onto that preview, never applied to the saved
      // day behind it: otherwise the pending change would be silently discarded.
      const base = state.draft ? state.draft.doc : state.committed;
      const edited = action.edit(base);
      if (edited === base) return state;
      if (state.draft && sameContent(edited, state.committed)) return { ...state, draft: null, notice: null };
      const doc = settle(edited, state.nowMin);
      const prior = state.draft?.steps ?? [];
      const last = prior[prior.length - 1];
      // Repeated moves of the same thing (a drag, held arrow keys) replace its step instead of piling up.
      const steps = last && action.subjectId !== null && last.subjectId === action.subjectId
        ? [...prior.slice(0, -1), { label: action.label, subjectId: action.subjectId }]
        : [...prior, { label: action.label, subjectId: action.subjectId }];
      const draft: Draft = { doc, steps, label: steps.map((x) => x.label).join(' · '), subjectId: steps.length === 1 ? steps[0]!.subjectId : null };
      const next: PlannerState = { ...state, draft, notice: null };
      if (action.hold || state.draft) return next;
      const p = previewOf(next)!;
      // Nothing else moves and nothing collides: there is no delta to inspect, so save it and offer Undo.
      if (p.consequences === 0 && p.after.result.status === 'ok') return commit(state, doc, `${action.label}. Nothing else moved.`);
      return next;
    }
    case 'keep': {
      if (!state.draft) return state;
      const p = previewOf(state)!;
      const clash = collisionText(p.after);
      if (clash) return { ...state, notice: { tone: 'refused', text: `Not kept: ${clash}. Both are still there; move one of them first.`, canUndo: false } };
      const n = p.consequences;
      return commit(state, state.draft.doc, `${state.draft.label}. ${n === 0 ? 'Nothing else moved' : `${n} ${n === 1 ? 'block' : 'blocks'} adjusted`}.`);
    }
    case 'cancel':
      return state.draft ? { ...state, draft: null, notice: null } : state;
    case 'undo': {
      const target = state.undo[state.undo.length - 1];
      if (!target || state.draft) return state;
      // Restored as a NEW revision: history only moves forward, on this device and on the server (ADR-0004).
      const committed = { ...settle(withPast(target, state.committed), state.nowMin), revision: state.committed.revision + 1 };
      return { ...state, committed, undo: state.undo.slice(0, -1), redo: [...state.redo, state.committed], notice: { tone: 'done', text: 'Undone. The day is back to how it was before that change.', canUndo: false } };
    }
    case 'redo': {
      const target = state.redo[state.redo.length - 1];
      if (!target || state.draft) return state;
      const committed = { ...settle(withPast(target, state.committed), state.nowMin), revision: state.committed.revision + 1 };
      return { ...state, committed, redo: state.redo.slice(0, -1), undo: [...state.undo, state.committed], notice: { tone: 'done', text: 'Redone.', canUndo: true } };
    }
    case 'adopt':
      // An open preview is not silently lost: the notice says it was not kept.
      return commit({ ...state, draft: null }, { ...action.doc, id: state.committed.id }, state.draft ? `${action.text}. The preview you had open (${state.draft.label}) was not kept` : action.text);
    case 'dismiss':
      return state.notice ? { ...state, notice: null } : state;
  }
}

// ---- edits: pure document transforms -------------------------------------------------------

const snap = (min: Minutes) => Math.round(min / SNAP_MIN) * SNAP_MIN;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Next free id with a prefix: `a-1`, `a-2`… Deterministic so documents stay diffable. */
export function nextId(prefix: string, taken: readonly string[]): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) if (!used.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

export const edits = {
  /** Move an anchor, keeping its length, snapped to 5 minutes and held inside the day. Other anchors are never pushed. */
  moveAnchor: (id: string, startMin: Minutes): Edit => (doc) => {
    const a = doc.anchors.find((x) => x.id === id);
    if (!a) return doc;
    const len = a.endMin - a.startMin;
    const start = clamp(snap(startMin), 0, doc.horizon.lengthMin - len);
    if (start === a.startMin) return doc;
    return { ...doc, anchors: doc.anchors.map((x) => (x.id === id ? { ...x, startMin: start, endMin: start + len } : x)) };
  },
  putAnchor: (anchor: Anchor): Edit => (doc) => ({
    ...doc,
    anchors: doc.anchors.some((x) => x.id === anchor.id) ? doc.anchors.map((x) => (x.id === anchor.id ? anchor : x)) : [...doc.anchors, anchor],
  }),
  addAnchors: (anchors: readonly Anchor[]): Edit => (doc) => {
    const have = new Set(doc.anchors.map((a) => a.id));
    const fresh = anchors.filter((a) => !have.has(a.id));
    return fresh.length === 0 ? doc : { ...doc, anchors: [...doc.anchors, ...fresh] };
  },
  /** Tasks pinned to a gap beside this anchor lose their gap and are reported as needing one (ADR-0003). */
  removeAnchor: (id: string): Edit => (doc) => ({ ...doc, anchors: doc.anchors.filter((x) => x.id !== id) }),
  putTask: (task: FlexTask): Edit => (doc) => ({
    ...doc,
    tasks: doc.tasks.some((x) => x.id === task.id) ? doc.tasks.map((x) => (x.id === task.id ? task : x)) : [...doc.tasks, task],
  }),
  /** Removes the task, its blocks (history included: this is an explicit edit) and any "comes after" pointing at it. */
  removeTask: (id: string): Edit => (doc) => ({
    ...doc,
    tasks: doc.tasks.filter((x) => x.id !== id).map((x) => {
      if (!x.after?.includes(id)) return x;
      const { after, ...rest } = x;
      const left = after.filter((d) => d !== id);
      return left.length > 0 ? { ...rest, after: left } : rest;
    }),
    allocations: doc.allocations.filter((a) => a.taskId !== id),
  }),
  setMode: (mode: SolveMode): Edit => (doc) => (doc.mode === mode ? doc : { ...doc, mode }),
  setBreakFloor: (breakFloorMin: Minutes): Edit => (doc) => (doc.breakFloorMin === breakFloorMin ? doc : { ...doc, breakFloorMin }),
  /** A block that has started (frozen) is recorded as done. Explicit edit of the past. */
  markDone: (allocationId: string): Edit => (doc) => ({ ...doc, allocations: doc.allocations.map((a) => (a.id === allocationId && a.state === 'frozen' ? { ...a, state: 'completed' } : a)) }),
  /** Remove one block of history, for something that did not happen. Its time goes back to the day if it is still ahead. */
  clearBlock: (allocationId: string): Edit => (doc) => ({ ...doc, allocations: doc.allocations.filter((a) => a.id !== allocationId || a.state === 'planned') }),
};
