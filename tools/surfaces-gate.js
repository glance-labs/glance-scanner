#!/usr/bin/env node
/**
 * The `surfaces` regression gate: runs `surfaces` on the repositories pinned in
 * the gate's own corpus, tests/surfaces-gate/corpus.json, and diffs a reduced
 * result with tests/surfaces-gate/expected/. tests/analyze-gate/README.md holds the
 * procedure, the shapes and the diff lines; tools/gate.js holds the run itself.
 *
 *   node tools/surfaces-gate.js run    [--repo <owner/name>] [--work <dir>]
 *   node tools/surfaces-gate.js update [--repo <owner/name>] [--work <dir>]
 *
 * Exit 0 same, 1 different, 2 could not run. Needs the network for the pins,
 * so it stays out of `npm test`.
 */
const path = require('node:path');
const gate = require('./gate.js');

const { unionKeys, line, incompleteLines, normalisePath } = gate;
const SEVERITIES = ['critical', 'high', 'medium', 'info'];
// Run from inside the clone, so no path of the work directory reaches the report.
const COMMAND = ['surfaces', '--dir', '.', '--policy', 'balanced', '--json'];
// The report lists that make a scan incomplete.
const INCOMPLETE = ['unparsed_configs', 'unrecognized_configs', 'unscanned_files', 'unscanned_dirs'];
// A rule row's key fields, in sort order.
const ROW_FIELDS = ['category', 'severity', 'context'];

function key(r) {
  return ROW_FIELDS.map((f) => r[f]).join('\0');
}

function byKey(rows) {
  return Object.fromEntries(rows.map((r) => [key(r), r]));
}

function describe(r) {
  return `${r.category}, severity ${r.severity}, context ${r.context}`;
}

/** Recorded `->` now when they differ, else the one value. */
function moved(w, n) {
  return w === n ? w : `${w} -> ${n}`;
}

/**
 * A surfaces report reduced to counts per category, severity and context, and
 * each finding's id. Ids key on content, never on where the clone sits. Never
 * a path of a finding or its evidence.
 */
function reduceReport(report, { repo, commit, dir, tmpRoots = [] }) {
  const findings = (report.findings || [])
    .map((f) => ({
      id: String(f.id),
      category: String(f.category),
      severity: String(f.severity).toLowerCase(),
      context: f.context ? String(f.context) : 'none',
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
      const what = `${moved(w.category, n.category)}, severity ${moved(w.severity, n.severity)}`;
      out.push(line('finding changed', `${id}: ${what}, context ${moved(w.context, n.context)}`));
    }
  }

  out.push(...incompleteLines(before.incomplete, after.incomplete));
  return out;
}

const SPEC = {
  name: 'surfaces-gate',
  corpusFile: path.join(gate.ROOT, 'tests', 'surfaces-gate', 'corpus.json'),
  expectedDir: path.join(gate.ROOT, 'tests', 'surfaces-gate', 'expected'),
  command: () => COMMAND,
  // `surfaces` applies ~/.glance/allow.yml; analyze's engines need the real home.
  emptyHome: true,
  // No engines: `surfaces` is the scanner's own code, so Node is the only other version.
  engines: async () => ({ engines: { node: process.version } }),
  reduce: reduceReport,
  diff: diffExpected,
  countFindings: (result) => result.findings.length,
  unpinned: () => [],
};

/** The gate's `main`; `over` replaces parts of the spec, as the tests do. */
function main(argv, say, over = {}) {
  return gate.runGate({ ...SPEC, ...over }, argv, say);
}

module.exports = { reduceReport, diffExpected, main, corpusFile: SPEC.corpusFile, expectedDir: SPEC.expectedDir };

if (require.main === module) gate.cli(SPEC);
