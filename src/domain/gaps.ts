import type { Anchor, Gap, Minutes } from './types';

/**
 * Gaps are the open stretches between anchors. A gap id is built from the anchors on
 * either side, so "after Lunch, before Gym" stays the same gap when Gym moves (ADR-0003).
 * Overlapping or touching anchors produce no gap between them.
 */
export function deriveGaps(lengthMin: Minutes, anchors: readonly Anchor[]): Gap[] {
  const sorted = [...anchors].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin || cmpId(a.id, b.id));
  const gaps: Gap[] = [];
  let cursor = 0;
  let prev: string | null = null;
  for (const a of sorted) {
    if (a.startMin > cursor) {
      gaps.push({ id: gapId(prev, a.id), startMin: cursor, endMin: a.startMin, afterAnchorId: prev, beforeAnchorId: a.id });
    }
    if (a.endMin > cursor) {
      cursor = a.endMin;
      prev = a.id;
    }
  }
  if (cursor < lengthMin) {
    gaps.push({ id: gapId(prev, null), startMin: cursor, endMin: lengthMin, afterAnchorId: prev, beforeAnchorId: null });
  }
  return gaps;
}

export function gapId(afterAnchorId: string | null, beforeAnchorId: string | null): string {
  return `gap:${afterAnchorId ?? 'start'}:${beforeAnchorId ?? 'end'}`;
}

/** Code-unit comparison. Never localeCompare: the order must not depend on the runtime's locale (ADR-0001). */
export function cmpId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
