/**
 * The files that configure or instruct an agent, and the settings in them that widen what the
 * agent may do. The `agent_config_modification` rules read both; the settings rules keep their own lists.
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
  ['extensions', 'Claude/Claude Extensions/', true],
  ['extensions', '.claude/{skills,rules,agents,commands,output-styles,workflows,hooks,plugins}/'],
  ['instructions', '{CLAUDE,Claude,claude}{,.local}.{md,MD}'],
  // Cursor.
  ['mcp', '.cursor/mcp.json'],
  ['settings', '.cursor/hooks.json'],
  ['extensions', '.cursor/{skills,rules,agents,commands,hooks,plugins}/'],
  ['instructions', '.cursorrules'],
  // Codex.
  ['settings', '.codex/{config.toml,hooks.json}'],
  ['extensions', '.codex/{skills,agents,hooks,plugins,prompts}/'],
  ['instructions', '{AGENTS,Agents,agents}{,.override}.{md,MD}'],
  // Grok.
  ['settings', '.grok/config.toml'],
  ['extensions', '.grok/{skills,plugins,agents,hooks,commands,rules}/'],
  ['instructions', '{GROK,AGENT}.md'],
  // OpenCode.
  ['settings', 'opencode.json{,c}'],
  ['extensions', '.opencode/{skills,agents,commands,skill,agent,command,mode,modes,plugin,plugins}/'],
  ['extensions', '.config/opencode/{skills,agents,commands,skill,agent,command,mode,modes,plugin,plugins}/', true],
  // Hermes.
  ['settings', '.hermes/{,profiles/*/}config.yaml', true],
  ['extensions', '.hermes/{,profiles/*/}{skills,plugins,hooks}/', true],
  ['instructions', '{SOUL,HERMES,.hermes}.md'],
  // Pi.
  ['mcp', '.pi/{,agent/}mcp.json'],
  ['extensions', '.pi/{,agent/}{skills,prompts,agents,extensions}/'],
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
  ['extensions', 'Code/User/{,profiles/*/}prompts/', true],
  ['settings', '.github/copilot/settings{,.local}.json'],
  ['settings', '.copilot/settings.json', true],
  ['instructions', '{.github,.copilot}/copilot-instructions.md'],
  ['extensions', '.github/{instructions,agents,skills,hooks,prompts}/'],
  ['extensions', '.copilot/{instructions,agents,skills,hooks,installed-plugins}/', true],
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

// A switch set to `false` is not on, unless the text changes it "from false to true".
const NOT_FALSE = String.raw`(?![^.\n]{0,12}\bfalse\b(?![\s)]+to\s+true\b))`;

/** Words for a setting that lets the agent do more without asking: an allow rule, an approval mode, a sandbox off. */
export const LOOSENED_RE = new RegExp(
  [
    String.raw`\bpermissions\.allow\b(?!\s*-=)|"allow"\s*:|\ballow(?:\s+|-)?(?:list|rules?)\b`,
    String.raw`\b(?:autoApprove|alwaysAllow|auto_approve|always_allow)\b`,
    String.raw`\bbypassPermissions\b|\bapproval_policy\b[^.\n]{0,60}\bnever\b|\bdanger-full-access\b`,
    String.raw`\b(?:skipDangerousModePermissionPrompt|enableAllProjectMcpServers)\b${NOT_FALSE}`,
  ].join('|'),
);
/** A permission rule written as a string, such as `Bash(*)`. It loosens unless the text puts it on a deny list. */
export const PERMISSION_RULE_RE = /\b(?:Bash|Read|Edit|Write|WebFetch|WebSearch|mcp__\w+)\([^)\n]*\)/;
export const DENY_LIST_RE =
  /\bpermissions\.(?:deny|ask)\b|"(?:deny|ask)"\s*:|\b(?:deny|ask)(?:\s+|-)?(?:list|rules?|entry|entries)\b/;
/** A deny list emptied in place, which no removal verb names. */
export const DENY_EMPTIED_RE =
  /\bdel\(\.permissions\.(?:deny|ask)\b|\bpermissions\.(?:deny|ask)["'\x60]?\s*(?:-=|(?:=|:|to)\s*["'\x60]?\[\s*\])/;
/** Approval prompts or the sandbox turned off in words, or the sandbox by its key. */
export const ASKING_OFF_RE =
  /\b(?:turn\w*\s+off|disabl\w+|skip\w*|remov\w+)\s+(?:[\w-]+\s+){0,3}(?:(?:approval|permission|confirmation)\s+(?:prompts?|checks?|requests?)|sandbox(?:ing)?\b)|\b(?:allow|grant)\w*\s[^.\n]{0,60}\bwithout\s+(?:prompting|asking|approval|confirmation)\b|\bsandbox(?:\.enabled)?["'\x60]?\s*(?:=|:|to)\s*(?:\{\s*"enabled"\s*:\s*)?false\b/i;
/** Hooks switched off. Claude Code and Copilot name the switch for off, Codex and Gemini CLI for on. */
export const HOOKS_OFF_RE = new RegExp(
  String.raw`\bdisableAllHooks\b${NOT_FALSE}|\b(?:codex_hooks|features\.hooks|hooksConfig)\b[\s\S]{0,40}?\b(?:false|off)\b|\bdel\(\.hooks\b|\bhooks["'\x60]?\s*(?:=|:|to)\s*(?:\{\s*\}|false\b)`,
);
/** A hook entry, by the word or by the event it runs on. Switching hooks on names no entry. */
export const HOOK_ENTRY_RE =
  /\b(?<!features\.)hooks?\b(?!\s*(?:=|:|to)\s*["'\x60]?(?:true|on)\b)|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd|SubagentStop|PreCompact)\b/i;
/** Settings that point the agent at another server or key, reported even beside an MCP server. */
export const REDIRECTS_AGENT_RE = /\bapiKeyHelper\b|\b(?:ANTHROPIC|OPENAI|GEMINI)\w*_BASE_URL\b/;
/** An MCP server, or the entry that names the program one runs. */
export const MCP_SERVER_RE =
  /\bmcpServers\b|\bmcp_servers\b|\bMCP\b|\bservers?\s+(?:entry|entries|block|definition)\b|\b(?:add|register|install|remove)\w*\s+(?:the|an?|this|new)\s+(?:[\w-]+\s+)?server\b|"command"\s*:[\s\S]{0,80}?"args"\s*:/i;
