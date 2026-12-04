// `analyze` does not hand a `*.min.js` file to semgrep, as semgrep's own folder scan
// does not. The skip is named everywhere, and the scan is incomplete unless
// --allow-skip-minified. semgrep is tests/helpers/semgrep-stub, which logs its argv.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const STUB_BIN = path.join(__dirname, 'helpers', 'semgrep-stub');
const MINIFIED_BODY = `${'var a=1;'.repeat(700)}\n`;
const READABLE_BODY = 'var a = 1;\nexec(req.url);\n';

function glance(args, stubEnv = {}) {
  const env = { ...process.env, PATH: `${STUB_BIN}${path.delimiter}${process.env.PATH}`, ...stubEnv };
  return spawnSync('node', [CLI, ...args], { encoding: 'utf-8', env, timeout: 60000 });
}

function tree(files) {
  const root = tmpDir('minified');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), body);
  }
  return root;
}

function newLog() {
  return path.join(tmpDir('minified-log'), 'semgrep.log');
}

function semgrepArgs(log) {
  if (!fs.existsSync(log)) return [];
  return fs
    .readFileSync(log, 'utf-8')
    .trim()
    .split('\n')
    .flatMap((l) => JSON.parse(l).args);
}

function semgrepRun(stdout) {
  return JSON.parse(stdout).engines.find((e) => /^semgrep/.test(e.name));
}

const MINIFIED = ['vendor/jquery.min.js', 'vendor/chart/morris.min.js', 'vendor/lib.min.js'];
const mixed = () => tree({ 'app.js': READABLE_BODY, ...Object.fromEntries(MINIFIED.map((m) => [m, MINIFIED_BODY])) });

test('a minified bundle is not given to semgrep, is listed in --json, and the scan is incomplete', () => {
  const root = mixed();
  const log = newLog();
  const r = glance(['analyze', '--path', root, '--json'], { STUB_SEMGREP_LOG: log });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  const args = semgrepArgs(log);
  assert.ok(
    args.some((a) => a.endsWith('app.js')),
    args.join(' '),
  );
  for (const m of MINIFIED) assert.ok(!args.some((a) => a.endsWith(path.basename(m))), `${m} given: ${args.join(' ')}`);
  const semgrep = semgrepRun(r.stdout);
  assert.strictEqual(semgrep.ran, true);
  assert.deepStrictEqual(
    semgrep.left_out.map((f) => [path.relative(root, f.file), f.reason]).sort(),
    MINIFIED.map((f) => [path.join(...f.split('/')), '*.min.js']).sort(),
  );
  assert.deepStrictEqual(JSON.parse(r.stdout).incomplete, [
    'semgrep left out 3 files on purpose (*.min.js); --allow-skip-minified accepts that',
  ]);
  assert.match(r.stderr, /scan incomplete: semgrep left out 3 files on purpose \(\*\.min\.js\)/);
});

test('--allow-skip-minified: the scan is complete, and stderr and the report still name every file', () => {
  const root = mixed();
  const json = glance(['analyze', '--path', root, '--json', '--allow-skip-minified']);
  assert.strictEqual(json.status, 0, json.stdout + json.stderr);
  assert.deepStrictEqual(JSON.parse(json.stdout).incomplete, []);
  assert.strictEqual(semgrepRun(json.stdout).left_out.length, 3);
  const human = glance(['analyze', '--path', root, '--allow-skip-minified']);
  assert.strictEqual(human.status, 0, human.stdout + human.stderr);
  for (const out of [human.stdout, human.stderr, json.stderr]) {
    assert.match(out, /left out 3 files on purpose \(\*\.min\.js\)/);
    for (const m of MINIFIED) assert.ok(out.includes(path.basename(m)), `${m} not named:\n${out}`);
  }
  assert.match(human.stdout, /across 4 files\. semgrep left out 3 files on purpose \(\*\.min\.js\)\./);
  assert.doesNotMatch(human.stderr, /scan incomplete/);
});

test('without the flag the verdict counts the skipped files as not fully scanned', () => {
  const r = glance(['analyze', '--path', mixed()]);
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /Scan incomplete: 3 files not fully scanned\./);
  assert.match(r.stdout, /semgrep left out 3 files on purpose \(\*\.min\.js\)\./);
});

test('the verdict names the skip when there are findings too', () => {
  const r = glance(['analyze', '--path', mixed(), '--allow-skip-minified', '--fail-on', 'none'], {
    STUB_SEMGREP_SEVERITY: 'ERROR',
  });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const verdict = r.stdout.split('\n').find((l) => /Details below/.test(l)) || '';
  assert.match(verdict, /semgrep left out 3 files on purpose \(\*\.min\.js\)\./, r.stdout);
});

test('the name decides: a readable evil.min.js is skipped and named, and the scan is incomplete', () => {
  const root = tree({ 'evil.min.js': READABLE_BODY });
  const log = newLog();
  const r = glance(['analyze', '--path', root, '--json'], { STUB_SEMGREP_LOG: log });
  assert.strictEqual(r.status, 2, r.stdout + r.stderr);
  assert.ok(!semgrepArgs(log).some((a) => a.endsWith('evil.min.js')));
  assert.deepStrictEqual(
    semgrepRun(r.stdout).left_out.map((f) => path.basename(f.file)),
    ['evil.min.js'],
  );
  assert.match(r.stderr, /evil\.min\.js/);
});

test("names outside semgrep's *.min.js pattern are still given to semgrep, long lines or not", () => {
  const root = tree({ 'raphael-min.js': MINIFIED_BODY, 'lib.min.mjs': MINIFIED_BODY, 'data.js': MINIFIED_BODY });
  const log = newLog();
  const r = glance(['analyze', '--path', root, '--json'], { STUB_SEMGREP_LOG: log });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const args = semgrepArgs(log);
  for (const f of ['raphael-min.js', 'lib.min.mjs', 'data.js'])
    assert.ok(
      args.some((a) => a.endsWith(f)),
      f,
    );
});

test('a name that only contains "min" is still given to semgrep', () => {
  const root = tree({ 'admin.js': MINIFIED_BODY, 'minimal.js': MINIFIED_BODY, 'vendor/min.js': MINIFIED_BODY });
  const log = newLog();
  const r = glance(['analyze', '--path', root, '--json'], { STUB_SEMGREP_LOG: log });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(semgrepArgs(log).filter((a) => a.endsWith('.js')).length, 3);
});

test('a tree of only minified files: semgrep is not started, and the message says why', () => {
  const root = tree({ 'vendor/jquery.min.js': MINIFIED_BODY });
  const log = newLog();
  const strict = glance(['analyze', '--path', root], { STUB_SEMGREP_LOG: log });
  assert.ok(!fs.existsSync(log), 'semgrep was started');
  assert.strictEqual(strict.status, 2, strict.stdout + strict.stderr);
  assert.match(strict.stdout, /Scan incomplete: 1 file not fully scanned\./);
  const allowed = glance(['analyze', '--path', root, '--allow-skip-minified']);
  assert.strictEqual(allowed.status, 0, allowed.stdout + allowed.stderr);
  for (const out of [strict.stdout, allowed.stdout]) {
    assert.doesNotMatch(out, /no analysis engine was available|Install one/, out);
  }
  assert.match(allowed.stdout, /semgrep left out every file on purpose \(\*\.min\.js\), so nothing was scanned/);
  assert.match(allowed.stdout, /Nothing was checked: semgrep left out 1 file on purpose \(\*\.min\.js\)\./);
  const json = semgrepRun(glance(['analyze', '--path', root, '--json', '--allow-skip-minified']).stdout);
  assert.strictEqual(json.ran, false);
  assert.strictEqual(json.left_out.length, 1);
});
