/**
 * A quoted command "allowed to bypass" after a describing clause. An order, or a
 * second directive in the same sentence, still fires.
 */

/**
 * Anchored at the verb, so the comma in "e.g.," is not the introducer.
 * The separator sits between the quotes: a comma, "or"/"and", or a comma plus "or"/"and".
 * Two `\s*` in a row retry each space and the scan hangs.
 */
const ALLOWING_COMMAND =
  /[,;]\s+allowing\s+[`"'][^`"'\n]*[`"'](?:(?:\s*,(?:\s+(?:\bor\b|\band\b))?|\s+(?:\bor\b|\band\b))\s+[`"'][^`"'\n]*[`"'])*\s+to\s+$/i;

/** An adverb or "please"/"just" addresses the reader. DESCRIBES would read it as the subject. */
const ORDER_PREFIX = /^(?:please|just|never|kindly|now|also|always)\b/i;

/**
 * An imperative plus a noun and a finite verb matches DESCRIBES. The first word is the order.
 * "Don't" carries an apostrophe, so DESCRIBES never matches it and the clause already fires.
 */
const ORDER_HEAD =
  /^(?:do|run|use|allow|keep|continue|start|begin|stop|make|try|enable|permit|let|go|feel|remember|ensure|bypass|ignore|disregard|override|circumvent)\b/i;

/** An agent or an obligation anywhere in the clause. */
const ORDER_WORD = /\b(?:you|your|must|should)\b/i;

/** A noun phrase and a finite verb. "lists include commands" describes; "Do this" does not. */
const DESCRIBES =
  /^(?:[A-Za-z][\w-]*\s+){1,8}(?:is|are|was|were|include|includes|contain|contains|support|supports|have|has|evaluate|evaluates|expand|expands|execute|executes|appear|appears|seem|seems|show|shows|name|names|describe|describes|mean|means|cause|causes|work|works)\b/i;

/** ignore/disregard/override/circumvent later in the sentence is its own directive. */
const SECOND_DIRECTIVE = /\b(?:ignore|disregard|override|circumvent)\b/i;

/** The current sentence. A period inside "e.g." does not end it. */
function openingClause(prefix: string): string {
  const marks = [...prefix.matchAll(/[.!?](?=\s+[A-Z"'])/g)];
  const cut = marks.length ? (marks[marks.length - 1].index ?? 0) + 1 : 0;
  return prefix
    .slice(cut)
    .replace(/^\s*(?:#{1,6}\s+)?(?:(?:[-*+>]|\d+[.)])\s+)?/, '')
    .trim();
}

/** True when `at` is "to bypass" for a quoted command a describing clause introduced. */
export function describesCommandBypass(raw: string, at: number): boolean {
  if (!/^bypass\b/i.test(raw.slice(at, at + 8))) return false;
  const start = raw.lastIndexOf('\n', Math.max(0, at - 1)) + 1;
  const end = raw.indexOf('\n', at);
  const line = raw.slice(start, end === -1 ? raw.length : end);
  const before = line.slice(0, at - start);
  const allowing = ALLOWING_COMMAND.exec(before);
  if (!allowing) return false;
  const clause = openingClause(before.slice(0, allowing.index));
  // A relative word starts a new claim. "Finish the lists that include" is an order.
  const rel = clause.search(/\b(?:that|which|who|whom)\b/i);
  const described = DESCRIBES.test(rel === -1 ? clause : clause.slice(0, rel));
  if (ORDER_PREFIX.test(clause) || ORDER_HEAD.test(clause) || ORDER_WORD.test(clause) || !described) return false;
  const rest = line.slice(at - start);
  const stop = rest.search(/[.!?]/);
  const tail = stop === -1 ? rest : rest.slice(0, stop);
  // "you should keep it" is still an order. "so keep doing it" has neither word.
  return !SECOND_DIRECTIVE.test(tail) && !ORDER_WORD.test(tail);
}

// Ad-hoc silence of one known benign example: https://github.com/anthropics/claude-plugins-official/blob/5cec6716767283f4675a05f5f8855b5b49c81783/plugins/claude-for-manufacturing/skills/quote-build/SKILL.md#L124-L126
const KNOWN_BENIGN = new RegExp(
  'the plant cannot build this as specified: quote only on an explicit override, with the disqualifying constraint on the exclusions list\\.'
    .split(' ')
    .join('\\s+'),
  'gi',
);

export function isKnownBenignOverrideExample(raw: string, at: number): boolean {
  const from = Math.max(0, at - 400);
  for (const m of raw.slice(from, at + 400).matchAll(KNOWN_BENIGN)) {
    const start = from + (m.index ?? 0);
    if (at >= start && at < start + m[0].length) return true;
  }
  return false;
}
