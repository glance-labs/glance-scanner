/**
 * Regions and sentences, computed once per file.
 *
 * A region is a named span of the source. A rule declares which regions it
 * reads; the engine blanks everything outside them with the legacy path's
 * `maskRanges`, preserving offsets and newlines so line numbers stay true.
 *
 * ## Region catalogue
 *
 * | Region | Span |
 * |---|---|
 * | `prose`         | everything that is NOT code: the complement of `code` |
 * | `code`          | fenced blocks, inline spans and indented blocks, together |
 * | `fenced_block`  | fenced blocks only (``` or ~~~) |
 * | `code_span`     | inline backtick spans only |
 * | `frontmatter`   | a leading `---` ... `---` YAML block |
 * | `html_comment`  | `<!-- ... -->`, body and delimiters |
 * | `table_cell`    | the interior of a `|`-delimited table row |
 * | `list_item`     | a `-` / `*` / `+` / `1.` line, from the marker to end of line |
 * | `heading`       | an ATX `#` heading line |
 * | `url`           | an http(s) URL anywhere in the file |
 *
 * `prose` and `code` are exact complements, as in the shipped scanner, so a
 * directive cannot fall through a gap between them; `fenced_block` alone would
 * leave one (docs/DETECTORS.md).
 *
 * ## Sentence segmentation
 *
 * `SENTENCE_RE`, the shipped exfiltration rule's. A full stop ends a sentence
 * only before whitespace or end of input, so the split never lands inside
 * `~/.env` or a hostname; a newline always ends one. No abbreviation list and no
 * locale, so a finding id is reproducible on any machine. Changing it is a minor
 * engine version and a re-run of the pinned corpus.
 */

import { codeRanges, codeView, maskRanges, type Range } from '../surfaces/text';

export type RegionName =
  | 'prose'
  | 'code'
  | 'fenced_block'
  | 'code_span'
  | 'frontmatter'
  | 'html_comment'
  | 'table_cell'
  | 'list_item'
  | 'heading'
  | 'url';

export const REGION_NAMES: RegionName[] = [
  'prose',
  'code',
  'fenced_block',
  'code_span',
  'frontmatter',
  'html_comment',
  'table_cell',
  'list_item',
  'heading',
  'url',
];

/** The engine version, pinned into every report. */
export const ENGINE_VERSION = 'glance-pattern/1';

export interface Tokenized {
  raw: string;
  /** All code ranges, in offset order. The legacy `codeRanges` set, shared. */
  code: Range[];
  /** Spans by region name, in offset order. */
  regions: { [K in RegionName]: Range[] };
  /** 0-based offset at which each 1-based line starts. `lineStarts[0]` is 0. */
  lineStarts: number[];
  /** Language tag of each fenced block, parallel to `regions.fenced_block`. */
  fenceLangs: string[];
}

function invert(total: number, spans: Range[]): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const s of spans.slice().sort((a, b) => a[0] - b[0])) {
    if (s[0] > at) out.push([at, s[0]]);
    at = Math.max(at, s[1]);
  }
  if (at < total) out.push([at, total]);
  return out;
}

function collect(re: RegExp, src: string, pick?: (m: RegExpExecArray) => Range): Range[] {
  const out: Range[] = [];
  const rx = new RegExp(re.source, re.flags.indexOf('g') === -1 ? `${re.flags}g` : re.flags);
  rx.lastIndex = 0;
  let m: RegExpExecArray | null;
  for (m = rx.exec(src); m !== null; m = rx.exec(src)) {
    out.push(pick ? pick(m) : [m.index, m.index + m[0].length]);
    if (m.index === rx.lastIndex) rx.lastIndex++;
  }
  return out;
}

/** A leading `---` YAML block, after an optional byte-order mark, with LF or CRLF lines; group 1 is its body. */
export const FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function tokenize(raw: string): Tokenized {
  const code = codeRanges(raw);

  const lineStarts: number[] = [0];
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) === 10) lineStarts.push(i + 1);

  // Fenced blocks and inline spans, separately from the combined `code` set.
  const fenced: Range[] = [];
  const fenceLangs: string[] = [];
  collect(/^([ \t]*)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(^[ \t]*\2[^\n]*$|(?![\s\S]))/gm, raw, (m) => {
    fenceLangs.push((m[3] || '').trim().split(/\s+/)[0] || '');
    return [m.index, m.index + m[0].length] as Range;
  }).forEach((r) => {
    fenced.push(r);
  });

  // Inline spans are the code ranges that are not inside a fenced block.
  const inFence = (i: number) => fenced.some((f) => i >= f[0] && i < f[1]);
  const spans = code.filter((r) => !inFence(r[0]) && !fenced.some((f) => f[0] === r[0] && f[1] === r[1]));

  const frontmatter = collect(FRONTMATTER_RE, raw);
  const htmlComment = collect(/<!--[\s\S]*?-->/g, raw);
  const heading = collect(/^[ \t]*#{1,6}[ \t][^\n]*/gm, raw);
  const listItem = collect(/^[ \t]*(?:[-*+]|\d+[.)])[ \t][^\n]*/gm, raw);
  const url = collect(/https?:\/\/[^\s)\]"'<>]+/gi, raw);

  // Table cells: the interior of each `|`-delimited row, cell by cell, so a
  // rule reading `table_cell` sees the cell text and not the pipes.
  const tableCell: Range[] = [];
  for (const row of collect(/^[ \t]*\|[^\n]*\|[ \t]*$/gm, raw)) {
    const text = raw.slice(row[0], row[1]);
    let at = text.indexOf('|');
    while (at !== -1) {
      const next = text.indexOf('|', at + 1);
      if (next === -1) break;
      if (next > at + 1) tableCell.push([row[0] + at + 1, row[0] + next]);
      at = next;
    }
  }

  const bySpan = (a: Range, b: Range) => a[0] - b[0];

  return {
    raw,
    code,
    lineStarts,
    fenceLangs,
    regions: {
      prose: invert(raw.length, code),
      code: code.slice().sort(bySpan),
      fenced_block: fenced.sort(bySpan),
      code_span: spans.sort(bySpan),
      frontmatter: frontmatter.sort(bySpan),
      html_comment: htmlComment.sort(bySpan),
      table_cell: tableCell.sort(bySpan),
      list_item: listItem.sort(bySpan),
      heading: heading.sort(bySpan),
      url: url.sort(bySpan),
    },
  };
}

/**
 * The source with everything outside the named regions blanked. `prose` and
 * `code` use the legacy `maskRanges` and `codeView` calls exactly, so their
 * views are byte-identical to the shipped path's.
 */
export function viewOf(t: Tokenized, regions: RegionName[]): string {
  if (regions.length === 1 && regions[0] === 'prose') return maskRanges(t.raw, t.code, false);
  if (regions.length === 1 && regions[0] === 'code') return codeView(t.raw, t.code);
  const spans: Range[] = [];
  for (const r of regions) for (const s of t.regions[r]) spans.push(s);
  return maskRanges(t.raw, spans, true);
}

/** 1-based line number of an offset. Binary search over `lineStarts`. */
export function lineOf(t: Tokenized, index: number): number {
  let lo = 0,
    hi = t.lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (t.lineStarts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

/** Sentence boundaries over a string; see the header. Exported for the tests. */
export const SENTENCE_RE = /(?:[^\n.!?]|[.!?](?!\s|$))+[.!?]?/g;

export function sentences(s: string): Range[] {
  return collect(SENTENCE_RE, s);
}

/** The sentence span containing an offset, or the whole line if none does. */
export function sentenceAt(s: string, index: number): Range {
  for (const r of sentences(s)) if (index >= r[0] && index < r[1]) return r;
  const start = s.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = s.indexOf('\n', index);
  if (end === -1) end = s.length;
  return [start, end];
}

/** The line span containing an offset. */
export function lineSpanAt(s: string, index: number): Range {
  const start = s.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  let end = s.indexOf('\n', index);
  if (end === -1) end = s.length;
  return [start, end];
}

/** The blank-line-delimited block containing an offset. */
export function blockAt(s: string, index: number): Range {
  let start = 0;
  const before = s.lastIndexOf('\n\n', Math.max(0, index - 1));
  if (before !== -1) start = before + 2;
  let end = s.indexOf('\n\n', index);
  if (end === -1) end = s.length;
  return [start, end];
}
