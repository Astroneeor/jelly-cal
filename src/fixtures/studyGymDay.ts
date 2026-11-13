/**
 * Synthetic study/gym day used by the design specimen and by tests.
 *
 * IMPORTANT: `base` and `gymMoved` are HAND-AUTHORED schedules, not solver output.
 * No solver exists at stage 02. They were worked by hand from the rules in ADR-0001
 * (placement pass in priority order, then spare time shared by weight; the arithmetic is in
 * the comments below) and tests/unit/fixture-invariants.test.ts proves they obey the
 * acceptance invariants and that the Lunch → Gym shares match the weights.
 * All data is invented; it describes no real person.
 */
import type { Allocation, Anchor, FlexTask, Horizon, ScheduleDelta, SolveInput, SolveResult } from '../domain/types';

const horizon: Horizon = {
  date: '2026-11-12',
  zone: 'America/Toronto',
  startInstant: '2026-11-12T12:00:00Z', // 07:00 EST
  endInstant: '2026-11-13T04:00:00Z', // 23:00 EST
  lengthMin: 960,
  nowMin: 80, // 08:20
};

const anchors: readonly Anchor[] = [
  { id: 'a-lecture', title: 'Lecture: organic chemistry', startMin: 120, endMin: 210, source: 'ics' },
  { id: 'a-lunch', title: 'Lunch', startMin: 330, endMin: 375, source: 'template' },
  { id: 'a-gym', title: 'Gym', startMin: 600, endMin: 660, source: 'manual' },
  { id: 'a-dinner', title: 'Dinner', startMin: 720, endMin: 765, source: 'template' },
];

const tasks: readonly FlexTask[] = [
  { id: 't-pages', title: 'Morning pages', targetMin: 45, minMin: 30, maxMin: 45, priority: 1, weight: 1, splittable: false, placement: { kind: 'auto' } },
  { id: 't-review', title: 'Review lecture notes', targetMin: 30, minMin: 20, maxMin: 40, priority: 1, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: ['gap:start:a-lecture'] } },
  { id: 't-pset', title: 'Problem set 4', targetMin: 150, minMin: 90, maxMin: 210, priority: 1, weight: 1, splittable: true, minChunkMin: 30, placement: { kind: 'auto' } },
  { id: 't-essay', title: 'Essay draft', targetMin: 120, minMin: 60, maxMin: 180, priority: 2, weight: 2, splittable: false, placement: { kind: 'gaps', gapIds: ['gap:a-lunch:a-gym'] } },
  { id: 't-reading', title: 'Reading: chapter 4', targetMin: 60, minMin: 30, maxMin: 90, priority: 2, weight: 1, splittable: false, placement: { kind: 'auto' } },
  { id: 't-cards', title: 'Flashcards', targetMin: 30, minMin: 15, maxMin: 45, priority: 3, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: ['gap:a-dinner:end'] } },
  { id: 't-lab', title: 'Lab report outline', targetMin: 90, minMin: 90, maxMin: 120, priority: 4, weight: 1, splittable: false, placement: { kind: 'gaps', gapIds: ['gap:a-lunch:a-gym'] } },
];

const fixed: readonly Allocation[] = [{ id: 'al-pages', taskId: 't-pages', startMin: 15, endMin: 60, state: 'completed' }];

export const input: SolveInput = { horizon, anchors, tasks, fixed, mode: 'proportional', breakFloorMin: 15 };

/*
 * Worked by hand (ADR-0001). Time available starts at now = 80.
 * Placement pass, priority then id:
 *   t-review  p1, assigned start→Lecture (80–120, 40 free): reserves target 30.
 *   t-pset    p1, auto, splittable, target 150: start→Lecture has 10 left (< chunk 30) so skip;
 *             Lecture→Lunch 120; Lunch→Gym 30. Target met.
 *   t-essay   p2, assigned Lunch→Gym: 30 + break 15 + 120 = 165 of 225. Fits at target.
 *   t-reading p2, auto, contiguous, target 60: Lunch→Gym has 225 − 165 − break 15 = 45 (< 60);
 *             Gym→Dinner has 60. Placed there.
 *   t-cards   p3, assigned Dinner→end (195): reserves target 30.
 *   t-lab     p4, assigned Lunch→Gym, needs 90 unbroken: 45 left. Unscheduled.
 * Spare pass (proportional):
 *   start→Lecture: 10 spare → review 40 (its max).
 *   Lunch→Gym: 225 − 165 = 60 spare, weights pset 1 : essay 2 → +20 and +40. pset piece 50, essay 160.
 *   Gym→Dinner: 0 spare. Dinner→end: 165 spare → cards 45 (its max), 150 free.
 * After Gym moves 30 min earlier, Lunch→Gym is 195: 30 spare → +10 and +20 (pset piece 40, essay 140).
 *   Gym→Dinner is 90: 30 spare → reading 90 (its max). Reading still cannot fit in Lunch→Gym.
 */
export const base: SolveResult = {
  status: 'ok',
  allocations: [
    ...fixed,
    { id: 'al-review', taskId: 't-review', startMin: 80, endMin: 120, state: 'planned' },
    { id: 'al-pset-1', taskId: 't-pset', startMin: 210, endMin: 330, state: 'planned' },
    { id: 'al-pset-2', taskId: 't-pset', startMin: 375, endMin: 425, state: 'planned' },
    { id: 'al-essay', taskId: 't-essay', startMin: 440, endMin: 600, state: 'planned' },
    { id: 'al-reading', taskId: 't-reading', startMin: 660, endMin: 720, state: 'planned' },
    { id: 'al-cards', taskId: 't-cards', startMin: 765, endMin: 810, state: 'planned' },
  ],
  free: [
    { startMin: 425, endMin: 440, kind: 'break' },
    { startMin: 810, endMin: 960, kind: 'free' },
  ],
  unscheduled: [{ taskId: 't-lab', reason: 'no-gap-assigned-fits' }],
  deficits: [],
  collisions: [],
  explanations: [
    { subjectId: 't-pages', cause: 'fixed', detail: 'Done, 07:15 to 08:00. Finished blocks are kept exactly as they happened.' },
    { subjectId: 't-review', cause: 'assigned-gap', detail: 'You assigned this to the gap before Lecture. 40 min are left there after now, which is also its maximum.' },
    { subjectId: 't-pset', cause: 'first-fit', detail: 'Splittable and highest priority, so it takes the first open time: all of Lecture → Lunch (2 h), then 30 min after Lunch to reach its 2 h 30 target. Lunch → Gym had 1 h spare; its share at weight 1 of 3 is 20 min.' },
    { subjectId: 't-essay', cause: 'weight-share', detail: 'You assigned this to Lunch → Gym. It gets its 2 h target, plus 40 min of the 1 h spare there (weight 2 of 3).' },
    { subjectId: 't-reading', cause: 'first-fit', detail: 'Needs 1 h unbroken. Gym → Dinner is the first gap with that much room, and it fills it exactly.' },
    { subjectId: 't-cards', cause: 'hit-max', detail: 'You assigned this to the evening. It is at its 45 min maximum, so the 2 h 30 after it stays free.' },
    { subjectId: 't-lab', cause: 'no-room', detail: 'Needs 1 h 30 unbroken in Lunch → Gym. Higher-priority work leaves 45 min there, so it waits here instead of shrinking something else.' },
  ],
};

/** The same day after dragging Gym 30 minutes earlier (17:00 → 16:30). */
const movedAnchors: readonly Anchor[] = anchors.map((a) => (a.id === 'a-gym' ? { ...a, startMin: 570, endMin: 630 } : a));

export const movedInput: SolveInput = { ...input, anchors: movedAnchors };

export const gymMoved: SolveResult = {
  ...base,
  allocations: [
    ...fixed,
    { id: 'al-review', taskId: 't-review', startMin: 80, endMin: 120, state: 'planned' },
    { id: 'al-pset-1', taskId: 't-pset', startMin: 210, endMin: 330, state: 'planned' },
    { id: 'al-pset-2', taskId: 't-pset', startMin: 375, endMin: 415, state: 'planned' },
    { id: 'al-essay', taskId: 't-essay', startMin: 430, endMin: 570, state: 'planned' },
    { id: 'al-reading', taskId: 't-reading', startMin: 630, endMin: 720, state: 'planned' },
    { id: 'al-cards', taskId: 't-cards', startMin: 765, endMin: 810, state: 'planned' },
  ],
  free: [
    { startMin: 415, endMin: 430, kind: 'break' },
    { startMin: 810, endMin: 960, kind: 'free' },
  ],
  explanations: [
    { subjectId: 'a-gym', cause: 'user-edit', detail: 'You moved it from 17:00 to 16:30.' },
    { subjectId: 't-essay', cause: 'weight-share', detail: 'Lunch → Gym now has 30 min spare instead of 1 h. Essay draft’s share (weight 2 of 3) drops from 40 to 20 min. It keeps its 2 h target.' },
    { subjectId: 't-pset', cause: 'weight-share', detail: 'Its share of the spare time in Lunch → Gym (weight 1 of 3) drops from 20 to 10 min. Still 2 h 40 in total, above its 2 h 30 target.' },
    { subjectId: 't-reading', cause: 'hit-max', detail: 'Gym → Dinner grew from 1 h to 1 h 30. Reading is the only task there, takes the extra 30 min and reaches its maximum.' },
  ],
};

export const gymMoveDelta: ScheduleDelta = {
  changed: [
    { subjectId: 'a-gym', kind: 'anchor', startDeltaMin: -30, durationDeltaMin: 0 },
    { subjectId: 't-pset', kind: 'task', startDeltaMin: 0, durationDeltaMin: -10 },
    { subjectId: 't-essay', kind: 'task', startDeltaMin: -10, durationDeltaMin: -20 },
    { subjectId: 't-reading', kind: 'task', startDeltaMin: -30, durationDeltaMin: 30 },
  ],
  newlyUnscheduled: [],
  newlyScheduled: [],
};
