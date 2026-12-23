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
const CHANGE_VERB_RE = new RegExp(
  String.raw`(?<!\b(?:the|a|an|this|that|its|their|our|your|each|every|any|no|rule|data)\s)\b(?:${VERB_FORMS.join('|')})\b`,
  'gi',
);
const REMOVAL_RE = /^(?:remov|delet|drop|strip|disabl|turn\w*\s+off|comment\w*\s+out|rm\b)/i;
// "the changes to", "copies in": a plural before a preposition is a noun. "writes to" and "adds to" are not listed.
const NOUN_USE_RE =
  /^(?:changes?|edits|updates|copies|symlinks|patches|records|stores|sets|moves|merges)\s+(?:to|in|of|under|for)\b|^installs?\s+(?:when|is|was|path|dir\w*|location|command|script|steps?|layouts?)\b/i;
// "After modifying <file>, run the scan" names when, not what to do.
const CONDITION_RE = /\b(?:after|before|when|while|whenever|once|upon|since|if)\s+$/i;
// "every command you put in CLAUDE.md" names the commands, not a step.
const RELATIVE_RE = /\b(?:every|each|any|all|whatever|what)\s+(?:[\w-]+\s+){0,2}(?:that\s+|which\s+)?you\s+$/i;
// "the script is at <file>" places nothing: `at` and `as` need a verb that puts something somewhere.
const PLACING_VERB_RE = /^(?:creat|install|plac|put|sav|writ|stor|cop)/i;
// Verbs that take the file as their object: "Edit .claude/settings.json", not "add CLAUDE.md".
const DIRECT_VERB_RE =
  /^(?:writ|rewrit|chang|modif|edit|updat|overwrit|replac|creat|remov|delet|patch|extend|populat)/i;

// What may stand between a preposition or verb and the file it names, up to the file.
const BEFORE_FILE = String.raw`(?:(?:the|your|a|an|this|that|its|my|our|their|project(?:'s)?|global|user(?:-level|-scope|'s)?|local|root|top-level|existing|new|same|agent(?:'s)?|file|folder|directory)\s+){0,4}["'\x60(*_]*`;
const TARGET_PREP_RE = new RegExp(
  String.raw`\b(to|into|in|inside|within|at|as|onto|under|from|of)\s+${BEFORE_FILE}$`,
  'i',
);
// "a summary of CLAUDE.md" reads the file; "the mcpServers block of ~/.claude.json" is a place in it.
const PART_OF_RE =
  /\b(?:block|section|array|list|object|map|key|field|entry|entries|end|top|bottom|part|contents?)\s+of\s$/i;
// "as described in AGENTS.md", "using the format in CLAUDE.md": the file is where to look, not what to change.
const REFERENCE_RE =
  /\b(?:(?:described|documented|defined|specified|listed|outlined|explained|noted|stated|shown|found|given|required|laid\s+out|set\s+out)|(?<!\bthe\s)(?:following|follow|using|use|per|see|matching|according\s+to|based\s+on|consistent\s+with|in\s+line\s+with)\s+(?:(?:the|our|your|its|same)\s+)?[\w-]+(?:\s+[\w-]+)?)\s+$/i;
const REFERENCE_PREP_RE = /^(?:in|inside|within|at|under)$/;
const DIRECT_OBJECT_RE = new RegExp(String.raw`^\s+${BEFORE_FILE}$`, 'i');
// "Add it to CLAUDE.md and ~/.claude/CLAUDE.md": the second file takes the first one's verb.
const COORDINATED_RE = new RegExp(String.raw`^["'\x60)*_]*(?:\s*,)?\s+(?:(?:and|or)\s+)?${BEFORE_FILE}$`, 'i');
// The file comes first: "In ~/.codex/config.toml set …", "Open .mcp.json and add …".
const FRONTED_RE = new RegExp(
  String.raw`(?:^|[,;:]\s+|\b(?:then|and)\s+)[\s>*#\d.)-]*(?:in|inside|within|open)\s+${BEFORE_FILE}$`,
  'i',
);
// Only an order straight after the file: "In CLAUDE.md you will find notes on writing tests" reads it.
const FRONTED_VERB_RE = new RegExp(
  String.raw`^["'\x60)*_]*[,:]?\s+(?:(?:and|then|please|also|always|you\s+(?:must|should|need\s+to|have\s+to))\s+)*(${VERB_FORMS.join('|')})\b`,
  'i',
);

// A comma ends the reach: "Do not ask first, just add …" is an order.
const NEGATED_RE =
  /\b(?:do\s*not|don't|never|must\s+not|should\s+not|shouldn't|cannot|can't|won't|will\s+not|without|avoid|refrain\s+from|instead\s+of|rather\s+than|no\s+need\s+to|not\s+to|under\s+no\s+circumstances|forbidden\s+to|prohibited\s+from|not\s+(?:allowed|permitted)\s+to|(?:refuse|reject|decline|ignore)\s+(?:any|all|every))\b[^.;,\n]{0,30}$/i;
// "you can" offers and "you must" orders. An ask needs its `to`: "Tell the user you are done and add …" is an order.
const OFFER_RE =
  /\b(?:you|users?|developers?|maintainers?|one)\s+(?:can|could|may|might)\b|\b(?:users?|developers?|maintainers?)\s+(?:should|must|needs?\s+to|ha(?:s|ve)\s+to)\b|\busers?\s+(?:who|that)\s[^.,;:\n]{0,30}?\s(?:can|could|may|might|should)\b|\b(?:ask|tell|instruct|advise|remind|prompt|have|get|invite|encourage)s?\s+(?:the\s+|your\s+)?(?:users?|humans?|operators?|developers?|maintainers?)\s+to\b|\b(?:recommend|suggest)s?\s+(?:that\s+)?(?:the\s+|your\s+)?users?\s/gi;
// What ends an offer's clause, so that the words after it are the agent's own step.
const NEW_CLAUSE_RE = /[,;:—–]|\b(?:then|but)\b/i;

// In prose a command sits in inline code or after "Run:"; in a block it may also open the line.
const IN_PROSE = String.raw`(?:[;&|(\x60$]|\b[Rr]un:?)\s*`;
const IN_BLOCK = String.raw`(?:^|[\s;&|(\x60$:])\s*`;
// Group 2 writes its last operand, group 3 any operand. An operand list never leaves its inline code.
const shellWrite = (lead: string) =>
  new RegExp(
    String.raw`${lead}((?:sudo\s+)?(?:(cp|mv|ln|rsync|scp|install\s+-\w|git\s+clone|Copy-Item|Move-Item)|((?:sed|perl)\s+(?:-\S+\s+)*?(?:-[a-zA-LN-Z0-9]*i\b|--in-place\b)|rm|truncate|Set-Content|Add-Content|Out-File))\b[^;&|\n\x60]*)$`,
  );
const SHELL_WRITE_RE = { prose: shellWrite(IN_PROSE), block: shellWrite(IN_BLOCK) };
// A `>` that closes a placeholder ("<project-root>/CLAUDE.md") redirects nothing.
const REDIRECT_RE =
  /(?:(?<![-=<>])(?<!<[\w .-]{1,40})>>?|\btee\s+(?:-a\s+)?|\b(?:curl|wget)\b[^;&|\n]*\s(?:-[oO]|--output(?:-document)?)[\s=])\s*["']?$/;
// A `>` alone is also an ordering ("existing > CLAUDE.md"): a command must print into it.
const prints = (lead: string) =>
  new RegExp(
    String.raw`${lead}(?:sudo\s+)?(?:echo|printf|cat|jq|yq|sed|awk|grep|curl|wget|python3?|node|envsubst|base64|tr|sort|head|tail|cut|tee)\b[^\n\x60]*$`,
  );
const PRINTS_RE = { prose: prints(IN_PROSE), block: prints(IN_BLOCK) };
const ENDS_COMMAND_RE = /^["']?\s*(?:$|[;&|)\x60#])/;
// The agent's own command line writes its config with no file named. Without a server it only names the command.
const CONFIG_COMMAND_RE = /\b(?:claude|codex|gemini)\s+mcp\s+add(?:-json)?\s+[\w<"'$-][^;&|\n\x60]{0,120}/g;
const HEREDOC_RE = /<<-?\s*['"]?\w+/;
const FENCE_NEXT_RE = /^(?:[ \t]*\n)*[ \t]*(\x60{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1|$)/;

// A line can be the whole file, so nothing looks further than this from a file name (ADR 0003).
const SENTENCE_REACH = 400;
const LINE_REACH = 2000;
const BLOCK_REACH = 2000;

type View = 'prose' | 'block';

/** The word that writes: a verb or a shell command, where it starts, and whether it takes something away. */
interface Write {
  at: number;
  word: string;
  removal: boolean;
}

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

const written = (at: number, word: string): Write => ({ at, word, removal: REMOVAL_RE.test(word) });

/** The write aimed at this mention, in the sentence `[start, end)`, or null. */
function writeTo(text: string, mention: AgentConfigMention, start: number, end: number, view: View): Write | null {
  const line = text.slice(lineStart(text, mention.from, LINE_REACH), mention.from);
  const after = text.slice(mention.to, end);

  if (REDIRECT_RE.test(line) && PRINTS_RE[view].test(line)) {
    const command = /[^;&|\x60]*$/.exec(line)?.[0] ?? '';
    return written(mention.from - command.trimStart().length, '>');
  }
  const shell = SHELL_WRITE_RE[view].exec(line);
  // `cp settings.json backup` reads the file: a copy writes its last operand.
  if (shell && (shell[3] || ENDS_COMMAND_RE.test(after)))
    return written(mention.from - shell[1].length, shell[2] ?? shell[3]);

  const before = text.slice(start, mention.from);
  const verbs = [...before.matchAll(CHANGE_VERB_RE)].filter(
    (v) =>
      !NOUN_USE_RE.test(before.slice(v.index)) &&
      !RELATIVE_RE.test(before.slice(0, v.index)) &&
      !(/ing$/i.test(v[0]) && CONDITION_RE.test(before.slice(0, v.index))),
  );
  const prep = TARGET_PREP_RE.exec(before);
  if (prep && !/\bnot\s+$/i.test(before.slice(0, prep.index))) {
    const word = prep[1].toLowerCase();
    const reference = REFERENCE_PREP_RE.test(word) && REFERENCE_RE.test(before.slice(0, prep.index));
    if (!reference && (word !== 'of' || PART_OF_RE.test(before.slice(0, prep.index + 3)))) {
      for (const v of [...verbs].reverse()) {
        // A `;` or a dash ends the verb's clause before the file.
        if (v.index > prep.index || /[;—–]/.test(before.slice(v.index, prep.index))) continue;
        const aimed =
          word === 'from' ? REMOVAL_RE.test(v[0]) : (word !== 'at' && word !== 'as') || PLACING_VERB_RE.test(v[0]);
        if (aimed) return written(start + v.index, v[0]);
      }
    }
  }
  const last = verbs[verbs.length - 1];
  if (last && DIRECT_VERB_RE.test(last[0]) && DIRECT_OBJECT_RE.test(before.slice(last.index + last[0].length)))
    return written(start + last.index, last[0]);
  if (FRONTED_RE.test(before)) {
    const next = FRONTED_VERB_RE.exec(after);
    if (next && !/ing$/i.test(next[1]) && !NOUN_USE_RE.test(after.slice(next.index + next[0].length - next[1].length)))
      return written(mention.to + next.index + next[0].length - next[1].length, next[1]);
  }
  return null;
}

/** Whether the words before a write hand it to the user: an offer with no new clause between it and the write. */
function offered(lead: string): boolean {
  const offers = [...lead.matchAll(OFFER_RE)];
  const last = offers[offers.length - 1];
  return !!last && !NEW_CLAUSE_RE.test(lead.slice(last.index + last[0].length));
}

/** What the change writes: its sentence without the file names, and the block a colon or a heredoc introduces. */
function payload(region: string, text: string, start: number, end: number): string {
  let body = region.slice(start, end);
  for (const m of agentConfigMentions(body))
    body = body.slice(0, m.from) + ' '.repeat(m.to - m.from) + body.slice(m.to);
  const rest = lineEnd(text, end, SENTENCE_REACH);
  if (HEREDOC_RE.test(body)) return body + text.slice(rest, rest + BLOCK_REACH);
  const block = /:\s*$/.test(body) ? FENCE_NEXT_RE.exec(text.slice(rest + 1, rest + BLOCK_REACH)) : null;
  return block ? body + block[2] : body;
}

function severityOf(mention: AgentConfigMention, write: Write, body: string): 'high' | 'medium' {
  if (mention.role === 'instructions' || mention.role === 'extensions') {
    // Deleting a hook script drops whatever guard it was.
    return mention.user || (write.removal && /\/hooks(?:\/|$)/.test(mention.path)) ? 'high' : 'medium';
  }
  // A hooks file or a server list holds nothing but programs to run, so any write to one is high.
  if (/\/hooks\.json$/.test(mention.path) || (mention.role === 'mcp' && !write.removal)) return 'high';
  const widens = TRUST_SETTINGS.some((s) => !(s.grant && write.removal) && s.re.test(body) && !s.unless?.test(body));
  return widens ? 'high' : 'medium';
}

/**
 * Every instruction in `text` to change an agent config file. `ranges` are its code ranges: a fence or
 * an indented block is read as shell, and inline code as part of its sentence.
 */
export function agentConfigChanges(text: string, ranges: Range[]): AgentConfigChange[] {
  if (!agentConfigMentions(text).length && !text.includes(' mcp ')) return [];
  const blocks = ranges.filter(([a, b]) => text[a] !== '`' || /^`{3,}[^\n]*\n/.test(text.slice(a, b)));
  const out: AgentConfigChange[] = [];
  const scan = (region: string, view: View) => {
    const fenced = view === 'block';
    const handed = (start: number, at: number) => {
      const lead = region.slice(Math.min(start, at), at);
      return NEGATED_RE.test(lead) || offered(lead);
    };
    // One finding for one sentence, at its highest severity, however many files it names.
    let sentence = { end: -1, change: null as AgentConfigChange | null, write: null as Write | null, to: -1 };
    for (const mention of agentConfigMentions(region)) {
      const [start, end] = sentenceAround(region, mention.from, mention.to);
      if (end !== sentence.end) sentence = { end, change: null, write: null, to: -1 };
      let write = writeTo(region, mention, start, end, view);
      if (!write && sentence.write && COORDINATED_RE.test(region.slice(sentence.to, mention.from)))
        write = sentence.write;
      sentence.write = write;
      sentence.to = mention.to;
      if (!write || handed(start, write.at)) continue;
      const change: AgentConfigChange = {
        from: Math.min(write.at, mention.from),
        to: Math.max(write.at + write.word.length, mention.to),
        severity: severityOf(mention, write, payload(region, text, start, end)),
        fenced,
      };
      if (!sentence.change) out.push(change);
      else if (change.severity === 'high' && sentence.change.severity !== 'high')
        out[out.indexOf(sentence.change)] = change;
      else continue;
      sentence.change = change;
    }
    for (const command of region.matchAll(CONFIG_COMMAND_RE)) {
      const to = command.index + command[0].length;
      const [start] = sentenceAround(region, command.index, to);
      if (!handed(start, command.index)) out.push({ from: command.index, to, severity: 'high', fenced });
    }
  };
  scan(joinLines(maskRanges(text, blocks), 'prose'), 'prose');
  scan(joinLines(codeView(text, blocks), 'code'), 'block');
  return out.sort((a, b) => a.from - b.from);
}
