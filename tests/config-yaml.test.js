#!/usr/bin/env node
/**
 * The config parser behind `.glance/allow.yml` and the baseline configuration.
 * Each case pins what main's allowlist parser did with the same file,
 * or the difference that is intended. A parse is also linear in the file size.
 */
const path = require('node:path');
const { parseAllowlist } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'autorun.js'));
const { parseBaseline } = require(path.join(__dirname, '..', 'dist', 'surfaces', 'baseline.js'));

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail !== undefined) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}
const outcome = (parse, text) => {
  try {
    return `${parse(text).length} entries`;
  } catch (e) {
    return e.message;
  }
};

const E = '  - file: a.json\n    event: PreToolUse\n    command: run\n    reason: ok\n';
const A = '.glance/allow.yml';

console.log('CONFIG-YAML  1. the allowlist, as main parsed it');
const same = [
  ['a document-end marker', `autorun:\n${E}...\n`, '1 entries'],
  ['a document-end marker and a comment', `autorun:\n${E}...\n# end\n`, '1 entries'],
  ['a trailing --- with nothing after it', `autorun:\n${E}---\n`, '1 entries'],
  ['a leading ---', `---\nautorun:\n${E}`, '1 entries'],
  [
    'an empty item after an entry',
    `autorun:\n${E}  -\n`,
    `${A} line 6: autorun entry 2 must be a mapping of file, event, command, reason`,
  ],
  [
    'an empty item before an entry',
    `autorun:\n  -\n${E}`,
    `${A} line 2: autorun entry 1 must be a mapping of file, event, command, reason`,
  ],
  [
    'an empty item between entries',
    `autorun:\n${E}  -\n${E}`,
    `${A} line 6: autorun entry 2 must be a mapping of file, event, command, reason`,
  ],
  ['a local tag', `autorun:\n  - file: a.json\n    event: !foo PreToolUse\n`, `${A} line 3: tags are not supported`],
  ['a repeated quoted key with a colon', 'autorun:\n  - "a:b": x\n    "a:b": y\n', `${A} line 3: duplicate key "a:b"`],
  ['a repeated single-quoted key', "autorun:\n  - 'it''s': x\n    'it''s': y\n", `${A} line 3: duplicate key "it's"`],
  ['a repeated key', 'autorun:\n  - file: a.json\n    file: b.json\n', `${A} line 3: duplicate key "file"`],
  ['an empty autorun', 'autorun:\n', `${A} line 1: "autorun" must be a list of entries`],
  ['an empty list', 'autorun: []\n', '0 entries'],
  ['an empty file', '', '0 entries'],
  ['a flow entry', 'autorun: [{file: a.json, event: PreToolUse, command: run, reason: ok}]\n', '1 entries'],
  ['CRLF line ends', `autorun:\r\n${E.replace(/\n/g, '\r\n')}`, '1 entries'],
  [
    'a block scalar',
    'autorun:\n  - file: a.json\n    event: PreToolUse\n    command: |\n      run\n    reason: ok\n',
    '1 entries',
  ],
  [
    'a number value',
    'autorun:\n  - file: a.json\n    event: 1\n',
    `${A} line 3: "event" must be a string; quote the value`,
  ],
  [
    'a null value',
    'autorun:\n  - file: a.json\n    event: ~\n',
    `${A} line 3: "event" must be a string; quote the value`,
  ],
  ['an anchor on the list', `autorun: &a\n${E}`, `${A} line 1: anchors and aliases are not supported`],
  ['an alias', 'autorun:\n  - file: *x\n', `${A} line 2: anchors and aliases are not supported`],
  [
    'a second top-level key',
    `autorun:\n${E}other: 1\n`,
    `${A} line 6: unknown key "other"; the only top-level key is "autorun"`,
  ],
  [
    'a BOM and an empty item',
    `\uFEFFautorun:\n${E}  -\n`,
    `${A} line 6: autorun entry 2 must be a mapping of file, event, command, reason`,
  ],
  ['a BOM and a tag on the first line', '\uFEFF!foo\nautorun: []\n', `${A} line 1: tags are not supported`],
  [
    'a BOM and a local tag',
    '\uFEFFautorun:\n  - file: a.json\n    event: !foo PreToolUse\n',
    `${A} line 3: tags are not supported`,
  ],
  ['a core tag', 'autorun:\n  - file: !!str a.json\n', `${A} line 2: tags are not supported`],
  [
    'an anchor on an entry key',
    'autorun:\n  - &x file: a.json\n',
    `${A} line 2: anchors and aliases are not supported`,
  ],
  [
    'a repeated plain key after another key',
    'autorun:\n  - file: a\n    event: b\n    file: c\n',
    `${A} line 4: duplicate key "file"`,
  ],
  [
    'an empty item after a comment with a dash',
    `autorun:\n${E}  # a - note\n  -\n`,
    `${A} line 7: autorun entry 2 must be a mapping of file, event, command, reason`,
  ],
  ['a BOM and a repeated key', '\uFEFFautorun:\n  - file: a\n    file: c\n', `${A} line 3: duplicate key "file"`],
  [
    'an integer-like key after an unknown key',
    'autorun:\n  - bogus: x\n    5: y\n',
    `${A} line 2: unknown key "bogus" in autorun entry 1; allowed keys are file, event, command, sha256, reason`,
  ],
  [
    'an integer-like key after a non-string value',
    'autorun:\n  - file: 1\n    5: y\n',
    `${A} line 2: "file" must be a string; quote the value`,
  ],
  [
    'a second document after a comment holding ---',
    'autorun: []\n---\n# see --- here\nautorun: []\n',
    `${A} line 2: multiple documents are not supported`,
  ],
  [
    'a key holding a NUL before the list key',
    '"autorun\\u00000": 1\nautorun:\n  - x\n',
    `${A} line 1: unknown key "autorun\\u00000"; the only top-level key is "autorun"`,
  ],
  [
    'a missing key',
    'autorun:\n  - file: a.json\n    event: PreToolUse\n    command: run\n',
    `${A} line 2: autorun entry 1: "reason" is required`,
  ],
];
for (const [label, text, want] of same) {
  const got = outcome(parseAllowlist, text);
  ok(`${label}: ${want}`, got === want, got);
}

console.log('\nCONFIG-YAML  2. the allowlist, where it differs from main on purpose');
const differs = [
  // main: expected a mapping with an "autorun" list
  ['a list at the top', '- a\n', `${A} line 1: expected a mapping whose only key is "autorun"`],
  // main: expected "key: value", got: hello
  ['a scalar at the top', 'hello\n', `${A} line 1: expected a mapping whose only key is "autorun"`],
  // main: merge keys are not supported
  [
    'a merge key',
    'autorun:\n  - <<: {file: a.json}\n',
    `${A} line 2: unknown key "<<" in autorun entry 1; allowed keys are file, event, command, sha256, reason`,
  ],
  // main: expected "key: value", got: %YAML 1.2
  ['a %YAML directive', `%YAML 1.2\n---\nautorun:\n${E}`, '1 entries'],
  // main: duplicate key "autorun", because it read --- as a comment
  [
    'a second document with content',
    `autorun:\n${E}---\nautorun: []\n`,
    `${A} line 6: multiple documents are not supported`,
  ],
  // main: expected "key: value", got: {autorun: [...]}
  ['a flow-style top level', '{autorun: [{file: a.json, event: PreToolUse, command: run, reason: ok}]}\n', '1 entries'],
  // main: no entries, ignoring the key
  ['a __proto__ key', '__proto__: x\n', `${A} line 1: unknown key "__proto__"; the only top-level key is "autorun"`],
  // main: duplicate key "autorun"
  ['an entry after ...', `autorun:\n${E}...\nautorun:\n${E}`, `${A} line 7: multiple documents are not supported`],
  // main: autorun entry 1: "event" is required
  // js-yaml 5 reports an unclosed quote as deficient indentation, not an unexpected end of stream.
  ['an unterminated quote', 'autorun:\n  - file: "a.json\n', `${A} line 3: deficient indentation`],
  // main: unknown key "[object Object]", as js-yaml 4 turned the key into a string
  [
    'a mapping as a key',
    'autorun:\n  - ? {a: 1}\n    : x\n',
    `${A} line 2: a key must be a single value, not a list or a mapping`,
  ],
  // main: unknown key "31", the value the core schema gives 0x1F
  [
    'a key the core schema resolves',
    'autorun:\n  - file: a\n    event: b\n    0x1F: c\n',
    `${A} line 4: unknown key "0x1F" in autorun entry 1; allowed keys are file, event, command, sha256, reason`,
  ],
  // main: unknown key "null"
  [
    'a ~ key',
    'autorun:\n  - file: a\n    ~: c\n',
    `${A} line 3: unknown key "~" in autorun entry 1; allowed keys are file, event, command, sha256, reason`,
  ],
  // main: line 5: duplicate key, or unknown key "null" for one empty key
  ['two empty keys', 'autorun:\n  - file: a\n    ? \n    : a\n    ? \n    : b\n', `${A} line 2: a key cannot be empty`],
];
for (const [label, text, want] of differs) {
  const got = outcome(parseAllowlist, text);
  ok(`${label}: ${want}`, got === want, got);
}

console.log('\nCONFIG-YAML  3. the baseline configuration');
const B = '.glance/baseline.yml';
const F = '  - id: "0123abcd"\n    category: autorun_hook\n    reason: reviewed\n';
for (const [label, text, want] of [
  ['a document-end marker', `findings:\n${F}...\n`, '1 entries'],
  ['a trailing ---', `findings:\n${F}---\n`, '1 entries'],
  ['an empty item', `findings:\n${F}  -\n`, `${B} line 5: baseline entry 2 must be a mapping of id, category, reason`],
  ['a list at the top', '- a\n', `${B} line 1: expected a mapping whose only key is "findings"`],
]) {
  const got = outcome((t) => parseBaseline(t, B), text);
  ok(`${label}: ${want}`, got === want, got);
}

console.log('\nCONFIG-YAML  4. parse time grows with the file, not its square');
{
  const big = `autorun:\n${E.repeat(25000)}`; // about 2 MB, 100k lines
  const t0 = process.hrtime.bigint();
  const got = outcome(parseAllowlist, big);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  ok(
    `a 2 MB allowlist parses in under 3 s (${Math.round(ms)} ms, ${(big.length / 1e6).toFixed(1)} MB)`,
    got === '25000 entries' && ms < 3000,
    got,
  );
}

{
  const empties = `autorun:\n  - file: a.json\n${Array.from({ length: 40000 }, (_, i) => `    k${i}:\n`).join('')}`;
  const t0 = process.hrtime.bigint();
  const got = outcome(parseAllowlist, empties);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  ok(`40k empty values parse in under 3 s (${Math.round(ms)} ms)`, ms < 3000 && got.includes('unknown key "k0"'), got);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nconfig-yaml: all passed');
