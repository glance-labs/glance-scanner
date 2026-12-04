#!/usr/bin/env node

/**
 * Coverage check for the default (no-API-key) static scan, run by real engines
 * on fixtures a real engine can detect.
 *
 * Each case records what is EXPECTED and, where something is not detected, WHY.
 * A `todo` case asserts the correct detection and is printed as a gap, never
 * counted as a pass. The suite fails on a regression (a miss, or a false positive
 * on the safe file) and when a `todo` is detected: change it to `detect`.
 *
 * Do not "fix" a failure here by moving a case to `todo`, and do not fix
 * one by weakening a fixture. If real coverage drops, that is the suite doing
 * its job.
 */

const path = require('node:path');
const { spawn } = require('node:child_process');

const TEST_CASES = [
  {
    file: 'snippet1_sql.js',
    expect: 'detect',
    expectedCategory: 'sql_injection',
  },
  {
    file: 'snippet2_secrets.js',
    expect: 'detect',
    expectedCategory: 'hardcoded_secrets',
  },
  {
    file: 'snippet3_path_traversal.js',
    expect: 'detect',
    expectedCategory: 'path_traversal',
  },
  {
    file: 'snippet4_xss.js',
    expect: 'detect',
    expectedCategory: 'xss',
  },
  {
    file: 'snippet5_safe.js',
    expect: 'clean',
  },
  {
    file: 'snippet6_sql_template.js',
    expect: 'todo',
    expectedCategory: 'sql_injection',
    why:
      'SQL injection built with a template literal rather than `+`. ' +
      'rules/js-sql-concat.yaml requires concatenation on purpose: without ' +
      'that requirement it flagged a correctly parameterised query in ' +
      'tests/fixtures/agent-specific/09_safe_mcp_server.js, because semgrep OSS taint ' +
      'cannot see an allowlist guard.',
  },
];

// One scan of the whole samples folder; each case reads its own file's findings.
function runScan() {
  const dirpath = path.join(__dirname, 'fixtures', 'samples');
  return new Promise((resolve) => {
    const proc = spawn('node', ['dist/cli.js', 'analyze', '--path', dirpath, '--json', '--fail-on', 'none'], {
      cwd: path.join(__dirname, '..'),
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    proc.on('close', (code) => {
      let report = null;
      try {
        report = JSON.parse(stdout);
      } catch {
        /* reported below */
      }
      resolve({ report, stdout, stderr, code });
    });
  });
}

async function main() {
  console.log('\nDefault static scan — coverage check\n');

  let regressions = 0;
  let detected = 0;
  let promoted = 0;
  const gaps = [];

  const { report, stderr, code } = await runScan();
  for (const tc of TEST_CASES) {
    process.stdout.write(`  ${tc.file.padEnd(30)}`);

    if (code !== 0 || !report) {
      console.log('CLI ERROR');
      if (stderr.trim()) console.log(`      ${stderr.trim().split('\n')[0]}`);
      regressions++;
      continue;
    }

    const findings = report.findings || [];
    // Findings for the file under test only. npm audit findings, if any, are
    // about package.json and are not what this case is asserting.
    const own = findings.filter((f) => String(f.file || '').endsWith(tc.file));
    const categories = [...new Set(own.map((f) => f.category))];

    if (tc.expect === 'detect') {
      const hit = !tc.expectedCategory || categories.includes(tc.expectedCategory);
      if (own.length > 0 && hit) {
        const lines = own.map((f) => f.line).filter((l) => l !== undefined && l !== null);
        console.log(
          `DETECTED   ${categories.join(', ')}  at line${lines.length === 1 ? '' : 's'} ${lines.join(', ') || '(none)'}`,
        );
        detected++;
      } else {
        console.log(`REGRESSION expected ${tc.expectedCategory}, got ${categories.join(', ') || 'nothing'}`);
        regressions++;
      }
    } else if (tc.expect === 'clean') {
      if (own.length === 0) {
        console.log('CLEAN      no findings, correctly');
        detected++;
      } else {
        console.log(`FALSE POSITIVE  ${categories.join(', ')}`);
        regressions++;
      }
    } else {
      // A todo that is detected is a fixed gap: promote it to `detect`.
      if (own.length > 0 && categories.includes(tc.expectedCategory)) {
        console.log(`NOW DETECTED  ${categories.join(', ')}  (change this case to detect)`);
        promoted++;
      } else {
        console.log('TODO');
        gaps.push(tc);
      }
    }
  }

  console.log(`\n  detected or correctly clean: ${detected}/${TEST_CASES.length}`);
  console.log(`  regressions: ${regressions}`);
  if (promoted) console.log(`  todos now detected: ${promoted} (change each case to detect)`);

  if (gaps.length) {
    console.log('\n  Not detected, and why:\n');
    for (const g of gaps) {
      console.log(`  ${g.file} — ${g.expect}`);
      for (const line of wrap(g.why, 72)) console.log(`      ${line}`);
      console.log('');
    }
  }

  if (regressions) {
    console.log(`  ${regressions} regression(s). This is a real coverage loss.\n`);
  } else if (promoted) {
    console.log(`  ${promoted} todo(s) now detected. Change each case to detect.\n`);
  } else {
    console.log('  No regressions.\n');
  }
  process.exit(regressions > 0 || promoted > 0 ? 1 : 0);
}

function wrap(text, width) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    if (`${line} ${word}`.trim().length > width) {
      out.push(line.trim());
      line = word;
    } else line += ` ${word}`;
  }
  if (line.trim()) out.push(line.trim());
  return out;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
