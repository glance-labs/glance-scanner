/**
 * Every file a surfaces report's findings name is counted in `total_scanned`.
 * `scanSurfaces` checks the exact membership itself and fails the scan,
 * so every scan in the suite runs it. This is the control: a file's scan helper
 * passes each report here, and the file fails unless the reports it saw held
 * findings. It also re-checks what a report shows: no finding names an unscanned
 * file, and the findings name no more files than were counted.
 */
let reports = 0;
let findings = 0;

function checkScanned(report, where = '') {
  if (!report || !Array.isArray(report.findings) || typeof report.total_scanned !== 'number') return report;
  reports++;
  findings += report.findings.length;
  const at = where ? ` (${where})` : '';
  const list = report.findings.map((f) => `  ${f.category} ${[f.path, ...(f.also_in || [])].join(', ')}`).join('\n');
  const unscanned = new Set(report.unscanned_files || []);
  const named = new Set(report.findings.flatMap((f) => [f.path, ...(f.also_in || [])]));
  const notScanned = [...named].filter((p) => unscanned.has(p));
  if (notScanned.length) {
    throw new Error(
      `scanned invariant${at}: a finding names a file the report lists as not scanned: ${notScanned.join(', ')}\n${list}`,
    );
  }
  if (named.size > report.total_scanned) {
    throw new Error(
      `scanned invariant${at}: findings name ${named.size} file(s), total_scanned counts ${report.total_scanned}. ` +
        `A finding names a file the scan did not count, or the count misses a file it scanned.\n${list}`,
    );
  }
  return report;
}

/** The same, for a CLI run's stdout. Output that is not a JSON report is left alone. */
function checkScannedStdout(stdout, where) {
  let report;
  try {
    report = JSON.parse(stdout);
  } catch {
    return;
  }
  checkScanned(report, where);
}

// A file that loaded this and saw no report, or no finding, checked nothing.
process.on('exit', () => {
  console.log(`  scanned invariant: ${reports} report(s), ${findings} finding(s) checked`);
  if (!findings) {
    console.log('  FAIL  scanned invariant: no report with a finding reached the check');
    process.exitCode = 1;
  }
});

module.exports = { checkScanned, checkScannedStdout };
