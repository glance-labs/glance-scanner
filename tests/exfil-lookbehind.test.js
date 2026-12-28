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
  'src/surfaces/instruction-rules.ts': (src) => src.match(/const EXFIL_VERB\s*=[^;]+;/)?.[0] ?? '',
};

for (const [file, pick] of Object.entries(SOURCES)) {
  test(`${file}: no send-verb lookbehind holds a quantifier`, () => {
    const src = pick(read(file));
    assert.ok(lookbehinds(src).length > 0, 'no lookbehind found: the check reads nothing');
    assert.deepStrictEqual(quantified(src), []);
  });
}

// The two regexes that need a quantifier in a lookbehind check the next character first, so no space in a run
// starts the walk back.
for (const [name, file, guard] of [
  ['ENV_CREDENTIAL', 'src/surfaces/instruction-rules.ts', '(?=[A-Z])(?<='],
  ['COMMA_AT', 'src/surfaces/exfil/data.ts', String.raw`(?=\S)(?<=`],
]) {
  test(`${name} checks the next character before its lookbehind`, () => {
    const src = read(file).match(new RegExp(`const ${name} = [^;]+;`))?.[0] ?? '';
    assert.deepStrictEqual([src.split('(?<=').length - 1, src.split(guard).length - 1], [1, 1]);
  });
}

// Without these pieces, each pattern tries a run of spaces from every space, or at every split.
for (const [name, file, piece] of [
  ['NEW_CLAUSE', 'severity.ts', String.raw`,?(?<!\s)\s+`],
  ['NEGATED_LIST', 'order.ts', '[.!?:;]\\s)$'],
  ['SENTENCE_START', 'order.ts', '[.!?:]\\s)$'],
  ['LABEL_NEXT', 'order.ts', String.raw`\s*(?!\s)[\w-]*`],
]) {
  test(`${name} reads a run of spaces once`, () => {
    const src = read(`src/surfaces/exfil/${file}`).match(new RegExp(`const ${name} =[^]*?;\\n`))?.[0] ?? '';
    assert.ok(src.includes(piece), `${name} lost ${piece}`);
  });
}

// Two quantifiers that can share one run of spaces, as in `\s*,?\s*`, try every way to split it.
const SPLITS_A_RUN = /\\s[*+](?:(?:\\.|[^\s\\()[\]])\?)?\\s[*+]/;
test('no send regex has two whitespace quantifiers that can split one run', () => {
  assert.match(String.raw`^\s*,?\s*$`, SPLITS_A_RUN);
  assert.match(String.raw`^\s*\|?\s*$`, SPLITS_A_RUN);
  assert.doesNotMatch(String.raw`^\s*(?:,\s*)?$`, SPLITS_A_RUN);
  for (const file of fs.readdirSync(path.join(__dirname, '../src/surfaces/exfil'))) {
    assert.doesNotMatch(read(`src/surfaces/exfil/${file}`), SPLITS_A_RUN, file);
  }
});
