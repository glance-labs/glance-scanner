#!/usr/bin/env node
/**
 * `provenance check` covers every build input, not only src/: a rule edit
 * after the build leaves `dist/detectors/bundle.json` stale, so the check
 * refuses the old stamp and `prepare` rebuilds.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const ROOT = path.join(__dirname, '..');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1500)}`);
  }
}

// A copy of the build inputs, the two tools and the current stamp, outside git.
const tree = tmpDir('provenance');
for (const p of [
  'src',
  'detectors',
  'schema',
  'tools/provenance.js',
  'tools/detector-bundle.js',
  'dist/.provenance.json',
]) {
  fs.cpSync(path.join(ROOT, p), path.join(tree, p), { recursive: true });
}
const check = () =>
  spawnSync(process.execPath, [path.join(tree, 'tools', 'provenance.js'), 'check'], { encoding: 'utf8' });

const before = check();
ok('the copied tree matches its stamp', before.status === 0, `exit ${before.status}\n${before.stdout}${before.stderr}`);

const rule = path.join(tree, 'detectors', 'glance-prompt-injection', 'rules', 'jailbreak_mode_entry.yaml');
fs.appendFileSync(rule, '# edited after the build\n');
const after = check();
ok(
  'a rule edited after the build fails the check against the old stamp',
  after.status === 1 && /dist\/ does not match its build inputs/.test(after.stderr),
  `exit ${after.status}\n${after.stdout}${after.stderr}`,
);

// The copied tree has no .git, as in the Dockerfile's build, so the caller supplies the source.
const sha = 'a'.repeat(40);
const stamped = spawnSync(process.execPath, [path.join(tree, 'tools', 'provenance.js'), 'stamp'], {
  encoding: 'utf8',
  env: { ...process.env, SOURCE_COMMIT: sha, SOURCE_BRANCH: 'v9.9.9', SOURCE_DIRTY: 'false' },
});
const record = JSON.parse(fs.readFileSync(path.join(tree, 'dist', '.provenance.json'), 'utf8'));
ok(
  'outside git, stamp records the commit, branch and dirty state it is given',
  stamped.status === 0 && record.commit === sha && record.branch === 'v9.9.9' && record.dirty === false,
  `exit ${stamped.status}\n${stamped.stdout}${stamped.stderr}\n${JSON.stringify(record)}`,
);

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nprovenance: all passed');
