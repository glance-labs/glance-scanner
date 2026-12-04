#!/usr/bin/env node
/**
 * `--repo` may generate a lockfile
 * inside the clone it is about to delete. `--path` may not. npm and git are
 * stubs, so nothing is cloned or installed.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stubs are POSIX scripts found through PATH.');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const SEMGREP_STUB = path.join(__dirname, 'helpers', 'semgrep-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1000)}`);
  }
}

const work = tmpDir('repo-lockfile');
const home = path.join(work, 'home');
const logPath = path.join(work, 'calls.jsonl');
const bin = path.join(work, 'bin');
fs.mkdirSync(home);
fs.mkdirSync(bin);

fs.writeFileSync(
  path.join(bin, 'git'),
  `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GLANCE_TOOL_LOG, JSON.stringify({ tool: 'git', args }) + '\\n');
if (args[0] !== 'clone') process.exit(1);
const dest = args[args.length - 1];
fs.mkdirSync(dest, { recursive: true });
fs.writeFileSync(path.join(dest, 'package.json'), '{"name":"cloned","version":"1.0.0"}\\n');
fs.writeFileSync(path.join(dest, 'app.js'), 'console.log(1)\\n');
process.exit(0);
`,
  { mode: 0o755 },
);

fs.writeFileSync(
  path.join(bin, 'npm'),
  `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GLANCE_TOOL_LOG, JSON.stringify({ tool: 'npm', args, cwd: process.cwd() }) + '\\n');
if (args[0] === 'install') {
  fs.writeFileSync('package-lock.json', '{"name":"cloned","lockfileVersion":3,"packages":{}}\\n');
  process.exit(0);
}
if (args[0] === 'audit') {
  process.stdout.write('{"vulnerabilities":{}}\\n');
  process.exit(0);
}
process.exit(1);
`,
  { mode: 0o755 },
);

function run(args, cwd) {
  fs.rmSync(logPath, { force: true });
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 30000,
    cwd,
    env: {
      ...process.env,
      PATH: [bin, SEMGREP_STUB, path.dirname(process.execPath), '/bin'].join(path.delimiter),
      HOME: home,
      USERPROFILE: home,
      GLANCE_TOOL_LOG: logPath,
      STUB_SEMGREP_LOG: logPath,
    },
  });
  const calls = fs.existsSync(logPath)
    ? fs
        .readFileSync(logPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
  return { status: r.status, out: r.stdout || '', err: r.stderr || '', calls };
}

const repo = run(['analyze', '--repo', 'https://github.com/example/fixture', '--json', '--fail-on', 'none'], work);
let report = null;
try {
  report = JSON.parse(repo.out);
} catch {}
const npmInstall = repo.calls.filter((c) => c.tool === 'npm' && c.args[0] === 'install');
const git = repo.calls.find((c) => c.tool === 'git');
const dest = git?.args[git.args.length - 1];
const npmEngine = report && (report.engines || []).find((e) => e.name === 'npm audit');
ok(
  '--repo with no lockfile exits 0 once the clone has one',
  repo.status === 0,
  `exit ${repo.status}\n${repo.out}\n${repo.err}`,
);
ok(
  '--repo generates the lockfile with --package-lock-only and --ignore-scripts',
  npmInstall.length === 1 &&
    npmInstall[0].args.includes('--package-lock-only') &&
    npmInstall[0].args.includes('--ignore-scripts') &&
    npmInstall[0].args.includes('--no-audit'),
  JSON.stringify(npmInstall),
);
ok(
  '--repo says the lockfile was generated in the clone',
  npmEngine && (npmEngine.warnings || []).some((w) => /generated inside the temporary clone/.test(w)),
  JSON.stringify(npmEngine),
);
ok('--repo deletes the clone', dest && !fs.existsSync(dest), dest);
ok(
  '--repo names the git host on the network list',
  report && (report.network || []).some((n) => n.tool === 'git clone' && /github\.com\/example\/fixture/.test(n.to)),
  JSON.stringify(report?.network),
);
ok(
  '--repo records the clone path as dir and the url as repo',
  report && report.dir === dest && report.repo === 'https://github.com/example/fixture',
  JSON.stringify({ dir: report?.dir, repo: report?.repo, dest }),
);

const owned = path.join(work, 'owned');
fs.mkdirSync(owned);
fs.writeFileSync(path.join(owned, 'package.json'), '{"name":"owned","version":"1.0.0"}\n');
fs.writeFileSync(path.join(owned, 'app.js'), 'console.log(1)\n');
const local = run(['analyze', '--path', owned, '--json', '--fail-on', 'none'], work);
const localInstall = local.calls.filter((c) => c.tool === 'npm' && c.args[0] === 'install');
ok('--path with no lockfile does not run npm install', localInstall.length === 0, JSON.stringify(local.calls));
ok('--path with no lockfile exits 2', local.status === 2, `exit ${local.status}\n${local.err}`);
let localReport = null;
try {
  localReport = JSON.parse(local.out);
} catch {}
ok(
  '--path records dir as that directory',
  localReport && localReport.dir === owned && !('repo' in localReport),
  JSON.stringify({ dir: localReport?.dir, owned }),
);

const kept = run(
  ['analyze', '--repo', 'https://github.com/example/fixture', '--keep-clone', '--json', '--fail-on', 'none'],
  work,
);
let keptReport = null;
try {
  keptReport = JSON.parse(kept.out);
} catch {}
const keptGit = kept.calls.find((c) => c.tool === 'git');
const keptDest = keptGit?.args[keptGit.args.length - 1];
ok(
  '--keep-clone leaves the clone at dir',
  kept.status === 0 &&
    keptDest &&
    keptReport &&
    keptReport.dir === keptDest &&
    keptReport.repo === 'https://github.com/example/fixture' &&
    fs.existsSync(path.join(keptDest, 'app.js')) &&
    kept.err.includes(`kept clone: ${keptDest}`),
  `exit ${kept.status}\n${kept.err}\n${JSON.stringify({ dir: keptReport?.dir, dest: keptDest })}`,
);
if (keptDest) fs.rmSync(keptDest, { recursive: true, force: true });

const stray = run(['analyze', '--path', owned, '--keep-clone', '--json', '--fail-on', 'none'], work);
ok(
  '--keep-clone without --repo exits 2 and clones nothing',
  stray.status === 2 && /--keep-clone applies to --repo/.test(stray.err) && !stray.calls.some((c) => c.tool === 'git'),
  `exit ${stray.status}\n${stray.err}\n${JSON.stringify(stray.calls)}`,
);

if (failures) process.exit(1);
