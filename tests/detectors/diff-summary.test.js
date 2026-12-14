#!/usr/bin/env node
/**
 * The detector diff summary must not
 * read greener than the run behind it. Each case runs the real harness in a
 * child process, pointed through GLANCE_DIFF_CORPUS, so `.corpus-cache/affaan-m__ECC`
 * is never touched.
 *
 * Positive: a present corpus runs every case and reports 0 skipped.
 * Negative: an absent corpus runs two fewer cases, reports 2 skipped, and
 *           still exits 0.
 * Negative: a present but broken corpus fails, names the error, and never
 *           claims there was no checkout. A dangling symlink counts as broken.
 * Negative: a checkout that is there but yields no findings fails: an empty
 *           dir, an unreadable dir, and a dir whose only SKILL.md is
 *           unreadable. Root reads through chmod 000, so the two unreadable
 *           cases are skipped when this runs as root.
 *
 * Counts are asserted relative to the present run, so adding a case to
 * diff.test.js does not break this file.
 */
const path = require('node:path');
const { tmpDir } = require('../helpers/tmp-dir');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const DIFF = path.join(__dirname, 'diff.test.js');
const CORPUS_CASES = 2; // one per policy, as in diff.test.js
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(-600)}`);
  }
}
function run(corpus) {
  const env = Object.assign({}, process.env, { GLANCE_DIFF_CORPUS: corpus });
  delete env.GLANCE_DIFF_INJECT_DRIFT;
  const r = spawnSync('node', [DIFF], { encoding: 'utf-8', env, timeout: 120000 });
  // A timeout or a failed spawn leaves status null; say which, or the failure
  // reads as a wrong answer from the harness.
  const why = r.error ? `\n[child did not finish: ${r.error.message}${r.signal ? `, ${r.signal}` : ''}]` : '';
  const out = (r.stdout || '') + (r.stderr || '') + why;
  const lines = out.split('\n').filter((l) => l.startsWith('detector diff: ') && /passed/.test(l));
  return { out, status: r.status, last: lines[lines.length - 1] || '' };
}
/** `{ passed, total, skipped }` from the harness's last line, or null. */
function summary(last) {
  const m = /^detector diff: (\d+)\/(\d+) passed, (\d+) skipped/.exec(last);
  return m ? { passed: +m[1], total: +m[2], skipped: +m[3] } : null;
}
/** A run that failed on its own merits: not every case passed, none skipped. */
function failedWithoutSkip(r) {
  const s = summary(r.last);
  return !!s && s.skipped === 0 && s.passed < s.total;
}
function exitedNonZero(r) {
  return r.status !== 0 && r.status !== null;
}

const tmp = tmpDir('diff-summary');
const restorable = [];
try {
  // positive: a corpus that is there runs both of its cases
  const present = path.join(tmp, 'present');
  fs.mkdirSync(present);
  // The planted skill gives the corpus cases a finding to compare, so a pass
  // here is a comparison of something rather than of two empty lists.
  fs.copyFileSync(
    path.join(
      __dirname,
      '..',
      '..',
      'detectors',
      'glance-prompt-injection',
      'fixtures',
      'tp',
      'planted_skill.SKILL.md',
    ),
    path.join(present, 'SKILL.md'),
  );
  const presentRun = run(present);
  const full = summary(presentRun.last);
  ok(
    'present corpus: every case passed, 0 skipped',
    !!full && full.passed === full.total && full.skipped === 0 && full.total > CORPUS_CASES,
    presentRun.out,
  );
  ok(
    'present corpus: both corpus cases compared findings',
    (presentRun.out.match(/ok {4}pinned corpus \(ECC\), policy \w+ {2}[1-9]\d* finding\(s\), identical/g) || [])
      .length === CORPUS_CASES,
    presentRun.out,
  );
  ok('present corpus: exit code 0', presentRun.status === 0, presentRun.out);

  // negative: no corpus, and the last line says so
  const absentRun = run(path.join(tmp, 'absent'));
  const less = summary(absentRun.last);
  ok(
    'absent corpus: two fewer cases ran, all passed, 2 skipped',
    !!full &&
      !!less &&
      less.total === full.total - CORPUS_CASES &&
      less.passed === less.total &&
      less.skipped === CORPUS_CASES &&
      /\(pinned corpus absent\)/.test(absentRun.last),
    absentRun.out,
  );
  ok('absent corpus: exit code still 0', absentRun.status === 0, absentRun.out);

  // negative: a corpus that is there but cannot be read is a failure, not a
  // skip. A regular file where the checkout should be makes discovery throw.
  const broken = path.join(tmp, 'broken');
  fs.writeFileSync(broken, 'not a checkout\n');
  const brokenRun = run(broken);
  ok('broken corpus: exit code non-zero', exitedNonZero(brokenRun), brokenRun.out);
  ok('broken corpus: names the error', /Path exists but is not a directory/.test(brokenRun.out), brokenRun.out);
  ok('broken corpus: never claims there was no checkout', !/no checkout/.test(brokenRun.out), brokenRun.out);
  ok('broken corpus: last line counts no skip', failedWithoutSkip(brokenRun), brokenRun.out);

  // negative: a checkout that is a dangling symlink is there but broken, not
  // absent. `fs.existsSync` follows the link and says false.
  const dangling = path.join(tmp, 'dangling');
  fs.symlinkSync(path.join(tmp, 'moved-away'), dangling);
  const danglingRun = run(dangling);
  ok('dangling symlink checkout: exit code non-zero', exitedNonZero(danglingRun), danglingRun.out);
  ok(
    'dangling symlink checkout: never claims there was no checkout',
    !/no checkout/.test(danglingRun.out),
    danglingRun.out,
  );

  const expectZeroFindingsFailure = (label, r) => {
    ok(`${label}: exit code non-zero`, exitedNonZero(r), r.out);
    ok(`${label}: says the checkout yielded 0 findings`, /present checkout yielded 0 findings/.test(r.out), r.out);
    ok(`${label}: last line counts no skip and not every case passed`, failedWithoutSkip(r), r.out);
  };

  const empty = path.join(tmp, 'empty');
  fs.mkdirSync(empty);
  expectZeroFindingsFailure('empty checkout', run(empty));

  if (process.getuid && process.getuid() === 0) {
    console.log('  SKIP  unreadable checkouts: running as root, chmod 000 does not stop reads');
  } else {
    const lockedDir = path.join(tmp, 'locked-dir');
    fs.mkdirSync(lockedDir);
    restorable.push(lockedDir);
    fs.chmodSync(lockedDir, 0o000);
    expectZeroFindingsFailure('unreadable checkout dir', run(lockedDir));

    const lockedSkill = path.join(tmp, 'locked-skill');
    fs.mkdirSync(lockedSkill);
    fs.copyFileSync(path.join(present, 'SKILL.md'), path.join(lockedSkill, 'SKILL.md'));
    restorable.push(path.join(lockedSkill, 'SKILL.md'));
    fs.chmodSync(path.join(lockedSkill, 'SKILL.md'), 0o000);
    expectZeroFindingsFailure('checkout whose only SKILL.md is unreadable', run(lockedSkill));
  }
} finally {
  // chmod 000 entries survive `rm -rf`, so restore them first, even when a
  // case above threw.
  for (const p of restorable) {
    try {
      fs.chmodSync(p, 0o700);
    } catch {
      /* already gone */
    }
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
