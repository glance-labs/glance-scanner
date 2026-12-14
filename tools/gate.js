/**
 * What the regression gates share: the corpus, each clone at its pin, the
 * `ran with:` and identity lines, recorded results in expected/, the run and
 * update modes, the labels a person set, and the exit codes.
 * tools/analyze-gate.js and tools/surfaces-gate.js each add what their command
 * reports, how two results differ and what a label asserts.
 * tests/analyze-gate/README.md is the procedure for both.
 *
 * Exit 0 same, 1 different or a label broken, 2 could not run.
 */
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

class CouldNotRun extends Error {}

/** `owner/name` as a file name. */
function slug(repo) {
  return repo.replace('/', '__');
}

/** The keys of two objects, once each, sorted. */
function unionKeys(a, b) {
  return [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].sort();
}

/** One difference line: its kind, padded, then what changed. */
function line(kind, text) {
  return `  ${kind.padEnd(18)} ${text}`;
}

function safeRealpath(p) {
  try {
    return p ? fs.realpathSync(p) : p;
  } catch {
    return p;
  }
}

/** The `incomplete` reasons only one of two results has, recorded first. */
function incompleteLines(before, after, { escaped = false } = {}) {
  const was = new Set(before);
  const now = new Set(after);
  // A raw reason (surfaces: report paths) is quoted, so a newline in a path stays on one
  // line. An `escaped` one (analyze: built by the CLI) is printed as is, not escaped twice.
  const show = escaped ? (r) => r : (r) => JSON.stringify(r);
  return [
    ...before.filter((r) => !now.has(r)).map((r) => line('incomplete gone', show(r))),
    ...after.filter((r) => !was.has(r)).map((r) => line('incomplete added', show(r))),
  ];
}

// What ends a path in a reason: a separator, space, quote, bracket or punctuation.
const PATH_END = /[/\\\s'"),:;]/;
const TMP_ENTRY = /^[/\\][^/\\\s'"),:;]*/;

/** `text` with each `prefix` replaced where `rest(after)` accepts it; `rest` returns how much more to take, or -1. */
function replacePrefix(text, prefix, replacement, rest) {
  let out = '';
  let from = 0;
  for (let at = text.indexOf(prefix); at !== -1; at = text.indexOf(prefix, at + 1)) {
    if (at < from) continue;
    const taken = rest(text.slice(at + prefix.length));
    if (taken < 0) continue;
    out += text.slice(from, at) + replacement;
    from = at + prefix.length + taken;
  }
  return out + text.slice(from);
}

/**
 * A reason with the clone's directory written as `.` and each temp directory,
 * with its random suffix, as `<tmp>`, so a result does not depend on the machine.
 */
function normalisePath(text, { dir, tmpRoots = [] }) {
  let out = String(text);
  for (const d of [...new Set([dir, safeRealpath(dir)])].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = replacePrefix(out, d, '.', (after) => (after === '' || PATH_END.test(after[0]) ? 0 : -1));
  }
  const roots = [...new Set(tmpRoots.flatMap((t) => [t, safeRealpath(t)]))].filter(Boolean);
  for (const t of roots.sort((a, b) => b.length - a.length)) {
    out = replacePrefix(out, t, '<tmp>', (after) => TMP_ENTRY.exec(after)?.[0].length ?? -1);
  }
  return out;
}

/** `run|update [--repo <owner/name>] [--work <dir>]`, each flag as `--flag value` or `--flag=value`. */
function parseArgs(argv, usage) {
  const [mode, ...rest] = argv;
  if (mode !== 'run' && mode !== 'update') throw new CouldNotRun(usage);
  const out = { mode, repo: undefined, work: undefined };
  for (let i = 0; i < rest.length; i++) {
    const m = /^--(repo|work)(?:=(.*))?$/.exec(rest[i]);
    if (!m) throw new CouldNotRun(`unknown argument ${rest[i]}; ${usage}`);
    const value = m[2] !== undefined ? m[2] : rest[++i];
    if (!value || value.startsWith('--')) throw new CouldNotRun(`--${m[1]} needs a value`);
    out[m[1]] = value;
  }
  return out;
}

/** The identity line: what changed in the engines and rule sets, never diffed. */
function identityLine(before, after) {
  if (!before) return 'identity: none recorded';
  const parts = [];
  for (const e of unionKeys(before.engines, after.engines)) {
    const w = before.engines?.[e] ?? 'none';
    const n = after.engines?.[e] ?? 'none';
    if (w !== n) parts.push(`${e} ${w} -> ${n}`);
  }
  for (const s of unionKeys(before.rulesets, after.rulesets)) {
    const w = before.rulesets?.[s];
    const n = after.rulesets?.[s];
    if (w?.sha256 === n?.sha256) parts.push(`${s} unchanged`);
    else parts.push(`${s} ${w ? `${w.rules} rules` : 'none'} -> ${n ? `${n.rules} rules` : 'none'}, content changed`);
  }
  const unpinned = after.unpinned?.length ? `; read live: ${after.unpinned.join(', ')}` : '';
  return `identity: ${parts.join('; ') || 'unchanged'}${unpinned}`;
}

/** What every run prints first: the versions it ran with, whether or not they changed. */
function versionsLine(identity) {
  const parts = [`scanner ${identity.scanner.version} at ${String(identity.scanner.commit).slice(0, 7)}`];
  for (const [name, version] of Object.entries(identity.engines).sort(([a], [b]) => (a < b ? -1 : 1))) {
    parts.push(version.startsWith(`${name} `) ? version : `${name} ${version}`);
  }
  for (const [name, set] of Object.entries(identity.rulesets || {})) {
    parts.push(`${name} ${set.sha256.slice(0, 12)}, ${set.rules} rules`);
  }
  return `ran with: ${parts.join('; ')}`;
}

function sh(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...opts });
}

function git(dir, args) {
  const r = sh('git', ['-C', dir, ...args]);
  if (r.status !== 0) throw new CouldNotRun(`git ${args.join(' ')} failed: ${(r.stderr || r.error || '').trim()}`);
  return r.stdout.trim();
}

/** The clone at its pin: fetched when absent, refused when it moved or was changed. */
function checkout(entry, work) {
  const dir = path.join(work, slug(entry.repo));
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, ['init', '--quiet']);
    git(dir, ['fetch', '--quiet', '--depth', '1', entry.url, entry.commit]);
    git(dir, ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', 'FETCH_HEAD']);
  }
  const head = git(dir, ['rev-parse', 'HEAD']);
  if (head !== entry.commit) throw new CouldNotRun(`${dir} is at ${head}, not the pin ${entry.commit}`);
  if (git(dir, ['status', '--porcelain'])) throw new CouldNotRun(`${dir} has changes; remove it and run again`);
  return dir;
}

/** The scanner under test: the built dist/, refused when it is stale or built from uncommitted source. */
function scannerIdentity() {
  const check = sh(process.execPath, [path.join(ROOT, 'tools', 'provenance.js'), 'check'], { cwd: ROOT });
  if (check.status !== 0) throw new CouldNotRun(`dist/ provenance check failed:\n${check.stderr || check.stdout}`);
  const stamp = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist', '.provenance.json'), 'utf8'));
  if (stamp.dirty !== false)
    throw new CouldNotRun('dist/ was built from uncommitted source; commit, then npm run build');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return { version: pkg.version, commit: stamp.commit };
}

/**
 * The built CLI run in the clone, its raw report kept in `<work>`, and the report
 * parsed. With `emptyHome`, HOME and XDG_CONFIG_HOME are an empty temp folder, so
 * the user's own allowlist and config cannot change the result.
 */
function scan(command, entry, dir, work, emptyHome) {
  let env = process.env;
  const home = emptyHome ? fs.mkdtempSync(path.join(os.tmpdir(), 'gate-home-')) : null;
  if (home) env = { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home };
  let r;
  try {
    r = sh(process.execPath, [path.join(ROOT, 'dist', 'cli.js'), ...command], { cwd: dir, env });
  } finally {
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(work, `${slug(entry.repo)}.report.json`), r.stdout || '');
  try {
    return JSON.parse(r.stdout);
  } catch {
    const why = (r.stderr || String(r.error || '')).trim().split('\n').slice(-3).join('\n');
    throw new CouldNotRun(`${command[0]} exited ${r.status} with no JSON report:\n${why}`);
  }
}

function loadCorpus(file, command) {
  let corpus;
  try {
    corpus = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new CouldNotRun(`${path.relative(ROOT, file)}: ${e.message}`);
  }
  return { corpus, args: checkedArgs(command(corpus)) };
}

function checkedArgs(args) {
  if (args.includes('--evidence') || args.some((a) => a === '--verbose' || a === '-v')) {
    throw new CouldNotRun('the command must not print the code around findings (--evidence, --verbose)');
  }
  return args;
}

/** The corpus command plus a repo's own `extra_args`, held to the same rule. */
function repoArgs(args, entry) {
  return checkedArgs([...args, ...(entry.extra_args || [])]);
}

function writeResult(file, result) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(result, null, 2)}\n`);
}

/** A repo's labels, or null when a person has not labelled it; refused when they are for another pin. */
function loadLabels(spec, entry) {
  const file = path.join(spec.labelsDir, `${slug(entry.repo)}.json`);
  if (!fs.existsSync(file)) return null;
  let labels;
  try {
    labels = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new CouldNotRun(`${path.relative(ROOT, file)}: ${e.message}`);
  }
  if (labels.repo !== entry.repo || labels.commit !== entry.commit)
    throw new CouldNotRun(`${path.relative(ROOT, file)} labels ${labels.repo} at ${labels.commit}, not the pin`);
  return labels;
}

/** One repo through the gate: 0 same or recorded, 1 different or a label broken; throws CouldNotRun. */
function gateRepo(entry, { spec, mode, args, work, identity, tmpRoots, say }) {
  const file = path.join(spec.expectedDir, `${slug(entry.repo)}.json`);
  const labels = loadLabels(spec, entry);
  if (entry.labels_only && !labels) throw new CouldNotRun('labels_only needs a labels file');
  const dir = checkout(entry, work);
  const started = Date.now();
  const report = scan(repoArgs(args, entry), entry, dir, work, spec.emptyHome);
  const seconds = Math.round((Date.now() - started) / 1000);
  const result = spec.reduce(report, { repo: entry.repo, commit: entry.commit, dir, tmpRoots });
  const now = { ...result, identity: { ...identity, unpinned: spec.unpinned(result) } };
  const recorded = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  writeResult(path.join(work, `${slug(entry.repo)}.result.json`), now);
  // A label holds whatever expected/ says, so a re-record can never accept a broken one.
  const checked = labels ? checkLabels(spec, labels, result) : { broken: [], mismatches: [], score: null };
  let different = false;
  const brokenNote = checked.broken.length ? `, ${checked.broken.length} label${plural(checked.broken)} broken` : '';
  if (entry.labels_only) {
    // Its full result is not stable enough to diff, so the labels are the whole gate.
    say(`${entry.repo}: labels only${brokenNote}, ${seconds} s`);
  } else if (mode === 'update') {
    if (checked.broken.length) {
      say(`${entry.repo}: not recorded${brokenNote}, ${seconds} s`);
    } else {
      writeResult(file, now);
      say(`${entry.repo}: recorded, ${spec.countFindings(result)} findings, ${seconds} s`);
    }
  } else {
    if (!recorded) throw new CouldNotRun(`no recorded result at ${path.relative(ROOT, file)}; run update`);
    const { identity: _ignored, ...expected } = recorded;
    const lines = spec.diff(expected, result);
    say(
      `${entry.repo}: ${lines.length ? `${lines.length} difference${plural(lines)}` : 'same'}${brokenNote}, ${seconds} s`,
    );
    for (const l of lines) say(l);
    different = lines.length > 0;
  }
  for (const l of [...checked.broken, ...checked.mismatches]) say(l);
  if (checked.score) say(`  ${checked.score}`);
  say(identityLine(recorded?.identity, now.identity));
  return different || checked.broken.length ? 1 : 0;
}

function plural(list) {
  return list.length === 1 ? '' : 's';
}

/** A malformed labels file stops its repo, not the whole gate. */
function checkLabels(spec, labels, result) {
  try {
    return spec.checkLabels(labels, result);
  } catch (e) {
    throw new CouldNotRun(`labels for ${labels.repo}: ${e.message}`);
  }
}

/**
 * A gate's `main`. `spec` names the gate, its corpus and expected/, the command
 * it runs, and how it reduces, diffs and counts a result. `engines` returns the
 * versions and rule sets the identity records beside the scanner.
 */
async function runGate(spec, argv, say) {
  const usage = `usage: node tools/${spec.name}.js run|update [--repo <owner/name>] [--work <dir>]`;
  let worst = 0;
  try {
    const { mode, repo, work: workArg } = parseArgs(argv, usage);
    const { corpus, args } = loadCorpus(spec.corpusFile, spec.command);
    const repos = repo ? corpus.repos.filter((r) => r.repo === repo) : corpus.repos;
    if (!repos.length) throw new CouldNotRun(`${repo} is not in ${path.relative(ROOT, spec.corpusFile)}`);
    const work = path.resolve(workArg || path.join(os.tmpdir(), spec.name));
    fs.mkdirSync(work, { recursive: true });
    const identity = { scanner: (spec.scanner || scannerIdentity)(), ...(await spec.engines()) };
    say(versionsLine(identity));
    const tmpRoots = [os.tmpdir(), process.env.RUNNER_TEMP].filter(Boolean);
    for (const entry of repos) {
      try {
        worst = Math.max(worst, gateRepo(entry, { spec, mode, args, work, identity, tmpRoots, say }));
      } catch (e) {
        if (!(e instanceof CouldNotRun)) throw e;
        say(`${entry.repo}: could not run: ${e.message}`);
        worst = 2;
      }
    }
  } catch (e) {
    if (!(e instanceof CouldNotRun)) throw e;
    say(`${spec.name}: could not run: ${e.message}`);
    return 2;
  }
  return worst;
}

/**
 * Runs a gate from the command line. Rule ids, package names and reasons come
 * from scanned trees: every line is escaped for the terminal and the Actions
 * log, errors included.
 */
function cli(spec) {
  let escapeControls;
  try {
    ({ escapeControls } = require(path.join(ROOT, 'dist', 'render-safe.js')));
  } catch {
    console.error(`${spec.name}: could not run: dist/ is missing; run npm run build`);
    process.exit(2);
  }
  const say = (s, log = console.log) => {
    for (const l of String(s).split('\n')) log(escapeControls(l));
  };
  runGate(spec, process.argv.slice(2), say).then(
    (code) => process.exit(code),
    (e) => {
      say(e?.stack || String(e), console.error);
      process.exit(2);
    },
  );
}

module.exports = {
  ROOT,
  CouldNotRun,
  unionKeys,
  line,
  incompleteLines,
  repoArgs,
  normalisePath,
  parseArgs,
  identityLine,
  versionsLine,
  sh,
  checkout,
  scan,
  scannerIdentity,
  loadLabels,
  runGate,
  cli,
};
