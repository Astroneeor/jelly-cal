/**
 * Readability guard: computes WCAG contrast for the text that sits on events and jelly blocks (title = --ev-ink,
 * time = --ev-ink-2) over every hue's tint, in both themes, straight from src/design/tokens.css. Also checks the
 * chrome text tokens (hour labels use --ink-3) and the accent button/today badge. Fails under 4.5:1 (AA).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AA, contrast, luminance, mix } from '../../src/design/contrast';
import { HUES } from '../../src/design/hues';

const css = readFileSync(fileURLToPath(new URL('../../src/design/tokens.css', import.meta.url)), 'utf8');

function block(selector: string): Map<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`no ${selector} block in tokens.css`);
  const body = css.slice(at, css.indexOf('\n}', at));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{3,6})\s*;/gi)) out.set(m[1]!, m[2]!.toLowerCase());
  return out;
}
const light = block(':root');
const dark = new Map([...light, ...block(":root[data-theme='dark']")]);
const THEMES = { light, dark } as const;
const get = (t: Map<string, string>, k: string): string => { const v = t.get(k); if (!v) throw new Error(`token --${k} missing`); return v; };

describe('contrast helper', () => {
  it('matches known WCAG ratios', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrast('#767676', '#ffffff')).toBeGreaterThanOrEqual(AA);
    expect(contrast('#ffffff', '#767676')).toBeCloseTo(contrast('#767676', '#ffffff'), 10);
  });
  it('mixes like color-mix in srgb and reads 3-digit hex', () => {
    expect(mix('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(mix('#ff0000', '#0000ff', 1)).toBe('#ff0000');
    expect(luminance('#fff')).toBeCloseTo(1, 5);
  });
});

const rows: { theme: string; hue: string; surface: string; text: string; ratio: number }[] = [];
for (const [theme, t] of Object.entries(THEMES)) {
  for (const hue of HUES) {
    for (const surface of ['tint', 'tint-2', 'jelly']) {
      for (const text of ['ev-ink', 'ev-ink-2']) {
        rows.push({ theme, hue, surface, text, ratio: contrast(get(t, text), get(t, `${hue}-${surface}`)) });
      }
    }
  }
}

describe('event and jelly text contrast (AA in every hue, both themes)', () => {
  it.each(rows.map((r) => [`${r.theme} ${r.hue}-${r.surface} / ${r.text}`, r] as const))('%s', (_n, r) => {
    expect(r.ratio, `${r.text} on ${r.hue}-${r.surface} (${r.theme}) is ${r.ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA);
  });
  it('reports the weakest pair', () => {
    const min = rows.reduce((a, b) => (b.ratio < a.ratio ? b : a));
    console.info(`[contrast] ${rows.length} event/jelly pairs, weakest ${min.ratio.toFixed(2)}:1 (${min.text} on ${min.hue}-${min.surface}, ${min.theme})`);
    expect(min.ratio).toBeGreaterThanOrEqual(AA);
  });
  it('the 17% / 22% tints are what the comments say (hue over the surface)', () => {
    const steps: Record<string, [string, string]> = { mint: ['#2db37f', '#86e1bc'], peach: ['#f5774f', '#ffae8e'], pink: ['#ec5a9c', '#ff9cc7'], lav: ['#8c6cf2', '#bca6ff'], sky: ['#3b9bea', '#88c8ff'], butter: ['#e5ae13', '#ffd95e'] };
    for (const hue of HUES) {
      expect(get(light, `${hue}-tint`)).toBe(mix(steps[hue]![0], get(light, 'surface'), 0.17));
      expect(get(dark, `${hue}-tint`)).toBe(mix(steps[hue]![1], get(dark, 'surface'), 0.22));
    }
  });
});

describe('chrome text contrast', () => {
  for (const [theme, t] of Object.entries(THEMES)) {
    it(`${theme}: ink, ink-2 and ink-3 (hour labels) on the surface and the frame`, () => {
      for (const ink of ['ink', 'ink-2', 'ink-3']) {
        for (const bg of ['surface', 'bg', 'raised']) {
          expect(contrast(get(t, ink), get(t, bg)), `${ink} on ${bg}`).toBeGreaterThanOrEqual(AA);
        }
      }
    });
  }
  it('accent buttons and the today badge', () => {
    expect(contrast(get(light, 'accent-ink'), get(light, 'accent-strong'))).toBeGreaterThanOrEqual(AA);
    expect(contrast(get(dark, 'accent-ink'), get(dark, 'accent'))).toBeGreaterThanOrEqual(AA);
  });
  it('banners', () => {
    expect(contrast(get(light, 'warn-ink'), get(light, 'warn-soft'))).toBeGreaterThanOrEqual(AA);
    expect(contrast(get(light, 'ink'), get(light, 'danger-soft'))).toBeGreaterThanOrEqual(AA);
  });
});
