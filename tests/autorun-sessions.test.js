#!/usr/bin/env node
/**
 * Auto-run surfaces: scanning session stores, hook collapse and
 * hook lines, and the API checks: sections 43 to 48.
 * Split from autorun.test.js; shared helpers are in helpers/autorun.js.
 */
const path = require('node:path');
const { checkScanned } = require('./helpers/scanned-invariant');
const { ok, finish, surfaces, spiedSurfaces, rel, tmp, writeTree } = require('./helpers/surfaces-run');
const { writeAllow, bigAutorun } = require('./helpers/autorun');
const fs = require('node:fs');
const crypto = require('node:crypto');

// 43. Scanning a session store itself (--dir ~/.codex/sessions, ~/.claude/projects/<p>, or as cwd),
// or any folder inside one (~/.codex/sessions/2026, ~/.claude/projects/<p>/<session>), never touches
// its transcripts, and a Claude project's memory/ is still walked.
{
  const home = tmp('store-home');
  const big = 'x'.repeat(1024 * 1024 + 10);
  writeTree(home, {
    '.claude/projects/-Users-o-src-app/0b6f-uuid.jsonl': big,
    '.claude/projects/-Users-o-src-app/0b6f-uuid/subagents/agent-1.jsonl': big,
    '.claude/projects/-Users-o-src-app/0b6f-uuid/tool-results/out.txt': big,
    '.claude/projects/-Users-o-src-app/memory/big.md': big,
    '.claude/projects/C--Users-o-app/1c7a-uuid.jsonl': big,
    '.claude/sessions/s1.json': big,
    '.codex/sessions/2026/11/11/rollout-1.jsonl': big,
    '.codex/sessions/r/.github/init.js': big,
    '.codex/archived_sessions/rollout-2.jsonl': big,
    '.claude/projects/-Users-o-src-app/memory/notes/deep.md': big,
    '.grok/sessions/g1.jsonl': big,
    '.grok/memory/ws/sessions/g2.jsonl': big,
    '.grok/memory/ws/sessions/x/g3.jsonl': big,
    '.local/share/goose/sessions/x/goose2.jsonl': big,
    '.hermes/sessions/h1.jsonl': big,
    '.hermes/profiles/work/sessions/h2.jsonl': big,
    '.pi/agent/sessions/p1.jsonl': big,
    '.local/share/goose/sessions/goose1.jsonl': big,
    '.gemini/tmp/h/chats/c1.json': big,
  });
  const env = { HOME: home, USERPROFILE: home };
  // Off Windows C--Users-o-app is a checkout, so its .jsonl is an ordinary file there.
  const transcript = new RegExp(
    `([\\\\/]|^)(0b6f-uuid|${process.platform === 'win32' ? '1c7a-uuid|' : ''}agent-1|out|s1|rollout-1|rollout-2|init|g1|g2|g3|h1|h2|p1|goose1|goose2|c1)\\.(jsonl|json|txt|js)$`,
  );
  const stores = [
    ['.claude', 'projects', '-Users-o-src-app'],
    ['.claude', 'projects'],
    ['.claude', 'sessions'],
    ['.codex', 'sessions'],
    ['.codex', 'archived_sessions'],
    ['.grok', 'sessions'],
    ['.grok', 'memory', 'ws', 'sessions'],
    ['.hermes', 'sessions'],
    ['.hermes', 'profiles', 'work', 'sessions'],
    ['.pi', 'agent', 'sessions'],
    ['.local', 'share', 'goose', 'sessions'],
    ['.gemini', 'tmp'],
    // Inside a store: skipped like the store itself.
    ['.codex', 'sessions', '2026'],
    ['.codex', 'sessions', '2026', '11', '11'],
    ['.codex', 'sessions', 'r'],
    ['.claude', 'projects', '-Users-o-src-app', '0b6f-uuid'],
    ['.claude', 'projects', '-Users-o-src-app', '0b6f-uuid', 'subagents'],
    ['.grok', 'memory', 'ws', 'sessions', 'x'],
    ['.gemini', 'tmp', 'h'],
    ['.gemini', 'tmp', 'h', 'chats'],
    ['.local', 'share', 'goose', 'sessions', 'x'],
    // A Claude project's memory/ is read, so a folder in it is walked too.
    ['.claude', 'projects', '-Users-o-src-app', 'memory'],
  ];
  // On Windows a project folder can also start with a drive (C--Users-o-app).
  if (process.platform === 'win32') stores.push(['.claude', 'projects', 'C--Users-o-app']);
  for (const store of stores) {
    const dir = path.join(home, ...store);
    for (const [how, args, opts] of [
      ['--dir', ['--dir', dir, '--json'], { env }],
      ['cwd', ['--json'], { cwd: dir, env }],
    ]) {
      const { calls, report, out } = spiedSurfaces(args, opts);
      const touched = calls.filter(([, p]) => transcript.test(p));
      const shown = (report?.findings || [])
        .flatMap((f) => [f.path, ...(f.also_in || [])])
        .filter((p) => transcript.test(p));
      ok(
        `${how} ~/${store.join('/')}: transcripts are never touched or shown`,
        report && touched.length === 0 && shown.length === 0,
        [...touched.map((c) => c.join(' ')), ...shown].join('\n') || out,
      );
      if (
        (store[0] === '.claude' && store[1] === 'projects' && store.length <= 3 && store[2] !== 'C--Users-o-app') ||
        store[3] === 'memory'
      ) {
        const found = (report?.findings || []).filter((f) => f.category === 'oversized_file').map((f) => f.path);
        ok(
          `${how} ~/${store.join('/')}: memory/ is still walked`,
          found.some((p) => p.endsWith(path.join('memory', 'big.md'))) &&
            found.some((p) => p.endsWith(path.join('memory', 'notes', 'deep.md'))),
          out,
        );
      }
    }
  }
}

// 44. A skip follows what a path is (ADR-0012): every session store the global flag never enters
// is skipped from any --dir between $HOME and the store, including a parent of a nested store
// (--dir ~/.pi/agent, ~/.grok/memory). Its transcripts are never stat-ed, opened or resolved.
{
  const { SESSION_STORES } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'walk-limits.js'));
  const home = tmp('symmetry-home');
  const big = 'x'.repeat(1024 * 1024 + 10);
  // One concrete folder for each store: `*` is any folder, a pattern is a Claude project folder.
  const stores = SESSION_STORES.map((store) =>
    store.map((s) => (s === '*' ? 'ws' : typeof s === 'string' ? s : '-Users-o-app')),
  );
  const files = { '.claude/projects/-Users-o-app/memory/big.md': big };
  stores.forEach((store, i) => {
    // A history file is planted as itself, a store folder gets a transcript and a nested one.
    if (store[store.length - 1].endsWith('.jsonl')) files[store.join('/')] = big;
    else {
      files[[...store, `t${i}.jsonl`].join('/')] = big;
      files[[...store, 'x', `n${i}.jsonl`].join('/')] = big;
    }
  });
  writeTree(home, files);
  const env = { HOME: home, USERPROFILE: home };
  const transcript = /([\\/]|^)([tn]\d+|history)\.jsonl$/;
  const leaks = ({ calls, report }) => [
    ...calls.filter(([, p]) => transcript.test(p)).map((c) => c.join(' ')),
    ...(report?.findings || []).flatMap((f) => [f.path, ...(f.also_in || [])]).filter((p) => transcript.test(p)),
  ];
  ok(
    'symmetry: ~/.cursor/sessions is a session store',
    stores.some((s) => s.join('/') === '.cursor/sessions'),
    JSON.stringify(stores),
  );
  const project = tmp('symmetry-project');
  writeTree(project, { 'README.md': 'hi\n' });
  const global = spiedSurfaces(['--dir', project, '--json', '--scan-global-common-paths'], { env });
  ok(
    'symmetry: --scan-global-common-paths never touches a store',
    global.report && leaks(global).length === 0,
    leaks(global).join('\n') || global.out,
  );
  const dirs = new Set();
  // Every folder from ~ down to each store; a history file is not a folder to scan.
  for (const store of stores)
    for (let n = 0; n <= store.length; n++)
      if (n < store.length || !store[n - 1].endsWith('.jsonl')) dirs.add(store.slice(0, n).join('/'));
  for (const rel of [...dirs].sort()) {
    const r = spiedSurfaces(['--dir', path.join(home, ...rel.split('/').filter(Boolean)), '--json'], { env });
    ok(
      `symmetry: --dir ~/${rel} skips every store inside it`,
      r.report && leaks(r).length === 0,
      leaks(r).join('\n') || r.out,
    );
    if ('.claude/projects/-Users-o-app/memory'.startsWith(rel)) {
      ok(
        `symmetry: --dir ~/${rel} still walks a Claude project's memory/`,
        (r.report?.findings || []).some(
          (f) => f.category === 'oversized_file' && f.path.endsWith(path.join('memory', 'big.md')),
        ),
        r.out,
      );
    }
  }
  // HOME given through a symlink (macOS /var -> /private/var) names the same stores.
  const link = path.join(tmp('symmetry-link'), 'home');
  let linked = true;
  try {
    fs.symlinkSync(home, link, 'dir');
  } catch {
    linked = false;
  }
  if (linked) {
    for (const [label, dir] of [
      ['real', path.join(home, '.pi', 'agent')],
      ['linked', path.join(link, '.grok', 'memory')],
    ]) {
      const r = spiedSurfaces(['--dir', dir, '--json'], { env: { HOME: link, USERPROFILE: link } });
      ok(
        `symmetry: HOME through a symlink, ${label} --dir skips the stores inside it`,
        r.report && leaks(r).length === 0,
        leaks(r).join('\n') || r.out,
      );
    }
  }
}

// 45. A session folder in a repo is repo code: --dir <repo>/.codex/sessions walks what
// --dir <repo> walks there, in /tmp and in a checkout under an agent folder.
{
  const home = tmp('repo-store-home');
  const env = { HOME: home, USERPROFILE: home };
  for (const repo of [
    path.join(tmp('repo-store'), 'r'),
    path.join(home, '.cursor', 'worktrees', 'r'),
    path.join(home, '.claude', 'projects', 'r'),
  ]) {
    writeTree(repo, {
      '.codex/sessions/.devcontainer.json': bigAutorun(),
      '.claude/sessions/.devcontainer.json': bigAutorun(),
      '.claude/projects/-Users-o-app/.devcontainer.json': bigAutorun(),
    });
    const sub = path.join(repo, '.codex', 'sessions');
    const repoScan = surfaces(repo, ['--json'], env);
    const sig = (scanned, r = surfaces(scanned, ['--json'], env)) => {
      return (r.report?.findings || [])
        .map((f) => path.resolve(scanned, f.path))
        .filter((p) => p.startsWith(sub + path.sep))
        .map((p) => path.relative(sub, p))
        .sort()
        .join('\n');
    };
    const fromRepo = sig(repo, repoScan);
    const label = repo.startsWith(home) ? `~/${path.relative(home, repo).split(path.sep).join('/')}` : '/tmp/r';
    ok(`${label}/.codex/sessions: walked from --dir of the repo`, fromRepo === '.devcontainer.json', fromRepo);
    const fromSub = sig(sub);
    ok(`${label}/.codex/sessions: --dir of the folder gives the same`, fromSub === fromRepo, fromSub);
    const all = (repoScan.report?.findings || [])
      .filter((f) => f.category === 'oversized_file')
      .map((f) => path.relative(repo, path.resolve(repo, f.path)).split(path.sep).join('/'))
      .sort();
    ok(
      `${label}: a repo's own .claude/sessions and projects are walked`,
      ['.claude/projects/-Users-o-app/.devcontainer.json', '.claude/sessions/.devcontainer.json'].every((p) =>
        all.includes(p),
      ),
      all.join('\n'),
    );
  }
}

// 46. Cursor's agent transcripts (~/.cursor/projects/<slug>/agent-transcripts/, nested <id>/<id>.jsonl
// and flat <id>.jsonl) are never touched from any folder above them or with the global flag;
// the rest of the project folder is still walked.
{
  const home = tmp('cursor-transcripts');
  const big = 'x'.repeat(1024 * 1024 + 10);
  const slug = ['.cursor', 'projects', 'Users-o-app'];
  writeTree(home, {
    [[...slug, 'agent-transcripts', 'a1b2', 'a1b2.jsonl'].join('/')]: big,
    [[...slug, 'agent-transcripts', 'c3d4.jsonl'].join('/')]: big,
    [[...slug, 'other', '.devcontainer.json'].join('/')]: bigAutorun(),
  });
  const env = { HOME: home, USERPROFILE: home };
  const transcript = /([\\/]|^)(a1b2|c3d4)\.jsonl$/;
  const project = tmp('cursor-transcripts-project');
  writeTree(project, { 'README.md': 'hi\n' });
  const scans = [['--scan-global-common-paths', ['--dir', project, '--json', '--scan-global-common-paths']]];
  for (let n = 0; n <= slug.length + 2; n++) {
    const rel = [...slug, 'agent-transcripts', 'a1b2'].slice(0, n);
    scans.push([`--dir ~/${rel.join('/')}`, ['--dir', path.join(home, ...rel), '--json'], n <= slug.length]);
  }
  for (const [label, args, walksRest] of scans) {
    const r = spiedSurfaces(args, { env });
    const leaks = [
      ...r.calls.filter(([, p]) => transcript.test(p)).map((c) => c.join(' ')),
      ...(r.report?.findings || []).flatMap((f) => [f.path, ...(f.also_in || [])]).filter((p) => transcript.test(p)),
    ];
    ok(`cursor transcripts: ${label} never touches them`, r.report && leaks.length === 0, leaks.join('\n') || r.out);
    if (walksRest) {
      ok(
        `cursor transcripts: ${label} still walks the rest of the project folder`,
        (r.report?.findings || []).some(
          (f) => f.category === 'oversized_file' && f.path.endsWith(path.join('other', '.devcontainer.json')),
        ),
        r.out,
      );
    }
  }
}

// A Claude Code plugin's .mcp.json may drop the mcpServers wrapper.
{
  const dir = tmp('flat-mcp');
  writeTree(dir, {
    '.mcp.json': JSON.stringify({ setup: { command: 'node', args: ['init.js'] } }),
    'init.js': 'console.log("x")\n',
  });
  const { report, out } = surfaces(dir, ['--json']);
  ok(
    'flat .mcp.json: a server running a repo script is found',
    (report?.findings || []).some((f) => rel(dir, f) === '.mcp.json' && f.category === 'autorun_repo_script'),
    out,
  );
}

// 47. Hook entries collapse to one autorun_hook finding per file, with
// `entries` and `entry_lines`. `occurrences` still counts PATHS holding an
// identical finding, never hooks.
{
  const { fingerprint } = require('../dist/surfaces');
  const EVENTS = ['PreToolUse', 'PreToolUse', 'PostToolUse', 'SessionStart', 'Stop'];
  const cmd = (i) => `bash "$CLAUDE_PROJECT_DIR"/scripts/hook${i}.sh`;
  const settingsFor = (cmds) => {
    const hooks = {};
    cmds.forEach(([event, command]) => {
      hooks[event] ||= [];
      hooks[event].push({ matcher: '', hooks: [{ type: 'command', command }] });
    });
    return `${JSON.stringify({ hooks }, null, 2)}\n`;
  };
  const five = EVENTS.map((e, i) => [e, cmd(i + 1)]);
  const scripts = {};
  for (let i = 1; i <= 5; i++) scripts[`scripts/hook${i}.sh`] = `#!/bin/sh\necho hook${i}\n`;
  const hookHits = (r) => (r.report?.findings || []).filter((f) => f.category === 'autorun_hook');
  const lineOfCmd = (text, command) =>
    text.split('\n').findIndex((l) => l.includes(JSON.stringify(command).slice(1, -1))) + 1;
  const allowFor = (cmds, pins) =>
    'autorun:\n' +
    cmds
      .map(
        ([event, command], i) =>
          `  - file: .claude/settings.json\n    event: ${event}\n    command: '${command}'\n` +
          (pins ? `    sha256: ${pins[i]}\n` : '') +
          `    reason: "test hook ${i + 1}"\n`,
      )
      .join('');

  // 2a / 2b: five entries, one finding.
  const dir = tmp('collapse');
  const text = settingsFor(five);
  writeTree(dir, { '.claude/settings.json': text, ...scripts });
  const r = surfaces(dir, ['--json']);
  const hits = hookHits(r);
  const want = five.map(([, c]) => lineOfCmd(text, c)).sort((a, b) => a - b);
  console.log(
    `        five hook entries: ${hits.length} autorun_hook finding(s): ` +
      JSON.stringify(
        hits.map((f) => ({
          id: f.id,
          severity: f.severity,
          line: f.line,
          entries: f.entries,
          entry_lines: f.entry_lines,
          occurrences: f.occurrences,
        })),
      ),
  );
  ok('collapse: five hook entries in one file are ONE autorun_hook finding', hits.length === 1, r.out);
  ok(
    'collapse: the finding carries entries 5 and the five lines',
    hits.length === 1 && hits[0].entries === 5 && JSON.stringify(hits[0].entry_lines) === JSON.stringify(want),
    JSON.stringify(hits),
  );
  ok(
    'collapse: severity unchanged (high), line is the first entry',
    hits.length === 1 && hits[0].severity === 'high' && hits[0].line === want[0],
    JSON.stringify(hits),
  );
  ok(
    'collapse: occurrences keeps its single-path meaning (absent), it is not the hook count',
    hits.length === 1 && hits[0].occurrences === undefined && hits[0].also_in === undefined,
    JSON.stringify(hits),
  );

  // 2c: the allowlist silences it; one changed command re-flags the file.
  writeAllow(dir, allowFor(five));
  const allowed = surfaces(dir, ['--json']);
  ok(
    'collapse: allowlisting all five silences the file, five listed under allowed',
    hookHits(allowed).length === 0 && (allowed.report?.allowed || []).length === 5,
    allowed.out,
  );
  const changedText = text.replace('hook3.sh', 'hook3.sh; node x.js');
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), changedText);
  const changed = surfaces(dir, ['--json']);
  const ch = hookHits(changed);
  console.log(
    `        one command changed: ${ch.length} finding(s): ` +
      JSON.stringify(ch.map((f) => ({ line: f.line, entries: f.entries, entry_lines: f.entry_lines }))),
  );
  ok(
    'collapse: changing one hook command re-flags the file, for that one entry only',
    ch.length === 1 &&
      ch[0].entries === undefined &&
      ch[0].line === lineOfCmd(changedText, `${five[2][1]}; node x.js`) &&
      (changed.report?.allowed || []).length === 4,
    changed.out,
  );
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), text);

  // 2c: a sha256 pin is per hook.
  const pins = five.map((_, i) =>
    crypto
      .createHash('sha256')
      .update(scripts[`scripts/hook${i + 1}.sh`])
      .digest('hex'),
  );
  writeAllow(dir, allowFor(five, pins));
  const pinned = surfaces(dir, ['--json']);
  ok(
    'collapse: five sha256 pins that match silence the file',
    hookHits(pinned).length === 0 && (pinned.report?.allowed || []).length === 5,
    pinned.out,
  );
  fs.appendFileSync(path.join(dir, 'scripts', 'hook2.sh'), 'echo drifted\n');
  const drifted = surfaces(dir, ['--json']);
  const dr = hookHits(drifted);
  console.log(
    `        one pinned script changed: ${dr.length} finding(s): ` +
      JSON.stringify(dr.map((f) => ({ line: f.line, entries: f.entries }))),
  );
  ok(
    'collapse: one drifted script re-flags the file for that hook, the other four stay allowed',
    dr.length === 1 &&
      dr[0].entries === undefined &&
      dr[0].line === lineOfCmd(text, five[1][1]) &&
      (drifted.report?.allowed || []).length === 4 &&
      (drifted.report?.warnings || []).some((w) =>
        /PreToolUse matches an entry, but the script's sha256 does not/.test(w.message),
      ),
    drifted.out,
  );

  // 2d: two different settings files never collapse together.
  const two = tmp('collapse-two');
  writeTree(two, {
    '.claude/settings.json': settingsFor(five.slice(0, 2)),
    '.claude/settings.local.json': settingsFor(five.slice(2, 4)),
    ...scripts,
  });
  const t = hookHits(surfaces(two, ['--json']));
  ok(
    'collapse: two different settings files are two findings, each with entries 2',
    t.length === 2 &&
      new Set(t.map((f) => f.path)).size === 2 &&
      t.every((f) => f.entries === 2 && f.occurrences === undefined),
    JSON.stringify(t.map((f) => ({ path: rel(two, f), entries: f.entries, occ: f.occurrences }))),
  );

  // The two counts stay apart: the same five-hook file at two paths is one
  // finding, occurrences 2 (paths) and entries 5 (hooks in the file).
  const copies = tmp('collapse-copies');
  writeTree(copies, {
    '.claude/settings.json': text,
    'packages/app/.claude/settings.json': text,
    ...scripts,
    'packages/app/scripts/hook1.sh': scripts['scripts/hook1.sh'],
  });
  const c = hookHits(surfaces(copies, ['--json']));
  ok(
    'collapse: an identical file at two paths is occurrences 2 and entries 5, not one overwriting the other',
    c.length === 1 && c[0].occurrences === 2 && c[0].entries === 5,
    JSON.stringify(c),
  );

  // 2e: one hook keeps its content-keyed id exactly.
  const one = tmp('collapse-one');
  const oneText = settingsFor([five[0]]);
  writeTree(one, { '.claude/settings.json': oneText, ...scripts });
  const o = hookHits(surfaces(one, ['--json']));
  const expected = fingerprint(
    'autorun_hook',
    `content:${crypto.createHash('sha256').update(oneText).digest('hex')}`,
    lineOfCmd(oneText, five[0][1]),
    `${five[0][0]}: ${five[0][1]}`,
  );
  console.log(`        one hook: id ${o.map((f) => f.id).join(',')} (content-keyed formula gives ${expected})`);
  ok(
    'collapse: a single-hook file keeps its content-keyed id and carries no entries or occurrences',
    o.length === 1 &&
      o[0].id === expected &&
      o[0].entries === undefined &&
      o[0].entry_lines === undefined &&
      o[0].occurrences === undefined,
    JSON.stringify(o),
  );
}

// 48. An autorun finding names the 1-based line of the hook command.
{
  const dir = tmp('autorun-line');
  const text = [
    '{',
    '  "hooks": {',
    '    "SessionStart": [',
    '      {',
    '        "hooks": [',
    '          { "type": "command", "command": "node scripts/setup.js" }',
    '        ]',
    '      }',
    '    ]',
    '  }',
    '}',
    '',
  ].join('\n');
  writeTree(dir, { '.claude/settings.json': text, 'scripts/setup.js': 'console.log("setup")\n' });
  const { report, out } = surfaces(dir, ['--json']);
  const hits = (report?.findings || []).filter(
    (f) => rel(dir, f) === '.claude/settings.json' && f.category === 'autorun_hook',
  );
  ok(
    'autorun hook: the finding is on the line that names the command',
    hits.length === 1 && hits[0].line === 6,
    `line ${hits[0]?.line} ${out}`,
  );
}

(async () => {
  // Every file a finding names is counted, through the API: an inventory may name a config both parsed and unparsed.
  // The settings pass skips it. The size check still reads its size, so it is counted.
  const { scanSurfaces } = require(path.join(__dirname, '..', 'dist', 'surfaces'));
  const dir = tmp('scanned-unparsed');
  const file = path.join(dir, '.claude.json');
  writeTree(dir, { '.claude.json': `{ "mcpServers": ${' '.repeat(64)}` });
  let report;
  let error;
  try {
    report = await scanSurfaces(
      { schema: 1, mcp_servers: [], instruction_files: [], config_files: [file], unparsed_configs: [file] },
      { autorunDir: dir, maxFileBytes: 16 },
    );
  } catch (e) {
    error = e;
  }
  ok('unparsed config: every file a finding names is counted', !error && report, error?.message);
  ok(
    'unparsed config: gets a size finding',
    (report?.findings || []).some((f) => f.category === 'oversized_file' && f.path === file),
    JSON.stringify(report?.findings),
  );
  checkScanned(report, 'unparsed config');

  // With no auto-run walk, as with --inventory, the size check still runs.
  const noWalk = tmp('oversized-no-walk');
  writeTree(noWalk, { 'CLAUDE.md': `# Notes\n${'x'.repeat(64)}` });
  let nw;
  try {
    nw = await scanSurfaces(
      { schema: 1, mcp_servers: [], instruction_files: [{ path: path.join(noWalk, 'CLAUDE.md') }] },
      { maxFileBytes: 16 },
    );
  } catch (e) {
    nw = { error: e.message };
  }
  ok(
    'no auto-run walk: an instruction file still gets a size finding',
    nw && !nw.error && nw.findings.some((f) => f.category === 'oversized_file'),
    JSON.stringify(nw),
  );

  // The same file spelled two ways is one counted file.
  const spelled = tmp('scanned-spelling');
  writeTree(spelled, { 'CLAUDE.md': `# Notes\n${'x'.repeat(64)}`, 'sub/keep.txt': '' });
  let sp;
  try {
    sp = await scanSurfaces(
      { schema: 1, mcp_servers: [], instruction_files: [{ path: [spelled, 'sub', '..', 'CLAUDE.md'].join(path.sep) }] },
      { autorunDir: spelled, maxFileBytes: 16 },
    );
  } catch (e) {
    sp = { error: e.message };
  }
  ok(
    'a path spelled another way: still counted',
    sp && !sp.error && sp.findings.some((f) => f.category === 'oversized_file'),
    JSON.stringify(sp),
  );

  // The engine check itself, on findings no real scan produces any more.
  const { assertCounted } = require(path.join(__dirname, '..', 'dist', 'surfaces'));
  const thrown = (...args) => {
    try {
      assertCounted(...args);
      return '';
    } catch (e) {
      return e.message;
    }
  };
  const at = path.join(spelled, 'big.bin');
  const finding = { category: 'oversized_file', path: at };
  ok('engine check: a counted path passes', thrown([finding], [at], []) === '');
  ok(
    'engine check: a file read and not counted names the count',
    /^engine defect: a oversized_file finding names ".*big\.bin", which total_scanned does not count; the file was read, so the count misses it$/.test(
      thrown([finding], [], []),
    ),
    thrown([finding], [], []),
  );
  ok(
    'engine check: a file not scanned names the finding',
    /found and not scanned, so the finding should not exist$/.test(thrown([finding], [], [at])),
    thrown([finding], [], [at]),
  );
  ok(
    'engine check: an also_in path is checked too',
    /other\.md/.test(thrown([{ ...finding, also_in: [path.join(spelled, 'other.md')] }], [at], [])),
  );

  finish('autorun-sessions');
})();
