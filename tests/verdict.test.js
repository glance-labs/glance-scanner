#!/usr/bin/env node
/**
 * The line a scan ends with when it found nothing to scan, and the SARIF note
 * for the same run. Neither may read as a clean result.
 */

const path = require('node:path');
const { nothingFoundToScan, NOTHING_SCANNED_NOTE } = require(path.join(__dirname, '..', 'dist', 'verdict'));

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${detail}`);
  }
}

// --repo needs a network clone to reach through the CLI, so its wording is checked here.
ok(
  'V6  under --repo, nothing to scan names the repository and gives no path hint',
  nothingFoundToScan({ repo: true }) ===
    'Nothing found to scan: no agent configuration in this repository, so nothing was checked.',
  nothingFoundToScan({ repo: true }),
);
ok(
  'V6a a directory scan names the directory and hints at a wrong path',
  nothingFoundToScan({ repo: false }) ===
    'Nothing found to scan: no agent configuration in this directory, so nothing was checked. Make sure you targeted the correct path.',
  nothingFoundToScan({ repo: false }),
);
ok(
  'V6b the SARIF nothing-scanned note keeps "not a clean result"',
  NOTHING_SCANNED_NOTE ===
    'nothing found to scan. This is not a clean result: no agent configuration was present where this run looked.',
  NOTHING_SCANNED_NOTE,
);

console.log(`\n  verdict: ${failures} failure(s)\n`);
process.exit(failures > 0 ? 1 : 0);
