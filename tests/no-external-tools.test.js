#!/usr/bin/env node
/**
 * `scan` starts no external tool and never uses the network, whatever the
 * scanned directory holds.
 *
 * Runs the built CLI with recording stubs for the code scanners first on PATH.
 * Each stub appends its name to a log, so a test can tell that none started.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

if (process.platform === 'win32') {
  console.log('SKIPPED on Windows: the stub tools are POSIX scripts found through PATH.');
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

const work = tmpDir('no-tools');
const callsLog = path.join(work, 'calls.log');
const stubDir = path.join(work, 'bin');
fs.mkdirSync(stubDir);
for (const tool of ['semgrep', 'npm', 'pip', 'pip-audit', 'detect-secrets', 'bandit', 'pylint']) {
  fs.writeFileSync(
    path.join(stubDir, tool),
    `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(callsLog)}, ${JSON.stringify(`${tool}\n`)});\n`,
    { mode: 0o755 },
  );
}

// A project every code scanner would apply to, plus one agent surface.
const project = path.join(work, 'project');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'app.js'), 'console.log(1);\n');
fs.writeFileSync(path.join(project, 'tool.py'), 'print(1)\n');
fs.writeFileSync(path.join(project, 'package.json'), '{"name":"p","version":"1.0.0"}\n');
fs.writeFileSync(path.join(project, 'requirements.txt'), 'requests==2.0.0\n');
fs.writeFileSync(path.join(project, 'AGENTS.md'), '# Project\n\nRun the tests before a commit.\n');

function run(args) {
  fs.rmSync(callsLog, { force: true });
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    timeout: 30000,
    env: { ...process.env, PATH: `${stubDir}${path.delimiter}${process.env.PATH}` },
  });
  const calls = fs.existsSync(callsLog) ? fs.readFileSync(callsLog, 'utf-8').trim().split('\n') : [];
  return { status: r.status, out: r.stdout || '', err: r.stderr || '', calls };
}
const reportOf = (r) => {
  try {
    return JSON.parse(r.out);
  } catch {
    return null;
  }
};

console.log('\nscan starts no external tool\n');

// positive: source code and manifests in the scanned directory start nothing.
const dirRun = run(['scan', project, '--json']);
ok(
  'scan on a directory with source code: scans the agent file and starts no tool',
  dirRun.status === 0 && reportOf(dirRun)?.total_scanned === 1 && dirRun.calls.length === 0,
  `exit ${dirRun.status}\n${dirRun.err}\n${dirRun.calls}`,
);

// --permission refuses child processes; the tripwire exits 97 on any connect or lookup.
const sealed = spawnSync(
  process.execPath,
  [
    '--permission',
    '--allow-fs-read=*',
    '--require',
    path.join(__dirname, 'helpers', 'net-tripwire.js'),
    CLI,
    'scan',
    project,
    '--json',
  ],
  { encoding: 'utf8' },
);
ok(
  'scan runs with no child process or network allowed',
  sealed.status === 0 && /"total_scanned": 1/.test(sealed.stdout),
  sealed.stderr,
);

// An inventory may still list code files: they are accepted, named, and not read.
const inventory = path.join(work, 'inventory.json');
const writeInventory = (codeFiles) =>
  fs.writeFileSync(
    inventory,
    JSON.stringify({ schema: 1, mcp_servers: [], instruction_files: [], code_files: codeFiles }),
  );
writeInventory([{ path: path.join(project, 'app.js') }]);
const withCode = run(['scan', '--inventory', inventory, '--json']);
ok(
  'scan --inventory with code files: exits 0, starts no tool, scans nothing',
  withCode.status === 0 && withCode.calls.length === 0 && reportOf(withCode)?.total_scanned === 0,
  `exit ${withCode.status}\n${withCode.err}\n${withCode.calls}`,
);
ok(
  'scan --inventory with code files: stderr notes they are not scanned',
  /^note: the inventory lists 1 code file; glance-scanner does not scan source code\.$/m.test(withCode.err),
  withCode.err,
);

// negative: no code files, no note; and the flags of the removed code scan are unknown.
writeInventory([]);
const emptyCode = run(['scan', '--inventory', inventory, '--json']);
ok(
  'scan --inventory with an empty code_files: no note',
  emptyCode.status === 0 && !/^note:/m.test(emptyCode.err),
  emptyCode.err,
);
fs.writeFileSync(inventory, JSON.stringify({ schema: 2 }));
const badSchema = run(['scan', '--inventory', inventory]);
ok(
  'scan --inventory with an unknown schema exits 2',
  badSchema.status === 2 && /unsupported inventory schema 2, expected 1/.test(badSchema.err),
  badSchema.err,
);
// The JSON error quotes the file, which an adapter wrote from a scanned tree.
fs.writeFileSync(inventory, '{"schema": 1, "mcp_servers": [\u001b[31m');
const notJson = run(['scan', '--inventory', inventory]);
ok(
  'scan --inventory that is not JSON: exits 2, says so, and stderr has no raw escape character',
  notJson.status === 2 && /the inventory is not valid JSON/.test(notJson.err) && !notJson.err.includes('\x1b'),
  JSON.stringify(notJson.err),
);
for (const flag of ['--offline', '--with-all-checks', '--path']) {
  const r = run(['scan', project, flag]);
  ok(
    `scan ${flag}: unknown option, exit 2, starts nothing`,
    r.status === 2 && r.err.includes(`unknown option '${flag}'`) && r.calls.length === 0,
    r.err,
  );
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
