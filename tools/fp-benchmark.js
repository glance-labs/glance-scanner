#!/usr/bin/env node
/**
 * Keeps a surfaces false-positive benchmark run consistent. It records scans
 * and checks labels; `run` also clones and scans every repo in the corpus. The
 * method is in docs/benchmarks/false-positives/README.md.
 *
 *   node tools/fp-benchmark.js run    --run <dir> [--work <dir>]
 *   node tools/fp-benchmark.js add    --run <dir> --repo <owner/name> --report <file> --root <clone>
 *   node tools/fp-benchmark.js check  --run <dir>
 *   node tools/fp-benchmark.js report --run <dir>
 *
 * <dir> is <benchmarks>/false-positives/surfaces/<YYYY-MM-DDTHHMMZ>, and
 * corpus.json sits two levels up. Each takes --scanner <checkout> when the
 * build that scanned is not this checkout's.
 * Exit 0 ok, 1 check found problems, 2 bad input or a repo `run` could not scan.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gapProblem, gapOpen } = require('./surfaces-gate.js');

const ROOT = path.join(__dirname, '..');
const SCHEMA = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'docs/benchmarks/false-positives/results.schema.json'), 'utf8'),
);
const FINDING = SCHEMA.$defs.finding.properties;
const BENCHMARK = 'surfaces';
const COMMAND = 'glance-scanner scan --dir <clone> --policy balanced --json';
// YYYY-MM-DDTHHMMZ; date-only names from older runs sort before their day's timed runs.
const RUN_NAME = /^\d{4}-\d{2}-\d{2}(T\d{4}Z)?$/;
// What a likely_false_positive or looks_real label from the agent becomes.
const AGENT_LABELS = { likely_false_positive: ['false-positive', 'downgraded-ok'], looks_real: ['true-positive'] };
// A person's labels for the `credential_exfiltration_instruction` and `data_exfiltration_instruction` rules,
// which the fixture tests also read.
const HUMAN_LABELS = path.join(ROOT, 'tests/fixtures/exfil-report/labels.jsonl');
// The surfaces gate's labels: a run carries them and must agree with them. The tests point it elsewhere.
const GATE_LABELS = process.env.GLANCE_GATE_LABELS || path.join(ROOT, 'tests/surfaces-gate/labels');
const GATE_FROM = 'surfaces-gate';

// Ids and rules come from the scanned tree's report: escaped
// for the terminal, and whitelisted for the Markdown GitHub renders.
let escapeControls;
let renderField;
try {
  ({ escapeControls, renderField } = require('../dist/render-safe'));
} catch {
  fail('dist/ is not built. Run npm ci or npm run build.');
}

function fail(msg) {
  console.error(`fp-benchmark: ${msg}`);
  process.exit(2);
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

function readJson(p, what) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return fail(`cannot read ${what}: ${e.message}`);
  }
}

const writeJson = (p, data) => fs.writeFileSync(p, `${JSON.stringify(data, null, 2)}\n`);
const field = (v) => renderField(v, 200);
const rawName = (repo) => `${repo.replace('/', '__')}.json`;

/** The run directory, its benchmark, its name, and corpus.json two levels up. */
function openRun() {
  const dir = arg('--run');
  if (!dir) fail('--run <dir> is required');
  const run = path.resolve(dir);
  const benchmark = path.basename(path.dirname(run));
  const name = path.basename(run);
  if (benchmark !== BENCHMARK) fail(`the run must sit in a surfaces/ directory, not ${benchmark}/`);
  if (!RUN_NAME.test(name)) fail(`the run directory is named YYYY-MM-DDTHHMMZ, not ${name}`);
  const corpus = readJson(path.join(path.dirname(path.dirname(run)), 'corpus.json'), 'corpus.json');
  return { run, benchmark, name, corpus, file: path.join(run, 'results.json') };
}

/** Earlier runs of the same benchmark that hold results, newest first. */
function earlierRuns(r) {
  const parent = path.dirname(r.run);
  return fs
    .readdirSync(parent)
    .filter((n) => RUN_NAME.test(n) && n < r.name && fs.existsSync(path.join(parent, n, 'results.json')))
    .sort()
    .reverse();
}

const scannerDir = () => path.resolve(arg('--scanner', ROOT));

function scannerInfo() {
  const dir = scannerDir();
  const prov = readJson(path.join(dir, 'dist', '.provenance.json'), 'dist/.provenance.json (run npm run build)');
  const pkg = readJson(path.join(dir, 'package.json'), 'the scanner package.json');
  return { version: pkg.version, commit: prov.commit || 'unknown', dirty: prov.dirty !== false };
}

/** The scanner that wrote the report must be the build recorded. */
function sameScanner(report, scanner) {
  if (report.engine_version !== scanner.version)
    fail(`the report was made by glance-scanner ${report.engine_version}, but the build is ${scanner.version}`);
}

/**
 * Every spelling of the clone's directory, longest first. The scanner writes
 * paths under the --dir it was given, which on macOS is a symlink into /private.
 */
function rootsOf(given, report) {
  const all = [given, fs.realpathSync(given)];
  if (typeof report.dir === 'string' && path.isAbsolute(report.dir)) all.push(report.dir);
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/** The home directory and its realpath. A home of `/` would match every path, so it is skipped. */
function homes() {
  const h = os.homedir();
  let real = h;
  try {
    real = fs.realpathSync(h);
  } catch {}
  return [...new Set([h, real])].filter((x) => x.length > 1).sort((a, b) => b.length - a.length);
}

/** Replace the clone's directory with `.` and the home directory with `~` in every string. */
function relativize(value, roots) {
  if (typeof value === 'string') {
    let s = value;
    for (const r of roots) s = s.split(r).join('.');
    for (const h of homes()) s = s.split(h).join('~');
    return s;
  }
  if (Array.isArray(value)) return value.map((v) => relativize(v, roots));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relativize(v, roots)]));
  }
  return value;
}

function normalize(report, roots) {
  return (report.findings || []).map((f) => {
    const where = String(f.path);
    const root = roots.find((r) => where.startsWith(r + path.sep));
    const out = {
      id: f.id,
      path: root ? where.slice(root.length + 1) : relativize(where, roots),
      line: f.line,
      rule: f.rule,
      severity: String(f.severity || '').toLowerCase(),
      contexts: f.contexts,
    };
    return { ...out, triage: null, label: null, by: null };
  });
}

function isComplete(report) {
  const lists = [report.unparsed_configs, report.unrecognized_configs, report.unscanned_files, report.unscanned_dirs];
  return lists.every((l) => !l || l.length === 0);
}

// An older saved run has `category` and `context` on a finding, and no `rule` or `contexts`.
// A label still carries over when the rule id equals that category id.
const ruleOf = (f) => f.rule ?? f.category;
const contextsOf = (f) => (f.contexts ?? (f.context ? [f.context] : [])).join('+');

/**
 * What label `l` gives a finding as the scanner reports it, or null when the finding changed. While the
 * finding is still reported too high that is the right result and its `ceiling`; once fixed, no `ceiling`.
 */
function labelFor(l, f) {
  if (!l?.label || ruleOf(l) !== ruleOf(f)) return null;
  if (l.ceiling && gapOpen(l, f))
    return { label: l.label, severity: l.severity, contexts: l.contexts, ceiling: l.ceiling };
  return l.severity === f.severity && contextsOf(l) === contextsOf(f) ? { label: l.label } : null;
}

/** Copy labels from the newest earlier run that scanned this repo, for ids that did not change. */
function carry(r, entry) {
  for (const name of earlierRuns(r)) {
    const prev = readJson(path.join(path.dirname(r.run), name, 'results.json'), `${name}/results.json`);
    const old = prev.repos.find((x) => x.repo === entry.repo);
    if (!old) continue;
    const byId = new Map(old.findings.map((f) => [f.id, f]));
    for (const f of entry.findings) {
      const o = byId.get(f.id);
      const l = labelFor(o, f);
      if (!l) continue;
      Object.assign(f, {
        ...l,
        triage: o.triage,
        agent_label: o.agent_label,
        by: 'carried',
        from: o.by === 'carried' ? o.from : name,
      });
      if (o.note) f.note = o.note;
    }
    return { name, old };
  }
  return { name: null, old: null };
}

/** The surfaces gate's labels for a repo, by id; empty when the gate has none. */
function gateLabels(repo) {
  const file = path.join(GATE_LABELS, rawName(repo));
  if (!fs.existsSync(file)) return new Map();
  return new Map(readJson(file, `gate labels for ${repo}`).findings.map((l) => [l.id, l]));
}

/** Labels for ids no earlier run labelled, from the gate's, where the finding is unchanged. */
function carryGate(entry) {
  const labels = gateLabels(entry.repo);
  for (const f of entry.findings) {
    const l = labelFor(labels.get(f.id), f);
    if (!f.label && l) Object.assign(f, { ...l, by: 'carried', from: GATE_FROM, note: labels.get(f.id).note });
  }
}

function add() {
  const r = openRun();
  const repo = arg('--repo');
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '')) fail('--repo <owner/name> is required');
  const given = path.resolve(arg('--root') || fail('--root <clone> is required'));
  let head = '';
  try {
    head = execFileSync('git', ['-C', given, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    /* reported below */
  }
  if (!head) fail(`${repo}: ${given} is not a git checkout`);
  const pin = r.corpus.repos.find((x) => x.repo === repo);
  if (!pin) fail(`${repo} is not in corpus.json`);
  if (head !== pin.commit) fail(`${repo}: the checkout is at ${head}, not the corpus pin ${pin.commit}`);
  const report = readJson(path.resolve(arg('--report') || fail('--report <file> is required')), 'the report');
  if ('summary' in report) fail('the report is not a surfaces report');
  const scanner = scannerInfo();
  sameScanner(report, scanner);

  fs.mkdirSync(path.join(r.run, 'raw'), { recursive: true });
  const roots = rootsOf(given, report);
  writeJson(path.join(r.run, 'raw', rawName(repo)), relativize(report, roots));
  const entry = {
    repo,
    commit: pin.commit,
    gate: pin.gate,
    scanned_at: report.scanned_at,
    complete: isComplete(report),
    files_scanned: report.total_scanned,
    raw: `raw/${rawName(repo)}`,
    findings: normalize(report, roots),
  };
  const { name: prevName } = carry(r, entry);
  const fromRuns = entry.findings.filter((f) => f.label).length;
  carryGate(entry);

  const results = fs.existsSync(r.file)
    ? readJson(r.file, 'results.json')
    : {
        benchmark: r.benchmark,
        run: r.name,
        corpus_version: r.corpus.version,
        scanner,
        command: COMMAND,
        repos: [],
      };
  const order = (x) => r.corpus.repos.findIndex((p) => p.repo === x.repo);
  results.repos = results.repos
    .filter((x) => x.repo !== repo)
    .concat(entry)
    .sort((a, b) => order(a) - order(b) || (a.repo < b.repo ? -1 : 1));
  writeJson(r.file, results);
  const open = entry.findings.filter((f) => !f.label).length;
  const fromGate = entry.findings.length - open - fromRuns;
  console.log(
    `${repo}: ${entry.findings.length} findings, ${fromRuns} carried from ${prevName || 'no earlier run'}${fromGate ? `, ${fromGate} from the surfaces gate's labels` : ''}, ${open} to label${entry.complete ? '' : ' (incomplete scan)'}`,
  );
}

// A value that is a path, or a home or macOS temp directory anywhere in text. A
// bare /tmp mid-sentence is left alone: rule messages name it on purpose.
const ABSOLUTE = [
  /^\/(?!\/)/,
  /^[A-Za-z]:[\\/]/,
  /^\\\\/,
  /(^|[^\w.-])\/(?:home|Users)\/[^/\s]+/,
  /(^|[^\w.-])\/(?:private\/var|var\/folders)\//,
  /(^|[^A-Za-z0-9])[A-Za-z]:\\/,
];

/** The strings in `value` that hold a runner's absolute path. */
function absolutePaths(value, found = []) {
  if (typeof value === 'string') {
    if (ABSOLUTE.some((re) => re.test(value)) || homes().some((h) => value.includes(h))) found.push(value);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) absolutePaths(v, found);
  }
  return found;
}

function published(r, results) {
  const out = [];
  const files = [['results.json', results]];
  const rawDir = path.join(r.run, 'raw');
  if (fs.existsSync(rawDir)) {
    for (const n of fs.readdirSync(rawDir).sort()) files.push([`raw/${n}`, readJson(path.join(rawDir, n), `raw/${n}`)]);
  }
  for (const [name, data] of files) {
    const hits = absolutePaths(data);
    if (hits.length)
      out.push(`${name}: ${hits.length} absolute path(s), such as ${escapeControls(hits[0].slice(0, 120))}`);
  }
  return out;
}

/** Whether the build commit is on origin/main of the scanner checkout: an unmerged build measures a proposal. */
function onMain(commit) {
  try {
    execFileSync('git', ['-C', scannerDir(), 'merge-base', '--is-ancestor', commit, 'origin/main'], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/** The findings of a repo's raw report; empty when it is missing. */
function rawFindings(r, repo) {
  const file = path.join(r.run, repo.raw);
  return fs.existsSync(file) ? readJson(file, repo.raw).findings : [];
}

const labelName = (l) =>
  escapeControls(l.ceiling ? `${l.label} ${l.severity} [${contextsOf(l)}] with ceiling ${l.ceiling}` : l.label);

function problems(r, results) {
  const out = [];
  const earlier = new Set(earlierRuns(r));
  if (results.benchmark !== r.benchmark || results.run !== r.name)
    out.push(`results.json says ${results.benchmark}/${results.run}, but sits in ${r.benchmark}/${r.name}`);
  if (results.scanner.dirty) out.push('the scanner was built from uncommitted source; rebuild from a commit');
  if (!onMain(results.scanner.commit))
    out.push(`the scanner was built from ${String(results.scanner.commit).slice(0, 7)}, which is not on origin/main`);
  if (!results.repos.length) out.push('no repo scanned in this run');
  out.push(...published(r, results));
  // A repo the corpus gained after this run's version was never this run's to scan.
  for (const pin of r.corpus.repos.filter((p) => !p.since || p.since <= results.corpus_version)) {
    const got = results.repos.find((x) => x.repo === pin.repo);
    if (!got) out.push(`${pin.repo}: not scanned in this run`);
    else if (got.commit !== pin.commit)
      out.push(`${pin.repo}: scanned at ${got.commit}, the corpus pins ${pin.commit}`);
  }
  for (const repo of results.repos) {
    const at = (f) => `${repo.repo} ${escapeControls(f.id)}`;
    const gated = gateLabels(repo.repo);
    if (!fs.existsSync(path.join(r.run, repo.raw))) out.push(`${repo.repo}: raw report ${repo.raw} is missing`);
    const raw = new Map(
      rawFindings(r, repo).map((x) => [x.id, { ...x, severity: String(x.severity || '').toLowerCase() }]),
    );
    for (const f of repo.findings) {
      if (!f.label) {
        out.push(`${at(f)}: no label`);
        continue;
      }
      if (!FINDING.label.enum.includes(f.label))
        out.push(
          `${at(f)}: label ${escapeControls(f.label)} is not one of ${FINDING.label.enum.filter(Boolean).join(', ')}`,
        );
      if (!FINDING.by.enum.includes(f.by) || !f.by) out.push(`${at(f)}: by must be agent, human or carried`);
      if (f.label === 'false-positive' && !f.note) out.push(`${at(f)}: a false-positive needs a note saying why`);
      if (f.label === 'downgraded-ok' && !(f.severity === 'info' && contextsOf(f)))
        out.push(`${at(f)}: downgraded-ok is only for an info finding with a context`);
      // With a ceiling, `severity` and `contexts` hold the right result, and the raw report what the scanner said.
      const seen = raw.get(f.id) || f;
      if (!f.ceiling && seen.severity !== f.severity)
        out.push(
          `${at(f)}: severity ${f.severity}, but the raw report has ${escapeControls(seen.severity)}: restore it, or set ceiling if that is too high`,
        );
      if (f.ceiling) {
        const problem = gapProblem(f);
        if (problem) out.push(`${at(f)}: ${problem}`);
        else if (!gapOpen(f, seen))
          out.push(
            labelFor(f, seen)
              ? `${at(f)}: known gap closed, drop ceiling ${escapeControls(f.ceiling)}`
              : `${at(f)}: the raw report has it outside the known gap from ${f.severity} up to ceiling ${f.ceiling}`,
          );
      }
      const g = labelFor(gated.get(f.id), seen);
      if (g && labelName(g) !== labelName(f))
        out.push(`${at(f)}: labelled ${labelName(f)}, but the surfaces gate labels it ${labelName(g)}`);
      if (f.by === 'carried') {
        if (!earlier.has(f.from) && !(f.from === GATE_FROM && g))
          out.push(`${at(f)}: carried from ${escapeControls(f.from)}, which is not an earlier run`);
        continue;
      }
      if (!FINDING.triage.enum.includes(f.triage) || !f.triage)
        out.push(`${at(f)}: no triage label from the agent's first pass`);
      if (f.triage === 'needs_human' && f.by !== 'human') out.push(`${at(f)}: needs_human must be decided by a person`);
      if (f.triage === 'needs_human' ? f.agent_label : !(AGENT_LABELS[f.triage] || []).includes(f.agent_label))
        out.push(`${at(f)}: agent_label must follow its triage, and be null for needs_human`);
      if (f.by === 'agent' && f.label !== f.agent_label) out.push(`${at(f)}: an agent label must be its agent_label`);
      if (f.by !== 'human') out.push(`${at(f)}: a new surfaces label must be confirmed by a person`);
    }
  }
  for (const row of fs.readFileSync(HUMAN_LABELS, 'utf8').split('\n').filter(Boolean)) {
    const h = JSON.parse(row);
    const [dir, ...rest] = h.file.split('/');
    const repo = results.repos.find((x) => x.repo === dir.replace('__', '/'));
    if (h.source !== 'human' || !repo) continue;
    const file = rest.join('/');
    const label = h.label === 'TP' ? 'true-positive' : 'false-positive';
    const raw = rawFindings(r, repo);
    const here = (x) => [x.path, ...(x.also_in || [])].includes(`./${file}`) && x.line === h.line;
    // An older saved run has the two send rules under the category id `exfiltration_instruction`.
    const sends = ['credential_exfiltration_instruction', 'data_exfiltration_instruction', 'exfiltration_instruction'];
    const hit = raw.find((x) => sends.includes(ruleOf(x)) && here(x));
    const f = hit && repo.findings.find((x) => x.id === hit.id);
    if (f?.label && f.label !== label)
      out.push(
        `${repo.repo} ${escapeControls(f.id)}: labelled ${escapeControls(f.label)}, but labels.jsonl row ${h.n} says ${label}`,
      );
    if (!f && label === 'true-positive' && h.discovered !== false)
      out.push(
        `${repo.repo} ${escapeControls(file)}:${h.line}: labels.jsonl row ${h.n} is a true positive this run did not find`,
      );
  }
  return out;
}

function check() {
  const r = openRun();
  const out = problems(r, readJson(r.file, 'results.json'));
  for (const p of out) console.log(`  ${p}`);
  console.log(out.length ? `\n${out.length} problem(s)` : 'check: the run is complete');
  process.exit(out.length ? 1 : 0);
}

function report() {
  const r = openRun();
  const res = readJson(r.file, 'results.json');
  const prevName = earlierRuns(r)[0];
  const prev = prevName
    ? readJson(path.join(path.dirname(r.run), prevName, 'results.json'), `${prevName}/results.json`)
    : null;
  const all = res.repos.flatMap((x) => x.findings);
  const count = (pred) => all.filter(pred).length;
  const tally = (fs_) => {
    const t = {};
    for (const f of fs_) t[ruleOf(f)] = (t[ruleOf(f)] || 0) + 1;
    return Object.entries(t).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };
  const fps = (x) => x.findings.filter((f) => f.label === 'false-positive');
  const rules = (fs_) =>
    tally(fs_)
      .map(([k, n]) => `\`${field(k)}\` ×${n}`)
      .join(', ');
  const row = (x) => {
    const seen = new Set((prev?.repos.find((p) => p.repo === x.repo) || { findings: [] }).findings.map((f) => f.id));
    const pass = fps(x).length <= 1 ? 'yes' : 'no';
    const cells = [
      `${x.repo}${x.complete ? '' : ' (incomplete)'}`,
      `\`${x.commit.slice(0, 7)}\``,
      x.findings.length,
      x.findings.filter((f) => !seen.has(f.id)).length,
      fps(x).length,
      rules(fps(x)),
      pass,
    ];
    return `| ${cells.join(' | ')} |`;
  };
  // The labels carried into this run show what the scanner still finds; these show what it no longer does.
  const real = res.repos.flatMap((x) => {
    const old = prev?.repos.find((p) => p.repo === x.repo)?.findings ?? [];
    return old.filter((f) => f.label === 'true-positive').map((f) => x.findings.some((n) => n.id === f.id));
  });
  const high = all.filter((f) => f.ceiling);
  const head =
    '| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |\n|---|---|---:|---:|---:|---|---|';
  const gate = res.repos.filter((x) => x.gate);
  const apart = res.repos.filter((x) => !x.gate);
  const fresh = all.filter((f) => f.by !== 'carried');
  const overturned = (fs_) => fs_.filter((f) => f.agent_label && f.label !== f.agent_label).length;

  const lines = [
    `# ${r.benchmark} false positives: ${r.name}`,
    '',
    `- **Scanner:** glance-scanner ${field(res.scanner.version)} at \`${field(res.scanner.commit).slice(0, 7)}\`.`,
    `- **Command:** \`${res.command}\`, at each pin in [corpus.json](../../corpus.json) version ${res.corpus_version}.`,
    `- **Labels:** ${count((f) => f.by === 'human')} set by a person, ${count((f) => f.by === 'agent')} by the agent, ${count((f) => f.by === 'carried')} carried from earlier runs or the surfaces gate's labels; ${overturned(fresh)} of the agent's labels overturned by a person.`,
    `- **Previous run:** ${prevName || 'none'}.`,
    '',
    '## Beta gate: at most 1 false positive per scan',
    '',
    `${gate.filter((x) => fps(x).length <= 1).length} of ${gate.length} repos pass. Findings without a label, which could change that: ${gate.flatMap((x) => x.findings).filter((f) => !f.label).length}.`,
    '',
    `${real.filter(Boolean).length} of ${real.length} true positives of the previous run found, by id. A renamed rule changes the id.`,
    '',
    ...(high.length
      ? [`${high.length} true positives reported too high, not counted as false positives: ${rules(high)}.`, '']
      : []),
    head,
    ...gate.map(row),
    '',
  ];
  if (apart.length) lines.push('Outside the gate:', '', head, ...apart.map(row), '');
  lines.push(
    '## False positives by rule',
    '',
    'Repos in the gate only.',
    '',
    '| Rule | False positives |',
    '|---|---:|',
    ...tally(gate.flatMap(fps)).map(([k, n]) => `| \`${field(k)}\` | ${n} |`),
    '',
    '## Notes',
    '',
    'Anything a reader needs to trust these numbers: scans marked incomplete, and why.',
    '',
  );
  process.stdout.write(lines.join('\n'));
}

/**
 * Each repo cloned at its pin and scanned with this checkout's build and an empty
 * HOME, as the gates do, then `add`ed; then `report` into results.md. Labelling stays
 * with people. A repo that cannot be cloned or scanned is named, and the rest still run.
 */
function run() {
  if (process.argv.includes('--scanner')) fail("run scans with this checkout's build and takes no --scanner");
  const r = openRun();
  const gate = require('./gate.js');
  const work = path.resolve(arg('--work', path.join(os.tmpdir(), 'fp-benchmark')));
  fs.mkdirSync(work, { recursive: true });
  const self = (args, opts) => execFileSync(process.execPath, [__filename, ...args], { stdio: 'inherit', ...opts });
  try {
    gate.scannerIdentity();
  } catch (e) {
    fail(e.message);
  }
  let failed = 0;
  for (const pin of r.corpus.repos) {
    try {
      const dir = gate.checkout(pin, work);
      gate.scan(['scan', '--dir', dir, '--policy', 'balanced', '--json'], pin, dir, work, true);
      const report = path.join(work, `${pin.repo.replace('/', '__')}.report.json`);
      self(['add', '--run', r.run, '--repo', pin.repo, '--report', report, '--root', dir]);
    } catch (e) {
      console.error(escapeControls(`${pin.repo}: could not run: ${e.message}`));
      failed++;
    }
  }
  if (fs.existsSync(r.file)) {
    fs.writeFileSync(path.join(r.run, 'results.md'), self(['report', '--run', r.run], { stdio: 'pipe' }));
  }
  if (failed) fail(`${failed} of ${r.corpus.repos.length} repos could not run`);
}

const commands = { add, check, report, run };
const cmd = commands[process.argv[2]];
if (!cmd) fail('usage: fp-benchmark.js <add|check|report|run> --run <dir> ...');
cmd();
