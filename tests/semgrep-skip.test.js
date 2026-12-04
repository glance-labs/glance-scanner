#!/usr/bin/env node

/**
 * The silent zero. Pointed at a directory, semgrep applies its own
 * `.semgrepignore`, which excludes test directories, and only files git
 * tracks: it scans zero files, prints "Findings: 0", and exits 0. Reporting
 * "looked at nothing" as "found nothing" is worse than crashing.
 *
 * runSemgrep passes explicit file paths. This tests the guard behind that: a
 * path semgrep skips is surfaced, never rendered as a clean result. If semgrep
 * ever scans tests/ anyway, find another path it skips; do not delete this.
 */

const path = require('node:path');
const { ToolsOrchestrator } = require('../dist/tools-orchestrator');
const { StaticAnalyzer } = require('../dist/static-analyzer');

const REPO = path.join(__dirname, '..');
const SKIPPED_DIR = path.join(REPO, 'tests');
const SCANNED_FILE = path.join(REPO, 'src', 'cli.ts');

let failures = 0;

function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) {
    failures++;
    if (detail) console.log(`        ${detail}`);
  }
}

async function main() {
  console.log('\nSemgrep skip guard\n');

  const orchestrator = new ToolsOrchestrator();
  if (!orchestrator.checkToolAvailability().find((t) => t.name === 'semgrep')?.installed) {
    console.log('  SKIPPED  semgrep is not installed, so there is nothing to guard.');
    console.log('           Install it: glance-scanner install-tools --semgrep\n');
    process.exit(0);
  }

  // The three runs at once: each spends most of its time fetching p/default.
  const [all, partial, clean] = await Promise.all([
    orchestrator.runSemgrep([SKIPPED_DIR]),
    orchestrator.runSemgrep([SCANNED_FILE, SKIPPED_DIR]),
    orchestrator.runSemgrep([SCANNED_FILE]),
  ]);

  // 1. Everything skipped. This must NOT read as a clean scan.
  check(
    'a fully skipped path reports ran: false',
    all.run.ran === false,
    `ran=${all.run.ran}, findings=${all.run.findings}`,
  );
  check(
    'the reason says how many of how many were scanned',
    /scanned 0 of 1 path/.test(all.run.reason || ''),
    `reason=${all.run.reason}`,
  );
  check(
    'the reason states this is not a clean result',
    /not a clean result/i.test(all.run.reason || ''),
    `reason=${all.run.reason}`,
  );
  check(
    'the report line says the engine did not run',
    StaticAnalyzer.describe([all.run]).some((l) => /did not run/.test(l)),
    StaticAnalyzer.describe([all.run]).join(' | '),
  );

  // 2. Partly skipped. The run is real, but the skip is still surfaced.
  check('a partly skipped run still reports ran: true', partial.run.ran === true, `ran=${partial.run.ran}`);
  check(
    'the skipped path is named in a warning',
    (partial.run.warnings || []).some((w) => w.includes(SKIPPED_DIR)),
    JSON.stringify(partial.run.warnings),
  );
  check(
    'the warning appears in the report lines',
    StaticAnalyzer.describe([partial.run]).some((l) => /warning:/.test(l)),
    StaticAnalyzer.describe([partial.run]).join(' | '),
  );

  // 3. The ordinary case stays quiet. A guard that cries wolf gets ignored.
  check('a fully scanned run carries no warning', !clean.run.warnings, JSON.stringify(clean.run.warnings));
  check('a fully scanned run reports ran: true', clean.run.ran === true, `ran=${clean.run.ran}`);

  console.log(failures === 0 ? '\n  All guard assertions hold.\n' : `\n  ${failures} assertion(s) failed.\n`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
