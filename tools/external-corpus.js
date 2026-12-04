#!/usr/bin/env node
/**
 * Standing external regression corpus: scans one real repository at a
 * pinned commit and diffs the findings against tests/external/ecc.expected.json.
 * The expected set, the controls and the flags are in tests/external/README.md.
 *
 *   node tools/external-corpus.js                # clone the pin into .corpus-cache
 *   node tools/external-corpus.js --root <path>  # use an existing checkout
 *
 * Needs the network on first run, so it stays out of `npm test`.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SPEC = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/external/ecc.expected.json'), 'utf8'));

function arg(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function ensureCheckout() {
  const given = arg('--root');
  if (given) return path.resolve(given);
  const cache = path.join(ROOT, '.corpus-cache', 'ecc');
  if (!fs.existsSync(path.join(cache, '.git'))) {
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    console.log(`cloning ${SPEC.repo} …`);
    execFileSync('git', ['clone', '--quiet', SPEC.url, cache], { stdio: 'inherit' });
  }
  execFileSync('git', ['-C', cache, 'checkout', '--quiet', SPEC.commit]);
  return cache;
}

const root = ensureCheckout();

// CONTROL: the checkout must be at the pinned commit. A corpus job that silently
// scanned a moved HEAD would diff against the wrong baseline and "pass".
const head = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (head !== SPEC.commit) {
  console.error(`FAIL  checkout is at ${head}, expected the pin ${SPEC.commit}`);
  process.exit(2);
}
if (!SPEC.expected.length) {
  console.error('FAIL  expected set is empty — nothing would be compared');
  process.exit(2);
}

/**
 * Run the CLI and return stdout, whatever the exit status. `surfaces` exits 1
 * on any finding above its threshold, so a working run still throws here.
 */
function runCli(args) {
  try {
    return execFileSync(process.execPath, [path.join(ROOT, 'dist/cli.js'), ...args], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (err) {
    if (err && typeof err.stdout === 'string' && err.stdout.trim()) return err.stdout;
    throw err;
  }
}

const report = JSON.parse(runCli(['surfaces', '--dir', root, '--evidence', '--json', '--policy', SPEC.policy]));
const got = (report.findings || []).map((f) => ({
  path: String(f.path || f.file || '').slice(root.length + 1),
  line: f.line,
  category: f.category,
  severity: f.severity,
  id: f.id,
  context: f.context,
}));

// CONTROL: a clean diff produced by scanning nothing is the failure mode this
// whole file exists to prevent.
if (!got.length) {
  console.error('FAIL  the scan produced no findings at all — it examined nothing');
  process.exit(2);
}

const byId = (list) => {
  const m = {};
  for (const e of list) m[e.id] = e;
  return m;
};
const want = byId(SPEC.expected);
const have = byId(got);

const problems = [];
for (const e of SPEC.expected) {
  const g = have[e.id];
  if (!g) {
    problems.push({ cls: e.class, msg: `MISSING  [${e.id}] ${e.severity} ${e.category} ${e.path}:${e.line || ''}` });
  } else if (g.severity !== e.severity || g.category !== e.category) {
    problems.push({
      cls: e.class,
      msg: `CHANGED  [${e.id}] expected ${e.severity} ${e.category}, got ${g.severity} ${g.category}  ${e.path}:${e.line || ''}`,
    });
  } else if ((g.context || null) !== (e.context || null)) {
    // The id survives a downgrade by design, so severity alone cannot detect a
    // finding that stopped being classified. `context` is the check for that.
    problems.push({
      cls: e.class,
      msg: `CONTEXT  [${e.id}] expected context ${e.context || 'none'}, got ${g.context || 'none'}  ${e.path}:${e.line || ''}`,
    });
  }
}
for (const g of got) {
  if (!want[g.id]) {
    problems.push({ cls: 'new', msg: `NEW      [${g.id}] ${g.severity} ${g.category} ${g.path}:${g.line || ''}` });
  }
}

console.log(`\n${SPEC.repo} @ ${SPEC.commit.slice(0, 8)}  policy ${SPEC.policy}`);
console.log(`  expected ${SPEC.expected.length} findings, got ${got.length}\n`);

/**
 * The `analyze` half, opt-in with `--with-analyze`. Asserts the critical count
 * only: the medium total drifts with semgrep chunking (tests/external/README.md).
 */
function analyzeCriticals() {
  const rep = JSON.parse(runCli(['analyze', '--path', root, '--json']));
  const all = rep.findings || [];
  // CONTROL: analyze must have examined something.
  if (!all.length) throw new Error('analyze produced no findings at all — it examined nothing');
  return {
    total: all.length,
    criticals: all.filter((f) => String(f.severity || '').toLowerCase() === 'critical'),
  };
}

const analyzeProblems = [];
if (process.argv.indexOf('--with-analyze') !== -1) {
  let a;
  try {
    a = analyzeCriticals();
  } catch (err) {
    console.error(`FAIL  analyze could not run: ${err?.message}`);
    console.error('      (semgrep is required for --with-analyze; this is not a pass)');
    process.exit(2);
  }
  console.log(`  analyze: ${a.total} findings, ${a.criticals.length} critical (want 0)`);
  for (const c of a.criticals) {
    analyzeProblems.push({
      cls: 'test-placeholder',
      msg: `CRITICAL [${c.category}] ${String(c.file || '').slice(root.length + 1)}:${c.line || ''}`,
    });
  }
}
problems.push(...analyzeProblems);

if (!problems.length) {
  const counts = {};
  for (const e of SPEC.expected) counts[e.class] = (counts[e.class] || 0) + 1;
  for (const k of Object.keys(counts).sort()) console.log(`  ok    ${String(counts[k]).padStart(2)}  ${k}`);
  console.log('\n  external corpus: 0 failure(s)\n');
  process.exit(0);
}

// Name the sub-class that regressed. "Something changed" sends the reader to
// diff two JSON blobs; "negation-proximity regressed" sends them to the check.
const byClass = {};
for (const p of problems) {
  byClass[p.cls] ||= [];
  byClass[p.cls].push(p.msg);
}
for (const cls of Object.keys(byClass).sort()) {
  console.log(`  REGRESSED: ${cls}`);
  for (const m of byClass[cls]) console.log(`      ${m}`);
}
console.log(`\n  external corpus: ${problems.length} failure(s)\n`);
process.exit(1);
