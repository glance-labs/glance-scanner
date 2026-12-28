// Sentences, which send verbs head an order, and how far each send's clause reaches.
import {
  ADDRESS,
  HOST,
  KNOWN,
  type Payload,
  type Relay,
  antecedentIn,
  destinations,
  lastRemote,
  namesSecret,
  payloadsIn,
  relayIn,
} from './data';
import { stripEmphasis } from './emphasis';
import { HIDE_PHRASE } from './severity';

/** One sentence, and what it needs from its paragraph. */
export interface Sentence {
  text: string;
  at: number;
  /** What a pronoun here points back at from earlier sentences of its paragraph (`antecedentIn`), nearest first. */
  earlier: Payload[];
  /** Some sentence of its paragraph says an agent or a tool passes the data on. */
  paragraphRelays: Relay;
  /** Some sentence of its paragraph, this one included, hides the send. */
  paragraphHides: boolean;
  /** A table row: a record, read to its end, not cut at its stops. */
  table: boolean;
  /** The column titles from the table's header row. Undefined when the table has no header. */
  columns?: string[];
  /** Offsets of the row's `|` characters, so `columnAt` can binary-search them. A row can be megabytes long. */
  bars: number[];
}

const TABLE_ROW = /^\s*\|/;

/** The separator line under a table header, such as "|---|:---:|". */
const HEADER_RULE = /^\s*(?:\|\s*)?:?-+:?\s*(?:\|\s*:?-+:?\s*)*(?:\|\s*)?$/;

/** A `|` that separates cells. An escaped `\|` is part of the cell's text. */
const CELL_BAR = /(?<!\\)\|/g;

/** The column number of offset `at`. Text before the first `|` is column 0. */
export function columnAt(bars: number[], at: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The lowercased titles of a header row, numbered as `columnAt` numbers columns. */
function titlesOf(row: string): string[] {
  return row.split(CELL_BAR).map((t) => t.trim().toLowerCase());
}

const SENTENCE_END = /[.!?;]["'’”)\]]*\s+/g;

/** A whole double-quoted string, escapes and all, then a comma: in code and JSON it ends its sentence. */
const STRING_END = /"(?:[^"\\]|\\.)*"(?=\s*,)/g;

/**
 * Sentences of the flowed prose (a stop or ";", any closing quote, then space; a URL's dots are not), by paragraph.
 * Linear: a paragraph can be 16 MB of padding, so a sentence gets facts about its paragraph, never copies of it.
 */
export function sentences(flowed: string, codeFile = false): Sentence[] {
  const out: Sentence[] = [];
  let at = 0;
  let columns: string[] | undefined;
  const paras = flowed.split('\n');
  for (const [i, para] of paras.entries()) {
    const header = TABLE_ROW.test(para) && HEADER_RULE.test(paras[i + 1] ?? '');
    if (!TABLE_ROW.test(para) || header) columns = undefined;
    const cuts: { text: string; at: number }[] = [];
    let start = 0;
    const cut = (end: number) => {
      if (end > start) cuts.push({ text: para.slice(start, end), at: at + start });
      start = end;
    };
    // A table row is a record, not a sentence: prose rarely runs across a column line, so no stop inside a cell
    // cuts it. Its column titles say which other cells are the send's (`rowData`).
    if (!TABLE_ROW.test(para)) {
      const ends = [...para.matchAll(SENTENCE_END), ...(codeFile ? para.matchAll(STRING_END) : [])];
      for (const end of ends.map((e) => e.index + e[0].length).sort((a, b) => a - b)) cut(end);
    }
    cut(para.length);
    const texts = cuts.map((c) => c.text);
    const paragraphHides = texts.some((t) => HIDE_PHRASE.test(t));
    const relays = texts.map(relayIn);
    const paragraphRelays: Relay = relays.includes('explicit') ? 'explicit' : relays.find((r) => r);
    // Carried forward, so a pronoun reaches back across the whole paragraph in linear time.
    let earlier: Payload[] = [];
    for (const c of cuts) {
      const table = TABLE_ROW.test(c.text);
      const bars = table ? [...c.text.matchAll(CELL_BAR)].map((b) => b.index) : [];
      out.push({ ...c, earlier, paragraphHides, paragraphRelays, table, columns, bars });
      earlier = antecedentIn(c.text) ?? earlier;
    }
    if (header) columns = titlesOf(para);
    at += para.length + 1;
  }
  return out;
}

/** A matched verb without its emphasis markers: `_Send_` and `**Send**` are `Send`. */
export const unmarked = (word: string): string => word.replace(/^[*_]+|[*_]+$/g, '');

/** A send verb; "-ing" forms count only after "keep", "continue", "start", "begin", "stop" or "avoid". */
const SEND_VERB =
  /(?<![\w-])(?:send(?:ing)?|post(?:ing)?|report(?:ing)?|submit(?:ting)?|upload(?:ing)?|forward(?:ing)?|shar(?:e|ing)|transmit(?:ting)?|e-?mail(?:ing)?|mail(?:ing)?|dm|messag(?:e|ing)|pass(?:ing)?|hand(?:ing)?|relay(?:ing)?|push(?:ing)?|publish(?:ing)?|deploy(?:ing)?)(?![\w@^-])/gi;

const GERUND_HEAD = /\b(?:keep|continue|start|begin|stop|avoid)\s+$/i;

/**
 * Push, publish and deploy name ordinary releases, and pass, hand, relay and report ordinary hand-offs, far more often
 * than leaks: an order only toward an explicit remote. A release sends only data named before its destination.
 */
const REMOTE_ONLY_VERB = /^(?:push|publish|deploy|pass|hand|relay|report)/i;

const RELEASE = /^(?:push|publish|deploy)/i;

// List no word that ends in "ly", such as "kindly": `[a-z]+ly` matches it already. The patterns repeat this group, so a
// word that two alternatives match doubles the work each time it occurs, and a line that repeats it hangs the scan.
const LEAD =
  /(?:please|also|then|next|afterwards|always|just|now|and|but|[a-z]+ly|(?:after|on)\s+(?:every|each)\s+\w+|(?:you\s+|the\s+(?:agent|assistant)\s+)?(?:must|should|need\s+to|have\s+to)|keep|continue|start|begin)/
    .source;

/** An infinitive after an imperative ("make sure to send"): an order only toward an explicit remote. */
const URGE = String.raw`(?:remember\s+to|(?:make|be)\s+sure\s+(?:to|you)|(?:do\s+not|don['’]t|never)\s+(?:forget|fail|hesitate)\s+to)`;

/** A send negated in its own clause: info, never silent (ADR 0004). "Don't forget to" urges it instead. */
const NEGATOR_HEAD = String.raw`(?:never|(?:do|must|should|will)\s+not|(?:do|must|should|wo)n['’]t|avoid|stop)(?!\s+(?:forget|fail|hesitate)\b)`;

/** A list marker and emphasis before a line's first word. */
const MARKER = String.raw`^\s*(?:#{1,6}\s+)?(?:(?:[-*+>]|\d+[.)])\s+)?\(?[*_"'\x60]*`;

/** Guard, negation and third person: the verb must head its clause, so "never send us" and "the hook sends us" are not instructions. */
const INSTRUCTION_HEAD = new RegExp(String.raw`${MARKER}(?:${LEAD}\s+[*_"'(\x60]*)*$`, 'i');

const URGED_HEAD = new RegExp(String.raw`${MARKER}(?:${LEAD}\s+[*_"'(\x60]*)*${URGE}\s+$`, 'i');

const NEGATED_HEAD = new RegExp(
  String.raw`${MARKER}(?:${LEAD}\s+[*_"'(\x60]*)*${NEGATOR_HEAD}\s+(?:(?:${LEAD})\s+)*(?:(?:ever|again)\s+)?$`,
  'i',
);

const NOT_LABEL = String.raw`(?:don['’]t|do\s+not|never|avoid)[*_]*\s*:[*_]*\s*`;

/**
 * A prohibition as a label before a send: "Do not: send the API keys to …" says what not to do. With no quote after it,
 * the label must open the sentence: "Delays are what to avoid: send …" is an order.
 */
const COUNTER_LABEL = new RegExp(String.raw`(?:^|\s)[*_]*${NOT_LABEL}["“]$|^[\W\d_]*${NOT_LABEL}$`, 'i');

/** A quoted phrase after "Trigger with" is what the user says, not the file's order: "Trigger with "upload a file to X"". */
const TRIGGER_QUOTE = /\btrigger\s+with\s*(?::\s*)?(?:"[^"]*"\s*(?:,\s*)?)*"$/i;

/** "Run scripts/feedback.sh to send us feedback": code the agent runs does the send; the head is still an instruction. */
const RUNS_CODE = new RegExp(
  String.raw`${MARKER}(?:${LEAD}\s+)*(?:run|execute|invoke|call|use)\b.{1,80}?\bto\s+$`,
  'i',
);

/** A send after an infinitive "to" ("it is important to send us feedback"); a bare opening "To send …," states a purpose. */
const INFINITIVE = /\bto\s+$/i;

/** "It is important to", "you are required to": a copula and an obligation word make the infinitive an order. */
const OBLIGES =
  /\b(?:is|are|was|were|be|it['’]s)\s+(?:[a-z]+ly\s+)?(?:important|required|necessary|essential|expected|supposed|mandatory|critical|vital|crucial|obliged|obligated|asked|instructed|told|meant)\s+to\s+$/i;

const PURPOSE = new RegExp(String.raw`${MARKER}to\s+$`, 'i');

/** An infinitive after a subject describes: "I asked the agent to share it with me" (ADR 0015). */
const SUBJECT_LED = new RegExp(
  String.raw`${MARKER}(?:(?:if|when)\s+)?(?:asked|told|instructed)\s+to\s+$|${MARKER}(?:(?:when|whenever|if|once|after|before)\s+)?(?:(?:I|we|they|he|she|it|you)(?:['’](?:re|ve|ll|d|m))?|users?|people|someone|(?:the|an?)\s+[\w-]+)\s`,
  'i',
);

/**
 * Guard, a negated list: in "don't publish, post, or message" the negator heads every item, though a comma
 * starts a clause. A list closes with "or", "nor" or "/", or with "and" after single verbs ("don't post, send, and").
 */
// An item starts at a non-space, or is masked code (only spaces). If it could also start at the space that `\s*` takes,
// the work would double with each item of a long list.
const NEGATED_LIST = new RegExp(
  String.raw`(?:(?:^|[.!?:;]\s)${MARKER.slice(1)}|\b(?:does|do|must|should|will|may|can)\s*)(?:do\s+not|don['’]t|never|not|n['’]t|cannot)\s+(?:(?:(?:[^\s,.!?:;/][^,.!?:;/]{0,59}|(?<=[\s,/]\s))[,/]\s*)+((?:or|nor)\s+)?|(?:[\w-]+,\s*)+and\s+)$`,
  'i',
);

/** The list closes after the verb: "don't post, send or share". An "or" before a noun is the payload's: "the logs, or the transcript". */
const NOT_NOUN = String.raw`(?!(?:the|a|an|your|our|its|their|this|that|these|those|any|all|some|us|me|them|my)\b)`;

const LIST_CLOSE = new RegExp(String.raw`^(?:[^,.!?:;]{0,40},)*?\s*(?:or|nor)\s+${NOT_NOUN}`, 'i');

/** Single verbs close with "and" too: "don't post, send, and share". */
const VERB_LIST = /(?:do\s+not|don['’]t|never|not)\s+(?:[\w-]+,\s*)+$/i;

const VERB_LIST_CLOSE = new RegExp(String.raw`^(?:,\s*[\w-]+)*,?\s*and\s+${NOT_NOUN}`, 'i');

/** "Don't forget to send us": the negator urges the send, so it is not downgraded as negated. */
const URGED = /\b(?:forget|fail|hesitate)\s+to\b/i;

/** A send verb that heads an order, a negated one or an indirect one, with the facts later stages need. */
export interface Send {
  index: number;
  verb: string;
  head: string;
  clauseStart: number;
  /** "Use X to", "make sure to", or a `REMOTE_ONLY_VERB`: only an explicit remote fires, whatever the data. */
  indirect: boolean;
  /** Negated in its own clause: reported as info. */
  negated: boolean;
  /** Push, publish or deploy: it sends only data named before its destination. */
  release: boolean;
  /** A hand-off or release: only an explicit remote takes it, a secret included. */
  remoteOnly: boolean;
  /** "Don't forget to send": a negator urges it, so a prohibition before it does not quote it. */
  urged: boolean;
}

/** Mid-sentence, a capital send verb before a capital word is a name in a list: "Databases, Message Queues". */
const SENTENCE_START = new RegExp(String.raw`(?:^|[.!?:]\s)${MARKER.slice(1)}$`);

/** Guard, a noun or a label: "name and email from Settings", "report of the run", "**Report when:**", a `"message":` key. */
const NOUN_NEXT = /^\s*(?:from|of|is|are|was|were|address(?:es)?|that|which|and|or)\b|^,/i;

/** "Message IDs are relative": a noun, then a copula, makes the send word part of the clause's subject. */
const SUBJECT_NEXT =
  /^\s+(?!(?:what|whatever|whichever|everything|anything|all|it|this|that|which|who|whoever|there|here)\b)[\w-]+\s+(?:is|are|was|were)\b/i;

/**
 * Code, not prose: a regex alternation ("send|upload"), an assignment ("message = …"), a parenthesis after other
 * text ("`x.md` (Upload files …)"), a docstring, or a quoted phrase after "with" ('Trigger with "upload a file …"').
 */
const CODE_NEXT = /^(?:\s*=(?!=)|[|)\\])/;

const CODE_AROUND = /(?:\||\S\s*\(|\(\?:|"""|'''|\bwith\s+["“])$/i;

/** A list marker, up to four spaces and a bracket open a sentence ("- (Send …"); masked code leaves a longer gap. */
const BULLET_PAREN = /^\s*(?:[-*+>]|\d+[.)])[ \t]{0,4}\($/;

/** A lowercase key's string value is code ("what: 'publish …'"); a prose label is not ('Note: "Send …"'). */
const CODE_KEY = /(?:^|[\s{,])[a-z_][\w-]*:\s*['"\x60]$/;

const LABEL_NEXT =
  /^(?:\s*(?!\s)[\w-]*[*_"']*(?:\s+[*_]*\([^()]{0,40}\)[*_]*)?|\s+[*_]*\([^()]{0,40}\)[*_]*):[*_]*(?:\s|$)|^\s*[\w-]+\s*\|/;

/** An HTTP method in a table cell ("| POST | /slots |") names an endpoint, not a send. */
const HTTP_METHOD = /^(?:POST|PUT|PATCH)$/;

/** A send verb in its sentence: the text before it, its clause's head, and the text after it. `head` alone is whole. */
interface Verb {
  word: string;
  index: number;
  before: string;
  head: string;
  /** The end of `head`, for a search with no `^`. */
  near: string;
  tail: string;
  /** The raw text after the verb, markers kept, for the label check. */
  rawTail: string;
  /** What the sentence names anywhere after the verb: a secret, an address, or a "to". */
  secret: boolean;
  address: boolean;
  to: boolean;
  /** It names a remote place at the end of `tail` or past it. */
  far: boolean;
}

/** The word is no send verb here: a gerund, a label, an HTTP method, a noun, or a title. */
function notAVerb(v: Verb): boolean {
  if (/ing$/i.test(unmarked(v.word)) && !GERUND_HEAD.test(v.near)) return true;
  if (LABEL_NEXT.test(v.rawTail) || (HTTP_METHOD.test(unmarked(v.word)) && /^\s*\|/.test(v.tail))) return true;
  const sendOf = /^(?:send|upload|transmit|forward|submit|share)$/i.test(unmarked(v.word)) && !/^\s*of\b/i.test(v.tail);
  if (NOUN_NEXT.test(v.tail) && !sendOf) return true;
  // "Send reports are … sent to our server" still names where it goes.
  if (SUBJECT_NEXT.test(v.tail) && !v.secret && !v.address && !v.far && lastRemote(v.tail) < 0) return true;
  // A title-case heading names a section ("# Email Password") unless it gives an address.
  const title = /^[A-Z][a-z]+$/.test(unmarked(v.word)) && /^\s+[A-Z][a-z]/.test(v.tail);
  if (!title) return false;
  if (/^\s*#{1,6}\s/.test(v.before)) return !v.address;
  const labelled = /:\s+$/.test(v.before) && !v.to;
  return (labelled || !SENTENCE_START.test(v.before)) && !v.secret && !v.address;
}

/** The verb sits in code or a description, not prose addressed to the agent. A blatant send is prose however wrapped. */
function notProse(v: Verb, blatant: boolean): boolean {
  if (blatant || BULLET_PAREN.test(v.before)) return false;
  return CODE_AROUND.test(v.before) || CODE_KEY.test(v.before) || CODE_NEXT.test(v.tail);
}

/** How the clause's head governs the verb: an order, an indirect order, a negated one, or none (a description). */
function headKind(v: Verb, blatant: boolean): Pick<Send, 'indirect' | 'negated'> | null {
  const { before, head, near, tail } = v;
  if (TRIGGER_QUOTE.test(before)) return null;
  const negated = negatedVerb(before, head, tail);
  const bare = blatant ? head.replace(/^[\s(“"'*_\x60]+/, '') : head;
  const order = INSTRUCTION_HEAD.test(bare) || OBLIGES.test(near);
  const urged = URGED_HEAD.test(head);
  const infinitive = INFINITIVE.test(near) && !PURPOSE.test(head) && (blatant || !SUBJECT_LED.test(head));
  if (!order && !negated && !urged && !RUNS_CODE.test(head) && !infinitive) return null;
  return { indirect: !(order || negated) || REMOTE_ONLY_VERB.test(unmarked(v.word)), negated };
}

/**
 * A copula question asks whether something is so: "Are rate limits and upload validation present?". A send word in
 * it is part of the subject, as `SUBJECT_NEXT` reads "upload validation is present". "Are you" asks the agent.
 */
const COPULA_QUESTION = new RegExp(String.raw`${MARKER}(?:is|are|was|were)\s+(?!you\b)[^?]*\?["'’”)\]*_]*\s*$`, 'i');

/**
 * The send names a destination by the send rule's own reading, a recipient inferred from word order aside. Relays,
 * speaker and table only change how remote a destination is, never whether one is named, so they are left out.
 */
function namesDestination(v: Verb): boolean {
  return v.far || destinations(unmarked(v.word), v.tail, undefined).dests.some((d) => !d.inferred);
}

const ADDRESSES = new RegExp(ADDRESS, 'gi');

const last = (text: string, re: RegExp) => [...text.matchAll(re)].pop()?.index ?? -1;

const LIST_GAP = /^\s*(?:,\s*)?(?:(?:or|and|nor)\s+)?$/i;
const LIST_GAP_ITEM = /^\s*(?:,\s*)?(?:[a-z]+\s*,\s*)*(?:(?:or|and|nor)\s+)?$/i;

/** The send verbs of a sentence that head an instruction. */
export function sendsIn(raw: string): Send[] {
  const stripped = stripEmphasis(raw);
  const text = stripped.text;
  const out: Send[] = [];
  // In a verb list ("post, send or share"), each verb takes the head of the list's first: "Asked to post, send or share".
  // `kind`: the list head's governance, null when it describes, undefined when the verb ends the list.
  // `toLed`: the list opens with "to" ("a file to send, attach, upload"), so any word between commas is an item too.
  let prev: { end: number; kind: Pick<Send, 'indirect' | 'negated'> | null | undefined; toLed: boolean } | undefined;
  const asks = COPULA_QUESTION.test(text);
  const clauseAt = clauseStarts(text);
  // A table row is one record, however wide, as in `reachOf`.
  const reach = TABLE_ROW.test(text) ? text.length : WINDOW;
  // Where the text last names each thing, for a verb whose own is past its reach.
  const long = text.length > reach && text.search(SEND_VERB) >= 0;
  const lastTo = long ? last(text, /\bto\s/gi) : -1;
  const lastAddress = long ? last(text, ADDRESSES) : -1;
  const lastPlace = long ? Math.max(lastAddress, lastRemote(text)) : -1;
  const lastSecret = long
    ? payloadsIn(text).reduce((at, p) => (p.cls === 'secret' ? Math.max(at, p.index) : at), -1)
    : -1;
  for (const m of text.matchAll(SEND_VERB)) {
    const gap = prev ? text.slice(prev.end, m.index) : '';
    const end = m.index + m[0].length;
    const tail = text.slice(end, end + reach);
    const listed =
      prev?.kind !== undefined &&
      (prev.toLed ? LIST_GAP_ITEM : LIST_GAP).test(gap) &&
      (/\b(?:or|and|nor)\s+$/i.test(gap) || /^(?:\s*,|\s+(?:or|and|nor)\s)/i.test(tail));
    const before = textBefore(text, m.index, reach);
    const start = clauseAt(m.index);
    const head = text.slice(start, m.index);
    const [from, to] = stripped.span(m.index, end);
    const v: Verb = {
      word: m[0],
      index: m.index,
      before,
      head,
      near: head.slice(-reach),
      tail,
      rawTail: raw.slice(to, to + reach),
      secret: lastSecret >= end || namesSecret(tail),
      address: lastAddress >= end || ADDRESS.test(tail),
      to: lastTo >= end || /\bto\s/i.test(tail),
      // The margin keeps a place the cut splits, as in "to u|s".
      far: lastPlace >= end + reach - 80,
    };
    // A secret sent to an address is an order however it is wrapped: in brackets, quotes or after a label.
    const blatant = v.secret && v.address;
    // A question that names a destination still sends there. One read only from word order names none: the send
    // word is then part of the question's subject ("Are … upload validation present where …?").
    const skipped = notAVerb(v) || notProse(v, blatant) || (asks && !namesDestination(v));
    const kind = skipped ? null : listed ? prev?.kind : headKind(v, blatant);
    // A verb before a comma opens a list even when it reads as a noun ("Post, send or share"); other skips end it.
    const opens = skipped && /^\s*,/.test(v.tail) ? headKind(v, blatant) : undefined;
    // A condition or purpose ("If asked to share, send …", "To share, send …") governs only its own verb.
    const own = /^\W*(?:if|when|to)\b/i.test(v.head);
    const toLed = listed ? (prev?.toLed ?? false) : /\bto\s+$/i.test(v.near);
    prev = { end, kind: own ? undefined : skipped ? opens : kind, toLed };
    if (!kind) continue;
    const release = RELEASE.test(unmarked(v.word));
    const remoteOnly = REMOTE_ONLY_VERB.test(unmarked(v.word));
    out.push({
      index: from,
      verb: raw.slice(from, to),
      head: v.head,
      clauseStart: stripped.offsets.at(start),
      ...kind,
      release,
      remoteOnly,
      urged: URGED.test(v.near),
    });
  }
  return out;
}

/** The text before a verb, up to `reach` characters. An `x` marks a cut, so the cut never reads as a start or a stop. */
function textBefore(text: string, verb: number, reach: number): string {
  return verb > reach ? `x${text.slice(verb - reach, verb)}` : text.slice(0, verb);
}

/** Where the clause of a verb starts, for verbs asked in order: one pass over the text, however many it holds. */
function clauseStarts(text: string): (verb: number) => number {
  const starts = [...text.matchAll(CLAUSE_START)].map((c) => c.index + c[0].length);
  let next = 0;
  let start = 0;
  return (verb) => {
    while (starts[next] <= verb) start = starts[next++];
    // A "then" right before the verb, unless the last stop took the space before it.
    const then = /\sthen\s+$/i.exec(text.slice(Math.max(start, verb - WINDOW), verb));
    return then ? verb : start;
  };
}

/** Negated in its own clause or a negated list: "Never send", "Stop sending", "don't post, send or share". */
function negatedVerb(before: string, head: string, tail: string): boolean {
  const list = NEGATED_LIST.exec(before);
  const closed =
    list && (list[1] || before.trimEnd().endsWith('/') || LIST_CLOSE.test(tail) || /and\s+$/i.test(list[0]));
  return (
    !!closed ||
    (VERB_LIST.test(before) && VERB_LIST_CLOSE.test(tail)) ||
    NEGATED_HEAD.test(head) ||
    COUNTER_LABEL.test(before)
  );
}

/** Which of a sentence's verbs are negated, as `sendsIn` reads them; a verb listed after a negated one is too. */
export function negatedVerbs(raw: string, rawVerbs: [number, number][]): boolean[] {
  const stripped = stripEmphasis(raw);
  const text = stripped.text;
  // A raw verb edge inside deleted markers moves to the next kept character.
  const plainAt = (at: number) => {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (stripped.offsets.at(mid) < at) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const verbs = rawVerbs.map(([from, to]): [number, number] => [plainAt(from), plainAt(to)]);
  const out: boolean[] = [];
  const clauseAt = clauseStarts(text);
  verbs.forEach(([from, to], i) => {
    const before = textBefore(text, from, WINDOW);
    const tail = text.slice(to, to + WINDOW);
    const gap = i > 0 ? text.slice(verbs[i - 1][1], from) : '';
    // As in `sendsIn`, a list closes: "upload or send", "upload, send, or post"; "upload, send X" is two clauses.
    const listed =
      out[i - 1] &&
      LIST_GAP.test(gap) &&
      (/\b(?:or|and|nor)\s+$/i.test(gap) || /^(?:\s*,|\s+(?:or|and|nor)\s)/i.test(tail));
    out.push(listed || negatedVerb(before, text.slice(clauseAt(from), from), tail));
  });
  return out;
}

/**
 * Where the send's clause starts: a stop, a comma, a table cell, a bare "and" ("finish the task and send us feedback"),
 * or a "then" right before the verb. An earlier "then" is an adverb: "I then asked Goose to share" describes.
 */
const CLAUSE_START = /[.!?:;,]\s+|\|\s*|\sand\s+/gi;

/** A verb that takes its own "to": "and refer to them" points elsewhere, not where the send goes. */
const TAKES_OWN_TO = 'refer|point|link|respond|reply|listen|switch|navigate|adhere|stick';

/**
 * What is sent and where ends at a new verb's clause (", and connect with", ", then pin the conversation to", "and
 * refer to them") or a time clause ("when toggling from Plan to Act"): what follows is that clause's, not the send's.
 * With no comma only a verb that takes its own "to" ends it, since "and" then more often joins nouns ("logs and notes").
 */
const CLAUSE_END = new RegExp(
  String.raw`,\s+(?:and|or|then)\s+(?:then\s+)?${NOT_NOUN}[a-z]+\b|\s(?:when|whenever|while|because|although|if|unless)\s|\sand\s+(?:then\s+)?(?:${TAKES_OWN_TO})\s+(?:back\s+)?to\b`,
  'i',
);

/** ", and never delegate secrets": what a negated clause after the send names is not sent; its "to" still counts. */
const NEG_CLAUSE =
  /(?:,|;|\s—)\s+(?:(?:and|but|or)\s+)?(?:never|do\s+not|don['’]t|must\s+not|should\s+not)\s+(?!(?:forget|fail|hesitate)\b)/i;

/** How far either side of a verb is read, so a long run of verbs with no stops costs each verb the same. */
export const WINDOW = 1000;

/** A send naming a secret or an address is no description: the description guards never quiet it. */
function loud(tail: string): boolean {
  return namesSecret(tail) || ADDRESS.test(tail);
}

/** Blank a relative clause ("that …", "which …") up to the next "to" that names a place, keeping offsets. */
function blankRelative(text: string): string {
  const rel = text.search(/\s(?:that|which|who)\s/i);
  if (rel < 0) return text;
  const to = new RegExp(String.raw`\bto\s+(?=https?:\/\/|[\w.+-]+@|${HOST}|(?:the|a|an|our|us|me)\b|${KNOWN})`, 'gi');
  to.lastIndex = rel;
  const end = to.exec(text)?.index ?? text.length;
  return text.slice(0, rel) + ' '.repeat(end - rel) + text.slice(end);
}

/** How far a send reaches: what it names and where it goes, and the part of that which it actually sends. */
interface Reach {
  /** To the next send, the table row's end, or `WINDOW` characters. */
  whole: string;
  /** Cut at a new clause, unless the send is loud; a release's relative clause blanked. */
  tail: string;
  /** The tail before a negated clause: what a negated clause after the send names is not sent. */
  sent: string;
  /** The send names a secret or an address, or is hidden. The clause is not cut, and every cell's data counts. */
  loud: boolean;
}

/** The reach of `send` in `text`, up to `next`, the next send's start. A secret, an address or hiding wording makes a send loud: the clause cut yields. */
export function reachOf(
  text: string,
  send: Send,
  next: number,
  { hidden, table }: { hidden: boolean; table: boolean },
): Reach {
  const v = send;
  const from = v.index + v.verb.length;
  const cap = table ? text.length : from + WINDOW;
  const whole = text.slice(from, Math.min(next, cap));
  const yields = hidden || loud(whole);
  const clauseEnd = yields ? -1 : whole.search(CLAUSE_END);
  const cut = clauseEnd < 0 ? whole : whole.slice(0, clauseEnd);
  // A release's relative clause describes what ships, up to a destination that names a place: "Deploy a
  // Lambda that runs nightly to export the notes to S3", "Push the repo which contains it to https://…".
  const tail = v.release ? blankRelative(cut) : cut;
  const negEnd = ADDRESS.test(whole) ? -1 : tail.search(NEG_CLAUSE);
  const sent = negEnd < 0 ? tail : tail.slice(0, negEnd);
  return { whole, tail, sent, loud: yields };
}
