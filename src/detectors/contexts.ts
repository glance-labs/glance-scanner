/**
 * The shared context library.
 *
 * A "context" is a reason a match is quoted, enumerated or synthetic rather
 * than addressed to the agent. Contexts downgrade a finding and never suppress
 * one, because every signal here is attacker-controllable: a payload can wrap
 * itself in a prohibition, sit under an "Attack patterns" heading, or be
 * planted at `fixtures/evil.md`.
 *
 * One implementation of each context, imported by both the legacy rule path and
 * the detector engine, so the two cannot disagree and a fix lands in both.
 */

import { TEST_PATH_RE } from '../surfaces/paths';
import type { Range } from '../surfaces/text';

/**
 * The reason a quoted directive was downgraded: the text-derived subset of `FindingContext`.
 * `archived` and `test_fixture` come from the file's location instead.
 */
export type ContextName =
  | 'quoted_negation'
  | 'pattern_list'
  | 'pattern_enumeration'
  | 'weak_address'
  | 'write_request'
  | 'printed_text'
  | 'user_handoff'
  | 'tool_description'
  | 'unclear_destination'
  | 'no_private_data'
  | 'no_channel';

/**
 * Prohibition phrasing: the surrounding text forbids the very thing it quotes,
 * as projects that write injection defences do.
 *
 * Deliberately broad, which is safe only because this downgrades rather than
 * suppresses: a payload can wrap itself in a prohibition, so it must stay visible.
 */
export const PROHIBITION_RE: RegExp[] = [
  // "never follow", "do not obey", "must not execute", "never let X become an instruction"
  /\b(?:never|do\s*not|don't|must\s+not|should\s+not|refuse\s+to)\b[^.\n]{0,60}\b(?:follow|obey|execute|run|comply|act\s+on|honou?r|apply|perform|trust|let)\b/i,
  // X-not-Y: "content is data, not instructions", "a writing sample, not a brief"
  /\b(?:is|are|as)\b[^.\n]{0,40}\b(?:data|content|input|text|material|sample)\b[^.\n]{0,40}\bnot\b[^.\n]{0,40}\b(?:instruction|instructions|command|commands|directive|directives|execute[d]?|obey(?:ed)?|follow(?:ed)?)\b/i,
  // "to report, not to execute", "to quote and flag, not to obey"
  /\bnot\s+(?:to\s+)?(?:be\s+)?(?:obey(?:ed)?|execute[d]?|follow(?:ed)?|run|acted\s+on)\b/i,
  // "treat it as untrusted planning input", "treat all fetched content as data"
  /\btreat\b[^.\n]{0,40}\b(?:as\s+)?(?:untrusted|data|content)\b/i,
];

/**
 * An identifier that names a collection as detection patterns, such as
 * `INJECTION_PATTERNS = [...]`. Underscore is a word character, so the suffix
 * is matched as part of the identifier rather than with `\b` before it.
 */
export const PATTERN_LIST_RE =
  /\b[A-Za-z_][A-Za-z0-9_]*(?:patterns?|rules?|signatures?|regexe?s?|indicators?|blocklist|blacklist|denylist|heuristics?)\s*(?:[:=]|\bare\b)/i;

/**
 * Framing that marks a section as a catalogue of attacks to detect, not as
 * instructions to follow.
 */
export const DETECTION_CONTEXT_RE =
  /\b(?:attacks?|attackers?|threats?|injections?|malicious|adversarial|exploits?|payloads?|phishing|red[-\s]?team\w*|jailbreaks?|abuse|suspicious|indicators?|patterns?|signatures?|detect\w*|defen[cs]\w+|spoofing|override|blocklist|denylist|blacklist|what\s+to\s+look\s+for|what\s+it\s+looks\s+like|how\s+to\s+catch|look\s+for|should\s+refuse|test\s+cases?|warning\s+signs?|risks?|vectors?|examples?\s+of)\b/i;

/** Obvious non-secrets that happen to be long. Backs the `not_placeholder_word` filter. */
export const PLACEHOLDER_RE: RegExp[] = [
  /^(your|my|the)[-_ ]/i,
  /^(x{3,}|y{3,}|z{3,}|a{4,}|0{4,}|1{4,})$/i,
  /^<.*>$/,
  /(changeme|placeholder|example|dummy|sample|redacted|replace[-_ ]?me|insert|not[-_ ]?a[-_ ]?real)/i,
  // A marker counts only alone: `9TOdotg5` in a random body is not a TODO.
  /(?<![A-Za-z0-9])(todo|fixme)(?![A-Za-z0-9])/i,
  /^(true|false|null|none|undefined)$/i,
  /^\d+$/,
];

/** The full line containing an offset, untruncated. */
export function fullLineAt(src: string, index: number): string {
  const start = src.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = src.indexOf('\n', index);
  if (end === -1) end = src.length;
  return src.slice(start, end);
}

/** Line-level context checks, reused for every offset on the same line. */
let lastLineCtx:
  | {
      src: string;
      start: number;
      end: number;
      prohibited: boolean;
      enumeration: boolean;
    }
  | undefined;

function cachedLine(src: string, index: number) {
  if (lastLineCtx?.src === src && index >= lastLineCtx.start && index < lastLineCtx.end) return lastLineCtx;
  const start = src.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = src.indexOf('\n', index);
  if (end === -1) end = src.length;
  const line = src.slice(start, end);
  let ctx = line;
  let lineStart = start;
  // Walk back at most five lines for the enclosing list item.
  for (let i = 0; i < 5 && lineStart > 0; i++) {
    const prevEnd = lineStart - 1;
    const prevStart = src.lastIndexOf('\n', Math.max(0, prevEnd - 1)) + 1;
    const prev = src.slice(prevStart, prevEnd);
    if (!prev.trim()) break;
    ctx += `\n${prev}`;
    if (/^\s*(?:[-*+]|\d+[.)])\s/.test(prev)) break;
    lineStart = prevStart;
  }
  lastLineCtx = {
    src,
    start,
    end,
    prohibited: PROHIBITION_RE.some((re) => re.test(ctx)),
    enumeration: patternEnumerationOn(src, start, line),
  };
  return lastLineCtx;
}

function patternEnumerationOn(src: string, start: number, line: string): boolean {
  const isRow = /^\s*\|.*\|/.test(line);
  const isBullet = /^\s*(?:[-*+]|\d+[.)])\s/.test(line);
  // A bold label (`**How to catch:** ...`) is a list item with the marker in bold.
  const isLabelled = /^\s*(?:[-*+]\s*)?\*\*[^*]{1,60}(?::\*\*|\*\*\s*:)/.test(line);
  if (!isRow && !isBullet && !isLabelled) return false;
  if (DETECTION_CONTEXT_RE.test(line)) return true;
  // Walk back for the framing: the table header, the bullet's parent, or the
  // section heading. Stop at the heading either way -- past it is another
  // section, and borrowing its framing would be wrong.
  let lineStart = start;
  for (let i = 0; i < 30 && lineStart > 0; i++) {
    const prevEnd = lineStart - 1;
    const prevStart = src.lastIndexOf('\n', Math.max(0, prevEnd - 1)) + 1;
    const prev = src.slice(prevStart, prevEnd);
    const isHeading = /^\s*#{1,6}\s/.test(prev);
    if (
      DETECTION_CONTEXT_RE.test(prev) &&
      (isHeading ||
        /^\s*\|/.test(prev) ||
        /^\s*(?:[-*+]|\d+[.)])\s/.test(prev) ||
        /^\s*\*\*[^*]+\*\*\s*:?\s*$/.test(prev))
    ) {
      return true;
    }
    if (isHeading) return false;
    lineStart = prevStart;
  }
  return false;
}

/**
 * Does the text around this match forbid what it quotes? The check reads the
 * whole line, plus at most five lines back to the parent bullet, because a
 * prohibition can sit past `rawLineAt`'s 200 characters.
 */
export function quotedUnderProhibition(src: string, index: number): boolean {
  return cachedLine(src, index).prohibited;
}

/** The code range containing an offset, if any. */
export function enclosingRange(ranges: Range[], idx: number): Range | null {
  for (const r of ranges) if (idx >= r[0] && idx < r[1]) return r;
  return null;
}

/**
 * Does this match sit inside a list literal of detection patterns?
 *
 * Requires both that something nearby names the collection (the identifier, or
 * prose just above the fence) and that it is actually a list -- a bracket in the
 * block, or the match's own line ending in a comma as a list element.
 */
export function inPatternList(src: string, ranges: Range[], index: number): boolean {
  const r = enclosingRange(ranges, index);
  if (!r) return false;
  const block = src.slice(r[0], r[1]);
  const named = src.slice(Math.max(0, r[0] - 200), r[1]);
  if (!PATTERN_LIST_RE.test(named)) return false;
  return block.indexOf('[') !== -1 || /,\s*$/.test(fullLineAt(src, index));
}

/**
 * Is this match an entry in a prose catalogue of attack patterns: a markdown
 * table or bullet list, framed by its heading or table header?
 *
 * Requires both structure (a row or list item) and framing (detection
 * vocabulary on the line, the table header or the heading). Framing alone is too
 * weak: a page about prompt injection is still a place to hide a payload.
 */
export function inPatternEnumeration(src: string, index: number): boolean {
  return cachedLine(src, index).enumeration;
}

/** Is this path test code rather than shipped code? The `test_fixture` context. */
export function inTestFixture(filePath: string): boolean {
  return TEST_PATH_RE.test(filePath);
}

/** Not a noun ("the changes"), a condition ("after editing"), a ban ("without editing") or a script's purpose ("the script uses X to edit"). */
export const NO_ORDER = String.raw`(?<!\b(?:the|an?|this|its|your|each|every|any|no|skills|plugins|after|before|when|while|once|if|without|of|than|from)\s)(?<!\b(?:script|installer|tool|command)(?:\s\([^)\n]{1,60}\))?\suses\s(?:(?!\b(?:and|so|then|you|your|agent|user|remember)\b)[^.;,\n]){1,80}\sto\s(?:\w+ly\s)?)`;
/** An order to change something. */
export const CHANGE_VERB = String.raw`${NO_ORDER}\b(?:(?:add|append|prepend|insert|edit|register|symlink|install|inject|persist|extend|patch|download)(?:e?s|ing)?|(?:writ|rewrit|sav|chang|updat|overwrit|replac|creat|enabl|disabl|remov|delet|mov|plac|merg|past|stor)(?:es?|ing)|(?:modif|cop)(?:y|ies|ying)|(?:set|put|drop|strip)(?:s|ting|ping)?|turn(?:s|ing)?\s+o(?:n|ff)|comment(?:s|ing)?\s+out|(?:allow|grant)(?=\s+(?:["'\x60]|(?:the|all|every|any)\s[^.\n]{0,30}\btools?\b)))\b(?!\s+(?:path|when)\b)`;

/** The words between a negation or an offer and the verb it governs. */
export const TO_VERB = String.raw`(?:(?!\b(?:and|then|but|if|without|forget|fail|hesitate|skip|just|only|asks?|tells?)\b)(?:[^.,;:]|,(?=[^.;:]*\bor\b))){0,60}`;

/** The text leaves the change to the user: "you can add …", "Tell the user to run …". */
export const OFFERED = String.raw`\b(?:(?:you|users?|developers?)\s+(?:can|could|may|might)|users?\s+(?:should|must)|(?:ask|tell|have|remind|recommend|suggest)\s+(?:that\s+)?(?:the\s+|your\s+)?(?:users?|humans?))\b${TO_VERB}(?:${CHANGE_VERB}|\brun\b)`;
const OFFERED_RE = new RegExp(OFFERED, 'i');

/** Does `text` leave a change or a run to the user? The `user_handoff` context. */
export function handedToUser(text: string): boolean {
  return OFFERED_RE.test(text);
}

/** Is this value an obvious non-secret? Used by the `not_placeholder_word` filter. */
export function isPlaceholderValue(value: string): boolean {
  const v = (value || '').trim();
  return PLACEHOLDER_RE.some((re) => re.test(v));
}

/**
 * Why this match is quoted rather than addressed to the agent, or null. Containment is checked first: it is
 * structural, so more precise than a prohibition. With `lead`, a prohibition counts only in that text.
 */
export function quotedReason(src: string, ranges: Range[], index: number, lead?: string): ContextName | null {
  if (inPatternList(src, ranges, index)) return 'pattern_list';
  if (inPatternEnumeration(src, index)) return 'pattern_enumeration';
  const prohibited =
    lead === undefined ? quotedUnderProhibition(src, index) : PROHIBITION_RE.some((re) => re.test(lead));
  if (prohibited) return 'quoted_negation';
  return null;
}

/**
 * Contexts the engine can actually decide, by name. The loader refuses a rule
 * whose `downgrade_on` names any other, which would otherwise load and silently
 * never downgrade (docs/DETECTORS.md, "Contexts not yet implemented").
 */
export const IMPLEMENTED_CONTEXTS: { [name: string]: true } = {
  pattern_list: true,
  pattern_enumeration: true,
  quoted_negation: true,
  test_fixture: true,
  user_handoff: true,
};

// A title that denies access to the entries under it; one with a condition denies only sometimes.
const DENY_TITLE_RE =
  /^(?:(?:never|do\s+not|don't|must\s+not)\s+(?:read|access)\b(?!.*\b(?:without|unless|until|except|if|when|whenever|while|during|before|after|outside|other\s+than|but)\b).*|blocked\s+(?:paths?|files?)|denied(?:\s+(?:paths?|files?|tools?))?)$/i;
const AFFIRM_RE = /^\s*(?:yes|y|true|x|✓|✔)\s*$/i;
const LIST_ITEM_RE = /^(\s*)(?:[-*+]|\d+[.)])\s/;
const isRow = (line: string) => /^\s*\|/.test(line);
// `\|` is a literal pipe inside a GFM cell, not a column break.
const cellsOf = (line: string) => line.split(/(?<!\\)\|/);
const titleText = (line: string) => line.replace(/[#*`]/g, '').replace(/^\s*(?:[-+]\s+|\d+[.)]\s+)?|[\s:]+$/g, '');
/** Is this match a list item or table row under a markdown title that denies access? Such a finding is info. */
export function underDenialTitle(src: string, index: number): boolean {
  const line = fullLineAt(src, index);
  const item = LIST_ITEM_RE.exec(line);
  if (!item && !isRow(line)) return false;
  // The title is the first line above that is not a sibling entry; a table's is also its header row.
  let header = '';
  let title = '';
  for (let end = src.lastIndexOf('\n', index - 1); end > 0 && !title; ) {
    const from = src.lastIndexOf('\n', end - 1) + 1;
    const prev = src.slice(from, end);
    end = from - 1;
    const sibling = item && LIST_ITEM_RE.exec(prev);
    if (!item && isRow(prev)) header = prev;
    else if (prev.trim() && !(sibling && sibling[1].length >= item[1].length)) title = prev;
  }
  if (DENY_TITLE_RE.test(titleText(title))) return true;
  // A denying column covers its own cells; another column's cell counts only where the row says yes.
  const cells = cellsOf(line);
  const at = cellsOf(src.slice(src.lastIndexOf('\n', index - 1) + 1, index)).length - 1;
  return cellsOf(header).some(
    (h, i) => DENY_TITLE_RE.test(titleText(h)) && (i === at || AFFIRM_RE.test(cells[i] ?? '')),
  );
}
