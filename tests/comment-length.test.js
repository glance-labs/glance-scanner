#!/usr/bin/env node
/**
 * tools/comment-length.js warns on a comment block a branch adds or edits that
 * runs past 3 lines (docs/agents/comments.md). Seam: the script run as a
 * subprocess in a throwaway git repo, comparing a branch with its start.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const SCRIPT = path.join(__dirname, '..', 'tools', 'comment-length.js');

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1200)}`);
  }
}

const LONG_OLD = ['// one', '// two', '// three', '// four', '// five'];
const BASE_FILES = {
  'src/a.ts': [
    '/**',
    ' * Header: a file header may run long.',
    ' * Two.',
    ' * Three.',
    ' * Four.',
    ' */',
    'export function f() {',
    ...LONG_OLD.map((l) => `  ${l}`),
    '  return 1;',
    '}',
    '',
  ].join('\n'),
  'tests/fixtures/f.js': '// A scanner input.\n',
  'hooks/pre-push': '#!/usr/bin/env bash\n# Why the hook runs.\nexec true\n',
  'src/moved.ts': `${Array.from({ length: 20 }, (_, i) => `export const v${i} = ${i};`).join('\n')}\n`,
};

function git(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

/** A repo with BASE_FILES on `main`, and `edits` committed on top of it. */
function branchWith(tag, edits) {
  const dir = tmpDir(`comment-length-${tag}`, { real: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  write(dir, BASE_FILES);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'switch', '-q', '-c', 'change');
  write(dir, edits);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'change');
  return dir;
}

function run(dir, env = {}, base = 'main') {
  const r = spawnSync(process.execPath, [SCRIPT, base], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, GITHUB_ACTIONS: '', ...env },
  });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// Inserts `lines` at line 14, after a code line that ends the untouched block.
const body = (lines) =>
  BASE_FILES['src/a.ts'].replace(
    '  return 1;',
    `${['const z = 0;', ...lines].map((l) => `  ${l}`).join('\n')}\n  return 1;`,
  );

// CL1: an added 4-line block is reported with its path and line range, and the
// run still exits 0: it warns, review decides.
{
  const r = run(branchWith('long', { 'src/a.ts': body(['// a', '// b', '// c', '// d']) }));
  ok(
    'CL1 an added 4-line // block is reported as src/a.ts:14-17, exit 0',
    r.status === 0 && r.out.includes('"src/a.ts":14-17'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL2: three lines is the ceiling, not over it. The untouched 5-line block
// and the long file header in the same file are not this branch's.
{
  const r = run(branchWith('three', { 'src/a.ts': body(['// a', '// b', '// c']) }));
  ok(
    'CL2 a 3-line block, an untouched long block and a long header are not reported',
    r.status === 0 && !r.out.includes('"src/a.ts":'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL3: editing one line of an old long block makes the block this branch's.
{
  const r = run(branchWith('edit', { 'src/a.ts': BASE_FILES['src/a.ts'].replace('  // three', '  // THREE') }));
  ok(
    'CL3 an edit inside an untouched 5-line block reports the block, src/a.ts:8-12',
    r.status === 0 && r.out.includes('"src/a.ts":8-12'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL4: a JSDoc block counts its text lines, not its `/**` and `*/` lines.
{
  const three = run(branchWith('jsdoc3', { 'src/a.ts': body(['/**', ' * a', ' * b', ' * c', ' */']) }));
  ok(
    'CL4 an added JSDoc block with 3 text lines is not reported',
    three.status === 0 && !three.out.includes('"src/a.ts":'),
    `status ${three.status}\n${three.out}`,
  );
  const four = run(branchWith('jsdoc4', { 'src/a.ts': body(['/**', ' * a', ' * b', ' *', ' * c', ' * d', ' */']) }));
  ok(
    'CL4 an added JSDoc block with 4 text lines is reported as src/a.ts:14-20, 4 lines',
    four.status === 0 && four.out.includes('"src/a.ts":14-20: comment block of 4 lines'),
    `status ${four.status}\n${four.out}`,
  );
}

// CL5: shell `#` blocks count, the shebang does not.
{
  const r = run(
    branchWith('sh', {
      'hooks/pre-push': '#!/usr/bin/env bash\n# Why the hook runs.\nset -e\n# a\n# b\n# c\n# d\nexec true\n',
    }),
  );
  ok(
    'CL5 an added 4-line block in a shell hook is reported as hooks/pre-push:4-7',
    r.status === 0 && r.out.includes('"hooks/pre-push":4-7'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL6: under GitHub Actions a warning is an annotation on the pull request.
{
  const r = run(branchWith('gha', { 'src/a.ts': body(['// a', '// b', '// c', '// d']) }), { GITHUB_ACTIONS: 'true' });
  ok(
    'CL6 under GITHUB_ACTIONS the warning is a ::warning annotation with file and lines',
    r.status === 0 && r.out.includes('::warning file=src/a.ts,line=14,endLine=17'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL7: fixtures are scanner input, not comments anyone maintains.
{
  const r = run(branchWith('fixture', { 'tests/fixtures/f.js': 'x();\n// a\n// b\n// c\n// d\n' }));
  ok(
    'CL7 a long block in tests/fixtures/ is not reported',
    r.status === 0 && !r.out.includes('"tests/fixtures/f.js":'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL8: a file's header may run long to state the module's contract.
{
  const r = run(branchWith('header', { 'src/a.ts': BASE_FILES['src/a.ts'].replace(' * Two.', ' * Two, edited.') }));
  ok(
    'CL8 an edit to a long file header is not reported',
    r.status === 0 && !r.out.includes('"src/a.ts":'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL9: the lint warns and never fails, even when it cannot run.
{
  const r = run(branchWith('nobase', { 'src/a.ts': body(['// a']) }), { GITHUB_ACTIONS: 'true' }, 'no-such-ref');
  ok(
    'CL9 a base with no merge base prints a ::warning and exits 0',
    r.status === 0 && /^::warning/m.test(r.out),
    `status ${r.status}\n${r.out}`,
  );
}

// CL10: a file renamed and edited in one branch is still this branch's.
{
  const moved = `${BASE_FILES['src/moved.ts']}// a\n// b\n// c\n// d\nexport const w = 1;\n`;
  const dir = branchWith('rename', { 'src/renamed.ts': moved });
  git(dir, 'rm', '-q', 'src/moved.ts');
  git(dir, 'commit', '-q', '-m', 'rename');
  const r = run(dir);
  ok(
    'CL10 a long block added to a renamed file is reported as src/renamed.ts:21-24',
    r.status === 0 && r.out.includes('"src/renamed.ts":21-24'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL11: TypeScript with JSX or an explicit module kind is linted too.
for (const ext of ['tsx', 'mts', 'cts']) {
  const r = run(
    branchWith(ext, { [`src/c.${ext}`]: 'export const c = 1;\n// a\n// b\n// c\n// d\nexport const d = 2;\n' }),
  );
  ok(
    `CL11 a long block in a .${ext} file is reported`,
    r.status === 0 && r.out.includes(`"src/c.${ext}":2-5`),
    `status ${r.status}\n${r.out}`,
  );
}

// CL12: a block comment that opens after code still counts from that line.
{
  const r = run(branchWith('trailing', { 'src/a.ts': body(['f(); /* a', ' * b', ' * c', ' * d */']) }));
  ok(
    'CL12 a 4-line block comment opening after code is reported as src/a.ts:14-17',
    r.status === 0 && r.out.includes('"src/a.ts":14-17'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL13: a path comes from the pull request, so it must not inject a GitHub
// workflow command (docs/agents/rendering.md). Linux only: Windows forbids it.
if (process.platform !== 'win32') {
  const file = 'src/x\n::error::pwned.ts';
  const r = run(branchWith('hostile', { [file]: 'x();\n// a\n// b\n// c\n// d\n' }), { GITHUB_ACTIONS: 'true' });
  const commands = r.out.split('\n').filter((l) => l.trim().startsWith('::'));
  ok(
    'CL13 a filename holding a newline and ::error:: yields one ::warning and no other command',
    r.status === 0 &&
      commands.length === 1 &&
      commands[0].startsWith('::warning file=src/x\\u000a%3A%3Aerror%3A%3Apwned.ts,'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL14: the annotation names the real path, so a quote or backslash in it is
// not escaped into a path GitHub cannot find.
if (process.platform !== 'win32') {
  const r = run(branchWith('quote', { 'src/q"uote\\b.ts': 'x();\n// a\n// b\n// c\n// d\n' }), {
    GITHUB_ACTIONS: 'true',
  });
  ok(
    'CL14 a filename holding " and \\ is annotated by its real path',
    r.status === 0 && r.out.includes('::warning file=src/q"uote\\b.ts,line=2,'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL15: a regex literal holding `/*` does not open a block comment.
{
  const r = run(
    branchWith('regex', {
      'src/a.ts': body([
        'const re = /[^\\s/*#]/;',
        'const x = 1;',
        'const y = 2;',
        'const w = 4;',
        'const z = 3; // */',
      ]),
    }),
  );
  ok(
    'CL15 a regex literal containing /* is not a comment block',
    r.status === 0 && !r.out.includes('"src/a.ts":'),
    `status ${r.status}\n${r.out}`,
  );
}

// CL16: a `/` inside a regex class does not end the regex, so a real block
// comment after it still opens.
{
  const r = run(
    branchWith('regexclass', { 'src/a.ts': body(['const ok = /[/]+/.test(a); /* a', ' * b', ' * c', ' * d */']) }),
  );
  ok(
    'CL16 a block comment after a regex holding [/] is reported as src/a.ts:14-17',
    r.status === 0 && r.out.includes('"src/a.ts":14-17'),
    `status ${r.status}\n${r.out}`,
  );
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\ncomment-length: all passed');
