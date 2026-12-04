#!/usr/bin/env node
/**
 * Known-malicious npm names are CRITICAL
 * from the manifest or any lockfile alone, offline, with no advisory needed.
 *
 * Fixtures are stored as `*.fixture` and copied into a temp dir under their real
 * names, so nothing here is a manifest a dependency graph or `npm install` reads.
 * The names are strings; no package is downloaded. npm and semgrep are stubs.
 * CLI lockfile cases use one transitive seed per format. The all-17 matrix
 * below is generated synthetic text for the readers, not producer lockfiles.
 */
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const FIXTURES = path.join(__dirname, 'fixtures', 'denylist');
const STUBS = path.join(__dirname, 'helpers', 'denylist-stubs');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 600)}`);
  }
}

function fixtureTree(name) {
  const dir = tmpDir(`denylist-${name}`);
  for (const file of fs.readdirSync(path.join(FIXTURES, name))) {
    fs.copyFileSync(path.join(FIXTURES, name, file), path.join(dir, file.replace(/\.fixture$/, '')));
  }
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = 1;\n');
  return dir;
}

function analyze(dir, extraArgs = [], env = {}) {
  const r = spawnSync('node', [CLI, 'analyze', '--path', dir, '--json', ...extraArgs], {
    encoding: 'utf-8',
    timeout: 30000,
    // No proxy and a bogus registry: any network attempt fails instead of succeeding quietly.
    env: {
      ...process.env,
      PATH: `${STUBS}${path.delimiter}${process.env.PATH}`,
      npm_config_registry: 'http://127.0.0.1:9/',
      ...env,
    },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  return { report, out: (r.stdout || '') + (r.stderr || ''), status: r.status };
}

function denylisted(report) {
  return (report?.findings || []).filter((f) => f.category === 'known_malicious_package');
}

const CAMPAIGN_NAMES = [
  'data-pipeline-testmetest',
  'event-bus-lite-testmetest',
  'event-emitter-testmetest',
  'log-rotate-testmetest',
  'log-sink-testmetest',
  'net-codec-testmetest',
  'npm-publish-testmetest',
  'pixel-map-testmetest',
  'retry-utils-testmetest',
  'test-brotli-testmetest',
  'test-brotli2-testmetest',
  'path-stream-utils-testmetest',
  '@iobandamwer/cache-helper',
  '@iobandamwer/native-helper',
  '@testsecuiitytestme/cache-helper',
  'net-health-checker',
  'pkg-runtime',
];

// 1. package.json alone: every campaign name, no lockfile, no network.
{
  const dir = fixtureTree('manifest');
  const { report, out } = analyze(dir);
  const hits = denylisted(report);
  const names = new Set(hits.map((f) => f.details?.name));
  for (const name of CAMPAIGN_NAMES) {
    const f = hits.find((h) => h.details?.name === name);
    ok(`manifest only: ${name} is CRITICAL`, f && String(f.severity).toLowerCase() === 'critical', out);
  }
  ok(
    'manifest only: one finding per name, nothing extra',
    hits.length === CAMPAIGN_NAMES.length && names.size === hits.length,
    JSON.stringify([...names]),
  );
  const engine = (report?.engines || []).find((e) => e.name === 'malicious-package denylist');
  ok('manifest only: the denylist engine ran', engine && engine.ran === true, JSON.stringify(report?.engines));
  const sample = hits.find((h) => h.details?.name === 'npm-publish-testmetest');
  ok(
    'manifest only: the finding names its source',
    sample && /research\.jfrog\.com/.test(sample.message) && sample.details.pattern === '*-testmetest',
    JSON.stringify(sample),
  );
}

// 2. Each lockfile format: the bad name appears only transitively, never in package.json.
const LOCKFILE_CASES = [
  ['package-lock', 'package-lock.json (v3, nested)', 'retry-utils-testmetest'],
  ['shrinkwrap-v1', 'npm-shrinkwrap.json (v1)', 'npm-publish-testmetest'],
  ['yarn-classic', 'yarn.lock (classic), glob on a new scoped name', '@iobandamwer/anything-new'],
  ['yarn-berry', 'yarn.lock (berry)', 'pkg-runtime'],
  ['pnpm', 'pnpm-lock.yaml (v9)', '@testsecuiitytestme/cache-helper'],
  ['bun', 'bun.lock', 'net-health-checker'],
];
for (const [fixture, label, name] of LOCKFILE_CASES) {
  const { report, out } = analyze(fixtureTree(fixture));
  const hits = denylisted(report);
  ok(
    `${label}: transitive ${name} is CRITICAL`,
    hits.length === 1 && hits[0].details?.name === name && String(hits[0].severity).toLowerCase() === 'critical',
    out,
  );
}

// 3. Negative: a clean tree has no denylist finding, and no manifest means not applicable.
{
  const { report, out } = analyze(fixtureTree('clean'));
  ok('clean: no denylist finding', report && denylisted(report).length === 0, out);
  const bare = tmpDir('denylist-bare');
  fs.writeFileSync(path.join(bare, 'index.js'), 'module.exports = 1;\n');
  const r = analyze(bare);
  const engine = (r.report?.engines || []).find((e) => e.name === 'malicious-package denylist');
  const { DENYLIST_NOT_APPLICABLE } = require(path.join(ROOT, 'dist', 'package-denylist'));
  ok(
    'no manifest: engine is not applicable, not failed',
    engine && engine.ran === false && engine.reason === DENYLIST_NOT_APPLICABLE,
    JSON.stringify(r.report?.engines),
  );
  const lockOnly = tmpDir('denylist-lockonly');
  fs.writeFileSync(path.join(lockOnly, 'yarn.lock'), 'safe-dep@1.0.0:\n  version "1.0.0"\n');
  const lockOnlyRun = analyze(lockOnly);
  const lockOnlyEngine = (lockOnlyRun.report?.engines || []).find((e) => e.name === 'malicious-package denylist');
  ok(
    'lockfile only: engine runs without package.json',
    lockOnlyEngine && lockOnlyEngine.ran === true,
    JSON.stringify(lockOnlyRun.report?.engines),
  );
}

// 4. --denylist adds entries; a malformed file is an error, not a silent pass.
{
  const dir = fixtureTree('clean');
  const extra = path.join(dir, 'extra-denylist.json');
  fs.writeFileSync(
    extra,
    JSON.stringify({ entries: [{ pattern: 'safe-*', source: 'https://example.invalid/advisory' }] }),
  );
  const { report, out } = analyze(dir, ['--denylist', extra]);
  const hits = denylisted(report);
  ok(
    '--denylist: a user glob flags a name the shipped list does not',
    hits.length === 1 && hits[0].details?.name === 'safe-dep',
    out,
  );
  const bad = path.join(dir, 'bad-denylist.json');
  fs.writeFileSync(bad, '{"entries": [{"source": "x"}]}');
  const r = analyze(dir, ['--denylist', bad]);
  ok('--denylist: an entry with no pattern is rejected', r.status !== 0 && /needs a "pattern"/.test(r.out), r.out);
  const broken = path.join(dir, 'broken-denylist.json');
  fs.writeFileSync(broken, '{');
  const parsed = analyze(dir, ['--denylist', broken]);
  ok('--denylist: invalid JSON is rejected', parsed.status !== 0 && /--denylist/.test(parsed.out), parsed.out);
  const overlap = path.join(dir, 'overlap-denylist.json');
  fs.writeFileSync(
    overlap,
    JSON.stringify({ entries: [{ pattern: 'npm-publish-testmetest', source: 'https://example.invalid/override' }] }),
  );
  const manifest = fixtureTree('manifest');
  const overlapped = analyze(manifest, ['--denylist', overlap]);
  const pub = denylisted(overlapped.report).find((f) => f.details?.name === 'npm-publish-testmetest');
  ok(
    '--denylist: shipped pattern wins attribution over an overlapping extra entry',
    pub && /research\.jfrog\.com/.test(pub.message) && !/example\.invalid/.test(pub.message),
    JSON.stringify(pub),
  );
  const versionDir = tmpDir('denylist-npmver');
  fs.writeFileSync(
    path.join(versionDir, 'package.json'),
    JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'safe-dep': '1.0.0' } }),
  );
  fs.writeFileSync(path.join(versionDir, 'yarn.lock'), '"safe-dep@npm:^1.0.0":\n  version "1.0.0"\n');
  const versionExtra = path.join(versionDir, 'star-version.json');
  fs.writeFileSync(
    versionExtra,
    JSON.stringify({ entries: [{ pattern: '^*', source: 'https://example.invalid/version-token' }] }),
  );
  const versionRun = analyze(versionDir, ['--denylist', versionExtra]);
  ok(
    '--denylist: a version-token glob does not fire on npm:^1.0.0',
    versionRun.report && denylisted(versionRun.report).length === 0,
    versionRun.out,
  );
  const preDir = tmpDir('denylist-prerelease');
  fs.writeFileSync(path.join(preDir, 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(
    path.join(preDir, 'package.json'),
    JSON.stringify({
      name: 'x',
      version: '1.0.0',
      dependencies: { 'safe-dep': '1.0.0-testmetest' },
    }),
  );
  fs.writeFileSync(path.join(preDir, 'yarn.lock'), '"safe-dep@npm:1.0.0-testmetest":\n  version "1.0.0-testmetest"\n');
  const preRun = analyze(preDir);
  ok(
    'yarn berry prerelease 1.0.0-testmetest is not a denylist hit',
    preRun.report && denylisted(preRun.report).length === 0,
    preRun.out,
  );
}

// Digit-leading and v+digit names are packages, not version tokens.
{
  function aliasTree(kind, name) {
    const dir = tmpDir(`denylist-${kind}`);
    fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = 1;\n');
    if (kind === 'manifest') {
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'x',
          version: '1.0.0',
          dependencies: { safe: `npm:${name}@1.0.0` },
        }),
      );
    } else {
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'x',
          version: '1.0.0',
          dependencies: { safe: '1.0.0' },
        }),
      );
      fs.writeFileSync(path.join(dir, 'yarn.lock'), `"safe@npm:${name}@1.0.0":\n  version "1.0.0"\n`);
    }
    return dir;
  }
  for (const name of ['123-testmetest', 'v2-testmetest']) {
    const manifest = analyze(aliasTree('manifest', name));
    const manifestHit = denylisted(manifest.report).find((f) => f.details?.name === name);
    ok(
      `manifest alias npm:${name}: shipped glob is CRITICAL`,
      manifestHit &&
        String(manifestHit.severity).toLowerCase() === 'critical' &&
        manifestHit.details.pattern === '*-testmetest',
      manifest.out,
    );
    const lock = analyze(aliasTree('lock', name));
    const lockHit = denylisted(lock.report).find((f) => f.details?.name === name);
    ok(
      `lock descriptor npm:${name}: shipped glob is CRITICAL`,
      lockHit && String(lockHit.severity).toLowerCase() === 'critical' && lockHit.details.pattern === '*-testmetest',
      lock.out,
    );
  }
  const scopedDir = tmpDir('denylist-scoped');
  fs.writeFileSync(path.join(scopedDir, 'index.js'), 'module.exports = 1;\n');
  fs.writeFileSync(
    path.join(scopedDir, 'package.json'),
    JSON.stringify({
      name: 'x',
      version: '1.0.0',
      dependencies: { safe: '1.0.0' },
    }),
  );
  fs.writeFileSync(path.join(scopedDir, 'yarn.lock'), '"safe@npm:@iobandamwer/cache-helper":\n  version "1.0.0"\n');
  const scopedLock = analyze(scopedDir);
  const scopedHit = denylisted(scopedLock.report).find((f) => f.details?.name === '@iobandamwer/cache-helper');
  ok(
    'lock descriptor npm:@scope/pkg without @version: shipped glob is CRITICAL',
    scopedHit &&
      String(scopedHit.severity).toLowerCase() === 'critical' &&
      scopedHit.details.pattern === '@iobandamwer/*',
    scopedLock.out,
  );
}

// 4b. Root-only manifests: a nested workspace package.json and a bun.lockb are not read.
{
  const dir = fixtureTree('clean');
  fs.mkdirSync(path.join(dir, 'packages', 'evil'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'packages', 'evil', 'package.json'),
    JSON.stringify({
      name: 'evil-workspace',
      dependencies: { 'npm-publish-testmetest': '1.0.0' },
    }),
  );
  const nested = analyze(dir);
  ok('nested workspace package.json is not read', nested.report && denylisted(nested.report).length === 0, nested.out);
  fs.writeFileSync(path.join(dir, 'bun.lockb'), 'npm-publish-testmetest');
  const binary = analyze(dir);
  ok('binary bun.lockb is not read', binary.report && denylisted(binary.report).length === 0, binary.out);
  fs.writeFileSync(
    path.join(dir, 'bun.lock'),
    '{\n  // jsonc\n  "lockfileVersion": 1,\n  "packages": {\n    "x": ["npm-publish-testmetest@1.0.0", "", {}, "sha512-aa"],\n  },\n}\n',
  );
  const commented = analyze(dir);
  const bunEngine = (commented.report?.engines || []).find((e) => e.name === 'malicious-package denylist');
  ok(
    'bun.lock with comments and trailing commas is read',
    denylisted(commented.report).some((f) => f.details?.name === 'npm-publish-testmetest') &&
      !(bunEngine?.warnings || []).length,
    JSON.stringify(bunEngine),
  );
}

// 4c. A malformed lockfile is a warning, not a finding and not a silent skip of the engine.
{
  const dir = fixtureTree('clean');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{');
  const { report, out } = analyze(dir);
  const engine = (report?.engines || []).find((e) => e.name === 'malicious-package denylist');
  ok('malformed lockfile: engine still ran', engine && engine.ran === true, JSON.stringify(report?.engines));
  ok(
    'malformed lockfile: parse warning names the file',
    engine && (engine.warnings || []).some((w) => /could not parse/.test(w) && /package-lock\.json/.test(w)),
    JSON.stringify(engine),
  );
  ok('malformed lockfile: no denylist finding invented', report && denylisted(report).length === 0, out);
}

// 5. A name npm audit also flags is reported once, carrying the advisory.
{
  const dir = fixtureTree('package-lock');
  const audit = JSON.stringify({
    vulnerabilities: {
      'retry-utils-testmetest': {
        name: 'retry-utils-testmetest',
        severity: 'critical',
        range: '*',
        fixAvailable: false,
        via: [
          {
            title: 'Malware in retry-utils-testmetest',
            url: 'https://github.com/advisories/GHSA-test-only',
            range: '*',
          },
        ],
      },
    },
  });
  const { report, out } = analyze(dir, [], { STUB_NPM_AUDIT: audit });
  const all = (report?.findings || []).filter((f) => /retry-utils-testmetest/.test(f.message));
  ok(
    'npm audit overlap: one finding for the package',
    all.length === 1 && all[0].category === 'known_malicious_package',
    out,
  );
  ok(
    'npm audit overlap: the advisory is kept on it',
    all[0] && JSON.stringify(all[0].details?.advisories || '').includes('GHSA-test-only'),
    JSON.stringify(all[0]?.details),
  );
}

// 6. Unit: glob matching and npm: aliases.
{
  const { globMatches, packageNamesIn, runDenylist, loadDenylist } = require(
    path.join(ROOT, 'dist', 'package-denylist'),
  );
  ok('glob: scoped wildcard matches any name in the scope', globMatches('@iobandamwer/*', '@iobandamwer/anything-new'));
  ok('glob: suffix wildcard does not match a lookalike', !globMatches('*-testmetest', 'testmetest-utils'));
  ok('glob: a dot in a pattern is literal', !globMatches('a.b', 'axb'));
  const aliased = packageNamesIn(
    'package.json',
    JSON.stringify({ dependencies: { harmless: 'npm:pixel-map-testmetest@0.0.1' } }),
  );
  const pnpmOld = packageNamesIn(
    'pnpm-lock.yaml',
    'lockfileVersion: 5.4\npackages:\n  /log-sink-testmetest/1.0.1:\n    dev: false\n  /@iobandamwer/native-helper/0.0.2:\n    dev: false\n',
  );
  ok(
    'pnpm v5: /name/version keys',
    pnpmOld.includes('log-sink-testmetest') && pnpmOld.includes('@iobandamwer/native-helper'),
    JSON.stringify(pnpmOld),
  );
  const pnpmV6 = packageNamesIn(
    'pnpm-lock.yaml',
    "lockfileVersion: '6.0'\npackages:\n  /net-codec-testmetest@1.0.1(safe-dep@1.0.0):\n    dev: false\n",
  );
  ok(
    'pnpm v6: /name@version(peer) keys',
    pnpmV6.includes('net-codec-testmetest') && !pnpmV6.includes('safe-dep'),
    JSON.stringify(pnpmV6),
  );
  // pnpm 10 writes config dependencies and the project as two YAML documents.
  const pnpmTwoDocs = packageNamesIn(
    'pnpm-lock.yaml',
    "---\nlockfileVersion: '9.0'\npackages:\n  safe-dep@1.0.0:\n    resolution: {integrity: sha512-aa}\n\n---\nlockfileVersion: '9.0'\npackages:\n  log-sink-testmetest@1.0.1:\n    resolution: {integrity: sha512-bb}\n",
  );
  ok(
    'pnpm 10: packages in both lockfile documents are read',
    pnpmTwoDocs.includes('safe-dep') && pnpmTwoDocs.includes('log-sink-testmetest'),
    JSON.stringify(pnpmTwoDocs),
  );
  ok('alias: npm:<name> counts the installed name', aliased.includes('pixel-map-testmetest'), JSON.stringify(aliased));

  const yarnAlias = packageNamesIn('yarn.lock', '"safe@npm:npm-publish-testmetest@1.0.0":\n  version "1.0.0"\n');
  ok(
    'yarn alias: npm: resolution target is counted',
    yarnAlias.includes('npm-publish-testmetest'),
    JSON.stringify(yarnAlias),
  );
  const yarnVersion = packageNamesIn('yarn.lock', '"pkg-runtime@npm:^1.0.0":\n  version: 1.0.0\n');
  ok(
    'yarn npm:^version is not itself a package name',
    yarnVersion.includes('pkg-runtime') && !yarnVersion.includes('^1.0.0'),
    JSON.stringify(yarnVersion),
  );
  const yarnPrerelease = packageNamesIn('yarn.lock', '"safe-dep@npm:1.0.0-testmetest":\n  version: 1.0.0-testmetest\n');
  ok(
    'yarn npm: prerelease is not extracted as a package name',
    yarnPrerelease.includes('safe-dep') && !yarnPrerelease.includes('1.0.0-testmetest'),
    JSON.stringify(yarnPrerelease),
  );
  const yarnBuild = packageNamesIn('yarn.lock', '"safe-dep@npm:1.0.0+meta":\n  version: 1.0.0+meta\n');
  ok(
    'yarn npm: build metadata is not extracted as a package name',
    yarnBuild.includes('safe-dep') && !yarnBuild.includes('1.0.0+meta'),
    JSON.stringify(yarnBuild),
  );
  const yarnTag = packageNamesIn('yarn.lock', '"safe-dep@npm:latest":\n  version: 1.0.0\n');
  ok(
    'yarn npm: tag is not extracted as a package name',
    yarnTag.includes('safe-dep') && !yarnTag.includes('latest'),
    JSON.stringify(yarnTag),
  );
  const scopedNoVer = packageNamesIn('yarn.lock', '"safe@npm:@scope/pkg":\n  version "1.0.0"\n');
  ok(
    'yarn alias: scoped npm: target without @version is counted',
    scopedNoVer.includes('@scope/pkg'),
    JSON.stringify(scopedNoVer),
  );
  const scopedManifest = packageNamesIn('package.json', JSON.stringify({ dependencies: { safe: 'npm:@scope/pkg' } }));
  ok(
    'alias: scoped npm: target without @version is counted',
    scopedManifest.includes('@scope/pkg'),
    JSON.stringify(scopedManifest),
  );
  const scopedVer = packageNamesIn('yarn.lock', '"safe@npm:@scope/pkg@1.0.0":\n  version "1.0.0"\n');
  ok(
    'yarn alias: scoped npm: target with @version is counted',
    scopedVer.includes('@scope/pkg'),
    JSON.stringify(scopedVer),
  );
  const preTmp = tmpDir('denylist-preunit');
  fs.writeFileSync(
    path.join(preTmp, 'package.json'),
    JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'safe-dep': '1.0.0-testmetest' } }),
  );
  fs.writeFileSync(path.join(preTmp, 'yarn.lock'), '"safe-dep@npm:1.0.0-testmetest":\n  version "1.0.0-testmetest"\n');
  const preEngine = runDenylist(preTmp, loadDenylist());
  ok(
    'runDenylist: yarn berry prerelease does not match *-testmetest',
    preEngine.findings.length === 0,
    JSON.stringify(preEngine.findings),
  );
  const digitAlias = packageNamesIn(
    'package.json',
    JSON.stringify({ dependencies: { safe: 'npm:123-testmetest@1.0.0' } }),
  );
  ok('alias: digit-leading npm: name is kept', digitAlias.includes('123-testmetest'), JSON.stringify(digitAlias));
  const vDigitAlias = packageNamesIn(
    'package.json',
    JSON.stringify({ dependencies: { safe: 'npm:v2-testmetest@1.0.0' } }),
  );
  ok('alias: v+digit npm: name is kept', vDigitAlias.includes('v2-testmetest'), JSON.stringify(vDigitAlias));
  const digitLock = packageNamesIn('yarn.lock', '"safe@npm:123-testmetest@1.0.0":\n  version "1.0.0"\n');
  ok(
    'yarn alias: digit-leading npm: target is counted',
    digitLock.includes('123-testmetest'),
    JSON.stringify(digitLock),
  );
  const vDigitLock = packageNamesIn('yarn.lock', '"safe@npm:v2-testmetest@1.0.0":\n  version "1.0.0"\n');
  ok('yarn alias: v+digit npm: target is counted', vDigitLock.includes('v2-testmetest'), JSON.stringify(vDigitLock));
  const v1Alias = packageNamesIn(
    'npm-shrinkwrap.json',
    JSON.stringify({
      lockfileVersion: 1,
      dependencies: { safe: { version: 'npm:npm-publish-testmetest@1.0.0' } },
    }),
  );
  ok(
    'npm v1 alias: version npm: target is counted',
    v1Alias.includes('npm-publish-testmetest'),
    JSON.stringify(v1Alias),
  );

  const rootNamed = packageNamesIn(
    'package-lock.json',
    JSON.stringify({
      name: 'pkg-runtime',
      lockfileVersion: 3,
      packages: {
        '': { name: 'pkg-runtime', version: '1.0.0', dependencies: { 'safe-dep': '1.0.0' } },
        'node_modules/safe-dep': { version: '1.0.0' },
      },
    }),
  );
  ok(
    'package-lock: root packages[""].name is not a dependency',
    !rootNamed.includes('pkg-runtime') && rootNamed.includes('safe-dep'),
    JSON.stringify(rootNamed),
  );

  const bunQuoted = `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "x" }, },
  "packages": {
    "safe-dep": ["safe-dep@1.0.0", "https://example.invalid/ends, }here", {}, "sha512-aa"],
    "safe-dep/npm-publish-testmetest": ["npm-publish-testmetest@1.0.0", "", {}, "sha512-bb"],
  },
}`;
  ok(
    'bun.lock: trailing commas plus ", }" in a string still yield the package',
    packageNamesIn('bun.lock', bunQuoted).includes('npm-publish-testmetest'),
    JSON.stringify(packageNamesIn('bun.lock', bunQuoted)),
  );

  function pnpmKey(name, version, quoted) {
    const key = `${name}@${version}`;
    return quoted || name.startsWith('@') ? `'${key}'` : key;
  }
  // Generated texts for the readers. Not lockfiles written by npm/yarn/pnpm/bun.
  const lockMatrix = [
    [
      'package-lock.json v3',
      'package-lock.json',
      () =>
        JSON.stringify({
          name: 'matrix',
          lockfileVersion: 3,
          packages: Object.fromEntries([
            ['', { name: 'matrix', version: '1.0.0' }],
            ...CAMPAIGN_NAMES.map((n) => [`node_modules/${n}`, { version: '1.0.0' }]),
          ]),
        }),
    ],
    [
      'npm-shrinkwrap.json v1',
      'npm-shrinkwrap.json',
      () =>
        JSON.stringify({
          name: 'matrix',
          lockfileVersion: 1,
          dependencies: Object.fromEntries(CAMPAIGN_NAMES.map((n) => [n, { version: '1.0.0' }])),
        }),
    ],
    [
      'yarn.lock classic',
      'yarn.lock',
      () =>
        CAMPAIGN_NAMES.map((n) => {
          const key = n.startsWith('@') ? `"${n}@1.0.0"` : `${n}@1.0.0`;
          return `${key}:\n  version "1.0.0"\n`;
        }).join('\n'),
    ],
    [
      'yarn.lock berry',
      'yarn.lock',
      () => CAMPAIGN_NAMES.map((n) => `"${n}@npm:1.0.0":\n  version: 1.0.0\n`).join('\n'),
    ],
    [
      'pnpm-lock.yaml v9',
      'pnpm-lock.yaml',
      () =>
        "lockfileVersion: '9.0'\npackages:\n" +
        CAMPAIGN_NAMES.map((n) => `  ${pnpmKey(n, '1.0.0')}:\n    resolution: {integrity: sha512-aa}\n`).join(''),
    ],
    [
      'pnpm-lock.yaml v5',
      'pnpm-lock.yaml',
      () =>
        `lockfileVersion: 5.4\npackages:\n${CAMPAIGN_NAMES.map((n) => `  /${n}/1.0.0:\n    dev: false\n`).join('')}`,
    ],
    [
      'bun.lock',
      'bun.lock',
      () =>
        '{\n  "lockfileVersion": 1,\n  "packages": {\n' +
        CAMPAIGN_NAMES.map(
          (n) => `    ${JSON.stringify(n)}: [${JSON.stringify(`${n}@1.0.0`)}, "", {}, "sha512-aa"],`,
        ).join('\n') +
        '\n  }\n}',
    ],
  ];
  for (const [label, filename, build] of lockMatrix) {
    const extracted = packageNamesIn(filename, build());
    const missing = CAMPAIGN_NAMES.filter((n) => !extracted.includes(n));
    ok(`${label}: extracts all ${CAMPAIGN_NAMES.length} campaign names`, missing.length === 0, JSON.stringify(missing));
  }
}

// 7. The shipped JSON is next to the compiled engine in the npm pack artifact.
{
  const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: ROOT,
    encoding: 'utf-8',
    timeout: 30000,
  });
  let files = [];
  try {
    const text = packed.stdout || '';
    const parsed = JSON.parse(text.slice(text.indexOf('[')));
    files = (parsed[0]?.files ? parsed[0].files : []).map((f) => f.path);
  } catch {
    files = [];
  }
  ok(
    'npm pack includes dist/malicious-packages.json beside the compiled engine',
    files.includes('dist/malicious-packages.json') && files.includes('dist/package-denylist.js'),
    files.filter((f) => /malicious-packages|package-denylist/.test(f)).join(', ') || packed.stderr,
  );
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\npackage-denylist: all passed');
