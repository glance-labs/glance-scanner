#!/usr/bin/env node
/**
 * Each docs/claims.md row names a proof that exists, and the README facts
 * that drift unnoticed (flags, skill tools, npx examples) match the code.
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
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readme = read('README.md');

const tableRows = (text) =>
  text
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|[-: |]+$/.test(line))
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim()),
    );
const rows = tableRows(read('docs/claims.md')).filter(([claim]) => claim !== 'Claim');
const badProof = rows.filter(([claim, proof = '']) => {
  const cited = proof.match(/tests\/[A-Za-z0-9_./-]+\.test\.js/g) || [];
  const command = /`bash tools\/boundary-check\.sh`/.test(proof);
  return !claim || (cited.length === 0 && !command) || cited.some((rel) => !fs.existsSync(path.join(ROOT, rel)));
});
ok(
  'every claims row names a test that exists, or a command',
  rows.length > 0 && badProof.length === 0,
  badProof.join('\n'),
);

const pkg = JSON.parse(read('package.json'));
ok(
  'LICENSE is the Apache 2.0 license and the package ships NOTICE',
  read('LICENSE').includes('Version 2.0, January 2004') &&
    !read('LICENSE').includes('[yyyy]') &&
    (pkg.files || []).includes('NOTICE'),
);

function helpFlags(args, sections) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--help'], { encoding: 'utf8' });
  const flags = new Set();
  let on = false;
  for (const line of (r.stdout || '').split('\n')) {
    if (/^[A-Z][\w ]*:$/.test(line)) {
      on = sections.includes(line);
      continue;
    }
    const m = on && line.match(/^\s{2}(-[^\s,]+)(?:,\s+(-[^\s]+))?/);
    if (m) for (const f of m.slice(1)) if (f) flags.add(f);
  }
  return flags;
}
// Stop at the next heading of this level, so reordering the README does not break it.
function readmeSection(heading) {
  const start = readme.indexOf(heading);
  if (start === -1) return '';
  const level = heading.match(/^#+/)[0].length;
  const after = readme.slice(start + heading.length);
  const next = after.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? readme.slice(start) : readme.slice(start, start + heading.length + next);
}
function readmeFlags(heading) {
  const flags = new Set();
  for (const line of readmeSection(heading).split('\n')) {
    if (!line.startsWith('|') || /^\|[-: |]+$/.test(line)) continue;
    for (const flag of (line.split('|')[1] || '').match(/--[a-z0-9-]+|-[vVh]/g) || []) flags.add(flag);
  }
  return flags;
}
function sameSet(label, got, want) {
  const missing = [...want].filter((f) => !got.has(f));
  const extra = [...got].filter((f) => !want.has(f));
  ok(
    label,
    got.size > 0 && missing.length === 0 && extra.length === 0,
    `missing ${missing.join(' ')} extra ${extra.join(' ')}`,
  );
}
sameSet(
  'flags before the command match --help, aside from -V and -h',
  new Set([...readmeFlags('### Before the command'), '-V', '--version', '-h', '--help']),
  helpFlags([], ['Options:', 'Global Options:']),
);
const scanHelp = helpFlags(['scan'], ['Options:']);
scanHelp.delete('-h');
scanHelp.delete('--help');
sameSet('scan flag names match scan --help', readmeFlags('### `scan`'), scanHelp);

// Inside the scanned project, `npx` runs the copy in its node_modules.
const gates = readme.match(/^```(?:ya?ml|sh)\n[\s\S]*?^```/gm) || [];
const npxGates = gates.filter((block) => /\bnpx\b.*\bglance-scanner\b/.test(block));
ok(
  'no README workflow or hook example runs the scanner with npx',
  gates.length > 0 && npxGates.length === 0,
  npxGates.join('\n'),
);

const runLink = readme.match(/\]\((docs\/benchmarks\/false-positives\/surfaces\/[^/]+\/results\.md)\)/);
const resultsFile = runLink && path.join(ROOT, runLink[1].replace(/results\.md$/, 'results.json'));
const scannerCommit =
  resultsFile && fs.existsSync(resultsFile)
    ? JSON.parse(fs.readFileSync(resultsFile, 'utf8')).scanner?.commit || ''
    : '';
const quotedCommit = (readme.match(/\|\s*Scanner\s*\|\s*`([0-9a-f]+)`/) || [])[1] || '';
ok(
  "the Benchmarks section links a surfaces run and quotes that run's scanner commit",
  Boolean(quotedCommit) && scannerCommit.startsWith(quotedCommit),
  `${runLink?.[1]} ${quotedCommit}`,
);
const models = readmeSection('## Models for the agent skills');
const modelRows = tableRows(models).filter(([provider]) => provider !== 'Provider');
ok(
  'the model table is a recommendation only, and each model reads "or newer"',
  /recommendation only, not a\s+requirement/.test(models) &&
    modelRows.length > 0 &&
    modelRows.every((cells) => cells[1].endsWith(' or newer')),
  modelRows.map((c) => c.join(' | ')).join('\n'),
);

const allowedTools = (dir) => (read(`skills/${dir}/SKILL.md`).match(/^allowed-tools:\s*(.*)$/m) || [])[1] || '';
ok(
  'triage-findings may search the web and not fetch',
  /\bWebSearch\b/.test(allowedTools('triage-findings')) && !/\bWebFetch\b/.test(allowedTools('triage-findings')),
  allowedTools('triage-findings'),
);
ok(
  'scanner-ai-analyze is given no web tool',
  allowedTools('scanner-ai-analyze') !== '' && !/\bWeb/.test(allowedTools('scanner-ai-analyze')),
  allowedTools('scanner-ai-analyze'),
);
// `npx skills add` installs a skill by the frontmatter `name`, which must match its folder.
for (const dir of fs.readdirSync(path.join(ROOT, 'skills'))) {
  const name = (read(`skills/${dir}/SKILL.md`).match(/^---\n[\s\S]*?^name:\s*(\S+)/m) || [])[1];
  ok(`skills/${dir}/SKILL.md has name ${dir}`, name === dir, name);
}

if (failures) process.exit(1);
