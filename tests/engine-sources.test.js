#!/usr/bin/env node
// Every analyze finding names each
// engine finding behind it, with that engine's own rule id and severity, and
// dedup keeps them all. Also bandit's own severity reaches the report.
//
// Seam: the analyze CLI with stub engines on an isolated PATH. Each stub
// prints the JSON shape its real engine documents. Assertions read --json.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stubs are POSIX scripts found through PATH.');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const STUB_SEMGREP = path.join(__dirname, 'helpers', 'semgrep-stub');
const STUB_PIP_RESOLVER = path.join(__dirname, 'helpers', 'pip-resolver-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

function writeTree(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, body.body ?? body, body.mode ? { mode: body.mode } : undefined);
  }
  return dir;
}

const printing = (output) => ({
  mode: 0o755,
  body: `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(output))});\n`,
});

const bandit = (line, test_id, issue_severity) => ({
  filename: 'a.py',
  line_number: line,
  test_id,
  issue_severity,
  issue_confidence: 'HIGH',
  issue_text: `stub ${test_id}`,
});

function analyze(cwd, args, stubs, env = {}) {
  const r = spawnSync(process.execPath, [CLI, 'analyze', '--path', '.', ...args, '--json', '--fail-on', 'none'], {
    cwd,
    encoding: 'utf-8',
    timeout: 60000,
    env: {
      ...process.env,
      PATH: [stubs, STUB_PIP_RESOLVER, STUB_SEMGREP, path.dirname(process.execPath), '/usr/bin', '/bin'].join(
        path.delimiter,
      ),
      PYTHONNOUSERSITE: '1',
      NODE_OPTIONS: '',
      ...env,
    },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  return { r, findings: report?.findings || [] };
}

// --- Python engines on one file ----------------------------------------------
const pyStubs = writeTree(tmpDir('engine-sources-py-stubs'), {
  bandit: printing({
    results: [
      bandit(2, 'B101', 'LOW'),
      bandit(2, 'B110', 'LOW'),
      bandit(3, 'B602', 'HIGH'),
      bandit(6, 'B105', 'LOW'),
      bandit(7, 'B307', 'MEDIUM'),
    ],
    errors: [],
  }),
  pylint: printing([{ type: 'error', path: 'a.py', line: 4, message: 'stub', symbol: 'undefined-variable' }]),
  'detect-secrets': printing({ results: { 'a.py': [{ type: 'Secret Keyword', line_number: 5 }] } }),
});
const pyTree = writeTree(tmpDir('engine-sources-py', { real: true }), { 'a.py': 'x = 1\n'.repeat(8) });
const py = analyze(pyTree, ['--with-secrets', '--with-bandit', '--with-linting', '--offline'], pyStubs, {
  STUB_SEMGREP_RESULTS: JSON.stringify([
    { check_id: 'stub.rule', severity: 'WARNING', line: 2 },
    { check_id: 'stub.warn', severity: 'WARNING', line: 3 },
  ]),
});
const at = (line) => py.findings.find((f) => f.line === line) || {};
const dump = `${JSON.stringify(py.findings)}\n${py.r.stderr.slice(0, 400)}`;

ok('bandit LOW is reported as low', at(6).severity === 'LOW', dump);
ok('bandit MEDIUM is reported as medium', at(7).severity === 'MEDIUM', dump);
ok('bandit HIGH is reported as high', at(3).severity === 'HIGH', dump);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok(
  'two bandit tests and a semgrep rule on one line: each keeps its own rule and severity',
  same(at(2).sources, [
    { tool: 'semgrep', rule: 'stub.rule', severity: 'WARNING' },
    { tool: 'bandit', rule: 'B101', severity: 'LOW' },
    { tool: 'bandit', rule: 'B110', severity: 'LOW' },
  ]),
  dump,
);
ok(
  'pylint: its symbol and message type',
  same(at(4).sources, [{ tool: 'pylint', rule: 'undefined-variable', severity: 'error' }]),
  dump,
);
ok(
  'detect-secrets: its secret type, and no severity of its own',
  same(at(5).sources, [{ tool: 'detect-secrets', rule: 'Secret Keyword', severity: 'none' }]),
  dump,
);
ok(
  'a more severe finding folded in brings its own details with its severity and message',
  at(3).severity === 'HIGH' &&
    at(3).message === 'stub B602' &&
    at(3).details &&
    at(3).details.test_id === 'B602' &&
    !('check_id' in at(3).details),
  dump,
);
ok(
  'a less severe finding folded in leaves the details alone',
  at(2).details && at(2).details.check_id === 'stub.rule',
  dump,
);

// --- Dependency engines --------------------------------------------------------
const depStubs = writeTree(tmpDir('engine-sources-dep-stubs'), {
  npm: printing({
    vulnerabilities: {
      lodash: {
        name: 'lodash',
        severity: 'high',
        range: '<4.17.21',
        fixAvailable: true,
        via: [{ title: 'stub advisory', url: 'https://example.invalid/a', range: '<4.17.21' }],
      },
    },
  }),
  'pip-audit': printing({
    dependencies: [
      { name: 'requests', version: '2.0.0', vulns: [{ id: 'PYSEC-0000-1', description: 'stub', fix_versions: [] }] },
    ],
    fixes: [],
  }),
});
const depTree = writeTree(tmpDir('engine-sources-dep', { real: true }), {
  'package.json': JSON.stringify({ name: 't', version: '1.0.0', dependencies: { lodash: '4.17.11' } }),
  'package-lock.json': JSON.stringify({ name: 't', lockfileVersion: 3, packages: {} }),
  'requirements.txt': 'requests==2.0.0\n',
  'app.py': 'x = 1\n',
});
const dep = analyze(depTree, ['--with-dependencies'], depStubs);
const sourcesOf = (t) => dep.findings.filter((f) => f.tools.includes(t)).map((f) => f.sources);
const depDump = `${JSON.stringify(dep.findings)}\n${dep.r.stderr.slice(0, 400)}`;
ok(
  'npm audit: the package name and its own severity',
  same(sourcesOf('npm-audit'), [[{ tool: 'npm-audit', rule: 'lodash', severity: 'high' }]]),
  depDump,
);
ok(
  'pip-audit: the advisory id, and no severity of its own',
  sourcesOf('pip-audit').length > 0 &&
    sourcesOf('pip-audit').every((s) => same(s, [{ tool: 'pip-audit', rule: 'PYSEC-0000-1', severity: 'none' }])),
  depDump,
);

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nall engine-sources checks passed');
