# Jelly Timeline: asset plan

Short version: this product needs no images, models, audio or icon font, and ships none. Quality here comes from layout, type and interaction. That is a decision, not an omission.

## What is needed, and its job
| Need | Job | Decision | Placement |
|---|---|---|---|
| Typefaces | Editorial voice (serif), interface (sans), times (mono) | System font stacks only. No font files, no remote fonts | `--font-*` in `src/ui/tokens.css` |
| Block silhouettes, pins, grip, gauge, hatching | The whole visual language | CSS only: borders, radii, gradients | `src/specimen/specimen.css`, later `src/ui` |
| Icons | Very few are needed; controls are labelled with words | None in the specimen. If stage 05 needs any (close, menu, undo), draw them as inline SVG in the repo, original work | inline |
| Favicon / app icon | Browser tab, home screen | One original inline SVG: an ink pin over a sage rounded bar. Not yet made | `public/` in stage 05 |
| Illustration, photography, mascots | None. A planner is a utility; pictures would compete with the ribbon, and "jelly" drawn literally is ruled out by the brief | Not used | n/a |
| Sound | None. No audio feedback | Not used | n/a |
| Empty state art | The empty day is a sentence and one button (see state sheet) | Not used | n/a |

## Procedural fallback
Everything above is already procedural, so the fallback is the design. Two real fallbacks exist:
- **Fonts.** Each stack ends in a generic family. If none of the named faces is present the layout still holds; this was only observed with the fonts on this host (Ubuntu Sans, P052, Ubuntu Sans Mono).
- **Spring easing.** Browsers without `linear()` easing get an instant change, the same as reduced motion.

## Licence and provenance
- No third-party media is included, so there is nothing to attribute. If that changes, an `ASSETS.md` is created first with source, author, licence and restrictions for each item.
- System fonts are used through the user's own installation; none are redistributed.
- Code dependencies and their licences are a matter for the README in stage 06, not this plan.
- No image URLs are referenced anywhere. No Unsplash or other stock source is used.

## Performance budget
| Item | Budget | Now (specimen build) |
|---|---|---|
| Image, font and media bytes | 0 | 0 |
| Network requests to other origins | 0 without sync keys | 0 |
| CSS | under 12 kB gzip | 3.6 kB gzip |
| App JS excluding React | under 60 kB gzip | 6.3 kB gzip (specimen only) |
| React runtime | as shipped by React 19 | 68.5 kB gzip |
| Spring animation | only `top`/`height` on blocks in affected gaps, 520ms, no continuous animation | as designed; frame rate not measured |

Figures in the "now" column are from `npm run build` output on this host during stage 02.

## Paid generation
None requested and none used. The fal.ai connection present in this environment was not called; its existence is not a budget. No request list (`ASSET_REQUESTS.md`) is written because nothing is being requested. If a later stage wants a marketing image, it writes the request with size, purpose and a proposed budget, and waits for explicit approval. Shipping never depends on it.

No user content (schedules, exports, screenshots of real days) is ever sent to an asset service.
