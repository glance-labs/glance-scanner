// The pure parts of tools/analyze-gate.js: reducing a report, the diff lines and
// path normalisation. The live gate needs the network and stays out of npm test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { escapeControls } = require('../dist/render-safe');
const { tmpDir } = require('./helpers/tmp-dir');
const {
  reduceReport,
  diffExpected,
  identityLine,
  versionsLine,
  normalisePath,
  parseArgs,
} = require('../tools/analyze-gate.js');

const DIR = '/work/gate/pallets__flask';
const COMMIT = 'a'.repeat(40);

function finding(over) {
  return {
    id: 'src%2Fapp.py:3',
    file: 'src/app.py',
    line: 3,
    severity: 'MEDIUM',
    category: 'bandit',
    message: 'Use of assert detected. SECRET_MESSAGE',
    tools: ['bandit'],
    rules: ['bandit'],
    categories: ['bandit'],
    sources: [{ tool: 'bandit', rule: 'B101', severity: 'LOW' }],
    details: { code: 'assert x', hashed_secret: 'deadbeef', filename: `${DIR}/src/app.py` },
    ...over,
  };
}

function report(over = {}) {
  return {
    summary: { total: 3, critical: 0, high: 1, medium: 2, low: 0, tools_covered: ['bandit', 'semgrep'] },
    dir: DIR,
    incomplete: [`pip-audit did not run: pyproject file ${DIR}/pyproject.toml does`],
    engines: [
      { name: 'semgrep (p/default + glance rules)', ran: true, findings: 2, ms: 10 },
      { name: 'bandit', ran: false, findings: 2, reason: 'bandit could not scan: x.yml', skipped_files: ['x.yml'] },
      { name: 'pip-audit', ran: false, findings: 0, reason: `pyproject file ${DIR}/pyproject.toml does` },
    ],
    findings: [
      finding({}),
      finding({ id: 'src%2Fb.py:9', file: 'src/b.py', line: 9 }),
      finding({
        id: 'src%2Fc.py:1',
        severity: 'HIGH',
        category: 'python.lang.eval',
        tools: ['semgrep', 'bandit'],
        sources: [
          { tool: 'semgrep', rule: 'python.lang.eval', severity: 'ERROR' },
          { tool: 'bandit', rule: 'B307', severity: 'MEDIUM' },
          { tool: 'semgrep', rule: 'python.other', severity: 'WARNING' },
        ],
      }),
    ],
    ...over,
  };
}

const reduce = (r) => reduceReport(r, { repo: 'pallets/flask', commit: COMMIT, dir: DIR, tmpRoots: ['/tmp'] });

test('reduce keeps counts and rule names, and drops ids, paths, messages and details', () => {
  const got = reduce(report());
  assert.deepStrictEqual(got.rules, [
    { engine: 'bandit', rule: 'B101', engineSeverity: 'LOW', category: 'bandit', severity: 'medium', count: 2 },
    {
      engine: 'semgrep',
      rule: 'python.lang.eval',
      engineSeverity: 'ERROR',
      category: 'python.lang.eval',
      severity: 'high',
      count: 1,
    },
  ]);
  assert.deepStrictEqual(got.severity, { critical: 0, high: 1, medium: 2, low: 0 });
  assert.deepStrictEqual(got.folds, { 'bandit+semgrep+semgrep': 1 });
  assert.deepStrictEqual(got.dedup, { reported: 5, unified: 3 });
  assert.deepStrictEqual(got.engines.bandit, { ran: false, findings: 2, reason: 'bandit could not scan: x.yml' });
  const text = JSON.stringify(got);
  for (const leak of [
    'SECRET_MESSAGE',
    'deadbeef',
    'assert x',
    'src/app.py',
    'src%2F',
    DIR,
    '"skipped_files"',
    '"ms"',
  ]) {
    assert.ok(!text.includes(leak), `the result holds ${leak}`);
  }
});

test('a reason has the clone written as . and a temp directory as <tmp>', () => {
  const got = reduce(report());
  assert.strictEqual(got.engines['pip-audit'].reason, 'pyproject file ./pyproject.toml does');
  assert.deepStrictEqual(got.incomplete, ['pip-audit did not run: pyproject file ./pyproject.toml does']);
  assert.strictEqual(
    normalisePath("filename=PosixPath('/tmp/glance-pip-audit-Xy12/requirements.txt')", {
      dir: DIR,
      tmpRoots: ['/tmp'],
    }),
    "filename=PosixPath('<tmp>/requirements.txt')",
  );
  assert.strictEqual(
    normalisePath(`${DIR}-other/a and ${DIR}`, { dir: DIR, tmpRoots: [] }),
    `${DIR}-other/a and .`,
    'only the clone directory itself, not a sibling sharing its prefix',
  );
});

test('the same report gives no difference, and the order of findings does not matter', () => {
  const r = report();
  const shuffled = report({ findings: [...r.findings].reverse() });
  assert.deepStrictEqual(diffExpected(reduce(r), reduce(shuffled)), []);
});

test('each kind of difference prints one line, recorded -> now', () => {
  const before = reduce(report());
  const after = JSON.parse(JSON.stringify(before));
  after.rules[0].count = 1;
  after.rules.push({
    engine: 'bandit',
    rule: 'B113',
    engineSeverity: 'MEDIUM',
    category: 'bandit',
    severity: 'medium',
    count: 2,
  });
  after.rules[1].severity = 'critical';
  after.engines.bandit.ran = true;
  after.engines.bandit.findings = 3;
  after.folds = {};
  after.dedup.unified = 2;
  after.incomplete = [];
  after.severity.high = 0;
  assert.deepStrictEqual(diffExpected(before, after), [
    '  engine ran         bandit: ran no -> yes',
    '  engine total       bandit, before dedup: count 2 -> 3',
    '  severity total     our severity high: count 1 -> 0',
    '  count changed      bandit B101, bandit severity LOW, our severity medium, our category bandit: count 2 -> 1',
    '  rule added         bandit B113, bandit severity MEDIUM, our severity medium, our category bandit: count 2',
    '  severity changed   semgrep python.lang.eval, semgrep severity ERROR, our category python.lang.eval: our severity high -> critical, count 1',
    '  fold changed       bandit+semgrep+semgrep: count 1 -> 0',
    '  dedup out          report findings: count 3 -> 2',
    '  incomplete gone    pip-audit did not run: pyproject file ./pyproject.toml does',
  ]);
});

test('a row that moved only part of its count prints as count changed and rule added', () => {
  const before = reduce(report());
  const after = JSON.parse(JSON.stringify(before));
  after.rules[0].count = 1;
  after.rules.splice(1, 0, { ...after.rules[0], severity: 'low', count: 1 });
  assert.deepStrictEqual(diffExpected(before, after), [
    '  count changed      bandit B101, bandit severity LOW, our severity medium, our category bandit: count 2 -> 1',
    '  rule added         bandit B101, bandit severity LOW, our severity low, our category bandit: count 1',
  ]);
});

test('a category change of a whole row prints as category changed; a gone rule as rule gone', () => {
  const before = reduce(report());
  const after = JSON.parse(JSON.stringify(before));
  after.rules[0].category = 'assert_used';
  after.rules.pop();
  assert.deepStrictEqual(diffExpected(before, after), [
    '  category changed   bandit B101, bandit severity LOW, our severity medium: our category bandit -> assert_used, count 2',
    '  rule gone          semgrep python.lang.eval, semgrep severity ERROR, our severity high, our category python.lang.eval: count 1',
  ]);
});

test('the identity line names engine and rule-set changes and is never a difference', () => {
  const was = {
    engines: { bandit: 'bandit 1.9.4', semgrep: '1.186.0' },
    rulesets: { 'semgrep p/default': { sha256: 'a', rules: 10 } },
  };
  const now = {
    engines: { bandit: 'bandit 1.9.5', semgrep: '1.186.0' },
    rulesets: { 'semgrep p/default': { sha256: 'a', rules: 10 } },
    unpinned: ['npm audit advisories'],
  };
  assert.strictEqual(
    identityLine(was, now),
    'identity: bandit bandit 1.9.4 -> bandit 1.9.5; semgrep p/default unchanged; read live: npm audit advisories',
  );
  const before = { ...reduce(report()), identity: was };
  const after = { ...reduce(report()), identity: now };
  const { identity: _a, ...b } = before;
  const { identity: _b, ...a } = after;
  assert.deepStrictEqual(diffExpected(b, a), []);
});

test('a finding with no sources gets its row from its first tool and rule', () => {
  const f = finding({ sources: undefined, tools: ['pylint'], rules: ['pylint'], category: 'pylint' });
  const got = reduce(report({ findings: [f] }));
  assert.deepStrictEqual(got.rules, [
    { engine: 'pylint', rule: 'pylint', engineSeverity: 'none', category: 'pylint', severity: 'medium', count: 1 },
  ]);
  assert.deepStrictEqual(got.dedup, { reported: 1, unified: 1 });
});

test('engine, commit, dedup and incomplete differences each print their line', () => {
  const before = reduce(report());
  const after = JSON.parse(JSON.stringify(before));
  after.commit = 'b'.repeat(40);
  delete after.engines['pip-audit'];
  after.engines.npm = { ran: true, findings: 0 };
  after.engines.bandit.reason = 'bandit could not scan: y.sh';
  after.dedup.reported = 4;
  after.incomplete = ['npm audit did not run'];
  assert.deepStrictEqual(diffExpected(before, after), [
    `  commit changed     ${COMMIT} -> ${'b'.repeat(40)}`,
    '  engine reason      bandit: "bandit could not scan: x.yml" -> "bandit could not scan: y.sh"',
    '  engine added       npm: ran yes, count 0',
    '  engine gone        pip-audit: ran no, count 0',
    '  dedup in           engine findings: count 5 -> 4',
    '  incomplete gone    pip-audit did not run: pyproject file ./pyproject.toml does',
    '  incomplete added   npm audit did not run',
  ]);
});

test('the identity line says when nothing was recorded and when a rule set changed', () => {
  const now = { engines: { semgrep: '1.186.0' }, rulesets: { 'semgrep p/default': { sha256: 'b', rules: 11 } } };
  assert.strictEqual(identityLine(undefined, now), 'identity: none recorded');
  assert.strictEqual(
    identityLine(
      { engines: { semgrep: '1.186.0' }, rulesets: { 'semgrep p/default': { sha256: 'a', rules: 10 } } },
      now,
    ),
    'identity: semgrep p/default 10 rules -> 11 rules, content changed',
  );
});

test('every run names the scanner, engine and rule-set versions it ran with', () => {
  const identity = {
    scanner: { version: '2.0.1', commit: 'c'.repeat(40) },
    engines: { semgrep: '1.186.0', bandit: 'bandit 1.9.4', node: 'v22.1.0' },
    rulesets: { 'semgrep p/default': { sha256: `${'d'.repeat(12)}${'e'.repeat(52)}`, rules: 1074 } },
  };
  assert.strictEqual(
    versionsLine(identity),
    `ran with: scanner 2.0.1 at ${'c'.repeat(7)}; bandit 1.9.4; node v22.1.0; semgrep 1.186.0; semgrep p/default ${'d'.repeat(12)}, 1074 rules`,
  );
});

test('a clone reached through a symlink is still written as .', (t) => {
  if (process.platform === 'win32') return t.skip('symlinks need privileges on Windows');
  const base = tmpDir('gate-norm', { real: true });
  const real = path.join(base, 'real');
  fs.mkdirSync(real);
  const link = path.join(base, 'link');
  fs.symlinkSync(real, link);
  assert.strictEqual(normalisePath(`could not read ${real}/a.py`, { dir: link }), 'could not read ./a.py');
});

test('flags take a value as the next argument or after =, and anything else is refused', () => {
  assert.deepStrictEqual(parseArgs(['run', '--repo', 'a/b', '--work=/w']), { mode: 'run', repo: 'a/b', work: '/w' });
  assert.deepStrictEqual(parseArgs(['update', '--repo=a/b']), { mode: 'update', repo: 'a/b', work: undefined });
  for (const bad of [[], ['bogus'], ['run', '--repo'], ['run', '--repo='], ['run', '--rep', 'a/b'], ['run', 'extra']]) {
    assert.throws(() => parseArgs(bad), /usage|needs a value|unknown/, JSON.stringify(bad));
  }
});

test('an incomplete reason that quotes a path prints with its quotes escaped once', () => {
  const before = reduce(report());
  const after = JSON.parse(JSON.stringify(before));
  after.incomplete = [...before.incomplete, '"./app/x.min.js" (semgrep Timeout on 3 rules)'];
  const [added] = diffExpected(before, after);
  assert.strictEqual(added, '  incomplete added   "./app/x.min.js" (semgrep Timeout on 3 rules)');
  // What the gate prints: every line passes through escapeControls once.
  assert.strictEqual(escapeControls(added), '  incomplete added   \\"./app/x.min.js\\" (semgrep Timeout on 3 rules)');
});

test("a repo's extra_args are added to the command, under the same --evidence rule", () => {
  const { repoArgs } = require('../tools/gate.js');
  const args = ['analyze', '--path', '.', '--json'];
  assert.deepStrictEqual(repoArgs(args, { extra_args: ['--exclude', 'a/b'] }), [...args, '--exclude', 'a/b']);
  assert.deepStrictEqual(repoArgs(args, {}), args);
  assert.throws(() => repoArgs(args, { extra_args: ['--evidence'] }), /must not print the code/);
});

test('the analyze corpus runs NodeGoat without its vendored chart folder', () => {
  const corpus = JSON.parse(fs.readFileSync(path.join(__dirname, 'analyze-gate', 'corpus.json'), 'utf8'));
  assert.ok(corpus.command.includes('--allow-skip-minified'));
  const nodegoat = corpus.repos.find((r) => r.repo === 'OWASP/NodeGoat');
  assert.deepStrictEqual(nodegoat.extra_args, ['--exclude', 'app/assets/vendor/chart']);
});

test('an analyze label caps a severity count, and a count above it is broken', () => {
  const { checkLabels } = require('../tools/analyze-gate.js');
  const labels = { at_most: { critical: 0 } };
  const result = (critical) => ({ severity: { critical, high: 4, medium: 9, low: 1 } });
  assert.deepStrictEqual(checkLabels(labels, result(0)), {
    broken: [],
    mismatches: [],
    score: 'labels: critical 0 of at most 0',
  });
  assert.deepStrictEqual(checkLabels(labels, result(3)).broken, [
    '  label broken       our severity critical: count 3, at most 0',
  ]);
  for (const at_most of [undefined, {}, { critical: 'none' }, { critical: -1 }, { severe: 0 }]) {
    assert.throws(() => checkLabels({ at_most }, result(0)), /at_most/);
  }
});

test('every analyze labels file is for a corpus pin and caps a known severity', () => {
  const { labelsDir, corpusFile } = require('../tools/analyze-gate.js');
  const corpus = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
  for (const name of fs.readdirSync(labelsDir)) {
    const labels = JSON.parse(fs.readFileSync(path.join(labelsDir, name), 'utf8'));
    const pin = corpus.repos.find((r) => r.repo === labels.repo);
    assert.ok(pin && pin.commit === labels.commit && name === `${pin.repo.replace('/', '__')}.json`, name);
    assert.ok(labels.note, `${name}: say why`);
    assert.ok(Object.keys(labels.at_most || {}).length, `${name}: cap at least one severity, or it checks nothing`);
    for (const [sev, max] of Object.entries(labels.at_most)) {
      assert.ok(['critical', 'high', 'medium', 'low'].includes(sev) && Number.isInteger(max) && max >= 0, name);
    }
  }
});
