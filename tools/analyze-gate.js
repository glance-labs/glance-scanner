#!/usr/bin/env node
/**
 * The `analyze` regression gate: runs `analyze` with the live engines on the
 * repositories pinned in tests/analyze-gate/corpus.json and diffs a reduced
 * result with tests/analyze-gate/expected/, and checks the caps in
 * tests/analyze-gate/labels/ where a repo has them. docs/gates/README.md
 * holds the shapes and diff lines; tools/gate.js holds the run itself.
 *
 *   node tools/analyze-gate.js run    [--repo <owner/name>] [--work <dir>]
 *   node tools/analyze-gate.js update [--repo <owner/name>] [--work <dir>]
 *
 * Exit 0 same, 1 different or a label broken, 2 could not run. Needs the
 * network and the engines, so it stays out of `npm test`.
 */
const crypto = require('node:crypto');
const path = require('node:path');
const gate = require('./gate.js');

const { CouldNotRun, unionKeys, line, incompleteLines, normalisePath, identityLine, versionsLine, sh } = gate;
const GATE = path.join(gate.ROOT, 'tests', 'analyze-gate');
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
const SEMGREP_DEFAULT_URL = 'https://semgrep.dev/c/p/default';
// A rule row's key fields, in sort order.
const ROW_FIELDS = ['engine', 'rule', 'engineSeverity', 'category', 'severity'];
// The engines `analyze --with-all-checks` can start, and how each names its version.
const ENGINE_TOOLS = [
  ['semgrep', 'semgrep'],
  ['detect-secrets', 'detect_secrets'],
  ['bandit', 'bandit'],
  ['pylint', 'pylint'],
  ['pip-audit', 'pip_audit'],
  ['npm', null],
];
// Advisory databases read live, so their counts move with no version change.
const UNPINNED = { 'npm audit': 'npm audit advisories', 'pip-audit': 'pip-audit advisories' };

function yesNo(ran) {
  return ran ? 'yes' : 'no';
}

/** A finding's engine sources; the first supplies its row. A report without `sources` gives one from `tools`. */
function sourcesOf(finding) {
  if (Array.isArray(finding.sources) && finding.sources.length) return finding.sources;
  const tool = finding.tools?.[0] || 'unknown';
  return [{ tool, rule: finding.rules?.[0] || tool, severity: 'none' }];
}

function sortRows(rows) {
  return rows.sort((a, b) => {
    for (const f of ROW_FIELDS) if (a[f] !== b[f]) return a[f] < b[f] ? -1 : 1;
    return 0;
  });
}

function sortedObject(o) {
  return Object.fromEntries(
    Object.keys(o)
      .sort()
      .map((k) => [k, o[k]]),
  );
}

/**
 * An analyze report reduced to counts and rule names. Never a finding id, the
 * path of a finding, a message, `details` or matched text: detect-secrets'
 * `hashed_secret` is an unsalted SHA-1 of the secret.
 */
function reduceReport(report, { repo, commit, dir, tmpRoots = [] }) {
  const norm = (s) => normalisePath(s, { dir, tmpRoots });
  const engines = {};
  for (const e of report.engines || []) {
    engines[e.name] = { ran: Boolean(e.ran), findings: Number(e.findings) || 0 };
    if (e.reason) engines[e.name].reason = norm(e.reason);
  }
  const severity = {};
  for (const s of SEVERITIES) severity[s] = Number(report.summary?.[s]) || 0;

  const rows = new Map();
  const folds = {};
  let reported = 0;
  const findings = report.findings || [];
  for (const f of findings) {
    const sources = sourcesOf(f);
    reported += sources.length;
    const lead = sources[0];
    const row = {
      engine: String(lead.tool),
      rule: String(lead.rule),
      engineSeverity: String(lead.severity || 'none'),
      category: String(f.category),
      severity: String(f.severity).toLowerCase(),
    };
    const key = rowKey(row);
    if (rows.has(key)) rows.get(key).count++;
    else rows.set(key, { ...row, count: 1 });
    if (sources.length > 1) {
      // Sorted here, since a finding keeps its engines in the order they reported.
      const fold = sources
        .map((s) => s.tool)
        .sort()
        .join('+');
      folds[fold] = (folds[fold] || 0) + 1;
    }
  }
  return {
    repo,
    commit,
    engines: sortedObject(engines),
    severity,
    rules: sortRows([...rows.values()]),
    folds: sortedObject(folds),
    dedup: { reported, unified: findings.length },
    incomplete: (report.incomplete || []).map(norm).sort(),
  };
}

function rowKey(r) {
  return ROW_FIELDS.map((f) => r[f]).join('\0');
}

/** Rows are paired across two results by engine, rule and engine severity. */
function pairKey(r) {
  return ROW_FIELDS.slice(0, 3)
    .map((f) => r[f])
    .join('\0');
}

function describeRule(r, { severity = true, category = true } = {}) {
  const parts = [`${r.engine} ${r.rule}`];
  if (r.engineSeverity !== 'none') parts.push(`${r.engine} severity ${r.engineSeverity}`);
  if (severity) parts.push(`our severity ${r.severity}`);
  if (category) parts.push(`our category ${r.category}`);
  return parts.join(', ');
}

function ruleLines(before, after) {
  const out = [];
  const group = (rows) => {
    const m = new Map();
    for (const r of rows) {
      const k = pairKey(r);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(r);
    }
    return m;
  };
  const b = group(before);
  const a = group(after);
  const keys = unionKeys(Object.fromEntries(b), Object.fromEntries(a));
  for (const k of keys) {
    const was = b.get(k) || [];
    const now = a.get(k) || [];
    if (was.length === 1 && now.length === 1 && was[0].count === now[0].count) {
      const [w, n] = [was[0], now[0]];
      if (w.severity !== n.severity && w.category === n.category) {
        out.push(
          line(
            'severity changed',
            `${describeRule(w, { severity: false })}: our severity ${w.severity} -> ${n.severity}, count ${w.count}`,
          ),
        );
        continue;
      }
      if (w.category !== n.category && w.severity === n.severity) {
        out.push(
          line(
            'category changed',
            `${describeRule(w, { category: false })}: our category ${w.category} -> ${n.category}, count ${w.count}`,
          ),
        );
        continue;
      }
    }
    const nowByKey = new Map(now.map((r) => [rowKey(r), r]));
    const wasByKey = new Map(was.map((r) => [rowKey(r), r]));
    for (const w of was) {
      const n = nowByKey.get(rowKey(w));
      if (!n) out.push(line('rule gone', `${describeRule(w)}: count ${w.count}`));
      else if (n.count !== w.count)
        out.push(line('count changed', `${describeRule(w)}: count ${w.count} -> ${n.count}`));
    }
    for (const n of now) {
      if (!wasByKey.has(rowKey(n))) out.push(line('rule added', `${describeRule(n)}: count ${n.count}`));
    }
  }
  return out;
}

/** One line per difference between a recorded result and this run's, recorded `->` now. */
function diffExpected(before, after) {
  const out = [];
  if (before.commit !== after.commit) out.push(line('commit changed', `${before.commit} -> ${after.commit}`));

  for (const name of unionKeys(before.engines, after.engines)) {
    const w = before.engines[name];
    const n = after.engines[name];
    if (!w) {
      out.push(line('engine added', `${name}: ran ${yesNo(n.ran)}, count ${n.findings}`));
      continue;
    }
    if (!n) {
      out.push(line('engine gone', `${name}: ran ${yesNo(w.ran)}, count ${w.findings}`));
      continue;
    }
    if (w.ran !== n.ran) out.push(line('engine ran', `${name}: ran ${yesNo(w.ran)} -> ${yesNo(n.ran)}`));
    if (w.findings !== n.findings) {
      out.push(line('engine total', `${name}, before dedup: count ${w.findings} -> ${n.findings}`));
    }
    if ((w.reason || '') !== (n.reason || '')) {
      out.push(
        line('engine reason', `${name}: ${JSON.stringify(w.reason || '')} -> ${JSON.stringify(n.reason || '')}`),
      );
    }
  }

  for (const s of SEVERITIES) {
    if (before.severity[s] !== after.severity[s]) {
      out.push(line('severity total', `our severity ${s}: count ${before.severity[s]} -> ${after.severity[s]}`));
    }
  }

  out.push(...ruleLines(before.rules, after.rules));

  for (const f of unionKeys(before.folds, after.folds)) {
    const w = before.folds[f] || 0;
    const n = after.folds[f] || 0;
    if (w !== n) out.push(line('fold changed', `${f}: count ${w} -> ${n}`));
  }

  if (before.dedup.reported !== after.dedup.reported) {
    out.push(line('dedup in', `engine findings: count ${before.dedup.reported} -> ${after.dedup.reported}`));
  }
  if (before.dedup.unified !== after.dedup.unified) {
    out.push(line('dedup out', `report findings: count ${before.dedup.unified} -> ${after.dedup.unified}`));
  }

  out.push(...incompleteLines(before.incomplete, after.incomplete, { escaped: true }));
  return out;
}

function toolVersion(bin, module) {
  const first = (r) => (r.status === 0 ? `${r.stdout}${r.stderr}`.trim().split('\n')[0].trim() : null);
  return (
    first(sh(bin, ['--version'])) ||
    (module &&
      (first(sh('python3', ['-m', module, '--version'])) || first(sh('python', ['-m', module, '--version'])))) ||
    'not found'
  );
}

async function rulesetIdentity() {
  // JSON asked for by name: the registry answers curl with YAML and fetch with JSON.
  const res = await fetch(SEMGREP_DEFAULT_URL, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new CouldNotRun(`${SEMGREP_DEFAULT_URL}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  let rules;
  try {
    rules = JSON.parse(body.toString('utf8')).rules.length;
  } catch {
    throw new CouldNotRun(`${SEMGREP_DEFAULT_URL}: not a JSON rule set`);
  }
  return { 'semgrep p/default': { sha256: crypto.createHash('sha256').update(body).digest('hex'), rules } };
}

async function engineIdentity() {
  const engines = {};
  for (const [bin, module] of ENGINE_TOOLS) engines[bin] = toolVersion(bin, module);
  engines.node = process.version;
  return { engines, rulesets: await rulesetIdentity() };
}

/**
 * This run against a person's labels: `at_most` caps a severity's count, such as
 * no critical on a repo whose secrets are all synthetic. `analyze` keeps no
 * finding ids, so its labels are on counts.
 */
function checkLabels(labels, result) {
  const caps = Object.entries(labels.at_most || {});
  if (!caps.length) throw new Error('at_most caps no severity, so it checks nothing');
  for (const [sev, max] of caps) {
    if (!Object.hasOwn(result.severity, sev) || !Number.isInteger(max) || max < 0)
      throw new Error(`at_most ${sev}: ${max} is not a whole number at or above 0 for one of our severities`);
  }
  const broken = caps
    .filter(([sev, max]) => result.severity[sev] > max)
    .map(([sev, max]) => line('label broken', `our severity ${sev}: count ${result.severity[sev]}, at most ${max}`));
  const score = `labels: ${caps.map(([sev, max]) => `${sev} ${result.severity[sev]} of at most ${max}`).join(', ')}`;
  return { broken, mismatches: [], score };
}

const SPEC = {
  name: 'analyze-gate',
  corpusFile: path.join(GATE, 'corpus.json'),
  expectedDir: path.join(GATE, 'expected'),
  labelsDir: path.join(GATE, 'labels'),
  command: (corpus) => corpus.command,
  engines: engineIdentity,
  reduce: reduceReport,
  diff: diffExpected,
  checkLabels,
  countFindings: (result) => result.dedup.unified,
  unpinned: (result) =>
    Object.keys(UNPINNED)
      .filter((n) => result.engines[n]?.ran)
      .map((n) => UNPINNED[n]),
};

function parseArgs(argv) {
  return gate.parseArgs(argv, 'usage: node tools/analyze-gate.js run|update [--repo <owner/name>] [--work <dir>]');
}

module.exports = {
  reduceReport,
  diffExpected,
  checkLabels,
  identityLine,
  versionsLine,
  normalisePath,
  parseArgs,
  corpusFile: SPEC.corpusFile,
  expectedDir: SPEC.expectedDir,
  labelsDir: SPEC.labelsDir,
};

if (require.main === module) gate.cli(SPEC);
