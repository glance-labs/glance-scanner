#!/usr/bin/env node
// tests/helpers/tmp-dir.js removes its folders when a runner throws, calls
// process.exit or is killed by a signal; tools/clean-tmp.js removes stale
// glance-* leftovers and nothing else.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const HELPER = path.join(__dirname, 'helpers', 'tmp-dir.js');
const CLEAN = path.join(__dirname, '..', 'tools', 'clean-tmp.js');

let failed = 0;
function check(label, ok, detail) {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) {
    failed++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

/** Run `code` with a temp folder of its own; report how it ended and what it left there. */
function child(code) {
  const tmp = tmpDir('helper-probe');
  const r = spawnSync('node', ['-e', code], { encoding: 'utf-8', env: { ...process.env, HELPER, TMPDIR: tmp } });
  return { ...r, left: fs.readdirSync(tmp) };
}
const ended = (r) => `status ${r.status}, signal ${r.signal}; left ${r.left.join(', ') || 'nothing'}; ${r.stderr}`;

const clean = child(
  "const { tmpDir } = require(process.env.HELPER); require('fs').writeFileSync(tmpDir('probe') + '/f', 'x')",
);
check('a runner that ends normally removes its folders', clean.status === 0 && clean.left.length === 0, ended(clean));

const throws = child("const { tmpDir } = require(process.env.HELPER); tmpDir('probe'); throw new Error('boom')");
check(
  'a runner that throws removes its folders and still fails',
  throws.status === 1 && /boom/.test(throws.stderr) && throws.left.length === 0,
  ended(throws),
);

const exits = child(
  "const { tmpDir, track } = require(process.env.HELPER); const d = tmpDir('probe', { real: true }); require('fs').symlinkSync(d, track(d + '-link')); process.exit(3)",
);
check(
  'process.exit removes the folder and a tracked symlink beside it, and keeps the exit code',
  exits.status === 3 && exits.left.length === 0,
  ended(exits),
);

for (const sig of ['SIGTERM', 'SIGINT']) {
  const killed = child(
    `const { tmpDir } = require(process.env.HELPER); tmpDir('probe'); process.kill(process.pid, '${sig}'); setInterval(() => {}, 1000)`,
  );
  check(
    `a runner killed by ${sig} removes its folders and still dies of ${sig}`,
    killed.signal === sig && killed.left.length === 0,
    ended(killed),
  );
}

/** A temp root holding stale and fresh glance-* entries, and things that aren't ours. */
function plantedRoot() {
  const root = tmpDir('clean-probe');
  const at = (n) => path.join(root, n);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.mkdirSync(at('keep-target'));
  fs.writeFileSync(at('keep-target/f'), 'x');
  fs.mkdirSync(at('glance-old-dir'));
  fs.writeFileSync(at('glance-old-dir/f'), 'x');
  fs.writeFileSync(at('glance-old-file'), 'x');
  fs.symlinkSync(at('keep-target'), at('glance-old-link'));
  fs.mkdirSync(at('glance-fresh'));
  fs.mkdirSync(at('other-old'));
  for (const n of ['glance-old-dir', 'glance-old-file', 'other-old']) fs.utimesSync(at(n), old, old);
  fs.lutimesSync(at('glance-old-link'), old, old);
  return root;
}
function cleaner(root, args = [], env = {}) {
  const e = { ...process.env, TMPDIR: root };
  delete e.CI;
  Object.assign(e, env);
  const r = spawnSync('node', [CLEAN, ...args], { encoding: 'utf-8', env: e });
  return { ...r, left: fs.readdirSync(root).sort() };
}
const STALE = ['glance-old-dir', 'glance-old-file', 'glance-old-link'];
const ALL = ['glance-fresh', 'glance-old-dir', 'glance-old-file', 'glance-old-link', 'keep-target', 'other-old'];
const named = (out, verb) => STALE.every((n) => new RegExp(`^  ${verb} \\S*/${n}$`, 'm').test(out));

{
  const root = plantedRoot();
  const dry = cleaner(root, ['--dry-run']);
  check(
    '--dry-run lists the stale glance-* entries and removes nothing',
    dry.status === 0 &&
      named(dry.stdout, 'would remove') &&
      !/glance-fresh|other-old|keep-target/.test(dry.stdout) &&
      JSON.stringify(dry.left) === JSON.stringify(ALL),
    `${dry.stdout} left ${dry.left}`,
  );

  const real = cleaner(root);
  check(
    'it removes stale glance-* entries, names them, and keeps fresh ones, other names, and symlink targets',
    real.status === 0 &&
      named(real.stdout, 'removed') &&
      /removed 3 glance-\* entries/.test(real.stdout) &&
      JSON.stringify(real.left) === JSON.stringify(['glance-fresh', 'keep-target', 'other-old']) &&
      fs.existsSync(path.join(root, 'keep-target', 'f')),
    `${real.stdout} left ${real.left}`,
  );

  const zero = cleaner(root, ['--min-age=0']);
  check(
    '--min-age=0 removes fresh glance-* entries too',
    zero.status === 0 && JSON.stringify(zero.left) === JSON.stringify(['keep-target', 'other-old']),
    `${zero.stdout} left ${zero.left}`,
  );
}

{
  const root = plantedRoot();
  const ci = cleaner(root, [], { CI: 'true' });
  check(
    'with CI set it removes nothing and exits 0',
    ci.status === 0 && /CI is set/.test(ci.stdout) && JSON.stringify(ci.left) === JSON.stringify(ALL),
    `${ci.stdout} left ${ci.left}`,
  );
}

{
  const root = plantedRoot();
  for (const bad of [
    '--min-age=',
    '--min-age=abc',
    '--min-age=-5',
    '--min-age=5abc',
    '--min-age= 5',
    '--min-age=5 ',
    '--min-age=1e3',
  ]) {
    const r = cleaner(root, [bad]);
    check(
      `"${bad}" is refused with the usage line and exit 2, and removes nothing`,
      r.status === 2 &&
        /^usage: node tools\/clean-tmp\.js/m.test(r.stderr) &&
        JSON.stringify(r.left) === JSON.stringify(ALL),
      `status ${r.status}; ${r.stdout}${r.stderr} left ${r.left}`,
    );
  }
}

{
  // npm test's chain, with the test run swapped for a failing stand-in.
  const script = require('../package.json').scripts.test;
  const i = script.indexOf('; s=$?;');
  const chain = `(exit 7)${script.slice(i)}`;
  const root = plantedRoot();
  const env = { ...process.env, TMPDIR: root };
  delete env.CI;
  const r = spawnSync('sh', ['-c', chain], { cwd: path.join(__dirname, '..'), encoding: 'utf-8', env });
  check(
    "npm test's chain runs the cleaner after a failing run and keeps the failing status",
    i > 0 &&
      r.status === 7 &&
      /clean-tmp: removed 3 glance-\* entries/.test(r.stdout) &&
      JSON.stringify(fs.readdirSync(root).sort()) === JSON.stringify(['glance-fresh', 'keep-target', 'other-old']),
    `chain ${chain}; status ${r.status}; ${r.stdout}${r.stderr}`,
  );
}

if (failed) process.exit(1);
