#!/usr/bin/env node
// The experimental scanner-ai-analyze skill's
// files. No model runs here: the skill and its categories are checked against the
// category list the SARIF rules publish.
const path = require('node:path');
const fs = require('node:fs');

const ROOT = path.join(__dirname, '..');
const SKILL = path.join(ROOT, 'skills', 'scanner-ai-analyze');
const { AI_ANALYZE_CATEGORIES } = require(path.join(ROOT, 'dist', 'ai-analyze-categories'));
const CATEGORY_IDS = AI_ANALYZE_CATEGORIES.map((c) => c.id);

let failures = 0;
function ok(label, cond, detail) {
  if (cond) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}

console.log('\nSCANNER-AI-ANALYZE  4. the skill describes the categories SARIF publishes');
{
  const index = fs.readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  const tableOrder = [...index.matchAll(/^\| `([a-z_]+)` \| \[categories\//gm)].map((m) => m[1]);
  ok(
    "the skill's tables list the categories in the order the check breaks ties by",
    JSON.stringify(tableOrder) === JSON.stringify(CATEGORY_IDS),
    tableOrder.join(' '),
  );
  ok('SKILL.md says it is experimental', /\*\*Experimental, not production\.\*\*/.test(index));
  ok('SKILL.md tells the agent to run ai-analyze-check', index.includes('glance-scanner ai-analyze-check --report'));
  ok(
    'the files in categories/ are exactly the category ids',
    JSON.stringify(fs.readdirSync(path.join(SKILL, 'categories')).sort()) ===
      JSON.stringify(CATEGORY_IDS.map((id) => `${id}.md`).sort()),
  );
  for (const c of AI_ANALYZE_CATEGORIES) {
    const text = fs.readFileSync(path.join(SKILL, 'categories', `${c.id}.md`), 'utf8');
    const lines = text.split('\n');
    const examples = (text.split('## Examples')[1] || '').match(/^```[a-z]+$/gm) || [];
    ok(
      `${c.id}: indexed, titled, described as SARIF says, linked, 2-3 examples`,
      index.includes(`(categories/${c.id}.md)`) &&
        lines[0] === `# ${c.id}` &&
        lines[2] === c.description &&
        /^Defined by: .*\]\(https:\/\//.test(lines[4]) &&
        examples.length >= 2 &&
        examples.length <= 3,
    );
  }
}

if (failures) {
  console.log(`\n${failures} scanner-ai-analyze skill check(s) failed`);
  process.exit(1);
}
console.log('\nall scanner-ai-analyze skill checks passed');
