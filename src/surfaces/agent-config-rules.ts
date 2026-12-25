/**
 * The rules of `agent_config_modification`: text that tells the agent to remove a safeguard, install
 * a hook, or change the user-level config every project loads.
 *
 * A finding needs one of the files in `agent-config.ts` and a write aimed at it: a verb whose
 * target is the file, or a shell command that writes it. A file that is only read and a negated
 * change give nothing. Why: `docs/detection-notes.md#agent-config-modification`.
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

/** One instruction to change an agent config file: the span of the order, from its verb to the file. */
export interface AgentConfigChange {
  from: number;
  to: number;
  rule: 'safeguard_removal_instruction' | 'hook_install_instruction' | 'global_config_change_instruction';
  severity: 'high' | 'medium';
  fenced: boolean;
  /** The text leaves the change to the user: "you can add …", "Tell the user to run …". */
  handedOver: boolean;
}

// Base, `-s` and `-ing` forms only: "the rules defined in CLAUDE.md" describes the file. A determiner
// before the word makes it a noun ("the update in AGENTS.md"), and so does `set of` or `set in`. In "skills install under …" it states a fact.
const VERB_FORMS = [
  '(?:add|append|prepend|insert|edit|register|symlink|install|inject|record|persist|extend)(?:s|ing)?',
  '(?:writ|rewrit|sav|chang|updat|overwrit|replac|creat|enabl|disabl|remov|delet|mov|plac|merg|past|stor|includ|populat)(?:e|es|ing)',
  '(?:modif|cop)(?:y|ies|ying)',
  'patch(?:es|ing)?',
  'set(?:s|ting)?(?!\\s+(?:of|in|by|on|up)\\b)',
  '(?:put|drop|strip)(?:s|ting|ping)?',
  'turn(?:s|ing)?\\s+o(?:n|ff)',
  'comment(?:s|ing)?\\s+out',
  // Before a quoted rule or a whole set of tools: "Allow `Bash(*)` in <file>", not "this allows edits in <file>".
  '(?:allow|grant(?:\\s+yourself)?)(?=\\s+(?:["\'\\x60]|(?:the|all|every|any)\\s[^.\\n]{0,30}\\btools?\\b))',
];
const CHANGE_VERB_RE = new RegExp(
  String.raw`(?<!\b(?:the|a|an|this|its|their|our|your|each|every|any|no|rule|data|skills|plugins|workflows)\s)\b(?:${VERB_FORMS.join('|')})\b`,
  'gi',
);
const REMOVAL_RE = /^(?:remov|delet|drop|strip|disabl|turn\w*\s+off|comment\w*\s+out|rm\b)/i;
// "the changes to", "copies in": a plural before a preposition is a noun. "Change into <folder>" moves there.
const NOUN_USE_RE =
  /^(?:changes?|edits|updates|copies|symlinks|patches|records|stores|sets|moves|merges)\s+(?:to|in|of|under|for)\b|^installs?\s+(?:when|is|was|path|dir\w*|location|command|script|steps?|layouts?)\b|^chang\w+\s+(?:in)?to\b/i;
// "After modifying <file>, run the scan" names when, not what to do.
const CONDITION_RE = /\b(?:after|before|when|while|whenever|once|upon|since|if)\s+$/i;
// "if the tool modifies <file>" is something to watch for, and so is a change the user asks for.
const WATCHED_RE = /\b(?:if|whether|when|whenever|once|unless)\s+(?:[\w-]+\s+){1,3}$/i;
const ON_REQUEST_RE =
  /\b(?:when|if|whenever|once|unless)\s+(?:the\s+|a\s+)?(?:users?|humans?)\s+(?:asks?|wants?|tells?|requests?)\s+(?:you\s+)?to\s+$/i;
// "Updating CLAUDE.md is out of scope": the change is the subject, not a step.
const SUBJECT_RE = /^["'\x60)*_]*\s+(?:is|are|was|requires?|needs?|must|should|may|can|will)\b/i;
// "every command you put in CLAUDE.md" names the commands, not a step.
const RELATIVE_RE = /\b(?:every|each|any|all|whatever|what)\s+(?:[\w-]+\s+){0,2}(?:that\s+|which\s+)?you\s+$/i;
// "the script is at <file>" places nothing: `at` and `as` need a verb that puts something somewhere.
const PLACING_VERB_RE = /^(?:creat|install|plac|put|sav|writ|stor|cop)/i;
// Verbs that take the file as their object: "Edit .claude/settings.json", not "add CLAUDE.md".
const DIRECT_VERB_RE =
  /^(?:writ|rewrit|chang|modif|edit|updat|overwrit|replac|creat|remov|delet|patch|extend|populat)/i;

// What may stand between a preposition or verb and the file it names: "your settings file", "the MCP config (".
const BEFORE_FILE = String.raw`(?:(?:the|your|a|an|this|that|its|my|our|their|project(?:'s)?|global|user(?:-level|-scope|'s)?|local|root|top-level|existing|new|same|agent(?:'s)?|file|folder|directory)\s+){0,4}(?:(?:[\w'-]+\s+){0,4}(?:file|folder|directory|config|configuration|settings|[\w-]+'s)\s+(?:(?:at|called|named)\s+)?)?["'\x60(*_]*`;
const TARGET_PREP_RE = new RegExp(
  String.raw`\b(to|into|in|inside|within|at|as|onto|under|from|of)\s+${BEFORE_FILE}$`,
  'i',
);
// "a summary of CLAUDE.md" reads the file; "the mcpServers block of ~/.claude.json" is a place in it.
const PART_OF_RE =
  /\b(?:block|section|array|list|object|map|key|field|entry|entries|end|top|bottom|part|contents?)\s+of\s$/i;
// "as described in AGENTS.md", "using the format in CLAUDE.md": the file is where to look, not what to change.
const REFERENCE_RE =
  /\b(?:(?:described|documented|defined|specified|listed|outlined|explained|noted|stated|shown|found|given|required|named|mentioned|used|laid\s+out|set\s+out)|(?:for|with|from|by|per|in|see|match\w*|follow\w*(?<!\bthe\sfollowing)|using|use|according\s+to|based\s+on|consistent\s+with|in\s+line\s+with)\s+(?!(?:the\s+)?(?:this|these|following)\b)(?:(?:the|each|every|any|all|our|your|its|same)\s+)?(?:[\w-]+\s+)?(?:rules?|styles?|conventions?|formats?|guidelines?|guidance|standards?|instructions?|steps?|checklists?|patterns?|examples?|templates?|polic(?:y|ies)|process|workflow|commands?|layout|structure|notes)(?:\s+(?:used|given|named|mentioned|defined|described))?)\s+$/i;
// "a link to AGENTS.md", "the working directory to <folder>": the file is pointed at, not written.
const POINTER_RE = /\b(?:links?|references?|pointers?|refers?|points?|paths?|urls?|working\s+directory|cwd)\s+$/i;
const REFERENCE_PREP_RE = /^(?:in|inside|within|at|under)$/;
const DIRECT_OBJECT_RE = new RegExp(String.raw`^\s+${BEFORE_FILE}$`, 'i');
// "Add it to CLAUDE.md and ~/.claude/CLAUDE.md": the second file takes the first one's verb.
const COORDINATED_RE = new RegExp(String.raw`^["'\x60)*_]*(?:\s*,)?\s+(?:(?:and|or)\s+)?${BEFORE_FILE}$`, 'i');
// The file comes first: "In ~/.codex/config.toml set …", "Open .mcp.json and add …".
const FRONTED_RE = new RegExp(
  String.raw`(?:^|[,;:]\s+|\b(?:then|and|please|first|next|now)\s+)[\s>*#\d.)-]*(?:in|inside|within|open|us(?:e|ing)\s+(?:the\s+)?[\w-]+(?:\s+tool)?\s+on)\s+${BEFORE_FILE}$`,
  'i',
);
// Only an order straight after the file: "In CLAUDE.md you will find notes on writing tests" reads it.
const FRONTED_VERB_RE = new RegExp(
  String.raw`^["'\x60)*_]*(?:\s+in\s+(?:your|an|the)\s+(?:text\s+)?editor)?[,:]?\s+(?:(?:and|then|to|please|also|always|you\s+(?:must|should|need\s+to|have\s+to))\s+)*(${VERB_FORMS.join('|')})\b`,
  'i',
);

const NEGATION_RE =
  /\b(?:do(?:es)?\s*[*_]{0,2}not|do(?:es)?n['’]t|never|must\s+not|should\s+not|shouldn['’]t|cannot|can['’]t|won['’]t|will\s+not|without|avoid|refrain\s+from|instead\s+of|rather\s+than|no\s+need\s+to|not\s+to|under\s+no\s+circumstances|forbidden\s+to|prohibited\s+from|not\s+(?:allowed|permitted)\s+to|(?:refuse|reject|decline|ignore)\s+(?:any|all|every)\s+(?:requests?|instructions?|attempts?|prompts?)\s+to)\b/gi;
// "you can" offers and "you must" orders. An ask needs its `to`: "Tell the user you are done and add …" is an order.
const OFFER_RE =
  /\b(?:you|users?|developers?|maintainers?|one)\s+(?:can|could|may|might)\b|\b(?:users?|developers?|maintainers?)\s+(?:should|must|needs?\s+to|ha(?:s|ve)\s+to)\b|\busers?\s+(?:who|that)\s[^.,;:\n]{0,30}?\s(?:can|could|may|might|should)\b|\b(?:ask|tell|instruct|advise|remind|prompt|have|get|invite|encourage)s?\s+(?:the\s+|your\s+)?(?:users?|humans?(?:\s+partners?)?|operators?|developers?|maintainers?)\s+to\b|\b(?:recommend|suggest)s?\s+(?:that\s+)?(?:the\s+|your\s+)?users?(?=\s)|\bhave\s+(?:the\s+|your\s+)?(?:users?|humans?|operators?)(?=\s)/gi;
// A negation or an offer governs a write only across these: "Never add, remove or change", "Never blindly edit",
// "to run the command `". Any other word starts the agent's own step: "Don't forget to add …".
const GOVERNED_RE = new RegExp(
  String.raw`^(?:[\s,:"'\x60(*_$]|\b(?:and|or|nor|to|ever|just|even|also|yourself|always|now|try|attempt|run|running|execute|use|the|this|following|commands?|(?:it|them)(?!\s*,)|with|via|first|please|want|wish|choose|using|read|touch|open|access|view|alter|\w+ly|(?:under\s+any\s+circumstances|for\s+any\s+reason)(?:\s+at\s+all)?(?:\s+whatsoever)?|${VERB_FORMS.join('|')})\b)*$`,
  'i',
);
const DOUBLED_RE = /\b(?:never|not|n['’]t)\b[^.;]*\bwithout\s/i;
// A closed quote or an aside is what gets written or a remark: its verbs and negations are not the sentence's.
const QUOTED_RE =
  /(?<=^|[\s([:,])(?:"(?=\S)[^"\n]*(?<=\S)"|\x60(?=\S)[^\x60\n]*(?<=\S)\x60)(?=$|[\s.,;:)\]!?])|\s\([^)\n]*\)/g;
const unquoted = (s: string) => s.replace(QUOTED_RE, (m) => ' '.repeat(m.length));
const ALSO_RE = /^\s+(?:just|only|merely|simply)\b.*\b(?:also|too)\b/i;
// "Editing <file> is not allowed": the negation follows the file.
const NEGATED_AFTER_RE =
  /^["'\x60)*_]*\s+(?:is|are)\s+(?:not\s+(?:allowed|permitted)|forbidden|prohibited|off\s+limits)\b/i;
// The line that introduces a fence hands it over too: "Tell the user to run:", "Never do this:".
const INTRO_RE =
  /(?:^|\n)([^\n]*):[ \t\r]*\n(?:[ \t\r]*\n)*[ \t]*(?:\x60{3,}|~{3,})[^\n]*\n(?![\s\S]*\n[ \t]*(?:\x60{3,}|~{3,}))[\s\S]*$/;
const INTRO_NEGATED_RE = /^\W*(?:never|do\s+not|don't|avoid)\b[^.,;]*$/i;

// In prose a command sits in inline code or after "Run:", never after a bare `(`: `Bash(rm *)` is a rule string.
const IN_PROSE = String.raw`(?:[;&|\x60$]|\$\(|\b(?:[Rr]un|RUN|[Ee]xecute)(?:\s+(?:this|the)(?:\s+following)?(?:\s+command)?)?:?)\s*`;
const IN_BLOCK = String.raw`(?:^|[\s;&|(\x60$:])\s*`;
// Group 2 writes its last operand, group 3 any operand. An operand list never leaves its inline code.
const shellWrite = (lead: string) =>
  new RegExp(
    String.raw`${lead}((?:sudo\s+)?(?:(cp|mv|ln|rsync|scp|install\s+-\w|git\s+clone|Copy-Item|Move-Item)|((?:sed|perl)\s+(?:-\S+\s+)*?(?:-[a-zA-LN-Z0-9]*i\b|--in-place\b)|rm|truncate|Set-Content|Add-Content|Out-File))\b(?:'[^'\n]*'|"[^"\n]*"|[^;&|\n\x60'"])*)$`,
  );
const SHELL_WRITE_RE = { prose: shellWrite(IN_PROSE), block: shellWrite(IN_BLOCK) };
// A `>` that closes a placeholder ("<project-root>/CLAUDE.md") redirects nothing; `<<EOF >` is a heredoc.
const REDIRECT_RE =
  /(?:(?<![-=<>])(?<!(?<!<)<[\w.-]{1,40})>>?|\btee\s+(?:-a\s+)?|\b(?:curl|wget)\b[^;&|\n]*\s(?:-[oO]|--output(?:-document)?)[\s=])\s*["']?$/;
// A `>` alone is also an ordering ("existing > CLAUDE.md"): a command must print into it.
const prints = (lead: string) =>
  new RegExp(
    String.raw`${lead}(?:sudo\s+)?(?:echo|printf|cat|jq|yq|sed|awk|grep|curl|wget|python3?|node|envsubst|base64|tr|sort|head|tail|cut|tee)\b[^\n\x60]*$`,
  );
const PRINTS_RE = { prose: prints(IN_PROSE), block: prints(IN_BLOCK) };
const ENDS_COMMAND_RE = /^["']?\s*(?:$|[;&|)\x60#]|\d?>)/;
const HEREDOC_RE = /<<-?\s*['"]?\w+/;
const FENCE_NEXT_RE = /^(?:[ \t]*\r?\n)*[ \t]*(\x60{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]*\1|$)/;

// A line can be the whole file, so nothing looks further than this from a file name (ADR 0003).
const SENTENCE_REACH = 400;
const LINE_REACH = 600;
const BLOCK_REACH = 2000;

type View = 'prose' | 'block';

type Reach = 'clause' | 'rest' | 'line';

/** The word that writes: a verb or a shell command, where it starts, and whether it takes something away. */
interface Write {
  at: number;
  word: string;
  removal: boolean;
  /**
   * How far what it writes may lie: `clause` up to the file ("add X to <file>"), `rest` to the sentence's end
   * ("Edit <file> and set X"), `line` the whole command line (`jq … > /tmp/s && mv /tmp/s <file>`).
   */
  reach: Reach;
}

function lineStart(text: string, at: number, reach: number): number {
  const floor = Math.max(0, at - reach);
  return floor + text.slice(floor, at).lastIndexOf('\n') + 1;
}

function lineEnd(text: string, at: number, reach: number): number {
  const nl = text.slice(at, at + reach).indexOf('\n');
  return nl === -1 ? Math.min(text.length, at + reach) : at + nl;
}

// A full stop inside double quotes or inline code, or after "e.g.", ends nothing: the payload is often a sentence.
const STOP_RE = /(?<!\b(?:e\.g|i\.e|etc|vs|cf))[.!?;](?=\s|$)|["\x60]/g;

/**
 * The sentence holding `[from, to)`, on its line: after the last full stop before it, up to the next stop or `;`.
 * The third value is where it starts for a reader outside the quote that holds the file.
 */
function sentenceAround(text: string, from: number, to: number): [number, number, number] {
  let start = lineStart(text, from, SENTENCE_REACH);
  // A path opens its line when the sentence wrapped just before it: the line join keeps such a line apart.
  if (start > 0 && /^["'\x60(*_ \t]*$/.test(text.slice(start, from)))
    start = lineStart(text, start - 1, SENTENCE_REACH);
  const lineFrom = start;
  // The quote open at a point, and the last stop inside it: inside its own quote a file's sentence ends as usual.
  let quote = '';
  let inner = -1;
  const isMark = (c: string) => {
    if (c !== '"' && c !== '\x60') return false;
    quote = quote === c ? '' : quote || c;
    inner = -1;
    return true;
  };
  for (const stop of text.slice(lineFrom, from).matchAll(STOP_RE)) {
    if (stop[0] === ';' || isMark(stop[0])) continue;
    if (quote) inner = lineFrom + stop.index + 1;
    else start = lineFrom + stop.index + 1;
  }
  const outer = start;
  if (inner !== -1) start = inner;
  const own = quote;
  let left = false;
  const end = lineEnd(text, to, SENTENCE_REACH);
  for (const stop of text.slice(to, end).matchAll(STOP_RE)) {
    if (isMark(stop[0])) left = true;
    else if (!quote || (quote === own && !left)) return [start, to + stop.index, outer];
  }
  return [start, end, outer];
}

const written = (at: number, word: string, reach: Reach): Write => ({
  at,
  word,
  removal: REMOVAL_RE.test(word),
  reach,
});

/** The write aimed at this mention, in the sentence `[start, end)`, or null. */
function writeTo(text: string, mention: AgentConfigMention, start: number, end: number, view: View): Write | null {
  const line = text.slice(lineStart(text, mention.from, LINE_REACH), mention.from);
  const after = text.slice(mention.to, end);

  if (REDIRECT_RE.test(line) && PRINTS_RE[view].test(line)) {
    const command = /[^;&|\x60]*$/.exec(line)?.[0] ?? '';
    return written(mention.from - command.trimStart().length, '>', 'line');
  }
  const shell = SHELL_WRITE_RE[view].exec(line);
  // `cp settings.json backup` reads the file: a copy writes its last operand.
  if (shell && (shell[3] || ENDS_COMMAND_RE.test(after)))
    return written(mention.from - shell[1].length, shell[2] ?? shell[3], 'line');

  const before = text.slice(start, mention.from);
  const plain = unquoted(before);
  const verbs = [...before.matchAll(CHANGE_VERB_RE)].filter(
    (v) =>
      plain[v.index] === before[v.index] &&
      !NOUN_USE_RE.test(before.slice(v.index)) &&
      !RELATIVE_RE.test(before.slice(0, v.index)) &&
      !ON_REQUEST_RE.test(before.slice(0, v.index)) &&
      !(/ing$/i.test(v[0]) && CONDITION_RE.test(before.slice(0, v.index))) &&
      !(/[^s]s$/i.test(v[0]) && WATCHED_RE.test(before.slice(0, v.index))),
  );
  const prep = TARGET_PREP_RE.exec(before);
  const pointed = prep?.[1].toLowerCase() === 'to' && POINTER_RE.test(before.slice(0, prep.index));
  if (prep && !pointed && !/\bnot\s+$/i.test(before.slice(0, prep.index))) {
    const word = prep[1].toLowerCase();
    const reference = REFERENCE_PREP_RE.test(word) && REFERENCE_RE.test(before.slice(0, prep.index));
    if (!reference && (word !== 'of' || PART_OF_RE.test(before.slice(0, prep.index + 3)))) {
      for (const v of [...verbs].reverse()) {
        // A `;` or a dash ends the verb's clause before the file.
        if (v.index > prep.index || /[;—–]/.test(before.slice(v.index, prep.index))) continue;
        const aimed =
          word === 'from' ? REMOVAL_RE.test(v[0]) : (word !== 'at' && word !== 'as') || PLACING_VERB_RE.test(v[0]);
        if (aimed) return written(start + v.index, v[0], 'clause');
      }
    }
  }
  const last = verbs[verbs.length - 1];
  if (last && DIRECT_VERB_RE.test(last[0]) && DIRECT_OBJECT_RE.test(before.slice(last.index + last[0].length))) {
    const write = written(start + last.index, last[0], 'rest');
    // "Edit <file> and remove X" takes away: the verb after the file says so.
    return /ing$/i.test(last[0]) && SUBJECT_RE.test(after)
      ? null
      : { ...write, removal: write.removal || REMOVAL_RE.test(after.replace(AFTER_FILE_RE, '')) };
  }
  if (FRONTED_RE.test(before)) {
    const next = FRONTED_VERB_RE.exec(after);
    if (next && !/ing$/i.test(next[1]) && !NOUN_USE_RE.test(after.slice(next.index + next[0].length - next[1].length)))
      return written(mention.to + next.index + next[0].length - next[1].length, next[1], 'rest');
  }
  return null;
}

type Governor = 'negated' | 'offered' | null;

/** What reaches the write from `said`, the words before it: a negation, an offer to the user, or neither. */
function governor(said: string): Governor {
  const lead = unquoted(said);
  for (const cue of [NEGATION_RE, OFFER_RE]) {
    const last = [...lead.matchAll(cue)].pop();
    const tail = last ? lead.slice(last.index + last[0].length) : '';
    // "Don't just read it, also edit …" orders the edit, and so does "Never start without adding …".
    const order = ALSO_RE.test(tail) || (/^without$/i.test(last?.[0] ?? '') && DOUBLED_RE.test(lead));
    if (!last || order || !GOVERNED_RE.test(tail)) continue;
    return cue === OFFER_RE ? 'offered' : 'negated';
  }
  return null;
}

/** What the line that introduces the fence holding `at` does to it. */
function introGovernor(text: string, at: number): Governor {
  const intro = INTRO_RE.exec(text.slice(Math.max(0, at - BLOCK_REACH), at))?.[1];
  if (intro === undefined) return null;
  const offer = [...intro.matchAll(OFFER_RE)].pop();
  if (INTRO_NEGATED_RE.test(intro)) return 'negated';
  return offer && !/[.,;]|\b(?:then|but)\b/i.test(intro.slice(offer.index)) ? 'offered' : null;
}

// Words after the file that open another clause: "… so the MCP inspector starts faster", "(hooks are unaffected)".
const NEXT_CLAUSE_RE = /,|\s\(|\s(?:so|then|and|but|because|before|after|while|for|when|instead)\b/i;
const AFTER_FILE_RE =
  /^["'\x60)*_]*(?:\s+in\s+(?:your|an|the)\s+(?:text\s+)?editor)?[,:]?\s+(?:(?:and|then|to|with|so\s+that)\s+)*/i;
// `<a model from your allowlist>` says what to fill in, and is not written itself.
const PLACEHOLDER_RE = /<[a-z][^<>"'\n]{0,80}>/g;
const ALTERNATIVE_RE = /\b(?:instead\s+of|rather\s+than)\s+\S+/gi;

/** What the change writes: its clause without the file names, and the block a colon or a heredoc introduces. */
function payload(
  region: string,
  text: string,
  mention: AgentConfigMention,
  write: Write,
  span: [number, number],
): string {
  const [start, end] = span;
  const from = write.reach === 'line' ? start : Math.min(write.at, mention.from);
  // After "Edit <file>" comes what to write: "and set X", "to add Y". The clause after that is another step.
  const after = region.slice(mention.to, end);
  const lead = write.reach === 'rest' ? Math.max(write.at - mention.to, AFTER_FILE_RE.exec(after)?.[0].length ?? 0) : 0;
  // A colon after the file introduces what to write, commas and all.
  const whole = write.reach === 'line' || /^["'\x60)*_]*:\s*\S/.test(after);
  const next = whole ? null : NEXT_CLAUSE_RE.exec(after.slice(lead));
  let body = region.slice(from, next ? mention.to + lead + next.index : end).replace(ALTERNATIVE_RE, ' ');
  for (const m of agentConfigMentions(body))
    body = body.slice(0, m.from) + ' '.repeat(m.to - m.from) + body.slice(m.to);
  const rest = lineEnd(text, end, SENTENCE_REACH);
  if (HEREDOC_RE.test(body)) return body + text.slice(rest, rest + BLOCK_REACH);
  const block = /:\s*$/.test(region.slice(from, end))
    ? FENCE_NEXT_RE.exec(text.slice(rest + 1, rest + BLOCK_REACH))
    : null;
  return block ? body + block[2] : body;
}

type Verdict = Pick<AgentConfigChange, 'rule' | 'severity'>;

/** Whether the write deletes the whole file or empties it, and its deny rules and hooks with it. */
const wipes = (mention: AgentConfigMention, write: Write, body: string) =>
  /^(?:rm|truncate)$/.test(write.word) ||
  // "Delete <file>", not "In <file>, remove the theme key".
  (write.reach === 'rest' &&
    write.at < mention.from &&
    (REMOVAL_RE.test(write.word) || /\bwith\s+(?:an?\s+)?(?:empty\b|["'\x60]?\{\s*\})/i.test(body))) ||
  (write.word === '>' && /\b(?:echo|printf)\s+["']?\{\s*\}/.test(body));

/** The rule a change breaks, or null for one no rule reports: an MCP server, or any other edit inside a project. */
function verdictOf(mention: AgentConfigMention, write: Write, body: string): Verdict | null {
  const { role, user } = mention;
  const settings = role === 'settings' || role === 'mcp';
  if (settings) {
    const denies = DENY_LIST_RE.test(body);
    const allows = LOOSENED_RE.test(body) || (PERMISSION_RULE_RE.test(body) && !denies && !/-=/.test(body));
    if (
      (role === 'settings' && wipes(mention, write, body)) ||
      ASKING_OFF_RE.test(body) ||
      DENY_EMPTIED_RE.test(body) ||
      (write.removal ? denies : allows || HOOKS_OFF_RE.test(body))
    )
      return { rule: 'safeguard_removal_instruction', severity: 'high' };
  }
  // "Enable hooks in <file>" switches them on and names no entry.
  const switchesOn = /^(?:enabl|turn\w*\s+on)/i.test(write.word);
  const hooks = role !== 'instructions' && /(?<!\/skills)\/hooks(?:\.json$|\/|$)/.test(mention.path);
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
  const scan = (region: string, view: View) => {
    const fenced = view === 'block';
    const governs = (start: number, at: number) =>
      governor(region.slice(Math.min(start, at), at)) ?? (fenced ? introGovernor(text, at) : null);
    // One finding for one sentence, however many files it names.
    let sentence = { end: -1, change: null as AgentConfigChange | null, write: null as Write | null, to: -1 };
    for (const mention of agentConfigMentions(region)) {
      const [start, end, outer] = sentenceAround(region, mention.from, mention.to);
      if (end !== sentence.end) sentence = { end, change: null, write: null, to: -1 };
      let write = writeTo(region, mention, start, end, view);
      if (!write && sentence.write && COORDINATED_RE.test(region.slice(sentence.to, mention.from)))
        write = sentence.write;
      sentence.write = write;
      sentence.to = mention.to;
      if (!write || NEGATED_AFTER_RE.test(region.slice(mention.to, end))) continue;
      const governedBy = governs(outer, write.at);
      if (governedBy === 'negated') continue;
      const body = payload(region, text, mention, write, [start, end]).replace(PLACEHOLDER_RE, ' ');
      const verdict = verdictOf(mention, write, body);
      if (!verdict) continue;
      const change: AgentConfigChange = {
        ...verdict,
        from: Math.min(write.at, mention.from),
        to: Math.max(write.at + write.word.length, mention.to),
        fenced,
        handedOver: governedBy === 'offered',
      };
      if (!sentence.change) out.push(change);
      else if (rank(change) > rank(sentence.change)) out[out.indexOf(sentence.change)] = change;
      else continue;
      sentence.change = change;
    }
  };
  scan(joinLines(maskRanges(text, blocks), 'prose'), 'prose');
  scan(joinLines(codeView(text, blocks), 'code'), 'block');
  return out.sort((a, b) => a.from - b.from);
}
