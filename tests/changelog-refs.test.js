#!/usr/bin/env node
/**
 * CHANGELOG.md must not cite issue or PR numbers. PKCS#8 and a backticked
 * fixture name such as `#16` are not refs.
 */
const fs = require('node:fs');
const path = require('node:path');

const text = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf8');
const stripped = text.replace(/PKCS#\d+/g, '').replace(/`#\d+`/g, '');
const refs = stripped.match(/#\d+/g) || [];

if (refs.length) {
  console.error(`CHANGELOG.md has ${refs.length} issue or PR ref(s): ${refs.join(', ')}`);
  process.exit(1);
}
console.log('CHANGELOG.md has no issue or PR refs');
