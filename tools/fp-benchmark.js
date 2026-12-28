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
const HUMAN_FROM = 'exfil-labels';

// Ids and rules come from the scanned tree's report: escaped
// for the terminal, and whitelisted for the Markdown GitHub renders.
let escapeControls;
let renderField;
let deprecatedIdsFor;
try {
  ({ escapeControls, renderField } = require('../dist/render-safe'));
  ({ deprecatedIdsFor } = require('../dist/sarif/rules'));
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

const alike = (o, f) => o.severity === f.severity && contextsOf(o) === contextsOf(f);

/** One rule, or an old finding under a name that rule has since replaced. */
const sameRule = (o, f) =>
  ruleOf(o) === ruleOf(f) || deprecatedIdsFor(`surfaces/${ruleOf(f)}`).includes(`surfaces/${ruleOf(o)}`);

/**
 * The finding of an older entry that is `f`. A renamed rule changes the id, so at one commit the place decides, when a
 * single finding of each run is there. Under an unchanged rule name, a new id is another finding.
 */
function earlierOf(old, entry, f) {
  const byId = old.findings.find((o) => o.id === f.id);
  if (byId || old.commit !== entry.commit) return byId;
  const twin = (a, b) => a.path === b.path && a.line === b.line;
  const was = old.findings.filter((o) => twin(o, f) && sameRule(o, f));
  const now = entry.findings.filter((x) => was[0] && twin(was[0], x) && sameRule(was[0], x));
  return was.length === 1 && now.length === 1 && ruleOf(was[0]) !== ruleOf(f) ? was[0] : undefined;
}

/** The newest earlier run that scanned this repo, and what it recorded. */
function lastScan(r, repo) {
  for (const name of earlierRuns(r)) {
    const prev = readJson(path.join(path.dirname(r.run), name, 'results.json'), `${name}/results.json`);
    const old = prev.repos.find((x) => x.repo === repo);
    if (old) return { name, old };
  }
  return { name: null, old: null };
}

/** Copy labels from that run, for findings that did not change. Returns its name. */
function carry(r, entry) {
  const { name, old } = lastScan(r, entry.repo);
  for (const f of old ? entry.findings : []) {
    const o = earlierOf(old, entry, f);
    if (!o?.label || !alike(o, f) || !sameRule(o, f)) continue;
    Object.assign(f, {
      triage: o.triage,
      agent_label: o.agent_label,
      label: o.label,
      by: 'carried',
      from: o.by === 'carried' && o.from !== HUMAN_FROM ? o.from : name,
    });
    if (o.note) f.note = o.note;
  }
  return name;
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
    const l = sameGateLabel(labels, f);
    if (!f.label && l) Object.assign(f, { label: l.label, by: 'carried', from: GATE_FROM, note: l.note });
  }
}

const SENDS = ['credential_exfiltration_instruction', 'data_exfiltration_instruction'];

/** A person's row in labels.jsonl for a send finding, unless it is a true positive at another severity. */
function humanRow(repo, f) {
  if (!SENDS.includes(ruleOf(f))) return undefined;
  return humanRows().find(
    (h) =>
      h.file === `${repo.replace('/', '__')}/${f.path}` &&
      h.line === f.line &&
      (h.label === 'FP' || h.severity === f.severity),
  );
}

const humanRows = () =>
  fs
    .readFileSync(HUMAN_LABELS, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((row) => JSON.parse(row))
    .filter((h) => h.source === 'human');
const humanLabel = (h) => (h.label === 'TP' ? 'true-positive' : 'false-positive');

/** Labels for send findings still without one, from labels.jsonl. */
function carryHuman(entry) {
  for (const f of entry.findings) {
    const h = !f.label && humanRow(entry.repo, f);
    // A row names a line, not a finding: with two sends there, a person decides.
    const sends = entry.findings.filter((x) => SENDS.includes(ruleOf(x)) && x.path === f.path && x.line === f.line);
    if (!h || sends.length > 1) continue;
    Object.assign(f, {
      label: humanLabel(h),
      by: 'carried',
      from: HUMAN_FROM,
      note: h.note || `labels.jsonl row ${h.n}`,
    });
  }
}

/** The gate's label for a finding the scanner still reports as labelled; a changed one needs a fresh label. */
function sameGateLabel(labels, f) {
  const l = labels.get(f.id);
  if (!l || l.severity !== f.severity || ruleOf(l) !== ruleOf(f)) return null;
  return contextsOf(l) === contextsOf(f) ? l : null;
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
  const prevName = carry(r, entry);
  const fromRuns = entry.findings.filter((f) => f.label).length;
  carryGate(entry);
  const fromGate = entry.findings.filter((f) => f.from === GATE_FROM).length;
  carryHuman(entry);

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
  const fromHuman = entry.findings.length - open - fromRuns - fromGate;
  console.log(
    `${repo}: ${entry.findings.length} findings, ${fromRuns} carried from ${prevName || 'no earlier run'}${fromGate ? `, ${fromGate} from the surfaces gate's labels` : ''}${fromHuman ? `, ${fromHuman} from labels.jsonl` : ''}, ${open} to label${entry.complete ? '' : ' (incomplete scan)'}`,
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
      const g = sameGateLabel(gated, f);
      if (g && g.label !== f.label)
        out.push(
          `${at(f)}: labelled ${escapeControls(f.label)}, but the surfaces gate labels it ${escapeControls(g.label)}`,
        );
      if (f.by === 'carried') {
        if (!earlier.has(f.from) && !(f.from === GATE_FROM && g) && !(f.from === HUMAN_FROM && humanRow(repo.repo, f)))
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
  for (const h of humanRows()) {
    const [dir, ...rest] = h.file.split('/');
    const repo = results.repos.find((x) => x.repo === dir.replace('__', '/'));
    if (!repo) continue;
    const file = rest.join('/');
    const label = humanLabel(h);
    const rawFile = path.join(r.run, repo.raw);
    const raw = fs.existsSync(rawFile) ? readJson(rawFile, repo.raw).findings : [];
    const here = (x) => [x.path, ...(x.also_in || [])].includes(`./${file}`) && x.line === h.line;
    // An older saved run has the two send rules under the category id `exfiltration_instruction`.
    const sends = [...SENDS, 'exfiltration_instruction'];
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
  const before = new Map(res.repos.map((x) => [x.repo, lastScan(r, x.repo).old]));
  const all = res.repos.flatMap((x) => x.findings);
  const count = (pred) => all.filter(pred).length;
  const tally = (fs_) => {
    const t = {};
    for (const f of fs_) t[ruleOf(f)] = (t[ruleOf(f)] || 0) + 1;
    return Object.entries(t).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  };
  const fps = (x) => x.findings.filter((f) => f.label === 'false-positive');
  const open = (x) => x.findings.filter((f) => !f.label);
  const verdict = (x) => {
    if (fps(x).length > 1) return 'no';
    return fps(x).length + open(x).length > 1 ? 'not known' : 'yes';
  };
  const row = (x) => {
    const old = before.get(x.repo);
    const rules = tally(fps(x))
      .map(([k, n]) => `\`${field(k)}\` ×${n}`)
      .join(', ');
    const cells = [
      `${x.repo}${x.complete ? '' : ' (incomplete)'}`,
      `\`${x.commit.slice(0, 7)}\``,
      x.findings.length,
      x.findings.filter((f) => !old || !earlierOf(old, x, f)).length,
      open(x).length,
      fps(x).length,
      rules,
      verdict(x),
    ];
    return `| ${cells.join(' | ')} |`;
  };
  const head =
    '| Repo | Commit | Findings | New | Not labelled | False positives | Rules of the false positives | At most 1 |\n|---|---|---:|---:|---:|---:|---|---|';
  const gate = res.repos.filter((x) => x.gate);
  const apart = res.repos.filter((x) => !x.gate);
  const fresh = all.filter((f) => f.by !== 'carried');
  const overturned = (fs_) => fs_.filter((f) => f.agent_label && f.label !== f.agent_label).length;

  const waiting = gate.filter((x) => verdict(x) === 'not known').length;
  const gone = res.repos.flatMap((x) => {
    const old = before.get(x.repo);
    const kept = new Set(old ? x.findings.map((f) => earlierOf(old, x, f)) : []);
    return (old?.findings || []).filter((o) => o.label && !kept.has(o)).map((o) => ({ ...o, repo: x.repo }));
  });

  const lines = [
    `# ${r.benchmark} false positives: ${r.name}`,
    '',
    `- **Scanner:** glance-scanner ${field(res.scanner.version)} at \`${field(res.scanner.commit).slice(0, 7)}\`.`,
    `- **Command:** \`${res.command}\`, at each pin in [corpus.json](../../corpus.json) version ${res.corpus_version}.`,
    `- **Labels:** ${count((f) => f.by === 'human')} set by a person, ${count((f) => f.by === 'agent')} by the agent, ${count((f) => f.by === 'carried')} carried from earlier runs, the surfaces gate's labels or labels.jsonl; ${count((f) => !f.label)} not labelled; ${overturned(fresh)} of the agent's labels overturned by a person.`,
    `- **Previous run:** ${prevName || 'none'}.`,
    '',
    '## Beta gate: at most 1 false positive per scan',
    '',
    `${gate.filter((x) => verdict(x) === 'yes').length} of ${gate.length} repos pass.${waiting ? ` ${waiting} cannot be decided until their findings are labelled.` : ''}`,
    '',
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
    '## Labelled in the previous run, not found now',
    '',
    ...(gone.length
      ? [
          '| Repo | File | Line | Rule | Label |\n|---|---|---:|---|---|',
          ...gone.map(
            (o) =>
              `| ${o.repo} | ${o.path.split('/').map(field).join('/')} | ${o.line ?? ''} | \`${field(ruleOf(o))}\` | ${o.label} |`,
          ),
        ]
      : ['None.']),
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
