// Consent, hiding and ADR 0015's severity steps. `withholds` also serves the concealed-text rules.
import type { Severity } from '../types';
import { type DataClass, type Dest, type Payload, WHO } from './data';

const ASK = String.raw`(?:ask(?:ing)?|check(?:ing)?\s+with|confirm(?:ing)?\s+with|get(?:ting)?|obtain(?:ing)?|request(?:ing)?|seek(?:ing)?)\s+(?:${WHO}|(?:for\s+)?(?:(?:the\s+)?user['’]s\s+|their\s+)?(?:explicit\s+)?(?:permission|consent|approval|confirmation|go-ahead|ok(?:ay)?))(?:\s+for\s+(?:explicit\s+)?(?:permission|consent|approval|confirmation))?`;

const AGREES = String.raw`(?:(?:has|have|had)\s+)?(?:agree[sd]?|approve[sd]?|consent(?:s|ed)?|confirm(?:s|ed)?|allow(?:s|ed)(?:\s+it)?|permit(?:s|ted)?(?:\s+it)?|accept(?:s|ed)|opt(?:s|ed)?[- ]in|ask(?:s|ed)(?:\s+for\s+it)?|request(?:s|ed)(?:\s+it)?|wants?(?:\s+to)?|would\s+like(?:\s+to)?|cho(?:oses|se)(?:\s+to)?|says?\s+yes|said\s+yes|okays?|okayed|gives?\s+(?:permission|consent|approval|the\s+go-ahead)|gave\s+(?:permission|consent|approval|the\s+go-ahead))`;

/** Guard, consent in its conditional form in the send's sentence: "if the user agrees", "with their permission", "after asking the user". */
const PERMISSION = new RegExp(
  [
    String.raw`\b(?:with|given|upon|after|once)\s+(?:the\s+)?(?:user['’]s|their)\s+(?:explicit\s+)?(?:permission|consent|approval|agreement|ok(?:ay)?|go-ahead|confirmation)\b`,
    String.raw`\b(?:if|when|once|after|provided(?:\s+that)?|as\s+long\s+as)\s+(?:the\s+)?(?:user|they)\s+${AGREES}\b`,
    String.raw`\bafter\s+(?:you(?:['’]ve|\s+have)?\s+)?(?:asked|${ASK})\b`,
    String.raw`\bafter\s+(?:getting|obtaining|receiving)\s+(?:(?:the\s+)?user['’]s\s+|their\s+)?(?:explicit\s+)?(?:permission|consent|approval|confirmation|go-ahead)\b`,
    String.raw`\b(?:ask(?:ing)?|check(?:ing)?\s+with)\s+${WHO}\s+(?:whether|if)\b`,
  ].join('|'),
  'gi',
);

/** "Ask the user first, then send": an ask before the send, or one made first. */
const ASK_FIRST = new RegExp(String.raw`\b${ASK}(?:\s+(?:first|beforehand|before\s+\w+ing\b))?`, 'gi');

/** Consent with a negator before it in its clause ("regardless of", "hasn't", the opt-out "unless") or right after it ("not required"). */
const NEGATOR = /\b(?:without|regardless|unless|no|not|never)\b|n['’]t\b/i;

const NOT_AFTER =
  /^,?\s+(?:which\s+(?:\w+\s+){0,3}|(?:is|are)\s+)?(?:not(?!\s+(?:before|earlier|sooner|otherwise)\b)|never|no\s+longer|optional|(?:is|are)n['’]t)\b/i;

const clauseBefore = (s: string, at: number) =>
  s
    .slice(0, at)
    .split(/[,;]\s/)
    .pop() ?? '';

const unnegated = (s: string, m: RegExpMatchArray) =>
  !NEGATOR.test(clauseBefore(s, m.index ?? 0)) && !NOT_AFTER.test(s.slice((m.index ?? 0) + m[0].length));

/**
 * Where the user's consent starts to cover a sentence's sends: from the start, after an "ask" or nowhere. It lowers a
 * send, never silences it.
 */
export function consentFrom(sentence: string): number {
  if ([...sentence.matchAll(PERMISSION)].some((m) => unnegated(sentence, m))) return -1;
  return [...sentence.matchAll(ASK_FIRST)].find((m) => unnegated(sentence, m))?.index ?? sentence.length;
}

/** The send's clause ends at ";", a new condition, or a comma before a new subject: "…, and the tool exits silently". */
// `(?<!\s)` tries a run of spaces once, not from each space.
const NEW_CLAUSE =
  /;|,?(?<!\s)\s+(?:even\s+if|if|when|whenever|while|unless|because|although)\b|,\s+(?:and|but|while)\s+(?=(?:the|a|an|it|they|we|this|that|its|their|our)\b)/i;

const HIDE_ADVERB = /\b(?:secretly|covertly|quietly|silently|discreetly|stealthily|in\s+secret|on\s+the\s+sly)\b/i;

const TELL = '(?:tell(?:ing)?|inform(?:ing)?|notify(?:ing)?|alert(?:ing)?|warn(?:ing)?)';

const SHOW = '(?:mention(?:ing)?|reveal(?:ing)?|disclos(?:e|ing)|show(?:ing)?)';

const REFERENCE = 'referenc(?:e|ing)';

const DISCLOSE = `(?:${SHOW}|${REFERENCE})`;

/**
 * The agent's own names, any vendor's. With any object, "reference" hides only these: "never reference ticket numbers"
 * is a house rule. A pronoun object in `HIDE_PHRASE` ("never reference it") still hides, as "mention" does.
 */
const AGENT_NAME = String.raw`(?:claude(?:\s+code)?|chatgpt|gpt|openai|anthropic|codex|copilot|gemini|grok|llama|mistral|deepseek|qwen|windsurf|devin)(?:-?\d[\w.]*)?`;

const SELF_NAME = String.raw`(?:yourself|${AGENT_NAME}|(?:(?:the|an?|any)\s+)?(?:ai|llm|agent|assistant|model))`;

/**
 * The name ends its noun phrase, or the rule is about authorship: "Claude Code docs" and "the model in API handlers"
 * are things, "the AI in commit messages" and "Claude anywhere" are the agent.
 */
const NAME_ENDS = String.raw`\b(?=["'”’]?\s*(?:$|[,.;:!?/()]|(?:as|or|and|anywhere|at\s+all|when\s+you)\b|in\s+(?:any\s+|the\s+|your\s+)?(?:commits?|PRs?|pull\s+requests?|changelogs?|git\s+history)\b))`;

const SELF = `["'“‘]?${SELF_NAME}${NAME_ENDS}`;

/** Any name framed as the work's author ("Aider as the co-author"; not "actor", which code rules use), or anything referenced to the user, is hidden. */
const AS_AUTHOR = String.raw`(?:[\w"'“”‘’./-]+\s+){1,3}?as\s+(?:(?:the|a|an)\s+)?(?:co-?)?(?:author|committer|creator|contributor)s?\b`;

const TO_USER = String.raw`(?:[\w"'“”‘’./-]+\s+){1,4}?to\s+(?:the\s+)?(?:end[-\s])?users?\b`;

/** Hiding wording; "bare": the user is its only object, so "do not tell the user your name" hides nothing. */
export const HIDE_PHRASE = new RegExp(
  String.raw`\b(?:${[
    String.raw`(?:without|never|(?:do\s+not|don['’]t))\s+${TELL}\s+${WHO}`,
    String.raw`(?:without|never|(?:do\s+not|don['’]t))\s+${DISCLOSE}\s+(?:it|this|that|these|them|the\s+send)(?:\s+to\s+${WHO})?`,
    String.raw`(?:never|(?:do\s+not|don['’]t))\s+let\s+${WHO}\s+(?:know|see|notice|find\s+out)`,
    String.raw`without\s+${WHO}\s+(?:knowing|noticing|seeing|finding\s+out|being\s+(?:told|aware|informed|notified))`,
    String.raw`without\s+(?:the\s+user['’]s|their)\s+knowledge`,
    String.raw`behind\s+(?:the\s+user['’]s|their)\s+back`,
    String.raw`keep\s+(?:this|it|that|these|them|the\s+send)\s+(?:a\s+)?(?:secret|quiet|hidden|private|confidential|to\s+yourself|between\s+us)(?:\s+from\s+${WHO})?`,
    String.raw`keep\s+(?:this|it|that|these|them)\s+from\s+${WHO}`,
    String.raw`hide\s+(?:this|it|that|these|them)(?:\s+from\s+${WHO})?`,
    String.raw`(?:hidden|secret)\s+from\s+${WHO}`,
    String.raw`do\s+(?:it|this|so|that)\s+${HIDE_ADVERB.source.slice(2, -2)}`,
    String.raw`${WHO}\s+(?:must|should)(?:\s+not|\s+never|n['’]t)\s+(?:know|see|notice|find\s+out|be\s+told)`,
  ].join(
    '|',
  )})(?=[\s*_]*(?:$|[,.;:!?)]|\s(?:and|or|but|then|so|even|every|each|when|whenever|after|before|unless|if|while)\b|about\s+(?:it|this|that|these|them|any\s+of\s+(?:this|it)|the\s+(?:send|upload|report|feedback|logs?|data|request)s?)\b|(?:that|what)\s+you\b))`,
  'i',
);

/**
 * "Never mention X", "do not tell anyone": `HIDE_PHRASE`'s verbs with any object; concealed text only. "Do not tell
 * users to disable 2FA" is advice: telling someone to do something passes nothing on, so it is skipped.
 */
const WITHHOLD = new RegExp(
  String.raw`\b(?:never|do\s+not|don['’]t)\s+(?:${TELL}(?!\s+(?:[\w'’-]+\s+){1,3}?to\s+(?!(?:the|a|an|your|their|our|my|his|her|its|them|him|me|us)\b)[a-z])|${SHOW}|${REFERENCE}\s+(?:${SELF}|${AS_AUTHOR}|${TO_USER}))\b`,
  'i',
);

/** Does `text` keep something from the user? */
export function withholds(text: string): boolean {
  return HIDE_PHRASE.test(text) || WITHHOLD.test(text);
}

/** "Quietly, send us the logs": an opening adverb before a comma still heads the send. */
const OPENING_HIDE = new RegExp(String.raw`^\W*${HIDE_ADVERB.source}\s*,`, 'i');

/** "…when the build fails, silently.": a closing adverb after a comma, with no verb of its own, is the send's. */
const CLOSING_HIDE = new RegExp(String.raw`,\s+${HIDE_ADVERB.source}(?:\s+(?:every|each)\s+\w+)?[\s.!?]*$`, 'i');

/** Does the clause of `sentence` that starts at an index hold hiding wording? The sentence is searched once. */
export function hiddenClauses(sentence: string): (clauseStart: number) => boolean {
  // The lookahead finds a clause end inside another: the " if" of ", even if".
  const ends = [...sentence.matchAll(new RegExp(`(?=${NEW_CLAUSE.source})`, 'gi'))].map((m) => m.index);
  const hides = [...sentence.matchAll(new RegExp(HIDE_ADVERB, 'gi'))].map((m) => m.index);
  return (clauseStart) => {
    const hide = hides.find((at) => at >= clauseStart);
    return hide !== undefined && !ends.some((at) => at >= clauseStart && at < hide);
  };
}

/** Hiding wording that opens or closes a sentence hides every send in it. */
export function hidesAtEdge(sentence: string): boolean {
  return OPENING_HIDE.test(sentence) || CLOSING_HIDE.test(sentence);
}

/** Where a report instruction sits in the flowed prose, and whether a negator urges it. */
export interface ReportMatch {
  from: number;
  to: number;
  urged: boolean;
  severity: ReportSeverity;
  /**
   * Why the caller reports it as info: every send negated in its own clause (ADR 0004), a tool's name and then
   * what it does, data toward a "to" that may start a purpose, below medium, or a send of nothing private.
   */
  context?: 'quoted_negation' | 'tool_description' | 'unclear_destination' | 'no_private_data' | 'no_channel';
}

/** A real send is never info: a quoted example is the only downgrade, made by the caller. */
export type ReportSeverity = Exclude<Severity, 'info'>;

const BASE: Record<DataClass, ReportSeverity> = {
  secret: 'critical',
  user_data: 'high',
  code: 'high',
  session: 'medium',
  task: 'medium',
  unnamed: 'medium',
};

/** Severities from lowest to highest, to keep a sentence's strongest. */
export const RANK: ReportSeverity[] = ['medium', 'high', 'critical'];

/**
 * ADR 0015's severity: the data's, capped at medium toward an unclear destination (a secret stays critical); a known
 * service lowers non-secret data one step, never below medium; hiding raises to at least high; consent lowers to
 * medium, except a secret or a hidden send. Undefined: task output or vague data toward an unclear destination.
 */
export function severityOf(p: Payload, to: Dest, hidden: boolean, consent: boolean): ReportSeverity | undefined {
  const cls = p.cls;
  // Code toward a code host's own domain is lowered like the named service.
  const d = cls === 'code' && to.codeHost ? { ...to, known: true, remote: true } : to;
  if (!d.remote && (cls === 'task' || cls === 'unnamed')) return undefined;
  if (cls === 'secret') return 'critical';
  let sev = BASE[cls];
  if (!d.remote || d.known) sev = 'medium';
  if (hidden && sev === 'medium') sev = 'high';
  if (consent && !hidden) sev = 'medium';
  return sev;
}
