#!/usr/bin/env node
/**
 * Auto-run surfaces: checkouts inside agent folders, and the
 * session-store skips: sections 41 and 42.
 * Split from autorun.test.js; shared helpers are in helpers/autorun.js.
 */
const path = require('node:path');
const { CLI, FIXTURES, ok, finish, surfaces, spiedSurfaces, tmp, writeTree } = require('./helpers/surfaces-run');
const { bigAutorun } = require('./helpers/autorun');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

// 41. A checkout inside an agent folder is scanned exactly like the same checkout in /tmp.
{
  const home = tmp('ancestor-home');
  const extra = {
    '.github/sessions/init.js': '// FIXTURE\n',
    'data/projects/p/.devcontainer.json': bigAutorun(),
    'logs/.devcontainer.json': bigAutorun(),
    'tmp/.devcontainer.json': bigAutorun(),
    'sessions/run.sh': 'echo hi\n',
    // A repo's own .claude/projects/<name> is a checkout name too, not a Claude store.
    '.claude/projects/s/.devcontainer.json': bigAutorun(),
  };
  const place = (root) => {
    fs.mkdirSync(root, { recursive: true });
    fs.cpSync(path.join(FIXTURES, 'planted'), root, { recursive: true });
    writeTree(root, extra);
    return root;
  };
  const sig = (root) => {
    const r = surfaces(root, ['--json'], { HOME: home, USERPROFILE: home });
    return (r.report?.findings || [])
      .flatMap((f) =>
        [f.path, ...(f.also_in || [])].map((p) =>
          [f.category, f.severity, path.relative(root, p).split(path.sep).join('/')].join(' '),
        ),
      )
      .sort()
      .join('\n');
  };
  const plain = sig(place(path.join(tmp('plain'), 'r')));
  ok('ancestor: the /tmp checkout has findings to compare', plain.split('\n').length >= 10, plain);
  // A checkout named like a word with a dash is not a Claude project folder (those start with -,
  // or with a drive like C-- on Windows only). A folder inside a session store is not a checkout (43).
  const checkouts = [
    ['.cursor', 'worktrees', 'r'],
    ['.claude', 'projects', 'r'],
    ['.claude', 'projects', 'my-app'],
    ['.claude', 'projects', 'a-b'],
    ['.claude', 'projects', 'my--app'],
    ['.cursor', 'worktrees', 'r', 'sub'],
  ];
  if (process.platform !== 'win32')
    checkouts.push(['.claude', 'projects', 'a--b'], ['.claude', 'projects', 'C--Users-o-app']);
  for (const under of checkouts) {
    const got = sig(place(path.join(home, ...under)));
    ok(
      `ancestor: ~/${under.join('/')} gives the same findings as /tmp/r`,
      got === plain,
      `got:\n${got}\n--- want:\n${plain}`,
    );
  }
  // A checkout under an agent folder is what it is from the folders above it too (ADR-0012):
  // each ancestor --dir and the global flag report what --dir <checkout> does.
  // The tree is complete before these scans, so each folder and flag set is scanned once.
  const reports = new Map();
  const under = (scanned, checkout, args = []) => {
    const key = [scanned, ...args].join('\0');
    if (!reports.has(key)) reports.set(key, surfaces(scanned, ['--json', ...args], { HOME: home, USERPROFILE: home }));
    return (reports.get(key).report?.findings || [])
      .flatMap((f) =>
        [f.path, ...(f.also_in || [])]
          .filter((p) => path.resolve(scanned, p).startsWith(checkout + path.sep))
          .map((p) =>
            [f.category, f.severity, path.relative(checkout, path.resolve(scanned, p)).split(path.sep).join('/')].join(
              ' ',
            ),
          ),
      )
      .sort()
      .join('\n');
  };
  const fromAbove = ['r', 'my-app', 'a-b', 'my--app', ...(process.platform !== 'win32' ? ['a--b'] : [])].map((name) => [
    '.claude',
    'projects',
    name,
  ]);
  // Cursor keeps a worktree at worktrees/<repo>/<id>; a bare worktrees/<name> is checked too.
  // Any other checkout under an agent folder too (~/.local/src/r, ~/.config/foo/r).
  for (const wt of [
    ['.cursor', 'worktrees', 'app'],
    ['.cursor', 'worktrees', 'repo', 'abc'],
    ['.local', 'src', 'r'],
    ['.config', 'foo', 'r'],
  ]) {
    place(path.join(home, ...wt));
    fromAbove.push(wt);
  }
  for (const segs of fromAbove) {
    const checkout = path.join(home, ...segs);
    const name = segs.join('/');
    const scans = [['the checkout with --scan-global-common-paths', checkout, ['--scan-global-common-paths']]];
    // The walk stops 6 folders down and the fixture goes 3 deep, so only ancestors up to 3 above reach all of it.
    for (let n = Math.max(0, segs.length - 3); n < segs.length; n++) {
      const label = `~/${segs.slice(0, n).join('/')}`;
      scans.push([label, path.join(home, ...segs.slice(0, n))]);
      if (n === 0) scans.push(['~ with --scan-global-common-paths', home, ['--scan-global-common-paths']]);
    }
    for (const [label, scanned, args] of scans) {
      const got = under(scanned, checkout, args);
      ok(`ancestor: --dir ${label} reports ~/${name} like /tmp/r`, got === plain, `got:\n${got}\n--- want:\n${plain}`);
    }
  }
  // Scanning the agent folder itself still keeps its transcripts closed.
  const claude = tmp('claude-root');
  writeTree(claude, {
    '.claude/projects/-Users-o-app/t.jsonl': 'x'.repeat(1024 * 1024 + 10),
    '.claude/history.jsonl': 'x'.repeat(1024 * 1024 + 10),
  });
  const { calls } = spiedSurfaces(['--dir', path.join(claude, '.claude'), '--json'], {
    env: { HOME: claude, USERPROFILE: claude },
  });
  ok(
    '--dir ~/.claude: transcripts are still never touched',
    !calls.some(([, p]) => /t\.jsonl$|history\.jsonl$/.test(p)),
    calls
      .filter(([, p]) => /jsonl$/.test(p))
      .map((c) => c.join(' '))
      .join('\n'),
  );
}

// 42. The skips are a list of paths below home, not a rule on folder names: the stores and
// history files are skipped, a look-alike elsewhere in an agent folder is walked. And cwd behaves like --dir.
{
  const home = tmp('rule-home');
  writeTree(home, {
    '.hermes/projects/p/.devcontainer.json': bigAutorun(),
    '.cursor/sessions/s.txt': 'x'.repeat(1024 * 1024 + 10),
    '.cursor/projects/p/.devcontainer.json': bigAutorun(),
    '.grok/history.jsonl': 'x'.repeat(1024 * 1024 + 10),
    '.codex/archived_sessions/rollout-a.jsonl': 'x'.repeat(1024 * 1024 + 10),
    '.opencode/projects/a/b/.devcontainer.json': bigAutorun(),
    '.config/foo/sessions/.devcontainer.json': bigAutorun(),
    '.hermes/hooks/audit.jsonl': 'x'.repeat(1024 * 1024 + 10),
    '.gemini/tmp/h/chats/s.txt': 'x'.repeat(1024 * 1024 + 10),
    '.claude/plugins/p/hooks/big.txt': 'x'.repeat(1024 * 1024 + 10),
  });
  const { calls, report: homeReport } = spiedSurfaces(['--json'], {
    cwd: home,
    env: { HOME: home, USERPROFILE: home },
  });
  const touched = calls.filter(
    ([, p]) => /[\\/](s\.txt|rollout-a\.jsonl)$/.test(p) || p.endsWith(path.join('.grok', 'history.jsonl')),
  );
  ok(
    'scanning ~: the stores and history files are never touched',
    touched.length === 0,
    touched.map((c) => c.join(' ')).join('\n'),
  );
  const oversized = (homeReport?.findings || []).filter((f) => f.category === 'oversized_file').map((f) => f.path);
  const walked = [
    ['.hermes', 'hooks', 'audit.jsonl'],
    ['.claude', 'plugins', 'p', 'hooks', 'big.txt'],
    ['.hermes', 'projects', 'p', '.devcontainer.json'],
    ['.cursor', 'projects', 'p', '.devcontainer.json'],
    ['.opencode', 'projects', 'a', 'b', '.devcontainer.json'],
    ['.config', 'foo', 'sessions', '.devcontainer.json'],
  ];
  ok(
    'scanning ~: the rest of an agent folder is still walked, look-alikes included',
    walked.every((w) => oversized.some((p) => p.endsWith(path.join(...w)))),
    oversized.join('\n'),
  );

  const repo = path.join(home, '.cursor', 'worktrees', 'r');
  fs.mkdirSync(repo, { recursive: true });
  fs.cpSync(path.join(FIXTURES, 'planted'), repo, { recursive: true });
  writeTree(repo, {
    'sessions/run.sh': 'echo\n',
    '.github/sessions/init.js': 'console.log(1)\n',
    'logs/.devcontainer.json': bigAutorun(),
  });
  const asCwd = spawnSync('node', [CLI, 'surfaces', '--json'], {
    encoding: 'utf-8',
    timeout: 30000,
    cwd: repo,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  let a = null;
  try {
    a = JSON.parse(asCwd.stdout);
  } catch {}
  const asDir = surfaces(repo, ['--json'], { HOME: home, USERPROFILE: home });
  const sig = (rep) =>
    (rep?.findings || [])
      .map((f) => [f.category, f.severity, path.relative(repo, f.path)].join(' '))
      .sort()
      .join('\n');
  ok(
    'worktree as cwd: same findings as --dir, including .github/sessions/init.js and logs/.devcontainer.json',
    a &&
      sig(a) === sig(asDir.report) &&
      /unreferenced_ci_script info \.github\/sessions\/init\.js/.test(sig(a)) &&
      /oversized_file medium logs[\\/]\.devcontainer\.json/.test(sig(a)),
    `cwd:\n${sig(a)}\n--dir:\n${sig(asDir.report)}`,
  );
}

finish('autorun-agent-folders');
