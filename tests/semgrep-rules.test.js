#!/usr/bin/env node
/**
 * Our own semgrep rule against an annotated target, through `semgrep --test`.
 * A `ruleid:` line must fire and an `ok:` line must stay silent, so a rule
 * change that drops a true positive or flags the parameterised form fails.
 * The target lives under tests/fixtures/semgrep/, never rules/, which ships.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'rules', 'js-sql-concat.yaml');
const TARGET = path.join(ROOT, 'tests', 'fixtures', 'semgrep', 'js-sql-concat.js');
const ID = 'glance-js-sql-injection';

if (spawnSync('which', ['semgrep']).status !== 0) {
  // CI installs semgrep, so a missing one there is a broken setup, not a reason to pass.
  if (process.env.CI) {
    console.log('  FAIL  semgrep is not installed, and CI is set: CI must install it.');
    process.exit(1);
  }
  console.log('SKIPPED: semgrep is not installed here. CI runs it.');
  process.exit(0);
}

// A directory target trips an IndexError in semgrep's config/target pairing, so the target is the file.
const r = spawnSync('semgrep', ['--test', '--json', '--metrics=off', '--config', CONFIG, TARGET], {
  encoding: 'utf8',
  env: { ...process.env, SEMGREP_ENABLE_VERSION_CHECK: '0' },
});
let check = null;
try {
  check = JSON.parse(r.stdout).results[CONFIG].checks[ID];
} catch {}
// Zero annotated lines would pass vacuously, so the target must name the rule.
const annotated = check?.matches?.[TARGET]?.expected_lines || [];
const pass = r.status === 0 && check?.passed === true && annotated.length > 0;
console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${ID} matches the ruleid/ok annotations in ${path.relative(ROOT, TARGET)}`);
if (!pass) {
  console.log(`        exit ${r.status}\n${String(r.stdout).slice(0, 1500)}\n${String(r.stderr).slice(-600)}`);
  process.exit(1);
}
