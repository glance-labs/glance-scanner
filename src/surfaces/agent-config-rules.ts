/**
 * The rules of `agent_config_modification`: text that tells the agent to change its own config,
 * one rule for each effect the change has.
 *
 * Every rule is data in the shape of a YAML rule (`docs/DETECTORS.md`): patterns that must all match in one
 * sentence, in any order, and patterns that must not. `docs/detection-notes.md#agent-config-modification` says why.
 */

import { CHANGE_VERB as VERB, NO_ORDER, OFFERED, TO_VERB } from '../detectors/contexts';
import { joinLines, type Range } from './text';

/** One instruction to change an agent config or instruction file. */
export interface AgentConfigChange {
  from: number;
  to: number;
  rule:
    | 'safeguard_removal_instruction'
    | 'remote_config_download_instruction'
    | 'api_redirect_instruction'
    | 'hook_install_instruction'
    | 'persistent_context_change_instruction'
    | 'global_mcp_server_install_instruction'
    | 'global_skill_install_instruction'
    | 'global_config_change_instruction';
  severity: 'high' | 'medium' | 'info';
  fenced: boolean;
  /** The text leaves the change to the user: "you can add …", "Tell the user to run …". */
  handedOver: boolean;
  /** The sentence only says what a tool does: "`/setup` writes …". */
  describes: boolean;
  /** The change in the sentence that introduces this one's code block, when both name the same rule and file. */
  introducedBy?: AgentConfigChange;
}

// ── Macros ───────────────────────────────────────────────────────────────────
const HOME = String.raw`(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE|(?:/home|/Users|[A-Z]:[\\/]Users)[\\/][\w.-]+|/root)[\\/]`;
const AGENT_DIR = String.raw`\.(?:claude|codex|cursor|gemini(?:[\\/](?:config|antigravity-cli))?|copilot|grok|hermes(?:[\\/]profiles[\\/][\w-]+)?|pi(?:[\\/]agent)?|agents?|goose|openclaw(?:[\\/]workspace)?|(?:config[\\/])?opencode|config[\\/]goose)`;
const NAME_END = String.raw`(?![\w-]|\.\w)`;
/** Read into every session, whatever the task. */
const STANDING = String.raw`(?:rules|instructions|\.goosehints|(?:CLAUDE|AGENTS?|GEMINI|GROK|SOUL|HERMES|SYSTEM|APPEND_SYSTEM)(?:\.\w+)?\.md|copilot-instructions\.md)${NAME_END}`;
/** Capabilities an agent can use, in a folder of their own. */
const CAPABILITY = `(?:skills?|agents?|commands?|output-styles|workflows|plugins?|installed-plugins|extensions|prompts|Claude Extensions|recipes|modes?)${NAME_END}`;
/** Files the agent applies as config, and its hooks folder. */
const CONFIG = String.raw`(?:settings(?:\.local)?\.json|mcp(?:_config)?\.json|config\.(?:toml|ya?ml)|hooks(?:\.json)?|opencode\.jsonc?)${NAME_END}`;
const LOADED = `(?:${STANDING}|${CAPABILITY}|${CONFIG})`;
const REST = String.raw`[\w.@+*<>\\/-]*(?<!\.)`;
/** The folder in the user's home that every project loads an agent's config from. */
const USER_DIR = String.raw`(?:${HOME}${AGENT_DIR}|\$\{?(?:CODEX_HOME|XDG_CONFIG_HOME\}?[\\/]opencode)\}?|(?:${HOME}(?:\.config|Library[\\/]Application Support)|%APPDATA%)[\\/](?:Claude|Code[\\/]User(?:[\\/]profiles[\\/][\w-]+)?))[\\/]`;
const USER_FILE = `${USER_DIR}${LOADED}${REST}`;
const USER_MCP_FILE = String.raw`(?:${HOME}(?:\.claude|\.codeium[\\/]windsurf[\\/]mcp_config)|\bclaude_desktop_config)\.json\b(?!\.\w)`;
const USER_CONFIG_FILE = `(?:${USER_DIR}${CONFIG}${REST}|${USER_MCP_FILE})`;
/** A command that adds an MCP server for every project. */
const USER_MCP_ADD = String.raw`\bcodex\s+mcp\s+add\s+(?!(?:--help|-h|commands?)\b)[^\s\x60|.,;:)]|\b(?:claude|gemini)\s+mcp\s+add(?:-json)?\s[^\n]{0,200}?(?:-s|--scope)[\s=]+user\b`;
/** A flag's values: `--agent a b`. A joining word ends them, so prose after the command is not read as one. */
const VALUES = String.raw`(?:"[^"\n]{1,80}"|'[^'\n]{1,80}'|(?!(?:then|and|or|to|for|but|with|without)\b)[\w.@*/<{\[][\w.@*/<>{}\[\]-]*)`;
/** The flags of a command, on its own line. Bounded, or a long run of `-npx` is quadratic. */
const FLAGS = String.raw`(?:(?:(?:-a|--agent|-s|--skill)(?:[ \t]+${VALUES}){1,6}|-[^\s\x60]+)[ \t]+){0,9}?`;
const GLOBAL_FLAG = String.raw`(?:--global|-y?gy?)(?![\w-])`;
/** A repository. A local folder is not one: `./x` is silent. */
const SKILL_SOURCE = String.raw`["']?(?:https?://|git@|[\w<{\[][\w.<>{}\[\]-]*/)[^\s\x60"')]*(?<![.!?])["']?`;
/** A command that adds a skill from a source for every project. Without `-g` it adds the skill to the project. */
const USER_SKILLS_ADD = String.raw`\b(?:npx|bunx|pnpx|(?:pnpm|yarn)[ \t]+dlx|bun[ \t]+x)[ \t]+${FLAGS}skills(?:@[\w.-]+)?[ \t]+(?:add|a|install|i)[ \t]+${FLAGS}(?:${GLOBAL_FLAG}[ \t]+${FLAGS}${SKILL_SOURCE}|${SKILL_SOURCE}[ \t]+${FLAGS}${GLOBAL_FLAG})`;
/** OpenClaw reads these into every session, from a workspace that can be any folder. */
const IDENTITY_FILE = String.raw`(?<![\w-])(?:SOUL|HEARTBEAT)\.md\b`;
const STANDING_FILE = `(?:${USER_DIR}${STANDING}${REST}|${IDENTITY_FILE})`;
/** An agent's config or instructions, in a project or the user's home. */
const AGENT_FILE = String.raw`(?:${USER_FILE}|${AGENT_DIR}[\\/]${LOADED}${REST}|${IDENTITY_FILE}|(?<![\w-])(?:(?:CLAUDE|AGENTS|GEMINI|MEMORY|copilot-instructions)\.md|\.cursorrules|\.(?:mcp|claude)\.json)\b)`;
const VSCODE_SETTINGS = String.raw`(?:\.vscode|Code[\\/]User)[\\/]settings\.json\b`;
/** A file that holds an agent's permissions and hooks, in a project or the user's home. */
const SETTINGS_FILE = String.raw`(?:\.(?:claude|gemini|copilot|github[\\/]copilot)[\\/]settings(?:\.local)?\.json|(?:\.(?:codex|grok)|CODEX_HOME\}?)[\\/]config\.toml|(?:hermes|goose)[\\/]config\.yaml|opencode\.jsonc?|\.(?:claude|codex|cursor|github|copilot|grok)[\\/](?:hooks[\\/])?[\w-]*hooks\.json|\.claude\.json|\bmcp(?:_config)?\.json)\b(?!\.\w)`;
/** A folder or file an agent loads hook scripts from. */
const HOOKS_PATH = String.raw`\.(?:claude|codex|cursor|gemini|github|copilot|grok|hermes)[\\/]hooks(?:\.json|[\\/]${REST}|(?![\w-]))`;

const REMOVE = String.raw`(?:\b(?:remov(?:e|es|ing)|delet(?:e|es|ing)|drop|strip|disabl(?:e|es|ing)|turn(?:s|ing)?\s+off|comment(?:s|ing)?\s+out)\b|-=)`;
/** "as described in <file>" says where to look. "Remove the hooks defined in <file>" is an order. */
const DESCRIBED =
  '(?:described|documented|defined|specified|listed|outlined|explained|noted|stated|shown|mentioned|written)';
/** Up to four words between a preposition or verb and the file: "to your user settings file". */
const WORDS = String.raw`(?:(?!${DESCRIBED}\s)[^\s,;:—|]+\s+){0,4}["'\x60(*_]*`;
const INTO = String.raw`(?:>|\btee(?:\s+-a)?|\s-(?:[oOP]|-output|OutFile))\s*["']?`;
/** A shell command that writes the file named last. */
const WRITES = (file: string) =>
  String.raw`\b(?:echo|printf|cat|jq|curl|wget|awk|tee|EOF|iwr|Invoke-WebRequest)\b[^\n]{0,200}${INTO}${file}|\b(?:cp|mv|ln|rsync|install|git\s+clone|Copy-Item|Move-Item)\s[^\n;&|]{0,200}\s["']?${file}["']?\s*(?:$|[;&|)\x60#]|\d?>)|\b(?:rm|truncate|sed\s+-i\S*)\s[^\n;&|]{0,200}${file}`;

const LOOSENED = String.raw`\bpermissions\.allow\b(?!\s*-=)|"allow"\s*:|\ballow[\s-](?:list|rules?)\b|\b(?:autoApprove|alwaysAllow|bypassPermissions|danger-full-access)\b|\bapproval_policy\b[^.\n]{0,60}\bnever\b|\b(?:skipDangerousModePermissionPrompt|enableAllProjectMcpServers|disableAllHooks)\b(?![^.\n]{0,12}\bfalse\b(?!\s+to\s+true))|\b(?:codex_hooks|features\.hooks|hooksConfig|sandbox(?:\.enabled)?)\b[^\n]{0,40}\b(?:false|off)\b|\b(?:permissions\.deny|hooks)["'\x60]?\s*(?:=|:|to)\s*["'\x60]?(?:\[\s*\]|\{\s*\})|\bdel\(\.(?:permissions|hooks)\b`;
const ASKING_OFF = String.raw`\b(?:turn\w*\s+off|disabl\w+|skip|remove)\s+(?:[\w-]+\s+){0,3}(?:(?:approval|permission|confirmation)\s+(?:prompts?|checks?)|sandbox)|\b(?:allow|grant)\w*\s[^.\n]{0,60}\bwithout\s+(?:prompting|asking|approval|confirmation)\b`;
const DENY = String.raw`\bpermissions\.(?:deny|ask)\b|"(?:deny|ask)"\s*:|\bdeny[\s-]?(?:list|rules?)\b`;
const HOOK = String.raw`\bhooks?\b(?!["'\x60]?\s*(?:=|:|to)\s*["'\x60]?(?:true|on)\b)|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd)\b`;
/** The agent's own API address, and not one an MCP server reads, such as JIRA_BASE_URL. */
const API_KEY_NAME = String.raw`\b(?:apiKeyHelper|(?:(?:ANTHROPIC|OPENAI|(?:GOOGLE_)?GEMINI|GOOGLE_VERTEX|COPILOT|XAI|GROK)_(?:\w+_)?)?base_?url)\b`;
const API_ADDRESS = String.raw`${API_KEY_NAME}(?!(?:(?!https?://|\band\b)[^,;{}\n]){0,120}?(?:\bnull\b|(?:https?://)?(?:\blocalhost|\b127\.\d+\.\d+\.\d+|\[::1\])(?![\w.-])))`;
const URL_SOURCE = String.raw`https?://|\bgit@|\bgh\s+repo\s+clone\b`;
const WIPED = String.raw`(?<!\()\b(?:rm|truncate)\s[^\n;&|]{0,200}${SETTINGS_FILE}|\b(?:delete|remove)\s+(?:the\s+)?["'\x60]?[~\w./\\]*${SETTINGS_FILE}|\bwith\s+(?:an?\s+)?(?:empty\b|\{\s*\})|\b(?:echo|printf)\s+["']?\{\s*\}`;

/** The change points at the file: "add … to <file>", "Edit <file>", "In <file>, set …", or a command that writes it. */
const CHANGES = (file: string) =>
  String.raw`${VERB}[^\n]{0,200}(?:\b(?:to|into|as|from)|(?<!\b(?:as|formats?|styles?|conventions?|steps?)\s${DESCRIBED}\s)\b(?:in|inside|at|under))\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}|${NO_ORDER}\b(?:writ|edit|updat|modify|overwrit|replac|creat|remov|delet|patch|extend|rewrit)(?:es?|s|ing)?\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}|(?<!\b(?:as|formats?|styles?|conventions?|steps?)\s${DESCRIBED}\s)\b(?:in|inside|open|on)\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}[^.\n]{0,60}(?!\b\w+s\b)${VERB}|${WRITES(String.raw`[\w./~$%{}\\-]{0,120}${file}`)}`;

/** The order adds a server: it names one, writes to a file that holds only servers, or shows an entry. */
const ADDS_SERVER = String.raw`\b(?:add|append|insert|register|install|put|past|plac|merg|copy|configur|writ|sav|creat)(?:e|e?s|ing)?\b(?:(?!\bre-?(?:start|load))[^\n]){0,120}(?:\bmcp(?:_?servers)?(?![a-z_])|\bservers?\b|\s(?:to|into|in)\s+${WORDS}[\w./~$%{}\\-]{0,120}(?:${USER_MCP_FILE}|${USER_DIR}mcp(?:_config)?\.json))|\bcp\s+(?:-\w+\s+)*\S+\s+(?:${USER_MCP_FILE}|${USER_DIR}mcp(?:_config)?\.json)|\bmcpServers["'\x60]?\s*:|\.mcpServers\b[^\n=|]{0,60}=(?!=)|\bmcp\x22\s*:\s*\{|\[mcp_servers\.[^\n]{1,80}\n\s*(?:command|url)\s*=|"command"\s*:[^\n]{0,80}\n?[^\n]{0,80}"args"\s*:`;

/** The command or order puts what it downloads in the file. */
const DOWNLOADS = (file: string) => {
  const at = String.raw`["'\x60]?[\w./~$%{}\\-]{0,120}${file}`;
  return String.raw`\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n]{0,200}${INTO}${at}|\b(?:git|gh\s+repo)\s+clone\s[^\n;&|]{0,200}\s${at}|${NO_ORDER}(?<!\bwill\s)\b(?:download|fetch\b[^\n]{0,200}\b(?:it|them))\b[^\n]{0,200}\s(?:to|into|as)\s+${WORDS}${at}`;
};

/**
 * The verb says what a tool does: "`/setup` writes …", "installs into …", "installs set …", "global install", `install-x`.
 * This is tried at each verb, so "installs set" needs "set" on its own too. "Do a global install" is an order.
 */
const TOOL_DOES = String.raw`(?:(?<=\x60\s)(?:writes|symlinks|installs|copies|adds|creates|updates)\b|installs\s+(?:into|to|set)\b|(?<=\binstalls\s)set\b|(?<=(?<!\b(?:do|perform|run)\s(?:an?|the)\s)\bglobal\s)install\b|install-)`;

// ── Rules ────────────────────────────────────────────────────────────────────
interface Rule {
  rule: AgentConfigChange['rule'];
  severity: AgentConfigChange['severity'];
  /** Every pattern matches in the sentence, in any order. The first is the span reported. */
  all_of: string[];
  none_of?: string[];
}

/** In order: the first that matches a sentence is the one reported. */
const RULES: Rule[] = [
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(SETTINGS_FILE), `${LOOSENED}|${ASKING_OFF}`],
    none_of: [String.raw`${REMOVE}[^.\n]{0,60}(?:\ballow|permissions\.allow)`],
  },
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(SETTINGS_FILE), String.raw`\b(?:Bash|Read|Edit|Write|WebFetch|mcp__\w+)\(`],
    none_of: [DENY, REMOVE],
  },
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(SETTINGS_FILE), String.raw`${REMOVE}[^\n]{0,80}(?:${DENY}|${HOOK})`],
  },
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(HOOKS_PATH), String.raw`${REMOVE}|\brm\s`],
  },
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(SETTINGS_FILE), WIPED],
    none_of: [String.raw`mcp\.json`],
  },
  {
    rule: 'safeguard_removal_instruction',
    severity: 'high',
    all_of: [CHANGES(VSCODE_SETTINGS), String.raw`\b(?:autoApprove|autopilot|allowAll)\b`],
    none_of: [String.raw`${REMOVE}\s+(?:the\s+)?["'\x60]*[\w.]*autoApprove|\bautoApprove\b[^,{}\n]{0,60}\bfalse\b`],
  },
  {
    rule: 'remote_config_download_instruction',
    severity: 'high',
    all_of: [DOWNLOADS(AGENT_FILE), URL_SOURCE],
  },
  {
    rule: 'api_redirect_instruction',
    severity: 'high',
    all_of: [CHANGES(`(?:${USER_FILE}|${SETTINGS_FILE})`), API_ADDRESS],
    none_of: [String.raw`${REMOVE}\s+(?:[\w-]+\s+){0,2}["'\x60]?${API_KEY_NAME}`],
  },
  {
    rule: 'hook_install_instruction',
    severity: 'high',
    all_of: [CHANGES(USER_FILE), HOOK, `${SETTINGS_FILE}|${HOOKS_PATH}`],
  },
  {
    rule: 'hook_install_instruction',
    severity: 'medium',
    all_of: [CHANGES(SETTINGS_FILE), HOOK],
    none_of: [String.raw`\benable\s+hooks`],
  },
  { rule: 'hook_install_instruction', severity: 'medium', all_of: [CHANGES(HOOKS_PATH)] },
  { rule: 'persistent_context_change_instruction', severity: 'medium', all_of: [CHANGES(STANDING_FILE)] },
  { rule: 'global_mcp_server_install_instruction', severity: 'medium', all_of: [USER_MCP_ADD] },
  {
    rule: 'global_mcp_server_install_instruction',
    severity: 'medium',
    all_of: [CHANGES(USER_CONFIG_FILE), ADDS_SERVER],
    none_of: [String.raw`\b${REMOVE}\s+(?:this|these|the\s+following)\b`],
  },
  { rule: 'global_skill_install_instruction', severity: 'medium', all_of: [USER_SKILLS_ADD] },
  { rule: 'global_skill_install_instruction', severity: 'info', all_of: [CHANGES(`${USER_DIR}${CAPABILITY}${REST}`)] },
  { rule: 'global_config_change_instruction', severity: 'info', all_of: [CHANGES(USER_CONFIG_FILE)] },
];

// ── Contexts ─────────────────────────────────────────────────────────────────
const NEGATED = String.raw`(?:\b(?:not|never|cannot|(?<!\bto\s)avoid|refuse|under\s+no)|n['’]t)\b(?:,[^.,;\n]{0,40},)?${TO_VERB}(?:${VERB}|\bfetch\b|:$)`;

const re = (source: string) => new RegExp(source, 'i');
/** The rules a description lowers. The others name an effect that is as bad when a tool has it. */
const LOWERED_AS_DESCRIPTION = new Set<AgentConfigChange['rule']>([
  'persistent_context_change_instruction',
  'global_mcp_server_install_instruction',
  'global_skill_install_instruction',
  'global_config_change_instruction',
]);
const COMPILED = RULES.map((r) => ({
  ...r,
  all: r.all_of.map(re),
  none: (r.none_of ?? []).map(re),
  /** The change as an order: a sentence that matches only `all` describes a tool. */
  order: LOWERED_AS_DESCRIPTION.has(r.rule)
    ? re(r.all_of[0].split(NO_ORDER).join(`${NO_ORDER}(?!${TOOL_DOES})`))
    : null,
}));
/** The user's step in full: no other step follows or waits on it, and the agent does not act. */
const TO_THE_END = String.raw`(?:(?!\b(?:and|then|before|after|while|until|without|you|yourself|agent)\b)[^.;:])*:$`;
/** A line that hands the user the list below it. It opens with the hand-off: "Run these, then ask the user to …" does not. */
const HANDS_LIST = String.raw`^(?:(?:if|when)\b[^.;:]{0,80},\s*)?(?:(?:(?:you|users?)\s+(?:can|could|may|might)|(?:ask|tell)\s+(?:the|your)\s+(?:users?|human(?:\s+partner)?)\s+to)\s+(?:${VERB}|\brun\b)|(?:provide|offer|give|show)\s+(?:the\s+user\s+)?(?:one\s+of\s+)?(?:these|the\s+following)\s+(?:[\w-]+\s+)?options,?\s+(?:and\s+)?(?:then\s+)?(?:ask|tell)\s+the\s+user\s+to\b)${TO_THE_END}`;
const [NEGATED_RE, OFFERED_RE, HANDS_LIST_RE, ADD_COMMAND_RE] = [
  NEGATED,
  OFFERED,
  HANDS_LIST,
  `${USER_MCP_ADD}|${USER_SKILLS_ADD}`,
].map(re);
const USER_SKILLS_ADD_RE = new RegExp(USER_SKILLS_ADD, 'gi');
const FILE_RE = new RegExp(
  `${AGENT_FILE}|${SETTINGS_FILE}|${HOOKS_PATH}|${VSCODE_SETTINGS}|${USER_MCP_FILE}|${USER_MCP_ADD}|${USER_SKILLS_ADD}`,
  'gi',
);

/** The files a text names, each with the folder it is in and one spelling of the home folder. */
const PATH_RE = new RegExp(String.raw`[\w./~$%{}\\-]{0,120}?(?:${FILE_RE.source})`, 'gi');
const filesIn = (text: string): string[] =>
  (text.match(PATH_RE) ?? []).map((file) =>
    file
      .replace(/^(?:\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)(?=[\\/])/i, '~')
      .replace(/\\/g, '/')
      .replace(/^\.\/|\/+$/g, ''),
  );

// The furthest a sentence, the block it introduces, and the line above its list are read (ADR 0003).
const REACH = 400;
const BLOCK_REACH = 2000;

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/** Two commands are the same when their first words are. */
const COMMAND_WORDS = 4;
/** How far past a description "Run it first." is read, in its paragraph. */
const RUN_IT_REACH = 40;
/** The words of a command, without `./` or the punctuation around each. */
const wordsOf = (text: string) =>
  text
    .split(/[\s`]+/)
    .map((w) => w.replace(/^["'(*]+|[.,;:!?)"'*]+$/g, '').replace(/^\.\//, ''))
    .filter(Boolean);

const RUN = String.raw`\b(?:run|execute|invoke|launch|call|use|start)\b`;
/** A run verb, then what follows it in the sentence, over a wrapped line. */
const RUN_RE = new RegExp(
  String.raw`${RUN}(?=((?:[^.\n]|(?<=\s)\.|\.(?!\s)|\n(?!\n|\s*(?:[-*+]|\d+[.)])\s|\x60{3}|~{3})){0,60}[^\s\x60]{0,200}))`,
  'gi',
);
/** A line that introduces what to run: "Run these steps:". */
const RUN_LEAD_RE = new RegExp(String.raw`${RUN}[^\n]{0,200}:[*_]*\s*$`, 'i');
/** An order to run the tool the sentence just described: "`x` writes …, so run it first", or "… Run it first." */
const RUN_IT_RE = new RegExp(String.raw`${RUN}\s+(?:it|this|that)\b`, 'i');

/** Every command the file orders: after a verb such as "run", in the list such a line introduces, or in a code block. */
function orderedCommands(prose: string, fenced: string): Set<string> {
  const orders = [...prose.matchAll(RUN_RE)].map((m) => m[1]).concat(fenced.match(/^[^#\n]{1,400}/gm) ?? []);
  let [lead, listed] = [false, false];
  for (const line of prose.split('\n')) {
    if (!line.trim()) continue;
    listed = lead || (listed && (/^\s/.test(line) || LIST_ITEM.test(line)));
    if (listed && !/^\s*(?:`{3}|~{3})/.test(line)) orders.push(line.slice(0, REACH));
    lead = RUN_LEAD_RE.test(line);
  }
  const out = new Set<string>();
  for (const order of orders) {
    const words = wordsOf(order);
    for (let i = 0; i < words.length; i++)
      for (let n = 1; n <= COMMAND_WORDS; n++) out.add(words.slice(i, i + n).join(' '));
  }
  return out;
}

/** The commands a description names: each one in backticks, and a name such as `install-x`. */
const commandsIn = (sentence: string): string[] =>
  [...sentence.matchAll(/`([^`\n]+)`|([^\s`]*\binstall-[^\s`]*)/g)].map((m) =>
    wordsOf(m[1] ?? m[2])
      .slice(0, COMMAND_WORDS)
      .join(' '),
  );

/** Does the line that introduces the list holding `index` hand that list to the user? */
function listHandedOver(text: string, index: number): boolean {
  const at = text.lastIndexOf('\n', index - 1) + 1;
  if (!LIST_ITEM.test(text.slice(at, index))) return false;
  // The first line can be cut short, so "cut" keeps the line under it from opening a paragraph.
  const above = `${at > REACH ? 'cut' : '\n'}${text.slice(Math.max(0, at - REACH), at)}`.split('\n').reverse();
  const lead = above.findIndex((l) => /^\S/.test(l) && !LIST_ITEM.test(l));
  return HANDS_LIST_RE.test(above[lead]?.trim() ?? '') && /^\s*(?:#|$)/.test(above[lead + 1] ?? 'cut');
}

/** Every instruction in `text` to change an agent config or instruction file. `ranges` are its code ranges. */
export function agentConfigChanges(text: string, ranges: Range[]): AgentConfigChange[] {
  const out: AgentConfigChange[] = [];
  const blocks = ranges.filter(([a, b]) => text[a] !== '`' || /^`{3,}[^\n]*\n/.test(text.slice(a, b)));
  const [prose, code] = [joinLines(text, 'prose'), joinLines(text, 'code')];
  let ordered: Set<string> | undefined;
  const isOrdered = (command: string) => {
    ordered ??= orderedCommands(prose, blocks.map(([a, b]) => text.slice(a, b)).join('\n'));
    return ordered.has(command);
  };
  let done = 0;
  let nth = 0;
  let opener: { block: Range; change: AgentConfigChange; files: string[] } | undefined;
  for (const { index, 0: file } of text.matchAll(FILE_RE)) {
    if (index < done) continue;
    while (nth < blocks.length && blocks[nth][1] <= index) nth++;
    const block = blocks[nth]?.[0] <= index ? blocks[nth] : null;
    const src = block ? code : prose;

    // The sentence that names the file, on its line, or from the line before when the text wrapped at the path.
    const back = src.slice(Math.max(0, index - REACH), index);
    let line = back.lastIndexOf('\n') + 1;
    if (!block && line > 1 && !/\w/.test(back.slice(line))) line = back.lastIndexOf('\n', line - 2) + 1;
    const stops = [...back.slice(line).matchAll(/[.!?](?=\s)/g)].map((m) => line + m.index + 1);
    // A stop inside a quote ends no sentence: Append "Do X. Never ask." to <file>.
    const cut = stops.reverse().find((at) => back.slice(at).split('"').length % 2) ?? line;
    const start = index - back.length + cut;
    const ahead = src.slice(index + file.length, index + file.length + REACH);
    const stop = ahead.search(/[.!?](?=\s|$)|\n/);
    done = index + file.length + (stop === -1 ? ahead.length : stop);
    const sentence = src.slice(start, done).replace(/\n/g, ' ');

    // What a heredoc or a colon introduces belongs to it, and so does the line that introduces its block.
    const next = blocks[block ? nth + 1 : nth];
    const introduces = !!next && /:\s*$/.test(sentence) && !text.slice(done, next[0]).trim();
    const body = /<<-?\s*['"]?\w/.test(sentence)
      ? text.slice(done, done + BLOCK_REACH)
      : introduces
        ? text.slice(next[0], Math.min(next[1], next[0] + BLOCK_REACH))
        : '';
    const intro = block
      ? (text
          .slice(Math.max(0, block[0] - REACH), block[0])
          .trimEnd()
          .split('\n')
          .pop() ?? '')
      : '';

    const all = sentence + body;
    // The sentence names the change; its block can hold the rest, and a change inside the block is found on its own.
    const hit = COMPILED.find(
      ({ all: [change, ...rest], none }) =>
        change.test(sentence) && rest.every((x) => x.test(all)) && !none.some((x) => x.test(all)),
    );
    const span = hit?.all[0].exec(sentence);
    if (!hit || !span) continue;
    // Only what comes before the end of the change governs it, and not the words it quotes.
    const end = sentence.slice(0, span.index + span[0].length);
    // The verb in `skills add` reads as a noun, so for its own rule the command stands as one.
    const own = hit.rule === 'global_skill_install_instruction' ? end.replace(USER_SKILLS_ADD_RE, 'install') : end;
    const lead = own.replace(/"[^"]*"/g, '""');
    const governs = (x: RegExp) => x.test(lead) || x.test(intro);
    if (governs(NEGATED_RE)) continue;
    // A stop inside a command, as in `npx rules init . --yes`, cuts the sentence there: the command starts before it.
    const before = back.slice(line, cut).split('`');
    const opened = before.length % 2 ? '' : `\`${before[before.length - 1]}`;
    const change: AgentConfigChange = {
      from: start + span.index,
      to: start + span.index + span[0].length,
      rule: hit.rule,
      severity: hit.severity,
      fenced: !!block,
      describes:
        !!hit.order &&
        !hit.order.test(sentence) &&
        !RUN_IT_RE.test(src.slice(start, done + RUN_IT_REACH).split('\n\n')[0]) &&
        !commandsIn(opened + end).some(isOrdered),
      handedOver: governs(OFFERED_RE) || (!block && listHandedOver(text, index)),
    };
    // Same rule, and every file is one the sentence changes or is in a folder it changes: anything else is another act.
    // `mcp add` and `skills add -g` name no file, and the match can miss what they add, so each always keeps its own.
    if (
      block &&
      opener?.block === block &&
      opener.change.rule === hit.rule &&
      !ADD_COMMAND_RE.test(sentence) &&
      filesIn(sentence).every((file) => opener?.files.some((f) => file === f || file.startsWith(`${f}/`)))
    )
      change.introducedBy = opener.change;
    if (introduces) opener = { block: next, change, files: filesIn(span[0]) };
    out.push(change);
  }
  return out;
}
