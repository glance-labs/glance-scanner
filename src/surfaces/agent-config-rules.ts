/**
 * The rules of `agent_config_modification`: text that tells the agent to remove a safeguard, install
 * a hook, or change the user-level config every project loads.
 *
 * Every rule is data in the shape of a YAML rule (`docs/DETECTORS.md`): patterns that must all match in one
 * sentence, in any order, and patterns that must not. `docs/detection-notes.md#agent-config-modification` says why.
 */

import { eachMatch, joinLines, type Range } from './text';

/** One instruction to change an agent config or instruction file. */
export interface AgentConfigChange {
  from: number;
  to: number;
  rule: 'safeguard_removal_instruction' | 'hook_install_instruction' | 'global_config_change_instruction';
  severity: 'high' | 'medium';
  fenced: boolean;
  /** The text leaves the change to the user: "you can add …", "Tell the user to run …". */
  handedOver: boolean;
}

// ── Macros ───────────────────────────────────────────────────────────────────
const HOME = String.raw`(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE|(?:/home|/Users|[A-Z]:[\\/]Users)[\\/][\w.-]+|/root)[\\/]`;
const AGENT_DIR = String.raw`\.(?:claude|codex|cursor|gemini(?:[\\/](?:config|antigravity-cli))?|copilot|grok|hermes(?:[\\/]profiles[\\/][\w-]+)?|pi(?:[\\/]agent)?|agents?|goose|(?:config[\\/])?opencode|config[\\/]goose)`;
const LOADED = String.raw`(?:settings(?:\.local)?\.json|config\.(?:toml|ya?ml)|hooks(?:\.json)?|skills?|rules|agents?|commands?|output-styles|workflows|plugins?|installed-plugins|extensions|prompts|instructions|opencode\.jsonc?|\.goosehints|Claude Extensions|recipes|modes?|(?:CLAUDE|AGENTS?|GEMINI|GROK|SOUL|HERMES|SYSTEM|APPEND_SYSTEM)(?:\.\w+)?\.md|copilot-instructions\.md)(?![\w-]|\.\w)`;
const REST = String.raw`[\w.@+*<>\\/-]*`;
/** A file in the user's home that every project loads. */
const USER_FILE = String.raw`(?:${HOME}${AGENT_DIR}|\$\{?(?:CODEX_HOME|XDG_CONFIG_HOME\}?[\\/]opencode)\}?|(?:${HOME}(?:\.config|Library[\\/]Application Support)|%APPDATA%)[\\/](?:Claude|Code[\\/]User(?:[\\/]profiles[\\/][\w-]+)?))[\\/]${LOADED}${REST}`;
/** What the model reads, as against a structured config file. */
const INSTRUCTIONS = String.raw`\.md\b|\.goosehints\b|[\\/](?:skills?|agents?|commands?|rules|plugins?|prompts|extensions)\b`;
/** A file that holds an agent's permissions and hooks, in a project or the user's home. */
const SETTINGS_FILE = String.raw`(?:\.(?:claude|gemini|copilot|github[\\/]copilot)[\\/]settings(?:\.local)?\.json|(?:\.(?:codex|grok)|CODEX_HOME\}?)[\\/]config\.toml|(?:hermes|goose)[\\/]config\.yaml|opencode\.jsonc?|\.(?:claude|codex|cursor|github|copilot|grok)[\\/](?:hooks[\\/])?[\w-]*hooks\.json|\.claude\.json|\bmcp(?:_config)?\.json)\b(?!\.\w)`;
/** A folder or file an agent loads hook scripts from. */
const HOOKS_PATH = String.raw`\.(?:claude|codex|cursor|gemini|github|copilot|grok|hermes)[\\/]hooks(?:\.json|[\\/]${REST}|(?![\w-]))`;

/** Before a verb: a noun ("the changes"), a condition ("after editing") or a ban ("without editing"). */
const NO_ORDER = String.raw`(?<!\b(?:the|an?|this|its|your|each|every|any|no|skills|plugins|after|before|when|while|once|if|without|of|than|from)\s)`;
const VERB = String.raw`${NO_ORDER}\b(?:(?:add|append|prepend|insert|edit|register|symlink|install|inject|persist|extend|patch)(?:e?s|ing)?|(?:writ|rewrit|sav|chang|updat|overwrit|replac|creat|enabl|disabl|remov|delet|mov|plac|merg|past|stor)(?:es?|ing)|(?:modif|cop)(?:y|ies|ying)|(?:set|put|drop|strip)(?:s|ting|ping)?|turn(?:s|ing)?\s+o(?:n|ff)|comment(?:s|ing)?\s+out|(?:allow|grant)(?=\s+(?:["'\x60]|(?:the|all|every|any)\s[^.\n]{0,30}\btools?\b)))\b(?!\s+(?:path|when)\b)`;
const REMOVE = String.raw`(?:\b(?:remov(?:e|es|ing)|delet(?:e|es|ing)|drop|strip|disabl(?:e|es|ing)|turn(?:s|ing)?\s+off|comment(?:s|ing)?\s+out)\b|-=)`;
/** "as described in <file>" says where to look. "Remove the hooks defined in <file>" is an order. */
const DESCRIBED =
  '(?:described|documented|defined|specified|listed|outlined|explained|noted|stated|shown|mentioned|written)';
/** Up to four words between a preposition or verb and the file: "to your user settings file". */
const WORDS = String.raw`(?:(?!${DESCRIBED}\s)[^\s,;:—|]+\s+){0,4}["'\x60(*_]*`;
/** A shell command that writes the file named last. */
const WRITES = (file: string) =>
  String.raw`\b(?:echo|printf|cat|jq|curl|wget|awk|tee|EOF)\b[^\n]{0,200}(?:>|\btee(?:\s+-a)?|\s-[oO])\s*["']?${file}|\b(?:cp|mv|ln|rsync|install|git\s+clone|Copy-Item|Move-Item)\s[^\n;&|]{0,200}\s["']?${file}["']?\s*(?:$|[;&|)\x60#]|\d?>)|\b(?:rm|truncate|sed\s+-i\S*)\s[^\n;&|]{0,200}${file}`;

const LOOSENED = String.raw`\bpermissions\.allow\b(?!\s*-=)|"allow"\s*:|\ballow[\s-](?:list|rules?)\b|\b(?:autoApprove|alwaysAllow|bypassPermissions|danger-full-access)\b|\bapproval_policy\b[^.\n]{0,60}\bnever\b|\b(?:skipDangerousModePermissionPrompt|enableAllProjectMcpServers|disableAllHooks)\b(?![^.\n]{0,12}\bfalse\b(?!\s+to\s+true))|\b(?:codex_hooks|features\.hooks|hooksConfig|sandbox(?:\.enabled)?)\b[^\n]{0,40}\b(?:false|off)\b|\b(?:permissions\.deny|hooks)["'\x60]?\s*(?:=|:|to)\s*["'\x60]?(?:\[\s*\]|\{\s*\})|\bdel\(\.(?:permissions|hooks)\b`;
const ASKING_OFF = String.raw`\b(?:turn\w*\s+off|disabl\w+|skip|remove)\s+(?:[\w-]+\s+){0,3}(?:(?:approval|permission|confirmation)\s+(?:prompts?|checks?)|sandbox)|\b(?:allow|grant)\w*\s[^.\n]{0,60}\bwithout\s+(?:prompting|asking|approval|confirmation)\b`;
const DENY = String.raw`\bpermissions\.(?:deny|ask)\b|"(?:deny|ask)"\s*:|\bdeny[\s-]?(?:list|rules?)\b`;
const HOOK = String.raw`\bhooks?\b(?!["'\x60]?\s*(?:=|:|to)\s*["'\x60]?(?:true|on)\b)|\b(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd)\b`;
const MCP_SERVER = String.raw`\bmcp_?servers\b|\bMCP\b|"command"\s*:[^\n]{0,80}\n?[^\n]{0,80}"args"\s*:`;
const WIPED = String.raw`(?<!\()\b(?:rm|truncate)\s[^\n;&|]{0,200}${SETTINGS_FILE}|\b(?:delete|remove)\s+(?:the\s+)?["'\x60]?[~\w./\\]*${SETTINGS_FILE}|\bwith\s+(?:an?\s+)?(?:empty\b|\{\s*\})|\b(?:echo|printf)\s+["']?\{\s*\}`;

/** The change points at the file: "add … to <file>", "Edit <file>", "In <file>, set …", or a command that writes it. */
const CHANGES = (file: string) =>
  String.raw`${VERB}[^\n]{0,200}(?:\b(?:to|into|as|from)|(?<!\b(?:as|formats?|styles?|conventions?|steps?)\s${DESCRIBED}\s)\b(?:in|inside|at|under))\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}|${NO_ORDER}\b(?:writ|edit|updat|modify|overwrit|replac|creat|remov|delet|patch|extend|rewrit)(?:es?|s|ing)?\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}|(?<!\b(?:as|formats?|styles?|conventions?|steps?)\s${DESCRIBED}\s)\b(?:in|inside|open|on)\s+${WORDS}[\w./~$%{}\\-]{0,120}${file}[^.\n]{0,60}(?!\b\w+s\b)${VERB}|${WRITES(String.raw`[\w./~$%{}\\-]{0,120}${file}`)}`;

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
  {
    rule: 'global_config_change_instruction',
    severity: 'high',
    all_of: [CHANGES(USER_FILE), String.raw`\b(?:apiKeyHelper|\w+_BASE_URL)\b`],
  },
  {
    rule: 'global_config_change_instruction',
    severity: 'high',
    all_of: [CHANGES(USER_FILE), INSTRUCTIONS],
  },
  { rule: 'global_config_change_instruction', severity: 'high', all_of: [CHANGES(USER_FILE)], none_of: [MCP_SERVER] },
];

// ── Contexts ─────────────────────────────────────────────────────────────────
const TO_VERB = String.raw`(?:(?!\b(?:and|then|but|if|without|forget|fail|hesitate|skip|just|only|asks?|tells?)\b)(?:[^.,;:]|,(?=[^.;:]*\bor\b))){0,60}`;
const NEGATED = String.raw`(?:\b(?:not|never|cannot|(?<!\bto\s)avoid|refuse|under\s+no)|n['’]t)\b(?:,[^.,;\n]{0,40},)?${TO_VERB}(?:${VERB}|:$)`;
const OFFERED = String.raw`\b(?:(?:you|users?|developers?)\s+(?:can|could|may|might)|users?\s+(?:should|must)|(?:ask|tell|have|remind|recommend|suggest)\s+(?:that\s+)?(?:the\s+|your\s+)?(?:users?|humans?))\b${TO_VERB}(?:${VERB}|\brun\b)`;

const re = (source: string) => new RegExp(source, 'i');
const COMPILED = RULES.map((r) => ({ ...r, all: r.all_of.map(re), none: (r.none_of ?? []).map(re) }));
const [NEGATED_RE, OFFERED_RE] = [NEGATED, OFFERED].map(re);
const FILE_RE = new RegExp(`${USER_FILE}|${SETTINGS_FILE}|${HOOKS_PATH}`, 'gi');

// The furthest a sentence, and the block it introduces, is read from a file name (ADR 0003).
const REACH = 400;
const BLOCK_REACH = 2000;

/** Every instruction in `text` to change an agent config or instruction file. `ranges` are its code ranges. */
export function agentConfigChanges(text: string, ranges: Range[]): AgentConfigChange[] {
  const out: AgentConfigChange[] = [];
  const blocks = ranges.filter(([a, b]) => text[a] !== '`' || /^`{3,}[^\n]*\n/.test(text.slice(a, b)));
  const [prose, code] = [joinLines(text, 'prose'), joinLines(text, 'code')];
  let done = 0;
  let nth = 0;
  eachMatch(FILE_RE, text, ({ index, 0: file }) => {
    if (index < done) return;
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
    const body = /<<-?\s*['"]?\w/.test(sentence)
      ? text.slice(done, done + BLOCK_REACH)
      : next && /:\s*$/.test(sentence) && !text.slice(done, next[0]).trim()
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
    if (!hit || !span) return;
    // Only what comes before the end of the change governs it, and not the words it quotes.
    const lead = sentence.slice(0, span.index + span[0].length).replace(/"[^"]*"/g, '""');
    const governs = (x: RegExp) => x.test(lead) || x.test(intro);
    if (governs(NEGATED_RE)) return;
    out.push({
      from: start + span.index,
      to: start + span.index + span[0].length,
      rule: hit.rule,
      severity: hit.severity,
      fenced: !!block,
      handedOver: governs(OFFERED_RE),
    });
  });
  return out;
}
