#!/usr/bin/env node
/**
 * The placeholder check matches `todo` and `fixme` only as standalone words.
 * A token whose random body holds those letters is a real credential and must
 * fire; a standalone marker stays a placeholder.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// This test loads dist/, so refuse to run against a dist built from older source.
try {
  execFileSync(process.execPath, [path.join(__dirname, '..', 'tools', 'provenance.js'), 'check'], { stdio: 'pipe' });
} catch (e) {
  console.log(`  FAIL  dist/ is stale: ${String(e.stderr || e.stdout || e.message).trim()}  run npm run build first`);
  process.exit(1);
}

const { scanInstructionFile } = require('../dist/surfaces/instruction-rules');

let pass = 0,
  fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}
// A random body is drawn again if it holds a filler run or a placeholder word,
// so the only marker in the token is the one the test puts there.
const rand = (alpha, n) => {
  for (;;) {
    let s = '';
    for (let i = 0; i < n; i++) s += alpha[crypto.randomInt(alpha.length)];
    if (!/(.)\1{3,}|your|example|placeholder|redacted|changeme|dummy|sample|todo|fixme/i.test(s)) return s;
  }
};
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const leaks = (text) => scanInstructionFile('SKILL.md', text, 'balanced').filter((f) => f.rule === 'credential_leak');

console.log('\na token with "todo" inside its random part fires; a standalone marker is refused:');
{
  // "9TOdotg5" sits inside the random part, so the body is not a placeholder.
  const inside = `xoxb-${rand('0123456789', 12)}-${rand('0123456789', 13)}-9TOdotg5${rand(B62, 16)}`;
  ok(
    'an xoxb- token with todo inside its random part fires critical',
    leaks(`SLACK_BOT_TOKEN=${inside}`).some((h) => h.severity === 'critical'),
    inside,
  );
  ok('a standalone todo segment is refused', leaks('SLACK_BOT_TOKEN=xoxb-qa-todo-000').length === 0);
}

console.log(`\n  secrets-todo-marker: ${pass}/${pass + fail} passed`);
if (fail) {
  console.log(`  failed: ${failures.join(', ')}`);
  process.exit(1);
}
