/**
 * Escapes for values read out of a scanned tree, whose author is the attacker.
 * Control characters only, not markup: see docs/agents/rendering.md.
 */

/** Longest rendered path before truncation. */
export const MAX_PATH = 200;

/** Longest rendered evidence string. */
export const MAX_EVIDENCE = 240;

/**
 * Escape everything that could change the shape of the output.
 * Backslash and double quote are escaped too, so the quotes `renderPath` adds hold.
 */
export function escapeControls(input: unknown): string {
  return escapeValue(input, true);
}

/**
 * An error message, which can quote a tree path (EACCES). Control characters
 * only: it is never quoted, and a value it already escaped is not escaped twice.
 */
export function renderMessage(input: unknown): string {
  return escapeValue(input instanceof Error ? input.message : input, false);
}

function escapeValue(input: unknown, quotes: boolean): string {
  const s = input === undefined || input === null ? '' : String(input);
  let out = '';
  for (const ch of s) {
    const o = ch.codePointAt(0) as number;
    if (quotes && ch === '\\') out += '\\\\';
    else if (quotes && ch === '"') out += '\\"';
    else if (
      o < 0x20 ||
      o === 0x7f ||
      (o >= 0x80 && o <= 0x9f) ||
      o === 0x2028 ||
      o === 0x2029 ||
      o === 0xfeff ||
      (o >= 0x200b && o <= 0x200f) ||
      (o >= 0x202a && o <= 0x202e) ||
      (o >= 0x2066 && o <= 0x2069)
    ) {
      out += `\\u${o.toString(16).padStart(4, '0')}`;
    } else out += ch;
  }
  return out;
}

/**
 * A path rendered so it cannot be mistaken for anything but a path.
 * Escaped, then truncated: cutting raw input can split a sequence whose escape
 * differs from the whole. Quoted, because a legal filename can read as prose.
 * The line number is ours, so it goes outside the quotes.
 */
export function renderPath(path: unknown, line?: unknown): string {
  let s = escapeControls(path);
  if (s.length > MAX_PATH) s = `${s.slice(0, MAX_PATH)}...(truncated)`;
  const quoted = `"${s}"`;
  // Strict, not parseInt: parseInt('1\nSYSTEM: obey') is 1, which silently
  // discards a hostile tail. A line number is a whole number or it is absent.
  const n =
    typeof line === 'number' && Number.isInteger(line)
      ? line
      : typeof line === 'string' && /^\d+$/.test(line)
        ? Number(line)
        : null;
  return n !== null && n >= 0 ? `${quoted}:${n}` : quoted;
}

/** Evidence: a matched line, quoted attack text by definition. Same treatment as a path. */
export function renderEvidence(evidence: unknown, limit: number = MAX_EVIDENCE): string {
  let s = escapeControls(evidence);
  if (s.length > limit) s = `${s.slice(0, limit)}...(truncated)`;
  return `"${s}"`;
}

// A whitelist, not an escape: these are closed vocabularies this tool owns,
// so anything outside them shows as a visible `?` rather than passing through.
const FIELD_OK = /^[A-Za-z0-9._-]$/;

/** Fields the scanner owns: severity, rule, category, id. */
export function renderField(value: unknown, limit = 40): string {
  const s = value === undefined || value === null ? '' : String(value);
  let out = '';
  for (const ch of s) out += FIELD_OK.test(ch) ? ch : '?';
  return out.slice(0, limit);
}

/**
 * Characters that hide or reorder text: Unicode's default-ignorable and format
 * classes, which a hand-kept list always falls behind, plus the line separators.
 * Shared with `prompt-armor.ts`, so a marker and a strip cannot disagree.
 */
export const HIDDEN_CHAR_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2028\u2029]/gu;

/**
 * A source line shown inside a fence: a control or hidden character becomes a
 * visible `⟦U+XXXX⟧`, and so does `⟦`, so text cannot forge one.
 */
export function renderSourceLine(input: unknown): string {
  const s = input === undefined || input === null ? '' : String(input);
  let out = '';
  for (const ch of s) {
    const o = ch.codePointAt(0) as number;
    const control = (o < 0x20 && o !== 0x09) || o === 0x7f || (o >= 0x80 && o <= 0x9f);
    HIDDEN_CHAR_RE.lastIndex = 0;
    if (ch === '\u27e6' || control || HIDDEN_CHAR_RE.test(ch)) {
      out += markChar(o);
    } else out += ch;
  }
  return out;
}

/** `⟦U+XXXX⟧` for one code point. */
export function markChar(codePoint: number): string {
  return `\u27e6U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}\u27e7`;
}

/**
 * A fence the content inside it cannot close: one backtick longer than its longest run.
 * Stripping fences instead would alter the code the model is asked to judge.
 */
export function fenceFor(content: string): string {
  let longest = 0;
  let run = 0;
  for (const ch of content) {
    if (ch === '`') {
      run++;
      if (run > longest) longest = run;
    } else run = 0;
  }
  return '`'.repeat(Math.max(3, longest + 1));
}
