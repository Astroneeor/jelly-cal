# Jelly Timeline: experience story

Written before polish, as the design contract asks. Everything under "rationale" is a design argument, not a research finding. No user study has been run. Assumptions are labelled and each has a task scenario that could prove it wrong.

## Audience and job
Someone whose day has a few immovable commitments and a pile of work that could go in several places: a student with lectures and a gym slot, a freelancer with two calls and a deadline. Their job is not "manage tasks". It is: **when one fixed thing shifts, find out quickly what the rest of the day now looks like, and agree to it or not.**

They are not asking software to decide their day. The engine is deterministic so that the same day always yields the same plan and every placement has a reason they can read.

## Arrival context
They arrive with the day already in their head, often because something just changed (the gym class moved, a meeting ran over). They are mildly stressed and want an answer, not a setup process. On a phone they are probably standing.

## First-use journey
1. **Orientation.** The first screen is a day, not a form. A first-time visitor sees a sample day (the study/gym fixture), marked as a sample, with one line: "Four fixed things. Everything else stretches to fit between them." The ribbon itself teaches the model: hard-cornered pinned blocks, soft filled blocks, a dashed empty one. There is no tour and nothing to dismiss.
2. **Meaningful first action.** One hint: drag Gym, or focus it and press ↑. This is the product's whole idea in one gesture and costs nothing, because it is a preview.
3. **Trustworthy feedback.** The neighbours respond; each changed block states its change (−20 min, +30 min); the ledger gives the reason in a sentence; the bar says nothing is saved yet. Keep or Cancel.
4. **Deeper capability.** Selecting any block explains its placement. From there: assign a task to a gap, change its bounds, switch mode, see what sits in Unscheduled and why.
5. **Their own day.** "Start my day" replaces the sample with an empty day and asks for one thing: the first fixed point. Templates (study day, work day, blank) are offered, never required. No account is requested. The sample can be brought back from the menu at any time.
6. **Graceful exit and return.** There is nothing to save or sign out of; the day is on the device. Returning later, the past part of the day is shaded and kept as it happened, the now line has moved, and the remaining work has been re-fitted around what is left. Export is one action away.

Time to first useful result, as designed: one action (drag or one key) on the sample; for their own day, one anchor and one task. To be measured in stage 04, not assumed.

## Behaviour rationale
| Interaction | Why it exists | Principle applied here | Status |
|---|---|---|---|
| Preview before commit on anchor moves | A reflow touches many blocks at once; doing it unasked makes people stop trusting the plan | User control, reversible actions | Built in specimen. Assumption A1: people read the preview rather than keeping it by reflex |
| Delta chips on the changed blocks | The change should be read where it happens, not looked up in a list | Feedback at the point of attention | Built in specimen |
| Before-lane | Lets someone compare old and new extents without holding the old layout in memory | Recognition over recall | Built in specimen. Assumption A2: a 12px lane is noticed and understood without a label |
| "Why it sits here" for every block | A deterministic engine is only reassuring if its rules are visible | System status, explainability | Built in specimen with fixture sentences |
| Stretch gauge and bounds text on flexible blocks of an hour or more; bounds for any task in the ledger | The bounds are the user's own instructions; showing them makes "why did this shrink" answerable at a glance | Visibility of the model | Built in specimen. Assumption A3: the gauge is read correctly without explanation |
| Shape encodes rigidity; kind also written as a word | People should predict what will move before touching anything; words back up shape for anyone who does not read the shape | Consistent mapping, not colour alone | Built in specimen. Assumption A4 |
| Quick capture goes to Unscheduled and moves nothing | Capturing a thought must be instant and must not disturb the plan being looked at | Low-cost entry, no surprise | Built in specimen (list only) |
| Unscheduled list states the reason | "It did not fit" without a cause reads as the software losing the task | Honest system status | Built in specimen for one task |
| Three modes with plain names | The mode changes what happens to spare time, which is the main thing users will disagree with the engine about | Manageable choice count | Names drawn; only one mode wired. Assumption A5: "Share it out / Keep targets / Overflow list" are understood |
| Bottom drawer on phones | The day should stay visible while reading about it; decisions sit under the thumb | Responsive composition | Built in specimen |
| Collision shows both anchors and names the overlap | The alternative, hiding or auto-moving one, is the "disappearing task" failure the spec forbids | Error prevention, no data loss | Drawn as a static swatch only |

What is deliberately absent: streaks, scores, completion percentages, productivity statistics, nudging notifications, celebratory animation. Success is that the person stops looking at the planner and does the next block.

## Signature interaction
**The squeeze preview.** Move an anchor and the soft blocks in the gaps on either side compress or stretch with one damped spring, the motion starting nearest the anchor and travelling outward, so the cause of each change is visible. Each changed block wears its delta; the before-lane keeps the old extents in view; the bar holds the decision.
- The motion communicates state (what is elastic, what caused what). It is not decoration and does not loop.
- It never happens without the user's action, and never on load.

### Reduced-motion and low-power alternative
With `prefers-reduced-motion: reduce`, blocks take their new geometry immediately. The delta chips, before-lane, ledger sentences and bar are identical, so nothing is lost. Comprehension never requires motion. Tested in `tests/e2e/specimen.spec.ts`; captured in `docs/specimen/desktop-1440-preview-reduced-motion.png`. There is no separate low-power mode because nothing animates at rest.

## Evidence and assumptions
**Evidence (things actually observed on this host):**
- The specimen builds, renders and behaves as described in headless Chromium: 7 behaviour tests run at both 1440x900 and 390x844, plus one layout-and-preview test each at 768x1024 and 720x450 (200% zoom of a 1440x900 window).
- Screenshots at 1440x900, 390x844, 768x1024 and 200% zoom were captured and inspected; defects found and fixed are listed in DESIGN-DECISIONS.md.
- Contrast ratios are measured from the tokens.
- Keyboard path for preview, keep, cancel and undo works; controls are at least 44px; no horizontal overflow at any captured size.
- The fixture schedules satisfy the acceptance invariants and follow the ADR-0001 sharing rule (checked by test for the Lunch → Gym gap; the rest is hand arithmetic recorded in the fixture file).
- An independent reviewer agent read the work; what it found and what was done is in DESIGN-DECISIONS.md.

**Assumptions (not evidence):**
- A1 to A5 in the table above.
- That the sample-day-first arrival is quicker to value than an empty state. Only the sample day exists so far; the hand-off to "my day" is not built.
- That explanations written by the solver's `cause` codes will read as naturally as the hand-written fixture sentences.
- That touch dragging on a real phone feels right. Only synthetic pointer events were run.
- That the spring holds frame rate on low-end hardware.
- Everything about screen readers.

No citation is offered for any of this, because none was consulted. The principles named are ordinary usability heuristics applied by judgment.

## Task scenarios
To be run in stage 04 as scripted walkthroughs (and by a person in the morning, if one is willing). An agent walkthrough is a check that the path exists, not user research.

| Id | Task given, with no other instruction | Pass if | Tests assumption |
|---|---|---|---|
| T1 | "Your gym class moved to 4:30. What happens to your essay time?" | Answers "20 minutes less" from the screen, in under 3 actions, without keeping the change by accident | A1 |
| T2 | During a preview: "Where was Reading before?" | Points to the before-lane or the old time in the ledger | A2 |
| T3 | "What is the least time Reading could get today?" | Answers "30 minutes" from the block (desktop) or from the ledger after selecting it (phone) | A3 |
| T4 | Before touching anything: "Which of these can move?" | Names the soft blocks, not the anchors | A4 |
| T5 | "You would rather keep spare time free than stretch your work. Change that." | Chooses "Keep targets" first try | A5 |
| T6 | Keyboard only: preview the gym move, keep it, undo it | Completes with no pointer | keyboard path |
| T7 | Phone, one hand: same as T1 | Completes; Keep and Cancel reachable without regrip | mobile composition |
| T8 | "Is anything not going to get done today? Why?" | Finds Lab report outline and reads its reason | unscheduled clarity |
