#!/usr/bin/env node
/**
 * Install-tools, when pip reports
 * externally-managed-environment (PEP 668), retries through pipx and does not
 * suggest the pip command that just failed. The stubs install nothing.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stubs are POSIX scripts found through PATH.');
  process.exit(0);
}

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

const work = tmpDir('pep668');
const home = path.join(work, 'home');
const logPath = path.join(work, 'calls.jsonl');
fs.mkdirSync(home);

function writeBin(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  fs.writeFileSync(file, body, { mode: 0o755 });
}

const bin = path.join(work, 'bin');
writeBin(
  bin,
  'python3',
  `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.GLANCE_PIP_LOG, JSON.stringify({ tool: 'python3', args }) + '\\n');
if (args[0] === '-m' && args[1] === 'pip') {
  process.stderr.write('error: externally-managed-environment\\n');
  process.exit(1);
}
process.exit(1);
`,
);
writeBin(
  bin,
  'pipx',
  `#!${process.execPath}
const fs = require('fs');
fs.appendFileSync(process.env.GLANCE_PIP_LOG, JSON.stringify({ tool: 'pipx', args: process.argv.slice(2) }) + '\\n');
process.exit(0);
`,
);

function run(pathDir) {
  // PATH is only this directory. Node's own directory can hold semgrep
  // (Homebrew, or ~/.local/bin), and `command -v semgrep` would then report
  // it already installed. The stubs name node by absolute path. A `node`
  // lookup, if one happens, is this symlink and nothing beside it.
  const nodeLink = path.join(pathDir, 'node');
  try {
    fs.lstatSync(nodeLink);
  } catch {
    fs.symlinkSync(process.execPath, nodeLink);
  }
  fs.rmSync(logPath, { force: true });
  return spawnSync(process.execPath, [CLI, 'install-tools', '--semgrep'], {
    encoding: 'utf8',
    timeout: 30000,
    cwd: work,
    env: {
      ...process.env,
      PATH: pathDir,
      HOME: home,
      USERPROFILE: home,
      GLANCE_PIP_LOG: logPath,
    },
  });
}
function calls() {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const withPipx = run(bin);
const pipCalls = calls().filter((c) => c.tool === 'python3' && c.args[1] === 'pip');
const pipxCalls = calls().filter((c) => c.tool === 'pipx');
const out = (withPipx.stdout || '') + (withPipx.stderr || '');
ok('PEP 668: exits 0 after pipx installs', withPipx.status === 0, out);
ok(
  'PEP 668: pip was tried once, with --user',
  pipCalls.length === 1 && pipCalls[0].args.includes('--user') && pipCalls[0].args.includes('semgrep'),
  JSON.stringify(pipCalls),
);
ok(
  'PEP 668: a plain pip retry is not the next step',
  pipCalls.every((c) => c.args.includes('--user')),
  JSON.stringify(pipCalls),
);
ok(
  'PEP 668: the report names the block and retries with pipx',
  /pip is blocked \(PEP 668\)/.test(out) && /Retrying semgrep with pipx/.test(out) && /Installed: semgrep/.test(out),
  out,
);
ok(
  'PEP 668: pipx install semgrep is the retry',
  pipxCalls.length === 1 && pipxCalls[0].args.join(' ') === 'install semgrep',
  JSON.stringify(pipxCalls),
);

const noPipx = path.join(work, 'no-pipx');
fs.mkdirSync(noPipx);
fs.copyFileSync(path.join(bin, 'python3'), path.join(noPipx, 'python3'));
fs.chmodSync(path.join(noPipx, 'python3'), 0o755);
const missing = run(noPipx);
const missingOut = (missing.stdout || '') + (missing.stderr || '');
ok(
  'PEP 668 without pipx: names the managed interpreter and pipx, not the pip command that failed',
  /externally managed \(PEP 668\)/.test(missingOut) &&
    /pipx is not installed/.test(missingOut) &&
    !/Try:/.test(missingOut),
  missingOut,
);

if (failures) process.exit(1);
