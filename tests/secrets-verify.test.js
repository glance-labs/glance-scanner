#!/usr/bin/env node
/**
 * detect-secrets stays offline unless --verify-secrets asks otherwise.
 *
 * Runs the built CLI with a stub detect-secrets first on PATH that records its
 * arguments, then asserts `--no-verify` is passed by default and dropped with
 * --verify-secrets.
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

const work = tmpDir('verify');
const stubDir = path.join(work, 'bin');
const argsLog = path.join(work, 'detect-secrets-args.json');
fs.mkdirSync(stubDir);
fs.writeFileSync(
  path.join(stubDir, 'detect-secrets'),
  `#!${process.execPath}\n` +
    `require('fs').writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));\n` +
    `process.stdout.write('{"results":{}}');\n`,
  { mode: 0o755 },
);
const target = path.join(work, 'a.py');
fs.writeFileSync(target, 'print(1)\n');

// Only the stub, node and the system dirs, so a real detect-secrets never runs.
const PATH = [stubDir, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
function detectSecretsArgs(extraFlags) {
  fs.rmSync(argsLog, { force: true });
  const r = spawnSync('node', [CLI, 'analyze', '--file', target, '--with-secrets', ...extraFlags], {
    encoding: 'utf-8',
    timeout: 60000,
    env: { ...process.env, PATH },
  });
  if (!fs.existsSync(argsLog)) return { args: null, out: (r.stdout || '') + (r.stderr || '') };
  return { args: JSON.parse(fs.readFileSync(argsLog, 'utf-8')), out: '' };
}

const byDefault = detectSecretsArgs([]);
ok('default: detect-secrets is called', byDefault.args !== null, byDefault.out);
ok('default: --no-verify is passed', (byDefault.args || []).includes('--no-verify'), JSON.stringify(byDefault.args));

const verifying = detectSecretsArgs(['--verify-secrets']);
ok('--verify-secrets: detect-secrets is called', verifying.args !== null, verifying.out);
ok(
  '--verify-secrets: --no-verify is not passed',
  verifying.args !== null && !verifying.args.includes('--no-verify'),
  JSON.stringify(verifying.args),
);

fs.rmSync(work, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
