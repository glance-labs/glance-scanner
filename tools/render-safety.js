#!/usr/bin/env node
/**
 * Fail the build when a scanned-tree value is interpolated into output without
 * going through src/render-safe.ts.
 *
 * A grep: it reads text, not types, so a value renamed to `const p` and
 * interpolated as `${p}` slips past. It catches the shape every real instance
 * had, `${f.path}` in a template literal. If it ever fires falsely too often,
 * or misses something real, the fix is a branded `Unsafe<string>` type that
 * only render-safe can unwrap.
 *
 * To add a value: put its expression in TAINTED. To allow a line: make it call
 * a helper, or add it to ALLOW with a reason.
 */

const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');

// Expressions that carry a value read out of a tree we did not write.
const TAINTED = [
  'f.path',
  'f.evidence',
  'f.rule',
  'b.rule',
  'f.category',
  'b.category',
  'f.severity',
  'f.id',
  'finding.file',
  'finding.message',
  'finding.tool',
  'finding.severity',
  'w.message',
  // The list is the check's whole knowledge of what is hostile: a value
  // missing here is invisible, however obvious the shape.
  'finding.line',
  'finding.confidence',
  'finding.category',
  'finding.rules',
  'finding.tools',
  'finding.categories',
];

// Calling any of these IS the fix, so a line that calls one is fine.
const HELPERS = [
  'renderPath',
  'renderEvidence',
  'renderField',
  'escapeControls',
  'renderMessage',
  'fenceFor',
  'renderSourceLine',
];

// Files that define the helpers.
const SKIP_FILES = new Set(['render-safe.ts']);

// path -> reason. A line listed here is allowed; the reason is the point.
const ALLOW = new Map();

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

const problems = [];
let scanned = 0;

for (const file of walk(SRC)) {
  if (SKIP_FILES.has(path.basename(file))) continue;
  scanned++;
  const rel = path.relative(path.join(__dirname, '..'), file);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    const key = `${rel}:${i + 1}`;
    if (ALLOW.has(key)) return;
    // Only interpolation matters. An assignment or a comparison is not output.
    if (!line.includes('${')) return;
    const hit = TAINTED.find(
      (tok) => line.includes(`\${${tok}`) || line.includes(`\${${tok.split('.')[0]}.${tok.split('.')[1]}}`),
    );
    if (!hit) return;
    if (HELPERS.some((h) => line.includes(`${h}(`))) return;
    problems.push({ key, hit, text: line.trim() });
  });
}

console.log(`render safety: ${scanned} source file(s) checked`);

if (problems.length) {
  console.error('\nrender-safety check FAILED:');
  for (const p of problems) {
    console.error(`- ${p.key}: \`${p.hit}\` interpolated without a render-safe helper`);
    console.error(`    ${p.text}`);
  }
  console.error(
    '\nAny value derived from a scanned tree is escaped for the renderer it will\n' +
      'reach. Use src/render-safe.ts. See docs/agents/rendering.md\n' +
      'for why this rule exists and what the escape does NOT cover.',
  );
  process.exit(1);
}

console.log('  every scanned-tree interpolation goes through render-safe.');
