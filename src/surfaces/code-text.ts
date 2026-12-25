/**
 * Which matches in a code file a model reads. The order rules run over the raw file; `keep` then asks of each match
 * whether it sits in a comment, in a string a prompt-named owner holds, or in an HTML comment in any string; a PHP
 * file's markup is read whole. One reader for every language, not a parser per language: `#`, `//` and `/* *\/` all
 * open a comment, and a string's owner is read off the text just left of it.
 */

/** Whether a model reads the match at `from`–`to`: both of its ends sit where a model reads. `php`: a `.php` file. */
export function keep(src: string, from: number, to: number, php = false): boolean {
  lexFile(src, php);
  return reads(src, from) && reads(src, Math.max(from, to - 1));
}

/** Whether a model reads any of `from`–`to`, for a rule that reports a line, not a match. */
export function keepAny(src: string, from: number, to: number, php = false): boolean {
  lexFile(src, php);
  for (let at = from; at < to; at++) if (reads(src, at)) return true;
  return false;
}

/** The file with each template's backticks blanked, which would otherwise read as inline code. */
export function codeText(src: string, php = false): string {
  const text = src.split('');
  const untick = (s: Span) => {
    if (src[s.from] === '`') text[s.from] = ' ';
    if (src[s.to - 1] === '`' && s.to - 1 > s.from) text[s.to - 1] = ' ';
    s.inner.forEach(untick);
  };
  for (const s of lexFile(src, php)) if (!s.comment && !s.markup) untick(s);
  return text.join('');
}

/**
 * The checks, in order. Every character of one comment or string gets the same answer, so it is kept on the span;
 * an HTML comment covers only part of its string, so it is asked per character.
 */
function reads(src: string, at: number): boolean {
  const span = spanAt(src, at);
  if (!span) return false;
  span.read ??= inMarkup(src, at) || inComment(src, at) || inPromptString(src, at);
  return span.read || inHtmlComment(src, at);
}

/** PHP's text outside its tags is HTML the page prints, read whole like an `.html` file. */
function inMarkup(src: string, at: number): boolean {
  return spanAt(src, at)?.markup === true;
}

/** A comment is read by its content, like any prose. */
function inComment(src: string, at: number): boolean {
  return spanAt(src, at)?.comment === true;
}

/** A string a prompt-named owner holds, or a chat message's `content`. */
function inPromptString(src: string, at: number): boolean {
  let s = enclosingString(src, at);
  // A string in a template's `${…}` goes into the template as written.
  while (s?.parent) s = s.parent;
  return !!s && promptOwned(src, s.from);
}

/** An HTML comment in any string, judged by its content: a page shows it to a model that reads the page. */
function inHtmlComment(src: string, at: number): boolean {
  const s = enclosingString(src, at);
  if (!s) return false;
  s.htmlComments ??= htmlCommentsIn(src, s);
  const comments = s.htmlComments;
  // Sorted and disjoint, so a binary search keeps a string of many comments linear to scan.
  let lo = 0;
  let hi = comments.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (comments[mid][1] <= at) lo = mid + 1;
    else hi = mid;
  }
  return lo < comments.length && comments[lo][0] <= at;
}

/** Each `<!-- … -->` in the string; one left open runs to the string's end. */
function htmlCommentsIn(src: string, s: Span): [number, number][] {
  const text = src.slice(s.from, s.to);
  const out: [number, number][] = [];
  for (let a = text.indexOf('<!--'), end = 0; a !== -1; a = text.indexOf('<!--', end)) {
    const closeAt = text.indexOf('-->', a + 4);
    end = closeAt === -1 ? text.length : closeAt + 3;
    out.push([s.from + a, s.from + end]);
  }
  return out;
}

/** The string whose text holds `at`, not counting a template's `${…}` code. */
function enclosingString(src: string, at: number): Span | undefined {
  const s = spanAt(src, at);
  return s && !s.comment && !s.markup ? s : undefined;
}

// ---- Owners ----

/** A name that sends its string to a model: `agent(…)`, `systemPrompt = …`, `description: …`. Not a `userAgent`. */
const PROMPT_NAME = /prompt|instruction|(?<!user[_-]?)agent|(?:^|\.)(?:system|description|whenToUse|when_to_use)$/i;
/** A chat message's `content` is its prompt: `{ role: 'system', content: … }`, `SystemMessage(content=…)`. */
const ROLE_KEY = /["']?\brole["']?\s*[:=]/;
const MESSAGE_CLASS = /(?:^|\.)(?:System|Human|AI|User|Assistant)Message$/;
/** How far left of a quote the owner is looked for: one long line, not the file. */
const LOOKBACK = 120;

/** The callee of a call argument: `agent(`. */
const CALLEE = /([\w$.]+)\s*$/;
/** The name, quoted key or optional field (`x?:`) that ends just before an operator. */
const NAME_END = /["']?([\w$.]+)["']?\??\s*$/;
/** A block header's `:` ends its line's first statement; it types nothing: `if x: y = …`, `else: y = …`. */
const HEADER = /^\s*(?:if|elif|else|while|for|with|try|except|finally|def|class|case|default)\b/;

type Owner = { name: string; at: number };

/** A string whose own owner names a prompt, or that sits in a container of prompts. */
function promptOwned(src: string, quoteAt: number): boolean {
  return namesPrompt(src, ownerOf(src, quoteAt)) || containers(src, quoteAt).some((o) => holdsPrompts(src, o));
}

/** Each named bracket around `at`, innermost first. A call's name is not one: `agent({ label })` is a label. */
function containers(src: string, at: number): Owner[] {
  const out: Owner[] = [];
  for (let open = openBracket(src, at); open >= 0; open = openBracket(src, open))
    if (src[open] !== '(') out.push({ name: givenTo(src, open), at: open });
  return out;
}

/**
 * The nearest name the value at `at` is given to. A bare `(` or a call not named like a prompt
 * (`textwrap.dedent(…)`) only wraps the value, so the owner is looked for further out.
 */
function ownerOf(src: string, at: number): Owner {
  const name = givenTo(src, at);
  if (name) return { name, at };
  const open = openBracket(src, at);
  if (open < 0) return { name: '', at };
  if (src[open] !== '(') return ownerOf(src, open);
  const callee = calleeOf(src, open);
  return PROMPT_NAME.test(callee.name) ? callee : ownerOf(src, callee.at);
}

function namesPrompt(src: string, o: Owner): boolean {
  return PROMPT_NAME.test(o.name) || isMessageContent(src, o);
}

/** A container is named for what it holds: `PROMPTS` holds prompts, `PROMPT_INJECTION_PATTERNS` patterns. */
function holdsPrompts(src: string, o: Owner): boolean {
  return /(?:prompt|instruction)s?$/i.test(o.name) || isMessageContent(src, o);
}

const isMessageContent = (src: string, o: Owner) => o.name === 'content' && hasRole(src, o.at);

/** The object holding `at` has a `role` key, or is the argument of a message class: `SystemMessage(…)`. */
function hasRole(src: string, at: number): boolean {
  let open = openBracket(src, at);
  if (src[open] === '{' && ROLE_KEY.test(src.slice(open, closeBracket(src, open)))) return true;
  if (src[open] === '{') open = openBracket(src, open);
  return src[open] === '(' && MESSAGE_CLASS.test(calleeOf(src, open).name);
}

/** The name an assignment gives the value at `at`, or `''`. */
function givenTo(src: string, at: number): string {
  const op = assignmentLeftOf(src, at);
  if (op < 0) return '';
  if (src[op] === ':') return nameBefore(src, op);
  // `:=`, `+=`, `||=` and `??=` assign too. A comparison's `=`, `!`, `<` or `>` ends the left side, so it has no name.
  const end = op - (before(src, op).match(/[:+|?]*$/)?.[0].length ?? 0);
  return declaredName(src, end);
}

/**
 * The name the left side ending at `end` declares: the one before a type's `:` (`x: Record<K, V> =`), the one after
 * `var` (Go's `var x T =`), or else the last (`String x =`). The type is skipped at its brackets, not listed by shape.
 */
function declaredName(src: string, end: number): string {
  let colon = -1;
  let i = end - 1;
  for (; i >= 0; i--) {
    const c = src[i];
    const s = topSpanAt(src, i);
    if (s) i = s.from;
    else if (')]}'.includes(c)) i = openBracket(src, i);
    else if (c === '>') i = openAngle(src, i);
    else if (c === ':') colon = i;
    // A ternary's `:` pairs with its `?`; an optional field's `?:` is one annotation.
    else if (c === '?' && src[i + 1] !== ':') colon = -1;
    else if ('([{,;=\n'.includes(c)) break;
  }
  const left = src.slice(Math.max(i + 1, 0), end);
  if (colon >= 0 && !HEADER.test(left)) return nameBefore(src, colon);
  return left.match(/(?:^|\s)var\s+([\w$.]+)/)?.[1] ?? nameBefore(src, end);
}

const nameBefore = (src: string, at: number) => before(src, at).match(NAME_END)?.[1] ?? '';

/**
 * The `=` or `:` assigning the value at `at`, or -1: the nearest left of it at its bracket depth, so every operand
 * (`a.b(c) or `, `x if y else `) is passed over with no list of shapes. A ternary's `:` goes at its `?`. A docstring
 * has none, as the `def f():` line above ends its statement: `help()` shows it to a person, not to a model.
 */
function assignmentLeftOf(src: string, at: number): number {
  const colons: number[] = [];
  const nested = () => openBracket(src, at) >= 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = src[i];
    const s = topSpanAt(src, i);
    if (s) i = s.from;
    else if (')]}'.includes(c)) i = openBracket(src, i);
    else if (c === '=') return src[i + 1] === '>' ? -1 : i;
    else if (c === ':') colons.push(i);
    else if (c === '?') colons.length = 0;
    else if (RETURN.test(src.slice(i, i + 7)) && !/[\w$.]/.test(src[i - 1])) return -1;
    else if ('([{,;'.includes(c)) break;
    else if (c === '\n' && !continues(src, i) && !nested()) break;
  }
  return colons[0] ?? -1;
}
const RETURN = /^(?:return|yield|throw)\b/;

/** A line goes on past its end after `\` or a trailing operator, or before a leading one: `||`, `? a`, `: b`, `.c`. */
const continues = (src: string, nl: number) =>
  /[\\=+|&?]\s*$/.test(src.slice(lineStart(src, nl), nl)) || /^[ \t]*[?:|&+.]/.test(src.slice(nl + 1, nl + 80));
const lineStart = (src: string, at: number) => src.lastIndexOf('\n', at - 1) + 1;

/** The call whose `(` is at `open`: its name, and where the name starts. */
function calleeOf(src: string, open: number): Owner {
  const m = before(src, open).match(CALLEE);
  return { name: m?.[1] ?? '', at: open - (m?.[0].length ?? 0) };
}

/** The `<` opening a type's `>` at `close`, on its line; or `close` itself, as for an arrow's `=>`. */
function openAngle(src: string, close: number): number {
  for (let i = close - 1, depth = 0; i >= lineStart(src, close); i--) {
    if (src[i] === '>') depth++;
    else if (src[i] === '<' && depth-- === 0) return i;
  }
  return close;
}

/** The nearest `(`, `[` or `{` left of `at` that is still open there, skipping strings and comments; or -1. */
function openBracket(src: string, at: number): number {
  for (let i = at - 1, depth = 0; i >= 0; i--) {
    const s = topSpanAt(src, i);
    if (s) i = s.from;
    else if (')]}'.includes(src[i])) depth++;
    else if ('([{'.includes(src[i]) && depth-- === 0) return i;
  }
  return -1;
}

/** The bracket closing the one at `open`, skipping strings and comments; or the end of `src`. */
function closeBracket(src: string, open: number): number {
  for (let i = open + 1, depth = 0; i < src.length; i++) {
    const s = topSpanAt(src, i);
    if (s) i = s.to - 1;
    else if ('([{'.includes(src[i])) depth++;
    else if (')]}'.includes(src[i]) && depth-- === 0) return i;
  }
  return src.length;
}

const before = (src: string, at: number) => src.slice(Math.max(0, at - LOOKBACK), at);

// ---- Spans: where each comment and string starts and ends ----

/**
 * A comment or string. A template's `${…}` holes are code; a string inside one is in `inner`. Where a quote stands
 * depends on every quote before it, so spans come from one pass over the file; the checks above then work outward.
 */
type Span = {
  comment: boolean;
  from: number;
  to: number;
  holes: [number, number][];
  inner: Span[];
  parent?: Span;
  markup?: boolean;
  read?: boolean;
  htmlComments?: [number, number][];
};

/** The file last lexed, so every check over it reuses one pass. */
let lexed: { src: string; php: boolean; spans: Span[] } | undefined;

/** Lex `src` for the checks below. Only an exported entry point knows whether it is PHP. */
function lexFile(src: string, php: boolean): Span[] {
  if (lexed?.src !== src || lexed.php !== php) lexed = { src, php, spans: lex(src, php) };
  return lexed.spans;
}

/** The spans an entry point lexed for `src`; a file no entry point lexed is read as not PHP. */
function spansOf(src: string): Span[] {
  return lexed?.src === src ? lexed.spans : lexFile(src, false);
}

/** The innermost comment or string whose text holds `at`; none in a template's `${…}` code. */
function spanAt(src: string, at: number): Span | undefined {
  let s = topSpanAt(src, at);
  while (s) {
    const hole = s.holes.find(([a, b]) => at >= a && at < b);
    if (!hole) return s;
    s = s.inner.find((i) => at >= i.from && at < i.to);
  }
  return undefined;
}

/** The outermost comment or string that holds `at`, by binary search. */
function topSpanAt(src: string, at: number): Span | undefined {
  const spans = spansOf(src);
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].from > at) hi = mid - 1;
    else if (spans[mid].to <= at) lo = mid + 1;
    else return spans[mid];
  }
  return undefined;
}

function lex(src: string, php: boolean): Span[] {
  const spans: Span[] = [];
  const opener = php ? /\?>|'''|"""|\/\*|\/\/|#|['"`/]/g : /'''|"""|\/\*|\/\/|#|['"`/]/g;
  // A PHP file is markup up to its first tag, and after each `?>` up to the next.
  if (php) opener.lastIndex = pushMarkup(spans, src, 0);
  for (let m = opener.exec(src); m !== null; m = opener.exec(src)) {
    const open = m[0];
    if (open === '?>') {
      opener.lastIndex = pushMarkup(spans, src, m.index + 2);
      continue;
    }
    if (open === '/') {
      opener.lastIndex = regexEnd(src, m.index) ?? m.index + 1;
      continue;
    }
    const s =
      open === '#' || open === '//' || open === '/*' ? comment(src, m.index, open, php) : string(src, m.index, open);
    spans.push(s);
    opener.lastIndex = s.to;
  }
  return spans;
}

/** Adds PHP's markup from `from` to the next `<?php` or `<?=`, or to the end, and returns where it ends. */
function pushMarkup(spans: Span[], src: string, from: number): number {
  const tagRe = /<\?(?:php\b|=)/gi;
  tagRe.lastIndex = from;
  const to = tagRe.exec(src)?.index ?? src.length;
  if (to > from) spans.push({ ...span(false, from, to), markup: true });
  return to;
}

/**
 * What a regex literal can follow: an operator, an opening bracket or `return`, never a value. A `!` or `?` right
 * after a value is postfix (`x!`, `f()?`), so the `/` after it is division.
 */
const BEFORE_REGEX = /(?:[=(,:[&|{;>~]|(?:^|[^\w)\]!?'"`])[!?]+|\breturn)[ \t]*$/;

/**
 * The end of the regex literal at `from`, past its flags, or undefined if the `/` is division. A quote in a regex
 * opens no string; an unclosed one on its line is division, so a misread `/` changes nothing.
 */
function regexEnd(src: string, from: number): number | undefined {
  const lineStart = src.lastIndexOf('\n', from - 1) + 1;
  if (!BEFORE_REGEX.test(src.slice(Math.max(lineStart, from - 80), from))) return undefined;
  for (let i = from + 1, inClass = false; i < src.length && src[i] !== '\n'; i++) {
    if (src[i] === '\\') i++;
    else if (src[i] === '[') inClass = true;
    else if (src[i] === ']') inClass = false;
    else if (src[i] === '/' && !inClass) {
      for (i++; /[a-z]/i.test(src[i] ?? ''); i++);
      return i;
    }
  }
  return undefined;
}

const span = (comment: boolean, from: number, to: number): Span => ({ comment, from, to, holes: [], inner: [] });

function comment(src: string, from: number, open: string, php = false): Span {
  const closer = open === '/*' ? '*/' : '\n';
  const closeAt = src.indexOf(closer, from + open.length);
  const end = closeAt === -1 ? src.length : closeAt + (open === '/*' ? 2 : 0);
  // In PHP a `?>` ends a line comment along with the code.
  const phpEnd = php && open !== '/*' ? src.indexOf('?>', from) : -1;
  return span(true, from, phpEnd !== -1 && phpEnd < end ? phpEnd : end);
}

/**
 * A string from its quote at `from` to its closing quote, past escapes. A string inside a template's `${…}` goes
 * into the template verbatim, and its quotes keep a `}` in it from ending the hole.
 */
function string(src: string, from: number, open: string): Span {
  const str = span(false, from, from);
  let end = from + open.length;
  // A one-character quote ends at the line, so a quote misread in code spoils one line at most.
  while (end < src.length && !src.startsWith(open, end) && (open.length > 1 || open === '`' || src[end] !== '\n')) {
    if (open !== '`' || !src.startsWith('${', end)) {
      end += src[end] === '\\' ? 2 : 1;
      continue;
    }
    const hole = end;
    for (let depth = 0, i = end + 1; i < src.length; i++) {
      if (`'"\``.includes(src[i])) {
        const inner = string(src, i, src[i]);
        inner.parent = str;
        str.inner.push(inner);
        i = inner.to - 1;
        continue;
      }
      depth += src[i] === '{' ? 1 : src[i] === '}' ? -1 : 0;
      end = i + 1;
      if (depth === 0) break;
    }
    str.holes.push([hole, end]);
  }
  str.to = Math.min(end + open.length, src.length);
  return str;
}
