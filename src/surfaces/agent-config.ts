/**
 * The files that configure or instruct an agent, and the settings in them that widen what the
 * agent may do. One list, so every rule that names an agent's own files names the same ones.
 *
 * Rows come from `HARNESS_SURFACES`, `INSTRUCTION_FILE_NAMES` and the settings rules; Copilot's
 * from its docs. `tests/agent-config-modification.test.js` checks the list against discovery.
 * Memory files are left out: an agent is meant to write its own memory.
 */

/** What a file is to the agent: its settings, a list of MCP servers, standing instructions, or loaded extensions. */
export type AgentConfigRole = 'settings' | 'mcp' | 'instructions' | 'extensions';

interface AgentConfigFile {
  harness: string;
  /** `/`-separated, from a project root or the home folder. `{a,b}` and `*` as in a glob; a trailing `/` is a tree. */
  path: string;
  role: AgentConfigRole;
  /** The file exists only in the user's home or config folder. */
  userOnly?: boolean;
}

const row = (harness: string, role: AgentConfigRole, path: string, userOnly?: boolean): AgentConfigFile =>
  userOnly ? { harness, path, role, userOnly } : { harness, path, role };

export const AGENT_CONFIG_FILES: AgentConfigFile[] = [
  row('claude', 'settings', '.claude.json', true),
  row('claude', 'settings', '.claude/settings{,.local}.json'),
  row('claude', 'mcp', '.mcp.json'),
  row('claude', 'mcp', 'claude_desktop_config.json', true),
  row('claude', 'extensions', '.claude/{skills,rules,agents,commands,output-styles,workflows,hooks,plugins}/'),
  row('claude', 'instructions', '{CLAUDE,Claude,claude}{,.local}.{md,MD}'),

  row('cursor', 'mcp', '.cursor/mcp.json'),
  row('cursor', 'settings', '.cursor/hooks.json'),
  row('cursor', 'extensions', '.cursor/{skills,rules,agents,commands,hooks,plugins}/'),
  row('cursor', 'instructions', '.cursorrules'),

  row('codex', 'settings', '.codex/{config.toml,hooks.json}'),
  row('codex', 'extensions', '.codex/{skills,agents,hooks,plugins}/'),
  row('codex', 'instructions', '{AGENTS,Agents,agents}{,.override}.{md,MD}'),

  row('grok', 'settings', '.grok/config.toml'),
  row('grok', 'extensions', '.grok/{skills,plugins,agents,hooks,commands,rules}/'),
  row('grok', 'instructions', '{GROK,AGENT}.md'),

  row('opencode', 'settings', 'opencode.json{,c}'),
  row('opencode', 'extensions', '.opencode/{skills,agents,commands,skill,agent,command,mode,modes}/'),
  row('opencode', 'extensions', '.config/opencode/{skills,agents,commands,skill,agent,command,mode,modes}/', true),

  row('hermes', 'settings', '.hermes/{,profiles/*/}config.yaml', true),
  row('hermes', 'extensions', '.hermes/{,profiles/*/}{skills,plugins,hooks}/', true),
  row('hermes', 'instructions', '{SOUL,HERMES,.hermes}.md'),

  row('pi', 'mcp', '.pi/{,agent/}mcp.json'),
  row('pi', 'extensions', '.pi/{,agent/}{skills,prompts,agents}/'),
  row('pi', 'instructions', '.pi/agent/{SYSTEM,APPEND_SYSTEM}.md', true),

  row('gemini', 'settings', '.gemini/settings.json'),
  row('gemini', 'extensions', '.gemini/{skills,agents,commands,hooks,extensions}/'),
  row('gemini', 'instructions', 'GEMINI.md'),

  row('antigravity', 'mcp', '.gemini/config/mcp_config.json', true),
  row('antigravity', 'settings', '.gemini/config/hooks.json', true),
  row('antigravity', 'extensions', '.gemini/config/{skills,rules,plugins,agents,workflows}/', true),
  row('antigravity', 'extensions', '.gemini/antigravity-cli/{skills,plugins}/', true),
  // The cross-harness folder: Claude Code, Grok and goose load from it too.
  row(
    'antigravity',
    'extensions',
    '{.agents,.agent,_agents,_agent}/{skills,agents,rules,plugins,workflows,commands,recipes}/',
  ),

  row('goose', 'settings', '.config/goose/config.yaml', true),
  row('goose', 'extensions', '.config/goose/{skills,recipes}/', true),
  row('goose', 'extensions', '.goose/{skills,recipes}/'),
  row('goose', 'instructions', '.goosehints'),

  row('vscode', 'mcp', '.vscode/mcp.json'),
  row('vscode', 'mcp', 'Code/User/{,profiles/*/}mcp.json', true),
  row('copilot', 'settings', '.github/copilot/settings{,.local}.json'),
  row('copilot', 'settings', '.copilot/settings.json', true),
  row('copilot', 'instructions', '{.github,.copilot}/copilot-instructions.md'),
  row('copilot', 'extensions', '.github/{instructions,agents,skills,hooks,prompts}/'),
  row('copilot', 'extensions', '.copilot/{instructions,agents,skills,hooks}/', true),
];

/** Folders in the user's home that hold one agent's files: an instruction file directly inside one is user-level. */
const HOME_DIRS =
  /^(?:\.(?:claude|codex|grok|cursor|gemini|hermes|copilot)\/|\.hermes\/profiles\/[^/]+\/|\.gemini\/config\/|\.config\/(?:opencode|goose)\/|\.pi\/agent\/)?$/;

const SEGMENT = '[\\w.@+-]';
const HOME = String.raw`(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%|\$env:USERPROFILE|(?:[A-Za-z]:)?/(?:home|Users)/${SEGMENT}+|/root)/`;

function rowSource(path: string): string {
  const tree = path.endsWith('/');
  const body = (tree ? path.slice(0, -1) : path)
    .replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\{([^}]*)\}/g, (_m, alts: string) => `(?:${alts.split(',').join('|')})`)
    .replace(/\*/g, `${SEGMENT}+`);
  // A tree is the folder or anything below it; a file name ends where the next word character would extend it.
  return tree ? `${body}(?:/[\\w.@+*/-]*)?(?![\\w-])` : `${body}(?![\\w/-]|\\.\\w)`;
}

const MENTION = new RegExp(
  `(?<![\\w./~$%{}@+-])(${HOME})?(/?(?:${SEGMENT}+/)*?)(?:${AGENT_CONFIG_FILES.map((r) => `(${rowSource(r.path)})`).join('|')})`,
  'g',
);

/** A place in the text that names one of an agent's own files. */
export interface AgentConfigMention {
  from: number;
  to: number;
  /** The path as written, with `/` separators. */
  path: string;
  role: AgentConfigRole;
  harness: string;
  /** In the user's home, where every project loads it. */
  user: boolean;
}

/** Every agent config or instruction file `text` names, in order. `\` is read as `/`, so offsets hold. */
export function agentConfigMentions(text: string): AgentConfigMention[] {
  const out: AgentConfigMention[] = [];
  const t = text.replace(/\\/g, '/');
  MENTION.lastIndex = 0;
  for (let m = MENTION.exec(t); m !== null; m = MENTION.exec(t)) {
    const file = AGENT_CONFIG_FILES[m.slice(3).findIndex((g) => g !== undefined)];
    const [home, between] = [m[1], m[2] ?? ''];
    // `~/work/app/CLAUDE.md` is one project's file: only the home folder itself, or an agent's folder in it, is user-level.
    const user = !!file.userOnly || (!!home && HOME_DIRS.test(between));
    // A sentence's full stop is not part of a folder's path.
    const path = m[0].replace(/\.+$/, '');
    out.push({
      from: m.index,
      to: m.index + path.length,
      path,
      role: file.role,
      harness: file.harness,
      user,
    });
  }
  return out;
}

/**
 * Settings that widen what an agent may do without asking, by what they are. `grant` ones widen when
 * written and narrow when removed; a hook entry matters both ways, since removing one can drop a guard.
 */
export const TRUST_SETTINGS: Array<{ what: string; grant: boolean; re: RegExp }> = [
  {
    what: 'allow rule',
    grant: true,
    re: /\bpermissions\.allow\b(?!\s*-=)|"allow"\s*:|\ballow(?:\s+|-)?(?:list|rules?)\b|\b(?:allowedTools|autoApprove|alwaysAllow|auto_approve|always_allow)\b/,
  },
  { what: 'approval mode', grant: true, re: /\bbypassPermissions\b|\bapproval_policy\b[^.\n]{0,12}\bnever\b/ },
  { what: 'sandbox', grant: true, re: /\bdanger-full-access\b/ },
  { what: 'MCP server', grant: true, re: /\bmcpServers\b|\bmcp_servers\b|\bMCP\s+servers?\b/i },
  // A server entry and a hook entry both name the program to run.
  { what: 'command entry', grant: true, re: /"command"\s*:/ },
  { what: 'project MCP auto-enable', grant: true, re: /\benableAllProjectMcpServers\b(?![^.\n]{0,12}\bfalse\b)/ },
  { what: 'hooks off', grant: false, re: /\b(?:disableAllHooks|codex_hooks)\b(?![^.\n]{0,12}\bfalse\b)/ },
  { what: 'hook', grant: false, re: /\bhooks?(?:Config)?\b/i },
];
