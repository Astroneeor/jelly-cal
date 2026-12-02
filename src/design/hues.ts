/**
 * Maps any calendar colour (Google sends its own palette) to one of the six Jellytime hues, so every calendar renders
 * in the pastel material while staying recognisably "the green one" or "the blue one".
 */
export const HUES = ['mint', 'sky', 'lav', 'pink', 'peach', 'butter'] as const;
export type Hue = (typeof HUES)[number];

export const HUE_LABEL: Readonly<Record<Hue, string>> = { mint: 'Mint', sky: 'Sky', lav: 'Lavender', pink: 'Bubblegum', peach: 'Peach', butter: 'Butter' };
/** The 500 step of each hue: what we store as a calendar colour override. */
export const HUE_HEX: Readonly<Record<Hue, string>> = { mint: '#2db37f', sky: '#3b9bea', lav: '#8c6cf2', pink: '#ec5a9c', peach: '#f5774f', butter: '#e5ae13' };

/** Centre of each hue on the colour wheel, in degrees. */
const CENTRE: readonly [Hue, number][] = [['peach', 16], ['butter', 46], ['mint', 150], ['sky', 205], ['lav', 262], ['pink', 328]];

export function hexToHsl(hex: string): { h: number; s: number; l: number } | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  let s = m[1]!;
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  const r = parseInt(s.slice(0, 2), 16) / 255;
  const g = parseInt(s.slice(2, 4), 16) / 255;
  const b = parseInt(s.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const sat = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: sat, l };
}

const angle = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export function hueOf(color: string | null | undefined, fallbackKey = ''): Hue {
  if (color) {
    const exact = (Object.entries(HUE_HEX) as [Hue, string][]).find(([, hex]) => hex.toLowerCase() === color.toLowerCase());
    if (exact) return exact[0];
    const hsl = hexToHsl(color);
    if (hsl && hsl.s > 0.12) {
      let best: Hue = 'lav';
      let bd = Infinity;
      for (const [hue, c] of CENTRE) { const d = angle(hsl.h, c); if (d < bd) { bd = d; best = hue; } }
      return best;
    }
  }
  // greys or nothing: a stable pick from the key
  let n = 0;
  for (const ch of fallbackKey) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[n % HUES.length]!;
}

/** Jelly blocks get their own soft two-tone gradients, picked stably from the id. */
export const JELLY_HUES: readonly [Hue, Hue][] = [['lav', 'pink'], ['mint', 'sky'], ['peach', 'pink'], ['sky', 'lav'], ['butter', 'peach'], ['mint', 'butter']];
export function jellyHues(id: string): [Hue, Hue] {
  let n = 2166136261;
  for (const ch of id) { n ^= ch.charCodeAt(0); n = Math.imul(n, 16777619); }
  n ^= n >>> 15;
  n = Math.imul(n, 2246822507);
  n ^= n >>> 13;
  return JELLY_HUES[(n >>> 0) % JELLY_HUES.length]!;
}
