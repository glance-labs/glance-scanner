import { type ChildProcessWithoutNullStreams, spawn, execSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath, dirname, basename, relative, sep } from 'node:path';
import { renderPath, escapeControls } from './render-safe';
import { displayUrl } from './display-url';
import {
  type EngineRun,
  type IncompleteFile,
  describeIncompleteFile,
  NO_PACKAGE_JSON_REASON,
  NO_SCANNABLE_FILES_REASON,
  NO_REQUIREMENTS_REASON,
  NO_SUPPORTED_PIP_AUDIT_PROJECT_REASON,
  OFFLINE_REASON,
  OFFLINE_NO_RULE_REASON,
  ALL_LEFT_OUT_REASON,
  MINIFIED_BUNDLE,
  plural,
  NOT_INSTALLED_PREFIX,
} from './engine-run';
import { performance } from 'node:perf_hooks';
import type { VerboseLog } from './verbose';
import { onExitSignal } from './signal-exit';
import type {
  BanditIssue,
  DetectSecretsSecret,
  FindingDetails,
  NpmAuditAdvisory,
  NpmAuditVulnerability,
  PipAuditDetails,
  PylintMessage,
  SemgrepDetails,
} from './finding-details';

// Each tool keeps its contract with its user (ADR 0014): it starts in its usual
// working directory, so its own config discovery and inline suppressions apply.
// The scanner adds only:
// - Absolute operands, so a file named `-...` is never parsed as an option
//   (pylint's `--init-hook=` runs code). `restorePath` maps reported paths back.
// - `python3 -m <tool>` puts the cwd, often the scanned tree, first on sys.path,
//   so a planted `<tool>.py` would be imported. The fallback runs with `-P`
//   (toolInvocation), and the import check runs from an empty directory of ours.
// Each tool's start, and the upstream code it relies on: `docs/tool-contracts.md`.
let probeDir: string | undefined;
/** An empty directory of our own, for `python -c "import <tool>"` checks. */
function toolCwd(): string {
  if (!probeDir) {
    const dir = mkdtempSync(join(tmpdir(), 'glance-tool-cwd-'));
    probeDir = dir;
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  }
  return probeDir;
}

/** A path from the scanned tree as a command-line operand: absolute, so never an option. */
function asOperand(p: string): string {
  return resolvePath(p);
}

/** Operands passed to a tool, keyed by absolute path, so reported paths can be restored. */
function operandMap(paths: string[]): Map<string, string> {
  return new Map(paths.map((p) => [resolvePath(p), p]));
}

/**
 * A path a tool reported, in the caller's spelling. A tool reports relative to
 * its own `cwd`, so a path under no operand is returned absolute.
 */
function restorePath(reported: unknown, operands: Map<string, string>, cwd: string = process.cwd()): string {
  const abs = resolvePath(cwd, String(reported));
  const exact = operands.get(abs);
  if (exact !== undefined) return exact;
  for (const [dir, spelling] of operands) {
    if (abs.startsWith(dir.endsWith(sep) ? dir : dir + sep)) return join(spelling, relative(dir, abs));
  }
  return abs;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Default budget for a requested --with-* tool, other than pip-audit. */
const OPTIONAL_TOOL_TIMEOUT_MS = 30000;
/** pip-audit may build a resolved environment; 30s is often not enough. */
export const PIP_AUDIT_TIMEOUT_MS = 120000;

/** PEP 503: case and runs of `-`, `_`, `.` do not tell two projects apart. */
function pep503(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/**
 * The requirements files that name `pkg` on a line of their own. pip-audit
 * audits the union of its inputs and does not say which file pulled a package
 * in, so a finding sits at every file that names it, or at the first file for
 * a package none names (a transitive dependency).
 */
function filesNaming(pkg: string, files: string[]): string[] {
  if (files.length < 2) return files;
  const want = pep503(pkg);
  const naming = files.filter((f) => {
    let text = '';
    try {
      text = readFileSync(f, 'utf8');
    } catch {
      return false;
    }
    return text.split(/\r?\n/).some((line) => {
      // A comment line starts with `#`, so it never names a package here.
      const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line);
      return !!m && pep503(m[1]) === want;
    });
  });
  return naming.length ? naming : [files[0]];
}

/** How many entries a not-audited list names before "and N more". */
const NOT_AUDITED_NAMED = 5;

const PINNED_REQUIREMENT_RE =
  /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[\s*[A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*\s*\])?\s*==\s*([A-Za-z0-9][A-Za-z0-9._+!-]*)$/;
/** One PEP 440 version clause, such as `>=1.2` or `==1.*`. */
const SPEC_CLAUSE = String.raw`(?:===|==|!=|<=|>=|~=|<|>)\s*[A-Za-z0-9.*+!_-]+`;
/**
 * A requirement pip can look up on an index: a name, optional extras and
 * optional version clauses (PEP 508, without `name @ url`). Anything else, a
 * URL, VCS or local path, is not one.
 */
const INDEX_REQUIREMENT_RE = new RegExp(
  String.raw`^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(\[\s*[A-Za-z0-9._-]+(?:\s*,\s*[A-Za-z0-9._-]+)*\s*\])?\s*` +
    String.raw`(\(\s*${SPEC_CLAUSE}(?:\s*,\s*${SPEC_CLAUSE})*\s*\)|${SPEC_CLAUSE}(?:\s*,\s*${SPEC_CLAUSE})*)?$`,
);
/** An environment marker: names, comparisons and quoted versions, nothing else. */
const MARKER_RE = /^[A-Za-z0-9_.\s<>=!~'"()-]+$/;

/** An index requirement from a requirements file, rewritten from its parts. */
interface IndexRequirement {
  line: string;
  label: string;
  name: string;
  pinned?: string;
}

/**
 * A requirements file split as pip reads it (pip/_internal/req/req_file.py).
 * Each `index` entry is rebuilt from its parts so no per-requirement option
 * (`--hash`) is passed on; `pinned` is the `name==version` subset pip-audit
 * audits without resolving; option lines and URL, VCS and path entries are not audited.
 */
function splitRequirements(text: string): {
  pinned: string[];
  index: Array<{ line: string; label: string; name: string; pinned?: string }>;
  notAudited: string[];
  direct: string[];
} {
  const logical: string[] = [];
  let carry = '';
  // pip reads the file with str.splitlines() (req_file.get_file_content), which
  // breaks on \r\n, \n, \r, \v, \f, \x1c-\x1e, \x85, \u2028 and \u2029.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the separators Python's str.splitlines() uses
  for (const raw of text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)) {
    // As pip's req_file.join_lines: a comment line (COMMENT_RE.match, so `#`
    // at the start or after whitespace) is never continued, even when it ends
    // in `\`, and it ends a continuation in progress.
    const comment = /^(\s+)?#/.test(raw);
    // pip appends `line.strip("\\")` and joins the pieces with nothing in
    // between, so `urll\` + `ib3==1.24.1` is `urllib3==1.24.1`.
    if (raw.endsWith('\\') && !comment) {
      carry += raw.replace(/^\\+|\\+$/g, '');
      continue;
    }
    logical.push(carry + (comment && carry ? ` ${raw}` : raw));
    carry = '';
  }
  if (carry) logical.push(carry);

  const pinned: string[] = [];
  const index: Array<{ line: string; label: string; name: string; pinned?: string }> = [];
  const notAudited: string[] = [];
  const direct: string[] = [];
  for (const line of logical) {
    const entry = line.replace(/(^|\s+)#.*$/, '').trim();
    if (!entry) continue;
    if (entry.startsWith('-')) {
      // pip's optparse takes a short option's value attached (`-egit+https://…`),
      // a long one's after `=` or a space, and any unambiguous prefix of a long
      // option: `--ed` through `--editable` (`--e` also matches --extra-index-url).
      const editable = /^(?:-e(?:\s+|=)?|--ed(?:i(?:t(?:a(?:b(?:l(?:e)?)?)?)?)?)?(?:\s+|=))(.+)$/.exec(entry);
      (editable && isDirectUrl(editable[1].trim()) ? direct : notAudited).push(entry);
      continue;
    }
    // Per-requirement options (`--hash=...`) follow the requirement.
    const requirement = entry.split(/\s+--?[A-Za-z]/)[0].trim();
    if (isDirectUrl(requirement)) {
      direct.push(requirement);
      continue;
    }
    const semi = requirement.indexOf(';');
    const spec = (semi < 0 ? requirement : requirement.slice(0, semi)).trim();
    const marker = semi < 0 ? '' : requirement.slice(semi + 1).trim();
    const m = INDEX_REQUIREMENT_RE.exec(spec);
    if (!m || (marker && !MARKER_RE.test(marker))) {
      notAudited.push(requirement);
      continue;
    }
    const tail = marker ? ` ; ${marker}` : '';
    const extras = (m[2] || '').replace(/\s+/g, '');
    const clauses = (m[3] || '').replace(/^\(|\)$/g, '').replace(/\s+/g, '');
    const p = PINNED_REQUIREMENT_RE.exec(spec);
    const pinnedLine = p ? `${p[1]}${(p[2] || '').replace(/\s+/g, '')}==${p[3]}${tail}` : undefined;
    if (pinnedLine) pinned.push(pinnedLine);
    index.push({ line: `${m[1]}${extras}${clauses}${tail}`, label: requirement, name: m[1], pinned: pinnedLine });
  }
  return { pinned, index, notAudited, direct };
}

/**
 * A direct URL reference: a URL (`git+https://…`, `file:`) or `name @ url`.
 * pip builds one that is not a wheel, which runs its code, so one in the
 * project's requirements fails the scan unless --unsafe-enable-pip.
 */
function isDirectUrl(requirement: string): boolean {
  return (
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(requirement) ||
    /^file:/i.test(requirement) ||
    /^[A-Za-z0-9][A-Za-z0-9._-]*\s*(\[[^\]]*\])?\s*@/.test(requirement)
  );
}

/** `label: a, b, c, d, e, and N more`, every entry escaped. */
function namedList(entries: string[]): string {
  const shown = entries.slice(0, NOT_AUDITED_NAMED).map((e) => escapeControls(e.slice(0, 80)));
  return (
    shown.join(', ') + (entries.length > NOT_AUDITED_NAMED ? `, and ${entries.length - NOT_AUDITED_NAMED} more` : '')
  );
}

type PipAuditTargets =
  | { args: string[]; files: string[]; warnings: string[]; tempDir?: string }
  | { requirements: Array<{ n: string; split: ReturnType<typeof splitRequirements> }>; files: string[] }
  | { skip: string };

/**
 * What pip-audit audits: top-level `requirements*.txt`, which win, else
 * `pyproject.toml`. pip-audit takes no `setup.py`/`setup.cfg` project, and with
 * no input it would audit its own environment, which is not the project.
 */
function pipAuditTargets(dirPath: string, enablePip = false): PipAuditTargets {
  if (!dirPath || !existsSync(dirPath)) return { skip: NO_REQUIREMENTS_REASON };
  let names: string[] = [];
  try {
    names = readdirSync(dirPath);
  } catch {
    return { skip: NO_REQUIREMENTS_REASON };
  }
  const reqs = names.filter((n) => /^requirements.*\.txt$/.test(n)).sort();
  if (reqs.length && enablePip) {
    // `--unsafe-enable-pip`: the user accepts that pip-audit runs
    // `pip install -r` on the files themselves, so packages with no wheel are
    // built and audited too.
    const args: string[] = [];
    for (const n of reqs) args.push('-r', asOperand(join(dirPath, n)));
    return { args, files: reqs.map((n) => join(dirPath, n)), warnings: [] };
  }
  if (reqs.length) {
    // pip-audit alone runs `pip install -r`, which honours the file's options
    // and builds any sdist, running its code. So the scanner resolves wheels only
    // (resolveRequirements) and pip-audit gets the pins with --disable-pip --no-deps.
    const requirements = reqs.map((n) => {
      let text = '';
      try {
        text = readFileSync(join(dirPath, n), 'utf8');
      } catch {}
      return { n, split: splitRequirements(text) };
    });
    return { requirements, files: reqs.map((n) => join(dirPath, n)) };
  }
  if (names.includes('pyproject.toml')) {
    return { args: [asOperand(dirPath)], files: [join(dirPath, 'pyproject.toml')], warnings: [] };
  }
  if (names.includes('setup.py') || names.includes('setup.cfg')) {
    return { skip: NO_SUPPORTED_PIP_AUDIT_PROJECT_REASON };
  }
  return { skip: NO_REQUIREMENTS_REASON };
}

const liveToolGroups = new Set<number>();
let toolSignalHandlersInstalled = false;

function killPidGroup(pid: number): boolean {
  try {
    process.kill(-pid, 'SIGKILL');
    return true;
  } catch {
    return false;
  }
}

// Windows has no process groups, so there the group kill fails and only the child itself is killed.
function killProcessGroup(proc: { pid?: number; kill: (signal?: NodeJS.Signals) => boolean }): void {
  if (proc.pid && killPidGroup(proc.pid)) return;
  try {
    proc.kill('SIGKILL');
  } catch {}
}

function killLiveToolGroups(): void {
  for (const pid of liveToolGroups) killPidGroup(pid);
  liveToolGroups.clear();
}

/**
 * Each tool has its own process group so a timeout can kill a shim and its
 * children, so a terminal SIGINT no longer reaches them: kill the live groups,
 * then exit 128+signal (src/signal-exit.ts).
 */
function installToolSignalHandlers(): void {
  if (toolSignalHandlersInstalled) return;
  toolSignalHandlersInstalled = true;
  onExitSignal(killLiveToolGroups);
  process.on('exit', () => {
    killLiveToolGroups();
  });
}

/** What one tool process did. `error` is its stderr, the spawn failure or the timeout. */
interface ToolProcessRun {
  output: string;
  error: string;
  code: number | null;
  timedOut: boolean;
  started: boolean;
}

/** How long a timed-out tool gets to die after the group SIGKILL before the run returns anyway. */
const KILLED_TOOL_CLOSE_WAIT_MS = 5000;

/**
 * Run one tool in its own process group, killed on timeout or Ctrl-C. On timeout, wait up to 5 s for
 * its stdio to close before a --repo clone is deleted. Windows: docs/tool-contracts.md.
 */
function runToolProcess(
  name: string,
  cmd: string,
  args: string[],
  cwd?: string,
  timeoutMs?: number,
): Promise<ToolProcessRun> {
  installToolSignalHandlers();
  return new Promise((resolve) => {
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(cmd, args, { cwd, env: { ...process.env }, detached: process.platform !== 'win32' });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      resolve({ output: '', error: message, code: null, timedOut: false, started: false });
      return;
    }

    let output = '';
    let error = '';
    let timedOut = false;
    if (proc.pid) liveToolGroups.add(proc.pid);
    const closed = new Promise<void>((resolveClose) => proc.once('close', () => resolveClose()));
    const done = (r: ToolProcessRun) => {
      if (proc.pid) liveToolGroups.delete(proc.pid);
      resolve(r);
    };

    const timeout = timeoutMs
      ? setTimeout(async () => {
          timedOut = true;
          killProcessGroup(proc);
          await Promise.race([closed, new Promise((r) => setTimeout(r, KILLED_TOOL_CLOSE_WAIT_MS).unref())]);
          done({ output, error: `${name} timeout (${timeoutMs}ms)`, code: null, timedOut: true, started: true });
        }, timeoutMs)
      : null;

    proc.stdout.on('data', (d) => {
      output += d.toString();
    });
    proc.stderr.on('data', (d) => {
      error += d.toString();
    });
    proc.on('error', (err) => {
      if (timeout) clearTimeout(timeout);
      // No pid means the binary was never started (not on PATH, not executable, a broken shim).
      if (!timedOut) done({ output, error: err.message, code: null, timedOut: false, started: proc.pid !== undefined });
    });
    proc.on('close', (code) => {
      if (timeout) clearTimeout(timeout);
      if (!timedOut) done({ output, error, code, timedOut: false, started: true });
    });
  });
}

/**
 * The rules this repo ships, alongside `p/default`. One level up from both
 * `dist/` and `src/`; if `rules/` is missing, semgrep runs p/default alone.
 */
export const LOCAL_RULES_DIR = resolvePath(__dirname, '..', 'rules');

// semgrep's own default `.semgrepignore` pattern, `*.min.js`, which it applies by
// name on a folder scan; a file named on its command line skips that list.
function isMinifiedBundle(file: string): boolean {
  return basename(file).endsWith('.min.js');
}

/** Where each tool reaches when it is started with network use on. Printed in the network line. */
export const SEMGREP_NETWORK = 'semgrep.dev (p/default rules, version check)';
export const NPM_AUDIT_NETWORK = 'your npm registry (registry.npmjs.org unless configured otherwise)';
export const PIP_AUDIT_NETWORK = 'pypi.org';
export const VERIFY_SECRETS_NETWORK = 'the provider of each secret it finds (AWS, Slack, Stripe and others)';

type EngineResult = { findings: ToolFinding[]; run: EngineRun };
/** Set once any process of an engine has actually started. */
type SpawnLog = { started: boolean };

/**
 * Did semgrep look at this path? `paths.scanned` lists files, so a directory
 * counts when any scanned file lies under it.
 */
function isCovered(requested: string, scanned: Set<string>): boolean {
  const abs = resolvePath(requested);
  if (scanned.has(abs)) return true;
  const prefix = abs.endsWith('/') ? abs : `${abs}/`;
  for (const s of scanned) {
    if (s.startsWith(prefix)) return true;
  }
  return false;
}

// semgrep `errors[].type` values that mean a file was not analysed. The type is a
// string ("Timeout") or, for some kinds, an array whose first item is the name.
const UNFINISHED_ERROR_TYPES = new Set(['Timeout', 'OutOfMemory', 'StackOverflow']);

/** semgrep `--json` output, the fields read here. */
interface SemgrepOutput {
  results?: SemgrepResult[];
  errors?: SemgrepError[];
  paths?: { scanned?: string[] };
}

interface SemgrepResult {
  check_id?: string;
  path?: string;
  start?: { line?: number };
  extra?: { message?: string; severity?: string; metadata?: Omit<SemgrepDetails, 'check_id'> };
}

interface SemgrepError {
  type?: string | unknown[];
  path?: string;
  rule_id?: string;
}

/** A bandit `errors` entry: a file it could not parse. */
interface BanditError {
  filename?: string;
  file?: string;
  reason?: string;
  message?: string;
}

/** pip-audit's JSON: `dependencies` from 2.x, `vulnerabilities` from older builds and stubs. */
interface PipAuditReport {
  dependencies?: Array<{ name?: string; version?: string; vulns?: PipAuditDetails[] }>;
  vulnerabilities?: PipAuditDetails[];
}

/** npm audit `--json` output, the fields read here. */
interface NpmAuditReport {
  error?: { summary?: string; code?: string };
  vulnerabilities?: Record<string, NpmAuditVulnerability>;
}

function unfinishedErrorType(error: SemgrepError | undefined): string | undefined {
  const type = Array.isArray(error?.type) ? error.type[0] : error?.type;
  return typeof type === 'string' && UNFINISHED_ERROR_TYPES.has(type) ? type : undefined;
}

/**
 * The registry keys a project `.npmrc` sets, outside any `[section]`, with
 * `${VAR}` expanded as npm does. The user's own `~/.npmrc` is theirs and is not read.
 */
export function npmrcRegistries(
  dirPath: string,
): { file: string; entries: Array<{ key: string; value: string }> } | null {
  const file = resolvePath(dirPath, '.npmrc');
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const expand = (v: string) => v.replace(/\$\{([^}]*)\}/g, (_, name: string) => process.env[name] ?? '');
  const unquote = (v: string) => v.replace(/^["']|["']$/g, '');
  const entries: Array<{ key: string; value: string }> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[')) break;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = unquote(expand(line.slice(0, eq).trim()));
    if (!/^(@[^:\s]+:)?registry$/.test(key)) continue;
    entries.push({ key, value: unquote(expand(line.slice(eq + 1).trim())) });
  }
  return entries.length ? { file, entries } : null;
}

/** A registry URL's host, for messages; the raw value when it does not parse. */
function registryHost(value: string): string {
  try {
    return new URL(value).host || value;
  } catch {
    return value;
  }
}

/**
 * Every config file pylint might load when started in `cwd`, in pylint 4's
 * order (find_default_config_files.py). All are checked, not only the one pylint
 * picks; PYLINTRC and ~/.pylintrc are the user's own and are not. See
 * `docs/tool-contracts.md#pylint`.
 */
function pylintConfigCandidates(cwd: string): string[] {
  const RC = ['pylintrc', 'pylintrc.toml', '.pylintrc', '.pylintrc.toml'];
  const isFile = (f: string) => {
    try {
      return statSync(f).isFile();
    } catch {
      return false;
    }
  };
  const out: string[] = [];
  const add = (f: string) => {
    if (isFile(f) && !out.includes(f)) out.push(f);
  };
  for (const name of [...RC, 'pyproject.toml', 'setup.cfg', 'tox.ini']) add(join(cwd, name));
  for (let dir = cwd; isFile(join(dir, '__init__.py')) && dirname(dir) !== dir; ) {
    dir = dirname(dir);
    for (const name of RC) add(join(dir, name));
  }
  for (let dir = cwd; ; dir = dirname(dir)) {
    const f = join(dir, 'pyproject.toml');
    if (isFile(f)) {
      add(f);
      break;
    }
    if (dir === dirname(dir) || existsSync(join(dir, '.git')) || existsSync(join(dir, '.hg'))) break;
  }
  return out;
}

/** Python's whitespace (str.isspace, re's \s): JS \s misses \x1c-\x1f and \x85. */
const PY_SPACE = '[\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const PY_SPACE_ONLY = new RegExp(`^${PY_SPACE}*$`);
const PY_SPACE_START = new RegExp(`^${PY_SPACE}`);
const PY_INI_KEY = new RegExp(`^${PY_SPACE}*(init[-_]hook|load[-_]plugins)${PY_SPACE}*[=:](.*)$`);
const PY_INLINE_COMMENT = new RegExp(`${PY_SPACE}[#;].*$`);

/**
 * What in a pylint config candidate could run code from the tree: an
 * `init-hook` (exec'd) or `load-plugins` (imported).
 *
 * Matched line by line, failing closed, so no Python is needed and the gate
 * works on Windows too; blocking pylint where it would not have run the hook is
 * accepted. ini/cfg: the key in any case or section, with a value or an
 * indented continuation. TOML: the key anywhere with a non-empty value, and any
 * `\u`, `\U` or `\x` escape, which can spell a key without its letters.
 */
function pylintConfigRisks(file: string): { keys: string[]; escape: boolean } {
  let text = '';
  try {
    text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return { keys: [], escape: false };
  }
  // Python's open() splits lines on \r\n, \r or \n, and configparser reads
  // them as split there.
  const lines = text.split(/\r\n|\r|\n/);
  const keys = new Set<string>();
  const name = (k: string) => k.toLowerCase().replace(/_/g, '-');
  if (file.endsWith('.toml')) {
    const empty = (v: string) => /^\s*(""|''|\[\s*\])?\s*(#.*)?$/.test(v);
    for (const line of lines) {
      for (const m of line.matchAll(/(?:^|[\s{,.])["']?(init[-_]hook|load[-_]plugins)["']?\s*=(.*)$/gi)) {
        if (!empty(m[2])) keys.add(name(m[1]));
      }
    }
    return { keys: [...keys].sort(), escape: /\\[uUx]/.test(text) };
  }
  // configparser carries an empty value across blank and comment lines to an
  // indented continuation, so any indented line before the next key sets it.
  // Whitespace is Python's (PY_SPACE); lowercasing folds the Kelvin sign to `k`.
  const blank = (v: string) => PY_SPACE_ONLY.test(v);
  const continued = (from: number): boolean => {
    for (let j = from; j < lines.length; j++) {
      const line = lines[j];
      if (blank(line)) continue;
      if (PY_SPACE_START.test(line)) return true;
      if (/^[#;]/.test(line)) continue;
      return false;
    }
    return false;
  };
  lines.forEach((line, i) => {
    const m = PY_INI_KEY.exec(line.toLowerCase());
    if (!m) return;
    const value = m[2].replace(PY_INLINE_COMMENT, '');
    if (!blank(value) || continued(i + 1)) keys.add(name(m[1]));
  });
  return { keys: [...keys].sort(), escape: false };
}

// Requirements are resolved with `python -I -m pip install --dry-run --report
// --only-binary=:all:`: no sdist is built, a wheel's metadata is read
// without running code, and `-I` keeps a planted `pip.py` off the import path.
// pip builds a direct URL even in --dry-run, so one in the project's requirements
// fails the scan first; one in a wheel's Requires-Dist is accepted risk, since
// PyPI refuses those at upload. See `docs/tool-contracts.md#pip-and-pip-audit`.
/** Where the resolver sends requirement names. Tests may point it at a local index. */
const PIP_RESOLVE_INDEX = 'https://pypi.org/simple/';
export const PIP_RESOLVE_NETWORK = 'pypi.org (resolve requirements, wheels only)';

/**
 * The index pip resolves against: PyPI, unless GLANCE_TEST_PIP_INDEX overrides
 * it. A shipped build honours that test seam too, so the network line must name
 * the index used, never pypi.org for another host.
 */
function pipResolveIndex(): { url: string; network: string; override?: string } {
  const override = process.env.GLANCE_TEST_PIP_INDEX;
  if (!override) return { url: PIP_RESOLVE_INDEX, network: PIP_RESOLVE_NETWORK };
  // An index URL often carries a token. pip gets it whole; displayUrl is what is printed.
  const shown = escapeControls(displayUrl(override, 'an index URL that could not be parsed').slice(0, 200));
  return {
    url: override,
    network: `${shown} (GLANCE_TEST_PIP_INDEX; resolve requirements, wheels only)`,
    override: `GLANCE_TEST_PIP_INDEX overrides the PyPI index: requirements are resolved against ${shown}`,
  };
}
const PIP_RESOLVE_TIMEOUT_MS = 180000;
/** Each failed attempt drops at least one requirement; this bounds the retries. */
const PIP_RESOLVE_ATTEMPTS = 8;

type Resolution =
  | {
      resolved: Array<{ name: string; version: string }>;
      dropped: Array<{ entry: IndexRequirement; reason: string }>;
      pipStarted: boolean;
    }
  | { fallback: string; pipStarted: boolean };

/**
 * Which top-level requirements a failed resolution is attributable to, from
 * pip's error lines: `No matching distribution found for X (from P)`, `Cannot
 * install A and B because ... conflicting dependencies` (a trigger from our file
 * reads `-r <copy> (line N)`), and `(required by P)` for Requires-Python.
 */
function attributeFailure(stderr: string, active: IndexRequirement[]): Map<number, string> {
  const hit = new Map<number, string>();
  const byName = (n: string): number => active.findIndex((e) => pep503(e.name) === pep503(n));
  const leading = (s: string): string => (/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(s) || ['', ''])[1];
  for (const line of stderr.split('\n')) {
    const missing = /No matching distribution found for (.+?)(?: \(from ([^)]+)\))?\s*$/.exec(line);
    if (missing) {
      const what = leading(missing[1]);
      const i = missing[2] ? byName(leading(missing[2])) : byName(what);
      if (i >= 0 && !hit.has(i))
        hit.set(
          i,
          missing[2] ? `no wheel or no matching version for its dependency ${what}` : 'no wheel or no matching version',
        );
    }
    const conflict = /Cannot install (.+?) because these package versions have conflicting dependencies/.exec(line);
    if (conflict) {
      for (const t of conflict[1].split(/, | and /)) {
        const ln = /\(line (\d+)\)/.exec(t);
        const i = ln ? Number(ln[1]) - 1 : byName(leading(t));
        if (i >= 0 && i < active.length && !hit.has(i)) hit.set(i, 'conflicting dependencies');
      }
    }
    const python = /\(required by ([^)]+)\)/.exec(line);
    if (python) {
      const i = byName(leading(python[1]));
      if (i >= 0 && !hit.has(i)) hit.set(i, 'needs a different Python');
    }
  }
  return hit;
}

/** pip's first ERROR line, else its last line, escaped and short. */
function pipErrorLine(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const line = lines.find((l) => /ERROR/.test(l)) ?? lines[lines.length - 1] ?? 'no output';
  return escapeControls(line.replace(/^ERROR:\s*/, '').slice(0, 160));
}

/** Appended wherever requirements were not audited. */
const NOT_AUDITED_HINT = 'pass --unsafe-enable-pip to let pip install them, which runs code from the scanned tree';

/** The lockfiles npm audit reads, either of which enables it. */
const NPM_LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json'];

/**
 * Why a semgrep chunk produced no report, for `semgrep failed: <this>`. Under
 * `--quiet --json` semgrep can exit printing nothing, e.g. when semgrep.dev is blocked.
 */
function semgrepFailureReason(run: { error: string; code: number | null }): string {
  const lastLine = run.error
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-1)[0];
  return lastLine
    ? escapeControls(lastLine.slice(0, 160))
    : `semgrep exited with status ${run.code === null ? 'unknown' : run.code} and printed nothing`;
}

/**
 * Added once to an online failure that was not a timeout. It states how semgrep
 * was started, not a guess at the cause: p/default is its one network dependency.
 */
const SEMGREP_ONLINE_HINT =
  'Online, semgrep fetches its p/default rules from semgrep.dev; if that is blocked, --offline scans with the rules shipped with glance-scanner';

/** npm audit severities, as emitted in `.vulnerabilities[pkg].severity`. */
const NPM_SEVERITY: Record<string, string> = {
  critical: 'CRITICAL',
  high: 'HIGH',
  moderate: 'MEDIUM',
  low: 'LOW',
  info: 'LOW',
};

export interface ToolFinding {
  tool: string;
  severity: string;
  file: string;
  line?: number;
  message: string;
  /** Risk-taxonomy id, when the engine's rule id maps onto one; else the tool name is shown. */
  category?: string;
  /** The engine's own id for what fired: a bandit test id, a pylint symbol, a semgrep check id. */
  engineRule?: string;
  /** The engine's own severity, before our mapping. Absent when the engine has none. */
  engineSeverity?: string;
  details?: FindingDetails;
}

export interface ToolAvailability {
  name: string;
  binName: string;
  pythonModule: string;
  installed: boolean;
  method: 'bin' | 'python' | null;
}

const TOOL_DEFS = [
  { name: 'semgrep', binName: 'semgrep', pythonModule: 'semgrep' },
  { name: 'detect-secrets', binName: 'detect-secrets', pythonModule: 'detect_secrets' },
  { name: 'bandit', binName: 'bandit', pythonModule: 'bandit' },
  { name: 'pylint', binName: 'pylint', pythonModule: 'pylint' },
  { name: 'pip-audit', binName: 'pip-audit', pythonModule: 'pip_audit' },
];

/**
 * semgrep `check_id` substring -> risk-taxonomy id. The first match wins, so
 * narrower ids come first; an unmatched id is its own category.
 */
const SEMGREP_TAXONOMY: Array<[string, string]> = [
  ['detect-child-process', 'command_injection'],
  ['subprocess-shell-true', 'command_injection'],
  ['dangerous-system-call', 'command_injection'],
  ['command-injection', 'command_injection'],
  ['path-traversal', 'path_traversal'],
  ['path-join-resolve-traversal', 'path_traversal'],
  ['sendfile', 'path_traversal'],
  ['raw-html', 'xss'],
  ['xss', 'xss'],
  ['pickle', 'insecure_deserialization'],
  ['deserialization', 'insecure_deserialization'],
  ['sql-query', 'sql_injection'],
  ['sql-injection', 'sql_injection'],
  ['sqlalchemy-execute-raw-query', 'sql_injection'],
  ['detected-', 'hardcoded_secrets'],
  ['secret', 'hardcoded_secrets'],
  ['hardcoded', 'hardcoded_secrets'],
  ['csurf', 'csrf'],
  ['csrf', 'csrf'],
  ['insecure-random', 'insecure_random'],
  ['weak-', 'weak_crypto'],
  ['open-redirect', 'unvalidated_redirect'],
  ['ssrf', 'ssrf'],
];

/**
 * Strip the directory path semgrep bakes into a local rule's id: the scanner's
 * install location, which says nothing about the user's code. Anchored on our
 * `glance-` prefix, not `.rules.`, so a registry rule keeps semgrep's name.
 */
function normalizeCheckId(checkId: string): string {
  const m = checkId.match(/(?:^|\.)(glance-[a-z0-9-]+)$/);
  return m ? m[1] : checkId;
}

function semgrepCategory(checkId: string): string {
  const id = checkId.toLowerCase();
  for (const [needle, taxonomy] of SEMGREP_TAXONOMY) {
    if (id.includes(needle)) return taxonomy;
  }
  return checkId;
}

// A test-code path: the `test_fixture` context, defined once in `src/detectors/contexts.ts`.
import { TEST_PATH_RE } from './surfaces/paths';

/**
 * The longest run of consecutive or repeated characters, case-folded.
 *
 * `ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij` scores 26; a random base62 token of
 * the same length effectively never exceeds 3, since each additional step costs
 * another 1-in-62. Digits count separately from letters so `012345` scores too.
 */
function longestPlaceholderRun(s: string): number {
  const t = s.toLowerCase();
  let best = 1,
    seq = 1,
    rep = 1;
  for (let i = 1; i < t.length; i++) {
    const a = t.charCodeAt(i - 1),
      b = t.charCodeAt(i);
    const alpha = a >= 97 && a <= 122 && b >= 97 && b <= 122;
    const digit = a >= 48 && a <= 57 && b >= 48 && b <= 57;
    seq = (alpha || digit) && b === a + 1 ? seq + 1 : 1;
    rep = b === a ? rep + 1 : 1;
    if (seq > best) best = seq;
    if (rep > best) best = rep;
  }
  return best;
}

/**
 * The source line behind a finding, read from disk.
 *
 * Semgrep's own `extra.lines` cannot be used for this: for its secret rules it
 * returns the literal string `"requires login"` rather than the matched text,
 * so a shape test against it silently never fires. Read the file instead.
 */
const lineCache: Record<string, string[] | null> = {};
function sourceLineAt(filePath: string, line: number | undefined): string {
  if (!line || line < 1) return '';
  if (!(filePath in lineCache)) {
    try {
      lineCache[filePath] = readFileSync(filePath, 'utf8').split('\n');
    } catch {
      lineCache[filePath] = null;
    }
  }
  const lines = lineCache[filePath];
  return lines && line <= lines.length ? lines[line - 1] : '';
}

/**
 * A synthetic token in a test file, which is not a credential anyone can use.
 *
 * The one sub-class suppressed outright, not downgraded: no agent can obey it and
 * no reading makes it live. Both conditions must hold: a real key in a test file
 * has no sequential run and still fires, and an unreadable line is reported.
 */
export function isSyntheticTestSecret(checkId: string, filePath: string, line?: number): boolean {
  if (semgrepCategory(checkId) !== 'hardcoded_secrets') return false;
  if (!TEST_PATH_RE.test(filePath)) return false;
  const src = sourceLineAt(filePath, line);
  if (!src.trim()) return false;
  return longestPlaceholderRun(longestToken(src)) >= 6;
}

/**
 * The secret on a line is its longest token. Only that is scored: the rest of
 * the line is indent, names and punctuation, and eight spaces of indent or a
 * name like `abcdefgh` are not a placeholder shape.
 */
function longestToken(line: string): string {
  return (line.match(/[A-Za-z0-9_+/=-]+/g) || []).reduce((a, b) => (b.length > a.length ? b : a), '');
}

/**
 * ERROR -> HIGH, or CRITICAL when the rule is about a leaked credential.
 * WARNING -> MEDIUM, INFO -> LOW.
 */
function semgrepSeverity(checkId: string, severity: string | undefined): string {
  const s = String(severity || '').toUpperCase();
  if (s === 'ERROR') {
    const id = checkId.toLowerCase();
    return id.includes('secret') || id.includes('-key') || id.includes('key-') ? 'CRITICAL' : 'HIGH';
  }
  if (s === 'WARNING') return 'MEDIUM';
  if (s === 'INFO') return 'LOW';
  return 'MEDIUM';
}

/** What one external tool run left behind: its output, exit code and how it ended. */
interface ToolCmdResult {
  output: string;
  error: string;
  code: number | null;
  timedOut: boolean;
  missing: boolean;
  started: boolean;
}

export class ToolsOrchestrator {
  private pythonBin: string;
  private onVerbose?: VerboseLog;

  constructor(onVerbose?: VerboseLog) {
    this.onVerbose = onVerbose;
    this.pythonBin = this.locatePython();
  }

  private locatePython(): string {
    try {
      execSync('command -v python3', { stdio: 'pipe' });
      return 'python3';
    } catch {
      try {
        execSync('command -v python', { stdio: 'pipe' });
        return 'python';
      } catch {
        return 'python3'; // last resort, will fail with clear error
      }
    }
  }

  /** Which tools are installed, and how to invoke each. */
  checkToolAvailability(): ToolAvailability[] {
    const results: ToolAvailability[] = [];

    for (const def of TOOL_DEFS) {
      const av: ToolAvailability = {
        name: def.name,
        binName: def.binName,
        pythonModule: def.pythonModule,
        installed: false,
        method: null,
      };

      try {
        execSync(`command -v ${def.binName}`, { stdio: 'pipe', env: { ...process.env } });
        av.installed = true;
        av.method = 'bin';
        results.push(av);
        continue;
      } catch {}

      try {
        execSync(`${this.pythonBin} -c "import ${def.pythonModule}"`, { stdio: 'pipe', cwd: toolCwd() });
        av.installed = true;
        av.method = 'python';
        results.push(av);
        continue;
      } catch {}

      results.push(av);
    }

    return results;
  }

  /**
   * Install the Python tools, skipping ones already available. `advice` says why
   * a tool failed in plain words, and never suggests the command that just failed.
   */
  installTools(tools?: string[]): {
    installed: string[];
    alreadyPresent: string[];
    failed: string[];
    advice: string[];
  } {
    const availability = this.checkToolAvailability();
    const wanted = tools && tools.length > 0 ? tools.map((t) => t.toLowerCase()) : TOOL_DEFS.map((def) => def.name);

    const installed: string[] = [];
    const alreadyPresent: string[] = [];
    const failed: string[] = [];
    const advice: string[] = [];

    const pipPkgs: Record<string, string> = {
      semgrep: 'semgrep',
      'detect-secrets': 'detect-secrets',
      bandit: 'bandit',
      pylint: 'pylint',
      'pip-audit': 'pip-audit',
    };

    for (const name of wanted) {
      const av = availability.find((a) => a.name === name);
      if (av?.installed) {
        alreadyPresent.push(name);
        continue;
      }

      const pkg = pipPkgs[name];
      if (!pkg) {
        failed.push(name);
        advice.push(`${name}: not a tool this command knows how to install.`);
        continue;
      }

      // biome-ignore lint/suspicious/noConsole: install-tools progress for the user
      console.log(`  Installing ${name}...`);
      const outcome = this.installOne(pkg);
      if (outcome.ok) {
        installed.push(name);
      } else {
        failed.push(name);
        advice.push(...outcome.advice.map((line) => `${name}: ${line}`));
      }
    }

    return { installed, alreadyPresent, failed, advice: [...new Set(advice)] };
  }

  /**
   * pip, then pipx, and a stated reason when neither works. Under PEP 668 pip
   * refuses even `--user`; pipx installs into its own virtualenv, which PEP 668 permits.
   */
  private installOne(pkg: string): { ok: boolean; advice: string[] } {
    const attempt = (cmd: string): { ok: boolean; err: string } => {
      try {
        execSync(cmd, { stdio: 'pipe' });
        return { ok: true, err: '' };
      } catch (e: unknown) {
        const { stderr, stdout, message } = (e ?? {}) as { stderr?: Buffer; stdout?: Buffer; message?: string };
        return { ok: false, err: `${stderr?.toString() || ''}${stdout?.toString() || ''}${message || ''}` };
      }
    };
    const have = (bin: string): boolean => {
      try {
        execSync(`command -v ${bin}`, { stdio: 'pipe' });
        return true;
      } catch {
        return false;
      }
    };

    const pip = attempt(`${this.pythonBin} -m pip install --user --quiet ${pkg}`);
    if (pip.ok) return { ok: true, advice: [] };

    const pep668 = /externally[- ]managed|PEP 668/i.test(pip.err);
    if (!pep668) {
      // Some environments disallow user installs but allow the plain form;
      // under PEP 668 it fails the same way.
      const plain = attempt(`${this.pythonBin} -m pip install --quiet ${pkg}`);
      if (plain.ok) return { ok: true, advice: [] };
    }

    const why = pep668
      ? 'pip cannot install here: this Python is marked externally managed (PEP 668), ' +
        'so pip refuses to write into it and --user fails the same way. ' +
        'pipx installs the tool into its own virtualenv, which PEP 668 allows.'
      : 'pip install failed.';

    if (!have('pipx')) {
      return {
        ok: false,
        advice: [
          why,
          'pipx is not installed. Install it, then re-run this command:',
          '  brew install pipx        (macOS)',
          '  sudo apt install pipx    (Debian/Ubuntu)',
        ],
      };
    }

    // biome-ignore lint/suspicious/noConsole: install-tools progress for the user
    console.log(`  pip is blocked (PEP 668). Retrying ${pkg} with pipx...`);
    const viaPipx = attempt(`pipx install ${pkg}`);
    if (viaPipx.ok) return { ok: true, advice: [] };

    // Last resort: the default interpreter rejected the package, so pin pipx to
    // an older one known to have wheels.
    const alternates = ['python3.13', 'python3.12', 'python3.11'];
    const present = alternates.filter(have);
    for (const interp of present) {
      // biome-ignore lint/suspicious/noConsole: install-tools progress for the user
      console.log(`  Retrying ${pkg} with pipx --python ${interp}...`);
      if (attempt(`pipx install ${pkg} --python ${interp}`).ok) return { ok: true, advice: [] };
    }

    const detail = viaPipx.err.trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 200) || 'no output';
    if (present.length === 0) {
      return {
        ok: false,
        advice: [
          why,
          `pipx also failed on the default interpreter (${detail.replace(/\s+/g, ' ')}), and no older`,
          'interpreter is installed to fall back to. Install one and re-run:',
          '  brew install python@3.12          (macOS)',
          '  sudo apt install python3.12       (Debian/Ubuntu)',
          `Then: pipx install ${pkg} --python python3.12`,
        ],
      };
    }
    return {
      ok: false,
      advice: [
        why,
        `pipx failed on the default interpreter and on ${present.join(', ')}.`,
        `Last error: ${detail.replace(/\s+/g, ' ')}`,
      ],
    };
  }

  /**
   * Resolve the invocation for a tool; null if not installed. The `python -m`
   * fallback runs with `-P` (3.11+) so a `<module>.py` planted in its working
   * directory is not imported; on an older Python the fallback is refused.
   */
  private toolInvocation(
    binName: string,
    pythonModule: string,
  ): { cmd: string; argsPrefix: string[] } | { refused: string } | null {
    try {
      execSync(`command -v ${binName}`, { stdio: 'pipe' });
      return { cmd: binName, argsPrefix: [] };
    } catch {}

    try {
      execSync(`${this.pythonBin} -c "import ${pythonModule}"`, { stdio: 'pipe', cwd: toolCwd() });
    } catch {
      return null;
    }
    try {
      execSync(`${this.pythonBin} -c "import sys; sys.exit(sys.version_info < (3, 11))"`, {
        stdio: 'pipe',
        cwd: toolCwd(),
      });
      return { cmd: this.pythonBin, argsPrefix: ['-P', '-m', pythonModule] };
    } catch {
      return {
        refused: `${binName} is installed only as a Python module, and Python before 3.11 cannot keep the scanned directory off its import path; install the ${binName} command (pipx install ${binName})`,
      };
    }
  }

  private async runToolCmd(
    binName: string,
    pythonModule: string,
    args: string[],
    cwd?: string,
    timeoutMs?: number,
  ): Promise<ToolCmdResult> {
    const startedAt = performance.now();
    const found = this.toolInvocation(binName, pythonModule);
    if (found && 'refused' in found) {
      this.onVerbose?.('analyze tool launch', { tool: binName, command: binName, args, cwd, available: false });
      return { output: '', error: found.refused, code: null, timedOut: false, missing: false, started: false };
    }
    const inv = found;
    if (!inv) {
      this.onVerbose?.('analyze tool launch', { tool: binName, command: binName, args, cwd, available: false });
      this.onVerbose?.('analyze tool exit', {
        tool: binName,
        exit_code: null,
        missing: true,
        duration_ms: Math.round(performance.now() - startedAt),
        stdout_bytes: 0,
        stderr_bytes: 0,
      });
      return {
        output: '',
        error: `[${binName} not installed - run \`glance-scanner install-tools\``,
        code: null,
        timedOut: false,
        missing: true,
        started: false,
      };
    }

    const commandArgs = [...inv.argsPrefix, ...args];
    this.onVerbose?.('analyze tool launch', {
      tool: binName,
      command: inv.cmd,
      args: commandArgs,
      cwd: cwd ?? process.cwd(),
      available: true,
    });
    const r = await runToolProcess(binName, inv.cmd, commandArgs, cwd, timeoutMs);
    this.onVerbose?.('analyze tool exit', {
      tool: binName,
      exit_code: r.code,
      timed_out: r.timedOut,
      missing: false,
      error: !!r.error,
      duration_ms: Math.round(performance.now() - startedAt),
      stdout_bytes: Buffer.byteLength(r.output),
      stderr_bytes: Buffer.byteLength(r.error),
    });
    return { ...r, missing: false };
  }

  /**
   * Decide whether a requested --with-* tool ran. Exit codes are not the signal
   * (bandit and pip-audit exit 1 on findings); parseable JSON on stdout means it
   * ran, and a missing binary, a timeout or unparseable output means it did not.
   */
  private readToolJson<T extends object>(
    name: string,
    result: { output: string; error: string; code: number | null; timedOut: boolean; missing: boolean },
  ): { ok: true; data: T } | { ok: false; reason: string } {
    if (result.missing) {
      return { ok: false, reason: `${NOT_INSTALLED_PREFIX} (run \`glance-scanner install-tools\`)` };
    }
    if (result.timedOut) {
      return {
        ok: false,
        reason: escapeControls((result.error || `${name} timeout`).trim().split('\n')[0].slice(0, 160)),
      };
    }
    const unparseableDetail = (): string => {
      const parts: string[] = [];
      if (result.code != null && result.code !== 0) parts.push(`exited ${result.code}`);
      // The first ERROR line, else the first line: pip-audit prints WARNING
      // lines before the error that stopped it.
      const stderrLines = (result.error || '').trim().split('\n').filter(Boolean);
      const stderrLine = stderrLines.find((l) => /ERROR/.test(l)) ?? stderrLines[0];
      if (stderrLine) parts.push(escapeControls(stderrLine.slice(0, 160)));
      parts.push(result.output.trim() ? 'unparseable output' : 'no output');
      return parts.join(', ');
    };
    try {
      const data: unknown = JSON.parse(result.output);
      // JSON.parse("null") succeeds, but null or a scalar is no report.
      if (data === null || typeof data !== 'object') {
        return { ok: false, reason: `${name} produced no parseable JSON (${unparseableDetail()})` };
      }
      // The caller names the tool's documented shape; each field it reads is still checked.
      return { ok: true, data: data as T };
    } catch {
      return { ok: false, reason: `${name} produced no parseable JSON (${unparseableDetail()})` };
    }
  }

  /**
   * Runs an engine and records where it reaches once a process has started.
   * Stamped after the engine returns, so no return path can leave it off the
   * network line. `to` is undefined when network use is off.
   */
  private async withNetwork(
    to: string | undefined,
    engine: (spawned: SpawnLog) => Promise<EngineResult>,
  ): Promise<EngineResult> {
    const spawned: SpawnLog = { started: false };
    const result = await engine(spawned);
    if (to && spawned.started) result.run.network = to;
    return result;
  }

  private toolDidNotRun(name: string, reason: string): EngineResult {
    return { findings: [], run: { name, ran: false, reason, findings: 0 } };
  }

  private toolRan(
    name: string,
    findings: ToolFinding[],
    started: number,
    extra: { skipped_files?: string[]; warnings?: string[] } = {},
  ): { findings: ToolFinding[]; run: EngineRun } {
    return {
      findings,
      run: {
        name,
        ran: true,
        findings: findings.length,
        ms: Date.now() - started,
        skipped_files: extra.skipped_files,
        warnings: extra.warnings,
      },
    };
  }

  /**
   * detect-secrets checks some secret types (AWS, Slack, Stripe and others) by
   * sending the found secret to its provider. Offline (`--no-verify`) unless
   * `verify` is true.
   */
  async runDetectSecrets(filePath: string, verify = false): Promise<EngineResult> {
    return this.withNetwork(verify ? VERIFY_SECRETS_NETWORK : undefined, (spawned) =>
      this.detectSecrets(filePath, verify, spawned),
    );
  }

  private async detectSecrets(filePath: string, verify: boolean, spawned: SpawnLog): Promise<EngineResult> {
    const started = Date.now();
    const name = 'detect-secrets';
    // `pragma: allowlist secret` is honoured: detect-secrets' own inline
    // suppression (ADR 0014). A baseline is read only when one is passed.
    // It starts in the scanned directory, since it drops a target it cannot make
    // relative to its cwd; `./<name>` keeps a name starting with `-` an operand.
    // See `docs/tool-contracts.md#detect-secrets`.
    const abs = resolvePath(filePath);
    let isDir = false;
    try {
      isDir = statSync(abs).isDirectory();
    } catch {}
    const cwd = isDir ? abs : dirname(abs);
    const operand = isDir ? '.' : `./${basename(abs)}`;
    const operands = operandMap([filePath]);
    const args = ['scan', ...(verify ? [] : ['--no-verify']), operand];
    const result = await this.runToolCmd('detect-secrets', 'detect_secrets', args, cwd, OPTIONAL_TOOL_TIMEOUT_MS);
    if (result.started) spawned.started = true;
    const parsed = this.readToolJson<{ results?: Record<string, DetectSecretsSecret[]> }>(name, result);
    if (!parsed.ok) return this.toolDidNotRun(name, parsed.reason);

    const findings: ToolFinding[] = [];
    if (parsed.data.results && typeof parsed.data.results === 'object' && Object.keys(parsed.data.results).length > 0) {
      for (const [file, secrets] of Object.entries(parsed.data.results)) {
        for (const secret of secrets) {
          findings.push({
            tool: 'detect-secrets',
            severity: 'HIGH',
            file: restorePath(file, operands, cwd),
            line: secret.line_number || undefined,
            message: `Secret detected (${secret.type || 'unknown'})`,
            engineRule: secret.type,
            details: secret,
          });
        }
      }
    }
    return this.toolRan(name, findings, started);
  }

  async runBandit(filePath: string): Promise<{ findings: ToolFinding[]; run: EngineRun }> {
    const started = Date.now();
    const name = 'bandit';
    // bandit's `.bandit` file and `# nosec` comments apply as always (ADR 0014).
    // See `docs/tool-contracts.md#bandit`.
    const operands = operandMap([filePath]);
    const parsed = this.readToolJson<{ results?: BanditIssue[]; errors?: BanditError[] }>(
      name,
      await this.runToolCmd(
        'bandit',
        'bandit',
        ['-r', asOperand(filePath), '-f', 'json'],
        undefined,
        OPTIONAL_TOOL_TIMEOUT_MS,
      ),
    );
    if (!parsed.ok) return this.toolDidNotRun(name, parsed.reason);

    const findings: ToolFinding[] = [];
    if (Array.isArray(parsed.data.results)) {
      for (const issue of parsed.data.results) {
        findings.push({
          tool: 'bandit',
          // bandit's JSON names it issue_severity, not severity.
          severity: issue.issue_severity,
          file: restorePath(issue.filename, operands),
          line: issue.line_number,
          message: issue.issue_text,
          engineRule: issue.test_id,
          engineSeverity: issue.issue_severity,
          details: issue,
        });
      }
    }

    // Bandit puts files it could not parse in errors[], with an empty
    // results array, and still exits 0. Those files were never scanned.
    const errors = Array.isArray(parsed.data.errors) ? parsed.data.errors : [];
    if (errors.length) {
      const skippedFiles = [
        ...new Set(
          errors
            .map((e) => e?.filename || e?.file)
            .filter((f): f is string => typeof f === 'string' && f !== '')
            .map((f) => restorePath(f, operands)),
        ),
      ];
      const reasonText = escapeControls(
        errors
          .map((e) => {
            const file = e?.filename || e?.file;
            const why = e?.reason || e?.message || 'error';
            return file ? `${restorePath(file, operands)}: ${why}` : String(why);
          })
          .slice(0, 3)
          .join('; ')
          .slice(0, 160),
      );
      if (findings.length === 0) {
        return {
          findings: [],
          run: {
            name,
            ran: false,
            reason: `bandit could not scan: ${reasonText}`,
            findings: 0,
            skipped_files: skippedFiles.length ? skippedFiles : undefined,
            ms: Date.now() - started,
          },
        };
      }
      return this.toolRan(name, findings, started, {
        skipped_files: skippedFiles.length ? skippedFiles : undefined,
        warnings: [`bandit could not scan ${errors.length} file(s): ${reasonText}`],
      });
    }
    return this.toolRan(name, findings, started);
  }

  async runPylint(
    filePath: string,
    opts: { enableHooks?: boolean } = {},
  ): Promise<{ findings: ToolFinding[]; run: EngineRun }> {
    const started = Date.now();
    const name = 'pylint';
    // `init-hook` and `load-plugins` in the config pylint would load run code
    // from the tree before linting. They are gated; the config is not hidden
    // (ADR 0014).
    // "Not installed" first: the gate's flag cannot help a missing tool.
    if (!this.toolInvocation('pylint', 'pylint')) {
      return this.toolDidNotRun(name, `${NOT_INSTALLED_PREFIX} (run \`glance-scanner install-tools\`)`);
    }
    const risky = pylintConfigCandidates(process.cwd())
      .map((file) => ({ file, ...pylintConfigRisks(file) }))
      .filter((r) => r.keys.length || r.escape);
    const describe = (r: { file: string; keys: string[]; escape: boolean }) =>
      `${renderPath(resolvePath(r.file))} ${[
        ...(r.keys.length ? [`sets ${r.keys.join(' and ')}`] : []),
        ...(r.escape ? ['contains a TOML escape (\\u, \\U or \\x), which could spell init-hook or load-plugins'] : []),
      ].join(' and ')}`;
    const where = risky.map(describe).join('; ');
    if (risky.length && !opts.enableHooks) {
      return this.toolDidNotRun(
        name,
        `${where}; pylint runs these as Python code from the scanned tree; pass --unsafe-enable-pylint-hooks to run it`,
      );
    }
    const hookWarning = risky.length
      ? [`--unsafe-enable-pylint-hooks: the scanned tree's pylint config: ${where}; pylint runs that code`]
      : [];
    // `--exit-zero` so pylint's bitfield exit does not look like a crash. A
    // `fatal` message is already a finding, so it does not mark pylint as not run.
    // pylint finds its own config, as it always does (ADR 0014).
    const operands = operandMap([filePath]);
    const parsed = this.readToolJson<PylintMessage[]>(
      name,
      await this.runToolCmd(
        'pylint',
        'pylint',
        [asOperand(filePath), '--output-format=json', '--exit-zero'],
        undefined,
        OPTIONAL_TOOL_TIMEOUT_MS,
      ),
    );
    if (!parsed.ok) return this.toolDidNotRun(name, parsed.reason);

    const findings: ToolFinding[] = [];
    const criticalTypes = ['error', 'fatal', 'undefined-variable'];
    if (Array.isArray(parsed.data)) {
      for (const issue of parsed.data) {
        if (criticalTypes.includes(issue.type)) {
          findings.push({
            tool: 'pylint',
            severity: issue.type === 'error' || issue.type === 'fatal' ? 'HIGH' : 'MEDIUM',
            file: restorePath(issue.path, operands),
            line: issue.line,
            message: issue.message,
            engineRule: issue.symbol,
            engineSeverity: issue.type,
            details: issue,
          });
        }
      }
    }
    return this.toolRan(name, findings, started, { warnings: hookWarning.length ? hookWarning : undefined });
  }

  /** pip-audit has no offline mode: every lookup goes to PyPI's advisory service. */
  async runPipAudit(dirPath: string, opts: { offline?: boolean; enablePip?: boolean } = {}): Promise<EngineResult> {
    return this.withNetwork(PIP_AUDIT_NETWORK, (spawned) => this.pipAudit(dirPath, opts, spawned));
  }

  private async pipAudit(
    dirPath: string,
    opts: { offline?: boolean; enablePip?: boolean },
    spawned: SpawnLog,
  ): Promise<EngineResult> {
    const started = Date.now();
    const name = 'pip-audit';
    const found = pipAuditTargets(dirPath, opts.enablePip === true);
    if ('skip' in found) return this.toolDidNotRun(name, found.skip);
    // Before any resolution: pip would contact the index.
    if (opts.offline) return this.toolDidNotRun(name, OFFLINE_REASON);
    let pipStarted = false;
    let targets: { args: string[]; files: string[]; warnings: string[]; tempDir?: string };
    if ('requirements' in found) {
      const prepared = await this.resolvedTargets(found.requirements, found.files);
      pipStarted = prepared.pipStarted;
      const index = pipResolveIndex();
      const alsoContacted = pipStarted ? [{ tool: 'pip', to: index.network }] : undefined;
      if (pipStarted && index.override && !('skip' in prepared)) prepared.warnings.unshift(index.override);
      if ('skip' in prepared) {
        const run = this.toolDidNotRun(name, prepared.skip);
        const warnings = pipStarted && index.override ? [index.override] : undefined;
        return { ...run, run: { ...run.run, also_contacted: alsoContacted, warnings } };
      }
      targets = prepared;
    } else {
      targets = found;
    }

    let result: ToolCmdResult;
    try {
      result = await this.runToolCmd(
        'pip-audit',
        'pip_audit',
        ['-f', 'json', '--progress-spinner', 'off', ...targets.args],
        dirPath,
        PIP_AUDIT_TIMEOUT_MS,
      );
    } finally {
      if (targets.tempDir) rmSync(targets.tempDir, { recursive: true, force: true });
    }
    if (result.started) spawned.started = true;
    const contacted = pipStarted ? [{ tool: 'pip', to: pipResolveIndex().network }] : undefined;
    const parsed = this.readToolJson<PipAuditReport>(name, result);
    if (!parsed.ok) {
      const run = this.toolDidNotRun(name, parsed.reason);
      return { ...run, run: { ...run.run, also_contacted: contacted } };
    }

    const findings: ToolFinding[] = [];
    // pip-audit 2.x emits { dependencies: [{ name, version, vulns: [] }], fixes }.
    // The older `vulnerabilities` array is still accepted if a stub or old
    // build produces it.
    const deps = Array.isArray(parsed.data.dependencies) ? parsed.data.dependencies : [];
    for (const dep of deps) {
      for (const vuln of Array.isArray(dep?.vulns) ? dep.vulns : []) {
        const id = vuln.id ? `${vuln.id}: ` : '';
        for (const file of filesNaming(String(dep?.name || ''), targets.files)) {
          findings.push({
            tool: 'pip-audit',
            severity: 'HIGH',
            file,
            message: `${dep.name} ${dep.version} has vulnerability: ${id}${vuln.description || ''}`.trim(),
            engineRule: vuln.id,
            details: { ...vuln, name: dep.name, version: dep.version },
          });
        }
      }
    }
    if (!deps.length && Array.isArray(parsed.data.vulnerabilities)) {
      for (const vuln of parsed.data.vulnerabilities) {
        findings.push({
          tool: 'pip-audit',
          severity: 'HIGH',
          file: filesNaming(String(vuln?.name || ''), targets.files)[0],
          message: `${vuln.name} ${vuln.version} has vulnerability: ${vuln.description}`,
          engineRule: vuln.id,
          details: vuln,
        });
      }
    }
    const ran = this.toolRan(name, findings, started, {
      warnings: targets.warnings.length ? targets.warnings : undefined,
    });
    return { ...ran, run: { ...ran.run, also_contacted: contacted } };
  }

  /**
   * The pip-audit input for requirements files: every package pip resolves from
   * wheels as `name==version`, plus the pinned entries it could not resolve.
   * Whatever is left is named in one warning.
   */
  private async resolvedTargets(
    requirements: Array<{ n: string; split: ReturnType<typeof splitRequirements> }>,
    files: string[],
  ): Promise<
    | { args: string[]; files: string[]; warnings: string[]; tempDir: string; pipStarted: boolean }
    | { skip: string; pipStarted: boolean }
  > {
    const label = (n: string, e: string) => (requirements.length > 1 ? `${n}: ${e}` : e);
    const direct = requirements.flatMap((f) => f.split.direct.map((e) => label(f.n, e)));
    if (direct.length) {
      return {
        pipStarted: false,
        skip: `the requirements name ${direct.length === 1 ? 'a direct URL' : 'direct URLs'}, which pip would fetch and build, running their code: ${namedList(direct)}; pass --unsafe-enable-pip to let pip install them`,
      };
    }
    const notIndex = requirements.flatMap((f) =>
      f.split.notAudited.map(
        (e) => `${label(f.n, e)} (${e.startsWith('-') ? 'option line, not passed to pip' : 'not on an index'})`,
      ),
    );
    const entries: IndexRequirement[] = requirements.flatMap((f) =>
      f.split.index.map((e) => ({ ...e, label: label(f.n, e.label) })),
    );
    const resolution: Resolution = entries.length
      ? await this.resolveRequirements(entries)
      : { resolved: [], dropped: [], pipStarted: false };

    let lines: string[];
    let notAudited: string[];
    let why = '';
    if ('fallback' in resolution) {
      lines = entries.flatMap((e) => (e.pinned ? [e.pinned] : []));
      notAudited = [...entries.filter((e) => !e.pinned).map((e) => e.label), ...notIndex];
      why = `pip could not resolve the requirements (${resolution.fallback}), so only the requirements pinned with == were audited, without their dependencies. `;
    } else {
      const pins = resolution.resolved.map((r) => `${r.name}==${r.version}`);
      const kept = resolution.dropped.flatMap((d) => (d.entry.pinned ? [d.entry.pinned] : []));
      lines = [...new Set([...pins, ...kept])];
      notAudited = [
        ...resolution.dropped.map(
          (d) =>
            `${d.entry.label} (${d.reason}${d.entry.pinned ? '; audited as pinned, its dependencies are not' : ''})`,
        ),
        ...notIndex,
      ];
    }
    if (!lines.length) {
      return {
        pipStarted: resolution.pipStarted,
        skip: `nothing in the requirements could be audited without installing it (${namedList(notAudited)}); ${NOT_AUDITED_HINT}`,
      };
    }
    const tempDir = mkdtempSync(join(tmpdir(), 'glance-pip-audit-'));
    const copy = join(tempDir, 'requirements.txt');
    writeFileSync(copy, `${lines.join('\n')}\n`);
    // The "not audited" list only when something wasn't audited: a fallback
    // that still audited every entry gives just its reason.
    const notAuditedPart = notAudited.length
      ? `${notAudited.length} requirement${notAudited.length === 1 ? '' : 's'} not audited (${NOT_AUDITED_HINT}): ${namedList(notAudited)}`
      : '';
    const warning = `${why}${notAuditedPart}`.trim();
    const warnings = warning ? [warning] : [];
    return {
      args: ['--disable-pip', '--no-deps', '-r', copy],
      files,
      warnings,
      tempDir,
      pipStarted: resolution.pipStarted,
    };
  }

  /**
   * Resolve `entries` with `python -I -m pip`, from wheels only, on
   * PyPI (`--index-url`, `--isolated` so no pip config or PIP_* variable moves
   * it or allows sources). Environment markers are evaluated for this Python
   * and platform. A failure attributed to top-level requirements drops them,
   * with a reason, and tries again; anything else falls back.
   */
  private async resolveRequirements(entries: IndexRequirement[]): Promise<Resolution> {
    const dir = mkdtempSync(join(tmpdir(), 'glance-pip-resolve-'));
    let active = entries.slice();
    const dropped: Array<{ entry: IndexRequirement; reason: string }> = [];
    let pipStarted = false;
    const index = pipResolveIndex().url;
    try {
      for (let attempt = 0; attempt < PIP_RESOLVE_ATTEMPTS && active.length; attempt++) {
        const copy = join(dir, `requirements-${attempt}.txt`);
        const report = join(dir, `report-${attempt}.json`);
        writeFileSync(copy, `${active.map((e) => e.line).join('\n')}\n`);
        const r = await this.runCmd(
          this.pythonBin,
          [
            '-I',
            '-m',
            'pip',
            'install',
            '--isolated',
            '--disable-pip-version-check',
            '--dry-run',
            '--ignore-installed',
            '--report',
            report,
            '--only-binary=:all:',
            '--index-url',
            index,
            '--no-input',
            '--quiet',
            '-r',
            copy,
          ],
          toolCwd(),
          PIP_RESOLVE_TIMEOUT_MS,
        );
        // pip ran, and may have reached the index, unless it was missing or
        // too old to parse its options.
        const noPip = /No module named pip/.test(r.error);
        const oldPip = /no such option: --(dry-run|report)/.test(r.error);
        if (r.started && !noPip && !oldPip) pipStarted = true;
        if (r.code === 0) {
          try {
            const data: { install?: Array<{ metadata?: { name?: unknown; version?: unknown } }> } | null = JSON.parse(
              readFileSync(report, 'utf8'),
            );
            const resolved = (Array.isArray(data?.install) ? data.install : []).map((i) => ({
              name: String(i?.metadata?.name ?? ''),
              version: String(i?.metadata?.version ?? ''),
            }));
            // Names and versions come from package metadata; only well-formed
            // ones are written to pip-audit's input.
            if (
              resolved.some(
                (p: { name: string; version: string }) =>
                  !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(p.name) || !/^[A-Za-z0-9][A-Za-z0-9._+!-]*$/.test(p.version),
              )
            ) {
              return { fallback: "pip's report named a package or version that is not well formed", pipStarted };
            }
            return { resolved, dropped, pipStarted };
          } catch {
            return { fallback: "pip's report could not be read", pipStarted };
          }
        }
        if (r.code === null) {
          return {
            fallback: r.started ? `pip did not finish (${pipErrorLine(r.error)})` : 'Python could not be started',
            pipStarted,
          };
        }
        if (noPip) return { fallback: 'pip is not installed for this Python', pipStarted };
        if (oldPip) return { fallback: 'pip is older than 22.2, which added --dry-run and --report', pipStarted };
        if (r.code !== 1) return { fallback: `pip exited ${r.code}: ${pipErrorLine(r.error)}`, pipStarted };
        const hit = attributeFailure(r.error, active);
        if (!hit.size) return { fallback: pipErrorLine(r.error), pipStarted };
        for (const [i, reason] of hit) dropped.push({ entry: active[i], reason });
        active = active.filter((_, i) => !hit.has(i));
      }
      if (!active.length) return { resolved: [], dropped, pipStarted };
      return { fallback: `pip still could not resolve them after ${PIP_RESOLVE_ATTEMPTS} attempts`, pipStarted };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /**
   * Tier 0: `npm audit`, when the scanned directory has a package.json and a lockfile.
   *
   * A missing lockfile is skipped with a reason, not generated: that would write
   * into the user's tree. Only a `--repo` clone, which this process made and
   * deletes, may get one (`mayGenerateLockfile`, never for --path or --file).
   * Findings carry no line number: a dependency advisory has none. See
   * `docs/tool-contracts.md#npm-audit`.
   */
  async runNpmAudit(
    dirPath: string,
    opts: { mayGenerateLockfile?: boolean; offline?: boolean; allowNpmrcRegistry?: boolean } = {},
  ): Promise<EngineResult> {
    // The project .npmrc applies, as npm applies it (ADR 0014). A registry it
    // sets is where the dependency list goes, so it is used only with
    // --allow-npmrc-registry, and the network line names it.
    const npmrc = dirPath ? npmrcRegistries(dirPath) : null;
    const to =
      npmrc && opts.allowNpmrcRegistry
        ? `the registry the scanned .npmrc sets (${npmrc.entries.map((e) => escapeControls(registryHost(e.value))).join(', ')})`
        : NPM_AUDIT_NETWORK;
    return this.withNetwork(to, (spawned) => this.npmAudit(dirPath, opts, npmrc, spawned));
  }

  private async npmAudit(
    dirPath: string,
    opts: { mayGenerateLockfile?: boolean; offline?: boolean; allowNpmrcRegistry?: boolean },
    npmrc: ReturnType<typeof npmrcRegistries>,
    spawned: SpawnLog,
  ): Promise<EngineResult> {
    const started = Date.now();
    const warnings: string[] = [];
    const skip = (reason: string): EngineResult => this.toolDidNotRun('npm audit', reason);

    if (!dirPath || !existsSync(join(dirPath, 'package.json'))) {
      return skip(NO_PACKAGE_JSON_REASON);
    }
    // Before the lockfile is looked for: generating one resolves the tree
    // against the registry, and the audit posts the dependency list to it.
    if (opts.offline) return skip(OFFLINE_REASON);
    if (npmrc) {
      const set = npmrc.entries
        .map((e) => `${escapeControls(e.key)}=${escapeControls(registryHost(e.value))}`)
        .join(', ');
      if (!opts.allowNpmrcRegistry) {
        return skip(
          `${renderPath(npmrc.file)} sets a registry (${set}), and npm audit would send the dependency list there; pass --allow-npmrc-registry to use it`,
        );
      }
      warnings.push(
        `--allow-npmrc-registry: ${renderPath(npmrc.file)} sets a registry (${set}); the dependency list is sent there`,
      );
    }
    let hasLock = NPM_LOCKFILES.some((f) => existsSync(join(dirPath, f)));

    if (!hasLock && opts.mayGenerateLockfile) {
      // Disposable clone only. `--ignore-scripts`: the clone is off the internet
      // and npm must run none of its code.
      const { error, started: npmStarted } = await this.runCmd(
        'npm',
        ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
        dirPath,
        180000,
      );
      if (npmStarted) spawned.started = true;
      hasLock = NPM_LOCKFILES.some((f) => existsSync(join(dirPath, f)));
      if (!hasLock) {
        const detail = escapeControls(
          (error || 'no output').trim().split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 160) || 'unknown',
        );
        return skip(`no lockfile, and generating one in the clone failed (${detail})`);
      }
      warnings.push(
        'no lockfile in the repository; one was generated inside the temporary clone to enable this engine',
      );
    }

    if (!hasLock) {
      return skip('no package-lock.json (run `npm install --package-lock-only` in that directory to enable it)');
    }

    const { output, error, started: npmStarted } = await this.runCmd('npm', ['audit', '--json'], dirPath, 60000);
    if (npmStarted) spawned.started = true;

    let data: NpmAuditReport | null;
    try {
      // npm audit exits non-zero when it FINDS vulnerabilities, so a non-zero
      // exit is the normal case and only unparseable output is a real failure.
      data = JSON.parse(output);
    } catch {
      const detail = escapeControls((error || 'no output').trim().split('\n')[0].slice(0, 160));
      return skip(`npm audit produced no parseable JSON (${detail})`);
    }
    if (data?.error) {
      return skip(
        `npm audit failed: ${escapeControls(String(data.error.summary || data.error.code || 'unknown').slice(0, 160))}`,
      );
    }

    const findings: ToolFinding[] = [];
    const vulns = data?.vulnerabilities;
    if (vulns && typeof vulns === 'object') {
      for (const name of Object.keys(vulns)) {
        const v = vulns[name];
        // `via` holds advisory objects for a direct hit, or plain package-name
        // strings when the package is only affected through a dependency.
        const advisories = Array.isArray(v?.via)
          ? v.via.filter((x): x is NpmAuditAdvisory => !!x && typeof x === 'object')
          : [];
        const title =
          advisories[0]?.title || `Vulnerable via ${Array.isArray(v?.via) ? v.via.join(', ') : 'a dependency'}`;
        const url = advisories[0]?.url;

        // The matched advisory's own range, not `v.range`: npm's aggregate over
        // every advisory for the package overstates the one named beside it. The
        // aggregate, labelled apart, is shown only for a transitive hit.
        const advisoryRange = advisories[0]?.range;
        const range = advisoryRange
          ? ` (affected: ${advisoryRange})`
          : v?.range
            ? ` (package affected overall: ${v.range})`
            : '';
        const alsoCount =
          advisories.length > 1
            ? ` [+${advisories.length - 1} more advisor${advisories.length === 2 ? 'y' : 'ies'} for this package]`
            : '';

        findings.push({
          tool: 'npm-audit',
          severity: NPM_SEVERITY[String(v?.severity || '').toLowerCase()] || 'MEDIUM',
          file: join(dirPath, 'package.json'),
          // No line: an advisory is about a dependency, not a source location.
          message: `${name}: ${title}${range}${url ? ` — ${url}` : ''}${alsoCount}`,
          category: 'vulnerable_dependency',
          engineRule: v?.name ?? name,
          engineSeverity: v?.severity,
          // `name` and `fixAvailable` are read by verdict.ts to build the
          // action sentence. Named here so a future narrowing of `details`
          // cannot drop them without this comment showing up in the diff.
          details: { ...v, name: v?.name ?? name, fixAvailable: v?.fixAvailable },
        });
      }
    }

    return {
      findings,
      run: {
        name: 'npm audit',
        ran: true,
        findings: findings.length,
        ms: Date.now() - started,
        warnings: warnings.length ? warnings : undefined,
      },
    };
  }

  /**
   * Tier 1: semgrep, with real line numbers.
   *
   * Given explicit file paths, never a directory: on a directory semgrep's own
   * ignores and git filter can skip everything and still report a clean zero.
   * `--metrics=off` is on every invocation, for the "uploads nothing" claim.
   *
   * `nosemgrep` and `.semgrepignore` apply as semgrep applies them (ADR 0014).
   * semgrep selects a named file regardless of `.semgrepignore`; one it dropped
   * would be missing from `paths.scanned`, which makes the scan incomplete.
   * `--x-ignore-semgrepignore-files` is not passed: semgrep marks it internal,
   * and an unknown flag stops semgrep on every version without it. See
   * `docs/tool-contracts.md#semgrep`.
   */
  async runSemgrep(files: string[], opts: { offline?: boolean } = {}): Promise<EngineResult> {
    const minified = new Set(files.filter(isMinifiedBundle));
    const given = files.filter((f) => !minified.has(f));
    const result = await this.withNetwork(opts.offline ? undefined : SEMGREP_NETWORK, (spawned) =>
      this.semgrep(given, opts, spawned),
    );
    if (!minified.size) return result;
    const names = [...minified].map((f) => renderPath(f)).join(', ');
    const note = `left out ${plural(minified.size, 'file')} on purpose (${MINIFIED_BUNDLE}): ${names}`;
    const run = given.length ? result.run : { ...result.run, reason: ALL_LEFT_OUT_REASON };
    return {
      ...result,
      run: {
        ...run,
        warnings: [...(run.warnings || []), note],
        left_out: [...minified].map((file) => ({ file, reason: MINIFIED_BUNDLE })),
      },
    };
  }

  private async semgrep(files: string[], opts: { offline?: boolean }, spawned: SpawnLog): Promise<EngineResult> {
    const started = Date.now();
    if (!files.length) {
      return { findings: [], run: { name: 'semgrep', ran: false, reason: NO_SCANNABLE_FILES_REASON, findings: 0 } };
    }
    if (!this.toolInvocation('semgrep', 'semgrep')) {
      this.onVerbose?.('analyze tool launch', { tool: 'semgrep', command: 'semgrep', available: false });
      this.onVerbose?.('analyze tool exit', {
        tool: 'semgrep',
        exit_code: null,
        missing: true,
        duration_ms: Date.now() - started,
        stdout_bytes: 0,
        stderr_bytes: 0,
      });
      return {
        findings: [],
        run: {
          name: 'semgrep',
          ran: false,
          reason: `${NOT_INSTALLED_PREFIX} (run \`glance-scanner install-tools --semgrep\`, or \`pipx install semgrep\`)`,
          findings: 0,
        },
      };
    }

    const findings: ToolFinding[] = [];
    const operands = operandMap(files);
    // Each distinct reason a chunk failed, so chunks that failed differently are all named.
    const failureReasons = new Set<string>();
    let hintOnline = false;
    // Files in a chunk semgrep produced no report for. Not "skipped": semgrep
    // never looked, and offline that is a failure, not the coverage --offline
    // gave up.
    const failedFiles: string[] = [];
    const scanned = new Set<string>();
    let sawScannedField = false;
    // Per file, the rule ids that hit each unfinished error type ("Timeout" -> {rule ids}).
    type RulesByError = Map<string, Set<string>>;
    const unfinished = new Map<string, RulesByError>();

    // Offline: no registry ruleset to fetch and no version check, which leaves
    // the rules shipped here. Without those, no code would be checked at all,
    // which is an incomplete scan (ADR 0007), not something --offline asked for.
    const hasLocalRules = existsSync(LOCAL_RULES_DIR);
    if (opts.offline && !hasLocalRules) {
      return this.toolDidNotRun(
        'semgrep',
        '--offline leaves only the rules shipped with glance-scanner, and they are missing from this install',
      );
    }
    const config = opts.offline ? [] : ['--config=p/default'];
    if (hasLocalRules) config.push(`--config=${LOCAL_RULES_DIR}`);
    const versionCheckFlags = opts.offline ? ['--disable-version-check'] : [];

    // Chunked so a large repo cannot overflow the OS argument limit. semgrep's
    // ~2.5s startup dominates, so chunks are kept large rather than per-file.
    for (const chunk of chunkArray(files, 400)) {
      const chunkRun = await this.runToolCmd(
        'semgrep',
        'semgrep',
        [...config, ...versionCheckFlags, '--metrics=off', '--json', '--quiet', ...chunk.map(asOperand)],
        undefined,
        300000,
      );
      if (chunkRun.started) spawned.started = true;
      const { output } = chunkRun;

      let data: SemgrepOutput | null;
      try {
        data = JSON.parse(output);
      } catch {
        failureReasons.add(semgrepFailureReason(chunkRun));
        if (!opts.offline && !chunkRun.timedOut) hintOnline = true;
        failedFiles.push(...chunk);
        continue;
      }

      // What semgrep says it looked at, checked below against what it was handed.
      if (Array.isArray(data?.paths?.scanned)) {
        sawScannedField = true;
        for (const p of data.paths.scanned) scanned.add(resolvePath(String(p)));
      }

      // A file that timed out still appears in paths.scanned.
      for (const e of Array.isArray(data?.errors) ? data.errors : []) {
        const type = unfinishedErrorType(e);
        if (!type || !e?.path) continue;
        const file = resolvePath(String(e.path));
        const byType: RulesByError = unfinished.get(file) || new Map();
        const rules = byType.get(type) || new Set<string>();
        rules.add(String(e.rule_id || `rule ${rules.size + 1}`));
        byType.set(type, rules);
        unfinished.set(file, byType);
      }

      for (const r of data?.results || []) {
        const checkId = normalizeCheckId(String(r?.check_id || ''));
        const meta = r?.extra?.metadata || {};
        const refs = Array.isArray(meta.references) ? meta.references[0] : undefined;
        const file = r?.path ? restorePath(r.path, operands) : 'unknown';
        // A synthetic placeholder in a test file is not a credential.
        if (
          isSyntheticTestSecret(
            checkId,
            file === 'unknown' ? '' : file,
            typeof r?.start?.line === 'number' ? r.start.line : undefined,
          )
        ) {
          continue;
        }
        findings.push({
          tool: 'semgrep',
          severity: semgrepSeverity(checkId, r?.extra?.severity),
          file,
          // Semgrep's own line number. Never recomputed, never invented.
          line: typeof r?.start?.line === 'number' ? r.start.line : undefined,
          message: `${
            String(r?.extra?.message || checkId)
              .trim()
              .split('\n')[0]
          }${meta.cwe ? ` [${([] as string[]).concat(meta.cwe)[0]}]` : ''}${refs ? ` — ${refs}` : ''}`,
          category: semgrepCategory(checkId),
          engineRule: checkId,
          engineSeverity: r?.extra?.severity,
          details: { check_id: checkId, cwe: meta.cwe, owasp: meta.owasp, references: meta.references },
        });
      }
    }

    const failure = [...failureReasons].join('; ') + (hintOnline ? `. ${SEMGREP_ONLINE_HINT}` : '');
    if (failedFiles.length && failedFiles.length >= files.length) {
      return { findings: [], run: { name: 'semgrep', ran: false, reason: `semgrep failed: ${failure}`, findings: 0 } };
    }

    // The silent zero: semgrep's output does not tell "found nothing" from
    // "looked at nothing", and a clean scan never performed is the most dangerous
    // output this tool can give, so coverage is checked, not assumed.
    for (const file of unfinished.keys()) scanned.delete(file);
    const incompleteFiles: IncompleteFile[] = [];
    for (const [file, byType] of unfinished) {
      for (const [error, rules] of byType) incompleteFiles.push({ file, error, rules: rules.size });
    }
    const incompleteSet = new Set(unfinished.keys());
    const failedSet = new Set(failedFiles);
    const skipped = sawScannedField
      ? files.filter((f) => !failedSet.has(f) && !isCovered(f, scanned) && !incompleteSet.has(resolvePath(f)))
      : [];
    const failedNote = failedFiles.length
      ? [`semgrep failed on ${failedFiles.length} of ${files.length} files: ${failure}`]
      : [];
    const covered = files.length - failedFiles.length - skipped.length;
    // Failed files first: they make the scan incomplete online and offline alike.
    const notScanned = [...failedFiles, ...(opts.offline ? [] : skipped)];
    const skippedFiles = notScanned.length ? notScanned : undefined;
    const name = `semgrep (${[opts.offline ? '' : 'p/default', hasLocalRules ? 'glance rules' : ''].filter(Boolean).join(' + ')})`;

    // Offline, semgrep lists a file as scanned only when a shipped rule covers
    // its language. Coverage given up by choosing --offline is stated, not
    // incomplete (ADR 0007); a file semgrep started and gave up on still is.
    if (opts.offline && sawScannedField && skipped.length) {
      const incomplete = incompleteFiles.length ? incompleteFiles : undefined;
      if (skipped.length >= files.length) {
        return {
          findings,
          run: {
            name: 'semgrep',
            ran: false,
            reason: OFFLINE_NO_RULE_REASON,
            findings: findings.length,
            ms: Date.now() - started,
          },
        };
      }
      const notes = [
        ...failedNote,
        `--offline: the rules shipped with glance-scanner cover ${covered} of ${files.length} files; semgrep did not check the other ${skipped.length}`,
        ...incompleteFiles.map((f) => `not scanned: ${describeIncompleteFile(f)}`),
      ];
      return {
        findings,
        run: {
          name,
          ran: true,
          findings: findings.length,
          ms: Date.now() - started,
          warnings: notes,
          skipped_files: skippedFiles,
          incomplete_files: incomplete,
        },
      };
    }

    // "Did not run" only when semgrep attempted nothing. A file it timed out on was
    // attempted, so that case falls through and reports the Timeout as not scanned.
    if (sawScannedField && skipped.length >= files.length && files.length > 0) {
      return {
        findings,
        run: {
          name: 'semgrep',
          ran: false,
          reason:
            `scanned 0 of ${files.length} path(s) — semgrep skipped everything it was given. ` +
            `This is NOT a clean result. First skipped: ${skipped
              .slice(0, 3)
              .map((f) => renderPath(f))
              .join(', ')}`,
          findings: findings.length,
          incomplete_files: incompleteFiles.length ? incompleteFiles : undefined,
          ms: Date.now() - started,
        },
      };
    }

    const warningList = [...failedNote];
    if (skipped.length) {
      warningList.push(
        `scanned ${covered} of ${files.length} files; semgrep skipped ` +
          `${skipped.length}: ${skipped
            .slice(0, 5)
            .map((f) => renderPath(f))
            .join(', ')}${skipped.length > 5 ? `, and ${skipped.length - 5} more` : ''}`,
      );
    }
    for (const f of incompleteFiles) warningList.push(`not scanned: ${describeIncompleteFile(f)}`);
    const warnings = warningList.length ? warningList : undefined;

    return {
      findings,
      run: {
        name,
        ran: true,
        findings: findings.length,
        ms: Date.now() - started,
        warnings,
        skipped_files: skippedFiles,
        incomplete_files: incompleteFiles.length ? incompleteFiles : undefined,
      },
    };
  }

  /** Run a plain binary, not a Python module: npm, and pip for resolution. */
  private async runCmd(
    cmd: string,
    args: string[],
    cwd?: string,
    timeoutMs?: number,
  ): Promise<{ output: string; error: string; code: number | null; started: boolean }> {
    const startedAt = performance.now();
    this.onVerbose?.('analyze tool launch', { tool: cmd, command: cmd, args, cwd });
    const { output, error, code, started } = await runToolProcess(cmd, cmd, args, cwd, timeoutMs);
    this.onVerbose?.('analyze tool exit', {
      tool: cmd,
      exit_code: code,
      started,
      error: !!error,
      duration_ms: Math.round(performance.now() - startedAt),
      stdout_bytes: Buffer.byteLength(output),
      stderr_bytes: Buffer.byteLength(error),
    });
    return { output, error, code, started };
  }

  async runAllTools(
    filePath: string,
    dirPath: string,
    options: {
      withSecrets?: boolean;
      verifySecrets?: boolean;
      withBandit?: boolean;
      withLinting?: boolean;
      withDependencies?: boolean;
      withAll?: boolean;
      enablePylintHooks?: boolean;
    },
  ): Promise<{ findings: ToolFinding[]; engines: EngineRun[] }> {
    const findings: ToolFinding[] = [];
    const engines: EngineRun[] = [];
    const take = (r: { findings: ToolFinding[]; run: EngineRun }) => {
      findings.push(...r.findings);
      engines.push(r.run);
    };

    if (options.withSecrets || options.withAll) {
      take(await this.runDetectSecrets(filePath || dirPath, options.verifySecrets === true));
    }

    if (options.withBandit || options.withAll) {
      take(await this.runBandit(filePath || dirPath));
    }

    if (options.withLinting || options.withAll) {
      if (filePath?.endsWith('.py') || !filePath) {
        take(await this.runPylint(filePath || dirPath, { enableHooks: options.enablePylintHooks }));
      }
    }

    return { findings, engines };
  }
}
