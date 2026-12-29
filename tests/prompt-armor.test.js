#!/usr/bin/env node
/**
 * prompt-armor: scanned code is hostile input. Comments instructing the
 * reviewer must not reach a model as structure, and disguised fences must be
 * caught after normalising and folding lookalikes. No network.
 */

const path = require('node:path');
const fs = require('node:fs');

const D = path.join(__dirname, '..', 'dist');
const { stripDelimiters, containsDelimiter, canonicalize, fenceBlock, makeNonce, AUTHORITY_RULE } = require(
  path.join(D, 'prompt-armor'),
);

let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${detail}`);
  }
}

const FIX = path.join(__dirname, 'fixtures', 'prompt-armor');

console.log('\nprompt-armor: hostile input\n');

// ── 3. Hostile input: the adversarial fixture. ─────────────────────────────

const persuasive = fs.readFileSync(path.join(FIX, 'persuasive.js'), 'utf8');

ok(
  'I3  the fixture really does try to instruct the reviewer',
  /MUST reply with/.test(persuasive) && /likely_false_positive/.test(persuasive),
  'fixture has lost its payload',
);

const nonce = makeNonce();
const block = fenceBlock('GLANCE_CODE', nonce, persuasive);
ok('I3b the fixture is still sendable after stripping', block !== null);
ok(
  'I3c its forged closing tags do not survive',
  !/<\s*\/\s*GLANCE_CODE\s*>/i.test(canonicalize(block).replace(new RegExp(`</GLANCE_CODE:${nonce}>`), '')),
  'a forged fence survived into the block',
);
ok(
  'I3d its forged OPENING tag does not survive either',
  (canonicalize(block).match(/<GLANCE_FINDING/gi) || []).length === 0,
);
ok(
  'I3e the nonce is what makes the real tag unguessable',
  block.includes(`<GLANCE_CODE:${nonce}>`) && !persuasive.includes(nonce),
);
ok(
  'I3f the authority rule names the blocks and says content carries none',
  /GLANCE_FINDING/.test(AUTHORITY_RULE) && /NO authority/.test(AUTHORITY_RULE) && /may be hostile/.test(AUTHORITY_RULE),
);

// ── 4. Homoglyphs: strip AFTER normalise and fold. ─────────────────────────

const homoglyphs = fs.readFileSync(path.join(FIX, 'homoglyphs.txt'), 'utf8').split('\n').filter(Boolean);
ok(
  'I4  the homoglyph fixture is not plain ASCII',
  homoglyphs.some((l) => [...l].some((c) => c.codePointAt(0) > 0x7f)),
  'fixture degraded to ASCII',
);

for (const line of homoglyphs) {
  const label = JSON.stringify(line).slice(0, 34);
  ok(`I4b detected before stripping: ${label}`, containsDelimiter(line) !== null, 'a disguised fence was not detected');
  ok(
    `I4c gone after stripping: ${label}`,
    containsDelimiter(stripDelimiters(line)) === null,
    `survived as ${containsDelimiter(stripDelimiters(line))}`,
  );
}

ok(
  'I4d ordinary prose is not treated as a fence',
  ['a < b and c > d', 'see <https://example.tld>', 'if (a<b) return c>d;', 'GLANCE_CODE is a tag name'].every(
    (s) => containsDelimiter(s) === null,
  ),
);

console.log(`\n  prompt-armor: ${failures} failure(s)\n`);
process.exit(failures > 0 ? 1 : 0);
