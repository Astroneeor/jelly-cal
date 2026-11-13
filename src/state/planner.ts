/**
 * Planner state (ADR-0004): one committed document, at most one draft, and whole-document undo.
 * Everything here is pure. Persistence and the clock are effects of the UI shell, which feeds
 * `tick` actions in and writes `committed` out whenever its revision changes.
 */
import { diff } from '../domain/diff';
import { durationText, solve } from '../domain/solve';
import type { Allocation, Anchor, FlexTask, Minutes, ScheduleDelta, ScheduleDoc, SolveInput, SolveMode, SolveResult } from '../domain/types';
import type { RevisionKind } from '../adapters/ports';

export type { RevisionKind };

export const SNAP_MIN = 5;
export const UNDO_LIMIT = 50;
/** Committed revisions kept in state until the shell has written them out (normally one at a time). */
export const JOURNAL_LIMIT = 20;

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
/**
 * One undoable change, as the pair of committed documents around it. `edit`: the user changed
 * something inside the day, so undo restores `before`'s content but keeps every block of history
 * recorded since. `replace`: a whole document arrived from outside (import, "take theirs"), so undo
 * restores `before` exactly, with its own history only.
 */
/**
 * For a replace step: the history each side brought with it at the moment of the original
 * replacement (block keys in one side's past and not the other's). Fixed for the step's life, so
 * blocks recorded later (by the clock or by marking) are never mistaken for a side's own history,
 * however many times the step is undone and redone, in this session or rebuilt from the log.
 */
export interface ReplaceOwn { readonly before: readonly string[]; readonly after: readonly string[] }
export interface UndoStep { readonly before: ScheduleDoc; readonly after: ScheduleDoc; readonly kind: 'edit' | 'replace'; readonly own?: ReplaceOwn }
/** A committed revision and why it exists. Persisted beside each revision so a reload rebuilds the same undo history. */
export interface JournalEntry { readonly doc: ScheduleDoc; readonly kind: RevisionKind }
export interface PlannerState {
  readonly committed: ScheduleDoc;
  readonly draft: Draft | null;
  readonly undo: readonly UndoStep[];
  readonly redo: readonly UndoStep[];
  readonly nowMin: Minutes | null;
  readonly notice: Notice | null;
  /** Committed revisions made in this session, oldest first, newest last (bounded). The shell writes them out in order. */
  readonly journal: readonly JournalEntry[];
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

// ---- history: blocks that have started or been marked -------------------------------------

const isPast = (a: Allocation) => a.state !== 'planned';
const pastOf = (d: ScheduleDoc) => d.allocations.filter(isPast);
/** What a block of history is: which task, and which minutes. Ids are derived by the solver and can be reused, so they are not identity. */
const blockKey = (a: Allocation) => `${a.taskId}|${a.startMin}|${a.endMin}`;
const overlaps = (a: Allocation, b: Allocation) => a.startMin < b.endMin && b.startMin < a.endMin;

/**
 * Problems with a document's recorded history that no edit, undo or redo may ever create:
 * two blocks of history on the same minutes, two allocations with one id, or history naming a
 * task the document does not have (which would make the stored day unreadable).
 */
export function historyProblems(doc: ScheduleDoc): string[] {
  const out: string[] = [];
  const past = pastOf(doc);
  past.forEach((a, i) => past.slice(i + 1).forEach((b) => { if (overlaps(a, b)) out.push(`history-overlap ${a.id}/${b.id}`); }));
  const ids = new Set<string>();
  for (const a of doc.allocations) { if (ids.has(a.id)) out.push(`duplicate-allocation-id ${a.id}`); ids.add(a.id); }
  const tasks = new Set(doc.tasks.map((t) => t.id));
  for (const a of past) if (!tasks.has(a.taskId)) out.push(`history-unknown-task ${a.id} -> ${a.taskId}`);
  return out;
}

/**
 * History is never dropped because its task is gone (an undo of "add task" after its block
 * started, for instance). The task stays as a record of what happened: same title, sized to
 * exactly the time already spent so nothing more is planned for it. Only `edits.removeTask`, an
 * explicit request, deletes a task's history.
 */
function keepHistoryTasks(doc: ScheduleDoc, known: readonly FlexTask[]): { doc: ScheduleDoc; kept: string[] } {
  const have = new Set(doc.tasks.map((t) => t.id));
  const spent = new Map<string, number>();
  for (const a of pastOf(doc)) if (!have.has(a.taskId)) spent.set(a.taskId, (spent.get(a.taskId) ?? 0) + (a.endMin - a.startMin));
  if (spent.size === 0) return { doc, kept: [] };
  const records: FlexTask[] = [...spent].map(([id, min]) => {
    const was = known.find((t) => t.id === id);
    return { id, title: was?.title ?? id.slice(0, 120), targetMin: min, minMin: min, maxMin: min, priority: was?.priority ?? 9, weight: was?.weight ?? 0, splittable: was?.splittable ?? false, placement: { kind: 'auto' } };
  });
  return { doc: { ...doc, tasks: [...doc.tasks, ...records] }, kept: records.map((t) => t.title) };
}

/**
 * Bring a document up to `nowMin`: a planned block that has started is frozen where it was planned
 * (so the past is never re-planned), then the rest of the day is solved again. Idempotent.
 * Planned blocks of tasks that no longer exist are dropped; history never is.
 */
export function settle(doc: ScheduleDoc, nowMin: Minutes | null): ScheduleDoc {
  const known = new Set(doc.tasks.map((t) => t.id));
  const kept = doc.allocations.filter((a) => isPast(a) || known.has(a.taskId));
  const frozen: Allocation[] = kept.map((a) => (a.state === 'planned' && nowMin !== null && a.startMin < nowMin ? { ...a, state: 'frozen' } : a));
  const next = keepHistoryTasks({ ...doc, allocations: frozen }, []).doc;
  return { ...next, allocations: solveDoc(next, nowMin).result.allocations };
}

/**
 * Apply one undoable step to the current document, going from `from` to `to`.
 * Content (anchors, tasks, settings) becomes `to`'s. History starts from what is recorded NOW, so
 * every block that started since stays where it happened, and only the step's own explicit history
 * edits are reversed or replayed, matched by task and minutes (never by derived id):
 *  - a block `to` records and `from` does not was cleared by the step (undo) and comes back, unless
 *    something real has happened on those minutes since;
 *  - with `removeCleared` (redo), a block `from` records and `to` does not is removed again;
 *  - a block both record with a different state (marked done) takes `to`'s state.
 * Blocks frozen by the clock are never removed, in either direction.
 */
function applyStep(current: ScheduleDoc, from: ScheduleDoc, to: ScheduleDoc, removeCleared: boolean): { doc: ScheduleDoc; notes: string[] } {
  const fromPast = new Map(pastOf(from).map((a) => [blockKey(a), a]));
  const toPast = new Map(pastOf(to).map((a) => [blockKey(a), a]));
  const past: Allocation[] = [];
  for (const a of pastOf(current)) {
    const k = blockKey(a);
    const f = fromPast.get(k);
    const t = toPast.get(k);
    if (removeCleared && f && !t) continue;
    past.push(f && t && f.state !== t.state ? { ...a, state: t.state } : a);
  }
  const notes: string[] = [];
  const have = new Set(past.map(blockKey));
  for (const [k, a] of toPast) {
    if (fromPast.has(k) || have.has(k)) continue;
    if (past.some((b) => overlaps(a, b))) { notes.push('A cleared block could not come back: something else has been recorded on those minutes since.'); continue; }
    let id = a.id;
    for (let n = 2; past.some((b) => b.id === id); n++) id = `${a.id}@${a.startMin}${n > 2 ? `~${n}` : ''}`;
    past.push({ ...a, id });
  }
  // Planned blocks are re-derived from now; `to`'s old plan for minutes now past is not history.
  const kept = keepHistoryTasks({ ...to, allocations: past }, [...current.tasks, ...from.tasks]);
  for (const title of kept.kept) notes.push(`“${title}” stays as history: its block had already started.`);
  return { doc: kept.doc, notes };
}

/**
 * Undo or redo of a whole-document replacement, going from `from` to `to`. Content becomes `to`'s,
 * and so does the history `to` recorded, but history is never dropped or invented:
 *  - every block recorded since `from` was current (the clock froze it, or it was marked) stays,
 *    because it happened; a block of `to` on the same minutes gives way to it, with a note;
 *  - `to`'s planned blocks are not history: they are planned again from now, never frozen for
 *    minutes that passed while that plan was not the one running.
 * Blocks of `from`'s own history (what the replaced document brought with it) are not kept.
 */
export function replaceOwn(before: ScheduleDoc, after: ScheduleDoc): ReplaceOwn {
  const b = new Set(pastOf(before).map(blockKey));
  const a = new Set(pastOf(after).map(blockKey));
  return { before: [...b].filter((k) => !a.has(k)), after: [...a].filter((k) => !b.has(k)) };
}

function applyReplace(current: ScheduleDoc, from: ScheduleDoc, to: ScheduleDoc, fromOwn: readonly string[]): { doc: ScheduleDoc; notes: string[] } {
  const fromKeys = new Set(fromOwn);
  const since = pastOf(current).filter((a) => !fromKeys.has(blockKey(a)));
  const past: Allocation[] = [...since];
  const notes: string[] = [];
  const have = new Set(past.map(blockKey));
  for (const a of pastOf(to)) {
    if (have.has(blockKey(a))) continue;
    if (past.some((b) => overlaps(a, b))) { notes.push('A block of that version could not come back: something else has been recorded on those minutes since.'); continue; }
    let id = a.id;
    for (let n = 2; past.some((b) => b.id === id); n++) id = `${a.id}@${a.startMin}${n > 2 ? `~${n}` : ''}`;
    past.push({ ...a, id });
    have.add(blockKey(a));
  }
  const kept = keepHistoryTasks({ ...to, allocations: past }, [...current.tasks, ...from.tasks]);
  for (const title of kept.kept) notes.push(`“${title}” stays as history: its block had already started.`);
  return { doc: kept.doc, notes };
}

function replay(step: UndoStep, current: ScheduleDoc, direction: 'undo' | 'redo', nowMin: Minutes | null): { doc: ScheduleDoc; notes: string[] } {
  const own = step.own ?? replaceOwn(step.before, step.after);
  const r = step.kind === 'replace'
    ? (direction === 'undo' ? applyReplace(current, step.after, step.before, own.after) : applyReplace(current, step.before, step.after, own.before))
    : (direction === 'undo' ? applyStep(current, step.after, step.before, false) : applyStep(current, step.before, step.after, true));
  return { doc: settle(r.doc, nowMin), notes: r.notes };
}

/** Same user-authored content: everything except planned blocks, which the solver derives. */
function sameContent(a: ScheduleDoc, b: ScheduleDoc): boolean {
  const key = (d: ScheduleDoc) => JSON.stringify([d.horizon, d.mode, d.breakFloorMin, d.anchors, d.tasks, d.allocations.filter((x) => x.state !== 'planned')]);
  return key(a) === key(b);
}
const settingsKey = (d: ScheduleDoc) => JSON.stringify([d.horizon, d.mode, d.breakFloorMin, d.anchors, d.tasks]);

/**
 * For revisions stored without a kind (older logs): a revision that only adds frozen blocks to
 * its predecessor's history is the clock, not the user.
 */
export function inferKind(prev: ScheduleDoc, cur: ScheduleDoc): RevisionKind {
  if (settingsKey(prev) !== settingsKey(cur)) return 'edit';
  const now = new Map(pastOf(cur).map((a) => [blockKey(a), a]));
  for (const a of pastOf(prev)) if (JSON.stringify(now.get(blockKey(a))) !== JSON.stringify(a)) return 'edit';
  return pastOf(cur).every((a) => a.state === 'frozen' || pastOf(prev).some((b) => blockKey(b) === blockKey(a))) ? 'tick' : 'edit';
}

/**
 * Rebuild the undo and redo stacks from a revision log (oldest first, the open document last),
 * replaying each revision's kind exactly as the reducer built them in the session that wrote it.
 */
export function stacksFromLog(log: readonly { readonly doc: ScheduleDoc; readonly kind: RevisionKind | null }[]): { undo: UndoStep[]; redo: UndoStep[] } {
  let undo: UndoStep[] = [];
  let redo: UndoStep[] = [];
  for (let i = 1; i < log.length; i++) {
    const prev = log[i - 1]!.doc;
    const cur = log[i]!.doc;
    const kind = log[i]!.kind ?? inferKind(prev, cur);
    if (kind === 'edit') { undo.push({ before: prev, after: cur, kind }); redo = []; }
    else if (kind === 'replace') { undo.push({ before: prev, after: cur, kind, own: replaceOwn(prev, cur) }); redo = []; }
    else if (kind === 'undo') { const s = undo.pop(); if (s) redo.push({ before: s.before, after: prev, kind: s.kind, ...(s.own ? { own: s.own } : {}) }); }
    else if (kind === 'redo') { const s = redo.pop(); if (s) undo.push({ before: s.before, after: cur, kind: s.kind, ...(s.own ? { own: s.own } : {}) }); }
    else if (kind === 'open') { undo = []; redo = []; }
  }
  return { undo: undo.slice(-UNDO_LIMIT), redo: redo.slice(-UNDO_LIMIT) };
}

/**
 * `history`: earlier revisions of this document, oldest first (plain documents, kinds inferred).
 * Use `restoreState` when the stored kinds are available.
 */
export function initialState(doc: ScheduleDoc, nowMin: Minutes | null, history: readonly ScheduleDoc[] = []): PlannerState {
  return restoreState(doc, nowMin, history.map((d) => ({ doc: d, kind: null })));
}

/** State for a document loaded from storage, with its revision log (oldest first, not including `doc`). */
export function restoreState(doc: ScheduleDoc, nowMin: Minutes | null, log: readonly { readonly doc: ScheduleDoc; readonly kind: RevisionKind | null }[], headKind: RevisionKind | null = null): PlannerState {
  const { undo, redo } = stacksFromLog([...log, { doc, kind: headKind }]);
  const settled = settle(doc, nowMin);
  // Blocks that started while the app was closed are history like any other tick: they are written
  // (and synced) as a new revision, not kept in memory only.
  const froze = pastKey(settled) !== pastKey(doc);
  const committed = froze ? { ...settled, revision: doc.revision + 1 } : settled;
  return { committed, draft: null, undo, redo, nowMin, notice: null, journal: froze ? [{ doc: committed, kind: 'tick' }] : [] };
}

/** A brand-new document that is not stored yet: its first revision is in the journal to be written. */
export function freshState(doc: ScheduleDoc, nowMin: Minutes | null): PlannerState {
  const committed = settle(doc, nowMin);
  return { committed, draft: null, undo: [], redo: [], nowMin, notice: null, journal: [{ doc: committed, kind: 'open' }] };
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

/** Blocks that have started or been marked, in a stable form: what "the past" is for comparisons. */
const pastKey = (d: ScheduleDoc) => JSON.stringify(d.allocations.filter((a) => a.state !== 'planned'));

const journaled = (state: PlannerState, doc: ScheduleDoc, kind: RevisionKind) => [...state.journal, { doc, kind }].slice(-JOURNAL_LIMIT);

function commit(state: PlannerState, doc: ScheduleDoc, text: string, kind: 'edit' | 'replace' = 'edit'): PlannerState {
  const committed = { ...settle(doc, state.nowMin), revision: state.committed.revision + 1 };
  return {
    ...state, committed, draft: null,
    undo: [...state.undo, kind === 'replace' ? { before: state.committed, after: committed, kind, own: replaceOwn(state.committed, committed) } : { before: state.committed, after: committed, kind }].slice(-UNDO_LIMIT), redo: [],
    notice: { tone: 'done', text, canUndo: true }, journal: journaled(state, committed, kind),
  };
}

export function reduce(state: PlannerState, action: Action): PlannerState {
  switch (action.type) {
    case 'tick': {
      if (action.nowMin === state.nowMin) return state;
      const settled = settle(state.committed, action.nowMin);
      // A block starting is history: it is saved (and synced) as a new revision so a reload or another
      // device sees it frozen exactly where it was. It is not an undo step; nothing the user did changed.
      const froze = pastKey(settled) !== pastKey(state.committed);
      const committed = froze ? { ...settled, revision: state.committed.revision + 1 } : settled;
      return {
        ...state,
        nowMin: action.nowMin,
        committed,
        draft: state.draft && { ...state.draft, doc: settle(state.draft.doc, action.nowMin) },
        journal: froze ? journaled(state, committed, 'tick') : state.journal,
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
      const step = state.undo[state.undo.length - 1];
      if (!step || state.draft) return state;
      // Restored as a NEW revision: history only moves forward, on this device and on the server (ADR-0004).
      const r = replay(step, state.committed, 'undo', state.nowMin);
      const committed = { ...r.doc, revision: state.committed.revision + 1 };
      return {
        ...state, committed, undo: state.undo.slice(0, -1), redo: [...state.redo, { before: step.before, after: state.committed, kind: step.kind, ...(step.own ? { own: step.own } : {}) }],
        notice: { tone: 'done', text: ['Undone. The day is back to how it was before that change.', ...r.notes].join(' '), canUndo: false },
        journal: journaled(state, committed, 'undo'),
      };
    }
    case 'redo': {
      const step = state.redo[state.redo.length - 1];
      if (!step || state.draft) return state;
      const r = replay(step, state.committed, 'redo', state.nowMin);
      const committed = { ...r.doc, revision: state.committed.revision + 1 };
      return {
        ...state, committed, redo: state.redo.slice(0, -1), undo: [...state.undo, { before: step.before, after: committed, kind: step.kind, ...(step.own ? { own: step.own } : {}) }],
        notice: { tone: 'done', text: ['Redone.', ...r.notes].join(' '), canUndo: true },
        journal: journaled(state, committed, 'redo'),
      };
    }
    case 'adopt':
      // An open preview is not silently lost: the notice says it was not kept.
      return commit({ ...state, draft: null }, { ...action.doc, id: state.committed.id }, state.draft ? `${action.text}. The preview you had open (${state.draft.label}) was not kept` : action.text, 'replace');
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
