#!/usr/bin/env node
// The triage-findings skill's category index: every considerations file is
// a surfaces category and is reachable from SKILL.md.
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

console.log('\nTRIAGE-FINDINGS  the category index matches categories/');
{
  const text = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  const rows = [
    ...text.matchAll(/^\s*\| `([a-z_]+)` \| \[categories\/([a-z_]+)\.md\]\(categories\/([a-z_]+)\.md\) \|$/gm),
  ];
  const files = fs.readdirSync(path.join(SKILL, 'categories')).map((f) => f.replace(/\.md$/, ''));
  ok(
    'each row names its own file',
    rows.every((m) => m[1] === m[2] && m[2] === m[3]),
    rows.map((m) => m[0].trim()).join('\n        '),
  );
  const indexed = rows.map((m) => m[1]);
  const unknown = files.filter((f) => !CATEGORIES.includes(f));
  ok('every file is named for a surfaces category', unknown.length === 0, unknown.join(' '));
  const unindexed = files.filter((f) => !indexed.includes(f));
  ok('every file has a row', unindexed.length === 0, unindexed.join(' '));
  const missing = indexed.filter((c) => !files.includes(c));
  ok('every row has a file', missing.length === 0, missing.join(' '));
  for (const f of files) {
    const first = fs.readFileSync(path.join(SKILL, 'categories', `${f}.md`), 'utf8').split('\n')[0];
    ok(`${f}: titled with its category`, first === `# ${f}`, first);
  }
}

if (failures) {
  console.log(`\n${failures} triage-findings skill check(s) failed`);
  process.exit(1);
}
console.log('\nall triage-findings skill checks passed');
