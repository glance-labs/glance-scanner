#!/usr/bin/env node
// Semgrep that could not run, most often
// because the network is blocked and p/default cannot be fetched, must never
// read as "scanned and found nothing". The report says it did not run and why,
// names it in the verdict, and --json carries the same reasons.
//
// Seams: the analyze CLI (exit code, --json, the verdict, stderr) with a stub
// semgrep on an isolated PATH, and verdictLine for the wording.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { verdictLine } = require(path.join(__dirname, '..', 'dist', 'verdict'));

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

// A semgrep that fails the way a blocked network makes it fail: nothing
// parseable on stdout, an optional line on stderr, a non-zero status.
// STUB_FAIL_IF_ARG matches a substring of any argument and fails only then, so a
// test can fail one chunk of a large scan and let the others succeed.
const stubDir = tmpDir('semgrep-failure-stub');
fs.writeFileSync(
  path.join(stubDir, 'semgrep'),
  `#!/usr/bin/env node
const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith('--'));
const only = process.env.STUB_FAIL_IF_ARG;
if (!only || args.some((a) => a.includes(only))) {
  const say = process.env.STUB_STDERR && (!process.env.STUB_STDERR_IF_ARG || args.some((a) => a.includes(process.env.STUB_STDERR_IF_ARG)));
  if (say) process.stderr.write(process.env.STUB_STDERR + '\\n');
  process.exit(Number(process.env.STUB_STATUS || 2));
}
const results = files.length ? [{ check_id: 'stub.rule', path: files[0], start: { line: 1 },
  extra: { severity: 'WARNING', message: 'stub finding', metadata: {} } }] : [];
process.stdout.write(JSON.stringify({ results, errors: [], paths: { scanned: files } }));
`,
  { mode: 0o755 },
);

function glance(args, env = {}, semgrepDir = stubDir) {
  return spawnSync('node', [CLI, ...args], {
    encoding: 'utf-8',
    timeout: 120000,
    env: {
      ...process.env,
      PATH: [semgrepDir, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      PYTHONNOUSERSITE: '1',
      ...env,
    },
  });
}
function reportOf(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}
function semgrepOf(report) {
  return (report?.engines || []).find((e) => /^semgrep/.test(e.name));
}

const tree = tmpDir('semgrep-failure-tree');
fs.writeFileSync(path.join(tree, 'a.js'), 'const x = eval(process.argv[2]);\n');

// 1. semgrep prints nothing and exits 2: the reason states that, not "no output".
{
  const r = glance(['analyze', '--path', tree, '--json']);
  const sg = semgrepOf(reportOf(r));
  ok('silent failure: exits 2', r.status === 2, `exit ${r.status}\n${r.stderr}`);
  ok(
    'silent failure: reason names the exit status',
    sg && sg.ran === false && /exited with status 2 and printed nothing/.test(sg.reason),
    JSON.stringify(sg),
  );
  ok(
    'silent failure: reason points at --offline, since p/default needs semgrep.dev',
    sg && /semgrep\.dev/.test(sg.reason) && /--offline/.test(sg.reason),
    JSON.stringify(sg),
  );
}

// 1b. --json says the scan is incomplete, not only through `engines`.
{
  const r = glance(['analyze', '--path', tree, '--json']);
  const report = reportOf(r);
  const inc = report?.incomplete;
  ok(
    'json: `incomplete` lists the same reason as stderr',
    Array.isArray(inc) &&
      inc.length === 1 &&
      /^semgrep did not run: semgrep failed: semgrep exited with status 2/.test(inc[0]) &&
      r.stderr.includes(`scan incomplete: ${inc[0]}`),
    `${JSON.stringify(inc)}\n${r.stderr}`,
  );
}
{
  const r = glance(['analyze', '--path', tree, '--json'], {}, path.join(__dirname, 'helpers', 'semgrep-stub'));
  const report = reportOf(r);
  ok(
    'json: a complete scan has `incomplete: []`',
    r.status === 0 && report && Array.isArray(report.incomplete) && report.incomplete.length === 0,
    `exit ${r.status} ${JSON.stringify(report?.incomplete)}\n${r.stderr}`,
  );
}

// 2. The reported case: semgrep's own line is kept, with the way around it.
{
  const r = glance(['analyze', '--path', tree, '--json'], { STUB_STDERR: "Failed to resolve 'semgrep.dev'" });
  const sg = semgrepOf(reportOf(r));
  ok(
    'network failure: reason quotes semgrep and points at --offline',
    sg && /semgrep failed: Failed to resolve 'semgrep\.dev'\..*--offline/.test(sg.reason),
    JSON.stringify(sg),
  );
}

// 3. The text report: the verdict names the engine, and nobody is told to
// install a semgrep that is installed.
{
  const r = glance(['analyze', '--path', tree]);
  const out = r.stdout + r.stderr;
  ok(
    'text: verdict says semgrep did not run',
    /Nothing was checked: semgrep did not run\. This is not a clean result\./.test(out),
    out,
  );
  ok('text: does not blame a missing engine', !/no analysis engine was available|Install one:/.test(out), out);
  ok('text: says no engine completed a scan', /No engine completed a scan, so nothing was scanned/.test(out), out);
}

// 4. semgrep runs in chunks of 400 files. When one chunk fails and another
// succeeds, the failed files are reported as failed, with the reason, not
// only as "skipped".
const big = tmpDir('semgrep-failure-chunks');
for (let i = 0; i < 401; i++) fs.writeFileSync(path.join(big, `f${String(i).padStart(3, '0')}.js`), 'x;\n');
fs.writeFileSync(path.join(big, 'FAILCHUNK.js'), 'x;\n');
{
  const r = glance(['analyze', '--path', big, '--json', '--fail-on', 'none'], { STUB_FAIL_IF_ARG: 'FAILCHUNK' });
  const report = reportOf(r);
  const sg = semgrepOf(report);
  const skipped = sg?.skipped_files || [];
  ok(
    'chunk failure: exits 2 although another chunk had findings',
    r.status === 2 && report && report.findings.length > 0,
    `exit ${r.status}\n${r.stderr}`,
  );
  ok(
    "chunk failure: the failed chunk's files are listed as skipped",
    sg && sg.ran === true && skipped.some((f) => f.endsWith('FAILCHUNK.js')) && skipped.length < 402,
    JSON.stringify(sg && { ...sg, skipped_files: skipped.length }),
  );
  ok(
    'chunk failure: a warning says semgrep failed on them and why',
    sg &&
      (sg.warnings || []).some((w) =>
        new RegExp(`semgrep failed on ${skipped.length} of 402 files: semgrep exited with status 2`).test(w),
      ),
    JSON.stringify(sg?.warnings),
  );
  ok(
    'chunk failure: --json `incomplete` counts them',
    report && (report.incomplete || []).some((s) => s === `${sg.name} skipped ${skipped.length} file(s)`),
    JSON.stringify(report?.incomplete),
  );
}

// 4b. Offline, a file left out of paths.scanned is coverage the user chose
// (ADR 0007). A file in a chunk that failed is not, and must not be excused.
{
  const r = glance(['analyze', '--path', big, '--json', '--fail-on', 'none', '--offline'], {
    STUB_FAIL_IF_ARG: 'FAILCHUNK',
  });
  const sg = semgrepOf(reportOf(r));
  ok('offline chunk failure: exits 2, not excused as uncovered', r.status === 2, `exit ${r.status}\n${r.stderr}`);
  ok(
    'offline chunk failure: the failed files are skipped, with the reason',
    sg &&
      (sg.skipped_files || []).some((f) => f.endsWith('FAILCHUNK.js')) &&
      (sg.warnings || []).some((w) =>
        /semgrep failed on \d+ of 402 files: semgrep exited with status 2 and printed nothing$/.test(w),
      ),
    JSON.stringify(sg && { ...sg, skipped_files: (sg.skipped_files || []).length }),
  );
}

// 3a. A JS project: the denylist runs, so the headline must still say semgrep did not.
{
  const proj = tmpDir('semgrep-failure-proj');
  fs.writeFileSync(path.join(proj, 'a.js'), 'x;\n');
  fs.writeFileSync(path.join(proj, 'package.json'), '{"name":"p","version":"1.0.0","dependencies":{}}');
  fs.writeFileSync(
    path.join(proj, 'package-lock.json'),
    '{"name":"p","version":"1.0.0","lockfileVersion":3,"packages":{"":{"name":"p","version":"1.0.0"}}}',
  );
  const r = glance(['analyze', '--path', proj, '--offline']);
  const out = r.stdout + r.stderr;
  ok(
    'text, another engine ran: headline says semgrep did not run',
    r.status === 2 && /but semgrep did not run\. This is not a clean result\./.test(out),
    out,
  );
}

// 3b. Offline, a semgrep that failed is not "nothing to check".
{
  const r = glance(['analyze', '--path', tree, '--offline']);
  const out = r.stdout + r.stderr;
  ok(
    'offline text: a failed semgrep is not blamed on --offline',
    r.status === 2 && /No engine completed a scan/.test(out) && !/--offline left no engine/.test(out),
    out,
  );
}

// 4c. Two chunks failing differently: both reasons are kept.
{
  const r = glance(['analyze', '--path', big, '--json', '--fail-on', 'none'], {
    STUB_STDERR_IF_ARG: 'FAILCHUNK',
    STUB_STDERR: 'chunk-specific error',
  });
  const sg = semgrepOf(reportOf(r));
  ok(
    'all chunks failing differently: both reasons are in the reason',
    sg &&
      sg.ran === false &&
      /chunk-specific error/.test(sg.reason) &&
      /exited with status 2 and printed nothing/.test(sg.reason),
    JSON.stringify(sg),
  );
}

// verdictLine wording
// Another engine running must not hide a failed semgrep.
{
  const engines = [
    { name: 'semgrep', ran: false, reason: 'semgrep failed: x' },
    { name: 'malicious-package denylist', ran: true },
  ];
  ok(
    'verdict: another engine ran, no findings: the failed engine is in the headline',
    verdictLine([], engines, 'author', 2) ===
      'Nothing found by malicious-package denylist across 2 files, but semgrep did not run. This is not a clean result.',
    verdictLine([], engines, 'author', 2),
  );
  const skippedToo = verdictLine(
    [],
    [
      { name: 'semgrep (p/default)', ran: true, skipped_files: ['/t/a.js'] },
      { name: 'npm audit', ran: false, reason: 'npm audit failed: x' },
    ],
    'author',
    2,
  );
  ok(
    'verdict: files skipped too: the failed engine is still named',
    skippedToo === 'Scan incomplete: 1 file not fully scanned. npm audit did not run. This is not a clean result.',
    skippedToo,
  );
  const withFinding = verdictLine([{ severity: 'HIGH', tool: 'npm-audit' }], engines, 'author', 2);
  ok(
    'verdict: with findings, the failed engine is appended',
    /: fix before shipping\. Details below\. semgrep did not run\.$/.test(withFinding),
    withFinding,
  );
}
ok(
  'verdict: a failed engine is named',
  /^Nothing was checked: semgrep did not run\. This is not a clean result\.$/.test(
    verdictLine([], [{ name: 'semgrep', ran: false, reason: 'semgrep failed: x' }], 'author', 1),
  ),
);
ok(
  'verdict: a missing engine still reads as unavailable',
  /no analysis engine was available/.test(
    verdictLine(
      [],
      [
        {
          name: 'semgrep',
          ran: false,
          reason: 'not installed (run `glance-scanner install-tools --semgrep`, or `pipx install semgrep`)',
        },
      ],
      'author',
      1,
    ),
  ),
);
ok(
  'verdict: a not-applicable engine is not named as failed',
  /no analysis engine was available/.test(
    verdictLine(
      [],
      [
        { name: 'semgrep', ran: false, reason: 'not installed (run x)' },
        { name: 'npm audit', ran: false, reason: 'no package.json in the scanned directory' },
      ],
      'author',
      1,
    ),
  ),
);

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
