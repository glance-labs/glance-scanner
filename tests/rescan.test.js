#!/usr/bin/env node
/**
 * A second scan of the same
 * tree runs the static engines again. Findings are not reused from a previous
 * run.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stub is a POSIX script found through PATH.');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const SEMGREP_STUB = path.join(__dirname, 'helpers', 'semgrep-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

const work = tmpDir('rescan');
const project = path.join(work, 'project');
const logPath = path.join(work, 'calls.jsonl');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'app.js'), 'console.log(1)\n');

function run(severity) {
  const r = spawnSync(process.execPath, [CLI, 'analyze', '--path', project, '--json', '--fail-on', 'none'], {
    encoding: 'utf8',
    timeout: 30000,
    cwd: project,
    env: {
      ...process.env,
      PATH: [SEMGREP_STUB, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      HOME: path.join(work, 'home'),
      USERPROFILE: path.join(work, 'home'),
      STUB_SEMGREP_LOG: logPath,
      STUB_SEMGREP_SEVERITY: severity,
    },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout || '');
  } catch {}
  return { status: r.status, report, err: r.stderr || '' };
}
function semgrepCalls() {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.tool === 'semgrep');
}

fs.mkdirSync(path.join(work, 'home'));
fs.rmSync(logPath, { force: true });
const first = run('ERROR');
const second = run('WARNING');
const calls = semgrepCalls();
ok(
  'the first scan runs semgrep',
  first.status === 0 && calls.length >= 1,
  `exit ${first.status} calls ${calls.length}`,
);
ok('a second scan of the same tree runs semgrep again', calls.length >= 2, `calls ${calls.length}`);
ok(
  'the second scan reports that run, not a stored result',
  second.report &&
    (second.report.findings || []).some((f) => f.severity === 'MEDIUM') &&
    !(second.report.findings || []).some((f) => f.severity === 'HIGH'),
  JSON.stringify(second.report?.findings),
);

if (failures) process.exit(1);
