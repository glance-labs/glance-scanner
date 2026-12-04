#!/usr/bin/env node
// A requested --with-* tool that
// fails or is missing is reported as not run, and the scan is incomplete.
//
// Seam: the analyze CLI. Assertions go through --json `engines`, the exit
// code, and the `scan incomplete:` line on stderr. The tests never import
// the orchestrator.
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const STUB_SEMGREP = path.join(__dirname, 'helpers', 'semgrep-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 600)}`);
  }
}

function workTree(files) {
  const d = tmpDir('failed-tools');
  for (const [name, body] of Object.entries(files)) {
    const dest = path.join(d, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (typeof body === 'object' && body && body.mode) {
      fs.writeFileSync(dest, body.body, { mode: body.mode });
    } else {
      fs.writeFileSync(dest, body);
    }
  }
  return d;
}

// Only the stubs, node, and the system dirs, so a real detect-secrets or
// bandit never runs and cannot mask a failure.
function isolatedPath(stubDir) {
  // pip-resolver-stub intercepts only the pip guard driver, so no test resolves against PyPI.
  return [
    stubDir,
    STUB_SEMGREP,
    path.join(__dirname, 'helpers', 'pip-resolver-stub'),
    path.dirname(process.execPath),
    '/usr/bin',
    '/bin',
  ].join(path.delimiter);
}

function glance(args, stubDir) {
  // PATH isolation alone does not hide a pip-installed tool: the `python3 -m`
  // fallback can import a user-site install through the /usr/bin/python3
  // isolatedPath keeps. PYTHONNOUSERSITE closes that route.
  return spawnSync('node', [CLI, ...args], {
    encoding: 'utf-8',
    timeout: 60000,
    env: { ...process.env, PATH: isolatedPath(stubDir), PYTHONNOUSERSITE: '1' },
  });
}

function reportOf(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}

function engineNamed(report, name) {
  return (report?.engines || []).find((e) => e.name === name);
}

const targetDir = workTree({ 'a.js': 'const k = "AKIAIOSFODNN7EXAMPLE";\n' });
const target = path.join(targetDir, 'a.js');

const crashDir = workTree({
  'detect-secrets': { mode: 0o755, body: '#!/bin/sh\nexit 1\n' },
});
const crashing = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], crashDir);
const crashingReport = reportOf(crashing);
const crashingEngine = engineNamed(crashingReport, 'detect-secrets');
ok('failing tool: exits 2', crashing.status === 2, `exit ${crashing.status}\n${crashing.stdout}\n${crashing.stderr}`);
ok(
  'failing tool: --json lists detect-secrets as not run, with a reason',
  crashingEngine &&
    crashingEngine.ran === false &&
    typeof crashingEngine.reason === 'string' &&
    crashingEngine.reason.length > 0,
  JSON.stringify(crashingEngine) || crashing.stdout,
);
ok(
  'failing tool: stderr names detect-secrets as not run',
  /scan incomplete: detect-secrets did not run:/.test(crashing.stderr),
  crashing.stderr,
);

const allowed = glance(
  ['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none', '--allow-incomplete'],
  crashDir,
);
ok(
  'failing tool: --allow-incomplete exits 0 when there are no findings',
  allowed.status === 0,
  `exit ${allowed.status}\n${allowed.stderr}`,
);
ok(
  'failing tool: --allow-incomplete still lists detect-secrets as not run',
  engineNamed(reportOf(allowed), 'detect-secrets') && engineNamed(reportOf(allowed), 'detect-secrets').ran === false,
  allowed.stdout,
);

const missingDir = workTree({});
const missing = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], missingDir);
const missingEngine = engineNamed(reportOf(missing), 'detect-secrets');
ok('missing tool: exits 2', missing.status === 2, `exit ${missing.status}\n${missing.stdout}\n${missing.stderr}`);
ok(
  'missing tool: --json lists detect-secrets as not run, with a reason',
  missingEngine &&
    missingEngine.ran === false &&
    typeof missingEngine.reason === 'string' &&
    missingEngine.reason.length > 0,
  JSON.stringify(missingEngine) || missing.stdout,
);
ok(
  'missing tool: stderr names detect-secrets as not run',
  /scan incomplete: detect-secrets did not run:/.test(missing.stderr),
  missing.stderr,
);
ok(
  'missing tool: reason says it is not installed',
  missingEngine && /not installed/i.test(missingEngine.reason),
  JSON.stringify(missingEngine),
);

const cleanDir = workTree({
  'detect-secrets': {
    mode: 0o755,
    body: '#!/bin/sh\nprintf \'{"results":{}}\\n\'\n',
  },
});
const clean = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], cleanDir);
const cleanEngine = engineNamed(reportOf(clean), 'detect-secrets');
ok(
  'clean tool: exits 0 when detect-secrets ran and found nothing',
  clean.status === 0,
  `exit ${clean.status}\n${clean.stdout}\n${clean.stderr}`,
);
ok(
  'clean tool: --json lists detect-secrets as ran, with 0 findings',
  cleanEngine && cleanEngine.ran === true && cleanEngine.findings === 0,
  JSON.stringify(cleanEngine) || clean.stdout,
);

// Bandit exits 1 when it finds issues. That is a successful run, not a failed tool.
const pyDir = workTree({ 'a.py': 'assert True\n' });
const pyTarget = path.join(pyDir, 'a.py');
const banditDir = workTree({
  bandit: {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'printf \'{"results":[{"issue_severity":"HIGH","filename":"a.py","line_number":1,"issue_text":"assert used"}]}\n\'\n' +
      'exit 1\n',
  },
});
const bandit = glance(['analyze', '--file', pyTarget, '--with-bandit', '--json', '--fail-on', 'none'], banditDir);
const banditEngine = engineNamed(reportOf(bandit), 'bandit');
ok(
  'bandit findings with exit 1: exits 0 under --fail-on none, not 2',
  bandit.status === 0,
  `exit ${bandit.status}\n${bandit.stdout}\n${bandit.stderr}`,
);
ok(
  'bandit findings with exit 1: --json lists bandit as ran, with findings',
  banditEngine && banditEngine.ran === true && banditEngine.findings === 1,
  JSON.stringify(banditEngine) || bandit.stdout,
);

// Bandit 1.9.4: a syntax error is errors[] + results[] + exit 0, not a clean scan.
const banditErrDir = workTree({
  bandit: {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'printf \'{"errors":[{"filename":"a.py","reason":"syntax error while parsing AST from file"}],"results":[]}\\n\'\n' +
      'exit 0\n',
  },
});
const banditErr = glance(['analyze', '--file', pyTarget, '--with-bandit', '--json', '--fail-on', 'none'], banditErrDir);
const banditErrEngine = engineNamed(reportOf(banditErr), 'bandit');
ok(
  'bandit errors[]: exits 2',
  banditErr.status === 2,
  `exit ${banditErr.status}\n${banditErr.stdout}\n${banditErr.stderr}`,
);
ok(
  'bandit errors[]: --json lists bandit as not run, naming the syntax error',
  banditErrEngine && banditErrEngine.ran === false && /syntax error/i.test(banditErrEngine.reason || ''),
  JSON.stringify(banditErrEngine) || banditErr.stdout,
);
ok(
  'bandit errors[]: stderr names bandit as not run',
  /scan incomplete: bandit did not run:/.test(banditErr.stderr),
  banditErr.stderr,
);

// pip-audit 2.x JSON is { dependencies: [{ name, version, vulns }], fixes }.
const pipTargetDir = workTree({
  'a.py': 'print(1)\n',
  'requirements.txt': 'flask==0.5\n',
});
const pipTarget = path.join(pipTargetDir, 'a.py');
const pipStubDir = workTree({
  'pip-audit': {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'printf \'{"dependencies":[{"name":"flask","version":"0.5","vulns":[{"id":"PYSEC-2019-179","fix_versions":["1.0"],"description":"unexpected memory usage"}]}],"fixes":[]}\\n\'\n' +
      'exit 1\n',
  },
});
const pipFound = glance(
  ['analyze', '--file', pipTarget, '--with-dependencies', '--json', '--fail-on', 'none'],
  pipStubDir,
);
const pipEngine = engineNamed(reportOf(pipFound), 'pip-audit');
ok(
  'pip-audit 2.x JSON: exits 0 under --fail-on none, not 2',
  pipFound.status === 0,
  `exit ${pipFound.status}\n${pipFound.stdout}\n${pipFound.stderr}`,
);
ok(
  'pip-audit 2.x JSON: --json lists pip-audit as ran, with findings',
  pipEngine && pipEngine.ran === true && pipEngine.findings === 1,
  JSON.stringify(pipEngine) || pipFound.stdout,
);
ok(
  'pip-audit 2.x JSON: the finding names flask 0.5 and the advisory id',
  /flask 0\.5/.test(pipFound.stdout) && /PYSEC-2019-179/.test(pipFound.stdout),
  pipFound.stdout,
);

const noReq = glance(['analyze', '--file', target, '--with-dependencies', '--json', '--fail-on', 'none'], missingDir);
const noReqEngine = engineNamed(reportOf(noReq), 'pip-audit');
ok(
  'pip-audit without a requirements source: exits 0, not 2',
  noReq.status === 0,
  `exit ${noReq.status}\n${noReq.stdout}\n${noReq.stderr}`,
);
ok(
  'pip-audit without a requirements source: listed as not run, not a clean audit',
  noReqEngine && noReqEngine.ran === false && /requirements\.txt or pyproject\.toml/.test(noReqEngine.reason || ''),
  JSON.stringify(noReqEngine) || noReq.stdout,
);
ok(
  'pip-audit without a requirements source: is not an incomplete scan',
  !/scan incomplete: pip-audit/.test(noReq.stderr),
  noReq.stderr,
);

// Two files, one call fails: the fold is AND. An OR fold would report ran: true.
const twoDir = workTree({
  'a.js': 'const a = 1;\n',
  'b.js': 'const b = 2;\n',
});
const twoStub = workTree({
  'detect-secrets': {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'for a in "$@"; do\n' +
      '  case "$a" in *b.js) exit 1;; esac\n' +
      'done\n' +
      'printf \'{"results":{}}\\n\'\n',
  },
});
const two = glance(['analyze', '--path', twoDir, '--with-secrets', '--json', '--fail-on', 'none'], twoStub);
const twoEngine = engineNamed(reportOf(two), 'detect-secrets');
ok(
  "two-file fold: exits 2 when one file's tool call fails",
  two.status === 2,
  `exit ${two.status}\n${two.stdout}\n${two.stderr}`,
);
ok(
  'two-file fold: detect-secrets is not run (AND of per-file runs)',
  twoEngine && twoEngine.ran === false,
  JSON.stringify(twoEngine) || two.stdout,
);

const junkDir = workTree({
  'detect-secrets': {
    mode: 0o755,
    body: '#!/bin/sh\nprintf \'{"results":{}} trailing junk\\n\'\n',
  },
});
const junk = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], junkDir);
const junkEngine = engineNamed(reportOf(junk), 'detect-secrets');
ok(
  'unparseable stdout: exits 2 and is listed as not run',
  junk.status === 2 && junkEngine && junkEngine.ran === false,
  JSON.stringify({ status: junk.status, engine: junkEngine, out: junk.stdout }),
);
ok(
  'unparseable stdout: reason says unparseable output, not no output',
  junkEngine &&
    /unparseable output/.test(junkEngine.reason || '') &&
    !/\(no output\)/.test(junkEngine.reason || '') &&
    !/, no output\)/.test(junkEngine.reason || ''),
  JSON.stringify(junkEngine),
);

const nullDir = workTree({
  'detect-secrets': {
    mode: 0o755,
    body: "#!/bin/sh\nprintf 'null\\n'\n",
  },
});
const nulled = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], nullDir);
const nullReport = reportOf(nulled);
const nullEngine = engineNamed(nullReport, 'detect-secrets');
ok(
  'stdout null: the JSON report is still written (the run does not crash)',
  nullReport && Array.isArray(nullReport.engines),
  nulled.stdout + nulled.stderr,
);
ok(
  'stdout null: exits 2 and detect-secrets is listed as not run',
  nulled.status === 2 && nullEngine && nullEngine.ran === false,
  JSON.stringify({ status: nulled.status, engine: nullEngine }),
);

const lint = glance(['analyze', '--file', target, '--with-linting', '--json', '--fail-on', 'none'], missingDir);
const lintEngine = engineNamed(reportOf(lint), 'pylint');
ok(
  'pylint with no .py files: exits 0, not 2',
  lint.status === 0,
  `exit ${lint.status}\n${lint.stdout}\n${lint.stderr}`,
);
ok(
  'pylint with no .py files: listed as not run because there are no Python files',
  lintEngine && lintEngine.ran === false && /no Python files/.test(lintEngine.reason || ''),
  JSON.stringify(lintEngine) || lint.stdout,
);
ok('pylint with no .py files: is not an incomplete scan', !/scan incomplete: pylint/.test(lint.stderr), lint.stderr);

const humanLint = glance(['analyze', '--file', target, '--with-linting', '--fail-on', 'none'], missingDir);
ok(
  'pylint with no .py files: human output names pylint',
  /pylint: did not run/.test(humanLint.stdout + humanLint.stderr),
  humanLint.stdout + humanLint.stderr,
);

const setupDir = workTree({
  'a.py': 'print(1)\n',
  'setup.py': 'from setuptools import setup\nsetup(name="x", version="1.0")\n',
});
const setupOnly = glance(
  ['analyze', '--file', path.join(setupDir, 'a.py'), '--with-dependencies', '--json', '--fail-on', 'none'],
  missingDir,
);
const setupEngine = engineNamed(reportOf(setupOnly), 'pip-audit');
ok(
  'setup.py-only: exits 0, not 2',
  setupOnly.status === 0,
  `exit ${setupOnly.status}\n${setupOnly.stdout}\n${setupOnly.stderr}`,
);
ok(
  'setup.py-only: named as an unsupported pip-audit project, not a failed run',
  setupEngine &&
    setupEngine.ran === false &&
    /setup\.py\/setup\.cfg is not a supported pip-audit project file/.test(setupEngine.reason || ''),
  JSON.stringify(setupEngine) || setupOnly.stdout,
);
ok('setup.py-only: is not an incomplete scan', !/scan incomplete: pip-audit/.test(setupOnly.stderr), setupOnly.stderr);

const pyprojDir = workTree({
  'a.py': 'print(1)\n',
  'pyproject.toml': '[project]\nname="x"\nversion="0.1.0"\ndependencies=["flask==0.5"]\n',
});
const pyprojArgs = path.join(pyprojDir, 'pip-args.json');
const pipJson =
  '{"dependencies":[{"name":"flask","version":"0.5","vulns":[{"id":"PYSEC-2019-179","fix_versions":["1.0"],"description":"unexpected memory usage"}]}],"fixes":[]}\n';
const pyprojStub = workTree({
  'pip-audit': {
    mode: 0o755,
    body:
      `#!${process.execPath}\n` +
      `require('fs').writeFileSync(${JSON.stringify(pyprojArgs)}, JSON.stringify(process.argv.slice(2)));\n` +
      `process.stdout.write(${JSON.stringify(pipJson)});\n` +
      'process.exit(1);\n',
  },
});
const pyproj = glance(
  ['analyze', '--file', path.join(pyprojDir, 'a.py'), '--with-dependencies', '--json', '--fail-on', 'none'],
  pyprojStub,
);
const pyprojEngine = engineNamed(reportOf(pyproj), 'pip-audit');
const pyprojArgv = fs.existsSync(pyprojArgs) ? JSON.parse(fs.readFileSync(pyprojArgs, 'utf-8')) : null;
ok(
  'pyproject target: exits 0 under --fail-on none, with findings',
  pyproj.status === 0 && pyprojEngine && pyprojEngine.ran === true && pyprojEngine.findings === 1,
  JSON.stringify({ status: pyproj.status, engine: pyprojEngine, out: pyproj.stdout }),
);
ok(
  'pyproject target: pip-audit is invoked with the project path, not -r',
  Array.isArray(pyprojArgv) && pyprojArgv.includes(pyprojDir) && !pyprojArgv.includes('-r'),
  JSON.stringify(pyprojArgv),
);

const mixedStub = workTree({
  bandit: {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'printf \'{"errors":[{"filename":"bad.py","reason":"syntax error while parsing AST from file"}],"results":[{"issue_severity":"HIGH","filename":"ok.py","line_number":1,"issue_text":"subprocess call with shell=True"}]}\\n\'\n' +
      'exit 1\n',
  },
});
const mixed = glance(['analyze', '--file', pyTarget, '--with-bandit', '--json', '--fail-on', 'none'], mixedStub);
const mixedEngine = engineNamed(reportOf(mixed), 'bandit');
ok(
  'bandit mixed errors and results: exits 2',
  mixed.status === 2,
  `exit ${mixed.status}\n${mixed.stdout}\n${mixed.stderr}`,
);
ok(
  'bandit mixed errors and results: ran, with findings, and skipped_files names the broken file',
  mixedEngine &&
    mixedEngine.ran === true &&
    mixedEngine.findings === 1 &&
    Array.isArray(mixedEngine.skipped_files) &&
    mixedEngine.skipped_files.some((f) => /bad\.py$/.test(f)),
  JSON.stringify(mixedEngine) || mixed.stdout,
);

const stderrStub = workTree({
  'detect-secrets': {
    mode: 0o755,
    body:
      `#!${process.execPath}\n` +
      'process.stderr.write("couldn\'t find a supported project file\\n");\n' +
      'process.exit(1);\n',
  },
});
const withStderr = glance(['analyze', '--file', target, '--with-secrets', '--json', '--fail-on', 'none'], stderrStub);
const stderrEngine = engineNamed(reportOf(withStderr), 'detect-secrets');
ok(
  'unparseable with stderr: reason includes the first stderr line',
  stderrEngine &&
    /couldn.t find a supported project file/.test(stderrEngine.reason || '') &&
    /exited 1/.test(stderrEngine.reason || ''),
  JSON.stringify(stderrEngine),
);

const foldFindDir = workTree({
  'a.js': 'const a = 1;\n',
  'b.js': 'const b = 2;\n',
});
const foldFindStub = workTree({
  'detect-secrets': {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'for a in "$@"; do\n' +
      '  case "$a" in *b.js) exit 1;; esac\n' +
      'done\n' +
      'printf \'{"results":{"a.js":[{"type":"AWS Access Key","line_number":1}]}}\\n\'\n',
  },
});
const foldFind = glance(['analyze', '--path', foldFindDir, '--with-secrets', '--fail-on', 'none'], foldFindStub);
ok(
  'fold with findings: human output names detect-secrets as not run and shows the finding count',
  /detect-secrets: did not run/.test(foldFind.stdout) && /\(1 finding\)/.test(foldFind.stdout),
  foldFind.stdout + foldFind.stderr,
);
ok('fold with findings: still exits 2', foldFind.status === 2, `exit ${foldFind.status}`);

const hangWork = workTree({ 'a.js': 'const a = 1;\n' });
const hangPids = path.join(hangWork, 'pids.txt');
const hangResultFile = path.join(hangWork, 'result.json');
const hangStub = workTree({
  'detect-secrets': {
    mode: 0o755,
    body:
      '#!/bin/sh\n' +
      'sleep 60 &\n' +
      `echo $! > ${JSON.stringify(hangPids)}\n` +
      `echo $$ >> ${JSON.stringify(hangPids)}\n` +
      'sleep 60\n',
  },
});
const hangHelper = path.join(hangWork, 'send-sigint.js');
fs.writeFileSync(
  hangHelper,
  `
const { spawn } = require('child_process');
const fs = require('fs');
const child = spawn(process.execPath, ${JSON.stringify([CLI, 'analyze', '--file', path.join(hangWork, 'a.js'), '--with-secrets', '--fail-on', 'none'])}, {
  env: ${JSON.stringify({ PATH: isolatedPath(hangStub) }).replace('{', '{ ...process.env, ')},
  stdio: 'pipe',
});
const pidfile = ${JSON.stringify(hangPids)};
const resultFile = ${JSON.stringify(hangResultFile)};
const t0 = Date.now();
const tick = () => {
  if (fs.existsSync(pidfile) && fs.readFileSync(pidfile, 'utf8').trim().split('\\n').filter(Boolean).length >= 2) {
    child.kill('SIGINT');
    return;
  }
  if (Date.now() - t0 > 8000) {
    child.kill('SIGINT');
    return;
  }
  setTimeout(tick, 50);
};
tick();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
child.on('exit', (code, sig) => {
  const pids = fs.existsSync(pidfile)
    ? fs.readFileSync(pidfile, 'utf8').trim().split('\\n').map(Number).filter(Boolean)
    : [];
  // Give the kernel a moment to reap the group after our handler's SIGKILL.
  setTimeout(() => {
    const orphans = pids.filter(alive);
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.writeFileSync(resultFile, JSON.stringify({ code, sig, pids, orphans }));
  }, 200);
});
`,
);
const hangRun = spawnSync(process.execPath, [hangHelper], { encoding: 'utf-8', timeout: 15000 });
let hangInfo = null;
try {
  hangInfo = JSON.parse(fs.readFileSync(hangResultFile, 'utf-8'));
} catch {}
ok(
  'SIGINT: the helper finished and recorded a result',
  hangRun.error == null && hangInfo,
  `helper exit ${hangRun.status} ${hangRun.stderr || ''} ${JSON.stringify(hangInfo)}`,
);
ok(
  'SIGINT: CLI exits with 130 (or a SIGINT signal)',
  hangInfo && (hangInfo.code === 130 || hangInfo.sig === 'SIGINT'),
  JSON.stringify(hangInfo),
);
ok(
  'SIGINT: the forked detect-secrets shim and its child are gone',
  hangInfo?.pids && hangInfo.pids.length >= 2 && hangInfo.orphans.length === 0,
  JSON.stringify(hangInfo),
);

for (const d of [
  targetDir,
  crashDir,
  missingDir,
  cleanDir,
  pyDir,
  banditDir,
  banditErrDir,
  pipTargetDir,
  pipStubDir,
  twoDir,
  twoStub,
  junkDir,
  nullDir,
  setupDir,
  pyprojDir,
  pyprojStub,
  mixedStub,
  stderrStub,
  foldFindDir,
  foldFindStub,
  hangWork,
  hangStub,
]) {
  fs.rmSync(d, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
