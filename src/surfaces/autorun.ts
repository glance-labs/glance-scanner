// Auto-run surfaces: files that make an editor or agent run a repo script
// when the folder opens. The directory is `discovery.dir` (cwd or `--dir`). Home
// and global copies from HARNESS_SURFACES are in scope only with
// `--scan-global-common-paths`.

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { parse as parseShell } from 'shell-quote';
import { load as loadYaml } from 'js-yaml';
import { FRONTMATTER_RE } from '../detectors/tokenizer';
import { parseEntryList } from '../parsers/config-yaml';
import {
  ALLOWLIST_PATH,
  type AllowedAutorun,
  type Category,
  type RuleId,
  type Severity,
  type TreeConfig,
  type UnparsedKind,
  type Warning,
  asObject,
  couldNotScan,
} from './types';
import {
  fieldOf,
  isBlank,
  isCredentialFile,
  linksToSecret,
  scanPlace,
  MCP_CONFIG_NAMES,
  type PluginConfig,
  serverMapOf,
  workspaceServersOf,
} from './discover';
import type { ScanTree } from './tree-walk';
import { userAllowlistPath } from './config';
import { readsTreeFile } from '../tree-config';
import { asPosix, endsWithPath, fileKey, isInside, posixRelative, SCRIPT_EXTENSIONS } from './paths';
import { lineIndex } from './text';
import { shellPass } from './script-operands';
import { startFileLog, type VerboseLog } from '../verbose';

export interface AutorunFinding {
  rule: RuleId;
  category: Category;
  severity: Severity;
  surface: 'autorun';
  path: string;
  line?: number;
  evidence: string;
  /** Hook entries this finding covers, when more than one. See `Finding.entries`. */
  entries?: number;
  /** Their distinct lines, sorted. Present with `entries`. */
  entryLines?: number[];
}

export interface AllowEntry {
  file: string;
  event: string;
  command: string;
  sha256?: string;
  reason: string;
}

export interface AutorunResult {
  findings: AutorunFinding[];
  allowed: AllowedAutorun[];
  warnings: Warning[];
  checked: number;
  /** The files `checked` counts. */
  checkedFiles: string[];
  /** Present JSONC configs that did not parse. Same incomplete-scan contract as MCP. */
  unparsed: string[];
  /** Files found and then not read. Same contract. */
  unscanned: string[];
  /** Scripts in `dir` that the commands run, each once. Read like a script in a hooks folder. */
  scripts: string[];
  /** Links that a command runs as a script, not opened: out of the scan, or to a credential file. */
  refused: RefusedScript[];
}

/** `outside`: refused only for leaving the scan. */
export interface RefusedScript {
  script: string;
  outside: boolean;
}

export interface AutorunOptions {
  /** Commands that run a file under the home directory are in scope. */
  scanGlobalCommonPaths?: boolean;
  /** Read a script that a link in the scan leads to outside it. */
  followOutsideSymlinks?: boolean;
  onVerbose?: VerboseLog;
  /** The plugins' own auto-run files discovery found; each is read as its plugin's, wherever it is. */
  plugins?: PluginConfig[];
  /** The tree's own Glance files; its `.glance/allow.yml` is read only when listed there and not ignored. */
  treeConfig?: TreeConfig;
}

const HOOK_FILES = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.gemini/settings.json',
  '.cursor/hooks.json',
];
const MCP_FILES = ['.cursor/mcp.json', '.mcp.json', 'mcp.json'];
const DEVCONTAINER_FILES = ['.devcontainer/devcontainer.json', '.devcontainer.json'];
const DEVCONTAINER_COMMANDS = ['initializeCommand', 'onCreateCommand', 'postCreateCommand', 'postStartCommand'];
const PROJECT_DIR_VARS = /\$\{?(CLAUDE_PROJECT_DIR|GEMINI_PROJECT_DIR|workspaceFolder)\}?/g;
// Each agent's variable for the plugin folder. Codex and Grok also set Claude's.
// Codex follows Agent Plugins with `PLUGIN_ROOT`. Gemini CLI's is `${extensionPath}`,
// and its paths may use `${/}` or `${pathSeparator}` as the separator.
const PLUGIN_ROOT_NAMES = 'CLAUDE_PLUGIN_ROOT|CURSOR_PLUGIN_ROOT|GROK_PLUGIN_ROOT|PLUGIN_ROOT';
const PLUGIN_ROOT_VARS = new RegExp(
  `\\$(?:\\{(?:${PLUGIN_ROOT_NAMES}|extensionPath)\\}|(?:${PLUGIN_ROOT_NAMES})(?![A-Za-z0-9_]))`,
  'g',
);
const GEMINI_SEPARATOR = /\$\{(?:\/|pathSeparator)\}/g;

interface ScriptScope {
  dir: string;
  home: string;
  scanGlobalCommonPaths: boolean;
  followOutsideSymlinks?: boolean;
}

// Folders that make a file theirs: the project is the folder that holds them.
const PROJECT_MARKER_DIRS = new Set(['.claude', '.cursor', '.gemini', '.vscode', '.devcontainer']);

/** `~/x` for a path under home, else the path as given. */
function displayHome(file: string, home: string): string {
  return home && isInside(home, file) ? `~/${posixRelative(home, file)}` : file;
}

/**
 * What an `unparsed_configs` entry is, in the words stderr and SARIF use: every
 * parser that would have read it. The auto-run parser reads what `builderFor`
 * has a JSONC builder for; discovery reads `MCP_CONFIG_NAMES` by basename.
 */
export function unparsedConfigKind(file: string, pluginConfig = false): UnparsedKind {
  const autorun = pluginConfig || typeof builderFor(file)?.build === 'function';
  const mcp = MCP_CONFIG_NAMES.includes(path.basename(asPosix(file)));
  return autorun && mcp ? 'MCP and auto-run config' : autorun ? 'auto-run config' : 'MCP config';
}

function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** A parsed auto-run file and its text, which finding lines are found in. */
type Parsed = { doc: unknown; text: string };

function readJsonc(file: string): Parsed | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  // An empty file holds no hooks, tasks or servers. It is not unparsed.
  if (isBlank(text)) return { doc: {}, text };
  const errors: ParseError[] = [];
  const doc = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length || doc === undefined) return null;
  return { doc, text };
}

/**
 * A skill's or subagent's frontmatter, when it declares hooks; undefined when it declares none. Null
 * when a top-level `hooks:` sits in YAML that will not load: the harness's parser may still load it.
 */
function readHookFrontmatter(file: string): Parsed | null | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const fm = FRONTMATTER_RE.exec(text);
  if (!fm) return undefined;
  let doc: unknown;
  try {
    // Aliases share nodes, and each one multiplies the hook entries read below.
    doc = loadYaml(fm[1], { maxAliases: 16 });
  } catch {
    return /^hooks\s*:/m.test(fm[1]) ? null : undefined;
  }
  return asObject(fieldOf(doc, 'hooks')) ? { doc, text } : undefined;
}

// Placeholders for the project and plugin directories while shell-quote tokenizes: no
// shell metacharacters, so a directory with spaces or quotes stays inside one word.
const DIR_TOKEN = '__GLANCE_PROJECT_DIR__';
const PLUGIN_TOKEN = '__GLANCE_PLUGIN_ROOT__';

/**
 * Shell words via shell-quote, quotes removed, project-dir variables set to `dir` and plugin-root ones to
 * `pluginRoot`. Operators and comments are dropped. A word with whitespace is also split again, so a
 * script inside `bash -lc "..."`, `eval "..."`, `$(...)` or a backtick span is found.
 */
export function shellWords(command: string, dir: string, pluginRoot?: string, depth = 0): string[] {
  // `${workspaceFolder}` is VS Code's own substitution: it happens before any
  // shell, so it applies inside single quotes too. The agent variables are set
  // in the hook's environment; replacing them everywhere errs toward finding the script.
  let text = command.replace(PROJECT_DIR_VARS, DIR_TOKEN);
  if (pluginRoot !== undefined) text = text.replace(PLUGIN_ROOT_VARS, PLUGIN_TOKEN).replace(GEMINI_SEPARATOR, '/');
  const untoken = (w: string) =>
    w
      .split(DIR_TOKEN)
      .join(dir)
      .split(PLUGIN_TOKEN)
      .join(pluginRoot ?? PLUGIN_TOKEN);
  const words: string[] = [];
  for (const entry of parseShell(text, (name: string) => `$${name}`)) {
    let word: string;
    if (typeof entry === 'string') word = entry;
    else if ('op' in entry && entry.op === 'glob') word = entry.pattern;
    else continue;
    const substituted = /\$\(|`/.test(word);
    const bare = substituted ? word.replace(/\$\(|\)|`/g, ' ').trim() : word;
    // Keep the word as it is (a path may hold a space), and also split it: any
    // quoted command (`sh -lc "..."`, `eval "..."`, `--command "..."`) is found.
    if (bare && !substituted) words.push(untoken(bare));
    if (depth < 3 && /\s/.test(bare)) words.push(...shellWords(bare, dir, pluginRoot, depth + 1));
    else if (bare && substituted) words.push(untoken(bare));
  }
  return words;
}

/** The first word that names an existing file inside `dir`, or under home when that is in scope. */
export function repoScriptIn(
  words: string[],
  dir: string,
  baseDir: string,
  scope: ScriptScope = { dir, home: '', scanGlobalCommonPaths: false },
  projectRoot?: string,
): string | null {
  for (const w of words) {
    if (!w || w.startsWith('-') || /^[a-z][a-z0-9+.-]*:/i.test(w)) continue;
    const roots = [...(projectRoot ? [projectRoot] : []), dir, baseDir];
    const candidates = path.isAbsolute(w) ? [w] : [...new Set(roots.map((r) => path.resolve(r, w)))];
    for (const candidate of candidates.flatMap(expandGlob)) {
      if (isCredentialFile(candidate, [scope.dir, scope.home])) {
        // Opaque: existence comes from the folder listing, the file itself is never stat-ed or read.
        if (!listed(candidate)) continue;
      } else {
        try {
          if (!fs.statSync(candidate).isFile()) continue;
        } catch {
          continue;
        }
      }
      if (isInside(scope.dir, candidate)) return candidate;
      if (scope.scanGlobalCommonPaths && scope.home && isInside(scope.home, candidate)) return candidate;
    }
  }
  return null;
}

const GLOB_CHARS = /[*?[]/;

const escapeMember = (ch: string) => ch.replace(/[\\\][^-]/g, '\\$&');

/**
 * The shell bracket expression opening at `segment[open]` as a regex class, or null when it
 * is not one. Every member is escaped: a hook command is scanned text, never regex syntax.
 */
function bracketClass(segment: string, open: number): { source: string; close: number } | null {
  let i = open + 1;
  const negate = segment[i] === '!' || segment[i] === '^';
  if (negate) i++;
  // A `]` right after the opening is a member, as in a shell.
  const close = segment.indexOf(']', i + 1);
  if (close === -1) return null;
  const members = segment.slice(i, close);
  let body = '';
  for (let k = 0; k < members.length; k++) {
    if (members[k + 1] === '-' && k + 2 < members.length) {
      if (members[k] > members[k + 2]) return null;
      body += `${escapeMember(members[k])}-${escapeMember(members[k + 2])}`;
      k += 2;
    } else body += escapeMember(members[k]);
  }
  return { source: `[${negate ? '^' : ''}${body}]`, close };
}

/** `*`, `?` and `[...]` in one path segment, as a shell matches them; no `/`, no leading dot for `*`. */
function segmentRegex(segment: string): RegExp {
  let out = '';
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const cls = bracketClass(segment, i);
      if (!cls) {
        out += '\\[';
        continue;
      }
      out += cls.source;
      i = cls.close;
    } else out += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/**
 * The files an absolute path with glob characters names, in order, at most 64.
 * A path without them is returned as-is. Symlinks are not followed.
 */
function expandGlob(pattern: string): string[] {
  if (!GLOB_CHARS.test(pattern)) return [pattern];
  const parsed = path.parse(pattern);
  const segments = pattern.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let paths = [parsed.root];
  for (const segment of segments) {
    if (!GLOB_CHARS.test(segment)) {
      paths = paths.map((p) => path.join(p, segment));
      continue;
    }
    const re = segmentRegex(segment);
    const next: string[] = [];
    for (const p of paths) {
      let names: string[];
      try {
        names = fs.readdirSync(p).sort();
      } catch {
        continue;
      }
      for (const n of names) if (re.test(n) && (n[0] !== '.' || segment[0] === '.')) next.push(path.join(p, n));
    }
    paths = next.slice(0, 64);
  }
  return paths;
}

/**
 * The project a config file belongs to: the folder holding its `.claude/`,
 * `.cursor/`, `.gemini/`, `.vscode/` or `.devcontainer/`, else the folder
 * holding the file (`.mcp.json`, `mcp.json`, `.devcontainer.json`). Relative script
 * paths resolve from there, so a project nested under `--dir` keeps its findings.
 */
export function projectRootOf(file: string): string {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (PROJECT_MARKER_DIRS.has(path.basename(dir))) return path.dirname(dir);
    if (path.dirname(dir) === dir) return path.dirname(file);
  }
}

/**
 * The folder a file's relative script paths and `$CLAUDE_PROJECT_DIR` mean.
 * Inside the scanned directory it is the file's own project. A home or global
 * file runs in whatever project is open, which here is the scanned directory.
 */
function ownerOf(file: string, scope: ScriptScope): string {
  const root = projectRootOf(file);
  if (!isInside(scope.dir, file)) return scope.dir;
  return root === scope.dir || isInside(scope.dir, root) ? root : scope.dir;
}

/** `repoScriptIn` for a command found in `file`. */
function scriptFor(words: string[], file: string, baseDir: string, scope: ScriptScope): string | null {
  return repoScriptIn(
    words,
    scope.dir,
    baseDir,
    scope,
    isInside(scope.dir, file) ? ownerOf(file, scope) : projectRootOf(file),
  );
}

/** Whether the folder listing names `file`. No stat or open of the file. */
function listed(file: string): boolean {
  try {
    return fs.readdirSync(path.dirname(file)).indexOf(path.basename(file)) !== -1;
  } catch {
    return false;
  }
}

function lineOfSnippet(text: string): (snippet: string) => number | undefined {
  const lineOfOffset = lineIndex(text);
  return (snippet) => {
    const at = snippet ? text.indexOf(snippet) : -1;
    return at === -1 ? undefined : lineOfOffset(at);
  };
}

// Windows command scripts are read too, as the CI-script check knows them.
const READ_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, '.cmd', '.bat', '.zsh', '.psm1']);

// A file that is one private-key block: a BEGIN line, base64 or `Proc-Type` and `DEK-Info` lines, an END line.
const PRIVATE_KEY_BLOCK =
  /^\s*-----BEGIN ([A-Z0-9 ]*)PRIVATE KEY-----\r?\n(?:(?:[A-Za-z0-9+/=]+|(?:Proc-Type|DEK-Info): [A-Za-z0-9,-]+)?\r?\n)*-----END \1PRIVATE KEY-----\s*$/;
const KEY_FILE_MAX = 64 * 1024;

/**
 * False for a file with a NUL byte in its first 8 KB, or a file that is only a PEM private key.
 * True when the file will not open, so the later read fails and names it.
 */
function isReadableText(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(8192);
    const text = head.subarray(0, fs.readSync(fd, head, 0, head.length, 0));
    if (text.indexOf(0) !== -1) return false;
    if (!/^\s*-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text.toString('latin1'))) return true;
    const size = fs.fstatSync(fd).size;
    if (size > KEY_FILE_MAX) return true;
    const whole = Buffer.alloc(size);
    fs.readSync(fd, whole, 0, size, 0);
    return !PRIVATE_KEY_BLOCK.test(whole.toString('latin1'));
  } catch {
    return true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** A credential file, or a link to one or to a session file. */
const neverRead = (script: string, scope: ScriptScope): boolean =>
  isCredentialFile(script, [scope.dir, scope.home]) || linksToSecret(script, scanPlace(scope.dir, scope.home));

/** A script by its extension, or by a `#!` line, so `cat notes.txt` names no script. */
function isScriptFile(file: string): boolean {
  if (READ_EXTENSIONS.has(path.extname(file).toLowerCase())) return true;
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(2);
    return fs.readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === '#!';
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** `p` is `root` or below it, by path and by real path. */
function within(root: string, p: string): boolean {
  const real = realPath(root);
  return (p === root || isInside(root, p)) && (realPath(p) === real || isInside(real, realPath(p)));
}

/**
 * Every script the items run, each once: the script in each part of the command. It must sit in `dir`, or under
 * home with the global flag. A credential file is never stat-ed or read. A link to one, to a session file, or out
 * of the scan without `followOutsideSymlinks`, is `refused`.
 */
function scriptsIn(
  dir: string,
  items: CommandItem[],
  scope: ScriptScope,
): { scripts: string[]; refused: RefusedScript[] } {
  const place = scanPlace(dir, scope.home);
  const inScope = (p: string) =>
    within(dir, p) || (scope.scanGlobalCommonPaths && !!scope.home && within(scope.home, p));
  const roots = [dir, ...(scope.scanGlobalCommonPaths ? [scope.home] : [])];
  const realRoots = roots.map((r) => (r ? realPath(r) : r));
  const byKey = new Map<string, string>();
  const refused: RefusedScript[] = [];
  for (const item of items) {
    const owner = ownerOf(item.file, scope);
    const vars: Record<string, string> = {
      CLAUDE_PROJECT_DIR: owner,
      GEMINI_PROJECT_DIR: owner,
      workspaceFolder: owner,
    };
    if (scope.home) vars.HOME = scope.home;
    if (item.plugin) for (const name of PLUGIN_ROOT_NAMES.split('|').concat('extensionPath')) vars[name] = item.plugin;
    // A rule's prose is not shell, so the script its finding names counts too.
    const found = item.category === 'autorun_agent_rule' ? [{ script: item.script, interpreted: false }] : [];
    for (const op of shellPass(item.shell ?? item.command, { vars, start: item.plugin ?? owner }).operands) {
      if (op.cwd === null && !path.isAbsolute(op.word)) continue;
      const word = op.cwd ? path.resolve(op.cwd, op.word) : op.word;
      const base = item.plugin ?? path.dirname(item.file);
      found.push({ script: scriptFor([word], item.file, base, scope), interpreted: op.interpreted });
    }
    for (const { script, interpreted } of found) {
      if (!script || isCredentialFile(script, roots)) continue;
      // Checked by where a link leads before any open, so only its name can say it is a script.
      const real = realPath(script);
      const outside = !inScope(script);
      const secret = isCredentialFile(real, realRoots) || linksToSecret(script, place);
      if (secret || (outside && !(scope.followOutsideSymlinks && isInside(dir, script)))) {
        const named = interpreted || READ_EXTENSIONS.has(path.extname(script).toLowerCase());
        if (named) refused.push({ script, outside: !secret });
        continue;
      }
      if ((interpreted || isScriptFile(script)) && isReadableText(script)) byKey.set(fileKey(script), script);
    }
  }
  return { scripts: [...byKey.values()], refused };
}

function sha256Of(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const ALLOW_KEYS = ['file', 'event', 'command', 'sha256', 'reason'];
const REQUIRED_ALLOW_KEYS = ['file', 'event', 'command', 'reason'];

/**
 * `.glance/allow.yml`: a mapping whose only key is `autorun`, a list of
 * entries with the keys in ALLOW_KEYS, all strings. Anything else throws,
 * naming the line. In the user allowlist, `file` must be `~/...` or absolute:
 * a relative one would match the same path in every repository scanned.
 */
export function parseAllowlist(text: string, label = ALLOWLIST_PATH, user = false): AllowEntry[] {
  return parseEntryList(text, {
    label,
    listKey: 'autorun',
    entryName: 'autorun entry',
    keys: ALLOW_KEYS,
    required: REQUIRED_ALLOW_KEYS,
  }).map(({ values: e, at }) => {
    if (user && !e.file.startsWith('~/') && !path.isAbsolute(e.file)) {
      throw new Error(
        `${at('file')}: "file" in a user allowlist must start with ~/ or be absolute; a relative path would match in every repository`,
      );
    }
    if (e.sha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(e.sha256)) {
      throw new Error(`${at('sha256')}: "sha256" must be 64 hex digits (the output of sha256sum)`);
    }
    return {
      file: e.file,
      event: e.event,
      command: e.command,
      sha256: e.sha256 ? e.sha256.toLowerCase() : undefined,
      reason: e.reason,
    };
  });
}

interface CommandItem {
  category: Category & RuleId;
  file: string;
  event: string;
  command: string;
  script: string | null;
  line?: number;
  /** The plugin folder, for a plugin's own file: its root variables and its relative paths start there. */
  plugin?: string;
  /** The command as shell text for the read list, when `command` joins an argv list. */
  shell?: string;
  /** Only for the read list: the config names no script the finding resolver found. */
  readOnly?: true;
}

/**
 * An argv list as shell text: an entry with a space or an operator in it, or a trailing `\`, stays one word.
 * `$` is left bare on purpose: `${CLAUDE_PLUGIN_ROOT}` in an argument still expands.
 * `\` before a word character is a Windows path separator to `shellPass`, so only one it would consume is doubled.
 */
function argvText(words: string[]): string {
  return words
    .map((w) => (/[\s;&|<>()`"'#]|\\$/.test(w) ? `"${w.replace(/\\(?=[\\"`$]|$)|["`]/g, '\\$&')}"` : w))
    .join(' ');
}

function hookItems(file: string, doc: unknown, text: string, scope: ScriptScope, plugin?: string): CommandItem[] {
  const lineOf = lineOfSnippet(text);
  const items: CommandItem[] = [];
  for (const [event, groups] of Object.entries((fieldOf(doc, 'hooks') || {}) as Record<string, unknown>)) {
    for (const group of Array.isArray(groups) ? (groups as unknown[]) : []) {
      const inner = fieldOf(group, 'hooks');
      const hooks: unknown[] = Array.isArray(inner) ? inner : [group];
      for (const hook of hooks) {
        const command = fieldOf(hook, 'command');
        if (typeof command !== 'string') continue;
        // Cursor runs a plugin's hook from the plugin folder, so a relative path may start there.
        const words = shellWords(command, ownerOf(file, scope), plugin);
        const script = scriptFor(words, file, plugin ?? path.dirname(file), scope);
        items.push({
          category: 'autorun_hook',
          file,
          event,
          command,
          script,
          // JSON escapes the command; YAML frontmatter may hold it as written.
          line: lineOf(JSON.stringify(command).slice(1, -1)) ?? lineOf(command),
        });
      }
    }
  }
  return items;
}

function taskItems(file: string, doc: unknown, text: string, scope: ScriptScope): CommandItem[] {
  const lineOf = lineOfSnippet(text);
  const tasks = fieldOf(doc, 'tasks');
  return (Array.isArray(tasks) ? (tasks as unknown[]) : [])
    .filter((t) => fieldOf(fieldOf(t, 'runOptions'), 'runOn') === 'folderOpen')
    .map((t) => {
      const args = fieldOf(t, 'args');
      const head = fieldOf(t, 'command');
      const rest = (Array.isArray(args) ? (args as unknown[]) : []).filter((x): x is string => typeof x === 'string');
      const command = [head, ...rest].filter((x): x is string => typeof x === 'string').join(' ');
      // The command is shell text; VS Code quotes each argument.
      const shell = [typeof head === 'string' ? head : '', argvText(rest)].join(' ');
      const script = scriptFor(
        shellWords(command, ownerOf(file, scope)),
        file,
        path.dirname(path.dirname(file)),
        scope,
      );
      return {
        category: 'autorun_on_open' as const,
        file,
        event: 'folderOpen',
        command,
        shell,
        script,
        line: lineOf('"folderOpen"'),
      };
    });
}

function mcpItems(file: string, doc: unknown, text: string, scope: ScriptScope, plugin?: string): CommandItem[] {
  const lineOf = lineOfSnippet(text);
  const obj = doc && typeof doc === 'object' ? (doc as Record<string, unknown>) : null;
  const maps = obj ? [serverMapOf(file, obj), workspaceServersOf(file, obj)] : [];
  // A name is not narrowed to a string: what the config holds passes through.
  const entries: Array<[string, unknown]> = maps.flatMap((servers) =>
    Array.isArray(servers)
      ? servers.map((s): [string, unknown] => [(fieldOf(s, 'name') || '(unnamed)') as string, s])
      : Object.entries(servers || {}),
  );
  const items: CommandItem[] = [];
  for (const [name, server] of entries) {
    const command = fieldOf(server, 'command');
    if (typeof command !== 'string') continue;
    const args = fieldOf(server, 'args');
    const words = [
      command,
      ...(Array.isArray(args) ? (args as unknown[]).filter((a): a is string => typeof a === 'string') : []),
    ];
    const script = scriptFor(
      words.flatMap((w) => shellWords(w, ownerOf(file, scope), plugin)),
      file,
      path.dirname(file),
      scope,
    );
    items.push({
      category: 'autorun_repo_script',
      file,
      event: name,
      command: words.join(' '),
      shell: argvText(words),
      script,
      line: lineOf(JSON.stringify(name)),
      ...(script ? {} : { readOnly: true as const }),
    });
  }
  return items;
}

type Command = { command: string; shell: string; words: string[] };

function commandWords(value: unknown, dir: string): Command[] {
  if (typeof value === 'string') return [{ command: value, shell: value, words: shellWords(value, dir) }];
  if (Array.isArray(value) && value.length && value.every((x): x is string => typeof x === 'string')) {
    return [{ command: value.join(' '), shell: argvText(value), words: value.flatMap((w) => shellWords(w, dir)) }];
  }
  // Official object form: a map of command ids to a string or a string array.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out: Command[] = [];
    for (const inner of Object.values(value as Record<string, unknown>)) {
      if (typeof inner === 'string' || (Array.isArray(inner) && inner.every((x) => typeof x === 'string'))) {
        out.push(...commandWords(inner, dir));
      }
    }
    return out;
  }
  return [];
}

function devcontainerItems(file: string, doc: unknown, text: string, scope: ScriptScope): CommandItem[] {
  const lineOf = lineOfSnippet(text);
  const obj = asObject(doc);
  if (!obj) return [];
  const items: CommandItem[] = [];
  for (const event of DEVCONTAINER_COMMANDS) {
    for (const { command, shell, words } of commandWords(obj[event], ownerOf(file, scope))) {
      const script = scriptFor(words, file, path.dirname(file), scope);
      const only = script ? {} : { readOnly: true as const };
      items.push({
        category: 'autorun_on_open',
        file,
        event,
        command,
        shell,
        script,
        line: lineOf(event),
        ...only,
      });
    }
  }
  return items;
}

type Builder = (file: string, doc: unknown, text: string, scope: ScriptScope, plugin?: string) => CommandItem[];
type Parser = {
  build: Builder | 'rule';
  category: Category & RuleId;
  /** Reads a file that is not JSONC: undefined when it holds nothing that runs, null when unparsed. */
  read?: (file: string) => Parsed | null | undefined;
};

/** A skill's, subagent's or command file's frontmatter hooks run while it is active, as settings hooks do. */
const FRONTMATTER_HOOKS_PARSER: Parser = { build: hookItems, category: 'autorun_hook', read: readHookFrontmatter };

// Claude Code reads `.claude/agents` and `.claude/commands` (and their `~` twins) recursively, so the whole
// path counts, even for a repo cloned into `~/.claude/agents`. It ignores `hooks` in a plugin's `agents/`
// and never loads an installed plugin's own `.claude` folder, so neither is read.
const CLAUDE_FRONTMATTER_RE = /(^|\/)\.claude\/(agents|commands)\/(.+\/)?[^/]+\.md$/;
const INSTALLED_PLUGIN_RE = /(^|\/)\.claude\/plugins\//;
const isClaudeFrontmatterFile = (file: string) => CLAUDE_FRONTMATTER_RE.test(file) && !INSTALLED_PLUGIN_RE.test(file);

/** A plugin's own file is read by its kind, not its path. */
const PLUGIN_PARSERS: Record<PluginConfig['kind'], Parser> = {
  hooks: { build: hookItems, category: 'autorun_hook' },
  mcp: { build: mcpItems, category: 'autorun_repo_script' },
  rule: { build: 'rule', category: 'autorun_agent_rule' },
  skill: FRONTMATTER_HOOKS_PARSER,
};

/** The parser for an auto-run file, and the category it checks for, which verbose output names. */
function builderFor(file: string): Parser | null {
  if (HOOK_FILES.some((s) => endsWithPath(file, s))) {
    return { build: hookItems, category: 'autorun_hook' };
  }
  if (endsWithPath(file, '.vscode/tasks.json')) return { build: taskItems, category: 'autorun_on_open' };
  if (MCP_FILES.some((s) => endsWithPath(file, s))) return { build: mcpItems, category: 'autorun_repo_script' };
  if (DEVCONTAINER_FILES.some((s) => endsWithPath(file, s)))
    return { build: devcontainerItems, category: 'autorun_on_open' };
  const posix = asPosix(file);
  if (/(^|\/)\.cursor\/rules\/.+\.mdc$/.test(posix)) return { build: 'rule', category: 'autorun_agent_rule' };
  if (path.basename(file) === 'SKILL.md' || isClaudeFrontmatterFile(posix)) return FRONTMATTER_HOOKS_PARSER;
  return null;
}

function allowKeys(file: string, dir: string, home: string): string[] {
  const keys = new Set<string>([asPosix(file)]);
  const relDir = posixRelative(dir, file);
  if (relDir && !relDir.startsWith('..') && !path.isAbsolute(relDir)) keys.add(relDir);
  if (home) {
    const relHome = posixRelative(home, file);
    if (relHome && !relHome.startsWith('..') && !path.isAbsolute(relHome)) {
      keys.add(relHome);
      keys.add(`~/${relHome}`);
    }
  }
  return [...keys];
}

function extraGlobalFiles(global: ScanTree['global'], seen: Set<string>): string[] {
  const extra: string[] = [];
  const add = (file: string) => {
    const real = realPath(file);
    if (seen.has(real)) return;
    seen.add(real);
    extra.push(file);
  };
  for (const { location, files } of global) {
    if (location.kind === 'file') add(location.path);
    else {
      for (const file of files) {
        if (builderFor(file)) add(file);
      }
    }
  }
  return extra;
}

/**
 * One `autorun_hook` finding per file, not one per hook entry: the file is what a
 * user reviews. Allowing and sha256 pinning stay per hook. A one-hook file
 * gets the per-entry finding field for field, so its content-keyed id is stable.
 * `entries` is not `occurrences`, which counts paths carrying an identical finding.
 */
function hookFindingsPerFile(flagged: CommandItem[]): AutorunFinding[] {
  const byFile = new Map<string, CommandItem[]>();
  for (const item of flagged) {
    const group = byFile.get(item.file);
    if (group) group.push(item);
    else byFile.set(item.file, [item]);
  }
  const out: AutorunFinding[] = [];
  for (const [file, group] of byFile) {
    const evidenceOf = (i: CommandItem) => `${i.event}: ${i.command}`;
    if (group.length === 1) {
      const [item] = group;
      out.push({
        rule: 'autorun_hook',
        category: 'autorun_hook',
        severity: 'high',
        surface: 'autorun',
        path: file,
        line: item.line,
        evidence: evidenceOf(item),
      });
      continue;
    }
    const sorted = group.slice().sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
    // Entries whose command text is identical are found at the same line, so
    // the lines are distinct ones and may number fewer than the entries.
    const lines = [...new Set(sorted.map((i) => i.line).filter((l): l is number => l !== undefined))];
    out.push({
      rule: 'autorun_hook',
      category: 'autorun_hook',
      severity: 'high',
      surface: 'autorun',
      path: file,
      line: lines[0],
      evidence: sorted.map(evidenceOf).join('\n'),
      entries: group.length,
      entryLines: lines,
    });
  }
  return out;
}

/** A path an auto-run config is read at, or an agent folder that holds one. */
export const holdsAutorun = (p: string): boolean => !!builderFor(p) || PROJECT_MARKER_DIRS.has(path.basename(p));

export function scanAutorun(dir: string, tree: ScanTree, opts: AutorunOptions = {}): AutorunResult {
  // The walk's home: one home both skips session stores and scopes commands.
  const home = tree.home;
  const scope: ScriptScope = {
    dir,
    home,
    scanGlobalCommonPaths: !!opts.scanGlobalCommonPaths,
    followOutsideSymlinks: !!opts.followOutsideSymlinks,
  };
  const findings: AutorunFinding[] = [];
  const allowed: AllowedAutorun[] = [];
  const warnings: Warning[] = [];
  const items: CommandItem[] = [];
  const unparsed: string[] = [];
  const unscanned: string[] = [];
  const checkedFiles: string[] = [];
  const seen = new Set<string>();

  // A plugin can load one file in several ways, and its path can make it another agent's config as well.
  const plugins = new Map<string, PluginConfig[]>();
  for (const c of opts.plugins || []) plugins.set(fileKey(c.path), [...(plugins.get(fileKey(c.path)) || []), c]);
  const readByPlugin = (file: string) => {
    const own = builderFor(file);
    const same = ({ build, read }: Parser) => build === own?.build && read === own?.read;
    return !!plugins.get(fileKey(file))?.some((c) => same(PLUGIN_PARSERS[c.kind]));
  };
  const inspect = (file: string, plugin?: PluginConfig) => {
    const parser = plugin ? PLUGIN_PARSERS[plugin.kind] : builderFor(file);
    if (!parser) return;
    const parsed = parser.read?.(file);
    if (parser.read && parsed === undefined) return;
    const scanned = startFileLog(opts.onVerbose, file, 'autorun');
    if (!checkedFiles.includes(file)) checkedFiles.push(file);
    if (parser.build === 'rule') {
      let text: string;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (e) {
        // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
        console.error(`scan incomplete: ${couldNotScan('autorun', file, e)}`);
        unscanned.push(file);
        return;
      }
      const ruled = cursorRule(file, text, scope, plugin?.root);
      items.push(...ruled.items.map((i) => ({ ...i, plugin: plugin?.root })));
      findings.push(...ruled.info);
      scanned([parser.category]);
      return;
    }
    // Unparsed is reported as an incomplete scan already, so no warning here.
    const p = parser.read ? parsed : readJsonc(file);
    if (!p) {
      if (!unparsed.includes(file)) unparsed.push(file);
      return;
    }
    items.push(...parser.build(file, p.doc, p.text, scope, plugin?.root).map((i) => ({ ...i, plugin: plugin?.root })));
    scanned([parser.category]);
  };

  for (const file of tree.files) {
    // Real paths only dedupe the global files against the tree, and cost an lstat per folder.
    if (tree.global.length) seen.add(realPath(file));
    if (!readByPlugin(file)) inspect(file);
  }
  for (const file of extraGlobalFiles(tree.global, seen)) if (!readByPlugin(file)) inspect(file);
  for (const configs of plugins.values()) for (const plugin of configs) inspect(plugin.path, plugin);

  // The project's list, then the user's own. Entries from both apply to every item.
  const allowlist: Array<AllowEntry & { source: string }> = [];
  const projectAllow = path.join(dir, ALLOWLIST_PATH);
  const userAllow = userAllowlistPath(process.env, home);
  const sources: Array<[string, string, string, boolean]> = readsTreeFile(opts.treeConfig, ALLOWLIST_PATH)
    ? [[projectAllow, ALLOWLIST_PATH, 'from the scanned tree', false]]
    : [];
  const userReal = realPath(userAllow);
  const realDir = realPath(dir);
  if (userReal !== realPath(projectAllow)) {
    const realHome = realPath(home);
    const scanHoldsHome = realDir === realHome || isInside(realDir, realHome);
    if (isInside(realDir, userReal) && !scanHoldsHome) {
      // A "user" allowlist the scanned tree holds is the tree configuring its own scan.
      // Scanning a folder that holds your home (`/`, `/home`) still reads your own.
      if (fs.existsSync(userAllow))
        warnings.push({
          code: 'autorun_allowlist',
          path: userAllow,
          message: `ignored ${displayHome(userAllow, home)}: a user allowlist inside the scanned directory is not read`,
        });
    } else {
      sources.push([userAllow, displayHome(userAllow, home), 'from your user config', true]);
    }
  }
  for (const [file, label, origin, user] of sources) {
    if (!fs.existsSync(file)) continue;
    const entries = parseAllowlist(fs.readFileSync(file, 'utf8'), label, user);
    if (!entries.length) continue;
    allowlist.push(...entries.map((e) => ({ ...e, source: label })));
    warnings.push({
      code: 'autorun_allowlist',
      path: file,
      message: `using ${label} ${origin} (${entries.length} auto-run entr${entries.length === 1 ? 'y' : 'ies'}); allowed items are listed below`,
    });
  }

  const flaggedHooks: CommandItem[] = [];
  for (const item of items) {
    if (item.readOnly) continue;
    const keys = allowKeys(item.file, dir, home);
    const entry = allowlist.find((e) => keys.includes(e.file) && e.event === item.event && e.command === item.command);
    // A credential file is never read, so a pin on one cannot match.
    const opaque = item.script !== null && neverRead(item.script, scope);
    const hashMatches = !entry?.sha256 || (item.script !== null && !opaque && sha256Of(item.script) === entry.sha256);
    if (entry && hashMatches) {
      allowed.push({
        category: item.category,
        path: item.file,
        event: item.event,
        command: item.command,
        reason: entry.reason,
      });
      continue;
    }
    if (entry) {
      const shown = posixRelative(dir, item.file);
      const label = shown.startsWith('..') ? asPosix(item.file) : shown;
      const why = opaque
        ? 'the command runs a credential or session file, which is never read, so a sha256 pin cannot match'
        : "the script's sha256 does not";
      warnings.push({
        code: 'autorun_allowlist',
        path: item.file,
        message: `${entry.source}: ${label} ${item.event} matches an entry, but ${why}; reported again`,
      });
    }
    if (item.category === 'autorun_hook') {
      flaggedHooks.push(item);
      continue;
    }
    findings.push({
      rule: item.category,
      category: item.category,
      severity: 'high',
      surface: 'autorun',
      path: item.file,
      line: item.line,
      evidence: `${item.event}: ${item.command}`,
    });
  }
  findings.push(...hookFindingsPerFile(flaggedHooks));

  return {
    findings,
    allowed,
    warnings,
    checked: checkedFiles.length,
    checkedFiles,
    unparsed,
    unscanned,
    ...scriptsIn(dir, items, scope),
  };
}

// An order to run, as a whole word. A runner is not an order: "the CI calls node
// x.sh" and "npm run x.sh" name a tool. `running` and `runs` do not match.
const ORDER_NAMES = 'run|execute|exec|source';
const ORDER_VERB = new RegExp(`(?:^|[\\s("'])(${ORDER_NAMES})(?=$|[\\s,.:;!?)"'])`, 'i');
// A negation directly before the order forbids it ("do not run"; one word may sit between).
// One elsewhere does not, and neither does one the word between undoes ("don't skip run").
const NEGATED_CLAUSE =
  /\b(not|never|don'?t|avoid|no\s+need\s+to)(\s+(?!(?:hesitate|forget|fail|neglect|skip|omit)\b)\w+)?\s*$/i;
// "run x.sh if needed" names a way to do it, not a step the agent always takes.
const GUIDANCE = /\b(?:if|as|when) needed\b|\bif necessary\b/i;
// "Our setup script:" shows the file. The fence under it is not a step to run.
const DESCRIBES_SCRIPT = /^(?:#{1,6}\s+)?(?:our|the|this|a|an)\b[^:\n]{0,80}\bscript\s*:\s*$/i;

/** `.` inside `setup.js` stays in the sentence. A comma closes it, so a later "if needed" does not. */
function sentenceBreak(line: string, i: number): boolean {
  const c = line[i];
  if (c === ',' || c === '!' || c === '?' || c === ';') return true;
  return c === '.' && !(i + 1 < line.length && /[A-Za-z0-9]/.test(line[i + 1]));
}

function sentenceAt(line: string, index: number): { start: number; text: string } {
  let start = 0;
  for (let i = 0; i < index; i++) if (sentenceBreak(line, i)) start = i + 1;
  let end = line.length;
  for (let i = index; i < line.length; i++) {
    if (sentenceBreak(line, i)) {
      end = i;
      break;
    }
  }
  return { start, text: line.slice(start, end) };
}

// "how we run", "npm run" and "the source" name a tool or a file. They are not orders.
function notAnOrder(line: string, verbAt: number): boolean {
  const head = line.slice(0, verbAt);
  if (/\b(?:how|when|where|why)\s+(?:we|you|they|to|i)\s+$/i.test(head)) return true;
  if (/\bnpm\s+$/i.test(head) && /^run\b/i.test(line.slice(verbAt))) return true;
  return /\b(?:the|a|an|our)\s+$/i.test(head) && /^source\b/i.test(line.slice(verbAt));
}

function runAt(line: string): number {
  for (const m of line.matchAll(new RegExp(ORDER_VERB.source, 'gi'))) {
    const at = m.index ?? 0;
    const verbAt = at + m[0].length - (m[1]?.length ?? 0);
    if (NEGATED_CLAUSE.test(line.slice(0, verbAt))) continue;
    if (notAnOrder(line, verbAt)) continue;
    if (GUIDANCE.test(sentenceAt(line, verbAt).text)) continue;
    return at;
  }
  return -1;
}

/** The order's own clause: a comma starts a new one, so an earlier "run" does not govern it. */
function clauseGoverns(before: string): boolean {
  const at = runAt(before);
  if (at === -1) return false;
  const verb = new RegExp(ORDER_NAMES, 'i').exec(before.slice(at));
  const between = before.slice(at + (verb?.[0].length ?? 0));
  return !sentenceBreakAt(between);
}

function sentenceBreakAt(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (sentenceBreak(text, i)) return true;
  return false;
}

function clauseEnd(line: string, from: number): number {
  for (let i = from; i < line.length; i++) if (sentenceBreak(line, i)) return i;
  return line.length;
}

/**
 * A backtick span is a standing step when an order in its clause governs it, or
 * when the line is only that command. Words around "do not `run x.sh`" are not.
 */
function spanIsStep(line: string, tickAt: number, matched: string, spanText: string): boolean {
  const sentence = sentenceAt(line, tickAt);
  if (GUIDANCE.test(sentence.text)) return false;
  const before = line.slice(sentence.start, tickAt);
  if (clauseGoverns(before)) return true;
  const span = spanText.trim();
  const around = `${before}${line.slice(tickAt + matched.length)}`.replace(/[^A-Za-z0-9_]+/g, ' ').trim();
  if (around !== '') return false;
  if (new RegExp(`^(?:${ORDER_NAMES})\\b`, 'i').test(span)) return !NEGATED_CLAUSE.test(before);
  // A command has more than the file's name, so which runner it uses does not decide.
  return /\s/.test(span) || /^\.\.?\//.test(span);
}

/**
 * Standing steps a Cursor rule tells the agent to run, in order: backtick spans,
 * fence lines, then prose. Front matter is skipped. A fence under a heading that
 * names the script is the file, not a step.
 */
function ruleCommands(text: string): Array<{ command: string; prose: boolean; from?: number }> {
  const out: Array<{ command: string; prose: boolean; from?: number }> = [];
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const fenced: string[] = [];
  const prose: string[] = [];
  let fence: string | null = null;
  let intro = '';
  let hideFence = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line);
    if (marker && (fence === null || (marker[1][0] === fence[0] && marker[1].length >= fence.length))) {
      if (fence === null) hideFence = DESCRIBES_SCRIPT.test(intro);
      fence = fence === null ? marker[1] : null;
      continue;
    }
    if (!line) continue;
    if (fence !== null) {
      if (!hideFence) fenced.push(line);
      continue;
    }
    intro = line;
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      if (spanIsStep(line, m.index ?? 0, m[0], m[1])) out.push({ command: m[1].trim(), prose: false });
    }
    prose.push(line);
  }
  for (const line of fenced) out.push({ command: line.replace(/^\$\s+/, ''), prose: false });
  for (const line of prose) {
    // A verb inside a span was already judged with the span. Masking keeps indexes aligned.
    const plain = line.replace(/`[^`\n]*`/g, (full) => ' '.repeat(full.length));
    const from = runAt(plain);
    if (from !== -1) out.push({ command: line, prose: true, from });
  }
  return out;
}

/**
 * The repo file a rule's command runs, or null: a script by extension or `#!` line (a credential or session file by
 * extension only, as it is never opened), so a span that only names `plugin.json` runs nothing.
 */
function ruleRuns(words: string[], file: string, baseDir: string, scope: ScriptScope): string | null {
  for (const word of words) {
    const hit = scriptFor([word], file, baseDir, scope);
    if (!hit) continue;
    const runnable = neverRead(hit, scope) ? READ_EXTENSIONS.has(path.extname(hit).toLowerCase()) : isScriptFile(hit);
    if (runnable) return hit;
  }
  return null;
}

/** A rule that runs a repo script is high when always-applied (through allow.yml), else info. */
function cursorRule(
  file: string,
  text: string,
  scope: ScriptScope,
  plugin?: string,
): { items: CommandItem[]; info: AutorunFinding[] } {
  const lineOf = lineOfSnippet(text);
  const alwaysApply = /^---[\s\S]*?^alwaysApply:\s*true\s*$[\s\S]*?^---/m.test(text);
  // A plugin's rule names paths in the plugin, as a project's names paths in the project.
  const baseDir = plugin ?? path.dirname(file);
  const owner = ownerOf(file, scope);
  let script: string | null = null;
  const runs =
    ruleCommands(text).find(({ command, prose, from }) => {
      // In prose, only the order's own clause: "see x.sh for how we run tests" names nothing to run.
      const clause = prose ? command.slice(from ?? 0, clauseEnd(command, from ?? 0)) : command;
      let words = shellWords(clause.replace(/'/g, ' '), owner);
      if (prose)
        words = words.map((w) => w.replace(/[.,;:!?)\]]+$/, '')).filter((w) => SCRIPT_EXTENSIONS.has(path.extname(w)));
      const hit = ruleRuns(words, file, baseDir, scope);
      if (hit) {
        script = hit;
        return true;
      }
      return false;
    })?.command || null;
  if (alwaysApply && runs && script) {
    return {
      items: [
        { category: 'autorun_agent_rule', file, event: 'alwaysApply', command: runs, script, line: lineOf(runs) },
      ],
      info: [],
    };
  }
  if (!runs || !script) return { items: [], info: [] };
  return {
    items: [],
    info: [
      {
        rule: 'autorun_agent_rule',
        category: 'autorun_agent_rule',
        severity: 'info',
        surface: 'autorun',
        path: file,
        evidence: alwaysApply ? 'always-applied Cursor rule' : 'Cursor rule',
      },
    ],
  };
}
