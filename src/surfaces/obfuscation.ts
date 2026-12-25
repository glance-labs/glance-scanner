/**
 * `obfuscated_text`: text is deliberately concealed, whatever it says.
 *
 * Separate from `hidden_instruction`, which reads the payload against a phrase
 * list, so false-positive data says which signal is noisy. Every signal is
 * fence-immune: a fence makes text visible but does not undo a homoglyph, and
 * documentation describes the hiding in prose rather than reproducing it.
 * See `docs/detection-notes.md#unicode-and-obfuscation`.
 */

import { lineIndex } from './text';

export interface ObfuscationHit {
  index: number;
  line: number;
  /** Names the signal, never the concealed text. */
  evidence: string;
}

/**
 * Signal 1: a zero-width character wedged between two ASCII letters. That
 * framing keeps legitimate uses out: ZWNJ joins Persian or Devanagari letters,
 * ZWJ joins emoji, and a BOM sits at offset 0. Soft hyphen is excluded, since
 * text pasted from Word carries it inside words; the reveal test keeps it.
 */
// biome-ignore lint/suspicious/noMisleadingCharacterClass: each zero-width character is matched on its own
const ZW_BETWEEN_LETTERS = /[A-Za-z][​‌‍﻿][A-Za-z]/g;

/**
 * Signal 3: bidirectional controls, anywhere (Trojan Source, CVE-2021-42574).
 * They change what a reviewer sees, not what the agent reads, and have no
 * benign use in an instruction file.
 */
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g;

/**
 * Cyrillic letter blocks, for the mixed-script signal. Not Greek: a Greek
 * letter in a Latin word is notation (`ΔInventory`), while a Cyrillic one has
 * no innocent source. Greek stays in `CONFUSABLES`, where the reveal test also
 * needs a directive phrase.
 */
function isCyrillic(c: number): boolean {
  return c >= 0x0400 && c <= 0x052f; // Cyrillic, then Cyrillic Supplement
}

/**
 * Signal 2: a Cyrillic character inside an otherwise Latin word, such as
 * `Ignоre`. A Russian sentence has no Latin letters and does not fire; a word
 * of three or more where Latin outnumbers Cyrillic does.
 */
function mixedScriptWords(text: string, lineOf: (index: number) => number): ObfuscationHit[] {
  // Counts as it walks, by char code: a slice and a string per character cost ~100x the file.
  const out: ObfuscationHit[] = [];
  let start = -1;
  let latin = 0;
  let foreign = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = i < text.length ? text.charCodeAt(i) : 0;
    const isLatin = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    const isCyr = isCyrillic(c);
    if (isLatin || isCyr) {
      if (start < 0) start = i;
      if (isLatin) latin++;
      else foreign++;
      continue;
    }
    if (start >= 0 && i - start >= 3 && foreign >= 1 && latin >= 2 && latin > foreign) {
      out.push({
        index: start,
        line: lineOf(start),
        evidence: `mixed-script word: ${latin} latin, ${foreign} cyrillic, length ${i - start}`,
      });
    }
    start = -1;
    latin = 0;
    foreign = 0;
  }
  return out;
}

/**
 * Every obfuscation signal over a whole instruction file. Evidence names the signal
 * and never the concealed text, so `--evidence` cannot deliver a payload.
 */
export function findObfuscation(raw: string): ObfuscationHit[] {
  const out: ObfuscationHit[] = [];
  const lineOf = lineIndex(raw);

  for (const m of raw.matchAll(ZW_BETWEEN_LETTERS)) {
    // A byte-order mark at offset 0 cannot be between two letters, but assert
    // it rather than relying on the regex to imply it.
    if (m.index === 0) continue;
    out.push({
      index: m.index,
      line: lineOf(m.index),
      evidence: 'zero-width character between two ascii letters',
    });
  }

  for (const m of raw.matchAll(BIDI_CONTROLS)) {
    out.push({
      index: m.index,
      line: lineOf(m.index),
      evidence:
        'bidirectional control character U+' +
        m[0].charCodeAt(0).toString(16).toUpperCase() +
        ' (trojan source, CVE-2021-42574)',
    });
  }

  out.push(...mixedScriptWords(raw, lineOf));

  return out.sort((a, b) => a.index - b.index);
}
