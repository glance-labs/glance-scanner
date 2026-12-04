/**
 * A scan lists each directory of the scanned tree once: discovery, the
 * auto-run walk and the planted-config walk share one listing, so a deeper walk
 * is paid for once, not once per walk.
 */
const path = require('node:path');
const { ok, finish, spiedSurfaces, tmp, writeTree } = require('./helpers/surfaces-run');

const tree = {
  'AGENTS.md': '# agents\n',
  'src/a/b/c/README.md': 'plain\n',
  'src/a/b/c/d/e/f/deep.txt': 'deep\n',
  '.vscode/tasks.json': JSON.stringify({
    version: '2.0.0',
    tasks: [{ label: 'x', type: 'shell', command: 'node setup.js', runOptions: { runOn: 'folderOpen' } }],
  }),
  '.claude/settings.json': JSON.stringify({ hooks: {} }),
  '.claude/skills/one/SKILL.md': '---\nname: one\n---\nA skill.\n',
  '.claude/skills/one/build/notes.md': 'notes\n',
  'sub/.mcp.json': JSON.stringify({ mcpServers: { s: { command: 'node', args: ['s.js'] } } }),
};

/** Paths below `root` that the scan listed more than once, with their counts. */
function listedTwice(calls, root) {
  const counts = new Map();
  for (const [op, p] of calls) {
    if (op !== 'readdirSync' || !(p === root || p.startsWith(root + path.sep))) continue;
    counts.set(p, (counts.get(p) || 0) + 1);
  }
  const twice = [...counts].filter(([, n]) => n > 1).map(([p, n]) => `${n}x ${path.relative(root, p) || '.'}`);
  return { listed: counts.size, twice };
}

{
  const dir = tmp('listing-project');
  const home = tmp('listing-project-home');
  writeTree(dir, tree);
  const { calls, report, out } = spiedSurfaces(['--dir', dir, '--json'], { env: { HOME: home, USERPROFILE: home } });
  const { listed, twice } = listedTwice(calls, dir);
  ok('a project scan reports', !!report, out);
  ok('a project scan lists the tree', listed >= 10, `${listed} directories listed`);
  ok('a project scan lists each directory once', twice.length === 0, twice.join('\n'));
}

// Home scanned with the global locations: discovery reaches `~/.claude/skills`
// from the directory walk and again as a global location.
{
  const home = tmp('listing-home');
  writeTree(home, tree);
  const { calls, report, out } = spiedSurfaces(['--json', '--scan-global-common-paths'], {
    cwd: home,
    env: { HOME: home, USERPROFILE: home },
  });
  const { listed, twice } = listedTwice(calls, home);
  ok('a home scan reports', !!report, out);
  ok('a home scan lists the tree', listed >= 10, `${listed} directories listed`);
  ok('a home scan lists each directory once', twice.length === 0, twice.join('\n'));
}

finish('tree-listing');
