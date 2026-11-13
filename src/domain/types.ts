/**
 * Domain entities for the scheduling engine (stage 02 design; see docs/adr).
 * The solver is pure: it sees integer minutes on a normalized horizon and never
 * touches Date, zones or storage. Conversion to instants happens at the edge.
 */

/** Integer minutes measured from the horizon start instant (elapsed, not wall-clock). */
export type Minutes = number;
/** IANA zone name, validated by constructing an Intl.DateTimeFormat (never by list membership). */
export type IanaZone = string;
/** UTC instant, ISO-8601 with a trailing Z. */
export type InstantISO = string;

export interface Horizon {
  /** Calendar date the day is filed under, YYYY-MM-DD in `zone`. */
  readonly date: string;
  readonly zone: IanaZone;
  readonly startInstant: InstantISO;
  readonly endInstant: InstantISO;
  /** Elapsed minutes between the two instants. 1380/1500 for a full 23/25-hour DST day. */
  readonly lengthMin: Minutes;
  /** Moving now boundary; null when the horizon is entirely in the future. */
  readonly nowMin: Minutes | null;
}

export interface Anchor {
  readonly id: string;
  readonly title: string;
  readonly startMin: Minutes;
  readonly endMin: Minutes;
  readonly source: 'manual' | 'ics' | 'template';
}

/** Where a flexible task may go. Explicit gap assignment comes before auto placement (SPEC). */
export type Placement =
  | { readonly kind: 'auto' }
  | { readonly kind: 'gaps'; readonly gapIds: readonly string[] };

export interface FlexTask {
  readonly id: string;
  readonly title: string;
  readonly targetMin: Minutes;
  readonly minMin: Minutes;
  readonly maxMin: Minutes;
  /** Lower number is scheduled first; ties broken by id for determinism. */
  readonly priority: number;
  /** Share of spare time in proportional mode. May be 0. */
  readonly weight: number;
  readonly splittable: boolean;
  /** Smallest useful piece of a splittable task. */
  readonly minChunkMin?: Minutes;
  /** Task ids that must finish before this one starts. */
  readonly after?: readonly string[];
  readonly placement: Placement;
}

export type SolveMode = 'proportional' | 'target' | 'overflow';

export interface Allocation {
  readonly id: string;
  readonly taskId: string;
  readonly startMin: Minutes;
  readonly endMin: Minutes;
  /** frozen and completed blocks are inputs the solver must return byte-identical. */
  readonly state: 'planned' | 'frozen' | 'completed';
}

/** A stretch between fixed things. Identity comes from its bounding anchors, not from clock time. */
export interface Gap {
  readonly id: string;
  readonly startMin: Minutes;
  readonly endMin: Minutes;
  readonly afterAnchorId: string | null;
  readonly beforeAnchorId: string | null;
}

export interface SolveInput {
  readonly horizon: Horizon;
  readonly anchors: readonly Anchor[];
  readonly tasks: readonly FlexTask[];
  /** Frozen and completed allocations carried over from the committed schedule. */
  readonly fixed: readonly Allocation[];
  readonly mode: SolveMode;
  /** Minimum space between two adjacent planned blocks of different tasks. Not applied next to anchors. 0 disables it. */
  readonly breakFloorMin: Minutes;
}

/** Unoccupied time from now on. `break` is a break floor between two flexible blocks; `free` is spare time nobody claimed. */
export interface FreeInterval {
  readonly startMin: Minutes;
  readonly endMin: Minutes;
  readonly kind: 'free' | 'break';
}

export type UnscheduledReason = 'no-gap-assigned-fits' | 'no-contiguous-room' | 'lower-priority-overflow' | 'needs-gap' | 'blocked-by-order';

export interface Unscheduled {
  readonly taskId: string;
  readonly reason: UnscheduledReason;
}

export interface Deficit {
  readonly taskId: string;
  /** minMin minus what was placed; always > 0. */
  readonly shortByMin: Minutes;
}

export interface AnchorCollision {
  readonly anchorIds: readonly [string, string];
  readonly overlapMin: Minutes;
}

/**
 * Why a block is where it is. `cause` is the rule that decided it; `detail` is the sentence the
 * solver's explain step builds from the numbers. The UI prints `detail` and adds nothing.
 */
export interface Explanation {
  readonly subjectId: string;
  readonly cause: 'user-edit' | 'fixed' | 'assigned-gap' | 'first-fit' | 'weight-share' | 'hit-max' | 'hit-min' | 'order' | 'no-room';
  readonly detail: string;
}

export interface SolveResult {
  /** `collision`: anchors overlap; allocations are still returned for the non-colliding part of the day. */
  readonly status: 'ok' | 'collision';
  /** Exactly the `fixed` input allocations, unchanged, plus planned ones. Sorted by startMin. */
  readonly allocations: readonly Allocation[];
  /** With anchors and allocations, tiles the horizon from `nowMin` to the end with no hole. */
  readonly free: readonly FreeInterval[];
  readonly unscheduled: readonly Unscheduled[];
  readonly deficits: readonly Deficit[];
  readonly collisions: readonly AnchorCollision[];
  readonly explanations: readonly Explanation[];
}

export interface BlockDelta {
  readonly subjectId: string;
  readonly kind: 'anchor' | 'task';
  readonly startDeltaMin: Minutes;
  readonly durationDeltaMin: Minutes;
}

/** What a pending edit would change, shown before commit. */
export interface ScheduleDelta {
  readonly changed: readonly BlockDelta[];
  readonly newlyUnscheduled: readonly string[];
  readonly newlyScheduled: readonly string[];
}

/** Persisted aggregate. `revision` increments on every committed change and drives sync conflict checks. */
export interface ScheduleDoc {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly revision: number;
  readonly horizon: Omit<Horizon, 'nowMin'>;
  readonly mode: SolveMode;
  readonly breakFloorMin: Minutes;
  readonly anchors: readonly Anchor[];
  readonly tasks: readonly FlexTask[];
  readonly allocations: readonly Allocation[];
}
