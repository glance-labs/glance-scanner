#!/usr/bin/env node
// The triage-findings skill's guide index: every surfaces category reaches its
// guides, so a new category cannot ship without a triage path.
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const SKILL = path.join(ROOT, 'skills', 'triage-findings');
const { CATEGORIES } = require(path.join(ROOT, 'dist', 'surfaces', 'types'));

let failures = 0;
function ok(label, cond, detail) {
  if (cond) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}

console.log('\nTRIAGE-FINDINGS  the guide index covers every surfaces category');
{
  const text = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  const rows = text.split('\n').filter((l) => /^\s*\| `[a-z_]+`/.test(l));
  const listed = rows.flatMap((r) => [...r.split('|')[1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1]));
  const indexed = new Set(listed);
  ok('the context row exists', /^\s*\| any finding with a `context` \| \[order\]/m.test(text));
  ok('no category sits in two rows', indexed.size === listed.length, listed.join(' '));
  const missing = CATEGORIES.filter((c) => !indexed.has(c));
  ok('every surfaces category has a row', missing.length === 0, missing.join(' '));
  const unknown = [...indexed].filter((c) => !CATEGORIES.includes(c));
  ok('every indexed name is a surfaces category', unknown.length === 0, unknown.join(' '));

  const linked = new Set([...text.matchAll(/\]\((blind-spots\/[a-z_-]+\.md)\)/g)].map((m) => m[1]));
  const absent = [...linked].filter((g) => !fs.existsSync(path.join(SKILL, g)));
  ok('every linked guide exists', absent.length === 0, absent.join(' '));
  const files = fs.readdirSync(path.join(SKILL, 'blind-spots')).map((f) => `blind-spots/${f}`);
  const orphans = files.filter((f) => !linked.has(f));
  ok('every guide is linked from SKILL.md', orphans.length === 0, orphans.join(' '));
}

if (failures) {
  console.log(`\n${failures} triage-findings skill check(s) failed`);
  process.exit(1);
}
console.log('\nall triage-findings skill checks passed');
