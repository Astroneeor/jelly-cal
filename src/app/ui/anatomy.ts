/**
 * How much text an event or jelly block can show at a given height. Pure, so the rules are tested without a browser.
 *  - row:   one line. Title, then the start time when the block is wide enough (very short blocks use 11.5 px text).
 *  - flow:  the title wraps over `clamp` lines and the start time follows it inline.
 *  - stack: the title wraps over `clamp` lines, the time range gets its own line, and a location line when there is room.
 */
export interface Anatomy {
  readonly mode: 'row' | 'flow' | 'stack';
  /** Lines the title may use. */
  readonly clamp: number;
  /** Very short block (20 minutes or less): 11.5 px text, tight padding. */
  readonly xs: boolean;
  readonly meta: boolean;
}

/** Line boxes in px: title 13 px / 16 px line, time and meta 12 px / 15 px line; vertical padding of the block. */
export const TITLE_LH = 16;
export const SUB_LH = 15;
export const PAD_Y = 6;

export function anatomy(heightPx: number, minutes: number, hasMeta = false): Anatomy {
  if (minutes <= 20 || heightPx < 24) return { mode: 'row', clamp: 1, xs: true, meta: false };
  const avail = heightPx - PAD_Y;
  // The time gets its own line only once the title can still have two lines above it.
  if (avail < TITLE_LH * 2 + SUB_LH) {
    const clamp = Math.max(1, Math.floor(avail / TITLE_LH));
    return { mode: clamp === 1 ? 'row' : 'flow', clamp, xs: false, meta: false };
  }
  let rest = avail - SUB_LH;
  const meta = hasMeta && rest >= TITLE_LH * 2 + SUB_LH;
  if (meta) rest -= SUB_LH;
  return { mode: 'stack', clamp: Math.max(1, Math.min(4, Math.floor(rest / TITLE_LH))), xs: false, meta };
}
