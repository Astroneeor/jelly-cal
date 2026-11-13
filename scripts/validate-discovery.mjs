#!/usr/bin/env node
// Validates the stage-01 discovery artifacts against the repository and the live host.
// Fails (exit 1) on any mismatch so stale or hand-edited metadata is caught.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); else console.log(`ok  ${msg}`); };
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

for (const f of ['AUDIT.md', 'CAPABILITIES.json', 'FAILURE-MATRIX.md', 'package.json', 'package-lock.json']) {
  check(existsSync(new URL(`../${f}`, import.meta.url)), `${f} exists`);
}

const caps = JSON.parse(read('CAPABILITIES.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

// Structure
for (const k of ['tools', 'auth_present', 'gui', 'unknowns', 'pinned_dependencies', 'runtime']) {
  check(k in caps, `CAPABILITIES has "${k}"`);
}
check(Array.isArray(caps.unknowns) && caps.unknowns.length > 0, 'unknowns is a non-empty list');
check(Object.values(caps.auth_present).every((v) => typeof v === 'boolean'), 'auth_present holds booleans only');
check(Object.values(caps.tools).every((t) => typeof t.available === 'boolean'), 'every tool has a boolean "available"');

// No secret-looking values anywhere in the artifacts
const secretish = /(eyJ[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{20,}|sbp_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
for (const f of ['AUDIT.md', 'CAPABILITIES.json', 'FAILURE-MATRIX.md']) {
  check(!secretish.test(read(f)), `${f} contains no token-shaped strings`);
}

// Recorded facts match the live host
check(process.versions.node === caps.tools.node.version, `node version matches (${process.versions.node})`);
check(process.versions.icu === caps.runtime.icu, `ICU version matches (${process.versions.icu})`);
check((typeof globalThis.Temporal !== 'undefined') === caps.runtime.temporal_api, 'Temporal availability matches');
const npmV = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim().split('\n').pop();
check(npmV === caps.tools.npm.version, `npm version matches (${npmV})`);
for (const [name, present] of Object.entries(caps.auth_present)) {
  check(Boolean(process.env[name]) === present, `auth presence for ${name} matches environment`);
}
check(Boolean(process.env.DISPLAY) === caps.gui.display, 'DISPLAY presence matches');

// Pins: exact versions, identical across package.json, lockfile and CAPABILITIES
const declared = { ...pkg.dependencies, ...pkg.devDependencies };
check(Object.keys(declared).sort().join() === Object.keys(caps.pinned_dependencies).sort().join(),
  'pinned_dependencies lists exactly the declared packages');
for (const [name, version] of Object.entries(declared)) {
  check(/^\d+\.\d+\.\d+$/.test(version), `${name} is pinned exactly (${version})`);
  check(caps.pinned_dependencies[name] === version, `${name} matches CAPABILITIES`);
  check(lock.packages?.[`node_modules/${name}`]?.version === version, `${name} matches lockfile`);
}

// Failure matrix: required columns, unique sequential IDs, valid severity in every row
const matrix = read('FAILURE-MATRIX.md');
const header = matrix.split('\n').find((l) => l.startsWith('| ID'));
check(Boolean(header) && ['Symptom', 'Trigger', 'Detection', 'Recovery', 'Severity'].every((c) => header.includes(c)),
  'failure matrix has symptom/trigger/detection/recovery/severity columns');
const rows = matrix.split('\n').filter((l) => /^\| F-\d+/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
check(rows.length >= 10, `failure matrix has ${rows.length} rows`);
check(new Set(rows.map((r) => r[0])).size === rows.length, 'failure IDs are unique');
check(rows.every((r) => r.length === 6 && r.every((c) => c.length > 0)), 'every failure row has six non-empty cells');
check(rows.every((r) => /blocking|degrading|minor/.test(r[5])), 'every failure row has a severity');

// Audit sections
const audit = read('AUDIT.md');
for (const h of ['## Toolchain chosen and pinned', '## Baseline commands and results', '## Unverified']) {
  check(audit.includes(h), `AUDIT has section "${h}"`);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:`);
  for (const f of failures) console.error(`FAIL ${f}`);
  process.exit(1);
}
console.log('\nDiscovery artifacts are consistent with the repository and host.');
