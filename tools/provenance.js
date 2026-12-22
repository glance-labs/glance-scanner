#!/usr/bin/env node
/**
 * What `dist/` was built from, recorded at build time and checkable afterwards.
 *
 * npm publishes `dist/`, not `src/`, so `dist/` is the scanner every user runs.
 * The build inputs are the .ts files under `src/` and what the rule bundle is built from:
 * `detectors/`, `schema/` and `tools/detector-bundle.js`.
 *
 *   node tools/provenance.js stamp    write dist/.provenance.json (build step)
 *   node tools/provenance.js check    verify it, exit non-zero if it is wrong
 *
 * `check --release` additionally refuses a build made from uncommitted or
 * unmerged source, which is the gate for publishing and for anything that
 * quotes a number.
 *
 * The stamp ships in the tarball on purpose: an installed copy can say which
 * commit it is without a checkout.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const STAMP = path.join(DIST, '.provenance.json');
const INPUTS = ['src', 'detectors', 'schema', path.join('tools', 'detector-bundle.js')];

/** Every build input file, sorted, so the hash is stable across platforms. */
function sourceFiles() {
  const out = [];
  const walk = (full) => {
    if (!fs.existsSync(full)) return;
    if (fs.statSync(full).isDirectory()) {
      for (const name of fs.readdirSync(full)) walk(path.join(full, name));
    } else if (!full.startsWith(SRC + path.sep) || full.endsWith('.ts')) {
      out.push(full);
    }
  };
  for (const input of INPUTS) walk(path.join(ROOT, input));
  return out.sort();
}

/**
 * Hash of the source tree: every path and every byte. Relative forward-slash
 * paths make a rename change the hash and Windows match mac. Content is hashed
 * raw: a lone CR inside a string literal is a real difference to the compiler.
 */
function sourceHash() {
  const h = crypto.createHash('sha256');
  for (const f of sourceFiles()) {
    h.update(path.relative(ROOT, f).split(path.sep).join('/'));
    h.update('\0');
    h.update(fs.readFileSync(f));
    h.update('\0');
  }
  return h.digest('hex');
}

function git(args, fallback) {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return fallback;
  }
}

/** True when a build input has uncommitted changes. Docs do not build. */
function inputsDirty() {
  const status = git(['status', '--porcelain', '--', ...INPUTS], null);
  if (status === null) return null;
  return status.length > 0;
}

function stamp() {
  if (!fs.existsSync(DIST)) {
    console.error('provenance stamp: dist/ does not exist. Run tsc first.');
    process.exit(1);
  }
  // A build with no .git, such as the Dockerfile's, is told its source by the caller.
  // Git wins wherever it answers, so the variables can never contradict a checkout.
  const env = process.env;
  const dirty = inputsDirty();
  const record = {
    sourceHash: sourceHash(),
    commit: git(['rev-parse', 'HEAD'], env.SOURCE_COMMIT || null),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], env.SOURCE_BRANCH || null),
    dirty: dirty !== null ? dirty : env.SOURCE_DIRTY === 'true' ? true : env.SOURCE_DIRTY === 'false' ? false : null,
    builtAt: new Date().toISOString(),
    node: process.version,
  };
  fs.writeFileSync(STAMP, `${JSON.stringify(record, null, 2)}\n`);
  console.log(describe(record, null));
}

/** Is `commit` an ancestor of `ref`? null when it cannot be determined. */
function mergedInto(commit, ref) {
  if (!commit) return null;
  if (git(['rev-parse', '--verify', '--quiet', ref], null) === null) return null;
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, ref], {
      cwd: ROOT,
      timeout: 5000,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function describe(record, actualHash) {
  const short = record.commit ? record.commit.slice(0, 7) : 'unknown';
  const state = record.dirty === true ? ', uncommitted changes' : record.dirty === null ? ', git unavailable' : '';
  const match =
    actualHash === null
      ? ''
      : actualHash === record.sourceHash
        ? ' [matches build inputs]'
        : ' [DOES NOT MATCH build inputs]';
  return `dist built from ${short} on ${record.branch || 'unknown'}${state}${match}`;
}

function check(release) {
  const problems = [];

  if (!fs.existsSync(STAMP)) {
    console.error(
      'dist/.provenance.json is missing, so what dist/ was built from is unknown.\n' +
        'This is a failure, not a default: an unstamped dist is exactly the state\n' +
        'the stamp exists to make impossible. Run: npm run build',
    );
    process.exit(1);
  }

  let record;
  try {
    record = JSON.parse(fs.readFileSync(STAMP, 'utf8'));
  } catch (e) {
    console.error(`dist/.provenance.json is unreadable: ${e.message}\nRun: npm run build`);
    process.exit(1);
  }

  const actual = sourceHash();
  if (actual !== record.sourceHash) {
    problems.push(
      'dist/ does not match its build inputs (src/, detectors/, schema/,\n' +
        '  tools/detector-bundle.js). It was built from a different tree than the one\n' +
        '  now on disk, so every suite that loads dist/ is testing bytes\n' +
        '  nobody is reading. Run: npm run build',
    );
  }

  if (release) {
    if (record.dirty === true) {
      problems.push('dist/ was built from a tree with uncommitted changes in its build inputs.');
    }
    const merged = mergedInto(record.commit, 'origin/main');
    if (merged === false) {
      problems.push(
        'dist/ was built from ' +
          String(record.commit).slice(0, 7) +
          ', which is not an\n' +
          '  ancestor of origin/main. That is an unmerged proposal, and a number\n' +
          '  measured against it is not a number about the shipped guard.',
      );
    }
  }

  console.log(describe(record, actual));
  if (record.commit) {
    const merged = mergedInto(record.commit, 'origin/main');
    if (merged === false) console.log('  note: this commit is NOT merged into origin/main');
    else if (merged === true) console.log('  merged into origin/main');
  }

  if (problems.length) {
    console.error('\ndist provenance check FAILED:');
    for (const p of problems) console.error(`- ${p}`);
    process.exit(1);
  }
}

const mode = process.argv[2];
if (mode === 'stamp') stamp();
else if (mode === 'check') check(process.argv.includes('--release'));
else {
  console.error('usage: node tools/provenance.js stamp | check [--release]');
  process.exit(2);
}
