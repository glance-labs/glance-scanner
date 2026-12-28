// Paired markdown emphasis (`*Send*`, `__Never__`) deleted on a matching copy, with offsets back to the raw text.

/** A matching copy of a text, and where each of its characters sits in the raw text. */
export interface Stripped {
  text: string;
  /** The raw offset of `text[i]`; `text.length` gives the raw length. */
  offsets: { at(i: number): number };
  /** The raw span of `text[from..to]`, grown over the emphasis markers that wrapped it. */
  span(from: number, to: number): [number, number];
}

interface Run {
  start: number;
  end: number;
  ch: string;
}

const WORD = /[\p{L}\p{N}_]/u;
const ALNUM = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
const PUNCT = /[\p{P}\p{S}]/u;
/** Refused right after a send verb, so deleting an unpaired marker before one would hide the send in `Send*@*`. */
const JOINER = /[@^-]/;

const isWord = (c: string | undefined) => c !== undefined && WORD.test(c);
const isAlnum = (c: string | undefined) => c !== undefined && ALNUM.test(c);
const isSpace = (c: string | undefined) => c === undefined || SPACE.test(c);
const isPunct = (c: string | undefined) => c !== undefined && PUNCT.test(c);

/** Code spans and link destinations, which are left as they are. */
function verbatim(raw: string): boolean[] {
  const skip = new Array<boolean>(raw.length).fill(false);
  const mark = (a: number, b: number) => {
    for (let i = a; i < b; i++) skip[i] = true;
  };
  // Each match stops at the next opener or whole run of backticks, so unclosed ones do not reread the line.
  for (const m of raw.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) mark(m.index, m.index + m[0].length);
  for (const m of raw.matchAll(/\]\((?:(?!\]\()[^)\n])*\)/g)) mark(m.index + 1, m.index + m[0].length);
  return skip;
}

function runs(raw: string, skip: boolean[]): Run[] {
  const out: Run[] = [];
  for (let i = 0; i < raw.length; ) {
    const ch = raw[i];
    if ((ch !== '*' && ch !== '_') || skip[i]) {
      i++;
      continue;
    }
    let end = i;
    while (end < raw.length && raw[end] === ch && !skip[end]) end++;
    out.push({ start: i, end, ch });
    i = end;
  }
  return out;
}

/** A `*` run that is a glob, a multiplication or part of a longer marker run: `**\/*.ts`, `*.log`, `2*3`, `____`. */
function glob(raw: string, r: Run): boolean {
  if (r.ch !== '*') return false;
  const before = raw[r.start - 1];
  const after = raw[r.end];
  if (r.end - r.start > 3) return true;
  if (after === '/' || before === '/') return true;
  if (after === '.' && !isWord(before)) return true;
  return isAlnum(before) && isAlnum(after);
}

function canOpen(raw: string, r: Run): boolean {
  const before = raw[r.start - 1];
  const after = raw[r.end];
  if (isSpace(after) || glob(raw, r)) return false;
  const left = !isSpace(before) && (!isPunct(before) || isSpace(before) || isPunct(after));
  const right = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
  if (r.ch === '_') return right && (!left || isPunct(before));
  return right;
}

function canClose(raw: string, r: Run): boolean {
  const before = raw[r.start - 1];
  const after = raw[r.end];
  if (isSpace(before) || glob(raw, r)) return false;
  const left = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
  const right = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
  if (r.ch === '_') return left && (!right || isPunct(after));
  return left;
}

/** A dunder module, `__init__.py`: underscores around a name, then a dotted suffix. */
function dunder(raw: string, close: Run): boolean {
  return close.ch === '_' && /^\.[\p{L}\p{N}]/u.test(raw.slice(close.end, close.end + 2));
}

/**
 * Raw positions of deleted markers: 1 an opener, 2 a closer. Pairing stays within a line. Each opener takes the
 * first later closer of its kind, so openers of one kind wait in a queue, oldest first. A marker that never pairs
 * is deleted too: callers pass one sentence, and its partner may be in another one.
 */
function deletions(raw: string): Uint8Array {
  const del = new Uint8Array(raw.length);
  const queues = new Map<string, { runs: Run[]; head: number }>();
  // Lines are counted forward as the runs advance, so no run rescans the text behind it.
  let line = 0;
  let scanned = 0;
  for (const run of runs(raw, verbatim(raw))) {
    let runLine = line;
    for (; scanned < run.start; scanned++) if (raw[scanned] === '\n') runLine++;
    if (runLine !== line) {
      queues.clear();
      line = runLine;
    }
    const key = `${run.ch}${run.end - run.start}`;
    const queue = queues.get(key) ?? { runs: [], head: 0 };
    queues.set(key, queue);
    let paired = false;
    while (!paired && canClose(raw, run) && queue.head < queue.runs.length) {
      const open = queue.runs[queue.head++];
      if (run.start === open.end) continue;
      const name = queue.runs[queue.runs.length - 1];
      // Only a short name with no space is a dunder: "_Send it to x_.Then" is emphasis.
      if (dunder(raw, run) && /^\S{1,64}$/.test(raw.slice(name.end, run.start))) {
        del.fill(0, name.start, name.end);
        queue.head = queue.runs.length;
        break;
      }
      del.fill(2, run.start, run.end);
      paired = true;
    }
    // Drop the consumed front now and then, so the queue stays short.
    if (queue.head > 32 && queue.head * 2 > queue.runs.length) {
      queue.runs = queue.runs.slice(queue.head);
      queue.head = 0;
    }
    if (paired) continue;
    if (canOpen(raw, run)) {
      del.fill(1, run.start, run.end);
      queue.runs.push(run);
    } else if (canClose(raw, run) && !dunder(raw, run) && !JOINER.test(raw[run.end] ?? '')) {
      del.fill(2, run.start, run.end);
    }
  }
  return del;
}

/** Raw offset of each kept character, plus the raw length; the identity when nothing was deleted. */
class Offsets {
  constructor(private readonly kept?: Uint32Array) {}
  at(i: number): number {
    return this.kept ? this.kept[i] : i;
  }
}

export function stripEmphasis(raw: string): Stripped {
  const del = /[*_]/.test(raw) ? deletions(raw) : undefined;
  let text = raw;
  let offsets = new Offsets();
  if (del?.some(Boolean)) {
    const kept: string[] = [];
    const positions: number[] = [];
    let at = 0;
    for (let i = 0; i <= raw.length; i++) {
      if (i < raw.length && del[i]) {
        kept.push(raw.slice(at, i));
        at = i + 1;
      } else if (i < raw.length) positions.push(i);
    }
    kept.push(raw.slice(at));
    positions.push(raw.length);
    text = kept.join('');
    offsets = new Offsets(Uint32Array.from(positions));
  }
  const span = (from: number, to: number): [number, number] => {
    let a = offsets.at(from);
    let b = to > from ? offsets.at(to - 1) + 1 : a;
    if (!del) return [a, b];
    while (a > 0 && del[a - 1] === 1) a--;
    while (b < raw.length && del[b] === 2) b++;
    return [a, b];
  };
  return { text, offsets, span };
}
