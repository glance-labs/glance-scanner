#!/usr/bin/env node
/**
 * --offline, and the network line.
 *
 * Runs the built CLI with stub tools first on PATH. Each stub appends its
 * arguments to a log, so a test can tell which tools were started and with
 * what, without any of them reaching the network. The last section runs a real
 * semgrep when one is installed, because a stub cannot show how semgrep reports
 * a file no shipped rule covers.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stub tools are POSIX scripts found through PATH.');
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

const work = tmpDir('offline');
const callsLog = path.join(work, 'calls.jsonl');

// Recording stand-ins for the tools that have no shared stub. semgrep is the
// shared one, which records through STUB_SEMGREP_LOG.
function recorderDir(name, tools) {
  const dir = path.join(work, name);
  fs.mkdirSync(dir);
  for (const [tool, output] of Object.entries(tools)) {
    fs.writeFileSync(
      path.join(dir, tool),
      `#!${process.execPath}\n` +
        `require('fs').appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, args: process.argv.slice(2) }) + '\\n');\n` +
        `process.stdout.write(${JSON.stringify(output)});\n`,
      { mode: 0o755 },
    );
  }
  return dir;
}
const NPM = { npm: '{"vulnerabilities":{}}' };
const PYTHON_TOOLS = { 'pip-audit': '{"dependencies":[],"fixes":[]}', 'detect-secrets': '{"results":{}}' };
const stubDir = recorderDir('bin', { ...NPM, ...PYTHON_TOOLS });

// A project every networked engine applies to: npm (lockfile), pip (requirements), code.
const project = path.join(work, 'project');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'app.js'), 'console.log(1);\n');
fs.writeFileSync(path.join(project, 'tool.py'), 'print(1)\n');
fs.writeFileSync(path.join(project, 'package.json'), '{"name":"p","version":"1.0.0"}\n');
fs.writeFileSync(
  path.join(project, 'package-lock.json'),
  '{"name":"p","version":"1.0.0","lockfileVersion":3,"packages":{}}\n',
);
fs.writeFileSync(path.join(project, 'requirements.txt'), 'requests==2.0.0\n');
// A project the shipped rules (JavaScript and TypeScript) cover nothing of.
const pythonOnly = path.join(work, 'python-only');
fs.mkdirSync(pythonOnly);
fs.writeFileSync(path.join(pythonOnly, 'tool.py'), 'print(1)\n');

// Only the stubs and the system dirs, so no real tool ever runs. Node is a
// symlink in its own directory. The directory that holds the real node can
// also hold semgrep, and execvp skips a broken semgrep whose interpreter is
// missing and runs that one.
const nodeBin = path.join(work, 'node-bin');
fs.mkdirSync(nodeBin);
fs.symlinkSync(process.execPath, path.join(nodeBin, 'node'));
const SYSTEM = [nodeBin, '/usr/bin', '/bin'];
const STUB_PATH = [stubDir, SEMGREP_STUB, ...SYSTEM];
// The shared stub lists a file as scanned only when the shipped rules would cover it.
const STUB_ENV = { STUB_SEMGREP_LOG: callsLog, STUB_SEMGREP_ONLY_EXT: '.js,.ts' };
function run(args, { dirs = STUB_PATH, env = {} } = {}) {
  fs.rmSync(callsLog, { force: true });
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    timeout: 120000,
    env: { ...process.env, ...STUB_ENV, ...env, PATH: dirs.join(path.delimiter) },
  });
  const calls = fs.existsSync(callsLog)
    ? fs
        .readFileSync(callsLog, 'utf-8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
  return { status: r.status, out: r.stdout || '', err: r.stderr || '', calls };
}
const started = (r, tool) => r.calls.filter((c) => c.tool === tool);

const offline = run(['analyze', '--path', project, '--offline']);
ok('--offline: npm is not started', started(offline, 'npm').length === 0, JSON.stringify(offline.calls));
ok(
  '--offline: the report says npm audit did not run, and why',
  /npm audit: did not run — skipped by --offline/.test(offline.out),
  offline.out + offline.err,
);
ok(
  '--offline: skipped engines do not make the scan incomplete',
  offline.status === 0 && !/scan incomplete/.test(offline.err),
  `exit ${offline.status}\n${offline.err}`,
);

const semgrepOffline = (started(offline, 'semgrep')[0] || { args: [] }).args;
ok('--offline: semgrep still runs', started(offline, 'semgrep').length === 1, JSON.stringify(offline.calls));
ok(
  '--offline: semgrep is not given a registry ruleset',
  !semgrepOffline.some((a) => /^--config=p\//.test(a)),
  semgrepOffline.join(' '),
);
ok(
  '--offline: semgrep is given the rules shipped here',
  semgrepOffline.some(
    (a) => a.startsWith('--config=') && fs.existsSync(path.join(a.slice('--config='.length), 'js-sql-concat.yaml')),
  ),
  semgrepOffline.join(' '),
);
ok(
  '--offline: semgrep version check and metrics are off',
  semgrepOffline.includes('--disable-version-check') && semgrepOffline.includes('--metrics=off'),
  semgrepOffline.join(' '),
);
ok(
  '--offline: the engine line names the rules that ran',
  /semgrep \(glance rules\): 0 findings/.test(offline.out),
  offline.out,
);
// A file no shipped rule covers is coverage the user gave up, not a failed scan.
ok(
  '--offline: files the shipped rules do not cover are counted in the report, and the scan is still complete',
  /--offline: the rules shipped with glance-scanner cover 1 of \d+ files; semgrep did not check the other \d+/.test(
    offline.out + offline.err,
  ),
  offline.out + offline.err,
);
const offlinePython = run(['analyze', '--path', pythonOnly, '--offline']);
ok(
  '--offline, no file the shipped rules cover: semgrep says so and the scan is still complete',
  offlinePython.status === 0 &&
    /semgrep: did not run — --offline leaves only the rules shipped with glance-scanner, and none of them covers these files/.test(
      offlinePython.out,
    ) &&
    /--offline left no engine with anything to check, so nothing was scanned\./.test(offlinePython.out),
  `exit ${offlinePython.status}\n${offlinePython.out}${offlinePython.err}`,
);

const online = run(['analyze', '--path', project]);
const semgrepOnline = (started(online, 'semgrep')[0] || { args: [] }).args;
ok(
  'default: semgrep gets p/default and keeps its version check',
  semgrepOnline.includes('--config=p/default') && !semgrepOnline.includes('--disable-version-check'),
  semgrepOnline.join(' '),
);
ok('default: semgrep metrics are off', semgrepOnline.includes('--metrics=off'), semgrepOnline.join(' '));
// A planted ~/.semgrep is not a rules cache. p/default is still requested.
const cachedHome = path.join(work, 'cached-home');
fs.mkdirSync(path.join(cachedHome, '.semgrep'), { recursive: true });
fs.writeFileSync(path.join(cachedHome, '.semgrep', 'settings.yml'), 'has_shown_metrics_notification: true\n');
const cached = run(['analyze', '--path', project], { env: { HOME: cachedHome, USERPROFILE: cachedHome } });
const semgrepCached = (started(cached, 'semgrep')[0] || { args: [] }).args;
ok(
  'a home that already has ~/.semgrep still gets p/default',
  semgrepCached.includes('--config=p/default') && !semgrepCached.includes('--disable-version-check'),
  semgrepCached.join(' '),
);
ok(
  'a home that already has ~/.semgrep still gets metrics off',
  semgrepCached.includes('--metrics=off'),
  semgrepCached.join(' '),
);
ok(
  'default: npm audit runs',
  started(online, 'npm').some((c) => c.args[0] === 'audit'),
  JSON.stringify(online.calls),
);

// The network line: one line per run, naming each tool that was started with network use on.
const networkLines = (r) => r.out.split('\n').filter((l) => l.startsWith('Network:'));
ok('default: one network line', networkLines(online).length === 1, online.out);
ok(
  'default: the network line names semgrep.dev and the npm registry',
  /^Network: semgrep → semgrep\.dev[^;]*; npm audit → your npm registry \(registry\.npmjs\.org unless configured otherwise\)$/.test(
    networkLines(online)[0] || '',
  ),
  networkLines(online)[0],
);
ok(
  '--offline: the network line says nothing was started with network use',
  networkLines(offline).length === 1 && /^Network: none\./.test(networkLines(offline)[0]),
  offline.out,
);

const deps = run(['analyze', '--path', project, '--with-dependencies', '--with-secrets', '--verify-secrets']);
ok(
  '--with-dependencies --verify-secrets: the network line adds pypi.org and the secret providers',
  /pip-audit → pypi\.org/.test(networkLines(deps)[0] || '') &&
    /detect-secrets → the provider of each secret it finds/.test(networkLines(deps)[0] || ''),
  networkLines(deps)[0],
);
const secretsOnly = run(['analyze', '--path', project, '--with-secrets']);
ok(
  '--with-secrets without --verify-secrets: detect-secrets is not on the network line',
  networkLines(secretsOnly).length === 1 && !/detect-secrets/.test(networkLines(secretsOnly)[0]),
  networkLines(secretsOnly)[0],
);

const offlineDeps = run(['analyze', '--path', project, '--offline', '--with-dependencies', '--with-secrets']);
ok(
  '--offline --with-dependencies: pip-audit is not started',
  started(offlineDeps, 'pip-audit').length === 0,
  JSON.stringify(offlineDeps.calls),
);
ok(
  '--offline --with-dependencies: the report says pip-audit did not run, and why',
  /pip-audit: did not run — skipped by --offline/.test(offlineDeps.out) && offlineDeps.status === 0,
  `exit ${offlineDeps.status}\n${offlineDeps.out}`,
);
ok(
  '--offline --with-secrets: detect-secrets runs with --no-verify',
  started(offlineDeps, 'detect-secrets').length > 0 &&
    started(offlineDeps, 'detect-secrets').every((c) => c.args.includes('--no-verify')),
  JSON.stringify(offlineDeps.calls),
);

// --json: stdout stays one document, and carries the same facts.
const asJson = run(['analyze', '--path', project, '--json']);
let report = null;
try {
  report = JSON.parse(asJson.out);
} catch {}
ok(
  '--json: network lists each tool and where it reaches',
  report &&
    Array.isArray(report.network) &&
    report.network.map((n) => n.tool).join(',') === 'semgrep,npm audit' &&
    /semgrep\.dev/.test(report.network[0].to),
  asJson.out.slice(0, 300),
);
ok('--json: the network line goes to stderr', /^Network: semgrep → semgrep\.dev/m.test(asJson.err), asJson.err);
const asSarif = run(['analyze', '--path', project, '--sarif']);
ok(
  '--sarif: the network line goes to stderr, and stdout is still one document',
  /^Network: semgrep → semgrep\.dev/m.test(asSarif.err) &&
    (() => {
      try {
        JSON.parse(asSarif.out);
        return true;
      } catch {
        return false;
      }
    })(),
  asSarif.err,
);
const offlineJson = run(['analyze', '--path', project, '--json', '--offline']);
try {
  report = JSON.parse(offlineJson.out);
} catch {
  report = null;
}
ok(
  '--json --offline: network is empty',
  report && Array.isArray(report.network) && report.network.length === 0,
  offlineJson.out.slice(0, 300),
);

// A flag that needs the network contradicts --offline: refuse before anything starts,
// and name the flag the user typed.
const CONFLICTS = [
  ['--repo', ['analyze', '--repo', 'https://github.com/example/example', '--offline']],
  ['--verify-secrets', ['analyze', '--path', project, '--with-secrets', '--verify-secrets', '--offline']],
];
for (const [flag, args] of CONFLICTS) {
  const r = run(args);
  ok(
    `--offline with ${flag}: exits 2, names the flag, starts nothing`,
    r.status === 2 && r.err.includes(`--offline cannot be combined with ${flag},`) && r.calls.length === 0,
    `exit ${r.status}\n${r.err}\n${JSON.stringify(r.calls)}`,
  );
}

// commander rejects --ai and its old aliases as unknown options.
for (const flag of ['--ai', '--semantic', '--semantic-only']) {
  const r = run(['analyze', '--path', project, flag]);
  ok(
    `analyze ${flag}: unknown option, starts nothing`,
    r.status === 2 && r.err.includes(`unknown option '${flag}'`) && r.calls.length === 0,
    `exit ${r.status}\n${r.err}\n${JSON.stringify(r.calls)}`,
  );
}

// `surfaces` starts no external tool. Source code is analyze's job; an
// inventory may still list code files, so one inventory serves both commands.
const inventory = path.join(work, 'inventory.json');
fs.writeFileSync(
  inventory,
  JSON.stringify({
    schema: 1,
    mcp_servers: [],
    instruction_files: [],
    code_files: [{ path: path.join(project, 'app.js') }],
  }),
);
const withCode = run(['surfaces', '--inventory', inventory, '--json']);
const withCodeReport = (() => {
  try {
    return JSON.parse(withCode.out);
  } catch {
    return null;
  }
})();
ok(
  'surfaces --inventory with code files: exits 0, starts no tool, scans nothing, prints no network line',
  withCode.status === 0 &&
    withCode.calls.length === 0 &&
    withCodeReport &&
    withCodeReport.total_scanned === 0 &&
    !/Network:/.test(withCode.err + withCode.out),
  `exit ${withCode.status}\n${withCode.err}\n${JSON.stringify(withCode.calls)}`,
);
ok(
  'surfaces --inventory with code files: stderr notes they are not scanned here, only by analyze',
  /^note: the inventory lists 1 code file; surfaces does not scan source code, only `glance-scanner analyze` does\.$/m.test(
    withCode.err,
  ),
  withCode.err,
);
fs.writeFileSync(inventory, JSON.stringify({ schema: 1, mcp_servers: [], instruction_files: [], code_files: [] }));
const emptyCode = run(['surfaces', '--inventory', inventory, '--json']);
ok(
  'surfaces --inventory with an empty code_files: no note',
  emptyCode.status === 0 && !/^note:/m.test(emptyCode.err),
  emptyCode.err,
);
const surfacesOfflineFlag = run(['surfaces', '--dir', project, '--offline']);
ok(
  'surfaces has no --offline: it never uses the network',
  surfacesOfflineFlag.status !== 0 && /unknown option '--offline'/.test(surfacesOfflineFlag.err),
  surfacesOfflineFlag.err,
);
const surfacesDir = run(['surfaces', '--dir', project, '--json']);
ok(
  'surfaces on a directory with source code: starts no tool and prints no network line',
  surfacesDir.calls.length === 0 && !/Network:/.test(surfacesDir.err + surfacesDir.out),
  surfacesDir.err,
);

// The line names a tool only when its process started.
// A directory holding only semgrep and node, since a system directory may hold a real npm.
const noNpmDir = path.join(work, 'bin-no-npm');
fs.mkdirSync(noNpmDir);
fs.copyFileSync(path.join(SEMGREP_STUB, 'semgrep'), path.join(noNpmDir, 'semgrep'));
fs.chmodSync(path.join(noNpmDir, 'semgrep'), 0o755);
fs.symlinkSync(process.execPath, path.join(noNpmDir, 'node'));
const noNpm = run(['analyze', '--path', project, '--allow-incomplete'], { dirs: [noNpmDir] });
ok(
  'npm not on PATH: the network line names semgrep only',
  /^Network: semgrep → semgrep\.dev[^;]*$/m.test(noNpm.out),
  noNpm.out + noNpm.err,
);
const brokenDir = path.join(work, 'bin-broken-semgrep');
fs.mkdirSync(brokenDir);
fs.writeFileSync(path.join(brokenDir, 'semgrep'), '#!/nonexistent/interpreter\n', { mode: 0o755 });
const brokenSemgrep = run(['analyze', '--path', project, '--allow-incomplete'], {
  dirs: [brokenDir, stubDir, ...SYSTEM],
});
ok(
  'semgrep found on PATH but unable to start: the network line names npm audit only',
  /^Network: npm audit → /m.test(brokenSemgrep.out) && !/Network:.*semgrep/.test(brokenSemgrep.out),
  brokenSemgrep.out + brokenSemgrep.err,
);

// A run that fails after a tool used the network still ends with the line.
const failingGit = path.join(work, 'bin-failing-git');
fs.mkdirSync(failingGit);
fs.writeFileSync(path.join(failingGit, 'git'), '#!/bin/sh\necho "fatal: stub git" >&2\nexit 128\n', { mode: 0o755 });
const cloneFails = run(['analyze', '--repo', 'https://github.com/example/example'], {
  dirs: [failingGit, ...STUB_PATH],
});
ok(
  '--repo whose clone fails: exits 2 and stderr still carries the network line',
  cloneFails.status === 2 &&
    /^Error:/m.test(cloneFails.err) &&
    /^Network: git clone → .*github\.com\/example\/example/m.test(cloneFails.err),
  `exit ${cloneFails.status}\n${cloneFails.err}`,
);

// Real semgrep, when installed (CI installs it). --offline starts it with no
// network use, so this needs none. It is the check that a real semgrep, given
// only the shipped rules, does not turn an --offline run into an incomplete one.
const which = spawnSync('which', ['semgrep'], { encoding: 'utf-8' });
const realSemgrep = which.status === 0 ? which.stdout.trim().split('\n')[0] : '';
if (!realSemgrep) {
  console.log('  SKIPPED  the real-semgrep checks: semgrep is not installed here. CI runs them.');
} else {
  const REAL_PATH = [path.dirname(realSemgrep), stubDir, ...SYSTEM];
  const sqli = path.join(work, 'sqli');
  fs.mkdirSync(sqli);
  fs.writeFileSync(
    path.join(sqli, 'query.js'),
    'function find(db, req) {\n  return db.query("SELECT * FROM users WHERE id = " + req.params.id);\n}\nmodule.exports = find;\n',
  );
  fs.writeFileSync(path.join(sqli, 'tool.py'), 'print(1)\n');
  const real = run(['analyze', '--path', sqli, '--offline', '--fail-on', 'none'], { dirs: REAL_PATH });
  console.log(
    `        real semgrep, mixed project: exit ${real.status}; ${(real.out.match(/^.*semgrep.*$/m) || [''])[0].trim()}`,
  );
  ok(
    'real semgrep --offline, JavaScript and Python: the scan is complete',
    real.status === 0 && !/scan incomplete/.test(real.err) && /semgrep \(glance rules\): \d+ finding/.test(real.out),
    `exit ${real.status}\n${real.out}\n${real.err}`,
  );
  const realPython = run(['analyze', '--path', pythonOnly, '--offline'], { dirs: REAL_PATH });
  console.log(
    `        real semgrep, Python only: exit ${realPython.status}; ${(realPython.out.match(/^.*semgrep.*$/m) || [''])[0].trim()}`,
  );
  ok(
    'real semgrep --offline, Python only: the scan is complete',
    realPython.status === 0 && !/scan incomplete/.test(realPython.err),
    `exit ${realPython.status}\n${realPython.out}\n${realPython.err}`,
  );
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
