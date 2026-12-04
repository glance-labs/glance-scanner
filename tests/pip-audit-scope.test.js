#!/usr/bin/env node
/**
 * Pip-audit is given requirement
 * files at the top of the scanned directory. A nested requirements file is
 * not an input, and a requirements file wins over pyproject.toml. The file
 * passed with -r is a rewritten copy, so the assertion reads that copy.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stub is a POSIX script found through PATH.');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const SEMGREP_STUB = path.join(__dirname, 'helpers', 'semgrep-stub');
const PIP_RESOLVER = path.join(__dirname, 'helpers', 'pip-resolver-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

const work = tmpDir('pip-audit-scope');
const project = path.join(work, 'project');
const bin = path.join(work, 'bin');
const argsPath = path.join(work, 'pip-args.json');
fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
fs.mkdirSync(bin);
fs.writeFileSync(path.join(project, 'app.py'), 'print(1)\n');
fs.writeFileSync(path.join(project, 'requirements.txt'), 'requests==2.0.0\n');
fs.writeFileSync(path.join(project, 'sub', 'requirements.txt'), 'evilpkg==1.0.0\n');
fs.writeFileSync(path.join(project, 'pyproject.toml'), '[project]\nname="x"\nversion="0.1.0"\n');
fs.writeFileSync(
  path.join(bin, 'pip-audit'),
  `#!${process.execPath}
const fs = require('fs');
const argv = process.argv.slice(2);
const at = argv.indexOf('-r');
let text = '';
if (at >= 0 && argv[at + 1]) {
  try { text = fs.readFileSync(argv[at + 1], 'utf8'); } catch {}
}
fs.writeFileSync(process.env.GLANCE_PIP_ARGS, JSON.stringify({ argv, text }));
process.stdout.write('{"dependencies":[],"fixes":[]}\\n');
process.exit(0);
`,
  { mode: 0o755 },
);
fs.mkdirSync(path.join(work, 'home'));

const r = spawnSync(
  process.execPath,
  [CLI, 'analyze', '--path', project, '--with-dependencies', '--json', '--fail-on', 'none'],
  {
    encoding: 'utf8',
    timeout: 30000,
    cwd: work,
    env: {
      ...process.env,
      PATH: [bin, SEMGREP_STUB, PIP_RESOLVER, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      HOME: path.join(work, 'home'),
      USERPROFILE: path.join(work, 'home'),
      GLANCE_PIP_ARGS: argsPath,
    },
  },
);
const recorded = fs.existsSync(argsPath) ? JSON.parse(fs.readFileSync(argsPath, 'utf8')) : { argv: [], text: '' };
const argv = recorded.argv || [];
const given = recorded.text || '';
const joined = argv.join(' ');
ok('pip-audit runs', r.status === 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
ok(
  'pip-audit is given the top-level requirements file',
  argv.includes('-r') && given.includes('requests==2.0.0') && !given.includes('evilpkg'),
  `${joined}\n${given}`,
);
ok(
  'pip-audit is not given the nested requirements file',
  !joined.includes(path.join(project, 'sub', 'requirements.txt')) && !given.includes('evilpkg'),
  `${joined}\n${given}`,
);
ok(
  'a requirements file wins over pyproject.toml',
  !argv.includes(path.join(project, 'pyproject.toml')) && !argv.includes(project),
  joined,
);

if (failures) process.exit(1);
