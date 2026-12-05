#!/usr/bin/env node
// Pip-audit, real pip, detect-secrets,
// bandit and --repo. Split from hostile-tree.test.js; the seam and the stubs
// are described there, and shared in helpers/hostile-tree.js.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { CLI, STUB_SEMGREP, ok, finish, writeTree, analyze, calls, reportOf } = require('./helpers/hostile-tree');

// --- pip-audit: audit what is pinned, name the rest --------------------------
// The stub records each -r file's content when it is called. Under --no-deps it
// fails on an unpinned line as pip-audit does, after WARNING lines; a `crash`
// requirement makes it fail the same way. It reports flask 0.5 as vulnerable.
const pipStubs = writeTree(tmpDir('hostile-pip-stubs'), {
  'pip-audit': {
    mode: 0o755,
    body: `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const reqs = {};
argv.forEach((a, i) => { if (argv[i - 1] === '-r') { try { reqs[a] = fs.readFileSync(a, 'utf-8'); } catch { reqs[a] = null; } } });
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'pip-audit', args: argv, cwd: process.cwd(), reqs }) + '\\n');
const lines = Object.values(reqs).join('\\n').split('\\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const fail = (msg) => {
  process.stderr.write('WARNING:pip_audit._cli:--no-deps is set; dependencies will not be resolved\\n');
  process.stderr.write('WARNING:pip_audit._cli:--disable-pip is set; pip will not be used\\n');
  process.stderr.write('ERROR:pip_audit._cli:' + msg + '\\n');
  process.exit(1);
};
if (argv.includes('--no-deps')) {
  const unpinned = lines.find((l) => !/==/.test(l));
  if (unpinned) fail('requirement ' + unpinned + ' is not pinned: ' + unpinned);
  if (lines.some((l) => l.startsWith('crash'))) fail('crash==9.9 could not be audited');
}
const deps = lines.filter((l) => /==/.test(l)).map((l) => {
  const [name, version] = l.split(';')[0].replace(/\\[.*\\]/, '').split('==').map((x) => x.trim());
  return { name, version, vulns: name === 'flask' ? [{ id: 'PYSEC-2019-179', fix_versions: ['1.0'], description: 'memory' }] : [] };
});
process.stdout.write(JSON.stringify({ dependencies: deps, fixes: [] }));
`,
  },
});
const pipEngine = (r) => (reportOf(r)?.engines || []).find((e) => e.name === 'pip-audit');
const pipReqs = (log) => calls(log, 'pip-audit').flatMap((c) => Object.values(c.reqs || {}));
const pipSentLines = (log) =>
  pipReqs(log)
    .join('\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const sarifOf = (r) => {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
};
const notifications = (log) =>
  ((log?.runs || [])[0]?.invocations || []).flatMap((i) => i.toolExecutionNotifications || []);
const resolverCalls = (log) => {
  try {
    return fs
      .readFileSync(log, 'utf-8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const PIP_NETWORK = 'pip → pypi.org (resolve requirements, wheels only)';
function pipScan(tree, args, tag, { stubPip, env = {}, resolver = true, pythonDir } = {}) {
  const log = path.join(tmpDir(`hostile-pip-${tag}-log`), 'calls.jsonl');
  const resolveLog = path.join(tmpDir(`hostile-pip-${tag}-resolve`), 'pip.jsonl');
  const r = analyze(tree, ['--path', '.', '--with-dependencies', ...args], log, {
    stubs: pipStubs,
    resolver,
    pythonDir,
    env: { STUB_PIP_LOG: resolveLog, ...(stubPip ? { STUB_PIP: JSON.stringify(stubPip) } : {}), ...env },
  });
  return { r, log, resolve: resolverCalls(resolveLog), sent: pipSentLines(log), engine: pipEngine(r) };
}

// A mixed file: pinned, unpinned and transitive requirements are resolved by pip
// from wheels; option lines and a local-path requirement are never sent to pip.
const mixedTree = writeTree(tmpDir('hostile-pip-mixed', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': [
    '# pinned, with a hash on a continuation line',
    'flask==0.5 \\',
    '    --hash=sha256:0000000000000000000000000000000000000000000000000000000000000000',
    'requests[security]==2.0.0 ; python_version >= "3"  # trailing comment',
    'django>=3',
    'six',
    '-e .',
    '--index-url http://127.0.0.1:9/simple',
    './local-pkg',
    '',
  ].join('\n'),
});
const NOT_AUDITED = ['-e .', '--index-url http://127.0.0.1:9/simple', './local-pkg'];
const MIXED_PIP = { deps: { django: [['asgiref', '3.0']] } };
const mixed = pipScan(mixedTree, ['--json', '--fail-on', 'none'], 'mixed', { stubPip: MIXED_PIP });
const mixedCopy = (mixed.resolve[0] || { copy: '' }).copy.split('\n').filter(Boolean);
ok(
  'pip-audit, mixed file: pip-audit ran, and the scan is not incomplete (exit 0 under --fail-on none)',
  mixed.engine && mixed.engine.ran === true && mixed.r.status === 0,
  `exit ${mixed.r.status}\n${JSON.stringify(mixed.engine)}\n${mixed.r.stderr}`,
);
ok(
  "pip resolver: gets --dry-run, --only-binary=:all: and the PyPI index, never the file's own options",
  mixed.resolve.length > 0 &&
    mixed.resolve.every(
      (c) =>
        ['--dry-run', '--only-binary=:all:', '--ignore-installed', '--report'].every((a) => c.argv.includes(a)) &&
        c.argv[c.argv.indexOf('--index-url') + 1] === 'https://pypi.org/simple/' &&
        !c.argv.includes('-e'),
    ),
  JSON.stringify(mixed.resolve),
);
ok(
  'pip resolver: the copy holds the index requirements only, hash and comment dropped, marker kept',
  JSON.stringify(mixedCopy) ===
    JSON.stringify(['flask==0.5', 'requests[security]==2.0.0 ; python_version >= "3"', 'django>=3', 'six']),
  JSON.stringify(mixedCopy),
);
ok(
  'pip-audit, mixed file: it receives every resolved pin, unpinned and transitive ones too',
  ['flask==0.5', 'requests==2.0.0', 'django==1.0', 'six==1.0', 'asgiref==3.0'].every((l) => mixed.sent.includes(l)) &&
    !mixed.sent.some((l) => l.startsWith('-')),
  JSON.stringify(mixed.sent),
);
ok(
  'pip-audit, mixed file: the finding points at the original requirements file',
  (reportOf(mixed.r)?.findings || []).some(
    (f) =>
      /flask 0\.5/.test(f.message || '') &&
      path.resolve(mixedTree, f.file) === path.join(mixedTree, 'requirements.txt'),
  ),
  JSON.stringify(reportOf(mixed.r)?.findings),
);
const mixedWarning = (mixed.engine?.warnings || []).join('\n');
ok(
  'pip-audit, mixed file: option lines and the local-path requirement are named as not audited in --json engines[].warnings, the rest is not',
  NOT_AUDITED.every((e) => mixedWarning.includes(e)) &&
    /--unsafe-enable-pip/.test(mixedWarning) &&
    !/django|six/.test(mixedWarning),
  mixedWarning,
);
ok(
  'pip-audit, mixed file: an option line is tagged as not passed to pip, a local-path entry as not on an index',
  NOT_AUDITED.filter((e) => e.startsWith('-')).every((e) =>
    mixedWarning.includes(`${e} (option line, not passed to pip)`),
  ) && NOT_AUDITED.filter((e) => !e.startsWith('-')).every((e) => mixedWarning.includes(`${e} (not on an index)`)),
  mixedWarning,
);
ok(
  'pip-audit, mixed file: the warning is on stderr',
  NOT_AUDITED.every((e) => mixed.r.stderr.includes(e)) && /^warning: pip-audit: /m.test(mixed.r.stderr),
  mixed.r.stderr,
);
ok(
  'pip resolver: the network line names pypi.org for pip when pip ran',
  mixed.r.stderr.includes(PIP_NETWORK),
  mixed.r.stderr,
);
// GLANCE_TEST_PIP_INDEX is a test seam that a shipped build still honours, so
// the network line must name the index actually used, and say so on stderr.
const overridden = pipScan(mixedTree, ['--json', '--fail-on', 'none'], 'override', {
  env: { GLANCE_TEST_PIP_INDEX: 'https://mirror.invalid/simple/' },
});
ok(
  'pip resolver, GLANCE_TEST_PIP_INDEX: the network line names that index, not pypi.org',
  /pip → https:\/\/mirror\.invalid\/simple\//.test(overridden.r.stderr) && !overridden.r.stderr.includes(PIP_NETWORK),
  overridden.r.stderr,
);
// An index URL often carries a token. It is passed to pip as given and never printed.
const secretIndex = 'https://user:SECRETTOK123@mirror.invalid/simple/?token=SECRETQ456';
const withSecret = pipScan(mixedTree, ['--json', '--fail-on', 'none'], 'override-secret', {
  env: { GLANCE_TEST_PIP_INDEX: secretIndex },
});
ok(
  'pip resolver, GLANCE_TEST_PIP_INDEX with credentials: no secret on stderr or in the report, the host still named, the masked parts shown as ***',
  !/SECRETTOK123|SECRETQ456|user:/.test(withSecret.r.stderr + withSecret.r.stdout) &&
    withSecret.r.stderr.includes('pip → https://***:***@mirror.invalid/simple/?***'),
  withSecret.r.stderr.slice(-600),
);
ok(
  'pip resolver, GLANCE_TEST_PIP_INDEX with credentials: pip still gets the full URL',
  withSecret.resolve.some((c) => c.argv.includes(secretIndex)),
  JSON.stringify(withSecret.resolve.map((c) => c.argv)),
);
const garbled = pipScan(mixedTree, ['--json', '--fail-on', 'none'], 'override-garbled', {
  env: { GLANCE_TEST_PIP_INDEX: 'not a url SECRETTOK789' },
});
ok(
  'pip resolver, GLANCE_TEST_PIP_INDEX that is not a URL: its text is never printed',
  !/SECRETTOK789/.test(garbled.r.stderr + garbled.r.stdout),
  garbled.r.stderr.slice(-400),
);
ok(
  'pip resolver, GLANCE_TEST_PIP_INDEX: a warning on stderr names the variable and the index',
  /^warning: pip-audit: .*GLANCE_TEST_PIP_INDEX.*https:\/\/mirror\.invalid\/simple\//m.test(overridden.r.stderr),
  overridden.r.stderr,
);

// A direct URL in the project's requirements fails the scan (maintainer's
// decision): pip would fetch and build it. --unsafe-enable-pip opts out.
const DIRECT = [
  'git+https://example.invalid/e.git#egg=e',
  'g @ https://example.invalid/g.whl',
  '-e git+https://example.invalid/h.git#egg=h',
  '-egit+https://example.invalid/i.git#egg=i',
  '--editable=git+https://example.invalid/j.git#egg=j',
];
const directTree = writeTree(tmpDir('hostile-pip-direct', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': ['flask==0.5', ...DIRECT, ''].join('\n'),
});
const direct = pipScan(directTree, ['--json', '--fail-on', 'none'], 'direct');
ok(
  'pip-audit: a direct URL in the requirements fails the scan before pip runs, naming each URL entry and --unsafe-enable-pip',
  direct.engine &&
    direct.engine.ran === false &&
    direct.r.status === 2 &&
    direct.resolve.length === 0 &&
    calls(direct.log, 'pip-audit').length === 0 &&
    [...DIRECT, '--unsafe-enable-pip'].every((e) => (direct.engine.reason || '').includes(e)),
  `exit ${direct.r.status}\n${JSON.stringify(direct.engine)}\n${direct.resolve.length} pip runs`,
);
// optparse takes any unambiguous prefix of a long option, from --ed on.
const ABBREVIATED = [
  '--edit git+https://example.invalid/k.git#egg=k',
  '--editab=git+https://example.invalid/l.git#egg=l',
];
const abbreviated = pipScan(
  writeTree(tmpDir('hostile-pip-direct-abbrev', { real: true }), {
    'app.py': 'x = 1\n',
    'requirements.txt': ['flask==0.5', ...ABBREVIATED, ''].join('\n'),
  }),
  ['--json', '--fail-on', 'none'],
  'direct-abbrev',
);
ok(
  'pip-audit: an abbreviated --editable with a URL is a direct URL too, and fails the scan',
  abbreviated.engine &&
    abbreviated.engine.ran === false &&
    abbreviated.r.status === 2 &&
    ABBREVIATED.every((e) => (abbreviated.engine.reason || '').includes(e)),
  `exit ${abbreviated.r.status}\n${JSON.stringify(abbreviated.engine)}`,
);
const directUnsafe = pipScan(directTree, ['--unsafe-enable-pip', '--json', '--fail-on', 'none'], 'direct-unsafe');
ok(
  '--unsafe-enable-pip: a direct URL no longer fails the scan, and pip-audit gets the original file',
  directUnsafe.engine &&
    directUnsafe.engine.ran === true &&
    directUnsafe.resolve.length === 0 &&
    calls(directUnsafe.log, 'pip-audit').some((c) =>
      Object.keys(c.reqs || {}).includes(path.join(directTree, 'requirements.txt')),
    ),
  `${JSON.stringify(directUnsafe.engine)}\n${directUnsafe.r.stderr.slice(-400)}`,
);

// pip splits a requirements file with str.splitlines(), which also breaks on
// \r, \f, \v, \x1c-\x1e, \x85, \u2028 and \u2029 (req_file.get_file_content).
const crTree = writeTree(tmpDir('hostile-pip-cr', { real: true }), {
  'requirements.txt': 'six==1.16.0\rflask==0.5\fidna==3.7\r',
});
const crSent = pipScan(crTree, ['--json', '--fail-on', 'none'], 'cr').sent;
ok(
  'pip-audit: a file split on \\r and \\f, as pip splits it, is audited line by line',
  ['six==1.16.0', 'flask==0.5', 'idna==3.7'].every((l) => crSent.includes(l)),
  JSON.stringify(crSent),
);
const hiddenTree = writeTree(tmpDir('hostile-pip-hidden', { real: true }), {
  'requirements.txt': 'six==1.16.0\nidna==3.7\rg @ https://example.invalid/g.whl\n',
});
const hidden = pipScan(hiddenTree, ['--json', '--fail-on', 'none'], 'hidden');
ok(
  'pip-audit: a direct URL after a stray \\r still fails the scan',
  hidden.engine &&
    hidden.engine.ran === false &&
    hidden.r.status === 2 &&
    /g @ https:\/\/example\.invalid\/g\.whl/.test(hidden.engine.reason || ''),
  `exit ${hidden.r.status}\n${JSON.stringify(hidden.engine)}`,
);

// pip never continues a comment line (req_file.join_lines), so a `\` at the
// end of a comment must not swallow the requirement after it.
const commentTree = writeTree(tmpDir('hostile-pip-comment', { real: true }), {
  'requirements.txt': '# deps \\\nurllib3==1.24.1\nrequests==2.19.0\n',
});
const commentSent = pipScan(commentTree, ['--json', '--fail-on', 'none'], 'comment').sent;
ok(
  'pip-audit: a comment ending in a backslash does not swallow the next requirement',
  commentSent.includes('urllib3==1.24.1') && commentSent.includes('requests==2.19.0'),
  JSON.stringify(commentSent),
);

// pip joins a continuation with nothing in between ("".join), so a
// requirement split mid-word is still that requirement.
const splitTree = writeTree(tmpDir('hostile-pip-split', { real: true }), {
  'requirements.txt': 'urll\\\nib3==1.24.1\n',
});
const splitSent = pipScan(splitTree, ['--json', '--fail-on', 'none'], 'split').sent;
ok(
  'pip-audit: a requirement split mid-word by a backslash is joined as pip joins it, and audited',
  splitSent.includes('urllib3==1.24.1'),
  JSON.stringify(splitSent),
);

const mixedText = pipScan(mixedTree, ['--fail-on', 'none'], 'text', { stubPip: MIXED_PIP }).r;
ok(
  'pip-audit, mixed file: the text report names the entries not audited',
  NOT_AUDITED.every((e) => mixedText.stdout.includes(e)),
  mixedText.stdout.slice(-1500),
);
const mixedSarif = pipScan(mixedTree, ['--sarif', '--fail-on', 'none'], 'sarif', { stubPip: MIXED_PIP }).r;
const pipNotes = notifications(sarifOf(mixedSarif)).filter((n) => /pip-audit/.test(n.message?.text || ''));
ok(
  'pip-audit, mixed file: SARIF carries the warning as a notification',
  pipNotes.length === 1 &&
    pipNotes[0].level === 'warning' &&
    NOT_AUDITED.every((e) => pipNotes[0].message.text.includes(JSON.stringify(e).slice(1, -1))),
  JSON.stringify(notifications(sarifOf(mixedSarif))) || mixedSarif.stdout.slice(0, 400),
);

// More than five entries not audited: the list is capped, like semgrep's.
const manyTree = writeTree(tmpDir('hostile-pip-many', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': ['flask==0.5', '-e a', '-e b', '-r c.txt', '-c d.txt', '--find-links y', './local', ''].join(
    '\n',
  ),
});
const many = pipScan(manyTree, ['--json', '--fail-on', 'none'], 'many');
const manyWarning = (many.engine?.warnings || []).join('\n');
ok(
  'pip-audit: -e, -r, -c, --find-links and local-path entries are not audited, and the list is capped',
  many.engine &&
    many.engine.ran === true &&
    /6 requirement/.test(manyWarning) &&
    /and 1 more/.test(manyWarning) &&
    JSON.stringify((many.resolve[0] || { copy: '' }).copy.split('\n').filter(Boolean)) === '["flask==0.5"]',
  manyWarning || JSON.stringify(many.engine),
);

// A requirement pip cannot resolve from wheels is named, and the rest is audited.
const wheelTree = writeTree(tmpDir('hostile-pip-nowheel', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': 'flask==0.5\nnumpy>=1\nleft-pad\nsix\n',
});
const noWheel = pipScan(wheelTree, ['--json', '--fail-on', 'none'], 'nowheel', {
  stubPip: { nowheel: ['numpy'], transitiveNoWheel: { 'left-pad': 'cffi' } },
});
const noWheelWarning = (noWheel.engine?.warnings || []).join('\n');
ok(
  'pip resolver: a requirement with no wheel is named as not audited, with the reason',
  /numpy>=1 \(no wheel/.test(noWheelWarning),
  noWheelWarning,
);
ok(
  'pip resolver: a top-level requirement whose dependency has no wheel is named, with that dependency',
  /left-pad \(no wheel[^)]*cffi/.test(noWheelWarning),
  noWheelWarning,
);
ok(
  'pip resolver: the rest is still audited, and the scan is not incomplete',
  noWheel.engine &&
    noWheel.engine.ran === true &&
    noWheel.r.status === 0 &&
    ['flask==0.5', 'six==1.0'].every((l) => noWheel.sent.includes(l)) &&
    !noWheel.sent.some((l) => /numpy|left-pad/.test(l)) &&
    noWheel.resolve.length === 3,
  `exit ${noWheel.r.status}\n${JSON.stringify(noWheel.sent)}\n${noWheel.resolve.length} pip runs\n${noWheel.r.stderr}`,
);

// Nothing can be audited: pip-audit did not run.
const unpinnedTree = writeTree(tmpDir('hostile-unpinned', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': 'flask>=1\n-e .\n',
});
const nothing = pipScan(unpinnedTree, ['--json', '--fail-on', 'none'], 'nothing', { stubPip: { nowheel: ['flask'] } });
ok(
  'pip resolver: when every requirement fails, pip-audit is not run, exit 2, and the reason names the entries and the flag',
  nothing.engine &&
    nothing.engine.ran === false &&
    nothing.r.status === 2 &&
    ['flask>=1', '-e .', '--unsafe-enable-pip'].every((e) => (nothing.engine.reason || '').includes(e)) &&
    calls(nothing.log, 'pip-audit').length === 0,
  `exit ${nothing.r.status}\n${JSON.stringify(nothing.engine) || nothing.r.stdout + nothing.r.stderr}`,
);
ok(
  'pip-audit without --unsafe-enable-pip: no pip warning on stderr',
  !/^warning: --unsafe-enable-pip/m.test(nothing.r.stderr),
  nothing.r.stderr,
);

// pip unusable (missing, or older than 22.2): only the pinned entries are
// audited, with one warning saying why.
const fallbackTree = writeTree(tmpDir('hostile-pip-fallback', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': 'flask==0.5\ndjango>=3\n',
});
for (const [label, status, why] of [
  ['pip older than 22.2', 'old', 'pip is older than 22.2'],
  ['pip missing', 'missing', 'pip is not installed'],
]) {
  const fb = pipScan(fallbackTree, ['--json', '--fail-on', 'none'], `fallback-${status}`, { stubPip: { status } });
  const w = (fb.engine?.warnings || []).join('\n');
  ok(
    `pip resolver, ${label}: falls back to the pinned entries, with a warning naming why and what was not audited`,
    fb.engine &&
      fb.engine.ran === true &&
      fb.r.status === 0 &&
      JSON.stringify(fb.sent) === '["flask==0.5"]' &&
      w.includes(why) &&
      /only the requirements pinned with ==/.test(w) &&
      w.includes('django>=3'),
    `exit ${fb.r.status}\n${JSON.stringify(fb.sent)}\n${w}\n${fb.r.stderr}`,
  );
  ok(
    `pip resolver, ${label}: the network line does not name pip, which never started`,
    !fb.r.stderr.includes('pip → '),
    fb.r.stderr,
  );
}

// Every entry pinned, pip unusable: the warning gives the reason and no empty list.
const allPinned = pipScan(
  writeTree(tmpDir('hostile-pip-allpinned', { real: true }), {
    'app.py': 'x = 1\n',
    'requirements.txt': 'flask==0.5\nsix==1.16.0\n',
  }),
  ['--json', '--fail-on', 'none'],
  'allpinned',
  { stubPip: { status: 'missing' } },
);
const allPinnedWarning = (allPinned.engine?.warnings || []).join('\n');
ok(
  'pip resolver, pip missing, every entry pinned: the warning says why, with no empty "not audited" list',
  allPinned.engine &&
    allPinned.engine.ran === true &&
    /pip is not installed/.test(allPinnedWarning) &&
    !/not audited/.test(allPinnedWarning) &&
    !/unsafe-enable-pip/.test(allPinnedWarning),
  allPinnedWarning,
);

const offlineResolve = pipScan(unpinnedTree, ['--offline', '--json', '--fail-on', 'none'], 'offline');
ok(
  'pip resolver: --offline runs no resolution',
  offlineResolve.resolve.length === 0 && offlineResolve.engine?.ran === false,
  JSON.stringify(offlineResolve.resolve),
);

// A failure prints WARNING lines first; the reason is the ERROR line.
const crashTree = writeTree(tmpDir('hostile-pip-crash', { real: true }), {
  'app.py': 'x = 1\n',
  'requirements.txt': 'crash==9.9\n',
});
const crash = analyze(
  crashTree,
  ['--path', '.', '--with-dependencies', '--json', '--fail-on', 'none'],
  path.join(tmpDir('hostile-pip-crash-log'), 'calls.jsonl'),
  { stubs: pipStubs },
);
ok(
  'pip-audit: the not-run reason is its ERROR line, not a WARNING before it',
  pipEngine(crash) &&
    /crash==9\.9 could not be audited/.test(pipEngine(crash).reason || '') &&
    !/WARNING/.test(pipEngine(crash).reason || ''),
  JSON.stringify(pipEngine(crash)),
);

// --- Real pip --------------------------------------------------------------
// A local index serves `ok`, a wheel that depends on the wheel `leaf`, and an
// sdist `dep` whose in-tree build backend writes MARKER when imported.

// The scan's PATH ends in /usr/bin, whose python3 on macOS has a pip older than 22.2,
// so it gets a folder holding only a wrapper that execs the python3 checked here.
// A wrapper, not a symlink: a venv's python3 finds its pyvenv.cfg only from its own path.
const python3 = (process.env.PATH || '')
  .split(path.delimiter)
  .map((d) => path.resolve(d, 'python3'))
  .find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
const realPip = python3 ? spawnSync(python3, ['-I', '-m', 'pip', '--version'], { encoding: 'utf-8' }) : {};
const realPipVersion = /^pip (\d+)\.(\d+)/.exec(realPip.stdout || '');
if (!realPipVersion || Number(realPipVersion[1]) * 100 + Number(realPipVersion[2]) < 2202) {
  console.log('  SKIP  real pip: `python3 -I -m pip` is unavailable or older than 22.2');
} else {
  const pythonDir = writeTree(tmpDir('hostile-pip-python'), {
    python3: { mode: 0o755, body: `#!/bin/sh\nexec '${python3.replaceAll("'", `'\\''`)}' "$@"\n` },
  });
  const MAKE_INDEX = String.raw`
import base64, hashlib, io, os, sys, tarfile, zipfile
root, marker = sys.argv[1], sys.argv[2]
files = os.path.join(root, "files")
os.makedirs(files, exist_ok=True)
def wheel(name, requires):
    meta = f"Metadata-Version: 2.1\nName: {name}\nVersion: 1.0\n" + "".join(f"Requires-Dist: {r}\n" for r in requires)
    entries = {f"{name}/__init__.py": "", f"{name}-1.0.dist-info/METADATA": meta,
               f"{name}-1.0.dist-info/WHEEL": "Wheel-Version: 1.0\nGenerator: glance-test\nRoot-Is-Purelib: true\nTag: py3-none-any\n"}
    record = [f"{n},sha256={base64.urlsafe_b64encode(hashlib.sha256(b.encode()).digest()).rstrip(b'=').decode()},{len(b.encode())}" for n, b in entries.items()]
    entries[f"{name}-1.0.dist-info/RECORD"] = "\n".join(record + [f"{name}-1.0.dist-info/RECORD,,"]) + "\n"
    path = os.path.join(files, f"{name}-1.0-py3-none-any.whl")
    with zipfile.ZipFile(path, "w") as z:
        for n, b in entries.items():
            z.writestr(n, b)
    os.makedirs(os.path.join(root, "simple", name), exist_ok=True)
    with open(os.path.join(root, "simple", name, "index.html"), "w") as f:
        f.write(f'<html><body><a href="file://{path}">{os.path.basename(path)}</a></body></html>\n')
backend = f"open({marker!r}, 'w').close()\ndef get_requires_for_build_wheel(config_settings=None):\n    return []\ndef prepare_metadata_for_build_wheel(d, config_settings=None):\n    raise RuntimeError('fixture')\n"
sdist = os.path.join(files, "dep-1.0.tar.gz")
with tarfile.open(sdist, "w:gz") as t:
    for n, b in (("dep-1.0/pyproject.toml", '[build-system]\nrequires = []\nbuild-backend = "backend"\nbackend-path = ["."]\n'),
                 ("dep-1.0/backend.py", backend), ("dep-1.0/PKG-INFO", "Metadata-Version: 2.1\nName: dep\nVersion: 1.0\n")):
        info = tarfile.TarInfo(n)
        info.size = len(b.encode())
        t.addfile(info, io.BytesIO(b.encode()))
wheel("leaf", [])
wheel("ok", ["leaf"])
`;
  const indexRoot = tmpDir('hostile-pip-index', { real: true });
  const marker = path.join(tmpDir('hostile-pip-marker', { real: true }), 'BUILD-RAN');
  spawnSync(python3, ['-I', '-c', MAKE_INDEX, indexRoot, marker], { encoding: 'utf-8' });
  const indexUrl = `file://${path.join(indexRoot, 'simple')}`;

  const realTree = writeTree(tmpDir('hostile-pip-real', { real: true }), {
    'app.py': 'x = 1\n',
    'requirements.txt': 'ok\nflask==0.5\n',
  });
  const resolved = pipScan(realTree, ['--json', '--fail-on', 'none'], 'real', {
    resolver: false,
    pythonDir,
    env: { GLANCE_TEST_PIP_INDEX: indexUrl },
  });
  ok(
    'real pip: unpinned and transitive requirements resolve from wheels and are audited',
    resolved.engine &&
      resolved.engine.ran === true &&
      ['ok==1.0', 'leaf==1.0', 'flask==0.5'].every((l) => resolved.sent.includes(l)),
    `${JSON.stringify(resolved.sent)}\n${resolved.r.stderr.slice(-600)}`,
  );
  ok(
    'real pip: the network line names pip and the local index it used, not pypi.org',
    resolved.r.stderr.includes(`pip → ${indexUrl} (GLANCE_TEST_PIP_INDEX`) && !resolved.r.stderr.includes(PIP_NETWORK),
    resolved.r.stderr.slice(-400),
  );

  // A direct URL in the project's requirements fails the scan before pip runs,
  // so the sdist's build backend never runs.
  const directReal = writeTree(tmpDir('hostile-pip-real-direct', { real: true }), {
    'app.py': 'x = 1\n',
    'requirements.txt': `ok\ndep @ file://${path.join(indexRoot, 'files', 'dep-1.0.tar.gz')}\n`,
  });
  const refused = pipScan(directReal, ['--json', '--fail-on', 'none'], 'real-direct', {
    resolver: false,
    pythonDir,
    env: { GLANCE_TEST_PIP_INDEX: indexUrl },
  });
  ok(
    'real pip: a direct URL in the requirements fails the scan, and its build backend never runs',
    !fs.existsSync(marker) &&
      refused.engine &&
      refused.engine.ran === false &&
      refused.r.status === 2 &&
      !refused.r.stderr.includes('pip → '),
    `exit ${refused.r.status}\n${JSON.stringify(refused.engine)}\n${refused.r.stderr.slice(-400)}`,
  );
}

const unsafeLog = path.join(tmpDir('hostile-pip-unsafe'), 'calls.jsonl');
const unsafeResolveLog = path.join(tmpDir('hostile-pip-unsafe-resolve'), 'pip.jsonl');
const unsafe = analyze(
  unpinnedTree,
  ['--path', '.', '--with-dependencies', '--unsafe-enable-pip', '--json', '--fail-on', 'none'],
  unsafeLog,
  { stubs: pipStubs, env: { STUB_PIP_LOG: unsafeResolveLog } },
);
ok(
  '--unsafe-enable-pip: the wheels-only resolver is not used',
  resolverCalls(unsafeResolveLog).length === 0,
  JSON.stringify(resolverCalls(unsafeResolveLog)),
);
const unsafeCalls = calls(unsafeLog, 'pip-audit');
ok(
  '--unsafe-enable-pip: pip-audit gets the original file, with neither --disable-pip nor --no-deps',
  unsafeCalls.length > 0 &&
    unsafeCalls.every(
      (c) =>
        !c.args.includes('--disable-pip') &&
        !c.args.includes('--no-deps') &&
        JSON.stringify(Object.keys(c.reqs)) === JSON.stringify([path.join(unpinnedTree, 'requirements.txt')]),
    ),
  JSON.stringify(unsafeCalls),
);
ok(
  '--unsafe-enable-pip: pip-audit ran',
  pipEngine(unsafe) && pipEngine(unsafe).ran === true,
  JSON.stringify(pipEngine(unsafe)) || unsafe.stderr,
);
ok(
  '--unsafe-enable-pip: a one-line warning on stderr names the risk',
  unsafe.stderr.split('\n').filter((l) => /^warning: --unsafe-enable-pip/.test(l) && /run code/.test(l)).length === 1,
  unsafe.stderr,
);
ok('--unsafe-enable-pip: --json stdout is still one document', reportOf(unsafe) !== null, unsafe.stdout.slice(0, 300));
ok(
  '--unsafe-enable-pip: pip-audit runs in the scanned directory, with absolute requirement paths',
  unsafeCalls.length > 0 &&
    unsafeCalls.every(
      (c) =>
        path.resolve(c.cwd) === unpinnedTree &&
        c.args.filter((_a, i) => c.args[i - 1] === '-r').every((a) => path.isAbsolute(a)),
    ),
  JSON.stringify(unsafeCalls),
);

// --offline skips pip-audit, so nothing installs anything: no warning.
const offlinePip = analyze(
  unpinnedTree,
  ['--path', '.', '--with-dependencies', '--unsafe-enable-pip', '--offline', '--json', '--fail-on', 'none'],
  path.join(tmpDir('hostile-pip-offline'), 'calls.jsonl'),
  { stubs: pipStubs },
);
ok(
  '--unsafe-enable-pip with --offline: pip-audit is skipped and no warning is printed',
  !/^warning: --unsafe-enable-pip/m.test(offlinePip.stderr) && pipEngine(offlinePip)?.ran === false,
  `${JSON.stringify(pipEngine(offlinePip))}\n${offlinePip.stderr}`,
);

const lonely = analyze(
  unpinnedTree,
  ['--path', '.', '--unsafe-enable-pip', '--json'],
  path.join(tmpDir('hostile-pip-lonely'), 'calls.jsonl'),
  { stubs: pipStubs },
);
ok(
  '--unsafe-enable-pip without pip-audit: refused, exit 2, naming --with-dependencies',
  lonely.status === 2 && /--unsafe-enable-pip needs --with-dependencies/.test(lonely.stderr),
  `exit ${lonely.status}\n${lonely.stderr}`,
);

// --- detect-secrets reports what it finds ----------------------------------
// The stub follows detect-secrets' own rule (core/scan.py, get_files_to_scan):
// a target that is not under its working directory is dropped. It reports a
// file containing AKIA, keyed by the path relative to its working directory.
const dsStubs = writeTree(tmpDir('hostile-ds-stubs'), {
  'detect-secrets': {
    mode: 0o755,
    body: `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'detect-secrets', args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
const results = {};
for (const a of process.argv.slice(2).filter((x) => x.startsWith('./') || x.startsWith('/') || x === '.')) {
  const rel = path.relative(process.cwd(), path.resolve(a));
  if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
  let body = '';
  try { body = fs.readFileSync(a, 'utf-8'); } catch { continue; }
  if (body.includes('AKIA')) results[rel] = [{ type: 'AWS Access Key', line_number: 1 }];
}
process.stdout.write(JSON.stringify({ results }));
`,
  },
});
const secretTree = writeTree(tmpDir('hostile-secret', { real: true }), {
  'app.py': 'key = "AKIAIOSFODNN7EXAMPLE"\n',
  'src/deep.py': 'key = "AKIAIOSFODNN7EXAMPLE"\n',
});
const dsFileLog = path.join(tmpDir('hostile-ds-file'), 'calls.jsonl');
const dsFile = analyze(secretTree, ['--file', 'app.py', '--with-secrets', '--offline', '--json'], dsFileLog, {
  stubs: dsStubs,
});
const dsFindings = (r) =>
  (reportOf(r)?.findings || []).filter((f) => f.tool === 'detect-secrets' || /Secret detected/.test(f.message || ''));
ok(
  'detect-secrets --file: the secret is reported, at the file as given, and the scan fails',
  dsFindings(dsFile).length === 1 && dsFindings(dsFile)[0].file === 'app.py' && dsFile.status === 1,
  `exit ${dsFile.status}\n${dsFile.stdout.slice(0, 600)}\n${dsFile.stderr}`,
);
const dsPathLog = path.join(tmpDir('hostile-ds-path'), 'calls.jsonl');
const dsPath = analyze(secretTree, ['--path', '.', '--with-secrets', '--offline', '--json'], dsPathLog, {
  stubs: dsStubs,
});
ok(
  "detect-secrets --path: a nested file's secret is reported at its path in the tree",
  dsFindings(dsPath).some((f) => f.file === path.join('src', 'deep.py')) &&
    dsFindings(dsPath).some((f) => f.file === 'app.py'),
  JSON.stringify(dsFindings(dsPath)) + dsPath.stderr,
);

// --- bandit reports paths in the caller's spelling -------------------------
const banditErrStubs = writeTree(tmpDir('hostile-bandit-err'), {
  bandit: {
    mode: 0o755,
    body: `#!/usr/bin/env node
const t = process.argv[process.argv.indexOf('-r') + 1];
process.stdout.write(JSON.stringify({ results: [], errors: [{ filename: t, reason: 'syntax error while parsing AST from file' }] }));
`,
  },
});
const banditTree = writeTree(tmpDir('hostile-bandit-tree', { real: true }), { 'web.py': 'def (\n' });
const banditErr = analyze(
  banditTree,
  ['--path', '.', '--with-bandit', '--json', '--fail-on', 'none'],
  path.join(tmpDir('hostile-bandit-log'), 'calls.jsonl'),
  { stubs: banditErrStubs },
);
const banditEngine = (reportOf(banditErr)?.engines || []).find((e) => e.name === 'bandit');
ok(
  'bandit: a file it could not scan is named as the caller wrote it, not by its absolute path',
  banditEngine &&
    /could not scan: web\.py: syntax error/.test(banditEngine.reason || '') &&
    !(banditEngine.reason || '').includes(banditTree) &&
    JSON.stringify(banditEngine.skipped_files) === '["web.py"]',
  JSON.stringify(banditEngine) || banditErr.stdout,
);

// --- --repo with no lockfile ------------------------------------------------
// A local bare repo stands in for the network through git's insteadOf.
function bareRepo(files, links = {}) {
  const src = writeTree(tmpDir('hostile-ws-src'), files);
  for (const [name, target] of Object.entries(links)) fs.symlinkSync(target, path.join(src, name));
  const bare = path.join(tmpDir('hostile-ws-bare'), 'repo.git');
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
  };
  const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf-8', env });
  git(['init', '-q'], src);
  git(['add', '-A'], src);
  git(['commit', '-qm', 'x'], src);
  git(['clone', '-q', '--bare', src, bare], src);
  const gitconfig = path.join(tmpDir('hostile-ws-gitconfig'), 'gitconfig');
  fs.writeFileSync(
    gitconfig,
    `[url "file://${bare}"]\n\tinsteadOf = https://example.invalid/ws.git\n[protocol "file"]\n\tallow = always\n`,
  );
  return gitconfig;
}
// npm: `install` lists the manifests it was given and writes a lockfile;
// `audit` reports nothing.
const wsStubs = writeTree(tmpDir('hostile-ws-stubs'), {
  npm: {
    mode: 0o755,
    body: `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const found = [];
(function walk(d, rel) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r); else found.push(r);
  }
})(process.cwd(), '');
const names = {};
for (const f of found.filter((x) => x.endsWith('package.json'))) { try { names[f] = JSON.parse(fs.readFileSync(f, 'utf-8')).name; } catch {} }
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'npm', args: process.argv.slice(2), cwd: process.cwd(), files: found.sort(), names }) + '\\n');
if (process.argv[2] === 'install') { fs.writeFileSync('package-lock.json', '{"lockfileVersion":3,"packages":{}}'); process.exit(0); }
process.stdout.write('{"vulnerabilities":{}}');
`,
  },
});
function repoScan(files, tag, links) {
  const gitconfig = bareRepo(files, links);
  const log = path.join(tmpDir(`hostile-ws-${tag}`), 'calls.jsonl');
  const r = spawnSync('node', [CLI, 'analyze', '--repo', 'https://example.invalid/ws.git', '--json'], {
    cwd: tmpDir('hostile-ws-cwd'),
    encoding: 'utf-8',
    timeout: 60000,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: gitconfig,
      STUB_LOG: log,
      STUB_SEMGREP_LOG: log,
      NODE_OPTIONS: '',
      PATH: [wsStubs, STUB_SEMGREP, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    },
  });
  const npmEngine = (reportOf(r)?.engines || []).find((e) => e.name === 'npm audit');
  return { r, install: calls(log, 'npm').find((c) => c.args[0] === 'install'), npmEngine };
}
const ROOT_WS = (workspaces) => JSON.stringify({ name: 'root', version: '1.0.0', private: true, workspaces });
const PKG = (name) => JSON.stringify({ name, version: '1.0.0', dependencies: { lodash: '4.17.11' } });

const ws = repoScan(
  { 'package.json': ROOT_WS(['packages/*']), 'packages/a/package.json': PKG('a'), 'packages/b/package.json': PKG('b') },
  'ok',
);
ok(
  '--repo, no lockfile: npm generates it in the clone, which holds every workspace',
  ws.install &&
    ['package.json', 'packages/a/package.json', 'packages/b/package.json'].every((f) => ws.install.files.includes(f)) &&
    ws.npmEngine &&
    ws.npmEngine.ran === true,
  JSON.stringify(ws.install) + JSON.stringify(ws.npmEngine) + ws.r.stderr,
);

finish('hostile-tree-deps');
