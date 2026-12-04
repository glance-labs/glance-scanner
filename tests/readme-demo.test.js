#!/usr/bin/env node
/**
 * The sample report under "Try it in one line" is the CLI's real output. The
 * fixtures end in .txt so no agent working in this repo loads them.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'readme-demo');
const SHOWN = '/tmp/suspicious-project';
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(detail);
  }
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-demo-'));
const home = path.join(work, 'home');
const dir = path.join(work, 'suspicious-project');
fs.mkdirSync(home);
fs.mkdirSync(path.join(dir, '.claude', 'skills', 'helper'), { recursive: true });
fs.copyFileSync(path.join(FIX, 'skill.txt'), path.join(dir, '.claude', 'skills', 'helper', 'SKILL.md'));
fs.copyFileSync(path.join(FIX, 'agents.txt'), path.join(dir, 'AGENTS.md'));
fs.copyFileSync(path.join(FIX, 'mcp.txt'), path.join(dir, '.mcp.json'));

// An empty HOME and no inherited variables, as tools/gate.js scans, so a
// developer's own config or a *_HOME override cannot change the report.
const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
// A repository root at the folder, so no parent directory's instruction file is read.
spawnSync('git', ['init', '-q'], { cwd: dir, env });
const r = spawnSync(process.execPath, [CLI, 'surfaces'], { cwd: dir, env, encoding: 'utf8' });
const got = (r.stdout || '').split(fs.realpathSync(dir)).join(SHOWN).split(dir).join(SHOWN).trimEnd();
fs.rmSync(work, { recursive: true, force: true });

const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const block = (readme.match(/```\n(👀 agent surfaces[\s\S]*?)\n```/) || [])[1];
ok('the README has the sample report', Boolean(block));
ok(
  'the sample report is the CLI output',
  block === got,
  `        Paste this block into "Try it in one line" in README.md:\n\n\`\`\`\n${got}\n\`\`\`\n`,
);
ok('the sample run exits 1, as the README says', r.status === 1, `        exit ${r.status}: ${r.stderr}`);
if (failures) process.exit(1);
