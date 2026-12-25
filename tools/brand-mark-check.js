#!/usr/bin/env node
/**
 * Fails when src/brand.ts and glance-guard no longer spell the brand mark the
 * same way. Each repo keeps its own copy, and this is the only thing that
 * compares them.
 *
 *   node tools/brand-mark-check.js
 *
 * Reads glance-guard's src/reason.rs from the public repo on main and keeps
 * only its MARK constant: nothing is written, so no guard source enters this
 * repo (docs/agents/boundary.md). The brand-mark workflow runs it; the test
 * suite cannot, because tests never touch the network.
 */
const fs = require('node:fs');
const path = require('node:path');

const GUARD_MARK_SOURCE = 'https://raw.githubusercontent.com/glance-labs/glance-guard/main/src/reason.rs';
const BRAND = path.join(__dirname, '../src/brand.ts');

// Compare code points, not spelling: either side may write the mark as a
// literal emoji instead of \u{...} and still hold the same mark.
function codePoints(literal) {
  const text = literal.replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)));
  return [...text].map((ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase()}`).join(' ');
}

function markOf(source, pattern, where) {
  const found = source.match(pattern);
  if (!found) throw new Error(`no MARK constant in ${where}`);
  return codePoints(found[1]);
}

async function guardMark() {
  const res = await fetch(GUARD_MARK_SOURCE);
  if (!res.ok) throw new Error(`fetch ${GUARD_MARK_SOURCE}: ${res.status}`);
  // MARK: anchored, so MARK_DENY does not match it.
  return markOf(await res.text(), /^const MARK: &str = "([^"]*)";/m, GUARD_MARK_SOURCE);
}

async function main() {
  const scanner = markOf(fs.readFileSync(BRAND, 'utf8'), /^export const MARK = '([^']*)';/m, 'src/brand.ts');
  const guard = await guardMark();

  if (scanner !== guard) {
    console.error('::error file=src/brand.ts::The brand mark differs from glance-guard. Change both copies together.');
    console.error(`  src/brand.ts MARK   ${scanner}`);
    console.error(`  glance-guard MARK   ${guard}`);
    // Set the code, never process.exit: that aborts the fetch mid-flight and
    // libuv asserts instead of returning it.
    process.exitCode = 1;
    return;
  }
  console.log(`brand mark matches glance-guard: ${scanner}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
