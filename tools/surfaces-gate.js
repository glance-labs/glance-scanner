#!/usr/bin/env node
/**
 * The `surfaces` regression gate: runs `surfaces` on the repositories pinned in
 * the gate's own corpus, tests/surfaces-gate/corpus.json, and diffs a reduced
 * result with tests/surfaces-gate/expected/, and checks a person's labels in
 * tests/surfaces-gate/labels/ where a repo has them. docs/gates/README.md
 * holds the procedure, the shapes and the diff lines; tools/gate.js holds the
 * run itself.
 *
 *   node tools/surfaces-gate.js run    [--repo <owner/name>] [--work <dir>]
 *   node tools/surfaces-gate.js update [--repo <owner/name>] [--work <dir>]
 *
 * Exit 0 same, 1 different or a label broken, 2 could not run. Needs the
 * network for the pins, so it stays out of `npm test`.
 */
const path = require('node:path');
const gate = require('./gate.js');

const { unionKeys, line, incompleteLines, normalisePath } = gate;
const SEVERITIES = ['critical', 'high', 'medium', 'info'];
// Run from inside the clone, so no path of the work directory reaches the report.
const COMMAND = ['scan', '--dir', '.', '--policy', 'balanced', '--json'];
// The report lists that make a scan incomplete.
const INCOMPLETE = ['unparsed_configs', 'unrecognized_configs', 'unscanned_files', 'unscanned_dirs'];
// A rule row's key fields, in sort order.
const ROW_FIELDS = ['rule', 'severity', 'contexts'];

function key(r) {
  return ROW_FIELDS.map((f) => r[f]).join('\0');
}

function byKey(rows) {
  return Object.fromEntries(rows.map((r) => [key(r), r]));
}

/** The contexts of a row as printed: joined in order, or `none`. */
function shown(contexts) {
  return contexts.join('+') || 'none';
}

function describe(r) {
  return `${r.rule}, severity ${r.severity}, contexts ${shown(r.contexts)}`;
}

/** Recorded `->` now when they differ, else the one value. */
function moved(w, n) {
  return w === n ? w : `${w} -> ${n}`;
}

/**
 * A surfaces report reduced to counts per rule, severity and contexts, and
 * each finding's id. Ids key on content, never on where the clone sits. Never
 * a path of a finding or its evidence.
 */
function reduceReport(report, { repo, commit, dir, tmpRoots = [] }) {
  const findings = (report.findings || [])
    .map((f) => ({
      id: String(f.id),
      rule: String(f.rule),
      severity: String(f.severity).toLowerCase(),
      contexts: (f.contexts || []).map(String),
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const rows = new Map();
  for (const { id: _id, ...row } of findings) {
    const k = key(row);
    if (rows.has(k)) rows.get(k).count++;
    else rows.set(k, { ...row, count: 1 });
  }
  const severity = {};
  for (const s of SEVERITIES) severity[s] = Number(report.counts?.[s]) || 0;
  const incomplete = INCOMPLETE.flatMap((list) =>
    (report[list] || []).map((p) => `${list}: ${normalisePath(p, { dir, tmpRoots })}`),
  ).sort();
  return {
    repo,
    commit,
    severity,
    rules: [...rows.values()].sort((a, b) => (key(a) < key(b) ? -1 : 1)),
    findings,
    incomplete,
  };
}

/** One line per difference between a recorded result and this run's, recorded `->` now. */
function diffExpected(before, after) {
  const out = [];
  if (before.commit !== after.commit) out.push(line('commit changed', `${before.commit} -> ${after.commit}`));
  for (const s of SEVERITIES) {
    if (before.severity[s] !== after.severity[s]) {
      out.push(line('severity total', `our severity ${s}: count ${before.severity[s]} -> ${after.severity[s]}`));
    }
  }

  const wasRows = byKey(before.rules);
  const nowRows = byKey(after.rules);
  for (const k of unionKeys(wasRows, nowRows)) {
    const w = wasRows[k];
    const n = nowRows[k];
    if (!n) out.push(line('rule gone', `${describe(w)}: count ${w.count}`));
    else if (!w) out.push(line('rule added', `${describe(n)}: count ${n.count}`));
    else if (w.count !== n.count) out.push(line('count changed', `${describe(w)}: count ${w.count} -> ${n.count}`));
  }

  const was = Object.fromEntries(before.findings.map((f) => [f.id, f]));
  const now = Object.fromEntries(after.findings.map((f) => [f.id, f]));
  for (const id of unionKeys(was, now)) {
    const w = was[id];
    const n = now[id];
    if (!n) out.push(line('finding gone', `${id}: ${describe(w)}`));
    else if (!w) out.push(line('finding added', `${id}: ${describe(n)}`));
    else if (key(w) !== key(n)) {
      const what = `${moved(w.rule, n.rule)}, severity ${moved(w.severity, n.severity)}`;
      out.push(line('finding changed', `${id}: ${what}, contexts ${moved(shown(w.contexts), shown(n.contexts))}`));
    }
  }

  out.push(...incompleteLines(before.incomplete, after.incomplete));
  return out;
}

/** Higher is more severe; 0 for a value that is not a severity. */
const rank = (s) => (SEVERITIES.includes(s) ? SEVERITIES.length - SEVERITIES.indexOf(s) : 0);

/** What is wrong with a label's `floor` or `ceiling`, or null. */
function gapProblem(l) {
  if (l.floor && l.ceiling) return 'floor and ceiling cannot both be set';
  const real = l.label === 'true-positive';
  if (l.floor && !(real && rank(l.floor) > 0 && rank(l.floor) < rank(l.severity)))
    return "floor must be a severity below a true-positive's";
  if (l.ceiling && !(real && rank(l.severity) > 0 && rank(l.ceiling) > rank(l.severity)))
    return "ceiling must be a severity above a true-positive's";
  return null;
}

/**
 * Whether a label's known gap is still open (docs/gates/README.md#labels): the label holds the right severity,
 * and the scanner sits between it and `floor` or `ceiling`. Under `ceiling` it may still miss the contexts that lower it.
 */
function gapOpen(l, found) {
  if (l.rule !== found.rule) return false;
  const [now, right] = [rank(found.severity), rank(l.severity)];
  const want = l.contexts || [];
  const has = found.contexts || [];
  if (l.ceiling) return now > right && now <= rank(l.ceiling) && has.every((c) => want.includes(c));
  return Boolean(l.floor) && now < right && now >= rank(l.floor) && has.join() === want.join();
}

/** This run against a person's labels: `broken` fails the gate, `mismatches` never do. docs/gates/README.md#labels. */
function checkLabels(labels, result) {
  const now = new Map(result.findings.map((f) => [f.id, f]));
  const tally = {
    'true-positive': { held: 0, total: 0 },
    'downgraded-ok': { held: 0, total: 0 },
    'false-positive': { held: 0, total: 0 },
  };
  const broken = [];
  const mismatches = [];
  for (const l of labels.findings) {
    if (!tally[l.label]) throw new Error(`${l.id}: label ${l.label} is not one of ${Object.keys(tally).join(', ')}`);
    const found = now.get(l.id);
    const labelled = { ...l, contexts: l.contexts || [] };
    const problem = gapProblem(l);
    if (problem) throw new Error(`${l.id}: ${problem}`);
    const gap = Boolean(found) && gapOpen(l, found);
    const matched =
      l.label === 'false-positive' ? Boolean(found) : gap || (Boolean(found) && key(found) === key(labelled));
    // A closed gap breaks, as a passing todo fails the run: its fix drops the bound.
    const closed = matched && Boolean(l.floor || l.ceiling) && !gap;
    const held = matched && !closed;
    tally[l.label].held += held ? 1 : 0;
    tally[l.label].total++;
    if (l.label === 'false-positive') {
      if (found) mismatches.push(line('false positive', `${l.id}: ${describe(found)}`));
      continue;
    }
    if (gap) {
      const contexts =
        shown(found.contexts) === shown(labelled.contexts) ? '' : `, contexts ${shown(labelled.contexts)}`;
      mismatches.push(line('known gap', `${l.id}: ${describe(found)}, should be ${l.severity}${contexts}`));
    }
    const bound = l.floor ? `floor ${l.floor}` : `ceiling ${l.ceiling}`;
    if (closed) broken.push(line('label broken', `${l.id}: known gap closed, drop ${bound}`));
    if (matched) continue;
    const was = `${l.label}${l.class ? ` ${l.class}` : ''}`;
    broken.push(line('label broken', `${l.id}: ${was}, ${describe(labelled)} -> ${found ? describe(found) : 'gone'}`));
  }
  const ids = new Set(labels.findings.map((l) => l.id));
  const unlabelled = result.findings.filter((f) => !ids.has(f.id));
  // Partial labels are a repo part way through labelling: its unlabelled findings are expected.
  if (labels.complete) mismatches.push(...unlabelled.map((f) => line('unlabelled', `${f.id}: ${describe(f)}`)));
  const [tp, ok, fp] = Object.values(tally).map((t) => `${t.held} of ${t.total}`);
  const which = labels.complete ? 'labels' : 'labels (partial)';
  const score = `${which}: ${tp} true positives held, ${ok} downgraded-ok held, ${fp} false positives still reported, ${unlabelled.length} unlabelled`;
  return { broken, mismatches, score };
}

const SPEC = {
  name: 'surfaces-gate',
  corpusFile: path.join(gate.ROOT, 'tests', 'surfaces-gate', 'corpus.json'),
  expectedDir: path.join(gate.ROOT, 'tests', 'surfaces-gate', 'expected'),
  labelsDir: path.join(gate.ROOT, 'tests', 'surfaces-gate', 'labels'),
  command: () => COMMAND,
  // `surfaces` applies ~/.glance/allow.yml, so the run gets an empty home.
  emptyHome: true,
  // No engines: `surfaces` is the scanner's own code, so Node is the only other version.
  engines: async () => ({ engines: { node: process.version } }),
  reduce: reduceReport,
  diff: diffExpected,
  checkLabels,
  countFindings: (result) => result.findings.length,
  unpinned: () => [],
};

/** The gate's `main`; `over` replaces parts of the spec, as the tests do. */
function main(argv, say, over = {}) {
  return gate.runGate({ ...SPEC, ...over }, argv, say);
}

module.exports = {
  reduceReport,
  diffExpected,
  checkLabels,
  gapProblem,
  gapOpen,
  main,
  corpusFile: SPEC.corpusFile,
  expectedDir: SPEC.expectedDir,
  labelsDir: SPEC.labelsDir,
};

if (require.main === module) gate.cli(SPEC);
