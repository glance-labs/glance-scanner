#!/usr/bin/env node
/**
 * The build's rule bundle. A loader with no detectors/ beside it reads
 * the bundle and gets the packages detectors/ holds, and a package that fails
 * validation fails the bundle step without touching its output.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('../helpers/tmp-dir');

const ROOT = path.join(__dirname, '..', '..');
const TOOL = path.join(ROOT, 'tools', 'detector-bundle.js');
const PACKAGES = path.join(ROOT, 'detectors');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1500)}`);
  }
}

const shape = (result) =>
  result.packages.map((p) => ({
    manifest: p.manifest,
    id: p.id,
    version: p.version,
    tier: p.tier,
    lineage: p.lineage,
    macros: p.macros,
    rules: p.rules.map((c) => [c.rule.id, c.singleSource, c.branches?.map((b) => b.source)]),
  }));

// A copy of dist/ with no detectors/ next to it is what a packed install sees.
const install = tmpDir('bundle');
fs.cpSync(path.join(ROOT, 'dist'), path.join(install, 'dist'), { recursive: true });
const bundle = path.join(install, 'dist', 'detectors', 'bundle.json');
fs.rmSync(bundle, { force: true });
const built = spawnSync(process.execPath, [TOOL, PACKAGES, bundle], { encoding: 'utf8' });
ok('the bundle step writes the bundle', built.status === 0 && fs.existsSync(bundle), built.stderr);

const fromSource = require(path.join(ROOT, 'dist', 'detectors', 'loader.js')).discover([PACKAGES]);
const fromBundle = require(path.join(install, 'dist', 'detectors', 'loader.js')).discover();
const want = shape(fromSource);
ok(
  'detectors/ holds both first-party packages, first_party tier',
  JSON.stringify(want.map((p) => [p.id, p.tier])) ===
    JSON.stringify([
      ['glance/prompt-injection', 'first_party'],
      ['glance/unencrypted-transport', 'first_party'],
    ]),
  JSON.stringify(want.map((p) => [p.id, p.tier])),
);
ok(
  'the bundle loads the same packages as detectors/: manifest, tier, lineage, macros, compiled rules',
  fromBundle.problems.length === 0 && JSON.stringify(shape(fromBundle)) === JSON.stringify(want),
  JSON.stringify({ problems: fromBundle.problems, got: shape(fromBundle).map((p) => [p.id, p.tier]) }),
);

const broken = tmpDir('bundle-bad');
fs.cpSync(PACKAGES, broken, { recursive: true });
const rule = path.join(broken, 'glance-prompt-injection', 'rules', 'jailbreak_mode_entry.yaml');
fs.writeFileSync(rule, fs.readFileSync(rule, 'utf8').replace(/^severity: .*$/m, 'severity: bogus'));
const out = path.join(broken, 'bundle.json');
fs.writeFileSync(out, 'untouched\n');
const refused = spawnSync(process.execPath, [TOOL, broken, out], { encoding: 'utf8' });
ok(
  'an invalid rule severity fails the bundle step with the schema error',
  refused.status === 1 && /\/severity: "bogus" is not one of/.test(refused.stderr),
  `exit ${refused.status}\n${refused.stdout}${refused.stderr}`,
);
ok('a refused bundle step leaves its output file as it was before', fs.readFileSync(out, 'utf8') === 'untouched\n');

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nbundle: all passed');
