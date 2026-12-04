/**
 * What the runners of `glance-scanner surfaces` share: the CLI run, with every
 * report passed through the scanned invariant, optionally under the fs
 * spy, temp trees, and the PASS/FAIL tally that sets the runner's exit code.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./tmp-dir');
const { checkScanned } = require('./scanned-invariant');

const CLI = path.join(__dirname, '..', '..', 'dist', 'cli.js');
const FS_SPY = path.join(__dirname, 'fs-spy.js');
const FIXTURES = path.join(__dirname, '..', 'fixtures', 'autorun');

let failures = 0;
/** Print one PASS or FAIL line; a FAIL is counted and fails the runner at `finish`. */
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 600)}`);
  }
}

/** Print the tally and exit 1 if any check failed. */
function finish(name) {
  if (failures) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log(`\n${name}: all passed`);
}

/** A copy of tests/fixtures/autorun/<name> in a temp folder. */
function copyFixture(name) {
  const dir = tmpDir(`autorun-${name}`);
  fs.cpSync(path.join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

/** Run `surfaces --dir <dir>`; the JSON report, if any, must pass the scanned invariant. */
function surfaces(dir, extra = [], env = {}) {
  const r = spawnSync('node', [CLI, 'surfaces', '--dir', dir, ...extra], {
    encoding: 'utf-8',
    timeout: 30000,
    env: { ...process.env, ...env },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  checkScanned(report, dir);
  return { report, out: (r.stdout || '') + (r.stderr || ''), status: r.status };
}

/** Run `surfaces` under the fs spy; `calls` holds each logged [op, path, ...] fs call. */
function spiedSurfaces(args, opts) {
  const spyLog = path.join(tmp('spy'), 'fs.log');
  const r = spawnSync('node', ['--require', FS_SPY, CLI, 'surfaces', ...args], {
    encoding: 'utf-8',
    timeout: 30000,
    ...opts,
    env: { ...process.env, ...(opts.env || {}), FS_SPY_LOG: spyLog },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  checkScanned(report, args.join(' '));
  const calls = (fs.existsSync(spyLog) ? fs.readFileSync(spyLog, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'));
  return { report, out: (r.stdout || '') + (r.stderr || ''), status: r.status, calls };
}

/** A finding's path relative to `dir`, with `/`. */
const rel = (dir, f) => path.relative(dir, f.path).split(path.sep).join('/');

/** A new empty temp folder. */
function tmp(tag) {
  // realpathSync, because the scanner reports canonical paths. On macOS
  // os.tmpdir() is a symlink into /private/var, so an unresolved base turns
  // every path.relative into a ../../private chain.
  return tmpDir(`autorun-${tag}`, { real: true });
}

/** Write each `name: body` of `files` below `dir`, making folders as needed. */
function writeTree(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
}

/**
 * A `surfaces` run of a tree that holds many independent rows, seen from one row's
 * folder: only the findings with a path below `dir`, each keeping only the paths below it.
 * Identical files in other rows are merged into one finding, so `also_in` and `occurrences`
 * are cut down to this row too.
 */
function below(r, dir) {
  const inside = (p) => {
    const fromDir = path.relative(dir, p);
    return !fromDir.startsWith('..') && !path.isAbsolute(fromDir);
  };
  const findings = (r.report?.findings || []).flatMap((f) => {
    const paths = [f.path, ...(f.also_in || [])].filter(inside);
    if (!paths.length) return [];
    const { occurrences, ...rest } = f;
    const row = { ...rest, path: paths[0], also_in: paths.slice(1) };
    return [paths.length > 1 ? { ...row, occurrences: paths.length } : row];
  });
  return { ...r, report: r.report && { ...r.report, findings } };
}

module.exports = { CLI, FIXTURES, ok, finish, copyFixture, surfaces, spiedSurfaces, rel, tmp, writeTree, below };
