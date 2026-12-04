#!/usr/bin/env node
/**
 * "0 files found" must say why. A repo whose code sits in
 * .txt files has nothing the extension filter reads; the cause is the input,
 * not a missing engine, so the message names the input.
 *
 * Positive: zero matches names what was skipped and what is scanned.
 * Negative: a tree with a scannable file never gets the zero-files message.
 * Hostile: an extension is read from a tree we did not write, so it is escaped.
 */
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 400)}`);
  }
}
let lastStatus;
function run(dir) {
  // --offline is synthetic here: it only speeds the test up by skipping network checks.
  const r = spawnSync('node', [CLI, 'analyze', '--path', dir, '--offline'], { encoding: 'utf-8', timeout: 120000 });
  lastStatus = r.status;
  return (r.stdout || '') + (r.stderr || '');
}
function tree(files) {
  const d = tmpDir('zero');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(d, name), body);
  return d;
}

// positive
const pine = tree({ 'a.txt': 'x', 'b.txt': 'y', 'c.png': 'z', LICENSE: 'MIT' });
const out = run(pine);
ok(
  'positive: names the skipped extensions',
  /0 of 4 files matched\. Skipped: 2 \.txt, 1 \(no extension\), 1 \.png/.test(out),
  out,
);
ok('positive: lists scanned extensions', /Scanned extensions: \.js \.mjs \.cjs \.ts/.test(out), out);
ok('positive: no longer blames the engine', !/No static analysis engine is available/.test(out), out);
ok('positive: says it once, in the verdict', !/No files matched the scanned extensions/.test(out), out);
ok(
  'positive: the verdict says nothing was checked, in the words surfaces uses',
  out.includes(
    'Nothing found to scan: no file with a scanned extension in this directory, so nothing was checked. Make sure you targeted the correct path.',
  ) && !/not a clean result/.test(out),
  out,
);
// Nothing to scan is not an incomplete scan, as in surfaces.
ok('positive: exits 0 and is not an incomplete scan', lastStatus === 0 && !/scan incomplete/.test(out), out);

// negative
const withPy = tree({ 'a.py': 'print(1)\n', 'b.txt': 'y' });
const out2 = run(withPy);
ok(
  'negative: scannable file present, no zero-files message',
  !/No files matched|0 of \d+ files matched/.test(out2),
  out2,
);

// ES module and CommonJS files are JavaScript, and --path reads them.
const modules = tree({ 'a.mjs': 'export const x = 1;\n', 'b.cjs': 'module.exports = 1;\n' });
const out4 = run(modules);
ok('negative: .mjs and .cjs are scanned under --path', /Scanning 2 file\(s\)/.test(out4), out4);

// hostile
const evil = tree({ 'f.\u001b[31mRED\u001b[0m': 'x' });
const out3 = run(evil);
ok(
  'hostile: escape byte never reaches the output',
  !out3.includes('\u001b[31mRED'),
  JSON.stringify(out3.slice(0, 300)),
);

for (const d of [pine, withPy, evil]) fs.rmSync(d, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
