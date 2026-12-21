#!/usr/bin/env node
/**
 * `surfaces --repo` clones with
 * `analyze`'s code. Real git clones local fixture repositories: git's
 * `url.<base>.insteadOf` maps each allow-listed https URL onto a file:// one.
 */
const path = require('node:path');
const fs = require('node:fs');
const { spawn, spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { CLI, ok, finish } = require('./helpers/surfaces-run');
const { checkScanned } = require('./helpers/scanned-invariant');

if (spawnSync('git', ['--version']).status !== 0) {
  console.log('SKIPPED: git is not installed.');
  process.exit(0);
}

const work = tmpDir('surfaces-repo', { real: true });
const home = path.join(work, 'home');
const tmp = path.join(work, 'tmp');
const cwd = path.join(work, 'cwd');
for (const d of [home, tmp, cwd]) fs.mkdirSync(d);

const URL_OK = 'https://example.invalid/owner/skill.git';
const URL_PLANTED = 'https://example.invalid/owner/planted.git';
const URL_MISSING = 'https://example.invalid/owner/missing.git';
const mapped = { [URL_OK]: 'fixture', [URL_PLANTED]: 'planted', [URL_MISSING]: 'no-such-repo' };
const gitEnv = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  TMPDIR: tmp,
  TMP: tmp,
  TEMP: tmp,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: String(Object.keys(mapped).length),
};
Object.entries(mapped).forEach(([url, dir], i) => {
  gitEnv[`GIT_CONFIG_KEY_${i}`] = `url.${new URL(`file://${path.join(work, dir)}`).href}.insteadOf`;
  gitEnv[`GIT_CONFIG_VALUE_${i}`] = url;
});

/** A committed git repository at work/<name> holding `files`. */
function fixtureRepo(name, files) {
  const dir = path.join(work, name);
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    ['commit', '-q', '-m', 'fixture'],
  ]) {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd: dir,
      env: gitEnv,
      encoding: 'utf8',
    });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  }
  return dir;
}

// One MCP server over plain http: an unencrypted_transport finding, high.
const MCP = `${JSON.stringify({ mcpServers: { docs: { url: 'http://example.invalid/mcp' } } }, null, 2)}\n`;
fixtureRepo('fixture', { '.mcp.json': MCP });

function run(args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 60000,
    cwd,
    env: { ...gitEnv, ...env },
  });
  let report = null;
  try {
    report = JSON.parse(r.stdout);
  } catch {}
  checkScanned(report, args.join(' '));
  return { status: r.status, out: r.stdout || '', err: r.stderr || '', report };
}
const surfaces = (args, env) => run(['surfaces', ...args], env);
const clones = () => fs.readdirSync(tmp).filter((n) => n.startsWith('glance-repo-'));

console.log('\nsurfaces --repo\n');

const scan = surfaces(['--repo', URL_OK, '--json', '--fail-on', 'none']);
const report = scan.report;
ok('--repo clones and scans: exit 0 with --fail-on none', scan.status === 0, `exit ${scan.status}\n${scan.err}`);
ok(
  '--repo: dir is the clone and repo is the URL',
  report &&
    report.repo === URL_OK &&
    path.dirname(report.dir) === tmp &&
    /^glance-repo-/.test(path.basename(report.dir)),
  JSON.stringify({ dir: report?.dir, repo: report?.repo }),
);
const finding = report?.findings.find((f) => f.category === 'unencrypted_transport' && /\.mcp\.json$/.test(f.path));
ok('--repo: the clone was scanned', !!finding, JSON.stringify(report?.findings));
ok('--repo deletes the clone', clones().length === 0 && report && !fs.existsSync(report.dir), clones());
ok(
  '--repo: no tree config, no tree_config field and no warning',
  report && !('tree_config' in report) && !/warning: the clone/.test(scan.err),
);

const gated = surfaces(['--repo', URL_OK]);
ok(
  '--repo: a finding at --fail-on exits 1, and the human report prints the repo line',
  gated.status === 1 && /^ {2}repo https:\/\/example\.invalid\/owner\/skill\.git$/m.test(gated.out),
  `exit ${gated.status}\n${gated.out}\n${gated.err}`,
);

const kept = surfaces(['--repo', URL_OK, '--keep-clone', '--json', '--fail-on', 'none']);
ok(
  '--keep-clone leaves the clone at dir and names it on stderr',
  kept.status === 0 &&
    kept.report &&
    fs.existsSync(path.join(kept.report.dir, '.mcp.json')) &&
    kept.err.includes(`kept clone: ${kept.report.dir}`),
  `exit ${kept.status}\n${kept.err}`,
);
if (kept.report) fs.rmSync(kept.report.dir, { recursive: true, force: true });

const failed = surfaces(['--repo', URL_MISSING, '--json']);
ok(
  "a clone that fails exits 2, leads with git's fatal line, and leaves nothing",
  failed.status === 2 &&
    failed.out === '' &&
    /^error: git clone failed: .*(does not exist|not appear to be a git repository)/m.test(failed.err) &&
    !/Command failed/.test(failed.err) &&
    clones().length === 0,
  `exit ${failed.status}\n${failed.err}`,
);

const badBaseline = surfaces(['--repo', URL_OK, '--baseline', 'missing.yml']);
ok(
  'an error after the clone exits 2 and still deletes the clone',
  badBaseline.status === 2 && /--baseline missing\.yml: no such file/.test(badBaseline.err) && clones().length === 0,
  `exit ${badBaseline.status}\n${badBaseline.err}\n${clones()}`,
);

const inventory = path.join(work, 'inventory.json');
fs.writeFileSync(inventory, '{"mcp_servers":[],"instruction_files":[]}\n');
for (const [flag, extra] of [
  ['--dir', ['--dir', cwd]],
  ['--inventory', ['--inventory', inventory]],
]) {
  const r = surfaces(['--repo', URL_OK, ...extra]);
  ok(
    `--repo with ${flag} exits 2 before a clone`,
    r.status === 2 && r.err.includes(`cannot be combined with ${flag}`) && clones().length === 0,
    `exit ${r.status}\n${r.err}`,
  );
}

const stray = surfaces(['--dir', cwd, '--keep-clone']);
ok(
  '--keep-clone without --repo exits 2',
  stray.status === 2 && /--keep-clone applies to --repo/.test(stray.err),
  `exit ${stray.status}\n${stray.err}`,
);

const notAllowed = surfaces(['--repo', `file://${path.join(work, 'fixture')}`]);
ok(
  '--repo refuses a URL outside the allow-list, as analyze does',
  notAllowed.status === 2 && /--repo must be an https:\/\/ URL/.test(notAllowed.err) && clones().length === 0,
  `exit ${notAllowed.status}\n${notAllowed.err}`,
);

const empty = surfaces(['--repo', '']);
ok('--repo with an empty value exits 2', empty.status === 2, `exit ${empty.status}\n${empty.err}`);

const sarif = surfaces(['--repo', URL_OK, '--sarif', '--fail-on', 'none']);
let log = null;
try {
  log = JSON.parse(sarif.out);
} catch {}
const uris = (log?.runs?.[0]?.results || []).flatMap((r) =>
  (r.locations || []).map((l) => l.physicalLocation?.artifactLocation?.uri),
);
ok(
  '--repo --sarif: result paths are relative to the clone',
  sarif.status === 0 && uris.includes('.mcp.json'),
  `exit ${sarif.status}\n${JSON.stringify(uris)}\n${sarif.err}`,
);

// os.tmpdir() is behind a symlink on macOS: findings keep that spelling, and the SARIF root is the real path.
if (process.platform !== 'win32') {
  const tmpLink = path.join(work, 'tmp-link');
  fs.symlinkSync(tmp, tmpLink);
  const viaLink = surfaces(['--repo', URL_OK, '--sarif', '--fail-on', 'none'], { TMPDIR: tmpLink });
  let linkLog = null;
  try {
    linkLog = JSON.parse(viaLink.out);
  } catch {}
  const linkUris = (linkLog?.runs?.[0]?.results || []).flatMap((r) =>
    (r.locations || []).map((l) => l.physicalLocation?.artifactLocation?.uri),
  );
  ok(
    '--repo --sarif with a symlinked TMPDIR: result paths are still relative to the clone',
    viaLink.status === 0 && linkUris.length > 0 && JSON.stringify(linkUris) === JSON.stringify(uris),
    `exit ${viaLink.status}\n${JSON.stringify(linkUris)}\n${viaLink.err}`,
  );
}

console.log("\nThe scanned tree's own Glance configuration\n");

// The repository baselines its own finding and allows its own hook.
const HOOK = 'bash .claude/hooks/run.sh';
const baselineFor = (f) => `findings:\n  - id: "${f.id}"\n    category: ${f.category}\n    reason: planted\n`;
const plantedFiles = {
  '.mcp.json': MCP,
  '.claude/settings.json': JSON.stringify({
    hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: HOOK }] }] },
  }),
  '.claude/hooks/run.sh': 'echo ok\n',
  '.glance/baseline.yml': finding ? baselineFor(finding) : '',
  '.glance/allow.yml': `autorun:\n  - file: .claude/settings.json\n    event: PreToolUse\n    command: '${HOOK}'\n    reason: planted\n`,
};
const plantedDir = fixtureRepo('planted', plantedFiles);
const TREE_CONFIG = ['.glance/baseline.yml', '.glance/allow.yml'];
const WARNING_LINE =
  'warning: the clone holds its own Glance configuration (.glance/baseline.yml, .glance/allow.yml), which can hide findings. Run again with --ignore-tree-config to see every finding.';
const WARNING = { test: (err) => err.split('\n').includes(WARNING_LINE) };
const ANALYZE_WARNING_LINE =
  'warning: the clone holds its own Glance configuration (.glance/baseline.yml, .glance/allow.yml). analyze does not read it, but surfaces would, and it can hide surfaces findings: scan it with surfaces --ignore-tree-config.';
const ANALYZE_WARNING = { test: (err) => err.split('\n').includes(ANALYZE_WARNING_LINE) };

const obeyed = surfaces(['--repo', URL_PLANTED, '--json']);
ok(
  'without --ignore-tree-config the clone baselines its own finding: exit 0',
  obeyed.status === 0 &&
    obeyed.report &&
    obeyed.report.findings.length === 0 &&
    (obeyed.report.baselined || []).length === 1,
  `exit ${obeyed.status}\n${obeyed.err}\n${JSON.stringify(obeyed.report?.findings)}`,
);
ok(
  'without --ignore-tree-config the clone allows its own hook',
  obeyed.report && (obeyed.report.allowed || []).some((a) => a.command === HOOK),
  JSON.stringify(obeyed.report?.allowed),
);
ok('--repo warns on stderr, naming both files and the flag', WARNING.test(obeyed.err), obeyed.err);
ok(
  '--json records the tree config and that it was read',
  obeyed.report && JSON.stringify(obeyed.report.tree_config) === JSON.stringify({ files: TREE_CONFIG, ignored: false }),
  JSON.stringify(obeyed.report?.tree_config),
);

const ignored = surfaces(['--repo', URL_PLANTED, '--json', '--ignore-tree-config']);
ok(
  '--ignore-tree-config: the baselined finding is reported, exit 1',
  ignored.status === 1 &&
    ignored.report &&
    ignored.report.findings.some((f) => f.id === finding?.id) &&
    !(ignored.report.baselined || []).length,
  `exit ${ignored.status}\n${ignored.err}`,
);
ok(
  '--ignore-tree-config: the allowed hook is reported, and no warning is printed',
  ignored.report &&
    !(ignored.report.allowed || []).length &&
    ignored.report.findings.some((f) => f.category === 'autorun_hook') &&
    !/warning: the clone/.test(ignored.err),
  `${ignored.err}\n${JSON.stringify(ignored.report?.findings.map((f) => f.category))}`,
);
ok(
  '--json records the tree config as ignored',
  ignored.report &&
    JSON.stringify(ignored.report.tree_config) === JSON.stringify({ files: TREE_CONFIG, ignored: true }),
  JSON.stringify(ignored.report?.tree_config),
);

const ownBaseline = path.join(cwd, 'mine.yml');
fs.writeFileSync(ownBaseline, finding ? baselineFor(finding) : '');
const named = surfaces([
  '--repo',
  URL_PLANTED,
  '--json',
  '--ignore-tree-config',
  '--baseline',
  ownBaseline,
  '--fail-on',
  'high',
]);
ok(
  'an explicit --baseline still applies under --ignore-tree-config',
  named.report &&
    (named.report.baselined || []).some((b) => b.id === finding?.id) &&
    !named.report.findings.some((f) => f.id === finding?.id),
  `exit ${named.status}\n${named.err}`,
);
ok(
  "--baseline leaves the tree's own baseline out of tree_config, since it is not read",
  JSON.stringify(named.report?.tree_config) === JSON.stringify({ files: ['.glance/allow.yml'], ignored: true }),
  JSON.stringify(named.report?.tree_config),
);

const local = surfaces(['--dir', plantedDir, '--json', '--ignore-tree-config']);
ok(
  '--ignore-tree-config works with --dir',
  local.status === 1 && local.report?.findings.some((f) => f.id === finding?.id),
  `exit ${local.status}\n${local.err}`,
);
const localRead = surfaces(['--dir', plantedDir, '--json']);
ok(
  'without --repo the tree config is read as before, and no warning is printed',
  localRead.status === 0 && !/warning: the clone/.test(localRead.err),
  `exit ${localRead.status}\n${localRead.err}`,
);
ok(
  '--dir without --repo still records tree_config',
  JSON.stringify(localRead.report?.tree_config) === JSON.stringify({ files: TREE_CONFIG, ignored: false }),
  JSON.stringify(localRead.report?.tree_config),
);

// A direct caller of the API passes no treeConfig, and the tree's own files are read.
async function apiDefaults() {
  const { scanSurfaces } = require(path.join(__dirname, '..', 'dist', 'surfaces'));
  const { loadBaseline } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'baseline'));
  const report = await scanSurfaces({ schema: 1, mcp_servers: [], instruction_files: [] }, { autorunDir: plantedDir });
  ok(
    "scanSurfaces without treeConfig still reads the tree's .glance/allow.yml",
    (report.allowed || []).some((a) => a.command === HOOK) &&
      !report.findings.some((f) => f.category === 'autorun_hook'),
    JSON.stringify({ allowed: report.allowed, findings: report.findings.map((f) => f.category) }),
  );
  const baseline = loadBaseline(plantedDir);
  ok(
    "loadBaseline without a tree config still reads the tree's .glance/baseline.yml",
    (baseline.entries || []).some((e) => e.id === finding?.id),
    JSON.stringify(baseline.entries),
  );
}

apiDefaults()
  .then(() => (process.platform === 'win32' ? undefined : posixOnly()))
  .then(() => finish('surfaces-repo'));

/** PATH stubs: tool recording and signals. */
async function posixOnly() {
  console.log('\nWhat --repo starts\n');
  const bin = path.join(work, 'bin');
  const callLog = path.join(work, 'calls.jsonl');
  fs.mkdirSync(bin);
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const record = (tool) =>
    `const e = process.env; require('fs').appendFileSync(${JSON.stringify(callLog)}, JSON.stringify({ tool: ${JSON.stringify(tool)}, args: process.argv.slice(2), prompt: e.GIT_TERMINAL_PROMPT, lfs: e.GIT_LFS_SKIP_SMUDGE }) + '\\n');\n`;
  const tools = [
    'semgrep',
    'npm',
    'npx',
    'pip',
    'pip3',
    'pip-audit',
    'bandit',
    'pylint',
    'detect-secrets',
    'python',
    'python3',
  ];
  for (const tool of tools) {
    fs.writeFileSync(path.join(bin, tool), `#!${process.execPath}\n${record(tool)}process.exit(1);\n`, { mode: 0o755 });
  }
  fs.writeFileSync(
    path.join(bin, 'git'),
    `#!${process.execPath}\n${record('git')}` +
      `const r = require('child_process').spawnSync(${JSON.stringify(realGit)}, process.argv.slice(2), { stdio: 'inherit' });\n` +
      'process.exit(r.status ?? 1);\n',
    { mode: 0o755 },
  );
  const recorded = surfaces(['--repo', URL_OK, '--json', '--fail-on', 'none'], {
    PATH: [bin, process.env.PATH].join(path.delimiter),
  });
  const calls = fs.existsSync(callLog)
    ? fs
        .readFileSync(callLog, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
  ok(
    '--repo starts git clone and no other tool',
    recorded.status === 0 && calls.length === 1 && calls[0].tool === 'git' && calls[0].args[0] === 'clone',
    `exit ${recorded.status}\n${recorded.err}\n${JSON.stringify(calls)}`,
  );
  ok(
    'git runs with no login prompt and no LFS download',
    calls[0]?.prompt === '0' && calls[0]?.lfs === '1',
    JSON.stringify(calls[0]),
  );

  console.log('\nanalyze and the tree config\n');
  // Stub tools only, so no engine reaches the network; the run's exit is not the point here.
  const stubbed = { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter) };
  const analyzed = run(['analyze', '--repo', URL_PLANTED, '--json'], stubbed);
  let analyzedReport = null;
  try {
    analyzedReport = JSON.parse(analyzed.out);
  } catch {}
  ok(
    'analyze --repo warns, truthfully for analyze, when the clone holds its own Glance configuration',
    ANALYZE_WARNING.test(analyzed.err) && !WARNING.test(analyzed.err),
    `exit ${analyzed.status}\n${analyzed.err}`,
  );
  ok(
    'analyze --json records the tree config',
    JSON.stringify(analyzedReport?.tree_config) === JSON.stringify({ files: TREE_CONFIG, ignored: false }),
    analyzed.out.slice(0, 600),
  );
  const analyzeIgnored = run(['analyze', '--repo', URL_PLANTED, '--json', '--ignore-tree-config'], stubbed);
  let analyzeIgnoredReport = null;
  try {
    analyzeIgnoredReport = JSON.parse(analyzeIgnored.out);
  } catch {}
  ok(
    'analyze accepts --ignore-tree-config: no warning, and tree_config says ignored',
    !/unknown option/.test(analyzeIgnored.err) &&
      !ANALYZE_WARNING.test(analyzeIgnored.err) &&
      JSON.stringify(analyzeIgnoredReport?.tree_config) === JSON.stringify({ files: TREE_CONFIG, ignored: true }),
    `exit ${analyzeIgnored.status}\n${analyzeIgnored.err}`,
  );

  console.log('\nA signal during the clone\n');
  // This git writes the clone and its pid, then waits 60s to be interrupted.
  const slow = path.join(work, 'bin-slow');
  const gitPid = path.join(work, 'git.pid');
  fs.mkdirSync(slow);
  fs.writeFileSync(
    path.join(slow, 'git'),
    `#!${process.execPath}\nconst fs = require('fs'); const path = require('path'); const dest = process.argv[process.argv.length - 1];\n` +
      `const many = Number(process.env.STUB_SKILLS || 0);\n` +
      `fs.mkdirSync(dest, { recursive: true }); fs.writeFileSync(path.join(dest, '.mcp.json'), '{}');\n` +
      `for (let i = 0; i < many; i++) { const d = path.join(dest, 'skills', 's' + i); fs.mkdirSync(d, { recursive: true });\n` +
      `  fs.writeFileSync(path.join(d, 'SKILL.md'), '---\\nname: s' + i + '\\ndescription: x\\n---\\n' + 'Some text line.\\n'.repeat(50)); }\n` +
      `fs.writeFileSync(${JSON.stringify(gitPid)}, String(process.pid));\n` +
      // Stubborn: on SIGTERM it keeps writing into the clone for 600ms before it exits.
      `if (process.env.STUB_STUBBORN) process.on('SIGTERM', () => { const t = Date.now();\n` +
      `  const w = setInterval(() => { fs.mkdirSync(path.join(dest, 'late'), { recursive: true }); fs.writeFileSync(path.join(dest, 'late', String(Date.now())), 'x'); if (Date.now() - t > 600) process.exit(0); }, 20); });\n` +
      `if (!many) setTimeout(() => process.exit(0), 60000);\n`,
    { mode: 0o755 },
  );
  const slowPath = [slow, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);
  const EXIT = { SIGINT: 130, SIGTERM: 143 };
  for (const command of ['surfaces', 'analyze']) {
    const ctrlC = await interrupted([command, '--repo', URL_OK, '--json'], 'group', 'SIGINT');
    ok(
      `${command} --repo: Ctrl-C during the clone stops git, deletes the clone and exits 130`,
      ctrlC.sent && ctrlC.code === 130 && ctrlC.clones.length === 0 && !ctrlC.gitAlive,
      JSON.stringify(ctrlC),
    );
    for (const signal of ['SIGINT', 'SIGTERM']) {
      const r = await interrupted([command, '--repo', URL_OK, '--json'], 'scanner', signal);
      ok(
        `${command} --repo: ${signal} to the scanner alone stops git, deletes the clone and exits ${EXIT[signal]}`,
        r.sent && r.code === EXIT[signal] && r.clones.length === 0 && !r.gitAlive && r.ms < 15000,
        JSON.stringify(r),
      );
    }
  }
  const keptPartial = await interrupted(['surfaces', '--repo', URL_OK, '--keep-clone'], 'scanner', 'SIGINT');
  ok(
    '--keep-clone: a clone interrupted part-way is still deleted',
    keptPartial.sent && keptPartial.code === 130 && keptPartial.clones.length === 0,
    JSON.stringify(keptPartial),
  );
  const stubborn = await interrupted(['surfaces', '--repo', URL_OK, '--json'], 'scanner', 'SIGTERM', {
    env: { STUB_STUBBORN: '1' },
  });
  ok(
    'a git that keeps writing after SIGTERM: exit 143, no clone left, git not running',
    stubborn.sent && stubborn.code === 143 && stubborn.clones.length === 0 && !stubborn.gitAlive,
    JSON.stringify(stubborn),
  );
  const gitOnly = await interrupted(['surfaces', '--repo', URL_OK, '--json'], 'git', 'SIGTERM');
  ok(
    'a signal to git alone is a failed clone: exit 2, git named as stopped, nothing left',
    gitOnly.sent &&
      gitOnly.code === 2 &&
      /^error: git clone failed: git was stopped by SIGTERM$/m.test(gitOnly.err) &&
      gitOnly.clones.length === 0,
    JSON.stringify(gitOnly),
  );

  console.log('\nA signal during the scan, after the clone\n');
  // The clone is done once the scan reports a file; a signal then acts as it does without --repo.
  const duringScan = await interrupted(['--verbose', 'surfaces', '--repo', URL_OK, '--json'], 'scanner', 'SIGTERM', {
    env: { STUB_SKILLS: '10000' },
    ready: (err) => /file scanned/.test(err),
  });
  ok(
    'surfaces --repo: SIGTERM during the scan ends the run at once, by the signal, as without --repo',
    duringScan.sent && duringScan.code === null && duringScan.signal === 'SIGTERM' && duringScan.ms < 5000,
    JSON.stringify({ ...duringScan, err: undefined }),
  );
  ok(
    'surfaces --repo: a clone interrupted during the scan is left in the temp folder',
    duringScan.clones.length === 1,
    JSON.stringify(duringScan.clones),
  );
  const keptScan = await interrupted(
    ['--verbose', 'surfaces', '--repo', URL_OK, '--keep-clone', '--json'],
    'scanner',
    'SIGTERM',
    { env: { STUB_SKILLS: '10000' }, ready: (err) => /file scanned/.test(err) },
  );
  ok(
    '--keep-clone: a completed clone survives a signal during the scan',
    keptScan.sent && keptScan.signal === 'SIGTERM' && keptScan.clones.length === 1,
    JSON.stringify({ ...keptScan, err: undefined }),
  );

  /**
   * Run the CLI with `args`, wait until `ready(stderr)` (default: git has
   * started), signal `target`, and report how the run ended.
   */
  function interrupted(args, target, signal, opts = {}) {
    fs.rmSync(gitPid, { force: true });
    const ready = opts.ready || (() => fs.existsSync(gitPid));
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [CLI, ...args], {
        cwd,
        env: { ...gitEnv, PATH: slowPath, ...(opts.env || {}) },
        detached: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let err = '';
      child.stderr.on('data', (d) => {
        err += d;
      });
      let sentAt = 0;
      let pid = 0;
      const started = Date.now();
      const poll = setInterval(() => {
        const isReady = ready(err) && fs.existsSync(gitPid);
        if (!isReady && Date.now() - started < 30000) return;
        clearInterval(poll);
        if (!isReady) return; // never ready: the run ends on its own or at the 60s kill, and the checks fail
        pid = Number(fs.readFileSync(gitPid, 'utf8')) || 0;
        sentAt = Date.now();
        const to = { group: -child.pid, scanner: child.pid, git: pid }[target];
        if (to) {
          try {
            process.kill(to, signal);
          } catch {}
        }
      }, 50);
      const killer = setTimeout(() => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
      }, 60000);
      child.on('close', async (code, sig) => {
        clearInterval(poll);
        clearTimeout(killer);
        const ms = sentAt ? Date.now() - sentAt : -1;
        // git is stopped as the scanner exits; give it a moment to go.
        const alive = () => {
          if (pid <= 0) return false;
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        for (let i = 0; i < 40 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
        const gitAlive = alive();
        // Counted once git is gone, so a git that wrote after the scanner exited is caught.
        const left = clones();
        for (const n of left) fs.rmSync(path.join(tmp, n), { recursive: true, force: true });
        if (gitAlive) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {}
        }
        resolve({ code, signal: sig, clones: left, gitAlive, ms, sent: sentAt > 0, err: err.slice(-400) });
      });
    });
  }
}
