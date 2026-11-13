# Jelly Timeline: stage 05 polish report

Scope: a visual and state pass on the working planner. No new features. Solver, storage and sync code were not touched. Every change below began as a defect seen in a real screenshot, a QA 04 note or the independent reviewer's report, and each one that can be checked by machine has an e2e test.

## Evidence

- **Capture script:** `scripts/capture-polish.mjs <outdir>`. It builds nothing; run `npm run build` first. It serves `dist/` on 127.0.0.1:4183 and drives headless Chromium with the clock fixed at 08:20 Toronto on 12 Nov 2026. It covers 10 states at 4 sizes:
  - **States:** start, day, preview, collision, selected, captured, empty, dialog-error, storage-blocked and unreadable.
  - **Sizes:** desktop 1440×900, tablet 768×1024, phone 390×844 at device scale 3, and 200% zoom (720×450 CSS px at scale 2).
  - **What it records per shot:** page errors, horizontal overflow and visible controls under 44px.
  - **When it fails:** it exits 1 on any page error or horizontal scroll.
- **Before:** `docs/polish/before/` (40 shots), captured from the stage 04 build (commit 612c032) before any change.
- **After:** `docs/polish/after/` (40 shots), captured from the final build. In both runs, `capture.json` shows zero page errors, zero horizontal overflow and zero visible controls under 44px.
- **Inspection:** I read the before and after images myself; the defect table below lists what I saw. A separate reviewer agent (Sonnet) then read 22 of the 40 after-images and its findings were triaged (see below). It did not open the remaining 18. Neither of us is a human user.

## Defects fixed

| # | Seen in (before) | Defect | Fix | Guard |
|---|---|---|---|---|
| 1 | desktop-1440-day, tablet-768-day, phone-390-day | The "now 08:20" tag sat across the top-right corner of the block that starts at now (open since stage 02) | The tag sits on top of the now line, inside the always-empty past region. Within 20 min of the day's start it stays below the line. The past label is dropped when the past is under 40 min | `polish.spec` "now tag does not cover any block" (fails on old source) |
| 2 | zoom200-1440-preview, phone-390-preview | Hour labels were cut by a selected anchor's spine and ring ("17:0(") | Hour labels draw above blocks, on the colour of their region | same test (hit-test on the 17:00 label) |
| 3 | desktop-1440-preview (QA 04 note) | "break · 10 min" crowded the edges of the blocks on either side | One compact 11px line on a paper pill fitted to the 12.5px band; visually hidden below 8 min (still in the DOM) | `polish.spec` "break label fits" (a geometry guard; it also passed on the old source, so it guards against regressions and does not prove the fix) |
| 4 | phone-390-selected | On a phone, the drawer opened over the block that was just selected | Once the drawer is open, the page scrolls the selected block into the strip above it, leaving room for the now tag. It uses smooth scrolling unless reduced motion is set, and the page gains bottom room while the drawer is open | `polish.spec` "selecting a block on a phone keeps it in view" (fails on old source) |
| 5 | phone-390-collision (stage 03 note) | During a collision on a phone, both anchors hid their times, and the bar did not name the second anchor | The bar now names both sides with times: "Gym 18:40–19:40 overlaps Dinner 19:00–19:45 by 40 min. Fixed points cannot overlap…" on every width. A first try that showed the times inside the half-width blocks clipped them beside the grip (seen in an after draft), so it was reverted | `polish.spec` "collision states both fixed points with their times" (fails on old source) |
| 6 | desktop/phone storage-blocked | The "not saving" warning sat below the start card | It now comes first, and the copy says what is lost and what to do: "…gone when this tab closes… use Export day" | `polish.spec` "warning comes before the start choices" (fails on old source) |
| 7 | desktop/phone dialog-error | Submitting a blank fixed point said "The start is outside this day", which was false | Now says "Choose a start time." / "Choose an end time."; real out-of-day times still get the old message | `polish.spec` "an empty time is asked for" (fails on old source) |
| 8 | QA 04 copy note | A partly successful ICS import used the red "problem" style although events were added | The report uses the information style when anything was added; red is kept for "nothing added" | assertion added to `journey.spec` files test (fails on old source) |
| 9 | stage 02 assumption A2 | The 12px before-lane was unlabelled | "What would change" now says what the dashed lane at the right edge shows | `polish.spec` "preview explains the before-lane" (fails on old source) |
| 10 | reviewer: desktop-1440-selected/empty/captured | Sticky side columns that scroll on their own were cut mid-line with no cue that more follows | A shadow appears at the top or bottom edge while there is more to scroll (CSS `background-attachment: local`; colours are tokens) | visual only (after-shots) |
| 11 | reviewer: desktop-1440-selected, phone-390-selected | The bounds line wrapped mid-value ("target 30 / min") | Each clause stays together | visual only |
| 12 | reviewer: desktop-1440-start/storage-blocked | The start card was 560px beside a 600px ribbon column | Shares the 600px edge | visual only |
| 13 | keyboard decision (stage 02 open item) | Enter keeps a preview on a focused anchor while Space selects it, and nothing said so | Kept as designed. The hint under the masthead now says "Enter keeps it, Esc cancels" | copy |

**Proof that the new tests catch the old defects.** `.overnight/runner-evidence/05-polish-tests-on-prefix-source.log` holds the new and changed tests run against the pre-fix `src/` (stashed). 13 fail and 4 pass. The 4 that pass are the break-label geometry guard and the reduced-motion check, each on two viewports; both are regression guards, not proof of a fix.

**Changed assertion (wording only).** One journey assertion moved from "These two fixed points overlap" to "Fixed points cannot overlap" with the new bar copy. It is the same strength: an exact phrase in the same element. The new test adds a stricter check that both anchors and their times appear.

## States and accessibility checked

- **States:**
  - Loading skeleton: unchanged; not captured, because it lasts only a frame on this host.
  - Captured: empty day, no day (template chooser), unreadable day, storage blocked, form validation, preview, collision (cannot keep), quick capture into Unscheduled.
  - Sync configured with the API down: covered by `sync.spec` (unchanged, passing).
  - Disabled controls: dashed outline with ink-faint text (4.62:1).
- **Reduced motion:** a new app-level test checks that every ribbon block has a 0s transition under `prefers-reduced-motion: reduce`. The scroll-to-selection uses an instant jump in that mode.
- **Keyboard:** `scripts/qa-walkthrough.mjs` re-ran against the final build and passed, with no missing focus ring, no horizontal scroll and no page errors. Its screenshots in `docs/qa/` were refreshed.
- **Hit size, overflow and zoom:** no visible control under 44px and no horizontal scroll at any of the 4 sizes, including 200% zoom.

## Not fixed (seen, triaged, left)

- **Phone preview space:** the preview bar plus the drawer handle still take about a quarter of a 390×844 screen, and about a third at 200% zoom. Keep and Cancel cannot shrink below 44px; the text could be shorter. Left for a person to judge.
- **Desktop collision width:** during a collision the two anchors are drawn side by side at half width, so Gym's box is crowded. This is the intended "neither hides the other" layout.
- **Explanation wording:** some solver sentences are repetitive ("Plus 10 min of the 10 min spare in Start of day → Lecture"). They are generated from cause codes; rewording them is copy work on the solver adapter, outside a visual pass.
- **Form fields:** the anchor form lists all its problems at once, and does not mark individual fields as invalid.
- **Quick capture focus:** its focus ring nearly touches the Add button. It is a visible focus indicator, so it was left.
- **Before-lane on the ribbon:** the lane itself still carries no label. Only the ledger sentence explains it.
- **Phone first screen:** the hint names Gym, which is about two screens down on arrival.
- **Spring overlap:** while the spring is in flight, a staggered neighbour can cross an anchor by 1–2px for a few frames. Settled geometry never overlaps (tested).
- **Specimen CSS:** pixel values off the 4px grid remain in the frozen specimen CSS.

## Not verified

- Only headless Chromium on this Linux host, with its fonts (Ubuntu Sans, P052, Ubuntu Sans Mono). Not tested: WebKit, Firefox, real phones, hardware touch, screen readers, forced-colours mode, and 200% zoom in a real browser window (it was emulated with a 720×450 viewport at scale 2).
- No human has used the polished build. The walkthrough and both reviews are agent work.
