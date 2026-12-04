#!/usr/bin/env node
/**
 * Repo-relative paths for `--repo` scans. The clone in /tmp is deleted before
 * the reader acts, so an absolute clone path would tell them to open a file
 * that does not exist. The fixture paths are verbatim from a real
 * `--repo p-e-w/heretic` run, so this asserts the shape the tool produces.
 */

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { toRepoRelative, relativiseFindings, analyzeReportDir } = require(
  path.join(__dirname, '..', 'dist', 'finding-paths'),
);

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${detail}`);
  }
}

console.log('\nRepo-relative finding paths\n');

// Verbatim from the run recorded in the verdict-line PR.
const ROOT = '/tmp/glance-repo-1788292131946';
const HERETIC = [
  { file: `${ROOT}/src/heretic/reproduce.py`, line: 123 },
  { file: `${ROOT}/src/heretic/plugin.py`, line: 139 },
];

ok(
  'P1  heretic source path becomes repo-relative',
  toRepoRelative(HERETIC[1].file, ROOT) === 'src/heretic/plugin.py',
  toRepoRelative(HERETIC[1].file, ROOT),
);

ok(
  'P1b every heretic finding relativises',
  relativiseFindings(HERETIC, ROOT).every((f) => !f.file.startsWith('/tmp/')),
  JSON.stringify(relativiseFindings(HERETIC, ROOT).map((f) => f.file)),
);

ok('P1c the line number is untouched', relativiseFindings(HERETIC, ROOT)[0].line === 123);

ok(
  'P2  a package.json at the clone root relativises',
  toRepoRelative(`${ROOT}/package.json`, ROOT) === 'package.json',
  toRepoRelative(`${ROOT}/package.json`, ROOT),
);

// A path outside the clone keeps its absolute spelling. A `../../..` chain
// would be less useful than the truth.
ok(
  'P3  a path outside the clone is left alone',
  toRepoRelative('/etc/hosts', ROOT) === '/etc/hosts',
  toRepoRelative('/etc/hosts', ROOT),
);

ok('P3b the root itself is left alone', toRepoRelative(ROOT, ROOT) === ROOT, toRepoRelative(ROOT, ROOT));

// Already-relative paths are what `--path` produces, and must not be touched.
ok('P4  an already-relative path is unchanged', toRepoRelative('src/users.js', ROOT) === 'src/users.js');

ok('P5  missing input does not throw', toRepoRelative(undefined, ROOT) === '' && toRepoRelative('/a/b', '') === '/a/b');

ok('P5b a finding with no file is passed through', relativiseFindings([{ severity: 'HIGH' }], ROOT).length === 1);

// `dir` is where a relative analyze path resolves. A relative scan directory
// keeps the caller's spelling, so the base is the cwd. An absolute one is
// itself the directory the engines reported under.
ok(
  'P6  a relative scan directory resolves from the cwd',
  analyzeReportDir('sub') === process.cwd() && analyzeReportDir('.') === process.cwd(),
);
ok(
  'P6b an absolute scan directory is that directory',
  analyzeReportDir(ROOT) === ROOT && analyzeReportDir(`${ROOT}/src/..`) === ROOT,
);

console.log('\nanalyze and surfaces JSON record dir\n');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const STUB = path.join(__dirname, 'helpers', 'semgrep-stub');
function glance(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    cwd,
    timeout: 30000,
    env: { ...process.env, PATH: `${STUB}${path.delimiter}${process.env.PATH}`, STUB_SEMGREP_MATCH: 'MARK' },
  });
}
function reportOf(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}

const parent = tmpDir('report-dir');
const sub = path.join(parent, 'sub');
fs.mkdirSync(sub);
fs.writeFileSync(path.join(sub, 'a.js'), 'MARK\n');
fs.writeFileSync(path.join(parent, 'top.js'), 'MARK\n');
// The scan's process.cwd() is the physical path, which differs from `parent`
// when os.tmpdir() is under a symlink, as macOS's /var is. An absolute target keeps its spelling.
const realParent = fs.realpathSync(parent);
const realSub = path.join(realParent, 'sub');

const relPath = glance(['analyze', '--path', 'sub', '--json', '--fail-on', 'none'], parent);
const relJson = reportOf(relPath);
const relFile = relJson && (relJson.findings || []).find((f) => String(f.file).endsWith('a.js'));
ok(
  'relative --path: dir is the cwd, and the finding path resolves against it',
  relPath.status === 0 &&
    relJson &&
    relJson.dir === realParent &&
    !('repo' in relJson) &&
    relFile &&
    path.resolve(relJson.dir, relFile.file) === path.join(realSub, 'a.js') &&
    relFile.file === path.join('sub', 'a.js'),
  `exit ${relPath.status}\n${relPath.stdout.slice(0, 400)}\n${relPath.stderr.slice(0, 300)}`,
);

const absPath = glance(['analyze', '--path', sub, '--json', '--fail-on', 'none'], parent);
const absJson = reportOf(absPath);
ok(
  'absolute --path: dir is that directory',
  absPath.status === 0 && absJson && absJson.dir === sub,
  `exit ${absPath.status} dir=${absJson?.dir}`,
);

const relFileRun = glance(['analyze', '--file', path.join('sub', 'a.js'), '--json', '--fail-on', 'none'], parent);
const relFileJson = reportOf(relFileRun);
const named = relFileJson && (relFileJson.findings || []).find((f) => String(f.file).endsWith('a.js'));
ok(
  'relative --file: dir is the cwd, and the path is the one that was given',
  relFileRun.status === 0 &&
    relFileJson &&
    relFileJson.dir === realParent &&
    named &&
    named.file === path.join('sub', 'a.js') &&
    path.resolve(relFileJson.dir, named.file) === path.join(realSub, 'a.js'),
  `exit ${relFileRun.status} file=${named?.file} dir=${relFileJson?.dir}`,
);

const absFile = glance(['analyze', '--file', path.join(sub, 'a.js'), '--json', '--fail-on', 'none'], parent);
const absFileJson = reportOf(absFile);
ok(
  "absolute --file: dir is the file's directory",
  absFile.status === 0 && absFileJson && absFileJson.dir === sub,
  `exit ${absFile.status} dir=${absFileJson?.dir}`,
);

const human = glance(['analyze', '--path', '.', '--fail-on', 'none'], parent);
ok(
  'the text report names the same dir',
  human.status === 0 && human.stdout.includes(`dir ${realParent}\n`),
  human.stdout.slice(0, 300),
);

const noTarget = glance(['analyze', '--json', '--fail-on', 'none'], parent);
const noTargetJson = reportOf(noTarget);
ok(
  'no target: the same scan as --path ., and dir is the cwd',
  noTarget.status === 0 &&
    noTargetJson &&
    noTargetJson.dir === realParent &&
    (noTargetJson.findings || []).some((f) => f.file === 'top.js'),
  `exit ${noTarget.status} dir=${noTargetJson?.dir}\n${noTarget.stderr.slice(0, 300)}`,
);

const invPath = path.join(parent, 'inventory.json');
fs.writeFileSync(invPath, JSON.stringify({ schema: 1, code_files: [{ path: 'top.js' }] }));
const inv = glance(['analyze', '--inventory', invPath, '--json', '--fail-on', 'none'], parent);
const invJson = reportOf(inv);
ok(
  'analyze --inventory records neither dir nor repo',
  inv.status === 0 && invJson && !('dir' in invJson) && !('repo' in invJson),
  `exit ${inv.status} keys=${invJson && Object.keys(invJson).join(',')}`,
);

const surf = glance(['surfaces', '--dir', 'sub', '--json', '--fail-on', 'none'], parent);
const surfJson = reportOf(surf);
ok(
  'surfaces --dir: dir is the resolved walk, same field',
  surf.status === 0 && surfJson && surfJson.dir === realSub,
  `exit ${surf.status} dir=${surfJson?.dir}`,
);

console.log('\nanalyze ids are relative to dir\n');

// One project at two depths: the same finding must get the same id, and `file`
// stays as typed.
const twins = [tmpDir('id-a'), path.join(tmpDir('id-b'), 'elsewhere', 'deep')].map((base) => {
  const proj = path.join(base, 'proj');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'src', 'app.js'), 'MARK\n');
  return fs.realpathSync(proj);
});
const idsOf = (json) => (json?.findings || []).map((f) => f.id).sort();
const [runA, runB] = twins.map((proj) =>
  reportOf(glance(['analyze', '--path', proj, '--json', '--fail-on', 'none'], parent)),
);
ok(
  'absolute --path in two checkouts: both ids are src%2Fapp.js:1',
  JSON.stringify(idsOf(runA)) === '["src%2Fapp.js:1"]' && JSON.stringify(idsOf(runB)) === '["src%2Fapp.js:1"]',
  `${idsOf(runA)} | ${idsOf(runB)}`,
);
ok(
  'absolute --path: file is still the absolute path as typed',
  runA?.findings?.[0]?.file === path.join(twins[0], 'src', 'app.js'),
  runA?.findings?.[0]?.file,
);
const fromRoot = reportOf(glance(['analyze', '--json', '--fail-on', 'none'], twins[0]));
ok(
  'run from the root with no --path: src%2Fapp.js:1, as before',
  JSON.stringify(idsOf(fromRoot)) === '["src%2Fapp.js:1"]' && fromRoot.findings[0].file === path.join('src', 'app.js'),
  `${idsOf(fromRoot)} file=${fromRoot?.findings?.[0]?.file}`,
);
const absFileId = reportOf(
  glance(['analyze', '--file', path.join(twins[1], 'src', 'app.js'), '--json', '--fail-on', 'none'], parent),
);
ok(
  "absolute --file: the id is relative to the file's directory",
  JSON.stringify(idsOf(absFileId)) === '["app.js:1"]',
  idsOf(absFileId),
);
ok(
  'relative --path from the parent keeps the typed prefix, by design',
  JSON.stringify(idsOf(relJson)) === `["${encodeURIComponent('sub/a.js')}:1"]`,
  idsOf(relJson),
);
const invAbs = path.join(parent, 'inventory-abs.json');
fs.writeFileSync(invAbs, JSON.stringify({ schema: 1, code_files: [{ path: path.join(twins[0], 'src', 'app.js') }] }));
const invAbsJson = reportOf(glance(['analyze', '--inventory', invAbs, '--json', '--fail-on', 'none'], parent));
ok(
  '--inventory has no dir, so its ids keep the path as written',
  JSON.stringify(idsOf(invAbsJson)) ===
    `["${encodeURIComponent(path.join(twins[0], 'src', 'app.js').replace(/\\/g, '/'))}:1"]`,
  idsOf(invAbsJson),
);

// SARIF's glanceFindingId/v1 is relative to the source root (cwd), not to dir,
// and must not move: from the parent of both checkouts it keeps the `proj/` part.
const twinParent = path.dirname(twins[0]);
const sarifRun = glance(['analyze', '--path', twins[0], '--sarif', '--fail-on', 'none'], twinParent);
const sarifIds = (reportOf(sarifRun)?.runs?.[0]?.results || []).map((r) => r.properties['glance/id']);
ok(
  'SARIF with cwd != dir: glanceFindingId/v1 is proj%2Fsrc%2Fapp.js:1, as on main',
  JSON.stringify(sarifIds) === '["proj%2Fsrc%2Fapp.js:1"]',
  `${sarifIds} exit ${sarifRun.status} ${sarifRun.stderr.slice(0, 200)}`,
);

console.log('\nThe id file part, unit rows\n');

const { FindingsDeduplicator } = require(path.join(__dirname, '..', 'dist', 'deduplicator'));
const idFor = (file, root, extra = {}) =>
  new FindingsDeduplicator().deduplicate(
    [{ tool: 'semgrep', severity: 'WARNING', message: 'm', file, ...extra }],
    root,
  )[0].id;
const ID_ROWS = [
  ['absolute file under dir', idFor('/w/proj/src/app.js', '/w/proj', { line: 7 }), 'src%2Fapp.js:7'],
  ['relative file stays as typed', idFor('src/app.js', '/w/proj', { line: 7 }), 'src%2Fapp.js:7'],
  [
    'no root (--inventory) stays as typed',
    idFor('/w/proj/src/app.js', undefined, { line: 7 }),
    '%2Fw%2Fproj%2Fsrc%2Fapp.js:7',
  ],
  ['file outside dir stays absolute', idFor('/etc/app.js', '/w/proj', { line: 7 }), '%2Fetc%2Fapp.js:7'],
  [
    'no-line dependency hit',
    idFor('/w/proj/package.json', '/w/proj', {
      tool: 'npm-audit',
      category: 'vulnerable_dependency',
      details: { name: 'lodash' },
    }),
    'package.json::vulnerable_dependency:lodash',
  ],
];
for (const [label, got, want] of ID_ROWS) ok(`${label}: ${want}`, got === want, got);

const WIN_ROWS = [
  ['win32, same drive, different case', 'c:\\W\\Proj\\src\\app.js', 'src\\app.js'],
  ['win32, same drive, outside root', 'C:\\etc\\x.js', 'C:\\etc\\x.js'],
  ['win32, other drive', 'D:\\other\\x.js', 'D:\\other\\x.js'],
];
for (const [label, file, want] of WIN_ROWS) {
  const got = toRepoRelative(file, 'C:\\w\\proj', path.win32);
  ok(`${label}: ${want}`, got === want, got);
}

console.log(`\n  finding-paths: ${failures} failure(s)\n`);
process.exit(failures > 0 ? 1 : 0);
