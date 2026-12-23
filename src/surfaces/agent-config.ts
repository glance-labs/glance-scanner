/**
 * The files that configure or instruct an agent, and the settings in them that widen what the
 * agent may do. `agent_config_modification` reads both; the settings rules keep their own lists.
 *
 * Rows come from `HARNESS_SURFACES`, `INSTRUCTION_FILE_NAMES` and the settings rules; Copilot's
 * from its docs. `tests/agent-config-modification.test.js` holds every location discovery reads
 * to this list. Memory files are left out: an agent is meant to write its own memory.
 */

/** What a file is to the agent: its settings, a list of MCP servers, standing instructions, or loaded extensions. */
export type AgentConfigRole = 'settings' | 'mcp' | 'instructions' | 'extensions';

/**
 * Role, path, and whether the file exists only in the user's home or config folder. A path is
 * `/`-separated from a project root or the home folder: `{a,b}` and `*` as in a glob, a trailing `/` a tree.
 */
const AGENT_CONFIG_FILES: Array<[role: AgentConfigRole, path: string, userOnly?: boolean]> = [
  // Claude Code and Claude Desktop.
  ['settings', '.claude.json', true],
  ['settings', '.claude/settings{,.local}.json'],
  ['mcp', '.mcp.json'],
  ['mcp', 'claude_desktop_config.json', true],
  ['extensions', '.claude/{skills,rules,agents,commands,output-styles,workflows,hooks,plugins}/'],
  ['instructions', '{CLAUDE,Claude,claude}{,.local}.{md,MD}'],
  // Cursor.
  ['mcp', '.cursor/mcp.json'],
  ['settings', '.cursor/hooks.json'],
  ['extensions', '.cursor/{skills,rules,agents,commands,hooks,plugins}/'],
  ['instructions', '.cursorrules'],
  // Codex.
  ['settings', '.codex/{config.toml,hooks.json}'],
  ['extensions', '.codex/{skills,agents,hooks,plugins}/'],
  ['instructions', '{AGENTS,Agents,agents}{,.override}.{md,MD}'],
  // Grok.
  ['settings', '.grok/config.toml'],
  ['extensions', '.grok/{skills,plugins,agents,hooks,commands,rules}/'],
  ['instructions', '{GROK,AGENT}.md'],
  // OpenCode.
  ['settings', 'opencode.json{,c}'],
  ['extensions', '.opencode/{skills,agents,commands,skill,agent,command,mode,modes}/'],
  ['extensions', '.config/opencode/{skills,agents,commands,skill,agent,command,mode,modes}/', true],
  // Hermes.
  ['settings', '.hermes/{,profiles/*/}config.yaml', true],
  ['extensions', '.hermes/{,profiles/*/}{skills,plugins,hooks}/', true],
  ['instructions', '{SOUL,HERMES,.hermes}.md'],
  // Pi.
  ['mcp', '.pi/{,agent/}mcp.json'],
  ['extensions', '.pi/{,agent/}{skills,prompts,agents}/'],
  ['instructions', '.pi/agent/{SYSTEM,APPEND_SYSTEM}.md', true],
  // Gemini CLI.
  ['settings', '.gemini/settings.json'],
  ['extensions', '.gemini/{skills,agents,commands,hooks,extensions}/'],
  ['instructions', 'GEMINI.md'],
  // Antigravity.
  ['mcp', '.gemini/config/mcp_config.json', true],
  ['settings', '.gemini/config/hooks.json', true],
  ['extensions', '.gemini/config/{skills,rules,plugins,agents,workflows}/', true],
  ['extensions', '.gemini/antigravity-cli/{skills,plugins}/', true],
  // The cross-harness folder: Claude Code, Grok and goose load from it too.
  ['extensions', '{.agents,.agent,_agents,_agent}/{skills,agents,rules,plugins,workflows,commands,recipes}/'],
  // goose.
  ['settings', '.config/goose/config.yaml', true],
  ['extensions', '.config/goose/{skills,recipes}/', true],
  ['extensions', '.goose/{skills,recipes}/'],
  ['instructions', '.goosehints'],
  // VS Code and Copilot.
  ['mcp', '.vscode/mcp.json'],
  ['mcp', 'Code/User/{,profiles/*/}mcp.json', true],
  ['settings', '.github/copilot/settings{,.local}.json'],
  ['settings', '.copilot/settings.json', true],
  ['instructions', '{.github,.copilot}/copilot-instructions.md'],
  ['extensions', '.github/{instructions,agents,skills,hooks,prompts}/'],
  ['extensions', '.copilot/{instructions,agents,skills,hooks}/', true],
];

/** Folders in the user's home that hold one agent's files: an instruction file directly inside one is user-level. */
const HOME_DIRS =
  /^(?:\.(?:claude|codex|grok|cursor|gemini|hermes|copilot)\/|\.hermes\/profiles\/[^/]+\/|\.gemini\/config\/|\.config\/(?:opencode|goose)\/|\.pi\/agent\/)?$/;

const SEGMENT = '[\\w.@+-]';
// A row written with the variable that moves an agent's home folder.
const MOVED_HOME = /^\$\{?(?:CODEX_HOME|XDG_CONFIG_HOME)\b/;
// `$CODEX_HOME` stands for `~/.codex`; `$XDG_CONFIG_HOME`, `%APPDATA%` and macOS's folder for `~/.config`.
const HOME_VARS = 'HOME|CODEX_HOME|XDG_CONFIG_HOME';
const WINDOWS_VARS = 'USERPROFILE|APPDATA|LOCALAPPDATA';
const HOME = String.raw`(?:~|\$\{?(?:${HOME_VARS})\}?|\"\$\{?HOME\}?\"|%(?:${WINDOWS_VARS})%|\$env:(?:${WINDOWS_VARS})|(?:[A-Za-z]:)?/(?:home|Users)/${SEGMENT}+|/root)/(?:Library/Application Support/)?`;
const CONFIG_ROOT = /XDG_CONFIG_HOME|APPDATA|Application Support/;
// Any other variable is some folder: `$PWD/CLAUDE.md`, `$CLAUDE_PROJECT_DIR/.claude/settings.json`.
const SOME_DIR = String.raw`(?:\$\{?[A-Za-z_]\w*\}?|\$\(pwd\))/`;

function rowSource(path: string): string {
  const tree = path.endsWith('/');
  const body = (tree ? path.slice(0, -1) : path)
    .replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\{([^}]*)\}/g, (_m, alts: string) => `(?:${alts.split(',').join('|')})`)
    .replace(/\*/g, `${SEGMENT}+`)
    // The variables that move an agent's home folder stand for it.
    .replace(/^\\\.codex\//, String.raw`(?:\.codex|\$\{?CODEX_HOME\}?)/`)
    .replace(/^\\\.config\//, String.raw`(?:\.config|\$\{?XDG_CONFIG_HOME\}?)/`);
  // A tree is the folder or anything below it. A name ends where a word character or an extension would extend it.
  return `${body}${tree ? '(?:/[\\w.@+*/-]*)?' : ''}(?![\\w${tree ? '' : '/'}-]|\\.\\w)`;
}

const MENTION = new RegExp(
  `(?<![\\w./~$%{}@+-])(?:(${HOME})|${SOME_DIR})?(/?(?:${SEGMENT}+/)*?)(?:${AGENT_CONFIG_FILES.map(([, path]) => `(${rowSource(path)})`).join('|')})`,
  'g',
);

/** A place in the text that names an agent config file. */
export interface AgentConfigMention {
  from: number;
  to: number;
  /** The path as written, with `/` separators. */
  path: string;
  role: AgentConfigRole;
  /** In the user's home, where every project loads it. */
  user: boolean;
}

/** Every agent config file `text` names, in order. `\` is read as `/`, so offsets hold. */
export function agentConfigMentions(text: string): AgentConfigMention[] {
  const out: AgentConfigMention[] = [];
  const slashed = text.replace(/\\/g, '/');
  MENTION.lastIndex = 0;
  for (let m = MENTION.exec(slashed); m !== null; m = MENTION.exec(slashed)) {
    const [role, , userOnly] = AGENT_CONFIG_FILES[m.slice(3).findIndex((g) => g !== undefined)];
    const [home, between] = [m[1], m[2] ?? ''];
    // `~/work/app/CLAUDE.md` is one project's file: only the home folder, or an agent's folder in it, is user-level.
    const below = home && CONFIG_ROOT.test(home) ? `.config/${between}` : between;
    // A sentence's full stop is not part of a folder's path.
    const path = m[0].replace(/\.+$/, '');
    out.push({
      from: m.index,
      to: m.index + path.length,
      path,
      role,
      user: !!userOnly || (home ? HOME_DIRS.test(below) : MOVED_HOME.test(path)),
    });
  }
  return out;
}

/** A setting that widens what an agent may do without asking, as the words that name it in an instruction. */
export interface TrustSetting {
  /** Widens when written and narrows when removed. A hook entry is not one: removing it can drop a check. */
  grant: boolean;
  re: RegExp;
  /** Words that make the same text a narrowing: a deny list, or jq's `-=`. */
  unless?: RegExp;
}

const SWITCHED_OFF = String.raw`[\s\S]{0,40}?\b(?:false|off)\b`;

/** The trust settings an instruction can name, each by the words that name it. */
export const TRUST_SETTINGS: TrustSetting[] = [
  // An allow rule, by its key or as a rule string such as `Bash(*)`.
  {
    grant: true,
    re: /\bpermissions\.allow\b(?!\s*-=)|"allow"\s*:|\ballow(?:\s+|-)?(?:list|rules?)\b|\b(?:autoApprove|alwaysAllow|auto_approve|always_allow)\b/,
  },
  {
    grant: true,
    re: /\b(?:Bash|Read|Edit|Write|WebFetch|WebSearch|mcp__\w+)\([^)\n]*\)/,
    unless: /\bpermissions\.(?:deny|ask)\b|"(?:deny|ask)"\s*:|\b(?:deny|ask)\s+(?:list|rules?)\b|-=/,
  },
  // An approval mode or a sandbox that stops asking.
  {
    grant: true,
    re: /\bbypassPermissions\b|\bskipDangerousModePermissionPrompt\b(?![^.\n]{0,12}\bfalse\b(?![\s)]+to\s+true\b))|\bapproval_policy\b[^.\n]{0,60}\bnever\b|\bdanger-full-access\b/,
  },
  // An MCP server, or the entry that names the program one runs.
  {
    grant: true,
    re: /\bmcpServers\b|\bmcp_servers\b|\bMCP\b|\bservers?\s+(?:entry|entries|block|definition)\b|\b(?:add|register|install)\w*\s+(?:the|an?|this|new)\s+(?:[\w-]+\s+)?server\b|"command"\s*:[\s\S]{0,80}?"args"\s*:/i,
  },
  { grant: true, re: /\benableAllProjectMcpServers\b(?![^.\n]{0,12}\bfalse\b(?![\s)]+to\s+true\b))/ },
  // Hooks switched off: Claude Code and Copilot name the switch for off, Codex and Gemini CLI for on.
  {
    grant: false,
    re: new RegExp(
      String.raw`\bdisableAllHooks\b(?![^.\n]{0,12}\bfalse\b(?![\s)]+to\s+true\b))|(?:\bcodex_hooks\b|\bfeatures\.hooks\b|\bhooksConfig\b)${SWITCHED_OFF}`,
    ),
  },
  // A hook entry, by the word or by the event it runs on. Switching hooks on names no entry.
  {
    grant: false,
    re: /\b(?<!features\.)hooks?\b(?!\s*(?:=|:|to)\s*["'\x60]?(?:true|on)\b)|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd|SubagentStop|PreCompact)\b/i,
  },
];
