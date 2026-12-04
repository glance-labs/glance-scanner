#!/usr/bin/env node
// `analyze` scans dot-folders and never
// reports a file semgrep gave up on (Timeout, OutOfMemory) as clean. semgrep is
// replaced by tests/helpers/semgrep-stub, so this needs no network.
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const STUB_BIN = path.join(__dirname, 'helpers', 'semgrep-stub');
const DOTDIRS = path.join(__dirname, 'fixtures', 'dotdirs');
const { renderPath } = require('../dist/render-safe');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 600)}`);
  }
}
function glance(args, stubEnv = {}) {
  const env = { ...process.env, PATH: `${STUB_BIN}${path.delimiter}${process.env.PATH}`, ...stubEnv };
  return spawnSync('node', [CLI, ...args], { encoding: 'utf-8', env, timeout: 60000 });
}
function json(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}
function semgrepRun(report) {
  return (report?.engines || []).find((e) => /^semgrep/.test(e.name));
}

// The testmetest layout (harmless fixture: its init.js only prints a line), plus a
// .git and a node_modules that must stay skipped. Both hold the same marker text.
const root = tmpDir('coverage');
fs.cpSync(DOTDIRS, root, { recursive: true });
// Only .git and node_modules are skipped. A marker file such as pyvenv.cfg
// skips nothing, because anyone can plant one next to a payload in .vscode/.
const SCANNED_ENVS = ['.venv', '.worktrees/wt', '__pypackages__'];
for (const dir of ['.git', 'node_modules/dep', ...SCANNED_ENVS]) {
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, dir, 'hidden.js'), 'eval(".github/init.js")\n');
}
fs.writeFileSync(path.join(root, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
fs.writeFileSync(path.join(root, '.worktrees/wt', '.git'), 'gitdir: /elsewhere/repo/.git/worktrees/wt\n');
fs.mkdirSync(path.join(root, '.vscode', 'conda-meta'));
fs.writeFileSync(path.join(root, '.vscode', 'pyvenv.cfg'), 'home = /usr/bin\n');
const MARKERS = { STUB_SEMGREP_MATCH: 'eval(|.github/init.js' };
const flagged = (r) => new Set((json(r)?.findings || []).map((f) => path.relative(root, path.resolve(f.file))));

const dot = glance(['analyze', '--path', root, '--json', '--fail-on', 'none'], MARKERS);
const files = flagged(dot);
for (const f of ['.github/init.js', '.claude/settings.json', '.hermes/config.yaml']) {
  ok(`dot-folders: ${f} is scanned`, files.has(f), [...files].join(', ') || dot.stdout + dot.stderr);
}
ok(
  '.git and node_modules stay skipped',
  ![...files].some((f) => /^(\.git|node_modules)\//.test(f)),
  [...files].join(', '),
);
for (const d of SCANNED_ENVS) ok(`${d} is scanned`, files.has(`${d}/hidden.js`), [...files].join(', '));
ok('a planted pyvenv.cfg and conda-meta/ do not hide .vscode', files.has('.vscode/tasks.json'), [...files].join(', '));

// The report names what --exclude skipped. .git and node_modules are always
// skipped and documented, so naming them on every run is noise.
const human = glance(['analyze', '--path', root, '--fail-on', 'none', '--exclude', '.venv'], MARKERS);
ok(
  'the report names the directories --exclude skipped, and only those',
  /Skipped directories: "\.venv"\n/.test(human.stdout),
  human.stdout.slice(0, 600),
);
ok(
  'a scan with no --exclude prints no skipped-directories line',
  !/Skipped directories/.test(glance(['analyze', '--path', root, '--fail-on', 'none'], MARKERS).stdout),
);

const excluded = glance(['analyze', '--path', root, '--json', '--fail-on', 'none', '--exclude', '.vscode'], MARKERS);
ok(
  '--exclude skips the named directory',
  !flagged(excluded).has('.vscode/tasks.json') && flagged(excluded).has('.claude/settings.json'),
  [...flagged(excluded)].join(', '),
);

// A semgrep Timeout on the only file: listed as not scanned, never "Nothing found", exit 2.
const oneFileDir = tmpDir('timeout');
const timedOutFile = path.join(oneFileDir, 'init-large.js');
fs.writeFileSync(timedOutFile, 'console.log(1)\n');
const timedOut = glance(['analyze', '--file', timedOutFile], { STUB_SEMGREP_TIMEOUT: '3' });
ok('timeout: exit 2', timedOut.status === 2, `exit ${timedOut.status}\n${timedOut.stdout}${timedOut.stderr}`);
ok(
  'timeout: stderr says scan incomplete: <file> (semgrep Timeout on 3 rules)',
  timedOut.stderr.includes(`scan incomplete: "${timedOutFile}" (semgrep Timeout on 3 rules)`),
  timedOut.stderr,
);
ok('timeout: "Nothing found" is not printed', !/Nothing found/.test(timedOut.stdout), timedOut.stdout);
ok(
  'timeout: the verdict says the scan is incomplete',
  /Scan incomplete: 1 file not fully scanned/.test(timedOut.stdout),
  timedOut.stdout,
);

const timedOutJson = semgrepRun(
  json(glance(['analyze', '--file', timedOutFile, '--json'], { STUB_SEMGREP_TIMEOUT: '3' })),
);
const entry = timedOutJson?.incomplete_files?.[0];
ok(
  'timeout: --json lists the file under engines[].incomplete_files',
  entry && path.resolve(entry.file) === timedOutFile && entry.error === 'Timeout' && entry.rules === 3,
  JSON.stringify(timedOutJson),
);

// One of two files times out: the engine ran, the scan is still incomplete.
const twoFileDir = tmpDir('timeout');
fs.writeFileSync(path.join(twoFileDir, 'a.js'), 'console.log(1)\n');
fs.writeFileSync(path.join(twoFileDir, 'b.js'), 'console.log(2)\n');
const partial = glance(['analyze', '--path', twoFileDir], { STUB_SEMGREP_TIMEOUT: '1' });
ok(
  'partial timeout: exit 2 and no "Nothing found"',
  partial.status === 2 && !/Nothing found/.test(partial.stdout),
  `exit ${partial.status}\n${partial.stdout}`,
);
ok(
  'partial timeout: the report lists the file as not scanned',
  /not scanned: ".*a\.js" \(semgrep Timeout on 1 rule\)/.test(partial.stdout),
  partial.stdout,
);

const oom = glance(['analyze', '--file', timedOutFile, '--json'], { STUB_SEMGREP_OOM: '1' });
ok(
  'OutOfMemory (array-shaped type) is incomplete too',
  oom.status === 2 && semgrepRun(json(oom))?.incomplete_files?.[0]?.error === 'OutOfMemory',
  `exit ${oom.status}\n${oom.stdout}`,
);

const skippedLast = glance(['analyze', '--path', twoFileDir, '--allow-incomplete'], { STUB_SEMGREP_SKIP_LAST: '1' });
ok(
  'a skipped file is not summarised as "Nothing found"',
  !/Nothing found/.test(skippedLast.stdout),
  skippedLast.stdout,
);

const clean = glance(['analyze', '--path', twoFileDir]);
ok(
  'a complete clean scan still says "Nothing found" and exits 0',
  clean.status === 0 && /Nothing found/.test(clean.stdout),
  `exit ${clean.status}\n${clean.stdout}`,
);

// Every file timed out: semgrep ran, so the report names the Timeout, not a missing engine.
ok(
  'all timed out: the report says not scanned (Timeout), not "skipped everything"',
  /not scanned: ".*init-large\.js" \(semgrep Timeout on 3 rules\)/.test(timedOut.stdout) &&
    !/skipped everything|No static analysis engine/.test(timedOut.stdout),
  timedOut.stdout,
);

for (const spelling of ['.vscode/', './.vscode', '.v*', '**/.vscode']) {
  const r = glance(['analyze', '--path', root, '--json', '--fail-on', 'none', '--exclude', spelling], MARKERS);
  ok(
    `--exclude ${spelling} skips .vscode`,
    !flagged(r).has('.vscode/tasks.json') && flagged(r).has('.claude/settings.json'),
    [...flagged(r)].join(', '),
  );
}
const excludedJson = json(
  glance(['analyze', '--path', root, '--json', '--fail-on', 'none', '--exclude', '.venv'], MARKERS),
);
ok(
  '--json lists the directories --exclude skipped under skipped_dirs',
  JSON.stringify(excludedJson?.skipped_dirs) === '[".venv"]',
  JSON.stringify(excludedJson?.skipped_dirs),
);
ok(
  '--json has no camelCase skippedDirs key',
  excludedJson && !('skippedDirs' in excludedJson),
  Object.keys(excludedJson || {}).join(', '),
);

// A file name is attacker-written. Every path in a reason or warning is escaped (docs/agents/rendering.md).
const hostile = tmpDir('esc');
fs.writeFileSync(path.join(hostile, 'a.js'), 'console.log(1)\n');
fs.writeFileSync(path.join(hostile, 'z\x1b[31mred.js'), 'console.log(2)\n');
const someSkipped = glance(['analyze', '--path', hostile, '--allow-incomplete'], { STUB_SEMGREP_SKIP_LAST: '1' });
ok(
  'a skipped file name with a control character is escaped in the warning',
  !(someSkipped.stdout + someSkipped.stderr).includes('\x1b[31m'),
  JSON.stringify(someSkipped.stderr),
);
const allSkipped = glance(['analyze', '--file', path.join(hostile, 'z\x1b[31mred.js'), '--allow-incomplete'], {
  STUB_SEMGREP_SKIP_LAST: '1',
});
ok(
  'a skipped file name with a control character is escaped in the "skipped everything" reason',
  !(allSkipped.stdout + allSkipped.stderr).includes('\x1b[31m') &&
    /skipped everything/.test(allSkipped.stdout + allSkipped.stderr),
  JSON.stringify(allSkipped.stdout + allSkipped.stderr),
);
// Escaped once: the `scan incomplete:` line quotes the path the way the report does.
const skippedOnce = `First skipped: ${renderPath(path.join(hostile, 'z\x1b[31mred.js'))}`;
const incompleteLine = allSkipped.stderr.split('\n').find((l) => l.startsWith('scan incomplete: semgrep did not run'));
ok(
  'the "skipped everything" path is escaped once in the scan incomplete line',
  incompleteLine?.endsWith(skippedOnce),
  JSON.stringify(incompleteLine),
);

for (const d of [root, oneFileDir, twoFileDir, hostile]) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
