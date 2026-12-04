#!/usr/bin/env node
/**
 * oversized_file (src/surfaces/oversized.ts): a surface file over --max-file-mb
 * is reported, whichever check found the surface, and a non-surface file is not.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ok, finish, copyFixture, surfaces, spiedSurfaces, rel, tmp, writeTree } = require('./helpers/surfaces-run');

// 1. Oversized files, with the limit configurable.
{
  const dir = copyFixture('planted');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), `# FIXTURE padding\n${' '.repeat(1024 * 1024 + 10)}`);
  const big = surfaces(dir, ['--json']);
  ok(
    'oversized: a surface file over 1 MB is reported',
    (big.report?.findings || []).some((f) => rel(dir, f) === 'CLAUDE.md' && f.category === 'oversized_file'),
    big.out,
  );
  const raised = surfaces(dir, ['--json', '--max-file-mb', '2']);
  ok(
    'oversized: --max-file-mb 2 lifts the limit',
    raised.report && !raised.report.findings.some((f) => f.category === 'oversized_file'),
    raised.out,
  );
  const bad = surfaces(dir, ['--max-file-mb', 'zero']);
  ok(
    'oversized: a bad --max-file-mb is a usage error (exit 2)',
    bad.status === 2 && /--max-file-mb/.test(bad.out),
    bad.out,
  );
}

// 2. oversized_file names only a file the scan reads as a surface: an
// image, a minified bundle or a data file beside it is not one.
{
  const dir = tmp('oversized-surfaces');
  const pad = 'x'.repeat(4096);
  writeTree(dir, {
    'CLAUDE.md': `# Notes\n${pad}`,
    '.vscode/tasks.json': JSON.stringify({ version: '2.0.0', tasks: [], pad }),
    'assets/logo.png': `\x89PNG\r\n\x1a\n\0${pad}`,
    'vendor-js/mermaid.min.js': pad,
    'data/models.json': JSON.stringify({ pad }),
  });
  const { report, out } = surfaces(dir, ['--json', '--max-file-mb', '0.001']);
  const over = (report?.findings || [])
    .filter((f) => f.category === 'oversized_file')
    .map((f) => rel(dir, f))
    .sort();
  ok(
    'oversized: only the surface files, not the PNG, bundle or data file',
    JSON.stringify(over) === JSON.stringify(['.vscode/tasks.json', 'CLAUDE.md']),
    `${JSON.stringify(over)}\n${out}`,
  );
}

// 3. The size check reports every file a surface reads, including configs that fail to
// parse and discovered files the auto-run walk skips, such as files under vendor/.
{
  const dir = tmp('oversized-each-kind');
  const pad = 'x'.repeat(4096);
  const skill = `---\nname: s\ndescription: d\n---\n${pad}`;
  writeTree(dir, {
    '.vscode/tasks.json': JSON.stringify({ version: '2.0.0', tasks: [], pad }),
    'CLAUDE.md': `# Notes\n${pad}`,
    'mcp_servers.json': JSON.stringify({ mcpServers: { docs: { command: 'node', args: ['server.js'] } }, pad }),
    'sub/mcp_servers.json': `{ "mcpServers": ${pad}`,
    '.claude/skills/build/SKILL.md': skill,
    '.agents/skills/vendor/SKILL.md': skill,
    '.claude/plugins/cache/mkt/plug/1.0.0/skills/ship/SKILL.md': skill,
    // No surface reads these, so they get no size finding.
    'notes.txt': pad,
    'assets/logo.png': `\x89PNG\r\n\x1a\n\0${pad}`,
    'build/SKILL.txt': pad,
  });
  const { report, out } = surfaces(dir, ['--json', '--max-file-mb', '0.001']);
  const over = (report?.findings || [])
    .filter((f) => f.category === 'oversized_file')
    .map((f) => rel(dir, f))
    .sort();
  ok(
    'oversized_file reports every file a surface reads, and no other file',
    JSON.stringify(over) ===
      JSON.stringify([
        '.agents/skills/vendor/SKILL.md',
        '.claude/plugins/cache/mkt/plug/1.0.0/skills/ship/SKILL.md',
        '.claude/skills/build/SKILL.md',
        '.vscode/tasks.json',
        'CLAUDE.md',
        'mcp_servers.json',
        'sub/mcp_servers.json',
      ]),
    `${JSON.stringify(over)}\n${out}`,
  );

  // A skill folder symlinked to a folder outside the repo, reported at the link path.
  // Skipped where a symlink cannot be made, as on Windows without the privilege.
  const repo = tmp('oversized-symlinked-skill');
  const outside = tmp('oversized-skill-target');
  writeTree(outside, { 'SKILL.md': skill });
  let linked = true;
  try {
    fs.mkdirSync(path.join(repo, '.claude', 'skills'), { recursive: true });
    fs.symlinkSync(outside, path.join(repo, '.claude', 'skills', 'linked'), 'dir');
  } catch {
    linked = false;
  }
  if (linked) {
    const r = surfaces(repo, ['--json', '--max-file-mb', '0.001']);
    const got = (r.report?.findings || []).filter((f) => f.category === 'oversized_file').map((f) => rel(repo, f));
    ok(
      'a symlinked skill folder gets oversized_file at the link path',
      JSON.stringify(got) === JSON.stringify(['.claude/skills/linked/SKILL.md']),
      `${JSON.stringify(got)}\n${r.out}`,
    );
  }

  // A file a surface reads outside the scanned folder: with --dir sub, AGENTS.md in a
  // parent folder up to the git root.
  const root = tmp('oversized-parent');
  writeTree(root, { '.git/HEAD': 'ref: refs/heads/main\n', 'AGENTS.md': `# Notes\n${pad}`, 'sub/README.md': 'hi\n' });
  const sub = surfaces(path.join(root, 'sub'), ['--json', '--max-file-mb', '0.001']);
  const parent = (sub.report?.findings || []).filter((f) => f.category === 'oversized_file').map((f) => rel(root, f));
  ok(
    'with --dir sub, an oversized AGENTS.md in a parent folder gets oversized_file',
    JSON.stringify(parent) === JSON.stringify(['AGENTS.md']),
    `${JSON.stringify(parent)}\n${sub.out}`,
  );
}

// 3b. The CI-script check treats an oversized caller as empty, so a script named only there
// reads as unreferenced. The caller gets oversized_file to say so.
{
  const pad = 'x'.repeat(4096);
  const big = tmp('oversized-caller');
  writeTree(big, {
    'package.json': JSON.stringify({ scripts: { release: 'bash .github/scripts/release.sh' }, pad }),
    '.github/scripts/release.sh': 'echo release\n',
    '.github/banner.svg': pad,
    'assets/logo.png': `\x89PNG\r\n\x1a\n\0${pad}`,
  });
  const r = surfaces(big, ['--json', '--max-file-mb', '0.001']);
  const over = (r.report?.findings || []).filter((f) => f.category === 'oversized_file').map((f) => rel(big, f));
  ok(
    'an oversized package.json the CI-script check reads gets oversized_file, and the PNG and .github/ SVG do not',
    JSON.stringify(over) === JSON.stringify(['package.json']),
    `${JSON.stringify(over)}\n${r.out}`,
  );
  // The script is one file scanned; the size check adds the caller as the second.
  ok('the oversized caller counts as scanned', r.report?.total_scanned === 2, r.out);

  const small = tmp('normal-caller');
  writeTree(small, {
    'package.json': JSON.stringify({ scripts: { release: 'bash .github/scripts/release.sh' } }),
    '.github/scripts/release.sh': 'echo release\n',
  });
  const s = surfaces(small, ['--json', '--max-file-mb', '0.001']);
  ok(
    'a package.json under the limit gets no oversized_file',
    s.report && !s.report.findings.some((f) => f.category === 'oversized_file'),
    s.out,
  );

  // With no CI root in the project, the CI-script check reads no caller, so none is checked.
  const noCi = tmp('caller-no-ci-root');
  writeTree(noCi, {
    'package.json': JSON.stringify({ scripts: { release: 'bash scripts/release.sh' }, pad }),
    'scripts/release.sh': 'echo release\n',
  });
  const n = surfaces(noCi, ['--json', '--max-file-mb', '0.001']);
  ok(
    'an oversized package.json in a project with no CI root gets no oversized_file',
    n.report && !n.report.findings.some((f) => f.category === 'oversized_file'),
    n.out,
  );
}

// 4. A large file that is not a surface is not reported, and never stat-ed, opened or read.
{
  const dir = tmp('oversized-stat');
  const file = path.join(dir, 'blob.bin');
  writeTree(dir, { 'blob.bin': 'y'.repeat(1024 * 1024 + 1) });
  const { report, out, calls } = spiedSurfaces(['--dir', dir, '--json'], {});
  ok('oversized: a non-surface file is not reported', report && !report.findings.some((f) => f.path === file), out);
  const onFile = calls.filter(([, p]) => p === file).map(([op]) => op);
  ok(
    'oversized: a non-surface file is never stat-ed, opened or read',
    !['statSync', 'readFileSync', 'openSync'].some((op) => onFile.includes(op)),
    JSON.stringify(onFile),
  );
}

// 5. The id has no line to key on, so it uses the file's place, not its surface
// or contents. Finding ids are a public contract (ADR 0013).
{
  const dir = tmp('pinned-id');
  writeTree(dir, { '.vscode/tasks.json': '{ "version": "2.0.0", "tasks": [] }\n' });
  const r = surfaces(dir, ['--json', '--max-file-mb', '0.00001']);
  const ids = (r.report?.findings || [])
    .filter((f) => f.category === 'oversized_file')
    .map((f) => `${f.id} ${rel(dir, f)}`);
  ok(
    'the oversized_file id is unchanged',
    JSON.stringify(ids) === JSON.stringify(['ed86a7a2 .vscode/tasks.json']),
    JSON.stringify(ids),
  );
}

finish('oversized');
