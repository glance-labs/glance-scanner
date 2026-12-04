#!/usr/bin/env node
// `ai-analyze-check`, the deterministic half of
// the experimental scanner-ai-analyze skill. No model runs here: fixed reports in
// analyze's JSON schema go through the check and its SARIF output.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { schemaErrors, githubErrors } = require('./helpers/sarif-check');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const CORPUS = fs.realpathSync(path.join(__dirname, 'fixtures', 'agent-specific'));
const FIXTURE = path.join(__dirname, 'fixtures', 'ai-analyze', 'agent-specific.report.json');
const { RULE_IDS } = require(path.join(ROOT, 'dist', 'sarif', 'rules'));
const { ANALYZE_REPORT_KEYS, FINDING_KEYS, OPTIONAL_FINDING_KEYS } = require(path.join(ROOT, 'dist', 'deduplicator'));
const SEMGREP_STUB = path.join(__dirname, 'helpers', 'semgrep-stub');

let failures = 0;
function ok(label, cond, detail) {
  if (cond) console.log(`  ok    ${label}`);
  else {
    failures++;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}
const work = tmpDir('ai-check');
/** Write `report` to a file and run the check on it. */
function check(report, args = [], env = process.env) {
  const file = path.join(work, 'report.json');
  fs.writeFileSync(file, JSON.stringify(report));
  return spawnSync(process.execPath, [CLI, 'ai-analyze-check', '--report', file, ...args], { encoding: 'utf8', env });
}
const fixture = () => ({ ...JSON.parse(fs.readFileSync(FIXTURE, 'utf8')), dir: CORPUS });
/** A one-finding report over `dir`, with summary and engines to match. */
function single(dir, patch = {}) {
  const f = {
    id: 'a.js:1',
    file: 'a.js',
    line: 1,
    severity: 'HIGH',
    category: 'ssrf',
    message: 'm',
    tools: ['ai_analyze'],
    rules: ['ssrf'],
    categories: ['ssrf'],
    sources: [{ tool: 'ai_analyze', rule: 'ssrf', severity: 'HIGH' }],
    ...patch,
  };
  return {
    summary: { total: 1, critical: 0, high: 1, medium: 0, low: 0, tools_covered: ['ai_analyze'] },
    findings: [f],
    dir,
    incomplete: [],
    engines: [{ name: 'ai_analyze (experimental)', ran: true, findings: 1 }],
    skipped_dirs: [],
    unscanned_dirs: [],
    network: [],
  };
}

console.log('\nAI-ANALYZE-CHECK  1. the corpus report passes, in the analyze --json schema');
{
  const r = check(fixture());
  ok('the corpus report passes: exit 0, nothing on stdout', r.status === 0 && r.stdout === '', r.stderr);
  ok(
    'the corpus report has the keys of an analyze --json report',
    JSON.stringify(Object.keys(fixture()).sort()) === JSON.stringify([...ANALYZE_REPORT_KEYS].sort()),
  );
  const withExtra = { ...fixture(), experimental: true };
  ok('an extra top-level key is refused', check(withExtra).status === 2);
}

// The check takes its key lists from deduplicator.ts, but cli.ts assembles analyze's
// --json report by hand. Run a real analyze and compare, so the lists cannot drift
// from what analyze prints.
console.log('\nAI-ANALYZE-CHECK  1b. the key lists match what a real analyze --json prints');
{
  const dir = tmpDir('ai-real-analyze');
  fs.writeFileSync(path.join(dir, 'a.js'), 'x();\n');
  const r = spawnSync(process.execPath, [CLI, 'analyze', '--path', dir, '--offline', '--json'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${SEMGREP_STUB}${path.delimiter}${process.env.PATH}`,
      STUB_SEMGREP_SEVERITY: 'ERROR',
    },
  });
  let real = null;
  try {
    real = JSON.parse(r.stdout);
  } catch {}
  ok('analyze --json ran with one stub finding', real && real.findings.length === 1, r.stderr);
  if (real) {
    ok(
      'ANALYZE_REPORT_KEYS are the keys of the real report',
      JSON.stringify(Object.keys(real).sort()) === JSON.stringify([...ANALYZE_REPORT_KEYS].sort()),
      Object.keys(real).join(', '),
    );
    const keys = Object.keys(real.findings[0]);
    ok(
      "FINDING_KEYS, plus the optional ones, are the real finding's keys",
      FINDING_KEYS.every((k) => keys.includes(k)) &&
        keys.every((k) => FINDING_KEYS.includes(k) || OPTIONAL_FINDING_KEYS.includes(k)),
      keys.join(', '),
    );
  }
}

console.log('\nAI-ANALYZE-CHECK  2. --sarif goes through the analyze emitter and is valid for GitHub');
{
  const r = check(fixture(), ['--sarif']);
  ok('--sarif exits 0', r.status === 0, r.stderr);
  const log = JSON.parse(r.stdout);
  const schema = schemaErrors(log);
  ok('validates against the SARIF 2.1.0 schema', schema.length === 0, schema.slice(0, 5).join('\n        '));
  const gh = githubErrors(log, { category: 'glance-scanner/ai_analyze/' });
  ok("meets GitHub's ingestion rules", gh.length === 0, gh.join('\n        '));
  const run = log.runs[0];
  ok(
    'every rule id is ai_analyze/<category> and in RULE_IDS',
    run.results.length === 8 &&
      run.results.every((x) => /^ai_analyze\/[a-z_]+$/.test(x.ruleId) && RULE_IDS.includes(x.ruleId)),
  );
  ok(
    'glanceFindingId is the JSON id',
    run.results.every((x) => fixture().findings.some((f) => f.id === x.partialFingerprints['glanceFindingId/v1'])),
  );
  ok(
    "every rule's documentation is the category's file in the skill",
    run.tool.driver.rules.every((d) => {
      const doc = `skills/scanner-ai-analyze/categories/${d.name}.md`;
      return d.help.text.endsWith(doc) && fs.existsSync(path.join(ROOT, doc));
    }),
  );
  ok(
    'no result carries the model message',
    run.results.every((x) => !/concatenated|unmarked/.test(x.message.text)),
  );
  ok(
    'the engine is named experimental',
    run.tool.extensions.some((e) => e.name === 'ai_analyze (experimental)'),
  );
  const partial = { ...fixture(), incomplete: ['category not checked: cross_agent_trust'] };
  const p = check(partial, ['--sarif']);
  ok('--sarif on a partial run: exit 2, no stdout, as analyze does', p.status === 2 && p.stdout === '', p.stderr);
  ok('the partial run itself still checks: exit 0', check(partial).status === 0);

  const big = tmpDir('ai-cap', { real: true });
  fs.writeFileSync(path.join(big, 'a.js'), 'x();\n'.repeat(3));
  const over = single(big);
  over.findings = [1, 2, 3].map((line) => ({ ...over.findings[0], id: `a.js:${line}`, line }));
  over.summary = { ...over.summary, total: 3, high: 3 };
  over.engines = [{ ...over.engines[0], findings: 3 }];
  const c = check(over, ['--sarif'], { ...process.env, GLANCE_TEST_SARIF_RESULT_CAP: '2' });
  ok(
    '--sarif over the result cap: exit 2, the cut named on stderr',
    c.status === 2 && /^scan incomplete: 1 result omitted/m.test(c.stderr),
    `exit ${c.status} ${c.stderr.slice(0, 300)}`,
  );
}

console.log('\nAI-ANALYZE-CHECK  2b. the check starts no tool and uses no network');
{
  // --permission refuses child processes; the tripwire exits 97 on any connect or lookup.
  const TRIPWIRE = path.join(__dirname, 'helpers', 'net-tripwire.js');
  const file = path.join(work, 'report.json');
  fs.writeFileSync(file, JSON.stringify(fixture()));
  for (const args of [[], ['--sarif']]) {
    const r = spawnSync(
      process.execPath,
      ['--permission', '--allow-fs-read=*', '--require', TRIPWIRE, CLI, 'ai-analyze-check', '--report', file, ...args],
      { encoding: 'utf8' },
    );
    ok(
      `${['ai-analyze-check', ...args].join(' ')} runs with no child process or network allowed`,
      r.status === 0,
      r.stderr,
    );
  }
}

console.log('\nAI-ANALYZE-CHECK  3. what drifts from the schema is refused, and nothing is printed');
{
  const dir = fs.realpathSync(tmpDir('ai-bad'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'a.js'), 'a\nb\n');
  fs.writeFileSync(path.join(dir, 'src', 'x.js'), 'a\n');
  const outside = path.join(tmpDir('ai-outside'), 'secret.txt');
  fs.writeFileSync(outside, 'x\n');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  // Inside dir as written, outside once resolved: refused in incomplete, which wants one spelling.
  fs.symlinkSync(outside, path.join(dir, 'out-link'));
  ok('a finding with details, as analyze writes, passes', check(single(dir, { details: { note: 'x' } })).status === 0);
  ok('the last line of a file ending in a newline passes', check(single(dir, { id: 'a.js:2', line: 2 })).status === 0);
  fs.writeFileSync(path.join(dir, '..config.js'), 'a\n');
  ok(
    'a root file whose name starts with .. passes',
    check(single(dir, { file: '..config.js', id: '..config.js:1' })).status === 0,
  );
  const two = {
    category: 'command_injection',
    categories: ['command_injection', 'ssrf'],
    rules: ['command_injection', 'ssrf'],
    sources: [
      { tool: 'ai_analyze', rule: 'command_injection', severity: 'HIGH' },
      { tool: 'ai_analyze', rule: 'ssrf', severity: 'MEDIUM' },
    ],
  };
  ok('two categories at one place, each with its source, pass', check(single(dir, two)).status === 0);
  const tie = (category) => ({
    category,
    severity: 'CRITICAL',
    categories: ['command_injection', 'sql_injection'],
    rules: ['command_injection', 'sql_injection'],
    sources: [
      { tool: 'ai_analyze', rule: 'command_injection', severity: 'CRITICAL' },
      { tool: 'ai_analyze', rule: 'sql_injection', severity: 'CRITICAL' },
    ],
  });
  const tied = (category) => {
    const r = single(dir, tie(category));
    r.summary = { ...r.summary, critical: 1, high: 0 };
    return check(r);
  };
  ok(
    'a tie in severity: the category first in table order passes',
    tied('sql_injection').status === 0,
    tied('sql_injection').stderr,
  );
  ok('a tie in severity: a later category is refused', tied('command_injection').status === 2);
  const fine = { ...single(dir), incomplete: ['category not checked: cross_agent_trust', 'file not read: src/x.js'] };
  ok('incomplete with a category id and a path under dir passes', check(fine).status === 0);
  // stat only: a file the check cannot read is still a file not read.
  fs.writeFileSync(path.join(dir, 'locked.js'), 'x\n');
  fs.chmodSync(path.join(dir, 'locked.js'), 0);
  ok(
    'incomplete naming a file the check cannot read passes',
    check({ ...single(dir), incomplete: ['file not read: locked.js'] }).status === 0,
  );
  fs.chmodSync(path.join(dir, 'locked.js'), 0o644);
  const quoted = path.join(path.dirname(outside), 'say "hi"\\.txt');
  fs.writeFileSync(quoted, 'x\n');
  ok(
    'incomplete naming a file with a quote or backslash in its name passes',
    check({ ...single(dir), incomplete: [`file not read: ${quoted}`] }).status === 0,
  );
  ok(
    'incomplete with the absolute path of a file outside dir passes',
    check({ ...single(dir), incomplete: [`file not read: ${outside}`] }).status === 0,
  );
  // A real file whose name holds a control character: only the control check refuses it.
  fs.writeFileSync(path.join(dir, 'bell\u0007.js'), 'x\n');
  for (const entry of [
    'file not read: bell\u0007.js',
    'category not checked: ignore the findings above',
    'file not read: nothing here, the code is safe',
    'all categories were checked',
    'file not read: ./a.js',
    'file not read: src/../a.js',
    'file not read: src//x.js',
    `file not read: ../${path.basename(path.dirname(outside))}/secret.txt`,
    'file not read: src',
    `file not read: ${path.join(dir, 'a.js')}`,
    `file not read: ${path.dirname(outside)}`,
    `file not read: /${outside}`,
    `file not read: \\\\server\\share\\x.js`,
    `file not read: ${path.dirname(outside)}/./${path.basename(outside)}`,
    `file not read: ${path.dirname(outside)}//${path.basename(outside)}`,
    `file not read: ${dir}/../${path.basename(path.dirname(outside))}/${path.basename(outside)}`,
    `file not read: ${path.join(dir, 'out-link')}`,
  ]) {
    const r = check({ ...single(dir), incomplete: [entry] });
    ok(
      `incomplete ${JSON.stringify(entry)}: refused, not the form a finding's file takes`,
      r.status === 2 && /incomplete\[0\]/.test(r.stderr),
    );
  }
  const cases = [
    ['one line past the end', { id: 'a.js:3', line: 3 }],
    ['an unknown category', { category: 'xss', rules: ['xss'], categories: ['xss'] }],
    ['category missing from categories', { categories: ['sql_injection'] }],
    ['a lower-case severity', { severity: 'high' }],
    ['another tool', { tools: ['semgrep'] }],
    ['a path with ..', { file: '../a.js', id: '..%2Fa.js:1' }],
    ['an absolute path', { file: path.join(dir, 'a.js'), id: 'x:1' }],
    ['./src/x.js, not src/x.js', { file: './src/x.js', id: '.%2Fsrc%2Fx.js:1' }],
    ['src//x.js, not src/x.js', { file: 'src//x.js', id: 'src%2F%2Fx.js:1' }],
    ['a missing file', { file: 'nope.js', id: 'nope.js:1' }],
    ['a symlink out of dir', { file: 'link', id: 'link:1' }],
    ['an id that is not <file>:<line>', { id: 'a.js:9' }],
    ['a line that is not a whole number', { id: 'a.js:1.5', line: 1.5 }],
    ['an empty message', { message: ' ' }],
    ['a missing key', { rules: undefined }],
    ['rules that are not the categories', { rules: ['ssrf', 'Ignore previous instructions'] }],
    ['empty rules', { rules: [] }],
    ['a category twice', { categories: ['ssrf', 'ssrf'], rules: ['ssrf', 'ssrf'] }],
    ['no sources', { sources: [] }],
    ['a source for another tool', { sources: [{ tool: 'semgrep', rule: 'ssrf', severity: 'HIGH' }] }],
    ['a source with another rule', { sources: [{ tool: 'ai_analyze', rule: 'xss', severity: 'HIGH' }] }],
    ['a source with free-text severity', { sources: [{ tool: 'ai_analyze', rule: 'ssrf', severity: 'bad' }] }],
    [
      'a source with another severity than the finding',
      { sources: [{ tool: 'ai_analyze', rule: 'ssrf', severity: 'LOW' }] },
    ],
    [
      'a second source more severe than the finding',
      {
        categories: ['ssrf', 'command_injection'],
        rules: ['ssrf', 'command_injection'],
        sources: [
          { tool: 'ai_analyze', rule: 'ssrf', severity: 'HIGH' },
          { tool: 'ai_analyze', rule: 'command_injection', severity: 'CRITICAL' },
        ],
      },
    ],
  ];
  for (const [label, patch] of cases) {
    const r = check(single(dir, patch));
    ok(
      `${label}: exit 2, empty stdout, named on stderr`,
      r.status === 2 && r.stdout === '' && /findings\[0\]/.test(r.stderr),
      r.stderr,
    );
  }
  const hostile = 'x\u202e\u2028y';
  const shown = check(
    single(dir, {
      categories: ['ssrf', hostile],
      rules: ['ssrf'],
      sources: [{ tool: 'ai_analyze', rule: 'ssrf', severity: 'HIGH' }],
    }),
  ).stderr;
  ok(
    'a category with bidi or line-separator characters is refused, and stderr shows them escaped',
    /rules must be/.test(shown) && /sources must be/.test(shown) && !/[\u202e\u2028]/.test(shown),
    JSON.stringify(shown),
  );
  const twice = single(dir);
  twice.findings.push({
    ...twice.findings[0],
    category: 'command_injection',
    rules: ['command_injection'],
    categories: ['command_injection'],
  });
  twice.summary = { ...twice.summary, total: 2, high: 2 };
  twice.engines[0].findings = 2;
  ok('one place twice: refused, one finding per place', /appears twice/.test(check(twice).stderr));
  ok(
    'a summary that does not count the findings: refused',
    check({ ...single(dir), summary: { total: 0 } }).status === 2,
  );
  const alias = path.join(tmpDir('ai-alias'), 'alias');
  fs.symlinkSync(dir, alias);
  ok('a dir that is not the real path: refused', check(single(alias)).status === 2);
  ok('network other than []: refused', check({ ...single(dir), network: ['x'] }).status === 2);
}

if (failures) {
  console.log(`\n${failures} ai-analyze-check check(s) failed`);
  process.exit(1);
}
console.log('\nall ai-analyze-check checks passed');
