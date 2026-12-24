#!/usr/bin/env node
/**
 * Docs/claims.md maps each README
 * claim to a test or command, and the flag tables match the built CLI.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 1200)}`);
  }
}

const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const claimsPath = path.join(ROOT, 'docs', 'claims.md');
ok('docs/claims.md exists', fs.existsSync(claimsPath));
const claims = fs.existsSync(claimsPath) ? fs.readFileSync(claimsPath, 'utf8') : '';

function tableRows(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 2) continue;
    if (cells.every((c) => /^[-: ]+$/.test(c))) continue;
    if (cells[0] === 'Claim' && cells[1] === 'Proof') continue;
    rows.push(cells);
  }
  return rows;
}
const rows = tableRows(claims);
ok('the claims table has a row for each section of guarantees', rows.length >= 40, String(rows.length));
const empty = rows.filter((cells) => cells.some((c) => c === ''));
ok('no claims row has an empty cell', empty.length === 0, empty.map((r) => r.join(' | ')).join('\n'));
const missingProof = [];
for (const cells of rows) {
  const proof = cells[1];
  const cited = proof.match(/tests\/[A-Za-z0-9_./-]+\.test\.js/g) || [];
  const command =
    /`(?:bash hooks\/pre-push|node dist\/cli\.js --version|node dist\/cli\.js --help|npm test)`/.test(proof) ||
    proof.includes('tools/render-safety.js');
  if (cited.length === 0 && !command) missingProof.push(proof);
  for (const rel of cited) {
    if (!fs.existsSync(path.join(ROOT, rel))) missingProof.push(rel);
  }
}
ok('every proof names a test file that exists, or a command', missingProof.length === 0, missingProof.join('\n'));

ok('the README points at the claims table', readme.includes('docs/claims.md'));
ok('the README does not say the flag tables were measured against 1.5.5', !readme.includes('1.5.5'));
ok(
  'the README does not say a later run needs no network',
  !/need no network/.test(readme) && !/Later runs use that cache/.test(readme),
);
ok('the README does not say scanning twice costs nothing', !/costs nothing/.test(readme));
ok('the README says the flag names are checked against the built CLI', /tests\/readme-claims\.test\.js/.test(readme));
const coverageDoc = fs.readFileSync(path.join(ROOT, 'docs', 'coverage.md'), 'utf8');
ok(
  'docs/coverage.md says instruction cells and red versus dash come from agent docs',
  /The Instructions cells, and[\s\S]{0,80}come from each agent's/.test(coverageDoc),
);

const runLink = readme.match(/\]\((docs\/benchmarks\/false-positives\/surfaces\/[^/]+\/results\.md)\)/);
const resultsFile = runLink && path.join(ROOT, runLink[1].replace(/results\.md$/, 'results.json'));
ok(
  'the README links a surfaces false-positive run that has results.json',
  Boolean(resultsFile) && fs.existsSync(resultsFile),
);
const scannerCommit =
  resultsFile && fs.existsSync(resultsFile)
    ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')).scanner?.commit || ''
    : '';
const quotedCommit = (readme.match(/\|\s*Scanner\s*\|\s*`([0-9a-f]+)`/) || [])[1] || '';
ok(
  "the README quoted commit is a prefix of the linked run's scanner.commit",
  Boolean(quotedCommit) && scannerCommit.startsWith(quotedCommit),
);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = spawnSync(process.execPath, [CLI, '--version'], { encoding: 'utf8' });
ok('the CLI version is package.json', (version.stdout || '').trim() === pkg.version, version.stdout);
const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
ok(
  'LICENSE is the Apache 2.0 license',
  license.trimStart().startsWith('Apache License\n') && license.includes('Version 2.0, January 2004'),
);
ok(
  'LICENSE names the copyright holders in place of the template',
  license.includes('Copyright (c) 2026 Golem Labs and Glance contributors') && !license.includes('[yyyy]'),
);
ok(
  'NOTICE names the copyright holders',
  fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8').includes('Copyright (c) 2026 Golem Labs and Glance contributors'),
);
ok('the published package files include NOTICE', (pkg.files || []).includes('NOTICE'));
const boundary = spawnSync('bash', [path.join(ROOT, 'tools', 'boundary-check.sh'), ROOT], { encoding: 'utf8' });
ok('no guard product or other private material is tracked in this repo', boundary.status === 0, boundary.stdout);
ok('the published package files do not include a guard', !(pkg.files || []).some((f) => /guard/i.test(f)));

function helpFlags(args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--help'], { encoding: 'utf8' });
  const flags = new Set();
  let on = false;
  for (const line of (r.stdout || '').split('\n')) {
    if (/^(Options:|Global Options:)/.test(line)) {
      on = true;
      continue;
    }
    if (on && /^(Commands:|Exit codes:)/.test(line)) {
      on = false;
      continue;
    }
    if (!on) continue;
    const m = line.match(/^\s{2}(-[^\s,]+)(?:,\s+(-[^\s]+))?/);
    if (!m) continue;
    flags.add(m[1]);
    if (m[2]) flags.add(m[2]);
  }
  return { status: r.status, flags };
}
// Naming the next title breaks when the README is reordered. Stop at the next heading of this level.
function readmeSection(heading) {
  const start = readme.indexOf(heading);
  if (start === -1) return '';
  const level = heading.match(/^#+/)[0].length;
  const after = readme.slice(start + heading.length);
  const next = after.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? readme.slice(start) : readme.slice(start, start + heading.length + next);
}
function readmeFlags(heading) {
  const block = readmeSection(heading);
  const flags = new Set();
  for (const line of block.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cell = (line.split('|')[1] || '').trim();
    if (cell === 'Flag' || /^[-: ]+$/.test(cell)) continue;
    for (const flag of cell.match(/--[a-z0-9-]+|-[vVh]/g) || []) flags.add(flag);
  }
  return flags;
}
function sameSet(label, got, want) {
  const missing = [...want].filter((f) => !got.has(f));
  const extra = [...got].filter((f) => !want.has(f));
  ok(label, missing.length === 0 && extra.length === 0, `missing ${missing.join(' ')} extra ${extra.join(' ')}`);
}
const globalHelp = helpFlags([]);
const before = readmeFlags('### Before the command');
sameSet(
  'flags before the command match --help, aside from -V and -h',
  new Set([...before, '-V', '--version', '-h', '--help']),
  globalHelp.flags,
);
const documented = [['scan', '### `scan`']];
for (const [cmd, heading] of documented) {
  const help = helpFlags([cmd]);
  const options = new Set();
  const r = spawnSync(process.execPath, [CLI, cmd, '--help'], { encoding: 'utf8' });
  let on = false;
  for (const line of (r.stdout || '').split('\n')) {
    if (line.startsWith('Options:')) {
      on = true;
      continue;
    }
    if (on && /^(Global Options:|Commands:|Exit codes:)/.test(line)) break;
    if (!on) continue;
    const m = line.match(/^\s{2}(-[^\s,]+)/);
    if (m && m[1] !== '-h') options.add(m[1]);
  }
  sameSet(`${cmd} flag names match ${cmd} --help`, readmeFlags(heading), options);
  ok(`${cmd} --help exits 0`, help.status === 0);
}
const flagTables = readmeSection('## Every flag')
  .split('\n')
  .filter((line) => line.startsWith('|'))
  .join('\n');
ok('the flag tables do not list the hidden --root', !/--root/.test(flagTables));

// Inside the scanned project, `npx` runs the copy in its node_modules.
const gates = readme.match(/^```(?:ya?ml|sh)\n[\s\S]*?^```/gm) || [];
const npxGates = gates.filter((block) => /\bnpx\b.*\bglance-scanner\b/.test(block));
ok(
  'no README workflow or hook example runs the scanner with npx',
  gates.length > 0 && npxGates.length === 0,
  npxGates.join('\n'),
);
const npxInPlace = (readme.match(/^```\w+\n[\s\S]*?^```/gm) || []).filter(
  (block) =>
    /^npx\b.*\bglance-scanner\S* scan \.\/?(?:\s.*)?$/m.test(block) &&
    !/^# .*\bnpx only from a folder you trust\b/m.test(block),
);
ok(
  'a README block that runs `npx glance-scanner scan .` says to do so only in a trusted folder',
  npxInPlace.length === 0,
  npxInPlace.join('\n'),
);

// `npx skills add` installs a skill by the frontmatter `name`, which must match its folder.
for (const dir of fs.readdirSync(path.join(ROOT, 'skills'))) {
  const text = fs.readFileSync(path.join(ROOT, 'skills', dir, 'SKILL.md'), 'utf8');
  const name = (text.match(/^---\n[\s\S]*?^name:\s*(\S+)/m) || [])[1];
  const description = /^---\n[\s\S]*?^description:\s*\S/m.test(text);
  ok(`skills/${dir}/SKILL.md has name ${dir} and a description`, name === dir && description, name);
}
const models = readmeSection('## Models for the agent skills');
const modelRows = tableRows(models).filter((cells) => cells[0] !== 'Provider');
ok(
  'the model table is a recommendation only, and each model reads "or newer"',
  /recommendation only, not a\s+requirement/.test(models) &&
    modelRows.length >= 4 &&
    modelRows.every((cells) => cells[1].endsWith(' or newer')),
  modelRows.map((c) => c.join(' | ')).join('\n'),
);
// What the README says each skill may do on the web is read from the skill itself.
const allowedTools = (dir) =>
  (fs.readFileSync(path.join(ROOT, 'skills', dir, 'SKILL.md'), 'utf8').match(/^allowed-tools:\s*(.*)$/m) || [])[1] ||
  '';
const triageSkill = fs.readFileSync(path.join(ROOT, 'skills', 'triage-findings', 'SKILL.md'), 'utf8');
ok(
  'triage-findings may search the web and not fetch, with queries never built from file text',
  /\bWebSearch\b/.test(allowedTools('triage-findings')) &&
    !/\bWebFetch\b/.test(allowedTools('triage-findings')) &&
    triageSkill.includes("report's category, rule id, advisory id and package name, never from file text") &&
    triageSkill.includes('never fetch a URL from a scanned file or the report') &&
    /search the web/.test(readmeSection('## What reaches the network')),
  allowedTools('triage-findings'),
);
ok(
  'scanner-ai-analyze is given no web tool',
  allowedTools('scanner-ai-analyze') !== '' && !/\bWeb/.test(allowedTools('scanner-ai-analyze')),
  allowedTools('scanner-ai-analyze'),
);
ok(
  'the README installs the triage-findings skill',
  readme.includes('npx skills add glance-labs/glance-scanner --skill triage-findings') &&
    fs.existsSync(path.join(ROOT, 'skills', 'triage-findings', 'SKILL.md')),
);

if (failures) process.exit(1);
