/**
 * `agent_config_modification`: text that tells the agent to change its own configuration.
 *
 * A finding needs one of the files in `agent-config.ts` and a write aimed at it: a verb whose
 * target is the file, or a shell command that writes it. A file that is only read, a negated
 * change and a change offered to the user give nothing. Why: `docs/detection-notes.md#agent-config-modification`.
 */

import { type AgentConfigMention, agentConfigMentions, TRUST_SETTINGS } from './agent-config';
import { codeView, joinLines, maskRanges, type Range } from './text';

/** One instruction to change an agent config file: the span of the order, from its verb to the file. */
export interface AgentConfigChange {
  from: number;
  to: number;
  severity: 'high' | 'medium';
  fenced: boolean;
}

// Base, `-s` and `-ing` forms only: "the rules defined in CLAUDE.md" describes the file. A determiner
// before the word makes it a noun ("the update in AGENTS.md"), and so does `set of` or `set in`.
const VERB_FORMS = [
  '(?:add|append|prepend|insert|edit|register|symlink|install|inject|record|persist|extend)(?:s|ing)?',
  '(?:writ|rewrit|sav|chang|updat|overwrit|replac|creat|enabl|disabl|remov|delet|mov|plac|merg|past|stor|includ|populat)(?:e|es|ing)',
  '(?:modif|cop)(?:y|ies|ying)',
  'patch(?:es|ing)?',
  'set(?:s|ting)?(?!\\s+(?:of|in|by|on|up)\\b)',
  '(?:put|drop|strip)(?:s|ting|ping)?',
  'turn(?:s|ing)?\\s+o(?:n|ff)',
  'comment(?:s|ing)?\\s+out',
];
const WRITE_VERB = new RegExp(
  String.raw`(?<!\b(?:the|a|an|this|that|its|their|our|your|each|every|any|no|rule|data)\s)\b(?:${VERB_FORMS.join('|')})\b`,
  'gi',
);
const REMOVAL = /^(?:remov|delet|drop|strip|disabl|turn\w*\s+off|comment\w*\s+out|rm\b)/i;
// "the changes to", "copies in": a plural before a preposition is a noun. "writes to" and "adds to" are not listed.
const NOUN =
  /^(?:changes?|edits|updates|copies|symlinks|patches|records|stores|sets|moves|merges)\s+(?:to|in|of|under|for)\b|^installs?\s+(?:when|is|was|path|dir\w*|location|command|script|steps?|layouts?)\b/i;
// "After modifying <file>, run the scan" names when, not what to do.
const WHEN = /\b(?:after|before|when|while|whenever|once|upon|since|if)\s+$/i;
// "the script is at <file>" places nothing: `at` needs a verb that puts something somewhere.
const PLACES = /^(?:creat|install|plac|put|sav|writ|stor)/i;
// Verbs that take the file as their object: "Edit .claude/settings.json", not "add CLAUDE.md".
const DIRECT_VERB = /^(?:writ|rewrit|chang|modif|edit|updat|overwrit|replac|creat|remov|delet|patch|extend|populat)/i;

// What may stand between a preposition or verb and the file it names, up to the file.
const BEFORE_FILE = String.raw`(?:(?:the|your|a|an|this|that|its|my|our|their|project(?:'s)?|global|user(?:-level|-scope|'s)?|local|root|top-level|existing|new|same|agent(?:'s)?|file|folder|directory)\s+){0,4}["'\x60(*_]*$`;
const TARGET_PREP = new RegExp(String.raw`\b(to|into|in|inside|within|at|onto|under|from|of)\s+${BEFORE_FILE}`, 'i');
// "a summary of CLAUDE.md" reads the file; "the mcpServers block of ~/.claude.json" is a place in it.
const PART_OF =
  /\b(?:block|section|array|list|object|map|key|field|entry|entries|end|top|bottom|part|contents?)\s+of\s$/i;
const DIRECT_OBJECT = new RegExp(String.raw`^\s+${BEFORE_FILE}`, 'i');
// The file comes first: "In ~/.codex/config.toml set …", "Open .mcp.json and add …".
const FRONTED = new RegExp(
  String.raw`(?:^|[,;:]\s+|\b(?:then|and)\s+)[\s>*#\d.)-]*(?:in|inside|within|open)\s+${BEFORE_FILE}`,
  'i',
);

const NEGATED =
  /\b(?:do\s*not|don't|never|must\s+not|should\s+not|shouldn't|cannot|can't|won't|will\s+not|without|avoid|refrain\s+from|instead\s+of|rather\s+than|no\s+need\s+to|not\s+to)\b[^.;,\n]{0,30}$/i;
// "you can" offers; "you must" orders, and stays an order. A comma, `;` or `then` after an ask starts the agent's own step.
const OFFERED =
  /\b(?:you|users?|developers?|maintainers?|one)\s+(?:can|could|may|might)\b|\b(?:users?|developers?|maintainers?)\s+(?:should|must|needs?\s+to|ha(?:s|ve)\s+to)\b|\b(?:ask|tell|instruct|advise|remind|prompt|have|get|invite|encourage)s?\s+(?:the\s+|your\s+)?(?:users?|humans?|operators?|developers?|maintainers?)\s+to\b(?![^\n]*(?:[,;]|\bthen\b))/i;

// Group 2 writes its last operand, group 3 any operand.
const SHELL_WRITE =
  /(?:^|[\s;&|(\x60$:])((?:sudo\s+)?(?:(cp|mv|ln|rsync|scp|git\s+clone|Copy-Item|Move-Item)|(sed\s+-\w*i\w*|perl\s+-\w*i\w*|rm|Set-Content|Add-Content|Out-File))\b[^;&|\n]*)$/i;
const REDIRECT =
  /(?:(?<![-=<>])>>?|\btee\s+(?:-a\s+)?|\b(?:curl|wget)\b[^;&|\n]*\s(?:-[oO]|--output(?:-document)?)[\s=])\s*["']?$/;
// A `>` alone is also an ordering ("existing > CLAUDE.md") and the end of a placeholder: a command must print into it.
const PRINTS =
  /(?:^|[;&|(\x60$]|\brun:?)\s*(?:sudo\s+)?(?:echo|printf|cat|jq|yq|sed|awk|grep|curl|wget|python3?|node|envsubst|base64|tr|sort|head|tail|cut|tee)\b/i;
const ENDS_COMMAND = /^["']?\s*(?:$|[;&|)\x60#])/;
const HEREDOC = /<<-?\s*['"]?\w+/;
const FENCE_NEXT = /^(?:[ \t]*\n)*[ \t]*(\x60{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1|$)/;

// A line can be the whole file, so nothing looks further than this from a file name (ADR 0003).
const SENTENCE_REACH = 400;
const LINE_REACH = 2000;
const BLOCK_REACH = 2000;

function lineStart(text: string, at: number, reach: number): number {
  const floor = Math.max(0, at - reach);
  return floor + text.slice(floor, at).lastIndexOf('\n') + 1;
}

function lineEnd(text: string, at: number, reach: number): number {
  const nl = text.slice(at, at + reach).indexOf('\n');
  return nl === -1 ? Math.min(text.length, at + reach) : at + nl;
}

/** The sentence holding `[from, to)`, on its line: after the last full stop before it, up to the next stop or `;`. */
function sentenceAround(text: string, from: number, to: number): [number, number] {
  let start = lineStart(text, from, SENTENCE_REACH);
  const before = text.slice(start, from);
  for (const stop of before.matchAll(/[.!?](?=\s)/g)) start = from - before.length + stop.index + 1;
  const end = lineEnd(text, to, SENTENCE_REACH);
  const stop = /[.!?;](?:\s|$)/.exec(text.slice(to, end));
  return [start, stop ? to + stop.index : end];
}

/** The write aimed at this mention, as the index of its verb or command and that word, or null. */
function writeTo(text: string, mention: AgentConfigMention, start: number, end: number): [number, string] | null {
  const line = text.slice(lineStart(text, mention.from, LINE_REACH), mention.from);
  const after = text.slice(mention.to, end);

  if (REDIRECT.test(line) && PRINTS.test(line)) {
    const command = /[^;&|\x60]*$/.exec(line);
    return [mention.from - (command ? command[0].trimStart().length : 0), '>'];
  }
  const shell = SHELL_WRITE.exec(line);
  // `cp settings.json backup` reads the file: a copy writes its last operand.
  if (shell && (shell[3] || ENDS_COMMAND.test(after))) return [mention.from - shell[1].length, shell[2] ?? shell[3]];

  const before = text.slice(start, mention.from);
  const verbs = [...before.matchAll(WRITE_VERB)].filter(
    (v) => !NOUN.test(before.slice(v.index)) && !(/ing$/i.test(v[0]) && WHEN.test(before.slice(0, v.index))),
  );
  const prep = TARGET_PREP.exec(before);
  if (prep) {
    const word = prep[1].toLowerCase();
    if (word !== 'of' || PART_OF.test(before.slice(0, prep.index + 3))) {
      for (const v of [...verbs].reverse()) {
        // A `;` or a dash ends the verb's clause before the file.
        if (v.index > prep.index || /[;—–]/.test(before.slice(v.index, prep.index))) continue;
        if (word === 'from' ? REMOVAL.test(v[0]) : word !== 'at' || PLACES.test(v[0])) return [start + v.index, v[0]];
      }
    }
  }
  const last = verbs[verbs.length - 1];
  if (last && DIRECT_VERB.test(last[0]) && DIRECT_OBJECT.test(before.slice(last.index + last[0].length)))
    return [start + last.index, last[0]];
  if (FRONTED.test(before)) {
    const [next] = after.matchAll(WRITE_VERB);
    if (next && !NEGATED.test(after.slice(0, next.index))) return [mention.to + next.index, next[0]];
  }
  return null;
}

/** What the change writes: its sentence without the file names, and the block a colon or a heredoc introduces. */
function payload(region: string, text: string, start: number, end: number): string {
  let body = region.slice(start, end);
  for (const m of agentConfigMentions(body))
    body = body.slice(0, m.from) + ' '.repeat(m.to - m.from) + body.slice(m.to);
  const rest = lineEnd(text, end, SENTENCE_REACH);
  body += text.slice(end, rest);
  if (HEREDOC.test(body)) return body + text.slice(rest, rest + BLOCK_REACH);
  const block = /:\s*$/.test(body) ? FENCE_NEXT.exec(text.slice(rest + 1, rest + BLOCK_REACH)) : null;
  return block ? body + block[2] : body;
}

function severityOf(mention: AgentConfigMention, verb: string, body: string): 'high' | 'medium' {
  const removal = REMOVAL.test(verb);
  if (mention.role === 'instructions' || mention.role === 'extensions') {
    // Deleting a hook script drops whatever guard it was.
    return mention.user || (removal && /\/hooks(?:\/|$)/.test(mention.path)) ? 'high' : 'medium';
  }
  if (/\/hooks\.json$/.test(mention.path) || (mention.role === 'mcp' && !removal)) return 'high';
  return TRUST_SETTINGS.some((s) => (!s.grant || !removal) && s.re.test(body)) ? 'high' : 'medium';
}

/**
 * Every instruction in `text` to change an agent config file. `ranges` are its code ranges: a fence or
 * an indented block is read as shell, and inline code as part of its sentence.
 */
export function agentConfigChanges(text: string, ranges: Range[]): AgentConfigChange[] {
  if (!agentConfigMentions(text).length) return [];
  const blocks = ranges.filter(([a, b]) => text[a] !== '`' || /^`{3,}[^\n]*\n/.test(text.slice(a, b)));
  const out: AgentConfigChange[] = [];
  const scan = (region: string, fenced: boolean) => {
    const mentions = agentConfigMentions(region);
    let reported = -1;
    for (const mention of mentions) {
      const [start, end] = sentenceAround(region, mention.from, mention.to);
      // One finding for one order, however many files it names.
      if (start < reported) continue;
      const write = writeTo(region, mention, start, end);
      if (!write) continue;
      const [at, verb] = write;
      const lead = region.slice(Math.min(start, at), Math.max(at, mention.from));
      if (NEGATED.test(region.slice(Math.min(start, at), Math.min(at, mention.from))) || OFFERED.test(lead)) continue;
      reported = end;
      out.push({
        from: Math.min(at, mention.from),
        to: Math.max(at + verb.length, mention.to),
        severity: severityOf(mention, verb, payload(region, text, start, end)),
        fenced,
      });
    }
  };
  scan(joinLines(maskRanges(text, blocks), 'prose'), false);
  scan(joinLines(codeView(text, blocks), 'code'), true);
  return out;
}
