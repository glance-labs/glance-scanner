#!/usr/bin/env node

/**
 * `npm test` finds runners by the glob `tests/**\/*.test.js`, so a runner named
 * anything else never runs, silently.
 *
 * So every JavaScript file under tests/ must be a `*.test.js`, except in the
 * folders that hold something else on purpose:
 * - fixtures/: samples the scanner reads, not code to run.
 * - helpers/: modules the runners require.
 * - opt-in/: runners kept out of `npm test`, each with its reason at the top.
 * The glob reaches those folders too, so a `*.test.js` there fails as well:
 * it would run in `npm test` while looking exempt.
 */

const fs = require('node:fs');
const path = require('node:path');
const { tmpDir, removeTmp } = require('./helpers/tmp-dir');

const NOT_RUNNERS = ['fixtures', 'helpers', 'opt-in'];

/** Each problem file below `root` (a tests/ folder), relative and with `/`, and why. */
function problems(root) {
  const out = [];
  const visit = (dir, exempt) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (e.isDirectory()) {
        visit(full, exempt || (dir === root && NOT_RUNNERS.includes(e.name)));
      } else if (e.name.endsWith('.test.js')) {
        if (exempt) out.push(`${rel}  (npm test runs it, but it sits in a folder of non-runners)`);
      } else if (!exempt && /\.[cm]?js$/.test(e.name)) {
        out.push(`${rel}  (npm test never runs it)`);
      }
    }
  };
  visit(root, false);
  return out;
}

let failed = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) {
    failed++;
    if (detail) console.log(`        ${detail}`);
  }
}

// The rule itself, on throwaway trees.
const flagged = (files) => {
  const root = tmpDir('runner-names');
  try {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      fs.writeFileSync(path.join(root, f), '');
    }
    return problems(root).map((p) => p.split('  ')[0]);
  } finally {
    removeTmp(root);
  }
};
const clean = ['a.test.js', 'sub/b.test.js', 'fixtures/x/sample.js', 'helpers/h.js', 'opt-in/slow.js', 'notes.json'];
check(
  'a tree of runners, fixtures, helpers and opt-in runners is clean',
  flagged(clean).length === 0,
  flagged(clean).join(', '),
);
const bad = [
  'foo.js',
  'sub/bar.mjs',
  'sub/fixtures/baz.js',
  'fixtures/x.test.js',
  'helpers/y.test.js',
  'opt-in/z.test.js',
  'fixtures/deep/w.test.js',
];
check(
  'a stray .js, a nested one, and a *.test.js in an exempt folder are each flagged',
  JSON.stringify(flagged(clean.concat(bad)).sort()) === JSON.stringify(bad.slice().sort()),
  flagged(clean.concat(bad)).join(', '),
);

// This repository.
const found = problems(__dirname);
check(
  'every JavaScript file under tests/ is a runner, a fixture, a helper or an opt-in runner',
  found.length === 0,
  found.map((f) => `tests/${f}`).join('\n        ') +
    '\n        Name a runner *.test.js; keep fixtures, helpers and opt-in runners free of *.test.js.',
);

if (failed) process.exit(1);
