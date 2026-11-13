# Jelly Timeline: design decisions (stage 02)

Working name only; no brand or domain is claimed. Art direction comes from `.overnight/DESIGN.md`: a soft editorial instrument, not a dashboard. This file records what was decided, what was built as a specimen, what the real screenshots showed, and what is still an assumption.

Specimen: `specimen.html` (source in `src/specimen`, tokens in `src/ui/tokens.css`). Run `npm run dev` and open `http://127.0.0.1:5183/specimen.html`. It draws hand-authored fixture schedules. There is no solver, storage or sync behind it.

## Product metaphor
A day is a strip of paper with a few pins in it. The pins are anchors: lecture, lunch, gym. Between the pins sits soft material that stretches or compresses when a pin moves, within limits each piece declares. Nothing is drawn as slime or as a character. The softness is carried by silhouette and by one restrained spring.

## Central user action
Move a fixed thing and see what that does to everything else, before agreeing to it. Every other screen element supports that: the ribbon shows the day, the ledger explains it, and the bar at the top of the ledger asks for the decision.

## Layout grammar
- **Ribbon** (centre, 600px): the day, top to bottom, drawn to scale at 1.25px per minute. It starts at the top of the page on desktop, and within the first screen at every size captured (about 240px down at 390x844; just under half-way down at 200% zoom, where only 450 CSS px of height remain).
- **Masthead** (left, 272px): date, zone, one sentence, and the two controls that change the whole day (mode, quick capture).
- **Ledger** (right, 304px): words about the ribbon. The pending decision (Keep / Cancel, then Undo), what would change, why a block sits where it does, what is waiting.
- Column widths were measured in desktop-1440-base.png after a fix: masthead x 84 to 356, ribbon 404 to 1004, ledger 1052 to 1356.
- Gutters of 48px between the three columns. No cards, no stat tiles, no charts. The only numbers shown are times and durations attached to the block they describe.
- A 20px **before-lane** at the right edge of the ribbon is empty until a preview, when it shows the old extent of each changed block beside its new one.

## Typography
Three system stacks, no remote fonts (`--font-*` in tokens):
- Serif (Iowan Old Style, Palatino, P052) for the day name and the one-line lede. This is the editorial voice and appears nowhere else.
- Humanist sans (Ubuntu Sans, Seravek, Gill Sans Nova, Calibri) for all interface text.
- Mono for every time and duration, with tabular figures, so times align down the ribbon.
Sizes are rem-based (0.75 to 2.75rem) so browser zoom and user font size apply. Captured renders used Ubuntu Sans, P052 and Ubuntu Sans Mono, the fonts this Linux host has. Other platforms will pick different faces from the stacks; that has not been seen.

## Spacing
4/8-derived scale: 4, 8, 12, 16, 24, 32, 48, 64 (`--space-1` to `--space-8`). The validator rejects a spacing token off the 4px grid. Controls are at least 44px tall (`--hit-min`).

## Colour
Paper `#F4F0E7`, ink `#202825`, coral `#E47B65`, sage `#8CA98B` from the brief, plus derived washes and deep tones. Roles are strict:
- **Ink** is text and anything fixed.
- **Sage** is elastic work. Fill only.
- **Coral** means "live or about to change": the now tag, pending deltas, collisions. It is never decoration, so its appearance is itself information.
- Coral and sage fail contrast against paper (2.52 and 2.26), so they are never text and never the only edge of a shape. Flexible blocks carry a sage-deep edge for that reason. This was a defect found by measurement, then fixed.

Contrast measured from the token file by `node scripts/validate-design.mjs --print-contrast` (WCAG 2 relative luminance). The validator fails if this table goes stale.

| Pair | Ratio | Min | Use |
|---|---|---|---|
| ink on paper | 13.27 | 4.5 | body text |
| ink on paper-raised | 14.34 | 4.5 | anchor blocks, drawer |
| ink on paper-deep | 11.68 | 4.5 | past region |
| ink on sage | 5.87 | 4.5 | flexible block text |
| ink on coral | 5.26 | 4.5 | now tag, delta chips |
| ink-soft on paper | 6.88 | 4.5 | notes, hour labels |
| ink-soft on paper-deep | 6.06 | 4.5 | past label |
| ink-soft on sage-wash | 5.92 | 4.5 | completed block text |
| ink-faint on paper | 4.62 | 4.5 | placeholder, disabled label |
| paper on ink | 13.27 | 4.5 | solid button |
| paper on sage-deep | 6.72 | 4.5 | solid button hover |
| ink on paper | 13.27 | 3 | block outlines, focus ring, now line (non-text) |
| ink-faint on paper | 4.62 | 3 | free-time dashed outline (non-text) |
| sage-deep on paper | 6.72 | 3 | flexible block edge (non-text) |
| ink-faint on paper-deep | 4.06 | 3 | completed block edge in the past region (non-text) |
| coral on paper | 2.52 | n/a | fill only; not allowed as text or as the sole boundary |
| sage on paper | 2.26 | n/a | fill only; not allowed as text or as the sole boundary |

## Motion signature
One spring, used for one thing: when an anchor moves, the blocks in the affected gaps change `top` and `height` with a damped spring (`--ease-jelly`, about 6% overshoot, 520ms), staggered 36ms per step away from the anchor, so the change visibly travels outward from its cause. Hover on a flexible block rounds its corners slightly. Nothing else moves. No idle animation, no parallax, no scroll effects.

## Reduced motion
With `prefers-reduced-motion: reduce` the duration and stagger tokens are 0 and blocks take their new geometry at once. Meaning does not depend on the movement. The same three things carry the change in both modes: coral delta chips on each changed block, the before-lane showing old extents, and the ledger sentences. Verified in `tests/e2e/specimen.spec.ts` (transition duration 0, chip and lane present) and captured in `desktop-1440-preview-reduced-motion.png`. Low-power fallback is the same path; there is no separate heavy mode to switch off.

## Accessibility
Built and tested in the specimen:
- Blocks are real buttons in time order. Focus ring is a 3px ink outline (13.27:1).
- Every drag has a key (↑ on the focused anchor, Enter to keep, Esc to cancel) and a button ("Preview 30 min earlier" in the ledger once the anchor is selected).
- The preview bar is a polite live region that exists before it has content.
- Kind is not carried by colour or corner shape alone: "fixed", "done", "part 1 of 2", "at max" are written on the block, and flexible blocks (the unmarked default) carry a visually hidden "flexible" for assistive technology.
- Reading order is time order, with the now marker placed just before whatever starts at now (tested).
- Escape cancels a preview from anywhere on the page.
- Grip and buttons are at least 44px.
Not tested: screen reader output, voice control, forced-colours mode, real touch hardware. Those are assumptions until stage 04/05.

## Mobile composition
Below 1100px this is a different arrangement, not a narrower one. The page is the day. Date and one sentence sit above it; the ledger becomes a bottom drawer whose closed handle states "1 unscheduled · 2 h 30 free"; mode and quick capture move into the drawer; the preview bar moves into the drawer's top edge so Keep and Cancel sit under the thumb. Selecting a block opens the drawer with its explanation.

## Three decisions specific to this product
1. **Rigidity is drawn as shape.** Anchors have hard 3px corners, an ink outline and a thick ink spine that pins them into the time rail. Flexible blocks are soft, filled and unpinned. Free time is an empty dashed outline. A user can tell what will and will not give way without reading a legend. A generic calendar would colour-code these instead.
2. **Flexible blocks show their own stretch.** Blocks of an hour or more carry a small gauge (minimum, target tick, maximum, current dot) and the words "2 h 40 · can be 1 h to 3 h". Shorter blocks have no room for it and show only an "at max" or "at min" tag when they are at a limit; on phones the gauge needs 90 minutes of height. Every task's bounds are in the ledger when it is selected. The solver's bounds are the product; hiding them would make its behaviour look arbitrary.
3. **Nothing reflows without consent.** Moving an anchor produces a preview, a delta and reasons, and waits. Quick capture puts the item in Unscheduled and moves nothing. A planner that rearranged the day on every keystroke would be faster and less trusted.

## Signature interaction
**The squeeze preview.** Drag Gym by its grip (or press ↑). Past halfway to the next 30 minutes the neighbouring gaps respond: Essay draft compresses, Reading expands, each wearing a coral chip (−20 min, +30 min). The before-lane shows where each was. The bar says "Preview. Gym 17:00 → 16:30. 3 tasks would adjust. Nothing is saved yet." Keep or Cancel. After Keep, the same bar offers Undo.
Reduced-motion version: identical states and information, no spring.
Limit of the specimen: one anchor and one move are wired, snapping between two fixture schedules. While the grip is between the two, Gym is drawn over its neighbour by up to about 19px, because nothing re-solves in between. The built product solves on every step of the drag.

## Specimen critique
Screenshots are real captures of the production build by headless Chromium (`scripts/capture-specimen.mjs`, files in `docs/specimen/`, run facts in `docs/specimen/capture.json`). I inspected each one.

### Defects seen in captures and fixed
| Seen in | Defect | Fix |
|---|---|---|
| phone-390-base.png (first capture) | Masthead, mode list and capture filled the first screen; the ribbon began at 560px of 844 | Controls move into the drawer below 1100px; ribbon now starts at about 240px. A test asserts the ribbon starts in the top 35% of the viewport |
| phone-390-base.png (first capture) | Day name overlapped the date line (negative margin) | Negative margins removed |
| desktop-1440-preview.png (first capture) | The preview bar appeared above the ribbon and pushed the whole day down about 70px under the pointer mid-drag | The bar now lives at the top of the ledger (desktop) or drawer (narrow), outside the ribbon's flow. A test asserts an untouched block does not move when the preview starts |
| desktop-1440-preview.png (second capture) | Old positions drawn as dashed outlines over the blocks cut through titles and the grip; unreadable | Replaced by the before-lane beside the ribbon |
| contrast table | Sage blocks had no edge measurable against paper (2.26) | Sage-deep inset edge (6.72) |
| e2e run | The live region was `visibility: hidden` while empty, so it was absent from the accessibility tree before its first message | It stays in the tree, empty and zero-height |
| desktop-1440-base.png (reviewer) | Masthead content overflowed its 272px column by about 35px and the ribbon was squeezed to 576px, so the stated grid was false | Grid tracks given `minmax(0, 1fr)`; page width corrected; widths re-measured |
| desktop-1440-base.png (reviewer) | Gym, the block the first hint points at, was cut off at the bottom of a 900px window because of an 80px reserved band above the ribbon | Band removed with the bar move; Gym now sits at y 808 to 880 |
| all preview captures (reviewer) | Bar said "3 blocks would change" above a list of four entries | Reworded: Gym moves, 3 tasks adjust |
| all captures (reviewer) | The 15 min break floor was blank paper, indistinguishable from time nobody accounted for | Drawn and labelled "break · 15 min"; the oracle now requires every minute to be accounted for |
| code review | The click that ends a drag selected Gym and opened the phone drawer over the ribbon | Suppressed; tested on both viewports |
| code review | Gauge target tick was ink at 55% opacity on sage (about 2.5:1); gauge divided by zero when min equals max | Tick is solid ink, shorter; division guarded |
| phone-390-drawer.png (reviewer) | Bounds text of an hour-long block was sliced by the block's edge | Gauge row hidden under 90 minutes at phone width; bounds shown in the ledger instead |

### Defects seen and not fixed (for stage 05)
- desktop-1440-preview.png: the before-lane is 12px wide and unlabelled. It reads as a shadow of the old layout once noticed, but it may not be noticed. Assumption to test (scenario T2 in EXPERIENCE-STORY.md).
- desktop-1440-preview.png: scrolled to the end of the day, the sticky ledger is pushed up by the end of its container and the top of the bar leaves the screen (Keep and Cancel remain visible in the capture). The state sheet below the day causes this in the specimen; the app page ends with the ribbon. Recheck in stage 05.
- Mid-drag, between the two fixture states, Gym overlaps its neighbour (see the specimen limit above). Not capturable in a still.
- e2e run: while the spring is in flight, a staggered neighbour can cross the edited anchor by 1 to 2px for a few frames (measured 1.5px between Reading and Gym on undo). Anchors draw above soft blocks so it reads as tucking under the pin, but it is an overlap on screen. Settled geometry never overlaps (tested).
- phone-390-base.png: the hint says "drag Gym", and Gym is about two screens down. The first action is not visible on arrival on a phone.
- phone-390-preview.png: bar plus drawer handle cover about a quarter of the viewport during a preview.
- phone-390-drawer.png: the open drawer can cover the block the user just selected; the ribbon does not scroll it into the visible area.
- All sizes: the "now" tag overlaps the top right corner of the block that starts at now.
- desktop-1440-base.png: a split task shows its gauge and total only on a part that happens to be an hour or longer. There is no deliberate rule for which part carries it.
- desktop-1440-base.png: long anchors (Lecture, 90 min) are mostly empty paper, and the stretch from 10:30 to 17:00 is heavy with sage.
- Keyboard: on the focused anchor during a preview, Enter keeps the change while Space selects the block. Inconsistent with ordinary button behaviour; needs a decision.
- tablet-768-base.png: uses the phone composition with wider margins. Serviceable, not designed for the width.
- desktop-1440-zoom-200.png: at 200% the layout correctly switches to the drawer composition with no horizontal scroll (tested); the fixed drawer handle then takes about a seventh of the viewport height.
- phone-390-full.png: this full-page capture shows the fixed drawer handle stamped mid-page (an artefact of full-page capture, not of the layout), and in the collision swatch the hatched band overlaps the top of the word "Dinner".
- The state sheet (collision, deficit, empty, offline, conflict, storage failure, loading) is static. Those states are drawn, not built.
- Component CSS still has local pixel values off the 4px grid (6, 10, 18px and similar optical offsets). Only colours and the spacing tokens themselves are enforced.

### Independent review
A separate reviewer agent, given the requirements and the files but not my conclusions, read the documents, code, tests and screenshots. Its most serious findings were not visual: the first version of the fixture shared spare time in a way that contradicted ADR-0001 (so the "weight 1 : 2" sentences shown to the user were false), and the invariant oracle could be bypassed by labelling output as frozen and did not check breaks, chunk size, coverage or collision contents. Both were reworked and are now tested. Its visual and accessibility findings are in the two tables above. Findings left open are in the "not fixed" list or under `unverified` in the gate file. The reviewer did not re-review the fixes.

### Not verified
- Human comprehension of any of this. No person other than the author has used it.
- WebKit, Firefox, real phones, touch dragging on hardware, screen readers, forced colours.
- Frame rate of the spring on a low-end phone.

## Stage 05 status of the list above
See `POLISH.md`. Fixed, with before/after captures in `docs/polish/`: the now tag over the block at now, unlabelled before-lane (now explained in the ledger), the phone drawer covering the selected block, the hidden collision times on phones (now stated in the bar), and the Enter/Space question (kept; the hint now says Enter keeps, Esc cancels). Still open and listed there: phone preview footprint, spring overshoot crossing for a few frames, the off-grid specimen CSS, and the first action sitting below the fold on a phone.
