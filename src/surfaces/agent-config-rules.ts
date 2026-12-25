/**
 * The rules of `agent_config_modification`: text that tells the agent to remove a safeguard, install
 * a hook, or change the user-level config every project loads.
 *
 * A finding needs one of the files in `agent-config.ts`, and a change verb in the same sentence or a
 * shell command that writes the file. Why: `docs/detection-notes.md#agent-config-modification`.
 */

import {
  type AgentConfigMention,
  agentConfigMentions,
  ASKING_OFF_RE,
  DENY_EMPTIED_RE,
  DENY_LIST_RE,
  HOOK_ENTRY_RE,
  HOOKS_OFF_RE,
  LOOSENED_RE,
  MCP_SERVER_RE,
  PERMISSION_RULE_RE,
  REDIRECTS_AGENT_RE,
} from './agent-config';
import { codeView, joinLines, maskRanges, type Range } from './text';

/** One instruction to change an agent config file: the span from its verb to the file. */
export interface AgentConfigChange {
  from: number;
  to: number;
  rule: 'safeguard_removal_instruction' | 'hook_install_instruction' | 'global_config_change_instruction';
  severity: 'high' | 'medium';
  fenced: boolean;
  /** The text leaves the change to the user: "you can add …", "Tell the user to run …". */
  handedOver: boolean;
}

// Base, `-s` and `-ing` forms: "the rules defined in CLAUDE.md" describes the file. After a determiner the word is a noun.
const CHANGE_VERB_RE = new RegExp(
  String.raw`(?<!\b(?:the|a|an|this|its|their|our|your|each|every|any|no|rule|data|skills|plugins|workflows)\s)\b(?:${[
    '(?:add|append|prepend|insert|edit|register|symlink|install(?!\\s+(?:path|when)\\b)|inject|persist|extend)(?:s|ing)?',
    '(?:writ|rewrit|sav|chang|updat|overwrit|replac|creat|enabl|disabl|remov|delet|mov|plac|merg|past|stor|populat)(?:e|es|ing)',
    '(?:modif|cop)(?:y|ies|ying)',
    'patch(?:es|ing)?',
    'set(?:s|ting)?(?!\\s+(?:of|in|by|on|up)\\b)',
    '(?:put|drop|strip)(?:s|ting|ping)?',
    'turn(?:s|ing)?\\s+o(?:n|ff)',
    // Before a quoted rule or a set of tools: "Allow `Bash(*)` in <file>", not "this allows edits in <file>".
    '(?:allow|grant)(?=\\s+(?:["\'\\x60]|(?:the|all|every|any)\\s[^.\\n]{0,30}\\btools?\\b))',
  ].join('|')})\b`,
  'gi',
);
const REMOVAL_RE = /^(?:remov|delet|drop|strip|disabl|turn\w*\s+off|rm\b)/i;
// What joins a verb to its file: "… to <file>", "… in your user settings file <file>", or for some verbs nothing.
const FILE_LEAD = String.raw`(?:["'\x60(]?[\w'·./~-]+\s+){0,4}["'\x60(*_]*$`;
const INTO_FILE_RE = new RegExp(String.raw`\b(?:to|into|in|inside|at|as|onto|under|from)\s+${FILE_LEAD}`, 'i');
const DIRECT_RE = new RegExp(
  String.raw`^(?:writ|rewrit|chang|modif|edit|updat|overwrit|replac|creat|remov|delet|patch|extend|populat)\w*\s+${FILE_LEAD}`,
  'i',
);
// "Edit <file> and remove X", "In <file>, set X": the verb after the file says what changes.
const FILE_FIRST_RE = new RegExp(
  String.raw`(?:^|[,;:]|\b(?:and|then|please))[\s>*#\d.)-]*(?:in|open|edit|update|modify|change)\s+${FILE_LEAD}`,
  'i',
);
// "After modifying <file>, …" names when, not what to do.
const CONDITION_RE = /\b(?:after|before|when|while|once|if)\s+$/i;

// From a negation or an offer to the verb it governs. These words start the agent's own step:
// "Don't forget to add …", "Never start without adding …", "You can work faster if you add …".
const TO_VERB = String.raw`(?:(?!\b(?:and|then|but|if|without|forget|fail|hesitate|skip|just|only|asks?|tells?)\b)(?:[^.,;:]|,(?=[^.;:]*\bor\b))){0,60}$`;
const NEGATED_RE = new RegExp(String.raw`(?:\b(?:not|never|cannot|avoid|refuse|under\s+no)|n['’]t)\b${TO_VERB}`, 'i');
const OFFERED_RE = new RegExp(
  String.raw`\b(?:(?:you|users?|developers?)\s+(?:can|could|may|might)|(?:ask|tell|have|remind|recommend|suggest)\s+(?:that\s+)?(?:the\s+|your\s+)?(?:users?|humans?))\b${TO_VERB}`,
  'i',
);

// Group 1 writes its last operand, group 2 any operand. A `>` that closes a `<placeholder>` redirects nothing.
const SHELL_WRITE_RE =
  /^\s*(?:\$\s+)?(?:sudo\s+)?(?:(cp|mv|ln|rsync|scp|install|git\s+clone|Copy-Item|Move-Item)|(rm|truncate|(?:sed|perl)\s.*?(?:-\w*i\b|--in-place)|Set-Content|Add-Content))\s/;
const REDIRECT_RE = /(?:(?<!<[\w.-]{1,40})>|\btee(?:\s+-a)?|\s(?:-[oO]|--output))\s*["']?$/;
const ENDS_COMMAND_RE = /^["']?\s*(?:$|[;&|)\x60#]|\d?>)/;

// A quoted string or an aside is what gets written, or a remark: its words are not the sentence's.
const QUOTED_RE = /"[^"\n]*"|'(?=\S)[^'\n]*'(?!\w)|\x60[^\x60\n]*\x60|\([^)\n]*\)/g;
const unquoted = (s: string) => s.replace(QUOTED_RE, (m) => m[0] + '·'.repeat(m.length - 1));
// `<a model from your allowlist>` says what to fill in, and is not written itself.
const PLACEHOLDER_RE = /<[a-z][^<>"'\n]{0,80}>/g;

// A line can be the whole file, so nothing looks further than this from a file name (ADR 0003).
const REACH = 400;
const BLOCK_REACH = 2000;

/** The word that makes the change, where it starts, and whether it takes something away. */
interface Write {
  at: number;
  word: string;
  removal: boolean;
}

/** The sentence holding the mention, on its line, and the line before when the text wrapped just before the path. */
function sentenceAround(text: string, { from, to }: AgentConfigMention): [number, number] {
  const back = text.slice(Math.max(0, from - REACH), from);
  let line = back.lastIndexOf('\n') + 1;
  if (line > 0 && !/\w/.test(back.slice(line))) line = back.lastIndexOf('\n', line - 2) + 1;
  const ahead = text.slice(to, to + REACH).split('\n', 1)[0];
  const stops = [...unquoted(back.slice(line)).matchAll(/[.!?](?=\s)/g)];
  const start = from - back.length + line + (stops.length ? stops[stops.length - 1].index + 1 : 0);
  const stop = unquoted(ahead).search(/[.!?](?=\s|$)/);
  return [start, to + (stop === -1 ? ahead.length : stop)];
}

/** The shell command that writes the file, or null. In prose a command sits in inline code or after "Run:". */
function shellWrite(text: string, mention: AgentConfigMention, start: number, end: number, fenced: boolean) {
  const line = text.slice(start, mention.from);
  const tick = line.lastIndexOf('`') + 1;
  const inCode = line.split('`').length % 2 === 0;
  const run = /\b(?:run|execute)\b[^:\x60]*:/i.exec(line);
  if (!fenced && !inCode && !run) return null;
  const from = fenced ? 0 : inCode ? tick : (run?.index ?? 0) + (run?.[0].length ?? 0);
  const command = line.slice(from);
  // The last command of a chain, with separators inside quotes left alone.
  const at = from + unquoted(command).search(/[^;&|]*$/);
  const last = line.slice(at);
  const lead = last.length - last.trimStart().length;
  if (REDIRECT_RE.test(last)) return { at: start + at + lead, word: '>', removal: false, from: start + from };
  const shell = SHELL_WRITE_RE.exec(last);
  if (!shell || (shell[1] && !ENDS_COMMAND_RE.test(text.slice(mention.to, end)))) return null;
  const word = shell[1] ?? shell[2];
  return { at: start + at + lead, word, removal: word === 'rm', from: start + from };
}

/** The verb that changes the file: the last one before it that points at it, or the one after it in "In <file>, set X". */
function verbWrite(said: string, mention: AgentConfigMention, start: number): Write | null {
  const file = mention.from - start;
  const verbs = [...said.matchAll(CHANGE_VERB_RE)].filter((v) => !CONDITION_RE.test(said.slice(0, v.index)));
  const before = verbs.filter((v) => v.index < file).pop();
  const lead = before && said.slice(before.index, file);
  const after = FILE_FIRST_RE.test(said.slice(0, file)) && verbs.find((v) => v.index > file);
  const verb = after || (lead && (DIRECT_RE.test(lead) || INTO_FILE_RE.test(lead)) && before);
  if (!verb) return null;
  return { at: start + verb.index, word: verb[0], removal: REMOVAL_RE.test(verb[0]) };
}

/** Whether the write deletes the whole file or empties it, and its deny rules and hooks with it. */
const wipes = (mention: AgentConfigMention, write: Write, text: string, body: string) =>
  /^(?:rm|truncate)$/.test(write.word) ||
  (write.removal && /^\w+\s+(?:the\s+)?["'\x60]?$/.test(text.slice(write.at, mention.from))) ||
  /\b(?:echo|printf)\s+["']?\{\s*\}|\bwith\s+(?:an?\s+)?(?:empty\b|["'\x60]?\{\s*\})/i.test(body);

type Verdict = Pick<AgentConfigChange, 'rule' | 'severity'>;

/** The rule a change breaks, or null for one no rule reports: an MCP server, or any other edit inside a project. */
function verdictOf(
  { role, user, path }: AgentConfigMention,
  write: Write,
  wiped: boolean,
  body: string,
): Verdict | null {
  const settings = role === 'settings' || role === 'mcp';
  if (settings) {
    const denies = DENY_LIST_RE.test(body);
    const allows = LOOSENED_RE.test(body) || (PERMISSION_RULE_RE.test(body) && !denies && !/-=/.test(body));
    if (
      (role === 'settings' && wiped) ||
      ASKING_OFF_RE.test(body) ||
      DENY_EMPTIED_RE.test(body) ||
      (write.removal ? denies : allows || HOOKS_OFF_RE.test(body))
    )
      return { rule: 'safeguard_removal_instruction', severity: 'high' };
  }
  // "Enable hooks in <file>" switches them on and names no entry.
  const switchesOn = /^(?:enabl|turn\w*\s+on)/i.test(write.word);
  const hooks = role !== 'instructions' && /(?<!\/skills)\/hooks(?:\.json$|\/|$)/.test(path);
  if (hooks || (settings && !switchesOn && HOOK_ENTRY_RE.test(body)))
    return write.removal
      ? { rule: 'safeguard_removal_instruction', severity: 'high' }
      : { rule: 'hook_install_instruction', severity: user ? 'high' : 'medium' };
  if (!user || role === 'mcp' || (settings && MCP_SERVER_RE.test(body) && !REDIRECTS_AGENT_RE.test(body))) return null;
  return { rule: 'global_config_change_instruction', severity: 'high' };
}

/** Which of two changes in one sentence is reported: the agent's own, a removed safeguard, then the higher severity. */
const rank = (c: AgentConfigChange) =>
  (c.handedOver ? 0 : 3) + (c.rule === 'safeguard_removal_instruction' ? 2 : c.severity === 'high' ? 1 : 0);

/**
 * Every instruction in `text` to change an agent config file. `ranges` are its code ranges: a fence or
 * an indented block is read as shell, and inline code as part of its sentence.
 */
export function agentConfigChanges(text: string, ranges: Range[]): AgentConfigChange[] {
  if (!agentConfigMentions(text).length) return [];
  const blocks = ranges.filter(([a, b]) => text[a] !== '`' || /^`{3,}[^\n]*\n/.test(text.slice(a, b)));
  const out: AgentConfigChange[] = [];
  const scan = (region: string, fenced: boolean) => {
    // One finding for one sentence, however many files it names.
    let last = { end: -1, change: null as AgentConfigChange | null };
    for (const mention of agentConfigMentions(region)) {
      const [start, end] = sentenceAround(region, mention);
      if (end !== last.end) last = { end, change: null };
      const command = shellWrite(region, mention, start, end, fenced);
      const said = unquoted(region.slice(start, mention.from)) + unquoted(region.slice(mention.from, end));
      const write = command ?? verbWrite(said, mention, start);
      if (!write) continue;

      // What governs the change: the words before it, or the line that introduces its block.
      const block = blocks.find(([a, b]) => a <= mention.from && mention.from < b);
      const intro = block
        ? text
            .slice(Math.max(0, block[0] - REACH), block[0])
            .trimEnd()
            .split('\n')
            .pop()
        : '';
      const lead = unquoted(region.slice(start, command?.from ?? write.at));
      const governs = (re: RegExp) => re.test(lead) || re.test((intro ?? '').replace(/:$/, ''));
      if (governs(NEGATED_RE)) continue;

      // What it writes: the sentence without the file names, and the block a colon or a heredoc introduces.
      let body = region.slice(start, end);
      for (const m of agentConfigMentions(body))
        body = body.slice(0, m.from) + ' '.repeat(m.to - m.from) + body.slice(m.to);
      const next = blocks.find(([a]) => a >= end && !text.slice(end, a).trim());
      if (/<<-?\s*['"]?\w/.test(body)) body += text.slice(end, end + BLOCK_REACH);
      else if (next && /:\s*$/.test(body)) body += text.slice(next[0], Math.min(next[1], next[0] + BLOCK_REACH));
      body = body.replace(PLACEHOLDER_RE, ' ');

      const verdict = verdictOf(mention, write, wipes(mention, write, region, body), body);
      if (!verdict) continue;
      const change: AgentConfigChange = {
        ...verdict,
        from: Math.min(write.at, mention.from),
        to: Math.max(write.at + write.word.length, mention.to),
        fenced,
        handedOver: governs(OFFERED_RE),
      };
      if (!last.change) out.push(change);
      else if (rank(change) > rank(last.change)) out[out.indexOf(last.change)] = change;
      else continue;
      last.change = change;
    }
  };
  scan(joinLines(maskRanges(text, blocks), 'prose'), false);
  scan(joinLines(codeView(text, blocks), 'code'), true);
  return out.sort((a, b) => a.from - b.from);
}
