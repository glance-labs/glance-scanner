#!/usr/bin/env node
/**
 * Repo-relative paths for `--repo` scans. The clone in /tmp is deleted before
 * the reader acts, so an absolute clone path would tell them to open a file
 * that does not exist. The fixture paths are verbatim from a real
 * `--repo p-e-w/heretic` run, so this asserts the shape the tool produces.
 */

const path = require('node:path');
const { toRepoRelative } = require(path.join(__dirname, '..', 'dist', 'finding-paths'));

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
const HERETIC = [{ file: `${ROOT}/src/heretic/plugin.py`, line: 139 }];

ok(
  'P1  heretic source path becomes repo-relative',
  toRepoRelative(HERETIC[0].file, ROOT) === 'src/heretic/plugin.py',
  toRepoRelative(HERETIC[0].file, ROOT),
);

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

// An already-relative path must not be touched.
ok('P4  an already-relative path is unchanged', toRepoRelative('src/users.js', ROOT) === 'src/users.js');

ok('P5  missing input does not throw', toRepoRelative(undefined, ROOT) === '' && toRepoRelative('/a/b', '') === '/a/b');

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
