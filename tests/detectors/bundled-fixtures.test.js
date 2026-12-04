#!/usr/bin/env node
/**
 * Every bundled detector package passes `glance-scanner detector test`: each
 * rule's inline tp fixtures fire, its fp fixtures stay silent, and the
 * package-level whole-file fixtures match their expected findings.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const BUNDLED = path.join(ROOT, 'detectors');
const EXPECTED = ['glance-prompt-injection', 'glance-unencrypted-transport'];

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(-1500)}`);
  }
}

const packs = fs.readdirSync(BUNDLED).filter((d) => fs.existsSync(path.join(BUNDLED, d, 'glance-detector.yaml')));
// A rename or a dropped manifest would otherwise leave nothing to test.
ok(
  `the bundled packages include ${EXPECTED.join(', ')}`,
  EXPECTED.every((p) => packs.includes(p)),
  `found ${packs}`,
);

for (const pack of packs) {
  const r = spawnSync(process.execPath, [CLI, 'detector', 'test', path.join(BUNDLED, pack)], { encoding: 'utf8' });
  const tally = r.stdout.match(/(\d+)\/(\d+) fixture case\(s\) passed/);
  ok(
    `${pack}: every fixture case passes`,
    r.status === 0 && tally && tally[1] === tally[2] && Number(tally[2]) > 0,
    `exit ${r.status}\n${r.stdout}${r.stderr}`,
  );
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nbundled detector fixtures: all passed');
