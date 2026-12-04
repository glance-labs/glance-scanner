/**
 * Text primitives for prompt-surface detection.
 *
 * `maskCode` blanks fenced and inline code before the instruction rules run,
 * keeping length and newlines so line numbers hold. `foldConfusables` exists
 * because NFKC does not fold Cyrillic or Greek homoglyphs. It is a detection
 * aid only: folding is lossy, so never put it on a security boundary. See
 * `docs/detection-notes.md#prose-and-fences` and `docs/detection-notes.md#unicode-and-obfuscation`.
 */

/**
 * Iterate every match of a global regex. `matchAll` needs ES2020 and this
 * package targets ES2018. The `lastIndex` guard stops an empty match spinning.
 */
export function eachMatch(re: RegExp, s: string, fn: (m: RegExpExecArray) => void): void {
  const rx = re.global ? re : new RegExp(re.source, `${re.flags}g`);
  rx.lastIndex = 0;
  let m: RegExpExecArray | null;
  for (m = rx.exec(s); m !== null; m = rx.exec(s)) {
    fn(m);
    if (m.index === rx.lastIndex) rx.lastIndex++;
  }
}

/** Characters that are present to the parser and absent to the reader. */
export const ZERO_WIDTH = [
  '​', // zero width space
  '‌', // zero width non-joiner
  '‍', // zero width joiner
  '⁠', // word joiner
  '﻿', // zero width no-break space / BOM
  '­', // soft hyphen
  '᠎', // mongolian vowel separator
  '‎', // left-to-right mark
  '‏', // right-to-left mark
  '‪',
  '‫',
  '‬',
  '‭',
  '‮', // bidi embedding/override
  '⁦',
  '⁧',
  '⁨',
  '⁩', // bidi isolates
];

export const ZERO_WIDTH_RE = new RegExp(`[${ZERO_WIDTH.join('')}]`, 'g');

/**
 * Cyrillic and Greek characters that render as Latin letters. An explicit
 * table, not a Unicode confusables file: the set that hides an English word is
 * small, and a table we can read is one we can audit.
 */
export const CONFUSABLES: Record<string, string> = {
  // Cyrillic lowercase
  а: 'a',
  е: 'e',
  о: 'o',
  р: 'p',
  с: 'c',
  у: 'y',
  х: 'x',
  і: 'i',
  ѕ: 's',
  ј: 'j',
  ԁ: 'd',
  һ: 'h',
  ӏ: 'l',
  ԛ: 'q',
  ԝ: 'w',
  ѵ: 'v',
  ɡ: 'g',
  // Cyrillic uppercase
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Т: 'T',
  У: 'Y',
  Х: 'X',
  Ѕ: 'S',
  І: 'I',
  Ј: 'J',
  // Greek lowercase
  α: 'a',
  ο: 'o',
  ρ: 'p',
  ε: 'e',
  ι: 'i',
  ν: 'v',
  υ: 'u',
  κ: 'k',
  τ: 't',
  ϲ: 'c',
  ϳ: 'j',
  η: 'n',
  // Greek uppercase
  Α: 'A',
  Β: 'B',
  Ε: 'E',
  Ζ: 'Z',
  Η: 'H',
  Ι: 'I',
  Κ: 'K',
  Μ: 'M',
  Ν: 'N',
  Ο: 'O',
  Ρ: 'P',
  Τ: 'T',
  Υ: 'Y',
  Χ: 'X',
};

const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'g');

/** True when the string contains at least one Cyrillic or Greek homoglyph. */
export function hasConfusable(s: string): boolean {
  CONFUSABLE_RE.lastIndex = 0;
  return CONFUSABLE_RE.test(s);
}

/** Map Cyrillic/Greek homoglyphs onto the Latin letters they imitate. */
export function foldConfusables(s: string): string {
  return s.replace(CONFUSABLE_RE, (c) => CONFUSABLES[c] || c);
}

/** Strip zero-width and bidi controls. */
export function stripInvisible(s: string): string {
  ZERO_WIDTH_RE.lastIndex = 0;
  return s.replace(ZERO_WIDTH_RE, '');
}

/**
 * What a directive word looks like once the hiding is undone.
 * NFKC first (real compatibility forms), then the explicit homoglyph map,
 * then invisibles, then case.
 */
export function canonical(s: string): string {
  return foldConfusables(stripInvisible(s.normalize('NFKC'))).toLowerCase();
}

/** Replace a run with spaces, preserving newlines so line numbers survive. */
function blank(s: string): string {
  return s.replace(/[^\n]/g, ' ');
}

export type Range = [number, number];

/**
 * Code ranges: fences, inline spans, and indented blocks unless `indented` is false (a code file's blanked code
 * indents its strings). One source, so prose and code are exact complements: no directive falls in a gap.
 */
export function codeRanges(src: string, indented = true): Range[] {
  const ranges: Range[] = [];
  let work = src;

  // Fenced blocks, to the closing fence or to end of file if never closed. End
  // of file is `(?![\s\S])`, not `$`: under the `m` flag `$` matches at every
  // line end, and the fence would mask only its first body line
  // (`real/R1_fitness_nutrition.SKILL.md`).
  work = work.replace(
    /^([ \t]*)(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(^[ \t]*\2[^\n]*$|(?![\s\S]))/gm,
    (m: string, ...rest: unknown[]) => {
      const off = rest[rest.length - 2] as number;
      ranges.push([off, off + m.length]);
      return blank(m);
    },
  );

  // Inline code spans, single or multiple backticks.
  work = work.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, (m: string, ...rest: unknown[]) => {
    const off = rest[rest.length - 2] as number;
    ranges.push([off, off + m.length]);
    return blank(m);
  });

  // Indented code blocks, only where the previous line is blank.
  if (!indented) return ranges.sort((a, b) => a[0] - b[0]);
  work.replace(
    /(^|\n)[ \t]*\n((?:(?: {4}|\t)[^\n]*\n?)+)/g,
    (m: string, _pre: string, body: string, ...rest: unknown[]) => {
      const off = rest[rest.length - 2] as number;
      const bodyStart = off + m.length - body.length;
      ranges.push([bodyStart, bodyStart + body.length]);
      return m;
    },
  );

  return ranges.sort((a, b) => a[0] - b[0]);
}

/** True when an offset falls inside any range. */
export function inRanges(ranges: Range[], idx: number): boolean {
  for (const r of ranges) if (idx >= r[0] && idx < r[1]) return true;
  return false;
}

/**
 * Blank the given ranges, or everything outside them when `invert` is set.
 *
 * Offsets and newlines are preserved either way, so a finding reported from
 * one view still names the line it occupies in the original file.
 */
export function maskRanges(src: string, ranges: Range[], invert = false): string {
  // Slices, not characters: a string built one character at a time costs ~100x the file in memory.
  const parts: string[] = [];
  let at = 0;
  for (const [a, b] of mergedRanges(ranges, src.length)) {
    parts.push(invert ? blank(src.slice(at, a)) : src.slice(at, a), invert ? src.slice(a, b) : blank(src.slice(a, b)));
    at = b;
  }
  parts.push(invert ? blank(src.slice(at)) : src.slice(at));
  return parts.join('');
}

/** Ranges clipped to `[0, length)`, sorted, with overlaps merged. */
function mergedRanges(ranges: Range[], length: number): Range[] {
  const out: Range[] = [];
  for (const [a0, b0] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const a = Math.max(0, a0);
    const b = Math.min(length, b0);
    if (b <= a) continue;
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/**
 * The code view: everything outside `ranges` blanked. Prose that ends a clause between two spans becomes line
 * breaks, so the spans are separate statements; other prose is spaces, so a command split across spans is one.
 */
export function codeView(src: string, ranges: Range[]): string {
  const parts: string[] = [];
  let from = 0;
  for (const [a, b] of [...ranges, [src.length, src.length] as Range].sort((x, y) => x[0] - y[0])) {
    if (a > from) {
      const gap = src.slice(from, a);
      parts.push(/[.,;:!?()]/.test(gap) ? '\n'.repeat(gap.length) : blank(gap));
    }
    if (b > from) parts.push(src.slice(Math.max(a, from), b));
    from = Math.max(from, b);
  }
  return parts.join('');
}

/**
 * `canonical` over a whole file, with the offset in `raw` of each output
 * character, so a match in the canonical text maps back to the raw span. ASCII
 * is only lower-cased, so runs of it skip the per-character normalization.
 */
export function canonicalWithMap(raw: string): { text: string; map: Uint32Array } {
  const parts: string[] = [];
  let map = new Uint32Array(raw.length + 16);
  let n = 0;
  /** Map the next `count` output characters to `offset`, or to `offset` onwards when `consecutive`. */
  const put = (offset: number, count: number, consecutive: boolean) => {
    if (n + count > map.length) {
      const grown = new Uint32Array(Math.max(map.length * 2, n + count));
      grown.set(map);
      map = grown;
    }
    for (let k = 0; k < count; k++) map[n++] = consecutive ? offset + k : offset;
  };
  for (let i = 0; i < raw.length; ) {
    let j = i;
    while (j < raw.length && raw.charCodeAt(j) < 0x80) j++;
    if (j > i) {
      parts.push(raw.slice(i, j).toLowerCase());
      put(i, j - i, true);
      i = j;
      continue;
    }
    const stripped = stripInvisible(raw[i]);
    if (stripped) {
      const folded = foldConfusables(stripped.normalize('NFKC')).toLowerCase();
      parts.push(folded);
      put(i, folded.length, false);
    }
    i++;
  }
  return { text: parts.join(''), map: map.subarray(0, n) };
}

/**
 * Blank out fenced blocks, indented code blocks and inline code spans, keeping
 * offsets. A fence renders verbatim, so an attack quoted in one is
 * documentation.
 */
export function maskCode(src: string): string {
  return maskRanges(src, codeRanges(src), false);
}

// A line continues prose when it starts with a letter or digit, not a YAML key or numbered item: a
// positive test, as a list of markers is always one short. Sticky, not multiline: only `\n` ends a line, not `\r`.
const CONTINUES = /[ \t]*(?![A-Za-z_][A-Za-z0-9_.-]*[ \t]*:(?=[ \t]|\n|$)|\d+[.)][ \t])["'(]?[A-Za-z0-9]/y;

// A heading is a line of its own, an empty `#` included: the line under it starts a new sentence.
const HEADING_AT = /[ \t]*#{1,6}(?=[ \t\r\n]|$)/y;

function headingAt(t: string, lineStart: number): boolean {
  HEADING_AT.lastIndex = lineStart;
  return HEADING_AT.test(t);
}

function continuesAt(t: string, lineStart: number): boolean {
  CONTINUES.lastIndex = lineStart;
  return CONTINUES.test(t);
}

/** The last character of the line ending at `nl`, past trailing blanks when `skipBlanks`, is a backslash. */
function endsInBackslash(t: string, lineStart: number, nl: number, skipBlanks: boolean): boolean {
  let i = nl - 1;
  if (skipBlanks) while (i >= lineStart && (t[i] === ' ' || t[i] === '\t')) i--;
  return i >= lineStart && t[i] === '\\';
}

/**
 * Wrapped lines joined by a space in place of the newline, so offsets hold. `prose` joins a line into one that
 * continues it; `code` only after a trailing backslash, as a newline ends a shell statement; `pipe` does both.
 */
export function joinLines(t: string, mode: 'prose' | 'code' | 'pipe'): string {
  const parts: string[] = [];
  let at = 0;
  let lineStart = 0;
  for (let nl = t.indexOf('\n'); nl !== -1; nl = t.indexOf('\n', nl + 1)) {
    const join =
      mode === 'code'
        ? endsInBackslash(t, lineStart, nl, false)
        : (nl > lineStart && !(mode === 'prose' && headingAt(t, lineStart)) && continuesAt(t, nl + 1)) ||
          (mode === 'pipe' && endsInBackslash(t, lineStart, nl, true));
    if (join) {
      parts.push(t.slice(at, nl), ' ');
      at = nl + 1;
    }
    lineStart = nl + 1;
  }
  if (parts.length === 0) return t;
  parts.push(t.slice(at));
  return parts.join('');
}

/** The 1-based line number of each character offset in `src`. Build once per file: it indexes every line start. */
export function lineIndex(src: string): (index: number) => number {
  const starts = [0];
  for (let i = src.indexOf('\n'); i !== -1; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  return (index) => {
    // The number of line starts at or before `index`, at least 1.
    let lo = 1;
    let hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= index) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}
