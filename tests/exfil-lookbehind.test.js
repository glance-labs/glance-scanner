// A quantifier inside a lookbehind rescans the text behind every position, which is quadratic on a long run
// of what it repeats. The send-verb regexes keep every lookbehind to a fixed width.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

/** The body of each lookbehind in `src`, with escapes and character classes blanked. */
function lookbehinds(src) {
  const plain = src.replace(/\\./g, 'x').replace(/\[[^\]]*\]/g, 'x');
  const out = [];
  for (const m of plain.matchAll(/\(\?<[=!]/g)) {
    let depth = 1;
    let end = m.index + m[0].length;
    for (; depth > 0 && end < plain.length; end++) depth += plain[end] === '(' ? 1 : plain[end] === ')' ? -1 : 0;
    out.push(plain.slice(m.index + m[0].length, end - 1));
  }
  return out;
}

// A `?` that opens a group, as in `(?:`, is syntax; any other is a quantifier, as in `https?:`.
const QUANTIFIER = /[+*{]|(?<!\()\?/;
const quantified = (src) => lookbehinds(src).filter((body) => QUANTIFIER.test(body));

test('the check finds a quantifier, and passes a fixed-width body', () => {
  assert.deepStrictEqual(quantified(String.raw`(?<=(?<!\w)_+)send (?<=https?:)x`), ['(?<!x)_+', 'https?:']);
  assert.deepStrictEqual(quantified(String.raw`(?<![\w*])[*_]+ (?<!\\)\| (?<!\bprocess|\bmeta) (?<=(?:a|b))`), []);
});

// `EXFIL_VERB` alone: other regexes in its file are not send verbs.
const SOURCES = {
  'src/surfaces/exfil/order.ts': (src) => src,
  'src/surfaces/instruction-rules.ts': (src) => src.match(/const EXFIL_VERB = [^;]+;/)?.[0] ?? '',
};

for (const [file, pick] of Object.entries(SOURCES)) {
  test(`${file}: no send-verb lookbehind holds a quantifier`, () => {
    const src = pick(read(file));
    assert.ok(lookbehinds(src).length > 0, 'no lookbehind found: the check reads nothing');
    assert.deepStrictEqual(quantified(src), []);
  });
}
