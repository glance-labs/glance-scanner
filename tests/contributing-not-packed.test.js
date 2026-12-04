#!/usr/bin/env node
/**
 * CONTRIBUTING.md says it is not in package.json `files` and does not ship in
 * the npm tarball. `files` alone does not prove that: npm adds some root files
 * on its own. So this reads the real pack listing.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 600)}`);
  }
}

ok('CONTRIBUTING.md exists at the repo root', fs.existsSync(path.join(ROOT, 'CONTRIBUTING.md')));

const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
  cwd: ROOT,
  encoding: 'utf-8',
  timeout: 30000,
});
let files = null;
try {
  const text = packed.stdout || '';
  const parsed = JSON.parse(text.slice(text.indexOf('[')));
  files = parsed[0].files.map((f) => f.path);
} catch {}
ok('npm pack --dry-run produced a file list', Array.isArray(files) && files.length > 0, packed.stderr);
ok(
  'npm pack does not include CONTRIBUTING.md',
  Array.isArray(files) && !files.some((f) => /^CONTRIBUTING\.md$/i.test(f)),
  (files || []).filter((f) => !f.includes('/')).join(', '),
);

// Docs, tests and fixtures are for the repo. A fixture holds hostile text on purpose.
const repoOnly = (files || []).filter((f) => /^(docs|tests)\//.test(f) || /(^|\/)fixtures?(\/|$)/i.test(f));
ok(
  'npm pack includes nothing under docs/ or tests/, and no fixture',
  Array.isArray(files) && repoOnly.length === 0,
  repoOnly.join(', '),
);

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\ncontributing-not-packed: all passed');
