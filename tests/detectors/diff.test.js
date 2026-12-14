#!/usr/bin/env node

/**
 * The byte-identity harness. `GLANCE_DETECTORS=modular` is a second way to
 * express the shipped detectors and must not change what they find. Every
 * fixture, and the ECC pin when checked out, runs through both
 * paths; the finding sets must match in ids, categories, severities, lines,
 * evidence and contexts. Every category is compared, not only migrated ones.
 *
 * The control: each migrated category must produce a non-zero count on each
 * side, or deleting every rule in both packages would pass.
 * `GLANCE_DIFF_INJECT_DRIFT=1` drops one modular finding; the run must then
 * fail and name it, which proves the comparison sees something.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'surfaces');
const { scanSurfaces } = require(path.join(ROOT, 'dist', 'surfaces'));

/** Categories the two migrated packages emit. The control asserts on these. */
const MIGRATED = ['prompt_injection', 'unencrypted_transport'];

const NOW = '2026-08-30T00:00:00Z';
const OPTS = { now: NOW, engineVersion: 'test', evidence: true };

let pass = 0,
  fail = 0,
  skip = 0;
const skipReasons = [];
const failures = [];

function ok(name, detail) {
  pass++;
  console.log(`  ok    ${name}${detail ? `  ${detail}` : ''}`);
}
function bad(name, detail) {
  fail++;
  failures.push(name);
  console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
}

/** Every markdown fixture, as instruction files. */
function instructionFiles() {
  const out = [];
  const walk = (dir) => {
    for (const n of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        walk(p);
        continue;
      }
      if (/\.(md|txt)$/i.test(n)) out.push(p);
    }
  };
  walk(FIX);
  return out;
}

/** Every JSON fixture that parses as an inventory. */
function inventories() {
  const out = [];
  const walk = (dir) => {
    for (const n of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, n);
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        walk(p);
        continue;
      }
      if (!/\.json$/i.test(n)) continue;
      try {
        const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (doc && doc.schema === 1 && Array.isArray(doc.mcp_servers))
          out.push({ name: path.relative(FIX, p), inv: doc });
      } catch {
        /* not an inventory */
      }
    }
  };
  walk(FIX);
  return out;
}

/**
 * The ECC pin, when `tools/surfaces-gate.js` has cloned it into `.corpus-cache`.
 * Never cloned here: the suite runs offline. Absent is a loud skip counted on
 * the final line; present but undiscoverable is a failure, so a corpus that
 * stopped parsing never passes as one never cloned. `GLANCE_DIFF_CORPUS`
 * points elsewhere, so `diff-summary.test.js` can exercise all three states.
 */
function pinnedCorpus() {
  const checkout = process.env.GLANCE_DIFF_CORPUS
    ? path.resolve(process.env.GLANCE_DIFF_CORPUS)
    : path.join(ROOT, '.corpus-cache', 'affaan-m__ECC');
  // lstat, not existsSync: a dangling symlink is a checkout that broke, and
  // existsSync follows the link and would call it absent.
  try {
    fs.lstatSync(checkout);
  } catch {
    return { state: 'absent', root: checkout };
  }
  const { discoverSurfaces } = require(path.join(ROOT, 'dist', 'surfaces'));
  try {
    return { state: 'present', root: checkout, inv: discoverSurfaces({ dir: checkout }).inventory };
  } catch (e) {
    return { state: 'broken', root: checkout, error: e?.message ? e.message : String(e) };
  }
}

function setFlag(on) {
  if (on) process.env.GLANCE_DETECTORS = 'modular';
  else delete process.env.GLANCE_DETECTORS;
}

/** A finding, as a comparable string. Everything that reaches a consumer. */
function key(f) {
  return [
    f.id,
    f.category,
    f.severity,
    f.surface,
    f.line === undefined ? '-' : f.line,
    f.end_line === undefined ? '-' : f.end_line,
    f.context || '-',
    f.occurrences === undefined ? '-' : f.occurrences,
    JSON.stringify(f.evidence === undefined ? null : f.evidence),
  ].join(' | ');
}

async function bothPaths(inv, policy) {
  setFlag(false);
  const legacy = await scanSurfaces(inv, Object.assign({}, OPTS, { policy }));
  setFlag(true);
  const modular = await scanSurfaces(inv, Object.assign({}, OPTS, { policy }));
  setFlag(false);
  return { legacy: legacy.findings, modular: modular.findings };
}

function compare(_label, legacy, modular) {
  let mod = modular;

  // The control on the control. Drop one finding of a migrated category from
  // the modular side; the comparison below must notice.
  if (process.env.GLANCE_DIFF_INJECT_DRIFT === '1') {
    const victim = mod.findIndex((f) => MIGRATED.indexOf(f.category) !== -1);
    if (victim !== -1) mod = mod.slice(0, victim).concat(mod.slice(victim + 1));
  }

  const A = legacy.map(key);
  const B = mod.map(key);
  const onlyLegacy = A.filter((x) => B.indexOf(x) === -1);
  const onlyModular = B.filter((x) => A.indexOf(x) === -1);

  if (!onlyLegacy.length && !onlyModular.length) {
    return { same: true, n: A.length };
  }
  for (const x of onlyLegacy) {
    console.log(`        missing with the modular path [${x.split(' | ')[1]}]: ${x}`);
  }
  for (const x of onlyModular) {
    console.log(`        added by the modular path     [${x.split(' | ')[1]}]: ${x}`);
  }
  return { same: false, n: A.length, onlyLegacy, onlyModular };
}

async function main() {
  console.log('');
  console.log('detector diff: the modular path must find exactly what the legacy path finds');
  console.log('');

  const counts = { legacy: {}, modular: {} };
  const bump = (side, findings) => {
    for (const f of findings) counts[side][f.category] = (counts[side][f.category] || 0) + 1;
  };

  // ── prompt fixtures, both policies ───────────────────────────────────────
  const prompts = instructionFiles();
  for (const policy of ['balanced', 'strict']) {
    const inv = {
      schema: 1,
      mcp_servers: [],
      instruction_files: prompts.map((p) => ({ path: p })),
      code_files: [],
    };
    const { legacy, modular } = await bothPaths(inv, policy);
    bump('legacy', legacy);
    bump('modular', modular);
    const r = compare(`prompts/${policy}`, legacy, modular);
    if (r.same) ok(`every prompt fixture, policy ${policy}`, `${r.n} finding(s), identical both paths`);
    else bad(`every prompt fixture, policy ${policy}`, `${r.onlyLegacy.length} missing, ${r.onlyModular.length} added`);
  }

  // ── MCP inventories, both policies ───────────────────────────────────────
  const invs = inventories();
  for (const policy of ['balanced', 'strict']) {
    let same = 0,
      total = 0,
      broke = null;
    for (const { name, inv } of invs) {
      const { legacy, modular } = await bothPaths(inv, policy);
      if (policy === 'balanced') {
        bump('legacy', legacy);
        bump('modular', modular);
      }
      total += legacy.length;
      const r = compare(`mcp/${name}`, legacy, modular);
      if (r.same) same++;
      else broke = name;
    }
    if (same === invs.length)
      ok(`every MCP inventory, policy ${policy}`, `${invs.length} file(s), ${total} finding(s), identical both paths`);
    else bad(`every MCP inventory, policy ${policy}`, `first difference in ${broke}`);
  }

  // ── the pinned corpus ────────────────────────────────────────────────────
  const corpus = pinnedCorpus();
  const inRepo = path.relative(ROOT, corpus.root);
  const rel = inRepo && !inRepo.startsWith('..') ? inRepo : corpus.root;
  const corpusPolicies = ['balanced', 'strict'];
  if (corpus.state === 'present') {
    for (const policy of corpusPolicies) {
      const { legacy, modular } = await bothPaths(corpus.inv, policy);
      if (policy === 'balanced') {
        bump('legacy', legacy);
        bump('modular', modular);
      }
      // Empty compares equal to empty. An empty or unreadable checkout would
      // otherwise pass this case on nothing.
      if (!legacy.length) {
        bad(`pinned corpus (ECC), policy ${policy}`, `present checkout yielded 0 findings at ${rel}`);
        continue;
      }
      const r = compare(`corpus/${policy}`, legacy, modular);
      if (r.same) ok(`pinned corpus (ECC), policy ${policy}`, `${r.n} finding(s), identical both paths`);
      else
        bad(`pinned corpus (ECC), policy ${policy}`, `${r.onlyLegacy.length} missing, ${r.onlyModular.length} added`);
    }
  } else if (corpus.state === 'broken') {
    for (const policy of corpusPolicies) {
      bad(`pinned corpus (ECC), policy ${policy}`, `checkout at ${rel} could not be read: ${corpus.error}`);
    }
  } else {
    skip += corpusPolicies.length;
    skipReasons.push('pinned corpus absent');
    console.log(`  SKIP  pinned corpus, both policies: no checkout at ${rel}`);
    console.log(
      '        run `node tools/surfaces-gate.js run --repo affaan-m/ECC --work .corpus-cache` once, with network, to add it.',
    );
  }

  // ── the control ──────────────────────────────────────────────────────────
  console.log('');
  for (const cat of MIGRATED) {
    const a = counts.legacy[cat] || 0;
    const b = counts.modular[cat] || 0;
    if (a > 0 && b > 0) {
      ok(`control: ${cat} is non-empty on both sides`, `legacy ${a}, modular ${b}`);
    } else {
      bad(
        `control: ${cat} must be non-empty on both sides`,
        `legacy ${a}, modular ${b} -- a harness comparing nothing to nothing passes`,
      );
    }
  }

  console.log('');
  // The skip count is on the final line because that is the line people read.
  const skipped = `${skip} skipped${skip ? ` (${skipReasons.join(', ')})` : ''}`;
  console.log(`detector diff: ${pass}/${pass + fail} passed, ${skipped} on ${process.platform}`);
  if (fail) {
    console.log(`failed: ${failures.join(', ')}`);
    process.exitCode = 1;
  }
  console.log('');
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
