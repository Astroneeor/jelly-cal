// Stage 02 gate check. Verifies the design deliverables against the repo itself:
// token contrast is MEASURED from src/ui/tokens.css, documents must carry their required
// sections, ADRs must be well-formed, and the specimen screenshots must be real PNGs of
// the stated size that the capture run recorded without page errors or horizontal overflow.
// Usage: node scripts/validate-design.mjs [--print-contrast]
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { specimenSourceHash } from './capture-specimen.mjs';

const failures = [];
const fail = (m) => failures.push(m);
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : (fail(`missing file: ${p}`), ''));

// ---- tokens and contrast -------------------------------------------------
const css = read('src/ui/tokens.css');
const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
const tokens = Object.fromEntries([...root.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [lum(tokens[a]), lum(tokens[b])].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
// [foreground, background, minimum, where it is used]
const PAIRS = [
  ['ink', 'paper', 4.5, 'body text'],
  ['ink', 'paper-raised', 4.5, 'anchor blocks, drawer'],
  ['ink', 'paper-deep', 4.5, 'past region'],
  ['ink', 'sage', 4.5, 'flexible block text'],
  ['ink', 'coral', 4.5, 'now tag, delta chips'],
  ['ink-soft', 'paper', 4.5, 'notes, hour labels'],
  ['ink-soft', 'paper-deep', 4.5, 'past label'],
  ['ink-soft', 'sage-wash', 4.5, 'completed block text'],
  ['ink-faint', 'paper', 4.5, 'placeholder, disabled label'],
  ['paper', 'ink', 4.5, 'solid button'],
  ['paper', 'sage-deep', 4.5, 'solid button hover'],
  ['ink', 'paper', 3, 'block outlines, focus ring, now line (non-text)'],
  ['ink-faint', 'paper', 3, 'free-time dashed outline (non-text)'],
  ['sage-deep', 'paper', 3, 'flexible block edge (non-text)'],
  ['ink-faint', 'paper-deep', 3, 'completed block edge in the past region (non-text)'],
];
const rows = [];
for (const [fg, bg, min, use] of PAIRS) {
  for (const t of [fg, bg]) if (!/^#[0-9a-f]{6}$/i.test(tokens[t] ?? '')) fail(`token --${t} missing or not a 6-digit hex`);
  if (failures.length) continue;
  const c = contrast(fg, bg);
  rows.push(`| ${fg} on ${bg} | ${c.toFixed(2)} | ${min} | ${use} |`);
  if (c < min) fail(`contrast ${fg} on ${bg} = ${c.toFixed(2)} < ${min} (${use})`);
}
// Coral and sage are fills, never text on paper: record that they would fail, so nobody "fixes" it by using them as text.
for (const t of ['coral', 'sage']) {
  const c = contrast(t, 'paper');
  rows.push(`| ${t} on paper | ${c.toFixed(2)} | n/a | fill only; not allowed as text or as the sole boundary |`);
  if (c >= 4.5) fail(`${t} on paper now passes 4.5; update the "fill only" rule in DESIGN-DECISIONS.md`);
}
if (process.argv.includes('--print-contrast')) console.log(['| Pair | Ratio | Min | Use |', '|---|---|---|---|', ...rows].join('\n'));

for (const [k, v] of Object.entries(tokens)) {
  if (k.startsWith('space-') && parseInt(v, 10) % 4 !== 0) fail(`--${k}: ${v} is not on the 4px grid`);
}
if (/@import|url\(|https?:/.test(css)) fail('tokens.css must not reference remote resources');
if ((css.match(/--font-(sans|serif|mono)/g) ?? []).length !== 3) fail('expected exactly three font families');
if (!/prefers-reduced-motion:\s*reduce/.test(css)) fail('tokens.css lacks a reduced-motion block');
const decisions = read('DESIGN-DECISIONS.md');
for (const r of rows) {
  const [, pair, ratio] = r.split('|').map((x) => x.trim());
  if (!decisions.includes(`| ${pair} | ${ratio} |`)) fail(`DESIGN-DECISIONS.md contrast table is stale or missing: ${pair} = ${ratio}`);
}

// ---- documents -----------------------------------------------------------
const REQUIRED = {
  'DESIGN-DECISIONS.md': ['Product metaphor', 'Central user action', 'Layout grammar', 'Typography', 'Spacing', 'Colour', 'Motion signature', 'Reduced motion', 'Accessibility', 'Mobile composition', 'Three decisions specific to this product', 'Specimen critique'],
  'ARCHITECTURE.md': ['Module map', 'Entities', 'Ports and adapters', 'Local and deployed', 'Data safety', 'Test fixtures'],
  'IMPLEMENTATION-PLAN.md': ['Dependency order', 'Bounded scope', 'Test ownership', 'Acceptance mapping'],
  'EXPERIENCE-STORY.md': ['Audience and job', 'First-use journey', 'Behaviour rationale', 'Signature interaction', 'Reduced-motion', 'Evidence and assumptions', 'Task scenarios'],
  'ASSET-PLAN.md': ['Procedural fallback', 'Licence', 'Performance budget', 'Paid generation'],
};
for (const [file, sections] of Object.entries(REQUIRED)) {
  const text = file === 'DESIGN-DECISIONS.md' ? decisions : read(file);
  const headings = [...text.matchAll(/^#{1,4}\s+(.+)$/gm)].map((m) => m[1].toLowerCase());
  for (const s of sections) if (!headings.some((h) => h.includes(s.toLowerCase()))) fail(`${file}: no heading containing "${s}"`);
  if (/\b(TODO|TBD|lorem ipsum)\b/i.test(text)) fail(`${file}: contains placeholder text`);
}

// ---- ADRs ----------------------------------------------------------------
const adrDir = 'docs/adr';
const adrs = existsSync(adrDir) ? readdirSync(adrDir).filter((f) => /^\d{4}-.+\.md$/.test(f)).sort() : [];
if (adrs.length < 6) fail(`expected at least 6 ADRs, found ${adrs.length}`);
adrs.forEach((f, i) => {
  const t = read(`${adrDir}/${f}`);
  if (Number(f.slice(0, 4)) !== i + 1) fail(`${f}: ADR numbers must be consecutive`);
  for (const h of ['## Status', '## Context', '## Decision', '## Consequences']) if (!t.includes(h)) fail(`${f}: missing "${h}"`);
});
const arch = read('ARCHITECTURE.md');
for (const f of adrs) if (!arch.includes(f)) fail(`ARCHITECTURE.md does not link ${f}`);

// ---- plan covers every acceptance case ------------------------------------
const plan = read('IMPLEMENTATION-PLAN.md').toLowerCase();
for (const c of ['no anchors', 'overlapping anchors', 'zero weights', 'all tasks at max', 'impossible minima', 'contiguous', 'split', 'frozen past', 'overnight', 'dst', 'undo', 'reload', 'export/import', 'api outage', 'rls', 'deterministic', 'idempotent']) {
  if (!plan.includes(c)) fail(`IMPLEMENTATION-PLAN.md does not mention acceptance item "${c}"`);
}

// ---- code artefacts the documents rely on ---------------------------------
for (const f of ['src/domain/types.ts', 'src/domain/gaps.ts', 'src/domain/invariants.ts', 'src/adapters/ports.ts', 'src/fixtures/studyGymDay.ts', 'src/specimen/Specimen.tsx', 'src/specimen/specimen.css', 'specimen.html', 'tests/unit/fixture-invariants.test.ts', 'tests/e2e/specimen.spec.ts']) {
  if (!existsSync(f)) fail(`missing file: ${f}`);
}
const specimenCss = read('src/specimen/specimen.css');
if (/#[0-9a-f]{3,8}\b/i.test(specimenCss)) fail('specimen.css hardcodes a colour instead of using a token');
if (/purple|violet|backdrop-filter/i.test(specimenCss + css)) fail('banned generic styling (purple gradient / glass) found');

// ---- screenshots are real -------------------------------------------------
const cap = JSON.parse(read('docs/specimen/capture.json') || '{"shots":[]}');
const need = { 'desktop-1440-base.png': [1440, 900], 'desktop-1440-preview.png': [1440, 900], 'desktop-1440-preview-reduced-motion.png': [1440, 900], 'phone-390-base.png': [390, 844], 'phone-390-preview.png': [390, 844], 'tablet-768-base.png': [768, 1024], 'desktop-1440-zoom-200.png': [1440, 900] };
for (const [file, [w, h]] of Object.entries(need)) {
  const p = `docs/specimen/${file}`;
  if (!existsSync(p)) { fail(`missing screenshot: ${p}`); continue; }
  const b = readFileSync(p);
  if (b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') { fail(`${p} is not a PNG`); continue; }
  const [pw, ph] = [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (pw !== w || ph !== h) fail(`${p} is ${pw}x${ph}, expected ${w}x${h}`);
  if (b.length < 8000) fail(`${p} is suspiciously small (${b.length} bytes)`);
  const rec = cap.shots.find((s) => s.file === file);
  if (!rec) fail(`capture.json has no record for ${file}`);
  else {
    if (rec.errors.length) fail(`${file}: page errors during capture`);
    if (rec.scrollWidth > rec.clientWidth) fail(`${file}: horizontal overflow ${rec.scrollWidth} > ${rec.clientWidth}`);
    if (!decisions.includes(file)) fail(`DESIGN-DECISIONS.md critique does not reference ${file}`);
  }
}
if (cap.sourceHash !== specimenSourceHash()) fail('screenshots are stale: specimen source changed since capture (run npm run build && npm run capture:specimen)');
const rm = cap.shots.find((s) => s.file === 'desktop-1440-preview-reduced-motion.png');
if (rm && !/^0s(, 0s)*$/.test(rm.jellyDuration)) fail(`reduced-motion capture still animates (${rm.jellyDuration})`);

if (failures.length) {
  console.error(`design validation FAILED (${failures.length}):\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`design validation passed: ${PAIRS.length} contrast pairs, ${adrs.length} ADRs, ${Object.keys(REQUIRED).length} documents, ${Object.keys(need).length} screenshots`);
