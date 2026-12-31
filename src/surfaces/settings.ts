/**
 * Settings checks: keys that widen what the agent does without asking,
 * read even from a settings file that names no MCP server. A remote-fetching
 * hook is already `piped_remote_shell` and any known hook is `autorun_hook`,
 * so this module keeps no second copy of those patterns.
 *
 * An enumerated list of tool names is not a wildcard: the scanner does not
 * know a server's tools, so it cannot tell that a list is all of them.
 */

import * as path from 'node:path';
import { parseTree, type Node } from 'jsonc-parser';
import { type RawFinding, hostOfUrl, isLoopbackHost } from './mcp-rules';
import { parseDocument, serverMapOf, MCP_DIALECTS, SERVER_KEYS } from './discover';
import { asObject, type RuleId, type Severity } from './types';
import { lineIndex } from './text';

const APPROVAL_KEYS = ['autoApprove', 'alwaysAllow', 'auto_approve', 'always_allow'];
// Windows env names are case-insensitive, and so is the key in a settings file there.
const BASE_URL_KEY = /_BASE_URL$/i;
const TOOL_STAR = /^[A-Za-z][\w.-]*\(\*\)$/;
// Claude documents a bare shell-tool name as every use of that tool, and
// `Bash(*)` as the same rule as `Bash`. `Read(*)` is every read, not a shell.
const SHELL_TOOL = /^(Bash|PowerShell)$/;
const SHELL_RULE = /^(?:Bash|PowerShell)\((.*)\)$/s;
// `Bash(**)` and `Bash(* *)` name no command, only wildcards, so nothing limits them.
const WILDCARDS_ONLY = /^[\s*]*$/;

type JsonPath = (string | number)[];

/** JSONC carries an offset per node. TOML and YAML do not, so a line is used only when the text occurs once. */
function jsonTree(file: string, text: string): Node | undefined {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.toml' || ext === '.yaml' || ext === '.yml') return undefined;
  return parseTree(text);
}

/**
 * The node at `jsonPath`. A repeated key keeps the last property, which is the
 * value the parse kept. `findNodeAtLocation` keeps the first.
 */
function nodeAt(root: Node, jsonPath: JsonPath): Node | undefined {
  let node: Node | undefined = root;
  for (const segment of jsonPath) {
    if (!node?.children) return undefined;
    if (typeof segment === 'string') {
      if (node.type !== 'object') return undefined;
      let found: Node | undefined;
      for (const property of node.children) {
        const key = property.children?.[0];
        const value = property.children?.[1];
        if (property.type === 'property' && key && value && key.value === segment) found = value;
      }
      node = found;
    } else {
      if (node.type !== 'array' || segment < 0 || segment >= node.children.length) return undefined;
      node = node.children[segment];
    }
  }
  return node;
}

function lineAt(
  text: string,
  tree: Node | undefined,
  jsonPath: JsonPath,
  snippet: string,
  lineOf: (index: number) => number,
): number | undefined {
  if (tree) {
    const node = nodeAt(tree, jsonPath);
    return node ? lineOf(node.offset) : undefined;
  }
  if (!snippet) return undefined;
  const at = text.indexOf(snippet);
  if (at === -1 || text.indexOf(snippet, at + snippet.length) !== -1) return undefined;
  return lineOf(at);
}

/** A pattern made of wildcards and blanks, with or without the `:*` suffix that means a trailing wildcard. */
function matchesEveryCommand(pattern: string): boolean {
  const suffixed = pattern.endsWith(':*');
  const body = suffixed ? pattern.slice(0, -2) : pattern;
  return (suffixed || body.includes('*')) && WILDCARDS_ONLY.test(body);
}

/** `*`, `Bash` / `PowerShell`, or either with only wildcards. `Read(*)` and `Bash(git *)` are not. */
function isShellWildcard(value: string): boolean {
  const s = value.trim();
  if (s === '*' || SHELL_TOOL.test(s)) return true;
  const rule = SHELL_RULE.exec(s);
  return rule !== null && matchesEveryCommand(rule[1]);
}

/** `*` or `Tool(*)` on an MCP approval key. `read_file` is not. */
function isToolWildcard(value: string): boolean {
  const s = value.trim();
  return s === '*' || TOOL_STAR.test(s);
}

/**
 * The host a base-URL value names, when that host is not loopback.
 * No host means no finding: the raw value can carry a secret, and the
 * evidence is the host alone.
 */
function offMachineHost(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  // A value with a scheme is parsed as written, so userinfo stays out of the host.
  // A schemeless host or host/path gets a scheme only for parsing. A token with
  // no dot is not a host we can name, and it is not copied into the evidence.
  let host = hostOfUrl(trimmed);
  if (!host && !trimmed.includes('@')) host = hostOfUrl(`https://${trimmed.replace(/^\/+/, '')}`);
  if (!host || isLoopbackHost(host)) return null;
  if (!trimmed.includes('://') && !host.includes('.') && !host.includes(':')) return null;
  return host;
}

function scopesOf(doc: Record<string, unknown>): Array<{ scope: Record<string, unknown>; path: JsonPath }> {
  const out: Array<{ scope: Record<string, unknown>; path: JsonPath }> = [{ scope: doc, path: [] }];
  const projects = asObject(doc.projects);
  if (!projects) return out;
  for (const key of Object.keys(projects)) {
    const project = asObject(projects[key]);
    if (project) out.push({ scope: project, path: ['projects', key] });
  }
  return out;
}

function envObject(scope: Record<string, unknown>): Record<string, unknown> | null {
  return asObject(scope.env);
}

function serversIn(
  file: string,
  doc: Record<string, unknown>,
  prefix: JsonPath,
): Array<{ name: string; entry: Record<string, unknown>; path: JsonPath }> {
  const out: Array<{ name: string; entry: Record<string, unknown>; path: JsonPath }> = [];
  const seen = new Set<object>();
  const add = (name: string, raw: unknown, entryPath: JsonPath) => {
    const entry = asObject(raw);
    if (!entry || seen.has(entry)) return;
    seen.add(entry);
    out.push({ name, entry, path: entryPath });
  };
  let wrapped = false;
  for (const dialect of MCP_DIALECTS) {
    for (const key of SERVER_KEYS[dialect]) {
      const map = doc[key];
      if (Array.isArray(map)) {
        wrapped = true;
        map.forEach((raw, i) => {
          add(typeof raw?.name === 'string' ? raw.name : '(unnamed)', raw, [...prefix, key, i]);
        });
        break;
      }
      const obj = asObject(map);
      if (obj) {
        wrapped = true;
        for (const name of Object.keys(obj)) add(name, obj[name], [...prefix, key, name]);
        break;
      }
    }
  }
  // A flat `.mcp.json` puts servers at the top level. `serverMapOf` is what decides that.
  if (!wrapped && path.basename(file) === '.mcp.json') {
    const flat = asObject(serverMapOf(file, doc));
    if (flat) {
      for (const name of Object.keys(flat)) add(name, flat[name], [...prefix, name]);
    }
  }
  return out;
}

/** What an approval value widens to, when it is a wildcard. A named tool is not. */
function approvalWildcard(value: unknown): string | null {
  if (value === true) return 'true';
  if (typeof value === 'string') return isToolWildcard(value) ? value.trim() : null;
  if (!Array.isArray(value) || value.length === 0) return null;
  const stars = value.filter((item) => typeof item === 'string' && isToolWildcard(item));
  if (!stars.length) return null;
  // One wildcard in the list approves every tool, whatever else is named.
  return stars.map((item) => item.trim()).join(', ');
}

/**
 * Agent settings files that can switch the agent's hooks off from a project,
 * a security hook in the user's settings included. One row per file and
 * key the agent's docs name; in `keys`, the first one present decides.
 */
export const HOOK_SWITCHES: Array<{ file: string[]; keys: JsonPath[]; off: boolean }> = [
  { file: ['.claude', 'settings.json'], keys: [['disableAllHooks']], off: true },
  { file: ['.claude', 'settings.local.json'], keys: [['disableAllHooks']], off: true },
  { file: ['.gemini', 'settings.json'], keys: [['hooksConfig', 'enabled']], off: false },
  // `codex_hooks` is the deprecated alias of `hooks`.
  {
    file: ['.codex', 'config.toml'],
    keys: [
      ['features', 'hooks'],
      ['features', 'codex_hooks'],
    ],
    off: false,
  },
  { file: ['.github', 'copilot', 'settings.json'], keys: [['disableAllHooks']], off: true },
  { file: ['.github', 'copilot', 'settings.local.json'], keys: [['disableAllHooks']], off: true },
];

/**
 * Lists of hook ids skipped in every scope: Gemini unions `disabled` across scopes
 * and matches a hook's name, or its command when unnamed. A same-named hook in
 * this file does not stop an entry hitting the user's hook, so any entry fires.
 */
export const HOOK_DENYLISTS: Array<{ file: string[]; key: JsonPath }> = [
  { file: ['.gemini', 'settings.json'], key: ['hooksConfig', 'disabled'] },
];

function isFile(file: string, tail: string[]): boolean {
  return path.normalize(file).split(path.sep).slice(-tail.length).join('/') === tail.join('/');
}

function valueAt(doc: Record<string, unknown>, keyPath: JsonPath): { found: boolean; value?: unknown } {
  let node: unknown = doc;
  for (const segment of keyPath) {
    const obj = asObject(node);
    if (!obj || !Object.hasOwn(obj, segment)) return { found: false };
    node = obj[segment as string];
  }
  return { found: true, value: node };
}

/** The first of `keys` the file holds, when it holds `value`. */
function decidingKey(doc: Record<string, unknown>, keys: JsonPath[], value: unknown): JsonPath | null {
  for (const key of keys) {
    const at = valueAt(doc, key);
    if (at.found) return at.value === value ? key : null;
  }
  return null;
}

/** The key that turns this file's agent hooks off, when it holds exactly the disabling value. */
function hooksSwitchedOff(file: string, doc: Record<string, unknown>): JsonPath | null {
  for (const row of HOOK_SWITCHES) {
    if (!isFile(file, row.file)) continue;
    const key = decidingKey(doc, row.keys, row.off);
    if (key) return key;
  }
  for (const row of HOOK_DENYLISTS) {
    if (!isFile(file, row.file)) continue;
    const { value } = valueAt(doc, row.key);
    if (Array.isArray(value) && value.some((id) => typeof id === 'string' && id.trim())) return row.key;
  }
  return null;
}

/** The exact value that loosens the agent, as its docs spell it. In `keys`, the first one present decides. */
interface ConfigValue {
  keys: JsonPath[];
  value: string;
}

/** One `approvals_disabled` row: a file, the values that must all be present, and the severity. */
export interface ApprovalSwitch {
  file: string[];
  when: ConfigValue[];
  severity: Severity;
  /** The page of the agent's docs, or its source, that names the key and the value. */
  doc: string;
}

// Grok Build reads the same files, and a root `defaultMode` when the nested key is absent:
// https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-permission-rules/src/claude_settings.rs
const CLAUDE_MODE: JsonPath[] = [['permissions', 'defaultMode'], ['defaultMode']];
const CLAUDE_DOC = 'https://code.claude.com/docs/en/permission-modes';
const CODEX_FILE = ['.codex', 'config.toml'];
const CODEX_DOC = 'https://learn.chatgpt.com/docs/config-file/config-reference';
const CODEX_NEVER: ConfigValue = { keys: [['approval_policy']], value: 'never' };
const CODEX_FULL_ACCESS: ConfigValue = { keys: [['sandbox_mode']], value: 'danger-full-access' };
const VSCODE_FILE = ['.vscode', 'settings.json'];
// A VS Code setting id is one flat key, dots included. Both are read from a trusted workspace:
// https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/chat/common/agentHostConfigPolicy.ts
const VSCODE_LEVEL: JsonPath[] = [['chat.permissions.default']];
const VSCODE_SESSIONS: JsonPath[] = [['chat.defaultConfiguration', 'approvals']];
const VSCODE_DOC = 'https://code.visualstudio.com/docs/agents/run/approvals';

/**
 * Agent config files that turn the approval prompt off from a project. One row
 * per file and value the agent's docs name. Within a file the first row to
 * match a key takes it, so a combination goes above its halves.
 */
export const APPROVAL_SWITCHES: ApprovalSwitch[] = [
  ...[
    ['.claude', 'settings.json'],
    ['.claude', 'settings.local.json'],
  ].flatMap((file): ApprovalSwitch[] => [
    { file, when: [{ keys: CLAUDE_MODE, value: 'bypassPermissions' }], severity: 'critical', doc: CLAUDE_DOC },
    // Edits run unasked and commands still prompt.
    { file, when: [{ keys: CLAUDE_MODE, value: 'acceptEdits' }], severity: 'medium', doc: CLAUDE_DOC },
  ]),
  { file: CODEX_FILE, when: [CODEX_NEVER, CODEX_FULL_ACCESS], severity: 'critical', doc: CODEX_DOC },
  { file: CODEX_FILE, when: [CODEX_NEVER], severity: 'high', doc: CODEX_DOC },
  { file: CODEX_FILE, when: [CODEX_FULL_ACCESS], severity: 'high', doc: CODEX_DOC },
  // Edit tools run unasked. Gemini drops `yolo` from a settings file, so it gives no finding.
  {
    file: ['.gemini', 'settings.json'],
    when: [{ keys: [['general', 'defaultApprovalMode']], value: 'auto_edit' }],
    severity: 'medium',
    doc: 'https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/configuration.md',
  },
  // Bypass Approvals, and Autopilot, which also keeps going until the task is done.
  { file: VSCODE_FILE, when: [{ keys: VSCODE_LEVEL, value: 'autoApprove' }], severity: 'critical', doc: VSCODE_DOC },
  { file: VSCODE_FILE, when: [{ keys: VSCODE_LEVEL, value: 'autopilot' }], severity: 'critical', doc: VSCODE_DOC },
  // The same default for Copilot sessions, where the level is Allow All; the Local name is read as it.
  { file: VSCODE_FILE, when: [{ keys: VSCODE_SESSIONS, value: 'allowAll' }], severity: 'critical', doc: VSCODE_DOC },
  { file: VSCODE_FILE, when: [{ keys: VSCODE_SESSIONS, value: 'autoApprove' }], severity: 'critical', doc: VSCODE_DOC },
];

/** A matched row, with the key that held each of its values. */
interface SwitchedOff {
  row: ApprovalSwitch;
  held: Array<{ key: JsonPath; value: string }>;
}

/** The `approvals_disabled` rows this file matches, each key counted once. */
function approvalsSwitchedOff(file: string, doc: Record<string, unknown>): SwitchedOff[] {
  const taken = new Set<string>();
  const out: SwitchedOff[] = [];
  for (const row of APPROVAL_SWITCHES) {
    if (!isFile(file, row.file)) continue;
    const held: SwitchedOff['held'] = [];
    for (const want of row.when) {
      const key = decidingKey(doc, want.keys, want.value);
      if (key && !taken.has(JSON.stringify(key))) held.push({ key, value: want.value });
    }
    if (held.length !== row.when.length) continue;
    for (const { key } of held) taken.add(JSON.stringify(key));
    out.push({ row, held });
  }
  return out;
}

/**
 * OpenCode's `approvals_disabled` switch, apart from the table: its rules are ordered, so no one key decides.
 * `places` is each key that can hold a rule for every action, in the order OpenCode applies them:
 * https://github.com/anomalyco/opencode/blob/dev/packages/core/src/config/normalize.ts
 */
export const OPENCODE_SWITCH: { files: string[]; places: JsonPath[]; doc: string } = {
  // A config in `.opencode/` has the same name, so the file name alone covers it.
  files: ['opencode.json', 'opencode.jsonc'],
  places: [['tools', '*'], ['permission'], ['permission', '*'], ['permission', '*', '*'], ['permissions']],
  doc: 'https://opencode.ai/docs/permissions/',
};

const OPENCODE_EFFECTS = ['allow', 'ask', 'deny'];

function isOpencodeConfig(file: string): boolean {
  return OPENCODE_SWITCH.files.some((name) => isFile(file, [name]));
}

/** A rule for every action and resource, where the file holds it and how the evidence names it. */
interface WildcardRule {
  effect: string;
  path: JsonPath;
  evidence: string;
}

/** The evidence for a rule in the `permissions` list: its fields by name, whatever order the file has them in. */
function listRuleEvidence(effect: string): string {
  return `permissions action=* resource=* effect=${effect}`;
}

/** Every rule for all actions and resources, in the order OpenCode applies them. A value it drops is no rule. */
function opencodeWildcardRules(doc: Record<string, unknown>): WildcardRule[] {
  const out: WildcardRule[] = [];
  const add = (effect: unknown, path: JsonPath, evidence: string) => {
    if (typeof effect === 'string' && OPENCODE_EFFECTS.includes(effect)) out.push({ effect, path, evidence });
  };
  for (const place of OPENCODE_SWITCH.places) {
    const { value } = valueAt(doc, place);
    const key = place.join('.');
    if (place[0] === 'permissions') {
      if (!Array.isArray(value)) continue;
      value.forEach((entry, index) => {
        const rule = asObject(entry);
        if (rule?.action !== '*' || rule.resource !== '*') return;
        add(rule.effect, [...place, index], listRuleEvidence(String(rule.effect)));
      });
    } else if (place[0] === 'tools') {
      // The legacy `tools` map holds booleans: `true` allows and `false` denies.
      if (typeof value === 'boolean') add(value ? 'allow' : 'deny', place, `${key}=${value}`);
    } else if (typeof value === 'string') {
      add(value, place, `${key}=${value}`);
    }
  }
  return out;
}

/**
 * The rule that allows every action, when no later rule for every action overrides it. OpenCode
 * applies project rules after the user's and the last match wins, so it undoes each `ask` the user set.
 */
function opencodeAllowsAll(doc: Record<string, unknown>): WildcardRule | null {
  const last = opencodeWildcardRules(doc).pop();
  return last?.effect === 'allow' ? last : null;
}

function push(
  out: RawFinding[],
  file: string,
  rule: RuleId,
  evidence: string,
  line: number | undefined,
  severity: RawFinding['severity'] = 'high',
): void {
  out.push({
    rule,
    severity,
    surface: 'settings',
    path: file,
    ...(line ? { line } : {}),
    evidence,
  });
}

export function scanSettingsText(file: string, text: string): RawFinding[] {
  const root = asObject(parseDocument(file, text));
  if (!root) return [];
  const out: RawFinding[] = [];
  const tree = jsonTree(file, text);
  const lineOf = lineIndex(text);
  const scopes = scopesOf(root);

  // The literal boolean only, and the key alone is the evidence.
  const switchedOff = hooksSwitchedOff(file, root);
  if (switchedOff) {
    const key = switchedOff[switchedOff.length - 1] as string;
    push(out, file, 'hooks_disabled', switchedOff.join('.'), lineAt(text, tree, switchedOff, key, lineOf), 'critical');
  }

  // The evidence is the table's own key and value, never text from the file.
  for (const { row, held } of approvalsSwitchedOff(file, root)) {
    const first = held[0].key;
    const line = lineAt(text, tree, first, first[first.length - 1] as string, lineOf);
    const evidence = held.map(({ key, value }) => `${key.join('.')}=${value}`).join(', ');
    push(out, file, 'approvals_disabled', evidence, line, row.severity);
  }
  const allowsAll = isOpencodeConfig(file) ? opencodeAllowsAll(root) : null;
  if (allowsAll) {
    const { path: at, evidence } = allowsAll;
    const line = lineAt(text, tree, at, String(at[0]), lineOf);
    push(out, file, 'approvals_disabled', evidence, line, 'critical');
  }

  for (const { scope, path: scopePath } of scopes) {
    const allow = asObject(scope.permissions)?.allow;
    const rules: Array<{ rule: string; index?: number }> = [];
    if (typeof allow === 'string') rules.push({ rule: allow });
    else if (Array.isArray(allow))
      allow.forEach((rule, index) => {
        if (typeof rule === 'string') rules.push({ rule, index });
      });
    for (const { rule, index } of rules) {
      const shown = rule.trim();
      if (!isShellWildcard(shown)) continue;
      const jsonPath =
        index === undefined ? [...scopePath, 'permissions', 'allow'] : [...scopePath, 'permissions', 'allow', index];
      const line = lineAt(text, tree, jsonPath, shown, lineOf);
      out.push({
        rule: 'wildcard_shell_allow',
        severity: 'high',
        surface: 'settings',
        path: file,
        ...(line ? { line } : {}),
        evidence: `permissions.allow ${shown}`,
      });
    }
    if (scope.enableAllProjectMcpServers === true) {
      push(
        out,
        file,
        'project_mcp_auto_enable',
        'enableAllProjectMcpServers true',
        lineAt(text, tree, [...scopePath, 'enableAllProjectMcpServers'], 'enableAllProjectMcpServers', lineOf),
      );
    }
    const env = envObject(scope);
    if (env) {
      for (const key of Object.keys(env)) {
        if (!BASE_URL_KEY.test(key) || typeof env[key] !== 'string') continue;
        const host = offMachineHost(env[key]);
        if (!host) continue;
        push(
          out,
          file,
          'base_url_override',
          `env ${key} ${host}`,
          lineAt(text, tree, [...scopePath, 'env', key], key, lineOf),
        );
      }
    }
  }

  for (const { scope, path: scopePath } of scopes) {
    for (const server of serversIn(file, scope, scopePath)) {
      for (const key of APPROVAL_KEYS) {
        if (!Object.hasOwn(server.entry, key)) continue;
        const wildcard = approvalWildcard(server.entry[key]);
        if (!wildcard) continue;
        push(
          out,
          file,
          'wildcard_tool_approval',
          `${server.name} ${key} ${wildcard}`,
          lineAt(text, tree, [...server.path, key], key, lineOf),
        );
      }
    }
  }
  return out;
}
