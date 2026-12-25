/**
 * Discovery for `surfaces` when no adapter passed `--inventory`: the hand-run
 * path. The real inventory comes from a platform adapter.
 *
 * `discoverSurfaces` walks one directory and matches file names, plus the
 * instruction files in the directories above it up to the repository root.
 * With `scanGlobalCommonPaths` it also checks the named home and global
 * locations in `HARNESS_SURFACES`. It never walks a home directory on its own.
 *
 * The scanned `dir` must exist, or discovery throws. The home and global
 * locations are different: most of them are absent on most machines, and an
 * absent one is not an error and is not reported. The report still states that
 * they were checked, so "I never looked" cannot render the same as a clean machine.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import * as yaml from 'js-yaml';
import { parse as parseShell } from 'shell-quote';
import { parse as parseToml } from 'smol-toml';
import { createTreeListing, type TreeListing } from './listing';
import { CODE_RE, isInside, posixRelative, SCRIPT_EXTENSIONS, TEST_PATH_RE } from './paths';
import { EXTENSION_SETTINGS_DIR, EXTENSIONS_DIR, extensionDisabled, extensionServers } from './desktop-extensions';
import {
  asObject,
  type Inventory,
  type McpServerEntry,
  type InstructionFileEntry,
  couldNotList,
  couldNotScan,
} from './types';
import {
  budgeted,
  HARNESS_WALK_DEPTH,
  NEVER_ENTER,
  PROJECT_SKIP,
  SESSION_STORES,
  sessionStoreOf,
  skipsDir,
  WALK_DEPTH,
} from './walk-limits';

export const INSTRUCTION_FILE_NAMES = [
  'SKILL.md',
  'AGENTS.md',
  // Codex prefers this name over AGENTS.md in the same directory.
  'AGENTS.override.md',
  'CLAUDE.md',
  // Claude Code's gitignored project overlay. Grok reads it too.
  'CLAUDE.local.md',
  'GEMINI.md',
  // Cursor's legacy project rules, from before .cursor/rules. Still loaded.
  '.cursorrules',
  // Grok CLI 0.x. Grok Build's current instructions are AGENTS.md.
  'GROK.md',
  // Grok Build reads these beside AGENTS.md and CLAUDE.md.
  'AGENT.md',
  'Agents.md',
  'Claude.md',
  // Hermes identity, loaded into the system prompt from ~/.hermes/SOUL.md.
  'SOUL.md',
  // Hermes project instructions. Highest priority, ahead of AGENTS.md.
  // Hermes loads the nearest one from the working directory up to the
  // repository root, so both are also in PARENT_INSTRUCTION_NAMES.
  '.hermes.md',
  'HERMES.md',
  // Hermes also takes the lowercase names. Walk only: agents.md, Agents.md,
  // AGENTS.md and AGENTS.MD are the same file on a case-insensitive disk,
  // and so are claude.md, Claude.md, CLAUDE.md and CLAUDE.MD.
  'agents.md',
  'claude.md',
  'SYSTEM.md',
  // Pi appends this to its system prompt. It does not replace SYSTEM.md.
  'APPEND_SYSTEM.md',
  // Pi also takes AGENTS.MD and CLAUDE.MD. Read by the walk only: on a
  // case-insensitive disk a lookup by name would find AGENTS.md again.
  'AGENTS.MD',
  'CLAUDE.MD',
  'PROMPT.md',
  'INSTRUCTIONS.md',
  // Goose. Not markdown. The file is the instruction, the way CLAUDE.md is.
  '.goosehints',
  // Hermes plugin manifest. Its description reaches the model, so it is an
  // instruction file. MCP blocks inside it are YAML and are not parsed here.
  'plugin.yaml',
  // Hook commands: Cursor's .cursor/hooks.json, Codex's beside config.toml,
  // and a Claude or Codex plugin's hooks/hooks.json. Not instructions, but
  // the instruction-file rules read a command for exfiltration and secrets.
  'hooks.json',
];

/**
 * Which key holds the server map, and so how each entry is shaped.
 * `mcpServers` is also `mcp_servers`, in JSON, TOML (Codex, Grok) and YAML
 * (Hermes). OpenCode's `mcp` entries put the command and its arguments in one
 * array. goose `extensions` use `cmd`, `envs` and `uri`. VS Code's `servers`
 * entries have the `mcpServers` shape. A Claude Desktop extension's `mcpb`
 * manifest holds one server, in `server.mcp_config`.
 */
type McpDialect = 'mcpServers' | 'opencode' | 'goose' | 'vscode' | 'mcpb';

/** Order `serverMapOf` is asked in. The first key present in a group is the map. */
export const MCP_DIALECTS: McpDialect[] = ['mcpServers', 'opencode', 'goose', 'vscode'];

export const SERVER_KEYS: Record<McpDialect, string[]> = {
  mcpServers: ['mcpServers', 'mcp_servers'],
  opencode: ['mcp'],
  goose: ['extensions'],
  vscode: ['servers'],
  mcpb: [],
};

/** MCP config filenames read wherever the walk finds them. */
const MCP_CONFIGS: Record<string, McpDialect> = {
  '.mcp.json': 'mcpServers',
  'mcp.json': 'mcpServers',
  'mcp_servers.json': 'mcpServers',
  // Antigravity. Same `mcpServers` object as the others. Remote entries use
  // `serverUrl` (and `url` still works); `parseMcpConfig` accepts both.
  'mcp_config.json': 'mcpServers',
  'claude_desktop_config.json': 'mcpServers',
  'settings.json': 'mcpServers',
  // Claude Code's project-local overlay. Same `mcpServers` object as
  // settings.json. Listed by name, not only by the ~/.claude path, so a
  // directory walk and any other harness that uses this filename are read too.
  'settings.local.json': 'mcpServers',
  // Claude Code's user-scope servers. It sits at `$HOME/.claude.json`, beside
  // `~/.claude/` and not in it, so a scan of `~/.claude` alone misses it.
  '.claude.json': 'mcpServers',
  // Project root, and ~/.config/opencode. A `.jsonc` file is the same config.
  'opencode.json': 'opencode',
  'opencode.jsonc': 'opencode',
  // A Gemini CLI extension's manifest. Same `mcpServers` object as
  // settings.json.
  'gemini-extension.json': 'mcpServers',
};

export const MCP_CONFIG_NAMES = Object.keys(MCP_CONFIGS);

/**
 * Files that exist only to hold MCP servers: one that parses with no server map
 * we know is reported unrecognized, not scanned clean. A settings file holds much
 * else, so there it stays quiet. `mcp.json` is a common name, so it counts only
 * where a harness reads it: a table row, or Pi's project `.pi` folder.
 */
const MCP_ONLY_CONFIGS = ['.mcp.json', 'mcp_servers.json', 'mcp_config.json'];

function isMcpOnlyConfig(file: string, row: HarnessSurface | undefined): boolean {
  const base = path.basename(file);
  if (base !== 'mcp.json') return MCP_ONLY_CONFIGS.indexOf(base) !== -1;
  return !!row || path.basename(path.dirname(file)) === '.pi';
}

/** Keys that describe the file, not a server. */
function contentKeys(doc: Record<string, unknown>): string[] {
  return Object.keys(doc).filter((k) => k !== '$schema');
}

/**
 * The `servers` map, beside `mcpServers`, that VS Code reads in `.vscode/mcp.json`
 * and Visual Studio also in `.vs/`, `.cursor/` and `.mcp.json`. Null when absent.
 */
export function workspaceServersOf(file: string, doc: Record<string, unknown>): Record<string, unknown> | null {
  const base = path.basename(file);
  const ide = base === 'mcp.json' && ['.vscode', '.vs', '.cursor'].includes(path.basename(path.dirname(file)));
  if (!ide && base !== '.mcp.json') return null;
  // A flat `.mcp.json` may name one server `servers`: that is a server, not a map.
  if (looksLikeServer(doc.servers)) return null;
  return asObject(doc.servers);
}

/** A server entry as a flat `.mcp.json` holds it: a command or an endpoint. */
function looksLikeServer(v: unknown): boolean {
  const o = asObject(v);
  return !!o && (typeof o.command === 'string' || typeof o.url === 'string');
}

/**
 * The server map a config holds, or null when it holds none we know. A
 * Claude Code plugin may drop the `mcpServers` wrapper and put its servers at
 * the top level of `.mcp.json`
 * (https://code.claude.com/docs/en/plugins/components#mcp-servers).
 */
export function serverMapOf(
  file: string,
  doc: Record<string, unknown>,
  dialect: McpDialect = 'mcpServers',
): Record<string, unknown> | unknown[] | null {
  for (const k of SERVER_KEYS[dialect]) {
    const map = doc[k];
    if (Array.isArray(map)) return map;
    const obj = asObject(map);
    if (obj) return obj;
  }
  if (path.basename(file) !== '.mcp.json') return null;
  const names = contentKeys(doc);
  // An empty document is no servers either way.
  if (!names.every((n) => looksLikeServer(doc[n]))) return null;
  const flat: Record<string, unknown> = {};
  for (const n of names) flat[n] = doc[n];
  return flat;
}

function isGeminiSettings(file: string): boolean {
  return path.basename(file) === 'settings.json' && file.split(path.sep).indexOf('.gemini') !== -1;
}

/**
 * Gemini CLI's `mcp.serverCommand`, split the way Gemini splits it (with
 * shell-quote), as the server Gemini starts under the name `mcp`. Gemini
 * refuses a command holding a shell operator and starts nothing, so neither
 * does this.
 */
function geminiServerCommand(file: string, doc: Record<string, unknown>): { command: string; args: string[] } | null {
  const raw = isGeminiSettings(file) ? asObject(doc.mcp)?.serverCommand : undefined;
  if (typeof raw !== 'string') return null;
  const words = parseShell(raw, (name: string) => `$${name}`);
  if (!words.length || !words.every((w) => typeof w === 'string')) return null;
  return { command: words[0] as string, args: words.slice(1) as string[] };
}

/**
 * Gemini CLI: `url` is an SSE endpoint and `httpUrl` is streamable HTTP.
 * Everywhere else, `url` is the ordinary remote endpoint and stays `http`
 * unless the entry names a transport. Antigravity's name for that endpoint
 * is `serverUrl`. An explicit `transport` or `type` always wins.
 */
function transportFor(file: string, v: Record<string, unknown>, url: string | null): string {
  if (v.transport || v.type) return (v.transport || v.type) as string;
  if (!url) return 'stdio';
  if (isGeminiSettings(file) && v.url && !v.httpUrl && !v.serverUrl) return 'sse';
  return 'http';
}

/** A config file's document, by extension. Throws when the text is not that format. */
export function parseDocument(file: string, text: string): unknown {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.toml') return parseToml(text);
  if (ext === '.yaml' || ext === '.yml') {
    // js-yaml 5 throws on an empty stream; v4 returned undefined. An empty
    // config is not unparsed.
    const docs = yaml.loadAll(text);
    if (docs.length === 0) return undefined;
    if (docs.length > 1) throw new Error('expected a single YAML document');
    return docs[0];
  }
  // An empty or whitespace-only file holds nothing, as an empty YAML stream
  // does above. It is not unparsed.
  if (isBlank(text)) return undefined;
  const errors: ParseError[] = [];
  const doc = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error('not JSONC');
  return doc;
}

/** No text but whitespace: an empty config, which holds no servers or hooks. */
export function isBlank(text: string): boolean {
  return text.trim() === '';
}

/** `v?.[key]` for a parsed value: undefined unless `v` is an object or an array. */
export function fieldOf(v: unknown, key: string): unknown {
  return v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;
}

/** YAML and TOML values need not be strings. The rules read env values as text. */
function stringValues(v: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'string' ? x : JSON.stringify(x);
  return out;
}

/**
 * Pull MCP server entries out of a config: a dict (`{name: {...}}`) or a list of
 * `{name, ...}`. JSON goes through `jsonc-parser`, since Gemini and Pi allow
 * comments; TOML and YAML use their own parsers (ADR 0002). A file that does not
 * parse is `unparsed`; see `MCP_ONLY_CONFIGS` for `unrecognized`.
 */
function parseMcpConfig(
  file: string,
  dialect: McpDialect,
  mcpOnly: boolean,
): { entries: McpServerEntry[]; state: 'read' | 'unparsed' | 'unrecognized'; hooks: boolean } {
  let doc: Record<string, unknown> | null;
  try {
    const text = fs.readFileSync(file, 'utf8');
    // An empty file is read, with nothing in it: not unparsed, and not an
    // MCP-only file with no server map either.
    if (isBlank(text)) return { entries: [], state: 'read', hooks: false };
    doc = asObject(parseDocument(file, text));
  } catch {
    return { entries: [], state: 'unparsed', hooks: false };
  }
  if (!doc) return { entries: [], state: mcpOnly ? 'unrecognized' : 'read', hooks: false };

  // Values are not narrowed to strings: what a config holds passes through.
  const asEntry = (name: string, raw: unknown): McpServerEntry => {
    const v = asObject(raw) || {};
    // OpenCode: `command: ["npx", "-y", "pkg"]`.
    const line = Array.isArray(v.command) ? v.command.map(String) : null;
    const url = (v.url || v.serverUrl || v.httpUrl || v.uri || null) as string | null;
    const env = asObject(v.env) || asObject(v.envs) || asObject(v.environment);
    const headers = asObject(v.headers) || asObject(v.http_headers);
    return {
      source: file,
      name,
      transport: transportFor(file, v, url),
      command: line ? line[0] || null : ((v.command || v.cmd || null) as string | null),
      args: (line ? line.slice(1) : []).concat(Array.isArray(v.args) ? v.args.map(String) : []),
      url,
      env_keys: env ? Object.keys(env) : [],
      // The discovery path reads the config directly, so it sees inline values
      // and passes them through. An adapter that hashes instead should send
      // `env_values_hashed` and omit `env`.
      env: env ? stringValues(env) : null,
      headers: headers ? stringValues(headers) : null,
    };
  };

  let out: McpServerEntry[] = [];
  const map = dialect === 'mcpb' ? extensionServers(file, doc) : serverMapOf(file, doc, dialect);
  const maps = dialect === 'mcpServers' ? [map, workspaceServersOf(file, doc)] : [map];
  for (const m of maps) {
    if (Array.isArray(m)) {
      for (const v of m) out.push(asEntry((asObject(v)?.name || '(unnamed)') as string, v));
    } else if (m) {
      for (const name of Object.keys(m)) out.push(asEntry(name, m[name]));
    }
  }
  // Claude Code's local scope, its default: `claude mcp add` writes the server
  // under the project's entry in ~/.claude.json. The name carries the project,
  // so one server name in two projects is two entries.
  if (path.basename(file) === '.claude.json') {
    const projects = asObject(doc.projects) || {};
    for (const project of Object.keys(projects)) {
      const servers = asObject(asObject(projects[project])?.mcpServers) || {};
      for (const name of Object.keys(servers)) out.push(asEntry(`local:${project}:${name}`, servers[name]));
    }
  }
  // Gemini assigns this over any `mcpServers.mcp`, so that entry never runs.
  const geminiServer = geminiServerCommand(file, doc);
  if (geminiServer) out = out.filter((e) => e.name !== 'mcp').concat(asEntry('mcp', geminiServer));
  // Claude and Gemini settings, and Codex config.toml, carry hook entries.
  const hooks = !!doc.hooks && typeof doc.hooks === 'object' && Object.keys(doc.hooks).length > 0;
  // VS Code's and Visual Studio's `servers` map is known. It is read in VS
  // Code's user folder and in the files `workspaceServersOf` names.
  const vscodeServers = !!asObject(doc.servers);
  const recognized = !mcpOnly || !!map || hooks || vscodeServers || contentKeys(doc).length === 0;
  return { entries: out, state: recognized ? 'read' : 'unrecognized', hooks };
}

/** A walk in progress: its root, and the harness tree it is inside. The directory walk starts with no row. */
interface Walked {
  root: string;
  row?: HarnessSurface;
  /** Every text file here is an instruction file, not only the named ones. */
  text?: boolean;
  /** Below a plugin root that holds a plugin: its manifest, a marker or a bundled folder. */
  inPlugin?: boolean;
  /** Inside a skill folder, one holding `SKILL.md`: read whole, at any depth. */
  skill?: boolean;
  /** The root of the plugin this is in, and whether that plugin is Cursor's. */
  plugin?: string;
  cursor?: boolean;
  /** Inside a Cursor plugin's rules folder, where a `.mdc` file is an auto-run rule. */
  rules?: boolean;
  /** Read the file as this MCP dialect: a manifest's `mcpServers` path. */
  mcp?: McpDialect;
  /** Inside a folder in the row's `archivedChildren`. */
  archived?: boolean;
  /** The folder holding the `SKILL.md` that made this a skill, unless that file is a link. */
  skillRoot?: string;
}

/**
 * A walk entering a harness tree. A skills, rules, agents, commands, hooks
 * or memories folder is read whole: instructions are not only in `SKILL.md`,
 * and not only in markdown. A plugins folder also holds the plugin's code, so
 * only its named files are read, and the folders in `PLUGIN_TEXT_DIRS`.
 */
function enterTree(root: string, row: HarnessSurface): Walked {
  return { root, row, text: !isPluginTree(row) };
}

/**
 * Folders inside a plugin that a harness loads as skills, agents, commands
 * and rules, the hook scripts a plugin's `hooks/hooks.json` runs, and
 * Claude Code's saved workflows and output styles.
 */
const PLUGIN_TEXT_DIRS = ['skills', 'agents', 'commands', 'hooks', 'rules', 'workflows', 'output-styles'];
/** VS Code's folder of the prompt folders in `COPILOT_TEXT_DIRS`, at a plugin root. */
const COPILOT_DIR = 'com.github.copilot';
const COPILOT_TEXT_DIRS = ['agents', 'commands', 'rules', 'hooks'];

/**
 * A plugin root is where `PLUGIN_TEXT_DIRS` are read; a `commands/` deeper in
 * the plugin is its code. The manifest is optional in Claude Code and Grok, so a
 * root is a folder holding a manifest (at any depth: a plugin can bundle
 * another), an install spot, or a folder holding a file only a plugin root has,
 * unless already inside a plugin. Codex needs a manifest.
 */
const PLUGIN_MANIFESTS = [
  ['.claude-plugin', 'plugin.json'],
  ['.cursor-plugin', 'plugin.json'],
  ['.codex-plugin', 'plugin.json'],
  ['.grok-plugin', 'plugin.json'],
  // VS Code's: its own, and the legacy one.
  ['.github', 'plugin', 'plugin.json'],
  ['.plugin', 'plugin.json'],
  ['plugin.json'],
  ['plugin.yaml'],
];
const PLUGIN_ROOT_MARKERS = [['.mcp.json'], ['.lsp.json'], ['hooks', 'hooks.json']];

/**
 * What makes a folder in the directory walk a plugin, read like an installed
 * one: an agent's manifest, or an agent's `hooks/hooks.json`. A bare
 * `.mcp.json`, `plugin.json` or `plugin.yaml` is too common a name on its own,
 * and so is VS Code's legacy `.plugin/plugin.json`.
 */
const CLONED_PLUGIN_MARKERS = [
  ['.claude-plugin', 'plugin.json'],
  ['.cursor-plugin', 'plugin.json'],
  ['.codex-plugin', 'plugin.json'],
  ['.grok-plugin', 'plugin.json'],
  ['.antigravity-plugin', 'plugin.json'],
  ['.github', 'plugin', 'plugin.json'],
  ['gemini-extension.json'],
];

/** An agent's hook command: `{command}`, or Claude's `{hooks: [{command}]}` group. */
function isHookEntry(v: unknown): boolean {
  const inner = fieldOf(v, 'hooks');
  if (Array.isArray(inner)) return inner.some(isHookEntry);
  return typeof fieldOf(v, 'command') === 'string';
}

/**
 * A hook file in the shape the agents share: `hooks` maps each event to an array,
 * and one entry runs a command. Laravel Voyager's `hooks/hooks.json` maps names to objects.
 */
export function isAgentHookConfig(doc: unknown): boolean {
  const hooks = asObject(fieldOf(doc, 'hooks'));
  if (!hooks) return false;
  const events = Object.values(hooks);
  return events.every(Array.isArray) && events.some((e) => (e as unknown[]).some(isHookEntry));
}

function holdsAgentHooks(dir: string, refuses: Visit['refuses']): boolean {
  const file = path.join(dir, 'hooks', 'hooks.json');
  try {
    if (!fs.statSync(file).isFile()) return false;
    return !refuses(file) && isAgentHookConfig(parseDocument(file, fs.readFileSync(file, 'utf8')));
  } catch {
    return false;
  }
}

/** A root `plugin.json` counts with one of these `$schema`s: Agent Plugins, and Antigravity's own. */
const PLUGIN_SCHEMAS = ['https://agent-plugins.org/schemas/', 'https://antigravity.google/schemas/'];

/** The directory walk reads a plugin it finds as a plugins folder that holds only that plugin. */
const CLONED_PLUGIN: HarnessSurface = { harness: 'plugin', root: 'project', rel: [], kind: 'tree' };

function isClonedPlugin(dir: string, entries: fs.Dirent[], refuses: Visit['refuses']): boolean {
  if (AGENT_HOMES.has(path.basename(dir).toLowerCase())) return false;
  // The listing picks the candidates and a stat decides, so case follows the disk.
  const names = new Set(entries.map((e) => e.name.toLowerCase()));
  const has = (m: string[]) => names.has(m[0].toLowerCase()) && holdsAny(dir, [m]);
  // Hermes needs plugin.yaml and the __init__.py that registers it. Helm has no __init__.py.
  const hermes = has(['plugin.yaml']) && has(['__init__.py']);
  const hooks = names.has('hooks') && holdsAgentHooks(dir, refuses);
  return CLONED_PLUGIN_MARKERS.some(has) || hermes || hooks || (has(['plugin.json']) && hasPluginSchema(dir, refuses));
}

function hasPluginSchema(dir: string, refuses: Visit['refuses']): boolean {
  const file = path.join(dir, 'plugin.json');
  try {
    // Many tools have a `plugin.json`, so one linked out of the scan is not known to be an agent's.
    if (refuses(file, true)) return false;
    const schema = asObject(JSON.parse(fs.readFileSync(file, 'utf8')))?.$schema;
    return typeof schema === 'string' && PLUGIN_SCHEMAS.some((p) => schema.startsWith(p));
  } catch {
    return false;
  }
}

/**
 * Where each plugins tree installs a plugin, below the tree's root. Every
 * plugins folder holds `<name>/`, and Grok also loads one from Claude's
 * `~/.claude/plugins/<name>/`. Claude Code and Codex keep installed copies
 * in `cache/<marketplace>/<plugin>/<version>/`, and Grok in
 * `marketplaces/<marketplace>/<name>/`, and VS Code in `<marketplace>/<name>/`.
 */
function installSpot(dir: string, walked: Walked): 'none' | 'spot' | 'version' {
  const relative = path.relative(walked.root, dir);
  if (walked.row === CLONED_PLUGIN) return relative ? 'none' : 'spot';
  if (!walked.row || !relative) return 'none';
  const rel = relative.split(path.sep);
  const matches = (spot: string[]) => spot.length === rel.length && spot.every((t, i) => t === '*' || t === rel[i]);
  if (walked.row.root === 'claude-plugins' || walked.row.harness === 'codex') {
    if (matches(['cache', '*', '*', '*'])) return 'version';
    return matches(['*']) ? 'spot' : 'none';
  }
  if (walked.row.harness === 'vscode' && matches(['*', '*'])) return 'spot';
  return matches(['*']) || matches(['marketplaces', '*', '*']) ? 'spot' : 'none';
}

function holdsAny(dir: string, files: string[][]): boolean {
  return files.some((m) => {
    try {
      return fs.statSync(path.join(dir, ...m)).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * Whether `dir` is a plugin root, and whether it holds a plugin, which can be a skill too. An install spot can be
 * a container (Claude's `cache/`, a `local/` folder) with no plugin of its own, and a loose README or LICENSE does
 * not make it one. A Claude cache `<version>/` always holds a plugin.
 */
function pluginRootAt(
  dir: string,
  walked: Walked,
  entries: fs.Dirent[],
  leadsToFolder: Visit['leadsToFolder'],
): { root: boolean; plugin: boolean; inPlugin: boolean } {
  const manifest = holdsAny(dir, PLUGIN_MANIFESTS);
  const marker = !walked.inPlugin && holdsAny(dir, PLUGIN_ROOT_MARKERS);
  const spot = installSpot(dir, walked);
  const root = manifest || marker || spot !== 'none';
  const bundled = entries.filter((e) => PLUGIN_TEXT_DIRS.indexOf(e.name) !== -1 || e.name === COPILOT_DIR);
  const own = root && (manifest || marker || spot === 'version' || bundled.some((e) => e.isDirectory()));
  // A link alone does not make what is below part of this plugin, so a plugin inside it is still found.
  const plugin = own || (root && bundled.some((e) => leadsToFolder(path.join(dir, e.name))));
  return { root, plugin, inPlugin: own || !!walked.inPlugin };
}

const CREDENTIAL_NAMES = ['auth.json', '.credentials.json', '.env'];
// SSH keys by default name, with each `.pub` file.
const SSH_KEY_NAMES = ['id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'id_ecdsa_sk', 'id_ed25519_sk'].flatMap((n) => [
  n,
  `${n}.pub`,
]);
// `.env.*` files.
const CREDENTIAL_PREFIXES = ['.env.'];
// A `.ssh` folder below a root (the scanned folder or home).
const CREDENTIAL_DIRS = ['.ssh'];
// Folders whose files are credentials wherever they sit: a Claude Desktop
// extension's settings hold the keys typed into its `userConfig`.
const CREDENTIAL_PARENTS = [EXTENSION_SETTINGS_DIR.toLowerCase()];

// Credential files are never opened: a finding on one fires on every machine.
// A `.ssh` folder counts only below one of `roots`. In any case: a disk may ignore it.
export function isCredentialFile(file: string, roots: readonly string[] = []): boolean {
  const base = path.basename(file).toLowerCase();
  if (CREDENTIAL_NAMES.includes(base) || SSH_KEY_NAMES.includes(base)) return true;
  if (CREDENTIAL_PREFIXES.some((p) => base.startsWith(p))) return true;
  if (CREDENTIAL_PARENTS.includes(path.basename(path.dirname(file)).toLowerCase())) return true;
  for (const root of roots) {
    const rel = root ? path.relative(root, file) : '';
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    return path
      .dirname(rel)
      .split(/[\\/]/)
      .some((part) => CREDENTIAL_DIRS.includes(part.toLowerCase()));
  }
  return false;
}

/**
 * Text, judged the way git does: no NUL byte in the first 8 KB. A file that will
 * not open counts as text, so its read fails in the scan and is named there.
 */
function isTextFile(file: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(8192);
    return head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)).indexOf(0) === -1;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** True when `p` ends with the path segments `tail`. A `*` segment matches any one name. */
function endsWithPath(p: string, tail: readonly string[]): boolean {
  const parts = path.resolve(p).split(path.sep).slice(-tail.length);
  return parts.length === tail.length && tail.every((t, i) => t === '*' || t === parts[i]);
}

/**
 * Whether a file with an instruction-file name is one where the walk found it; a file
 * the table names outright always is. `plugin.yaml` counts at
 * `<plugins>/<name>/plugin.yaml` for a plugins tree in `HARNESS_SURFACES` (Helm
 * uses the name elsewhere). `SOUL.md`, Hermes identity, counts in a directory
 * named like the Hermes home, and at the top of the scanned directory.
 */
function instructionAllowed(file: string, walked?: Walked): boolean {
  const base = path.basename(file);
  if (INSTRUCTION_FILE_NAMES.indexOf(base) === -1) return false;
  if (!walked) return true;
  const dir = path.dirname(file);
  if (base === 'plugin.yaml') {
    const pluginsDir = path.dirname(dir);
    if (walked.row && isPluginTree(walked.row) && path.resolve(pluginsDir) === path.resolve(walked.root)) return true;
    // And at the top of a plugin the directory walk found.
    if (walked.row === CLONED_PLUGIN && path.resolve(dir) === path.resolve(walked.root)) return true;
    return PLUGIN_DIRS.some((segments) => endsWithPath(pluginsDir, segments));
  }
  if (base === 'SOUL.md') {
    return endsWithPath(dir, ENV_ROOTS.hermes.dir) || (!walked.row && path.resolve(dir) === path.resolve(walked.root));
  }
  return true;
}

export interface CheckedLocation {
  path: string;
  kind: 'file' | 'tree';
  found: boolean;
  /** Direct children this tree does not load. Present only when the row has some. */
  skipChildren?: readonly string[];
}

/** Whether the home and global locations were consulted, and what each held. */
export type GlobalCommonPaths = { checked: false } | { checked: true; locations: CheckedLocation[] };

export interface Discovery {
  /** The directory that was walked, resolved. Every directory-scoped check takes this. */
  dir: string;
  /** The walk covered the whole home directory, not a project. */
  dir_is_home: boolean;
  inventory: Inventory;
  global_common_paths: GlobalCommonPaths;
  /**
   * Directories the walk reached and could not list, sorted. What they hold
   * went unread, so the scan is incomplete. Omitted when there are none. Set
   * by the walk only: an inventory names files, and carries no such list.
   */
  unscanned_dirs?: string[];
  /** Links an agent loads as a surface, not read for where they lead, sorted. Omitted when there are none. */
  unscanned_files?: string[];
  /** Paths reached through a link whose file was read before by another path: `scanSurfaces` keeps what each adds. */
  relinked?: string[];
  /** Hook files, MCP configs, Cursor rules and skills of the plugins the walk found, for the auto-run check. */
  plugin_configs?: PluginConfig[];
  /** Skill folders and plugin roots the walk entered, sorted. */
  bundle_roots?: string[];
  /** With `followOutsideSymlinks`, each path read that leads out of `dir`. */
  followed_outside?: string[];
}

/** A plugin's `SKILL.md`, or a command file under its `commands/`: both take a skill's frontmatter. */
function isPluginFrontmatterFile(file: string, root: string): boolean {
  if (path.basename(file) === 'SKILL.md') return true;
  const rel = path.relative(root, file).split(path.sep);
  return rel[0] === 'commands' && file.endsWith('.md');
}

/** A plugin's own auto-run file, and the plugin root its commands resolve from. */
export interface PluginConfig {
  path: string;
  kind: 'hooks' | 'mcp' | 'rule' | 'skill';
  root: string;
}

export interface DiscoveryOptions {
  /** The directory to walk. A relative path resolves from the working directory. */
  dir: string;
  /** Also check the home and global locations in `HARNESS_SURFACES`. */
  scanGlobalCommonPaths?: boolean;
  /** Read what a project link leads to outside `dir`, where an agent loads the link. */
  followOutsideSymlinks?: boolean;
  /** `dir` is a clone, whose links out of it can only lead to this machine's files. */
  cloned?: boolean;
  home?: string;
  /** Where a relative home override resolves from. Defaults to the working directory. */
  cwd?: string;
  platform?: string;
  /** Environment to read home overrides from. Defaults to `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The scan's listing, shared with the auto-run walk. A new one when not given. */
  listing?: TreeListing;
}

/**
 * Directories an environment variable can move, and where each one sits
 * under the home directory by default. `PI_CODING_AGENT_DIR` moves the agent
 * directory only. `CLAUDE_CODE_PLUGIN_CACHE_DIR` moves the plugins root, not
 * its `cache/` subdirectory.
 */
const ENV_ROOTS = {
  codex: { env: 'CODEX_HOME', dir: ['.codex'] },
  grok: { env: 'GROK_HOME', dir: ['.grok'] },
  hermes: { env: 'HERMES_HOME', dir: ['.hermes'] },
  pi: { env: 'PI_CODING_AGENT_DIR', dir: ['.pi', 'agent'] },
  config: { env: 'XDG_CONFIG_HOME', dir: ['.config'] },
  'claude-plugins': { env: 'CLAUDE_CODE_PLUGIN_CACHE_DIR', dir: ['.claude', 'plugins'] },
} as const;

type EnvRoot = keyof typeof ENV_ROOTS;
type GlobalRoot = 'home' | 'claude-desktop' | 'goose' | 'vscode-user' | EnvRoot;

/**
 * The value of a home override, resolved. An empty value leaves the default.
 * `~` expands against `home`. A relative value is resolved from `cwd`. The
 * directory does not have to exist: absence is reported, the same as a
 * missing default.
 */
function resolveOverride(raw: string | undefined, fallback: string, home: string, cwd: string): string {
  const value = (raw || '').trim();
  if (!value) return fallback;
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.resolve(home, value.slice(2));
  return path.resolve(cwd, value);
}

/**
 * One row per place a harness loads a surface. A list, not a walk of home: a file
 * that looks like a skill is not a surface; what an agent loads is. Only named
 * subdirectories are entered, because `~/.claude` also holds credentials and
 * transcripts, and filename matching is one added name away from quoting them.
 *
 * With `scanGlobalCommonPaths`, every row with a global root is a location to
 * check. During any walk, a path whose trailing segments match a row is that
 * surface wherever it sits; when a project and a global row share a trailing
 * path, a walk inside the scanned directory uses the project row. A name in
 * `INSTRUCTION_FILE_NAMES` or `MCP_CONFIGS` needs no row.
 */
interface HarnessSurface {
  harness: string;
  root: GlobalRoot | 'project';
  kind: 'file' | 'tree';
  /** A file row that is an MCP config, and how it names its servers. */
  mcp?: McpDialect;
  /**
   * Path below the root. A `*` segment is every folder at that level, such
   * as each Hermes profile.
   */
  rel: string[];
  /** The row does not exist on Windows. */
  unixOnly?: true;
  /** Directories directly inside this tree that the harness does not load. */
  skipChildren?: readonly string[];
  /** Directories directly inside this tree the harness loads only when asked for by path. */
  archivedChildren?: readonly string[];
  /**
   * Files the agent writes for itself. Reported without evidence by default;
   * see `InstructionFileEntry.memory`.
   */
  memory?: true;
  /** A folder of plugin code the agent loads, not of plugin roots: every text file is read. */
  code?: true;
}

/**
 * Claude Code loads installed plugins from `cache/`; `marketplaces/` is a full
 * catalog checkout and `.trash/` holds removed plugins, so neither is reported.
 * Deeper in a tree these names still load, and Grok does load `plugins/marketplaces/`.
 */
export const CLAUDE_UNLOADED_PLUGIN_DIRS = ['marketplaces', '.trash'];

/**
 * What Hermes loads from its home, also listed for each `profiles/<name>/`, active
 * or not: switching profiles is one command. Not `sessions/`, which holds transcripts.
 */
const HERMES_HOME_ROWS: HarnessSurface[] = [
  { harness: 'hermes', root: 'hermes', rel: ['config.yaml'], kind: 'file', mcp: 'mcpServers' },
  { harness: 'hermes', root: 'hermes', rel: ['SOUL.md'], kind: 'file' },
  // Hermes lists neither `.hub` (hub state and catalog caches) nor `.archive` (archived
  // skills); `skill_view` still loads `.archive/<name>` when asked for that path.
  {
    harness: 'hermes',
    root: 'hermes',
    rel: ['skills'],
    kind: 'tree',
    skipChildren: ['.hub'],
    archivedChildren: ['.archive'],
  },
  { harness: 'hermes', root: 'hermes', rel: ['plugins'], kind: 'tree' },
  // Loaded into the system prompt at session start.
  { harness: 'hermes', root: 'hermes', rel: ['memories'], kind: 'tree', memory: true },
  // Gateway hooks: each HOOK.yaml + handler.py is imported at gateway start.
  { harness: 'hermes', root: 'hermes', rel: ['hooks'], kind: 'tree' },
];

export const HARNESS_SURFACES: HarnessSurface[] = [
  // Claude Code. `.claude.json` is at $HOME, NOT inside ~/.claude/.
  { harness: 'claude', root: 'home', rel: ['.claude.json'], kind: 'file' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'CLAUDE.md'], kind: 'file' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'settings.json'], kind: 'file' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'settings.local.json'], kind: 'file' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'skills'], kind: 'tree' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'rules'], kind: 'tree' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'agents'], kind: 'tree' },
  { harness: 'claude', root: 'home', rel: ['.claude', 'commands'], kind: 'tree' },
  // Output styles: instruction sets that replace part of the system prompt.
  { harness: 'claude', root: 'home', rel: ['.claude', 'output-styles'], kind: 'tree' },
  // Persistent memory for subagents.
  { harness: 'claude', root: 'home', rel: ['.claude', 'agent-memory'], kind: 'tree', memory: true },
  // The gitignored local scope of subagent memory. Project only.
  { harness: 'claude', root: 'project', rel: ['.claude', 'agent-memory-local'], kind: 'tree', memory: true },
  // Auto memory: MEMORY.md is loaded at session start and its topic files on
  // demand. Only memory/ is entered; the rest of a project folder is transcripts.
  { harness: 'claude', root: 'home', rel: ['.claude', 'projects', '*', 'memory'], kind: 'tree', memory: true },
  // Saved dynamic workflows. Each script is a slash command, and its agent()
  // calls carry the prompts the subagents run.
  { harness: 'claude', root: 'home', rel: ['.claude', 'workflows'], kind: 'tree' },
  // The scripts that hook entries in settings.json run.
  { harness: 'claude', root: 'home', rel: ['.claude', 'hooks'], kind: 'tree' },
  { harness: 'claude', root: 'home', rel: ['.agents', 'skills'], kind: 'tree' },
  // The cross-harness `.agents` folder, like `.agents/skills`.
  { harness: 'antigravity', root: 'home', rel: ['.agents', 'agents'], kind: 'tree' },
  // Goose installs plugin skills here. A plugins folder, so its skills/ are read whole.
  { harness: 'goose', root: 'home', rel: ['.agents', 'plugins'], kind: 'tree' },
  // CLAUDE_CODE_PLUGIN_CACHE_DIR replaces ~/.claude/plugins. Despite the
  // name, that path is the plugins root; installed copies live in its
  // cache/ subdirectory.
  { harness: 'claude', root: 'claude-plugins', rel: [], kind: 'tree', skipChildren: CLAUDE_UNLOADED_PLUGIN_DIRS },

  // Cursor. The `.cursor/rules` home row is the twin of the project row, so
  // the flag finds it. Included since 2.1 (https://cursor.com/changelog/2-1);
  // Grok loads it too.
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'mcp.json'], kind: 'file' },
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'hooks.json'], kind: 'file' },
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'skills'], kind: 'tree' },
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'rules'], kind: 'tree' },
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'agents'], kind: 'tree' },
  // Slash commands since 1.6. Skills are the newer home; these still load.
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'commands'], kind: 'tree' },
  // The scripts hooks.json runs: `./hooks/` from ~/.cursor, `.cursor/hooks/` in a project.
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'hooks'], kind: 'tree' },
  // Plugins. A local plugin is plugins/local/<name>/, with a manifest.
  // Marketplace installs live in plugins/cache/ and are loaded from there.
  { harness: 'cursor', root: 'home', rel: ['.cursor', 'plugins'], kind: 'tree' },

  // Codex. CODEX_HOME replaces ~/.codex.
  { harness: 'codex', root: 'codex', rel: ['config.toml'], kind: 'file', mcp: 'mcpServers' },
  { harness: 'codex', root: 'codex', rel: ['hooks.json'], kind: 'file' },
  { harness: 'codex', root: 'codex', rel: ['AGENTS.md'], kind: 'file' },
  { harness: 'codex', root: 'codex', rel: ['AGENTS.override.md'], kind: 'file' },
  { harness: 'codex', root: 'codex', rel: ['skills'], kind: 'tree' },
  // One TOML file per custom subagent, with its developer_instructions.
  { harness: 'codex', root: 'codex', rel: ['agents'], kind: 'tree' },
  // The scripts hooks.json and config.toml [hooks] run.
  { harness: 'codex', root: 'codex', rel: ['hooks'], kind: 'tree' },
  // Custom prompts, loaded as slash commands. Deprecated for skills, still loaded.
  { harness: 'codex', root: 'codex', rel: ['prompts'], kind: 'tree' },
  // Memories. memory_summary.md is in every system prompt, MEMORY.md is the
  // handbook the agent searches, and skills/ holds memory skills. Not
  // rollout_summaries/ or raw_memories.md: those are distilled transcripts.
  // memories_v2/ has the same layout and is the default on a fresh home.
  { harness: 'codex', root: 'codex', rel: ['memories', 'memory_summary.md'], kind: 'file', memory: true },
  { harness: 'codex', root: 'codex', rel: ['memories', 'MEMORY.md'], kind: 'file', memory: true },
  { harness: 'codex', root: 'codex', rel: ['memories', 'skills'], kind: 'tree', memory: true },
  { harness: 'codex', root: 'codex', rel: ['memories_v2', 'memory_summary.md'], kind: 'file', memory: true },
  { harness: 'codex', root: 'codex', rel: ['memories_v2', 'MEMORY.md'], kind: 'file', memory: true },
  { harness: 'codex', root: 'codex', rel: ['memories_v2', 'skills'], kind: 'tree', memory: true },
  // Installed plugins. Codex loads the copy in
  // cache/<marketplace>/<plugin>/<version>/, `local` for a local plugin.
  { harness: 'codex', root: 'codex', rel: ['plugins'], kind: 'tree' },

  // Grok. GROK_HOME replaces ~/.grok. Global rules are AGENTS.md; CLAUDE.md
  // is read beside it. GROK.md is the 0.x name.
  { harness: 'grok', root: 'grok', rel: ['config.toml'], kind: 'file', mcp: 'mcpServers' },
  { harness: 'grok', root: 'grok', rel: ['AGENTS.md'], kind: 'file' },
  { harness: 'grok', root: 'grok', rel: ['CLAUDE.md'], kind: 'file' },
  { harness: 'grok', root: 'grok', rel: ['GROK.md'], kind: 'file' },
  { harness: 'grok', root: 'grok', rel: ['AGENT.md'], kind: 'file' },
  { harness: 'grok', root: 'grok', rel: ['skills'], kind: 'tree' },
  { harness: 'grok', root: 'grok', rel: ['plugins'], kind: 'tree' },
  { harness: 'grok', root: 'grok', rel: ['agents'], kind: 'tree' },
  { harness: 'grok', root: 'grok', rel: ['hooks'], kind: 'tree' },
  // Slash commands, from Grok's home and the cross-harness ~/.agents.
  { harness: 'grok', root: 'grok', rel: ['commands'], kind: 'tree' },
  { harness: 'grok', root: 'home', rel: ['.agents', 'commands'], kind: 'tree' },
  { harness: 'grok', root: 'grok', rel: ['rules'], kind: 'tree' },
  // Grok also reads its instruction names in the Claude and Cursor homes.
  // Exact-case names only: on a case-insensitive disk a row for Agents.md
  // would read AGENTS.md a second time.
  { harness: 'grok', root: 'home', rel: ['.claude', 'AGENTS.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.claude', 'AGENT.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.claude', 'CLAUDE.local.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.cursor', 'AGENTS.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.cursor', 'AGENT.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.cursor', 'CLAUDE.md'], kind: 'file' },
  { harness: 'grok', root: 'home', rel: ['.cursor', 'CLAUDE.local.md'], kind: 'file' },
  // Memory, when enabled: the global MEMORY.md and one per workspace. File
  // rows, so the session logs in each workspace's sessions/ are never entered.
  { harness: 'grok', root: 'grok', rel: ['memory', 'MEMORY.md'], kind: 'file', memory: true },
  { harness: 'grok', root: 'grok', rel: ['memory', '*', 'MEMORY.md'], kind: 'file', memory: true },

  // OpenCode. XDG_CONFIG_HOME replaces ~/.config.
  { harness: 'opencode', root: 'config', rel: ['opencode', 'opencode.json'], kind: 'file' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'opencode.jsonc'], kind: 'file' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'AGENTS.md'], kind: 'file' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'skills'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'agents'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'commands'], kind: 'tree' },
  // Singular folder names, still loaded for backwards compatibility, and
  // mode/ and modes/, which hold primary agents.
  { harness: 'opencode', root: 'config', rel: ['opencode', 'agent'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'command'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'skill'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'mode'], kind: 'tree' },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'modes'], kind: 'tree' },
  // Plugin code, .ts and .js files and package folders, loaded at startup. `plugin` is the older name.
  { harness: 'opencode', root: 'config', rel: ['opencode', 'plugins'], kind: 'tree', code: true },
  { harness: 'opencode', root: 'config', rel: ['opencode', 'plugin'], kind: 'tree', code: true },

  // Hermes. HERMES_HOME replaces ~/.hermes.
  ...HERMES_HOME_ROWS,
  ...HERMES_HOME_ROWS.map((row) => ({ ...row, rel: ['profiles', '*', ...row.rel] })),

  // Pi. The agent directory also holds sessions/, so only these names are
  // entered. prompts/ holds slash-command templates. PI_CODING_AGENT_DIR
  // replaces ~/.pi/agent.
  { harness: 'pi', root: 'pi', rel: ['mcp.json'], kind: 'file' },
  { harness: 'pi', root: 'pi', rel: ['skills'], kind: 'tree' },
  { harness: 'pi', root: 'pi', rel: ['prompts'], kind: 'tree' },
  // Subagent definitions, as the pi-subagents extensions load them.
  { harness: 'pi', root: 'pi', rel: ['agents'], kind: 'tree' },
  // Extension code, .ts and .js files and package folders, loaded at startup.
  { harness: 'pi', root: 'pi', rel: ['extensions'], kind: 'tree', code: true },
  { harness: 'pi', root: 'pi', rel: ['SYSTEM.md'], kind: 'file' },
  { harness: 'pi', root: 'pi', rel: ['APPEND_SYSTEM.md'], kind: 'file' },
  { harness: 'pi', root: 'pi', rel: ['AGENTS.md'], kind: 'file' },
  { harness: 'pi', root: 'pi', rel: ['AGENTS.override.md'], kind: 'file' },
  { harness: 'pi', root: 'pi', rel: ['CLAUDE.md'], kind: 'file' },

  // Gemini CLI, and the Antigravity personal scope that replaced it.
  // The old Gemini CLI folders are still read, because an unmigrated
  // install keeps them.
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'settings.json'], kind: 'file' },
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'GEMINI.md'], kind: 'file' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'AGENTS.md'], kind: 'file' },
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'skills'], kind: 'tree' },
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'agents'], kind: 'tree' },
  // Custom slash commands, one TOML file each; a subfolder is a namespace.
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'commands'], kind: 'tree' },
  // The scripts hook entries in settings.json run.
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'hooks'], kind: 'tree' },
  // Extensions, one folder each: a plugins tree under another name.
  { harness: 'gemini', root: 'home', rel: ['.gemini', 'extensions'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'mcp_config.json'], kind: 'file' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'skills'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'rules'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'plugins'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'antigravity-cli', 'skills'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'antigravity-cli', 'plugins'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'agents'], kind: 'tree' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'hooks.json'], kind: 'file' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'AGENTS.md'], kind: 'file' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'GEMINI.md'], kind: 'file' },
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'config', 'workflows'], kind: 'tree' },
  // Knowledge Items, Antigravity's memory: one folder per item, a metadata.json and artifacts/.
  { harness: 'antigravity', root: 'home', rel: ['.gemini', 'antigravity', 'knowledge'], kind: 'tree', memory: true },
  {
    harness: 'antigravity',
    root: 'home',
    rel: ['.gemini', 'antigravity-cli', 'knowledge'],
    kind: 'tree',
    memory: true,
  },
  {
    harness: 'antigravity',
    root: 'home',
    rel: ['.gemini', 'antigravity-ide', 'knowledge'],
    kind: 'tree',
    memory: true,
  },

  // Project trees with no global twin above.
  // Antigravity's older workspace skills directory. Current installs use
  // `.agents/skills`. The legacy directory is still loaded.
  { harness: 'antigravity', root: 'project', rel: ['.agent', 'skills'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'skills'], kind: 'tree' },
  { harness: 'goose', root: 'project', rel: ['.goose', 'skills'], kind: 'tree' },
  { harness: 'goose', root: 'project', rel: ['.goose', 'recipes'], kind: 'tree' },
  { harness: 'goose', root: 'project', rel: ['.goose', 'memory'], kind: 'tree', memory: true },
  { harness: 'pi', root: 'project', rel: ['.pi', 'skills'], kind: 'tree' },
  { harness: 'pi', root: 'project', rel: ['.pi', 'prompts'], kind: 'tree' },
  { harness: 'pi', root: 'project', rel: ['.pi', 'agents'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'agents'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'commands'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'agent'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'command'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'skill'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'mode'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'modes'], kind: 'tree' },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'plugins'], kind: 'tree', code: true },
  { harness: 'opencode', root: 'project', rel: ['.opencode', 'plugin'], kind: 'tree', code: true },
  { harness: 'pi', root: 'project', rel: ['.pi', 'extensions'], kind: 'tree', code: true },
  // Cursor's rules are .mdc files at any depth below the folder.
  { harness: 'cursor', root: 'project', rel: ['.cursor', 'rules'], kind: 'tree' },
  // The cross-harness `.agents` folder, like `.agents/skills`.
  { harness: 'antigravity', root: 'project', rel: ['.agents', 'rules'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['.agents', 'workflows'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agents', 'skills'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agent', 'skills'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['.agent', 'agents'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agents', 'agents'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agent', 'agents'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['.agent', 'rules'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agents', 'rules'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agent', 'rules'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['.agent', 'plugins'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agents', 'plugins'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agent', 'plugins'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['.agent', 'workflows'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agents', 'workflows'], kind: 'tree' },
  { harness: 'antigravity', root: 'project', rel: ['_agent', 'workflows'], kind: 'tree' },

  // Claude Desktop. The path is per-platform. It does not follow
  // XDG_CONFIG_HOME: on Linux it stays ~/.config/Claude.
  { harness: 'claude', root: 'claude-desktop', rel: ['claude_desktop_config.json'], kind: 'file' },
  // Desktop extensions: the manifest only, both an MCP config and prose the
  // model reads. Not a tree, so the bundle's code is never walked.
  { harness: 'claude', root: 'claude-desktop', rel: [EXTENSIONS_DIR, '*', 'manifest.json'], kind: 'file', mcp: 'mcpb' },

  // goose global config. Unix follows XDG_CONFIG_HOME. Windows is
  // %APPDATA%\Block\goose\config and has no skills tree there.
  { harness: 'goose', root: 'goose', rel: ['config.yaml'], kind: 'file', mcp: 'goose' },
  { harness: 'goose', root: 'goose', rel: ['.goosehints'], kind: 'file' },
  { harness: 'goose', root: 'goose', rel: ['AGENTS.md'], kind: 'file' },
  { harness: 'goose', root: 'goose', rel: ['skills'], kind: 'tree', unixOnly: true },
  { harness: 'goose', root: 'goose', rel: ['recipes'], kind: 'tree' },
  { harness: 'goose', root: 'home', rel: ['.agents', 'recipes'], kind: 'tree' },
  { harness: 'goose', root: 'goose', rel: ['memory'], kind: 'tree', memory: true },

  // VS Code's user mcp.json, one per profile. A named profile's id is
  // generated, and its servers run when that profile is active
  // (https://code.visualstudio.com/docs/copilot/customization/mcp-servers).
  { harness: 'vscode', root: 'vscode-user', rel: ['mcp.json'], kind: 'file', mcp: 'vscode' },
  { harness: 'vscode', root: 'vscode-user', rel: ['profiles', '*', 'mcp.json'], kind: 'file', mcp: 'vscode' },
  // Agent plugins, in <marketplace>/<plugin>/, and _direct/<plugin>/ for a Git URL
  // install (https://code.visualstudio.com/docs/agent-customization/agent-plugins).
  { harness: 'vscode', root: 'home', rel: ['.copilot', 'installed-plugins'], kind: 'tree' },
  // Prompt files (`*.prompt.md`), loaded as slash commands. The user folder also
  // holds the user's `*.instructions.md` and `*.agent.md` files.
  { harness: 'vscode', root: 'project', rel: ['.github', 'prompts'], kind: 'tree' },
  { harness: 'vscode', root: 'vscode-user', rel: ['prompts'], kind: 'tree' },
  { harness: 'vscode', root: 'vscode-user', rel: ['profiles', '*', 'prompts'], kind: 'tree' },
  // Copilot Chat's memory tool: user memory, and repo memory per workspace hash. Not
  // the per-session `memories/<sessionId>/` folders beside `repo/`.
  {
    harness: 'vscode',
    root: 'vscode-user',
    rel: ['globalStorage', 'github.copilot-chat', 'memory-tool', 'memories'],
    kind: 'tree',
    memory: true,
  },
  {
    harness: 'vscode',
    root: 'vscode-user',
    rel: ['workspaceStorage', '*', 'github.copilot-chat', 'memory-tool', 'memories', 'repo'],
    kind: 'tree',
    memory: true,
  },
];

/** A row's path below the home or project directory, before any override moves it. */
function defaultSegments(row: HarnessSurface): readonly string[] {
  if (row.root in ENV_ROOTS) return [...ENV_ROOTS[row.root as EnvRoot].dir, ...row.rel];
  if (row.root === 'goose') return [...ENV_ROOTS.config.dir, 'goose', ...row.rel];
  // Only the tail every OS shares, so a bare mcp.json is not VS Code's.
  if (row.root === 'vscode-user') return ['Code', 'User', ...row.rel];
  return row.rel;
}

/** A plugins folder, or Gemini CLI's extensions folder or VS Code's installed-plugins, which hold the same thing. A `code` row is not one. */
function isPluginTree(row: HarnessSurface): boolean {
  if (row === CLONED_PLUGIN) return true;
  if (row.code) return false;
  const segments = defaultSegments(row);
  const last = segments[segments.length - 1];
  return row.kind === 'tree' && (last === 'plugins' || last === 'extensions' || last === 'installed-plugins');
}

/** Every harness tree in the table, with the trailing path that identifies it. */
const HARNESS_TREES = HARNESS_SURFACES.filter((row) => row.kind === 'tree').map((row) => ({
  row,
  segments: defaultSegments(row),
}));

/** Every harness file in the table, with the trailing path that identifies it. */
const HARNESS_FILES = HARNESS_SURFACES.filter((row) => row.kind === 'file').map((row) => ({
  row,
  segments: defaultSegments(row),
}));

/** Agents' own folders, such as `.claude`: never a cloned plugin, whatever they hold. */
const AGENT_HOMES = new Set(
  HARNESS_SURFACES.map((row) => defaultSegments(row)[0] || '')
    .filter((s) => s.startsWith('.'))
    .map((s) => s.toLowerCase()),
);

/** Every harness plugins directory in the table, as trailing path segments. */
const PLUGIN_DIRS = HARNESS_TREES.filter((t) => isPluginTree(t.row)).map((t) => t.segments);

/** Which harness tree, if any, is rooted at a directory, or which harness file a path is. */
type RowLookup = (p: string) => HarnessSurface | undefined;

/** Called with each file, the walk it is in, and what auto-runs it when it is a plugin's own. */
type Visit = ((file: string, walked: Walked, config?: PluginConfig['kind']) => void) & {
  /** Hears each skill folder and plugin root entered, for the native-binary check. */
  bundle: (dir: string) => void;
  /** Hears every path reached through a link, with the walk and the depth it would be read at. */
  link: (full: string, walked: Walked, depth: number, config?: PluginConfig['kind']) => void;
  /** Whether a file must not be opened, for where it really leads. It is named, unless `unsure` and out of the scan. */
  refuses: (file: string, unsure?: boolean) => boolean;
  /** Whether a link is a virtual environment's own link to an interpreter outside the scan. */
  isInterpreter: (link: string) => boolean;
  /** Whether a path is a folder the scan may look in, for where it really leads. */
  leadsToFolder: (full: string) => boolean;
};

/** What a manifest may point at instead of the default folder, and how each is read. */
const DECLARED_PATHS = {
  hooks: 'hooks',
  mcpServers: 'mcp',
  commands: 'text',
  agents: 'text',
  skills: 'text',
  rules: 'rules',
} as const;

/** The paths a plugin's JSON manifests declare, inside the plugin only. Inline objects are skipped. */
function declaredPaths(dir: string, refuses: Visit['refuses']): Array<[keyof typeof DECLARED_PATHS, string]> {
  const out: Array<[keyof typeof DECLARED_PATHS, string]> = [];
  for (const m of PLUGIN_MANIFESTS.filter((m) => m[m.length - 1].endsWith('.json'))) {
    const file = path.join(dir, ...m);
    let doc: unknown;
    try {
      if (!fs.statSync(file).isFile() || refuses(file)) continue;
      doc = parseDocument(file, fs.readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    for (const key of Object.keys(DECLARED_PATHS) as Array<keyof typeof DECLARED_PATHS>) {
      const v = fieldOf(doc, key);
      for (const p of Array.isArray(v) ? v : [v]) {
        if (typeof p !== 'string') continue;
        const target = path.resolve(dir, p);
        if (target !== path.resolve(dir) && pathIsInside(dir, target)) out.push([key, target]);
      }
    }
  }
  return out;
}

/** A plugin's own auto-run files and declared paths, read at its root. A folder is walked by `walkDir`. */
function pluginOwnFiles(
  dir: string,
  below: Walked,
  visit: Visit,
  depth: number,
  walkDir: (d: string, w: Walked) => void,
): void {
  const realDir = realPath(dir);
  const read = (rel: string[], walked: Walked, config?: PluginConfig['kind']) => {
    const full = path.join(dir, ...rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return;
    }
    if (realPath(full) !== path.join(realDir, ...rel)) visit.link(full, walked, depth, config);
    else if (stat.isFile()) visit(full, walked, config);
    else if (stat.isDirectory() && !config) walkDir(full, walked);
  };
  const text: Walked = { ...below, text: true };
  for (const name of ['.mcp.json', 'mcp.json']) read([name], below, 'mcp');
  read(['hooks', 'hooks.json'], text, 'hooks');
  // VS Code also loads these; elsewhere a root hooks.json is no plugin's hook config.
  if (below.row?.harness === 'vscode')
    for (const rel of [['hooks.json'], [COPILOT_DIR, 'hooks', 'hooks.json']]) read(rel, text, 'hooks');
  for (const name of COPILOT_TEXT_DIRS) read([COPILOT_DIR, name], text);
  for (const [key, target] of declaredPaths(dir, visit.refuses)) {
    const kind = DECLARED_PATHS[key];
    const rel = [path.relative(dir, target)];
    if (kind === 'mcp') read(rel, { ...below, mcp: 'mcpServers' }, kind);
    else if (kind === 'hooks') read(rel, text, kind);
    else read(rel, { ...text, rules: kind === 'rules' && !!below.cursor });
  }
}

/** True when `p` is `root` or a path inside it. */
export function pathIsInside(root: string, p: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(p));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * The harness tree rooted at `dir`, if its trailing path is one the table lists.
 * When a project row and a global row share that path, a directory inside
 * `projectDir` uses the project row.
 */
function harnessTreeAt(dir: string, projectDir: string): HarnessSurface | undefined {
  const name = path.basename(dir);
  const matches = HARNESS_TREES.filter(
    (t) => t.segments[t.segments.length - 1] === name && endsWithPath(dir, t.segments),
  );
  if (!matches.length) return undefined;
  if (matches.length === 1) return matches[0].row;
  const projectRow = matches.find((t) => t.row.root === 'project');
  const globalRow = matches.find((t) => t.row.root !== 'project');
  if (pathIsInside(projectDir, dir) && projectRow) return projectRow.row;
  return (globalRow || matches[0]).row;
}

/**
 * The part of a harness tree's trailing path that `dir` ends with, such as `.claude` or
 * `.claude/skills`, or undefined. A link there is a folder an agent loads from.
 */
function harnessFolderAt(dir: string): string | undefined {
  for (const { segments } of HARNESS_TREES)
    for (let n = segments.length; n > 0; n--)
      if (endsWithPath(dir, segments.slice(0, n))) return segments.slice(0, n).join('/');
  return undefined;
}

/** The harness and root a walked directory matches. */
export function harnessTreeMatch(dir: string, projectDir: string): { harness: string; root: string } | undefined {
  const row = harnessTreeAt(dir, projectDir);
  return row && { harness: row.harness, root: row.root };
}

/** The harness file at `file`, if its trailing path is one the table lists. */
function harnessFileAt(file: string): HarnessSurface | undefined {
  // By name first: it runs on every file the walk meets, and `endsWithPath` resolves the path.
  const name = path.basename(file);
  const f = HARNESS_FILES.find((t) => t.segments[t.segments.length - 1] === name && endsWithPath(file, t.segments));
  return f?.row;
}

// A project's `dist/` and `vendor/` are never a skill tree; inside a harness tree
// a skill is often named `build` or `vendor` (walk-limits.ts).
const DIRECTORY_WALK = { depth: WALK_DEPTH, skip: PROJECT_SKIP };
const HARNESS_TREE_WALK = { depth: HARNESS_WALK_DEPTH, skip: NEVER_ENTER };
const limitsOf = (walked: Walked) => (walked.row ? HARNESS_TREE_WALK : DIRECTORY_WALK);

/** The linked folders a walk has met, and the budgeted listing for meeting one again. */
interface LinkedFolders {
  met: Set<string>;
  again: TreeListing;
}

/**
 * The listing to walk a linked folder with. Every link to a folder is walked, because what a file means
 * depends on the path to it. Only the first is free, so many links to one folder stay bounded. A link inside a skill
 * never is: a skill is read at any depth, so one link could read a whole repository. Nor is one out of the scan.
 */
function listLinked(
  link: string,
  walked: Walked,
  list: TreeListing,
  linked: LinkedFolders,
  outside: boolean,
): TreeListing {
  const real = realPath(link);
  if (linked.met.has(real) || walked.skill || outside) return linked.again;
  linked.met.add(real);
  return list;
}

/**
 * Calls `visit` with each file under `dir`, and `unlisted` with each folder it cannot list.
 * It follows no link: `visit.link` gets each one, and `discoverSurfaces` decides.
 */
function walk(
  dir: string,
  walked: Walked,
  treeAt: RowLookup,
  visit: Visit,
  unlisted: (dir: string, error: unknown) => void,
  list: TreeListing,
  depth = 0,
): void {
  let limits = limitsOf(walked);
  if (depth > limits.depth && !walked.skill) return;
  let entries: fs.Dirent[];
  try {
    entries = list(dir);
  } catch (e) {
    unlisted(dir, e);
    return;
  }
  if (!walked.row && isClonedPlugin(dir, entries, visit.refuses)) {
    walked = enterTree(dir, CLONED_PLUGIN);
    limits = HARNESS_TREE_WALK;
    depth = 0;
  }
  // Only a plugins tree reads by name; every other harness tree is text.
  const plugin = walked.row && !walked.text ? pluginRootAt(dir, walked, entries, visit.leadsToFolder) : undefined;
  const skillFile = walked.row && !walked.skillRoot ? entries.find((e) => e.name === 'SKILL.md') : undefined;
  const plainSkill = !!skillFile?.isFile();
  if (skillFile && holdsAny(dir, [['SKILL.md']])) {
    walked = {
      ...walked,
      text: true,
      skill: true,
      skillRoot: plainSkill ? dir : undefined,
    };
    visit.bundle(dir);
  }
  let below = walked;
  if (plugin?.plugin) {
    // Rules are a Cursor Plugins component, which needs this manifest.
    const cursor = holdsAny(dir, [['.cursor-plugin', 'plugin.json']]);
    below = { ...walked, inPlugin: plugin.inPlugin, plugin: dir, cursor };
    visit.bundle(dir);
    pluginOwnFiles(dir, below, visit, depth + 1, (d, w) => walk(d, w, treeAt, visit, unlisted, list, depth + 1));
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile()) {
      visit(full, below);
      continue;
    }
    if (depth === 0 && walked.row?.skipChildren?.includes(e.name)) continue;
    // A plugin the directory walk found is still a project, with its own agent folders.
    const row = inProject(walked) ? treeAt(full) : undefined;
    const bundled = plugin?.root && PLUGIN_TEXT_DIRS.indexOf(e.name) !== -1;
    const archived = depth === 0 && !!walked.row?.archivedChildren?.includes(e.name);
    const next = row
      ? enterTree(full, row)
      : bundled
        ? {
            ...below,
            text: true,
            rules: e.name === 'rules' && below.cursor,
          }
        : archived
          ? { ...below, archived }
          : below;
    const nextDepth = row ? 0 : depth + 1;
    if (e.isSymbolicLink()) {
      if (!visit.isInterpreter(full)) visit.link(full, next, nextDepth);
    } else if (e.isDirectory() && !skipsDir(full, walked.root, limits.skip))
      walk(full, next, treeAt, visit, unlisted, list, nextDepth);
  }
}

const REFUSED_SESSION =
  'it links to an agent session file, which is never read through a link; remove the link, or pass --allow-incomplete';
const OUT_OF_SCAN =
  'it links out of the scanned folder and was not opened; scan a folder that holds both, or pass --allow-incomplete';
const OUT_OF_SCAN_OR_FOLLOW =
  'it links out of the scanned folder and was not opened; scan a folder that holds both, ' +
  'or pass --follow-outside-symlinks to read it, or --allow-incomplete';

/** `python`, `python3`, `python3.12`, `python3.13t`, and the name Python 3.14 adds to an environment. */
const INTERPRETER_RE = /^(python(\d+(\.\d+)*t?)?(\.exe)?|\u{1d70b}thon)$/u;

/** Outside every agent's own folder. A plugin the directory walk found is still a project. */
const inProject = (walked: Walked): boolean => !walked.row || walked.row === CLONED_PLUGIN;

/**
 * Whether an agent loads a link for where it sits. In a folder read whole it does, a skill too: the text of
 * a skill can send the agent to any file beside it.
 */
function loadedByPlace(link: string, walked: Walked): boolean {
  if (walked.text || walked.root === link || (inProject(walked) && harnessFolderAt(link))) return true;
  return installSpot(link, walked) !== 'none';
}

/** Whether `file` is in a test folder of its skill, or named like test code, measured from the skill's folder. */
const inSkillTests = (file: string, walked?: Walked): boolean =>
  !!walked?.skillRoot && isInside(walked.skillRoot, file) && TEST_PATH_RE.test(posixRelative(walked.skillRoot, file));

/** Each global root, resolved for this machine and environment. */
function globalBases(opts: DiscoveryOptions): Record<GlobalRoot, string> {
  const home = opts.home || os.homedir();
  const cwd = opts.cwd || process.cwd();
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const moved = {} as Record<EnvRoot, string>;
  for (const name of Object.keys(ENV_ROOTS) as EnvRoot[]) {
    const { env: variable, dir } = ENV_ROOTS[name];
    moved[name] = resolveOverride(env[variable], path.join(home, ...dir), home, cwd);
  }
  const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  let desktop: string;
  let vscodeUser: string;
  if (platform === 'darwin') {
    desktop = path.join(home, 'Library', 'Application Support', 'Claude');
    vscodeUser = path.join(home, 'Library', 'Application Support', 'Code', 'User');
  } else if (platform === 'win32') {
    desktop = path.join(appdata, 'Claude');
    vscodeUser = path.join(appdata, 'Code', 'User');
  } else {
    // Not `moved.config`. Claude Desktop on Linux does not follow XDG_CONFIG_HOME.
    desktop = path.join(home, '.config', 'Claude');
    vscodeUser = path.join(moved.config, 'Code', 'User');
  }
  return {
    home,
    ...moved,
    'claude-desktop': desktop,
    goose: platform === 'win32' ? path.join(appdata, 'Block', 'goose', 'config') : path.join(moved.config, 'goose'),
    'vscode-user': vscodeUser,
  };
}

interface GlobalLocation {
  row: HarnessSurface;
  path: string;
}

/** The global rows that apply to this platform, each with its resolved path. */
function globalLocations(opts: DiscoveryOptions, list: TreeListing): GlobalLocation[] {
  const platform = opts.platform || process.platform;
  const bases = globalBases(opts);
  const out: GlobalLocation[] = [];
  for (const row of HARNESS_SURFACES) {
    if (row.root === 'project' || (row.unixOnly && platform === 'win32')) continue;
    for (const p of expandStars(bases[row.root], row.rel, list)) out.push({ row, path: p });
  }
  const seen = new Set(out.map((g) => path.resolve(g.path)));
  for (const { path: p, kind } of extraGrokHookRoots(bases.grok, path.resolve(opts.dir))) {
    if (seen.has(p)) continue;
    seen.add(p);
    out.push({ row: { harness: 'grok', root: 'grok', rel: ['hooks'], kind }, path: p });
  }
  return out;
}

/**
 * Hook folders and files named in `$GROK_HOME/hooks-paths`, one absolute path a line as Grok reads it;
 * relative, `~`, missing and URL lines are skipped. When the registry sits inside the
 * scanned directory, listed paths outside it are ignored.
 */
function extraGrokHookRoots(grokHome: string, scannedDir: string): Array<{ path: string; kind: 'file' | 'tree' }> {
  const registry = path.join(grokHome, 'hooks-paths');
  // Listed as a file location, so the global scan refuses it by the rule for every other file there.
  const target = realPath(registry);
  if (isCredentialFile(target, [path.parse(target).root])) return [{ path: registry, kind: 'file' }];
  let content: string;
  try {
    content = fs.readFileSync(registry, 'utf8');
  } catch {
    return [];
  }
  const pinned = pathIsInside(scannedDir, registry);
  const realScanned = realPath(scannedDir);
  const out: Array<{ path: string; kind: 'file' | 'tree' }> = [];
  const seen = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) continue;
    if (!path.isAbsolute(trimmed)) continue;
    const resolved = path.resolve(trimmed);
    // By real path, so a link inside the scanned folder cannot reach out of it.
    if (pinned && !pathIsInside(realScanned, realPath(resolved))) continue;
    if (seen.has(resolved)) continue;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved);
    } catch {
      continue;
    }
    if (!stat.isDirectory() && !stat.isFile()) continue;
    seen.add(resolved);
    out.push({ path: resolved, kind: stat.isDirectory() ? 'tree' : 'file' });
  }
  return out;
}

/**
 * The paths `rel` names below `base`, one per folder a `*` segment matches.
 * With no match the pattern itself is returned, so it is listed as absent.
 */
function expandStars(base: string, rel: readonly string[], list: TreeListing): string[] {
  const star = rel.indexOf('*');
  if (star === -1) return [path.join(base, ...rel)];
  const parent = path.join(base, ...rel.slice(0, star));
  let names: string[] = [];
  try {
    names = list(parent)
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    // absent
  }
  if (!names.length) return [path.join(base, ...rel)];
  return ([] as string[]).concat(...names.map((n) => expandStars(path.join(parent, n), rel.slice(star + 1), list)));
}

/**
 * Instruction files Codex, Grok, OpenCode, Antigravity, Claude Code and
 * Hermes also load from each directory above the working directory, up to
 * the repository root.
 */
// Grok's AGENT.md is here. Walk-only case variants (Agents.md, claude.md,
// AGENTS.MD and the like) stay out: on a case-insensitive disk a lookup by
// those names would read AGENTS.md or CLAUDE.md twice.
const PARENT_INSTRUCTION_NAMES = [
  'AGENTS.md',
  'AGENTS.override.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'GEMINI.md',
  'AGENT.md',
  '.hermes.md',
  'HERMES.md',
];

/**
 * The directories above `dir`, up to and including the repository root. None
 * when `dir` is not inside a repository: a harness then reads the working
 * directory alone. `.git` is a file in a worktree.
 */
function parentDirs(dir: string): string[] {
  const out: string[] = [];
  for (let d = dir; !fs.existsSync(path.join(d, '.git')); ) {
    const up = path.dirname(d);
    if (up === d) return [];
    out.push(up);
    d = up;
  }
  return out;
}

/** Every directory above `dir`, up to the file system root. */
function ancestorsOf(dir: string): string[] {
  const out: string[] = [];
  for (let d = dir, up = path.dirname(d); up !== d; d = up, up = path.dirname(d)) out.push(up);
  return out;
}

export function realPath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function assertDirectory(dir: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new Error(`Directory does not exist: ${dir}`);
  }
  if (!stat.isDirectory()) throw new Error(`Path exists but is not a directory: ${dir}`);
}

/**
 * The directory walk, plus the global locations when asked. The globals add to
 * the walk and never replace it, and a file both reach is listed once. A home
 * directory named as `dir` is walked like any other; `dir_is_home` says so.
 * Throws when `dir` is missing or is not a directory.
 */
/** For a real home, each part of a session store's path that is a link, such as a dotfiles `~/.codex`: its target and names. */
const linkedStores = new Map<string, Array<{ real: string; names: string[] }>>();

/** Fills `linkedStores` for a scan. Below an agent's folder `list` says what is a link: a session file is not stat-ed. */
function findLinkedStores(realHome: string, list: TreeListing): Array<{ real: string; names: string[] }> {
  const parts = new Map<string, string[]>();
  for (const store of SESSION_STORES) {
    const fixed = store.findIndex((name) => typeof name !== 'string' || name === '*');
    const names = (fixed === -1 ? store : store.slice(0, fixed)) as string[];
    for (let n = 1; n <= names.length; n++) parts.set(names.slice(0, n).join('/'), names.slice(0, n));
  }
  const isLink = (names: string[]) => {
    if (names.length === 1) return true;
    try {
      const above = list(path.join(realHome, ...names.slice(0, -1)));
      return above.some((e) => e.name === names[names.length - 1] && e.isSymbolicLink());
    } catch {
      return false;
    }
  };
  const links = [...parts.values()]
    .filter(isLink)
    .map((names) => ({ real: realPath(path.join(realHome, ...names)), names }))
    .filter((l) => l.real !== path.join(realHome, ...l.names));
  linkedStores.set(realHome, links);
  return links;
}

/** The session store or history file a real path is in, also when a folder of the store's own path is a link. */
export function sessionStoreAt(real: string, realHome: string): string | undefined {
  const found = sessionStoreOf(posixRelative(realHome, real).split('/'));
  if (found) return found;
  for (const link of linkedStores.get(realHome) || findLinkedStores(realHome, createTreeListing())) {
    if (!pathIsInside(link.real, real)) continue;
    const store = sessionStoreOf([...link.names, ...posixRelative(link.real, real).split('/').filter(Boolean)]);
    if (store) return store;
  }
  return undefined;
}

/** The scanned folder and the home folder, as given and by real path. `forms` keeps what `formsOf` found. */
export interface ScanPlace {
  dir: string;
  home: string;
  realDir: string;
  realHome: string;
  forms: Map<string, string[]>;
}

export const scanPlace = (dir: string, home: string): ScanPlace => ({
  dir,
  home,
  realDir: realPath(dir),
  realHome: realPath(home),
  forms: new Map(),
});

/** More links than any system follows to open one path. */
const MAX_LINKS = 64;

/**
 * `p` as written, then as each link on the way to its target spells it. It stops at a session store, so a link
 * into a store shows even when a folder in the store is a link out of it. The store the scan is in does not stop it.
 */
function formsOf(p: string, place: ScanPlace): string[] {
  const known = place.forms.get(p);
  if (known) return known;
  // For a link that leads back to itself.
  place.forms.set(p, [p]);
  const above = path.dirname(p);
  const forms = above === p ? [p] : formsOf(above, place).map((f) => path.join(f, path.basename(p)));
  const own = sessionStoreAt(place.realDir, place.realHome);
  const inStore = (f: string) => ![undefined, own].includes(sessionStoreAt(f, place.realHome));
  if (forms.length <= MAX_LINKS && !forms.some(inStore)) {
    const last = forms[forms.length - 1];
    try {
      forms.push(...formsOf(path.resolve(path.dirname(last), fs.readlinkSync(last)), place));
    } catch {
      // Not a link.
    }
  }
  const found = [...new Set(forms)].slice(0, MAX_LINKS + 1);
  place.forms.set(p, found);
  return found;
}

/**
 * Whether `link` leads to an agent session file. Any one outside the scanned folder counts. One inside it counts
 * when the path as written is not in the same store: a project kept in a store is a project.
 */
export function linksToSession(link: string, real: string, place: ScanPlace): boolean {
  const { dir, home, realDir, realHome } = place;
  const inDir = pathIsInside(dir, link);
  const inHome = !!home && pathIsInside(home, link);
  const written = inDir
    ? path.join(realDir, path.relative(dir, link))
    : inHome
      ? path.join(realHome, path.relative(home, link))
      : link;
  const own = sessionStoreAt(written, realHome);
  return [real, ...formsOf(written, place)].some((p) => {
    const store = sessionStoreAt(p, realHome);
    return !!store && ((inDir && !pathIsInside(realDir, p)) || store !== own);
  });
}

/** Whether `link` leads to a credential or session file, which no check opens. A `.ssh` above the scan does not count. */
export function linksToSecret(link: string, place: ScanPlace): boolean {
  const real = realPath(link);
  const root = pathIsInside(place.realDir, real) ? place.realDir : path.parse(real).root;
  return isCredentialFile(real, [root]) || linksToSession(link, real, place);
}

/**
 * Records a directory a walk could not list in `dirs`, the set `unscanned_dirs`
 * comes from, and names it on stderr with the reason the way a file that will not
 * read is. A directory already in `dirs` is not named again.
 */
export function unlistedInto(dirs: Set<string>): (dir: string, error: unknown) => void {
  return (dir, error) => {
    if (dirs.has(dir)) return;
    dirs.add(dir);
    // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
    console.error(`scan incomplete: ${couldNotList(dir, error)}`);
  };
}

export function discoverSurfaces(opts: DiscoveryOptions): Discovery {
  const dir = path.resolve(opts.dir);
  assertDirectory(dir);

  // A global tree keeps its rules when the directory walk is the one that
  // reaches it. A home override can put one anywhere, under any name, so the
  // resolved locations are matched as well as the trailing paths.
  const list = opts.listing || createTreeListing();
  const locations = globalLocations(opts, list);
  const globalTrees = new Map<string, HarnessSurface>();
  const globalFiles = new Map<string, HarnessSurface>();
  for (const g of locations) (g.row.kind === 'tree' ? globalTrees : globalFiles).set(g.path, g.row);
  const treeAt: RowLookup = (d) => globalTrees.get(d) || harnessTreeAt(d, dir);
  const fileAt: RowLookup = (f) => globalFiles.get(f) || harnessFileAt(f);

  // A walk started inside a memory folder, such as `--dir` naming a folder
  // below ~/.hermes/memories, is still reading memory.
  const memoryRoot = [dir, ...ancestorsOf(dir)].find((d) => {
    const r = treeAt(d);
    return !!r && !!r.memory;
  });
  const inMemory = (file: string): boolean => {
    if (memoryRoot === undefined) return false;
    const rel = path.relative(memoryRoot, file);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  // Only code a skill carries: the harness loads markdown and named files as instructions, wherever they sit.
  // Measured from the skill's folder, so neither its own name nor the install path above it counts.
  const testFixture = (file: string, walked?: Walked): boolean =>
    inSkillTests(file, walked) && (SCRIPT_EXTENSIONS.has(path.extname(file).toLowerCase()) || CODE_RE.test(file));

  const mcp_servers: McpServerEntry[] = [];
  const instruction_files: InstructionFileEntry[] = [];
  const config_files: string[] = [];
  const unparsed: string[] = [];
  const unrecognized: string[] = [];
  const unscannedDirs = new Set<string>();
  const unlisted = unlistedInto(unscannedDirs);
  // One file, one entry, keyed on the real path: a symlinked skills folder, or
  // home scanned with the global locations, reaches a file twice. Two separate
  // SKILL.md files still both count.
  const seen = new Set<string>();
  const unscannedFiles = new Set<string>();
  const realDir = realPath(dir);
  // The files read before any linked file is: what a link may lead to does not depend on which link came first.
  let readBeforeLinks: ReadonlySet<string> = new Set();
  const parents = parentDirs(dir);
  const realRepo = realPath(parents[parents.length - 1] || dir);
  const globals = opts.scanGlobalCommonPaths ? locations : [];
  const realGlobals = globals.map((l) => realPath(l.path));
  const inScan = (full: string, real: string) =>
    readBeforeLinks.has(real) ||
    // A parent folder's own file is read up to the repository root.
    pathIsInside(pathIsInside(dir, full) ? realDir : realRepo, real) ||
    realGlobals.some((g) => pathIsInside(g, real));
  const place = scanPlace(dir, opts.home || os.homedir());
  findLinkedStores(place.realHome, list);
  const isSession = (full: string, real: string): boolean => linksToSession(full, real, place);
  // Whether `folder` is in a global location, or below a link in one. Kept for each folder, as every file asks.
  const globalFolders = new Map<string, boolean>();
  const inGlobal = (folder: string): boolean => {
    let known = globalFolders.get(folder);
    if (known === undefined) {
      const above = path.dirname(folder);
      known = (above !== folder && inGlobal(above)) || realGlobals.some((g) => pathIsInside(g, realPath(folder)));
      globalFolders.set(folder, known);
    }
    return known;
  };
  // Why what `full` leads to must not be opened. A global folder may link out of itself: dotfiles are often kept
  // elsewhere. Nothing else may leave the scan, and no link may lead to a credential or session file.
  // Judged by the folders above it, so a project link into a global folder keeps that folder's own links.
  const leavesScan = (full: string, real: string) => !inGlobal(path.dirname(full)) && !inScan(full, real);
  const outOfScan = opts.cloned ? OUT_OF_SCAN : OUT_OF_SCAN_OR_FOLLOW;
  // Each path that leaves the scan and is read, for the auto-run and native-binary checks.
  const followedOutside = new Set<string>();
  const offLimits = (full: string, real: string, isFolder = false): string | undefined => {
    // `-` stands for any file in a folder: all of them are credentials in a `.ssh` folder.
    const credential = isCredentialFile(isFolder ? path.join(real, '-') : real, [realDir, path.parse(real).root]);
    if (!opts.followOutsideSymlinks && leavesScan(full, real))
      return credential || isSession(full, real) ? OUT_OF_SCAN : outOfScan;
    if (credential)
      return 'it links to a credential file, which is never opened; remove the link, or pass --allow-incomplete';
    return isSession(full, real) ? REFUSED_SESSION : undefined;
  };
  const refuses = (file: string, kind: 'mcp' | 'instruction' = 'instruction', unsure = false): boolean => {
    const reason = offLimits(file, realPath(file));
    if (reason && !(unsure && (reason === OUT_OF_SCAN || reason === outOfScan)) && !unscannedFiles.has(file)) {
      unscannedFiles.add(file);
      // biome-ignore lint/suspicious/noConsole: the scan-incomplete reason goes to stderr by design
      console.error(`scan incomplete: ${couldNotScan(kind, file, reason)}`);
    }
    return !!reason;
  };
  const isVenv = (d: string): boolean => fs.existsSync(path.join(d, 'pyvenv.cfg'));
  // Skipped without a word, so it must be exactly that: both names an interpreter's, the place it has in an environment,
  // and a target outside the repository too, which holds no interpreter of its own.
  const isInterpreter = (link: string): boolean => {
    const bin = path.dirname(link);
    if (!INTERPRETER_RE.test(path.basename(link)) || !/^(bin|Scripts)$/.test(path.basename(bin))) return false;
    if (!isVenv(path.dirname(bin))) return false;
    const real = realPath(link);
    if (!INTERPRETER_RE.test(path.basename(real)) || pathIsInside(realRepo, real)) return false;
    if (isCredentialFile(real, [path.parse(real).root]) || isSession(link, real)) return false;
    // `lstat`: `real` is the link itself when it could not be resolved.
    return leavesScan(link, real) && !!fs.lstatSync(real, { throwIfNoEntry: false })?.isFile();
  };
  // How a file reads, and how a finding in it is rated, depends on the path an agent loads it by. So every path
  // to a file is listed, whichever came first, and `scanSurfaces` drops the ones that add nothing.
  const relinked = new Set<string>();
  const readPaths = new Set<string>();
  const firstPaths = new Map<string, string>();
  const readServers = new Set<string>();
  const unrecognizedReals = new Set<string>();
  const serverKey = (real: string, e: McpServerEntry) => JSON.stringify([real, { ...e, source: '', transport: '' }]);
  const plugin_configs: PluginConfig[] = [];
  const configPaths = new Set<string>();
  // Keyed on the real path, so a linked skill and its target are one root.
  const bundles = new Map<string, string>();
  const classify = (file: string, walked?: Walked, config?: PluginConfig['kind']): void => {
    if (isCredentialFile(file, [dir])) return;
    const row = fileAt(file);
    // A disabled extension does not run and its prose reaches no model.
    if (row?.mcp === 'mcpb' && extensionDisabled(file)) return;
    const dialect = row?.mcp || MCP_CONFIGS[path.basename(file)] || walked?.mcp;
    if (!dialect && !row && !walked?.text && !instructionAllowed(file, walked)) return;
    const real = realPath(file);
    if (refuses(file, dialect ? 'mcp' : 'instruction')) return;
    // Not `leavesScan`, which lets in a file another path read first.
    if (opts.followOutsideSymlinks && !inGlobal(path.dirname(file)) && !pathIsInside(realDir, real))
      followedOutside.add(file);
    // Before the file is dropped as read: a plugin's hooks run from its own root, whatever read the file first.
    const root = walked?.plugin;
    if (root) {
      const rule = walked.rules && /\.mdc$/i.test(file);
      const kind = config || (rule ? 'rule' : isPluginFrontmatterFile(file, root) ? 'skill' : undefined);
      if (kind && !configPaths.has(`${kind}:${file}`)) {
        configPaths.add(`${kind}:${file}`);
        plugin_configs.push({ path: file, kind, root });
      }
    }
    // A manifest can declare a skill's own text file as its MCP config: it is read as both.
    const declared = !!walked?.mcp && !row?.mcp && !MCP_CONFIGS[path.basename(file)];
    const readAs = declared ? `mcp:${file}` : file;
    if (readPaths.has(readAs)) return;
    // After the refusal: `isTextFile` opens the file.
    const isInstruction = dialect ? dialect === 'mcpb' : !!row || !walked?.text || isTextFile(file);
    if (!dialect && !isInstruction) return;
    // The first path to a file is never marked, however many times it is read.
    if ((firstPaths.get(real) ?? file) !== file) relinked.add(file);
    else firstPaths.set(real, file);
    seen.add(real);
    readPaths.add(readAs);
    let hooks = false;
    if (dialect) {
      const parsed = parseMcpConfig(file, dialect, isMcpOnlyConfig(file, row) || !!walked?.mcp);
      const fresh = parsed.entries.filter((e) => !readServers.has(serverKey(real, e)));
      for (const e of fresh) readServers.add(serverKey(real, e));
      mcp_servers.push(...fresh);
      if (parsed.state === 'unparsed') unparsed.push(file);
      if (parsed.state === 'unrecognized' && !unrecognizedReals.has(real)) {
        unrecognizedReals.add(real);
        unrecognized.push(file);
      }
      // A settings file with no servers still parsed. The settings checks
      // read it from here, because it is on neither list below.
      // One that a manifest also declares can hold no server map and still be a settings file.
      if (parsed.state === 'read' || (parsed.state === 'unrecognized' && walked?.mcp && !declared))
        config_files.push(file);
      hooks = parsed.hooks;
    }
    if (!isInstruction && !hooks) return;
    const entry: InstructionFileEntry = { path: file };
    if (row?.memory || walked?.row?.memory || inMemory(file)) entry.memory = true;
    if (walked?.archived) entry.archived = true;
    if (testFixture(file, walked)) entry.test_fixture = true;
    instruction_files.push(entry);
  };

  // `up` holds the linked folders above the link, so a loop ends.
  type Link = { full: string; walked: Walked; depth: number; config?: PluginConfig['kind']; up: string[] };
  const links: Link[] = [];
  const linkedFiles: Link[] = [];
  let up: string[] = [];
  const linked: LinkedFolders = { met: new Set(), again: budgeted(list) };
  const leadsToFolder = (full: string): boolean => {
    try {
      return fs.statSync(full).isDirectory() && !offLimits(full, realPath(full), true);
    } catch {
      return false;
    }
  };
  const visit: Visit = Object.assign((f: string, w: Walked, c?: PluginConfig['kind']) => classify(f, w, c), {
    refuses: (file: string, unsure?: boolean) => refuses(file, 'instruction', unsure),
    isInterpreter,
    leadsToFolder,
    link: (full: string, walked: Walked, depth: number, config?: PluginConfig['kind']) => {
      const item = { full, walked, depth, config, up };
      // A skill linked in an agent folder is followed where it is met: the first path to a skill names its findings.
      if (holdsAny(full, [['SKILL.md']])) follow(item);
      else links.push(item);
    },
    bundle: (d: string) => {
      const real = realPath(d);
      if (!bundles.has(real)) bundles.set(real, d);
    },
  });
  // A plugin, or the `plugins` folder of a marketplace, which holds them.
  const isPlugin = (d: string, nested = false): boolean => {
    if (!leadsToFolder(d)) return false;
    try {
      const entries = list(d);
      if (isClonedPlugin(d, entries, visit.refuses)) return true;
      if (nested || path.basename(d).toLowerCase() !== 'plugins') return false;
      return entries.some((e) => !e.isFile() && isPlugin(path.join(d, e.name), true));
    } catch {
      return false;
    }
  };
  const readGlobally = globals.filter((l) => l.row.kind === 'tree');
  // Judges a link by where it sits and where it leads, and only then looks behind it.
  const follow = (item: Link): void => {
    const { full, walked, depth } = item;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch (e) {
      // Dangling, or a loop: an agent loads nothing from it. Any other error is named where an agent loads the link.
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((e as NodeJS.ErrnoException).code || '')) return;
      if (loadedByPlace(full, walked)) unlisted(full, e);
      else linkedFiles.push(item);
      return;
    }
    if (stat.isFile()) linkedFiles.push(item);
    // Neither a file nor a folder, such as `/dev/null`, holds nothing.
    if (!stat.isDirectory() || skipsDir(full, walked.root, limitsOf(walked).skip)) return;
    const real = realPath(full);
    // A virtual environment's `lib64` is its own `lib`, read already: a second walk of its packages can spend the budget.
    const top = path.dirname(full);
    if (path.basename(full) === 'lib64' && real === realPath(path.join(top, 'lib')) && isVenv(top)) return;
    // An agent folder's link to a skill counts wherever it sits. That looks only for a `SKILL.md`.
    const placed = loadedByPlace(full, walked) || (!!walked.row && holdsAny(full, [['SKILL.md']]));
    const refused = offLimits(full, real, true);
    if (refused) {
      // A link above global locations, such as `~/.claude`: the global scan read what an agent loads there.
      if (placed && !readGlobally.some((l) => isInside(full, l.path))) unlisted(full, refused);
      return;
    }
    const outside = leavesScan(full, real);
    if (!placed && (outside || !isPlugin(full))) return;
    // A plain folder linked out of a global one stays unread: how far to follow it is undecided (#89).
    if (!outside && !inScan(full, real) && !holdsAny(real, [['SKILL.md']])) return;
    if (outside) followedOutside.add(full);
    // Inside itself, a folder is walked again only as something else, such as another plugin's rules: the key holds
    // what the walk below reads from `walked`. Under a `skills` folder, `skipsDir` leaves out less. The skill is not
    // in it: further inside one, nothing is more exposed.
    const context = {
      ...walked,
      root: /(^|\/)skills?\//i.test(posixRelative(path.dirname(walked.root), full)),
      spot: installSpot(full, walked),
      plugin: walked.plugin && realPath(walked.plugin),
      skillRoot: undefined,
    };
    const key = JSON.stringify([real, inProject(walked) && harnessFolderAt(full), context]);
    if (item.up.includes(key)) return;
    const above = up;
    up = [...item.up, key];
    const below = listLinked(full, walked, list, linked, outside);
    // A session file below a followed folder is left out.
    const listed: TreeListing = (d) => {
      const at = realPath(d);
      return below(d).filter((e) => !isSession(path.join(d, e.name), path.join(at, e.name)));
    };
    walk(full, walked, treeAt, visit, unlisted, listed, depth);
    up = above;
  };
  const dirTree = treeAt(dir);
  walk(dir, dirTree ? enterTree(dir, dirTree) : { root: dir }, treeAt, visit, unlisted, list);
  for (const parent of parents) {
    for (const name of PARENT_INSTRUCTION_NAMES) {
      const file = path.join(parent, name);
      if (fs.existsSync(file) && fs.statSync(file).isFile()) classify(file);
    }
  }

  let global_common_paths: GlobalCommonPaths = { checked: false };
  if (opts.scanGlobalCommonPaths) {
    const checked = locations.map(({ row, path: location }): CheckedLocation => {
      let stat: fs.Stats | null = null;
      try {
        stat = fs.statSync(location);
      } catch {
        /* absent */
      }
      const found = !!stat && (row.kind === 'file' ? stat.isFile() : stat.isDirectory());
      if (found && row.kind === 'file') classify(location);
      if (found && row.kind === 'tree') walk(location, enterTree(location, row), treeAt, visit, unlisted, list);
      return {
        path: location,
        kind: row.kind,
        found,
        ...(row.skipChildren ? { skipChildren: row.skipChildren } : {}),
      };
    });
    global_common_paths = { checked: true, locations: checked };
  }

  // Last, so a file keeps the path it is read by without a link. Following a folder can add links. Every link is
  // followed, whichever came first, except back into a folder it is already inside.
  for (const item of links) follow(item);
  readBeforeLinks = new Set(seen);
  for (const { full, walked, config } of linkedFiles) classify(full, walked, config);

  // By real path, so a home directory reached through a symlink still counts.
  const dir_is_home = realPath(dir) === realPath(opts.home || os.homedir());

  const inventory: Inventory = { schema: 1, mcp_servers, instruction_files };
  if (config_files.length) inventory.config_files = config_files;
  if (unparsed.length) inventory.unparsed_configs = unparsed;
  if (unrecognized.length) inventory.unrecognized_configs = unrecognized;
  return {
    dir,
    dir_is_home,
    inventory,
    global_common_paths,
    ...(unscannedDirs.size ? { unscanned_dirs: [...unscannedDirs].sort() } : {}),
    ...(unscannedFiles.size ? { unscanned_files: [...unscannedFiles].sort() } : {}),
    ...(relinked.size ? { relinked: [...relinked] } : {}),
    ...(followedOutside.size ? { followed_outside: [...followedOutside] } : {}),
    ...(plugin_configs.length ? { plugin_configs } : {}),
    ...(bundles.size ? { bundle_roots: [...bundles.values()].sort() } : {}),
  };
}
