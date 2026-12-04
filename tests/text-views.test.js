#!/usr/bin/env node
/**
 * The masked, code and canonical views of an instruction file are built from
 * slices, not a character at a time. Each must equal the per-character
 * definition it replaced, copied here as the oracle, on every input.
 */
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${detail}`);
  }
}
const {
  maskRanges,
  codeView,
  canonicalWithMap,
  joinLines,
  stripInvisible,
  foldConfusables,
} = require('../dist/surfaces/text');

const CONTINUES = /^[ \t]*(?![A-Za-z_][A-Za-z0-9_.-]*[ \t]*:(?=[ \t]|$)|\d+[.)][ \t])["'(]?[A-Za-z0-9]/;
function oracleJoin(t, mode) {
  const lines = t.split('\n');
  let out = '';
  for (let k = 0; k < lines.length; k++) {
    out += lines[k];
    if (k === lines.length - 1) continue;
    const wrapped = lines[k].length > 0 && CONTINUES.test(lines[k + 1]);
    // A heading is a line of its own in prose: the line under it starts a new sentence.
    const heading = mode === 'prose' && /^[ \t]*#{1,6}(?:[ \t\r]|$)/.test(lines[k]);
    const join =
      mode === 'code' ? /\\$/.test(lines[k]) : (wrapped && !heading) || (mode === 'pipe' && /\\[ \t]*$/.test(lines[k]));
    out += join ? ' ' : '\n';
  }
  return out;
}

function oracleMask(src, ranges, invert = false) {
  const keep = new Array(src.length);
  for (let i = 0; i < src.length; i++) keep[i] = invert;
  for (const r of ranges) for (let i = r[0]; i < r[1] && i < src.length; i++) keep[i] = !invert;
  let out = '';
  for (let i = 0; i < src.length; i++) out += keep[i] ? (src[i] === '\n' ? '\n' : ' ') : src[i];
  return out;
}

function oracleCodeView(src, ranges) {
  const out = oracleMask(src, ranges, true).split('');
  let from = 0;
  for (const [a, b] of [...ranges, [src.length, src.length]].sort((x, y) => x[0] - y[0])) {
    if (a > from && /[.,;:!?()]/.test(src.slice(from, a))) out.fill('\n', from, a);
    from = Math.max(from, b);
  }
  return out.join('');
}

function oracleCanonical(raw) {
  let text = '';
  const map = [];
  for (let i = 0; i < raw.length; i++) {
    const stripped = stripInvisible(raw[i]);
    if (!stripped) continue;
    const folded = foldConfusables(stripped.normalize('NFKC')).toLowerCase();
    for (let j = 0; j < folded.length; j++) {
      text += folded[j];
      map.push(i);
    }
  }
  return { text, map };
}

// Letters, clause punctuation, newlines, a zero-width space, a Cyrillic
// homoglyph, a ligature NFKC expands, fullwidth and a surrogate pair.
const ALPHABET = ['a', 'B', ' ', '\n', '\r', '.', ';', '(', '`', '​', 'о', 'ﬁ', 'Ｉ', '😀', 'İ'];
let seed = 586;
const rand = (n) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const misses = { mask: [], code: [], canon: [], join: [] };
// Line starts that do and do not continue prose: a YAML key, a numbered item, a quote, a backslash.
const LINES = [
  '',
  'see the docs',
  '  and more',
  'key: value',
  '1. item',
  '2) two',
  '"quoted',
  '# head',
  '  ### sub head',
  '####### seven',
  '#tag',
  '#',
  '##\r',
  '- item',
  'run \\',
  'x \\  ',
  '\t9 lives',
  'a:b',
  '(paren',
  // CRLF and a Unicode line separator: only `\n` ends a line.
  'note:\r',
  'Read it\r',
  'key:\u2028x',
  'x\r',
];
for (let t = 0; t < 4000; t++) {
  const src = Array.from({ length: rand(30) }, () => ALPHABET[rand(ALPHABET.length)]).join('');
  const ranges = Array.from({ length: rand(4) }, () => {
    const a = rand(src.length + 4) - 2;
    return [a, a + rand(12)];
  }).sort((x, y) => x[0] - y[0]);
  for (const invert of [false, true]) {
    if (maskRanges(src, ranges, invert) !== oracleMask(src, ranges, invert)) misses.mask.push([src, ranges, invert]);
  }
  if (codeView(src, ranges) !== oracleCodeView(src, ranges)) misses.code.push([src, ranges]);
  const got = canonicalWithMap(src);
  const want = oracleCanonical(src);
  if (got.text !== want.text || Array.from(got.map).join() !== want.map.join()) misses.canon.push(src);
}
for (let t = 0; t < 4000; t++) {
  const text = Array.from({ length: rand(8) }, () => LINES[rand(LINES.length)]).join('\n');
  for (const mode of ['prose', 'code', 'pipe']) {
    if (joinLines(text, mode) !== oracleJoin(text, mode)) misses.join.push([text, mode]);
  }
}
ok(
  'joinLines equals the split-and-join flow, in every mode',
  misses.join.length === 0,
  JSON.stringify(misses.join.slice(0, 3)),
);
ok('maskRanges equals the per-character mask', misses.mask.length === 0, JSON.stringify(misses.mask.slice(0, 3)));
ok('codeView equals the per-character code view', misses.code.length === 0, JSON.stringify(misses.code.slice(0, 3)));
ok(
  'canonicalWithMap equals per-character canonical text and offsets',
  misses.canon.length === 0,
  JSON.stringify(misses.canon.slice(0, 3)),
);

console.log(`\n  text-views: ${failures} failure(s)\n`);
process.exit(failures > 0 ? 1 : 0);
