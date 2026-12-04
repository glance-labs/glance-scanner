#!/usr/bin/env node
/**
 * Build step: load every package under detectors/ through the loader, which
 * validates it against schema/, and write the result to
 * dist/detectors/bundle.json. Any problem fails the build. The npm package
 * ships the bundle, not detectors/ or schema/.
 *
 *   node tools/detector-bundle.js [<packages dir> [<out file>]]
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { discover, packagesDir, bundleFile } = require(path.join(ROOT, 'dist', 'detectors', 'loader.js'));
const [source = packagesDir(), out = bundleFile()] = process.argv.slice(2);

const { packages, problems } = discover([source]);
if (problems.length || !packages.length) {
  console.error('detector bundle: refused');
  for (const p of problems) {
    console.error(`  ${p.package}${p.file ? ` / ${p.file}` : ''}${p.rule ? ` / rule ${p.rule}` : ''}: ${p.message}`);
  }
  if (!packages.length) console.error(`  no packages under ${source}`);
  process.exit(1);
}

const bundled = packages.map(({ rules, ...p }) => ({ ...p, rules: rules.map((c) => c.rule) }));
fs.writeFileSync(out, `${JSON.stringify({ packages: bundled })}\n`);
console.log(`detector bundle: ${bundled.length} package(s) -> ${path.relative(ROOT, out)}`);
