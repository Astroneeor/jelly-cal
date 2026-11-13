# ADR-0008: The ribbon is DOM with CSS-variable geometry and CSS motion

## Status
Accepted (stage 02). Implemented in the specimen (`src/specimen`).

## Context
The main surface must be keyboard navigable, readable at 200% zoom, honour reduced motion, and carry the "jelly" signature without becoming a toy. Canvas or a physics library would make the motion easy and the accessibility hard.

## Decision
- The ribbon is an ordered list. Each block is a real `button` positioned with `top: calc(var(--start) * var(--ppm))` and `height: calc(var(--span) * var(--ppm))`. DOM order is time order.
- Motion is a CSS transition on `top` and `height` with one damped-spring `linear()` easing token and a small stagger by distance from the edited anchor. No animation library.
- `prefers-reduced-motion: reduce` sets the duration tokens to 0. Meaning never depends on movement: the delta chips, the before-lane and the ledger carry the change.
- Tokens live in `src/ui/tokens.css`. Component CSS takes every colour from a token (enforced by `scripts/validate-design.mjs`) and uses spacing, type, radius and motion tokens where one exists. Component dimensions (column widths, gauge size, small optical offsets) are local values and are not enforced.
- Dragging uses pointer events with pointer capture on a 44px grip, `touch-action: none` on the grip only, so the page still scrolls when touching the rest of a block.
- Every drag has a keyboard and a button equivalent.

## Consequences
- Animating `top` and `height` triggers layout. With tens of blocks this is fine; it is measured in stage 05 and, if it drops frames on a phone, the fallback is to animate only the edited gap.
- Browsers without `linear()` easing drop the whole transition declaration, so the change is instant there. That is the same result as reduced motion and loses no information.
- A very long day (36 h) is a very tall page. A zoom control (`--ppm`) is planned, not built.
