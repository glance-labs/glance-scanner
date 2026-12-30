#!/usr/bin/env node
/**
 * tools/release-prep.js bumps the version, dates the CHANGELOG's Unreleased
 * entries, and points SECURITY.md and the container guide at a stable release.
 * Seam: the script, run as a subprocess in a throwaway package. npm's `latest`
 * is passed in, so the test never reaches the registry.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const SCRIPT = path.join(__dirname, '..', 'tools', 'release-prep.js');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1200)}`);
  }
}

const CHANGELOG = `# Changelog

Notable changes. Newest first.

## Unreleased

### Fixed

**A fix (#1).** It matters.

## 2.0.1 — 2026-11-12

Older entry.
`;

const EMPTY = CHANGELOG.replace(/### Fixed\n\n\*\*A fix \(#1\)\.\*\* It matters\.\n\n/, '');

const SECURITY = `# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 1.5.x (latest) | ✅ |
| < 1.5   | ❌ |
`;

const GUIDE = `docker pull ghcr.io/o/glance-scanner:v1
docker run ghcr.io/o/glance-scanner:v1 scan --json
docker inspect ghcr.io/o/glance-scanner:v1.5.0 --raw
docker run ghcr.io/o/glance-scanner@sha256:<digest>
Images exist from 1.5.0 on. Pull ghcr.io/o/glance-scanner:v1.
uses: actions/checkout@v7.0.1
`;

function pkgDir(version, changelog = CHANGELOG) {
  const dir = tmpDir('release-prep');
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'demo-pkg', version }, null, 2)}\n`);
  const lock = {
    name: 'demo-pkg',
    version,
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: 'demo-pkg', version } },
  };
  fs.writeFileSync(path.join(dir, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog);
  fs.writeFileSync(path.join(dir, 'SECURITY.md'), SECURITY);
  fs.mkdirSync(path.join(dir, 'docs', 'guides'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/guides/docker.md'), GUIDE);
  return dir;
}

function prep(dir, ...args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', timeout: 30000 });
}

const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const versionOf = (dir, f) => JSON.parse(read(dir, f)).version;

console.log('release-prep: a minor or major release with an empty Unreleased is refused, and nothing is written');
for (const bump of ['minor', 'major']) {
  const dir = pkgDir('2.0.1', EMPTY);
  const r = prep(dir, bump, '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok(`${bump}: exits non-zero`, r.status !== 0, r.stdout + r.stderr);
  ok(
    `${bump}: says Unreleased is empty`,
    new RegExp(`Unreleased is empty: a ${bump} release`).test(r.stderr),
    r.stderr,
  );
  ok(`${bump}: package.json untouched`, versionOf(dir, 'package.json') === '2.0.1');
  ok(`${bump}: CHANGELOG untouched`, read(dir, 'CHANGELOG.md') === EMPTY);
}

console.log('release-prep: a patch with an empty Unreleased is prepared');
{
  const dir = pkgDir('2.0.1', EMPTY);
  const r = prep(dir, 'patch', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('exits 0', r.status === 0, r.stdout + r.stderr);
  ok('package.json is 2.0.2', versionOf(dir, 'package.json') === '2.0.2');
  ok('CHANGELOG has the 2.0.2 heading', /^## 2\.0\.2 — 2026-11-25$/m.test(read(dir, 'CHANGELOG.md')));
}

console.log('release-prep: an rc with an empty Unreleased is prepared, under an empty dated heading');
{
  const dir = pkgDir('3.0.0-rc.1', EMPTY);
  const r = prep(dir, '3.0.0-rc.2', '--npm-latest', '2.0.1', '--date', '2026-12-09');
  ok('exits 0', r.status === 0, r.stdout + r.stderr);
  ok('package.json is 3.0.0-rc.2', versionOf(dir, 'package.json') === '3.0.0-rc.2');
  const expected = `# Changelog

Notable changes. Newest first.

## Unreleased

## 3.0.0-rc.2 — 2026-12-09

## 2.0.1 — 2026-11-12

Older entry.
`;
  ok('CHANGELOG: an empty dated heading', read(dir, 'CHANGELOG.md') === expected, read(dir, 'CHANGELOG.md'));
}

console.log('release-prep: a patch bumps package.json and the lock file, and dates the Unreleased entries');
{
  const dir = pkgDir('2.0.1');
  const r = prep(dir, 'patch', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('exits 0', r.status === 0, r.stdout + r.stderr);
  ok('package.json is 2.0.2', versionOf(dir, 'package.json') === '2.0.2', read(dir, 'package.json'));
  const lock = JSON.parse(read(dir, 'package-lock.json'));
  ok('lock file is 2.0.2, top and root package', lock.version === '2.0.2' && lock.packages[''].version === '2.0.2');
  const expected = `# Changelog

Notable changes. Newest first.

## Unreleased

## 2.0.2 — 2026-11-25

### Fixed

**A fix (#1).** It matters.

## 2.0.1 — 2026-11-12

Older entry.
`;
  ok(
    'CHANGELOG: Unreleased empty, entries under the dated heading',
    read(dir, 'CHANGELOG.md') === expected,
    read(dir, 'CHANGELOG.md'),
  );
  ok('prints the new version', r.stdout.trim().split('\n').pop() === '2.0.2', r.stdout);
}

console.log('release-prep: a version that is not greater is refused, and nothing is written');
{
  const cases = [
    ['package.json', '2.0.1', ['2.0.1', '--npm-latest', 'none'], /not greater than package\.json's 2\.0\.1/],
    ['package.json, below', '2.0.1', ['2.0.0', '--npm-latest', 'none'], /not greater than package\.json's/],
    ["an rc below package.json's release", '2.1.0', ['2.1.0-rc.1', '--npm-latest', 'none'], /not greater/],
    ["npm's latest", '2.0.1', ['patch', '--npm-latest', '2.0.2'], /not greater than npm's latest 2\.0\.2/],
    ['not semver', '2.0.1', ['2.1', '--npm-latest', 'none'], /not patch, minor, major or \[v\]X\.Y\.Z/],
    ['a prerelease other than rc', '2.0.1', ['2.1.0-beta.1', '--npm-latest', 'none'], /not patch, minor, major/],
  ];
  for (const [label, from, args, message] of cases) {
    const dir = pkgDir(from);
    const r = prep(dir, ...args, '--date', '2026-11-25');
    ok(`${label}: refused`, r.status !== 0 && message.test(r.stderr), `status ${r.status}: ${r.stderr}`);
    ok(`${label}: nothing written`, versionOf(dir, 'package.json') === from && read(dir, 'CHANGELOG.md') === CHANGELOG);
  }
}

console.log("release-prep: an explicit version may carry the tag's v prefix");
{
  const dir = pkgDir('2.0.1');
  const r = prep(dir, 'v3.0.0-rc.1', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok(
    'v3.0.0-rc.1 from 2.0.1 writes 3.0.0-rc.1, without the v',
    r.status === 0 &&
      versionOf(dir, 'package.json') === '3.0.0-rc.1' &&
      /^## 3\.0\.0-rc\.1 — /m.test(read(dir, 'CHANGELOG.md')),
    r.stderr,
  );
}

console.log('release-prep: an rc, then its release, which takes in the rc entries');
{
  const dir = pkgDir('2.0.1');
  const rc = prep(dir, 'minor-rc.1', '--npm-latest', '2.0.1', '--date', '2026-11-20');
  ok(
    'minor-rc.1 from 2.0.1 is 2.1.0-rc.1',
    rc.status === 0 && versionOf(dir, 'package.json') === '2.1.0-rc.1',
    rc.stderr,
  );
  const rcNotes = prep(dir, 'notes', '2.1.0-rc.1');
  ok(
    'notes 2.1.0-rc.1 prints the rc entries',
    rcNotes.stdout === '### Fixed\n\n**A fix (#1).** It matters.\n',
    rcNotes.stdout,
  );
  fs.writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    read(dir, 'CHANGELOG.md').replace('## Unreleased\n', '## Unreleased\n\n### Added\n\n**A feature (#2).**\n'),
  );
  // npm's latest stays 2.0.1: an rc goes to `next`.
  const final = prep(dir, 'minor', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('minor from 2.1.0-rc.1 is 2.1.0', final.status === 0 && versionOf(dir, 'package.json') === '2.1.0', final.stderr);
  const expected = `# Changelog

Notable changes. Newest first.

## Unreleased

## 2.1.0 — 2026-11-25

### Added

**A feature (#2).**

### Fixed

**A fix (#1).** It matters.

## 2.0.1 — 2026-11-12

Older entry.
`;
  ok('the rc heading folds into the release', read(dir, 'CHANGELOG.md') === expected, read(dir, 'CHANGELOG.md'));
  const notes = prep(dir, 'notes', '2.1.0');
  ok(
    "notes 2.1.0 carries the rc's entries too",
    notes.status === 0 && notes.stdout.includes('**A feature (#2).**') && notes.stdout.includes('**A fix (#1).**'),
    notes.stdout + notes.stderr,
  );
}

console.log('release-prep: a release whose only entries are under its rc is not empty');
{
  const dir = pkgDir('2.0.1');
  prep(dir, '2.1.0-rc.1', '--npm-latest', 'none', '--date', '2026-11-20');
  const r = prep(dir, '2.1.0', '--npm-latest', 'none', '--date', '2026-11-25');
  ok('exits 0', r.status === 0, r.stderr);
  ok(
    'the entry moves under 2.1.0',
    /## 2\.1\.0 — 2026-11-25\n\n### Fixed\n\n\*\*A fix/.test(read(dir, 'CHANGELOG.md')),
  );
}

console.log('release-prep: a release merges its rc sections by heading, newest entry first');
{
  const changelog = `# Changelog

## Unreleased

### Odd

**An odd entry.**

### Added

**A feature in Unreleased.**

## 3.0.0-rc.2 — 2026-12-09

### Fixed

**A fix in rc.2.**

## 3.0.0-rc.1 — 2026-12-04

What rc.1 is for.

### Breaking

**A break in rc.1.**

### Fixed

**A fix in rc.1.** With detail
on two lines.

\`\`\`
~~~
### not a heading
\`\`\`

## 2.0.1 — 2026-11-12

Older entry.
`;
  const dir = pkgDir('3.0.0-rc.2', changelog);
  const r = prep(dir, 'v3.0.0', '--npm-latest', '2.0.1', '--date', '2026-12-10');
  ok('exits 0', r.status === 0, r.stdout + r.stderr);
  const expected = `# Changelog

## Unreleased

## 3.0.0 — 2026-12-10

What rc.1 is for.

### Breaking

**A break in rc.1.**

### Added

**A feature in Unreleased.**

### Fixed

**A fix in rc.2.**

**A fix in rc.1.** With detail
on two lines.

\`\`\`
~~~
### not a heading
\`\`\`

### Odd

**An odd entry.**

## 2.0.1 — 2026-11-12

Older entry.
`;
  ok(
    'one heading each in the fixed order, newest first, unknown heading last, fenced ### kept',
    read(dir, 'CHANGELOG.md') === expected,
    read(dir, 'CHANGELOG.md'),
  );
}

console.log('release-prep: an rc moves its Unreleased body as written, repeated headings included');
{
  const body = '### Fixed\n\n**One.**\n\n### Added\n\n**Two.**\n\n### Fixed\n\n**Three.**';
  const dir = pkgDir('2.0.1', CHANGELOG.replace(/### Fixed\n\n\*\*A fix \(#1\)\.\*\* It matters\./, body));
  const r = prep(dir, '2.1.0-rc.1', '--npm-latest', '2.0.1', '--date', '2026-12-10');
  ok('exits 0', r.status === 0, r.stderr);
  ok(
    'the body is unchanged',
    read(dir, 'CHANGELOG.md').includes(`## 2.1.0-rc.1 — 2026-12-10\n\n${body}\n`),
    read(dir, 'CHANGELOG.md'),
  );
}

console.log('release-prep: sections it does not move keep their text byte for byte');
{
  const odd = `${CHANGELOG}\n\n## 1.0.0 — 2026-01-01\nNo blank line after the heading.\n\n\n`;
  const dir = pkgDir('2.0.1', odd);
  prep(dir, 'patch', '--npm-latest', 'none', '--date', '2026-11-25');
  const after = read(dir, 'CHANGELOG.md');
  ok(
    'everything from 2.0.1 down is unchanged',
    after.endsWith(odd.slice(odd.indexOf('## 2.0.1'))),
    JSON.stringify(after),
  );
}

console.log('release-prep: a stable bump names the new version in SECURITY.md; an rc does not');
{
  const dir = pkgDir('2.0.1');
  const rc = prep(dir, '2.1.0-rc.1', '--npm-latest', '2.0.1', '--date', '2026-11-20');
  ok('rc exits 0', rc.status === 0, rc.stderr);
  ok('rc leaves SECURITY.md unchanged', read(dir, 'SECURITY.md') === SECURITY);
  const r = prep(dir, '2.1.0', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('release exits 0', r.status === 0, r.stderr);
  const after = read(dir, 'SECURITY.md');
  ok(
    'the table names 2.1.0',
    after.includes('| 2.1.0 (latest) | ✅ |') && after.includes('| < 2.1.0   | ❌ |') && !after.includes('1.5'),
    after,
  );
}

console.log('release-prep: a stable bump moves the image tags in the container guide; an rc does not');
{
  const guide = 'docs/guides/docker.md';
  const dir = pkgDir('2.0.1');
  prep(dir, '3.0.0-rc.1', '--npm-latest', '2.0.1', '--date', '2026-11-20');
  ok('rc leaves the guide unchanged', read(dir, guide) === GUIDE);
  const r = prep(dir, '3.0.0', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('release exits 0', r.status === 0, r.stderr);
  const expected = GUIDE.replaceAll('scanner:v1.5.0', 'scanner:v3.0.0')
    .replaceAll('scanner:v1 ', 'scanner:v3 ')
    .replace('scanner:v1\n', 'scanner:v3\n')
    .replace('scanner:v1.\n', 'scanner:v3.\n');
  ok('major and exact tags move, and nothing else does', read(dir, guide) === expected, read(dir, guide));
}

console.log('release-prep: a container guide with no image tag is refused, and nothing is written');
{
  const dir = pkgDir('2.0.1');
  fs.writeFileSync(path.join(dir, 'docs/guides/docker.md'), 'No tags.\n');
  const r = prep(dir, 'patch', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('exits non-zero', r.status !== 0, r.stdout + r.stderr);
  ok('says no image tag', /docker\.md has no image tag/.test(r.stderr), r.stderr);
  ok('package.json untouched', versionOf(dir, 'package.json') === '2.0.1');
  ok('SECURITY.md untouched', read(dir, 'SECURITY.md') === SECURITY);
  const rc = prep(dir, '2.1.0-rc.1', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('an rc, which changes no tag, is not refused', rc.status === 0, rc.stderr);
}

console.log('release-prep: a SECURITY.md table it cannot update is refused, and nothing is written');
{
  const dir = pkgDir('2.0.1');
  const broken = '# Security Policy\n\nNo table.\n';
  fs.writeFileSync(path.join(dir, 'SECURITY.md'), broken);
  const r = prep(dir, 'patch', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('exits non-zero', r.status !== 0, r.stdout + r.stderr);
  ok('says the table is missing', /supported-versions table/.test(r.stderr), r.stderr);
  ok('package.json untouched', versionOf(dir, 'package.json') === '2.0.1');
  ok('CHANGELOG untouched', read(dir, 'CHANGELOG.md') === CHANGELOG);
  ok('SECURITY.md untouched', read(dir, 'SECURITY.md') === broken);
}

console.log('release-prep: a missing SECURITY.md is refused, and nothing is written');
{
  const dir = pkgDir('2.0.1');
  fs.unlinkSync(path.join(dir, 'SECURITY.md'));
  const r = prep(dir, 'patch', '--npm-latest', '2.0.1', '--date', '2026-11-25');
  ok('exits non-zero', r.status !== 0, r.stdout + r.stderr);
  ok('says SECURITY.md is missing', /SECURITY\.md is missing/.test(r.stderr), r.stderr);
  ok('package.json untouched', versionOf(dir, 'package.json') === '2.0.1');
  ok('CHANGELOG untouched', read(dir, 'CHANGELOG.md') === CHANGELOG);
}

console.log('release-prep notes: prints a version section, and fails when there is none');
{
  const dir = pkgDir('2.0.1');
  const r = prep(dir, 'notes', '2.0.1');
  ok('prints the 2.0.1 body', r.status === 0 && r.stdout === 'Older entry.\n', JSON.stringify(r.stdout) + r.stderr);
  const tagged = prep(dir, 'notes', 'v2.0.1');
  ok(
    'v2.0.1, as the tag names it, prints the same body',
    tagged.status === 0 && tagged.stdout === r.stdout,
    tagged.stderr,
  );
  const missing = prep(dir, 'notes', '9.9.9');
  ok('no heading for 9.9.9: exits non-zero', missing.status !== 0 && /no "## 9\.9\.9 — " heading/.test(missing.stderr));
  const pattern = prep(dir, 'notes', '2.0.\\d');
  ok(
    'a version that is not X.Y.Z or X.Y.Z-rc.N is refused',
    pattern.status !== 0 && pattern.stdout === '' && /not X\.Y\.Z/.test(pattern.stderr),
    pattern.stdout + pattern.stderr,
  );
  const zero = prep(dir, 'notes', '2.0.1-rc.01');
  ok(
    'an rc number with a leading zero is refused, as semver does',
    zero.status !== 0 && zero.stdout === '' && /not X\.Y\.Z/.test(zero.stderr),
    zero.stderr,
  );
}

console.log('release-prep notes --summary: one unwrapped line per entry, linked to the full section');
{
  const changelog = `# Changelog

## Unreleased

## 3.0.0-rc.1 — 2026-12-04

What this release is for,
in two lines.

### Breaking

**A flag is removed, and the summary
keeps the whole bold sentence.** Its detail
stays in the CHANGELOG.

A second paragraph of detail.

\`\`\`

a fenced block with a blank line
**not an entry**
\`\`\`

**Another breaking change.**
- A detail bullet under it.

### Fixed

- **A bullet's bold sentence.** Its detail.
- A plain bullet
  that wraps.

### Internal

Prose with no entry, so the heading is left out.

## 2.0.1 — 2026-11-12

Older entry.
`;
  const dir = pkgDir('3.0.0-rc.1', changelog);
  const pkg = JSON.parse(read(dir, 'package.json'));
  pkg.repository = { type: 'git', url: 'git+https://github.com/acme/demo.git' };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const r = prep(dir, 'notes', 'v3.0.0-rc.1', '--summary');
  const expected = `## Changelog

Highlights. Each entry's full explanation is in [CHANGELOG.md](https://github.com/acme/demo/blob/v3.0.0-rc.1/CHANGELOG.md#300-rc1--2026-12-04).

What this release is for, in two lines.

### Breaking

- A flag is removed, and the summary keeps the whole bold sentence.
- Another breaking change.

### Fixed

- A bullet's bold sentence.
- A plain bullet that wraps.
`;
  ok('prints the summary', r.status === 0 && r.stdout === expected, r.stdout + r.stderr);
  const plain = prep(dir, 'notes', '3.0.0-rc.1');
  ok(
    'without --summary, still the full section',
    plain.status === 0 && /A second paragraph of detail/.test(plain.stdout),
  );
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo-pkg', version: '3.0.0-rc.1' }));
  const norepo = prep(dir, 'notes', '3.0.0-rc.1', '--summary');
  ok('no repository URL: exits non-zero', norepo.status !== 0 && /no GitHub repository URL/.test(norepo.stderr));
}

console.log('release-prep notes --summary: a section with no entries says so');
{
  const changelog = `# Changelog

## Unreleased

## 3.0.0-rc.2 — 2026-12-09

## 3.0.0-rc.1 — 2026-12-04

**An entry.**
`;
  const dir = pkgDir('3.0.0-rc.2', changelog);
  const pkg = JSON.parse(read(dir, 'package.json'));
  pkg.repository = { type: 'git', url: 'git+https://github.com/acme/demo.git' };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const r = prep(dir, 'notes', '3.0.0-rc.2', '--summary');
  ok(
    'prints the no-entries line',
    r.status === 0 && r.stdout === '## Changelog\n\nNo user-facing changes are listed for this version.\n',
    r.stdout + r.stderr,
  );
}

console.log('release-prep notes --summary: code spans, ~~~ fences, other list markers, CRLF');
{
  const changelog = `# Changelog

## 1.1.0 — 2026-12-05

### Fixed

**Match \`**/*.js\` globs.** Detail.

**An unclosed bold with ${'`a` '.repeat(30)}must not hang the parser.

~~~

**not an entry**
~~~

### Added

* **A star bullet.** Detail.
1. A numbered item.

## 1.0.0 — 2026-11-01

Older entry.
`.replace(/\n/g, '\r\n');
  const dir = pkgDir('1.1.0', changelog);
  const pkg = JSON.parse(read(dir, 'package.json'));
  pkg.repository = 'https://github.com/acme/demo';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const r = prep(dir, 'notes', '1.1.0', '--summary');
  const expected = `## Changelog

Highlights. Each entry's full explanation is in [CHANGELOG.md](https://github.com/acme/demo/blob/v1.1.0/CHANGELOG.md#110--2026-12-05).

### Fixed

- Match \`**/*.js\` globs.

### Added

- A star bullet.
- A numbered item.
`;
  ok('prints the summary', r.status === 0 && r.stdout === expected, r.stdout + r.stderr);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nrelease-prep: all passed');
