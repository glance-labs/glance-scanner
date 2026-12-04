#!/usr/bin/env node
// The experimental scanner-ai-analyze skill's
// files. No model runs here: the skill and its categories are checked against the
// category list the SARIF rules publish, and its corpus report against analyze.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const CORPUS = fs.realpathSync(path.join(__dirname, 'fixtures', 'agent-specific'));
const FIXTURE = path.join(__dirname, 'fixtures', 'ai-analyze', 'agent-specific.report.json');
const SKILL = path.join(ROOT, 'skills', 'scanner-ai-analyze');
const { AI_ANALYZE_CATEGORIES } = require(path.join(ROOT, 'dist', 'ai-analyze-categories'));
const SEMGREP_STUB = path.join(__dirname, 'helpers', 'semgrep-stub');
const CATEGORY_IDS = AI_ANALYZE_CATEGORIES.map((c) => c.id);

let failures = 0;
function ok(label, cond, detail) {
  if (cond) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}
const fixture = () => ({ ...JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), dir: CORPUS });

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

console.log('\nSCANNER-AI-ANALYZE  5. analyze and the corpus report share category ids where they overlap');
{
  // Triage merges one flaw only if both engines give it the same category id. The stubbed
  // rule ids test the category mapping, not what semgrep finds here; 5b runs a real rule.
  const stubbed = [
    ['javascript.lang.security.audit.path-traversal.path-join-resolve-traversal', 3, 30],
    ['python.lang.security.deserialization.pickle.avoid-pickle', 7, 38],
    ['javascript.express.security.audit.express-ssrf.express-ssrf', 8, 31],
  ];
  const r = spawnSync(process.execPath, [CLI, 'analyze', '--path', CORPUS, '--offline', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${SEMGREP_STUB}${path.delimiter}${process.env.PATH}`,
      STUB_SEMGREP_RESULTS: JSON.stringify(stubbed.map(([check_id, n, line]) => ({ check_id, file: n - 1, line }))),
    },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  ok('analyze --json ran on the corpus', report && report.findings.length === stubbed.length, r.stderr);
  const ai = fixture().findings;
  for (const f of report ? report.findings : []) {
    const file = path.basename(f.file);
    ok(
      `analyze ${f.category} at ${file}:${f.line} shares a category with an ai_analyze finding in that file`,
      ai.some((a) => a.file === file && a.categories.some((c) => f.categories.includes(c))),
      JSON.stringify(f.categories),
    );
  }
}

console.log('\nSCANNER-AI-ANALYZE  5b. the shipped sql rule and the corpus report name the same place');
{
  const which = spawnSync('which', ['semgrep'], { encoding: 'utf8' });
  if (which.status !== 0) {
    console.log('  SKIPPED  semgrep is not installed here. CI runs it.');
  } else {
    const r = spawnSync(process.execPath, [CLI, 'analyze', '--path', '.', '--offline', '--json'], {
      encoding: 'utf8',
      cwd: CORPUS,
    });
    let report = null;
    try {
      report = JSON.parse(r.stdout);
    } catch {}
    const sql = report ? report.findings.filter((f) => f.category === 'sql_injection') : [];
    const ai = fixture().findings.filter((f) => f.category === 'sql_injection');
    ok(
      'the sql_injection finding has the same id in both, so triage merges it on its line',
      sql.length === 1 && ai.length === 1 && sql[0].id === ai[0].id,
      `${JSON.stringify(sql.map((f) => f.id))} ${JSON.stringify(ai.map((f) => f.id))} ${r.stderr}`,
    );
  }
}

if (failures) {
  console.log(`\n${failures} scanner-ai-analyze skill check(s) failed`);
  process.exit(1);
}
console.log('\nall scanner-ai-analyze skill checks passed');
