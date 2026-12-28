// Markdown emphasis (`*Send*`, `__Never__`) deleted on a matching copy, with offsets back to the raw text.

/** A matching copy of a text, and how its positions map to the raw text. */
export interface Stripped {
  text: string;
  /** The raw offset of `text[i]`; `text.length` gives the raw length. */
  toRaw(i: number): number;
  /** The offset in `text` of `raw[i]`; a deleted marker gives the next kept character. */
  toText(i: number): number;
  /** The raw span of `text[from..to]`, grown over the markers around it. */
  span(from: number, to: number): [number, number];
}

/** Read past, so their markers stay: code spans, link destinations, dunder files (`__init__.py`). */
const KEEP = String.raw`(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)|\]\((?:(?!\]\()[^)\n])*\)|(?<![\p{L}\p{N}_])__\w{1,64}__(?=\.\w)`;
const EDGE = String.raw`(?<![\p{L}\p{N}*_]|\/(?=\*))`;
/** Markers at a word's edge. Not a glob (`**\/*.ts`, `*.log`), `2*3`, `snake_case`, a bullet, or `Send*@*`. */
const OPEN = String.raw`${EDGE}[*_]+(?![\s*_/.]|$)`;
const CLOSE = String.raw`(?<![\s*_/]|^)[*_]+(?![\p{L}\p{N}*_@^-])`;
/** The closing half of a wrapped handle, `*send*@x`; the bare `Send*@*` is a send. */
const HANDLE = String.raw`(?<=${EDGE}[*_]{1,3}\w{1,64})[*_]{1,3}(?=[@^-])`;
const MARKS = new RegExp(`${KEEP}|(?<mark>${OPEN}|${CLOSE}|${HANDLE})`, 'gu');

export function stripEmphasis(raw: string): Stripped {
  if (!/[*_]/.test(raw)) return { text: raw, toRaw: (i) => i, toText: (i) => i, span: (from, to) => [from, to] };
  const kept = new Uint32Array(raw.length + 1);
  const plain = new Uint32Array(raw.length + 1);
  let text = '';
  let at = 0;
  let n = 0;
  const cut = (start: number, end: number) => {
    text += raw.slice(at, start);
    for (; at < start; at++) {
      kept[n] = at;
      plain[at] = n++;
    }
    for (; at < end; at++) plain[at] = n;
  };
  // One match at a time: a list of them all ran out of memory on a 24 MB file of markers.
  for (const m of raw.matchAll(MARKS)) if (m.groups?.mark) cut(m.index, m.index + m[0].length);
  cut(raw.length, raw.length);
  kept[n] = raw.length;
  plain[raw.length] = n;
  const span = (from: number, to: number): [number, number] => [from ? kept[from - 1] + 1 : 0, kept[to]];
  return { text, toRaw: (i) => kept[i], toText: (i) => plain[i], span };
}
