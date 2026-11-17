# Jelly Calendar design system

Dark first. Graphite, layered, neutral (no blue tint), hairline borders, one restrained accent.
Tokens live in `src/cal/theme.css`; light theme overrides the same names under `[data-theme="light"]`.

- Surfaces (dark): `--bg-0 #0f0f10` app ground, `--bg-1 #141415` panels and grid, `--bg-2 #1a1a1c` raised (popovers, inputs), `--bg-3 #212124` hover/active.
- Lines: `--line rgba(255,255,255,.07)` hairlines, `--line-strong .12`. Borders are always 1px.
- Text: `--text #ececee`, `--text-2 #a2a2a8`, `--text-3 #6c6c72`.
- Accent: `--accent #8b93ff` (soft periwinkle, used for focus, selection, primary button, today marker). Danger/now line `#ff6159`.
- Jelly: `--jelly #5ee0b5` mint. It is the only other hue in the chrome and marks flexible, stretchable time.
- Calendar colours: eight muted tones, drawn as tinted fill (22% over the surface) plus a 3px solid left edge.
- Type: system sans stack, 13px base, 12px secondary, 11px micro (labels, hour ticks), 15/17px titles, tabular figures for times. No remote fonts (CSP).
- Spacing: 4px grid (4, 8, 12, 16, 24). Radii: 6px controls, 8px events/cards, 12px popovers, 999px pills. Jelly blocks use 12px.
- Motion: 120ms ease-out for hover/press, 180ms for popovers and sidebar, 520ms damped spring (`--ease-jelly`) only for jelly blocks changing size. `prefers-reduced-motion` zeroes all durations.
- Grid: 52px per hour (integer so hairlines stay crisp), 15 minute snap, 56px time gutter.
- Keyboard: t today, d/w/m/a views, arrows or j/k previous/next, c new event, g jelly layer, [ sidebar, ? help, Esc close, Delete delete selected, Ctrl/Cmd+Z undo.
