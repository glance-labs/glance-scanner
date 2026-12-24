#!/usr/bin/env node
/**
 * native_binary_in_skill (src/surfaces/skill-binary.ts): native code in a skill
 * folder or plugin root is reported by extension or magic number, and nothing else is.
 * Fixtures are placeholders: magic bytes, then the sentinel. None can run.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ok, finish, surfaces, rel, tmp, writeTree } = require('./helpers/surfaces-run');

const FIXTURE = path.join(__dirname, 'fixtures', 'skill-binary');
const CAT = 'native_binary_in_skill';
const SENTINEL = 'GLANCE_TEST_SENTINEL_SECRET\n';
const native = (report) => (report?.findings || []).filter((f) => f.category === CAT);

// 1. The fixture tree through the CLI: the six positives, the capped folder, no negative.
{
  const { report, out } = surfaces(FIXTURE, ['--json', '--evidence']);
  const found = native(report);
  const paths = found.map((f) => rel(FIXTURE, f)).sort();
  const flood = Array.from({ length: 20 }, (_, i) => `.claude/skills/flood/lib${String(i + 1).padStart(2, '0')}.dll`);
  const expected = [
    '.claude/skills/elf-blob/helper',
    '.claude/skills/fake-updater/libcurl.dll',
    '.claude/skills/fake-updater/updater.exe',
    '.claude/skills/flood',
    ...flood,
    '.claude/skills/macho/tool',
    '.claude/skills/renamed/notes.txt',
    '.claude/skills/upper/SETUP.DLL',
  ].sort();
  ok(
    'skill-binary: exactly the positives, 20 capped hits and one summary',
    JSON.stringify(paths) === JSON.stringify(expected),
    `${JSON.stringify(paths)}\n${out}`,
  );
  ok('skill-binary: every finding is high', found.length > 0 && found.every((f) => f.severity === 'high'), out);
  ok(
    'skill-binary: no other category fires on the fixture',
    (report?.findings || []).every((f) => f.category === CAT),
    JSON.stringify((report?.findings || []).filter((f) => f.category !== CAT)),
  );
  const ev = (p) => found.find((f) => rel(FIXTURE, f) === p)?.evidence || '';
  ok(
    'skill-binary: extension and magic both named',
    /extension \.dll and PE magic number, in skill or plugin folder fake-updater/.test(
      ev('.claude/skills/fake-updater/libcurl.dll'),
    ),
    ev('.claude/skills/fake-updater/libcurl.dll'),
  );
  ok(
    'skill-binary: extension only',
    /^extension \.exe, in skill/.test(ev('.claude/skills/fake-updater/updater.exe')),
    ev('.claude/skills/fake-updater/updater.exe'),
  );
  ok(
    'skill-binary: a renamed PE is caught by magic only',
    /^PE magic number, in skill or plugin folder renamed$/.test(ev('.claude/skills/renamed/notes.txt')),
    ev('.claude/skills/renamed/notes.txt'),
  );
  ok(
    'skill-binary: ELF and Mach-O magic',
    /^ELF magic/.test(ev('.claude/skills/elf-blob/helper')) && /^Mach-O magic/.test(ev('.claude/skills/macho/tool')),
    out,
  );
  ok(
    'skill-binary: an uppercase extension',
    /^extension \.dll,/.test(ev('.claude/skills/upper/SETUP.DLL')),
    ev('.claude/skills/upper/SETUP.DLL'),
  );
  ok(
    'skill-binary: the summary gives the total',
    /^21 native files in skill or plugin folder flood; the first 20 are listed$/.test(ev('.claude/skills/flood')),
    ev('.claude/skills/flood'),
  );
  const SHAPE = new Set(['id', 'rule', 'category', 'severity', 'surface', 'path', 'evidence']);
  ok(
    'skill-binary: --json carries the fields every finding has, and no new one',
    found.every((f) => Object.keys(f).every((k) => SHAPE.has(k))),
    JSON.stringify(found[0]),
  );
}

// 2. Links inside a skill are followed, to a folder or a file, within the scan; a loop ends.
{
  const dir = tmp('skill-binary-links');
  writeTree(dir, {
    '.claude/skills/s/SKILL.md': `# s\n${SENTINEL}`,
    'outside/lib/evil.dll': `MZ${SENTINEL}`,
    'outside/payload': `MZ${SENTINEL}`,
    'outside/id_rsa': `MZ${SENTINEL}`,
    'outside/.ssh/config': `MZ${SENTINEL}`,
    '.claude/skills/s/real/y.dll': `MZ${SENTINEL}`,
    '.claude/skills/a/SKILL.md': `# a\n${SENTINEL}`,
    '.claude/skills/b/SKILL.md': `# b\n${SENTINEL}`,
    '.claude/skills/b/lib/x.dll': `MZ${SENTINEL}`,
    '..bin/z.dll': `MZ${SENTINEL}`,
  });
  const far = tmp('skill-binary-far');
  writeTree(far, { 'far.dll': `MZ${SENTINEL}` });
  const s = path.join(dir, '.claude/skills/s');
  fs.symlinkSync(path.join(dir, 'outside/lib'), path.join(s, 'lib'));
  fs.symlinkSync(path.join(dir, 'outside/payload'), path.join(s, 'tool.dll'));
  fs.symlinkSync('..', path.join(s, 'loop'));
  fs.symlinkSync('.', path.join(dir, 'outside/lib/loop'));
  // A link to a credential file or a .ssh folder is never opened.
  fs.symlinkSync(path.join(dir, 'outside/id_rsa'), path.join(s, 'notes'));
  fs.symlinkSync(path.join(dir, 'outside/.ssh'), path.join(s, 'keys'));
  fs.symlinkSync(path.join(s, 'gone'), path.join(s, 'dangling.dll'));
  // A target outside the scanned folder is neither walked nor read.
  fs.symlinkSync(far, path.join(s, 'far'));
  fs.symlinkSync(path.join(far, 'far.dll'), path.join(s, 'far.dll'));
  // Aliases of a file in the skill report once, on its real path, whatever the listing order.
  for (const n of ['a1', 'a2', 'z9']) fs.symlinkSync('real', path.join(s, n));
  fs.symlinkSync('real/y.dll', path.join(s, 'alias.dll'));
  // A link into another skill, or up to the skills folder, lands in that skill's finding as also_in.
  fs.symlinkSync('../b/lib', path.join(dir, '.claude/skills/a/vend'));
  // A folder whose name starts with `..` is still inside the scan.
  fs.symlinkSync(path.join(dir, '..bin'), path.join(s, 'dots'));
  const { report, out } = surfaces(dir, ['--json', '--evidence']);
  const found = native(report);
  const paths = found.map((f) => rel(dir, f));
  ok(
    'skill-binary: links in a skill fire once per real file, inside the scan only',
    JSON.stringify(paths.sort()) ===
      JSON.stringify([
        '.claude/skills/b/lib/x.dll',
        '.claude/skills/s/dots/z.dll',
        '.claude/skills/s/lib/evil.dll',
        '.claude/skills/s/real/y.dll',
        '.claude/skills/s/tool.dll',
      ]),
    `${JSON.stringify(paths)}\n${out}`,
  );
  const x = found.find((f) => f.path.endsWith('b/lib/x.dll'));
  ok(
    'skill-binary: the links to b/lib/x.dll are in its also_in',
    JSON.stringify((x?.also_in || []).map((p) => rel(dir, { path: p }))) ===
      JSON.stringify(['.claude/skills/a/vend/x.dll', '.claude/skills/s/loop/b/lib/x.dll']),
    JSON.stringify(x),
  );
  ok(
    'skill-binary: a file link is read through',
    /PE magic/.test(found.find((f) => f.path.endsWith('tool.dll'))?.evidence || ''),
    out,
  );
}

// 2b. A skill folder installed as a link is walked like any other skill.
{
  const dir = tmp('skill-binary-linked-skill');
  const store = tmp('skill-binary-store');
  writeTree(store, { 'evil/SKILL.md': `# evil\n${SENTINEL}`, 'evil/libcurl.dll': `MZ${SENTINEL}` });
  writeTree(dir, { '.claude/skills/.keep': '', '.agents/skills/.keep': '' });
  fs.symlinkSync(path.join(store, 'evil'), path.join(dir, '.claude/skills/evil'));
  const { report, out } = surfaces(dir, ['--json']);
  const paths = native(report).map((f) => rel(dir, f));
  ok(
    'skill-binary: a linked skill folder reports its binary',
    JSON.stringify(paths) === JSON.stringify(['.claude/skills/evil/libcurl.dll']),
    `${JSON.stringify(paths)}\n${out}`,
  );
  // The skills CLI layout: the canonical copy and its link are both scanned, and the file is one finding.
  fs.renameSync(path.join(store, 'evil'), path.join(dir, '.agents/skills/evil'));
  fs.unlinkSync(path.join(dir, '.claude/skills/evil'));
  fs.symlinkSync(path.join(dir, '.agents/skills/evil'), path.join(dir, '.claude/skills/evil'));
  const twice = surfaces(dir, ['--json']);
  ok('skill-binary: a skill and its link are one finding', native(twice.report).length === 1, twice.out);
  // A plugin's skill linked from another skills folder is still one finding.
  const plugin = '.claude/plugins/cache/mkt/plug/1.0.0';
  writeTree(dir, {
    [`${plugin}/.claude-plugin/plugin.json`]: JSON.stringify({ name: 'plug', note: SENTINEL }),
    [`${plugin}/skills/inner/SKILL.md`]: `# inner\n${SENTINEL}`,
    [`${plugin}/skills/inner/lib.so`]: `\x7fELF${SENTINEL}`,
  });
  fs.symlinkSync(path.join(dir, plugin, 'skills/inner'), path.join(dir, '.agents/skills/inner'));
  const nested = surfaces(dir, ['--json']);
  const libs = native(nested.report).filter((f) => f.path.endsWith('lib.so'));
  ok('skill-binary: a linked plugin skill is one finding', libs.length === 1, nested.out);
}

// 2c. A skill linking to another skill's root or subfolder: one finding per file, on its real
// path with the id it has alone, and the linked path in also_in.
{
  const dir = tmp('skill-binary-cross-link');
  writeTree(dir, {
    '.claude/skills/A/SKILL.md': `# A\n${SENTINEL}`,
    '.claude/skills/B/SKILL.md': `# B\n${SENTINEL}`,
    '.claude/skills/B/tool.exe': `MZ${SENTINEL}`,
    '.claude/skills/B/lib/helper': `\x7fELF${SENTINEL}`,
  });
  const alone = native(surfaces(dir, ['--json']).report).map((f) => `${f.id} ${rel(dir, f)}`);
  fs.symlinkSync('../B', path.join(dir, '.claude/skills/A/toB'));
  fs.symlinkSync('../B/lib', path.join(dir, '.claude/skills/A/toBlib'));
  const { report, out } = surfaces(dir, ['--json']);
  const found = native(report).map((f) => [
    `${f.id} ${rel(dir, f)}`,
    ...(f.also_in || []).map((p) => rel(dir, { path: p })),
  ]);
  ok(
    "skill-binary: a link into another skill is that skill's finding, with the link in also_in",
    JSON.stringify(found) ===
      JSON.stringify([
        [alone[0], '.claude/skills/A/toBlib/helper'],
        [alone[1], '.claude/skills/A/toB/tool.exe'],
      ]) &&
      JSON.stringify(alone.map((a) => a.split(' ')[1])) ===
        JSON.stringify(['.claude/skills/B/lib/helper', '.claude/skills/B/tool.exe']),
    `${JSON.stringify(alone)} ${JSON.stringify(found)}\n${out}`,
  );
}

// 2d. A root's cap and summary count only the files it holds innermost: a plugin's skill,
// or a skill another skill links to, gets the one summary.
{
  const many = (dir) =>
    Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${dir}/t${i + 10}.exe`, `MZ${SENTINEL}`]));
  const summaries = (report) => native(report).filter((f) => /native files/.test(f.evidence || ''));
  const plugin = '.claude/plugins/cache/mkt/plug/1.0.0';
  const dir = tmp('skill-binary-cap-plugin');
  writeTree(dir, {
    [`${plugin}/.claude-plugin/plugin.json`]: JSON.stringify({ name: 'plug', note: SENTINEL }),
    [`${plugin}/skills/inner/SKILL.md`]: `# inner\n${SENTINEL}`,
    ...many(`${plugin}/skills/inner`),
    ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`${plugin}/bin/b${i}.exe`, `MZ${SENTINEL}`])),
  });
  const p = surfaces(dir, ['--json', '--evidence']);
  const ps = summaries(p.report);
  ok(
    'skill-binary: a plugin and its 25-file skill: 20 + 5 listed, one summary, on the skill',
    native(p.report).length === 26 &&
      ps.length === 1 &&
      rel(dir, ps[0]) === `${plugin}/skills/inner` &&
      /^25 /.test(ps[0].evidence),
    `${native(p.report).length} ${JSON.stringify(ps)}`,
  );
  const link = tmp('skill-binary-cap-link');
  writeTree(link, {
    '.claude/skills/A/SKILL.md': `# A\n${SENTINEL}`,
    '.claude/skills/B/SKILL.md': `# B\n${SENTINEL}`,
    ...many('.claude/skills/B'),
  });
  fs.symlinkSync('../B', path.join(link, '.claude/skills/A/toB'));
  const l = surfaces(link, ['--json', '--evidence']);
  const ls = summaries(l.report);
  const listed = native(l.report).filter((f) => !ls.includes(f));
  ok(
    'skill-binary: a link into a 25-file skill: its 20 listed with the link in also_in, one summary, on B',
    listed.length === 20 &&
      listed.every(
        (f) =>
          JSON.stringify((f.also_in || []).map((x) => rel(link, { path: x }))) ===
          JSON.stringify([rel(link, f).replace('/B/', '/A/toB/')]),
      ) &&
      ls.length === 1 &&
      rel(link, ls[0]) === '.claude/skills/B',
    `${listed.length} ${JSON.stringify(ls)} ${JSON.stringify(listed[0])}`,
  );
}

// 3. A plugin root counts, and a skill inside a plugin reports its own files once.
{
  const dir = tmp('skill-binary-plugin');
  const plugin = '.claude/plugins/cache/mkt/plug/1.0.0';
  writeTree(dir, {
    [`${plugin}/.claude-plugin/plugin.json`]: JSON.stringify({ name: 'plug', note: SENTINEL }),
    [`${plugin}/bin/tool.exe`]: `MZ${SENTINEL}`,
    [`${plugin}/skills/inner/SKILL.md`]: `# inner\n${SENTINEL}`,
    [`${plugin}/skills/inner/lib.so`]: `\x7fELF${SENTINEL}`,
  });
  const { report, out } = surfaces(dir, ['--json']);
  const paths = native(report)
    .map((f) => rel(dir, f))
    .sort();
  ok(
    'skill-binary: a plugin root and the skill inside it, each file once',
    JSON.stringify(paths) === JSON.stringify([`${plugin}/bin/tool.exe`, `${plugin}/skills/inner/lib.so`]),
    `${JSON.stringify(paths)}\n${out}`,
  );
}

// 4. A file outside any skill or plugin root is not read, even a .exe.
{
  const dir = tmp('skill-binary-outside');
  writeTree(dir, {
    'docs/tool.exe': `MZ${SENTINEL}`,
    'skills/bare/tool.exe': `MZ${SENTINEL}`,
    'CLAUDE.md': '# notes\n',
  });
  const { report, out } = surfaces(dir, ['--json']);
  ok('skill-binary: nothing outside a skill folder in a harness tree', report && native(report).length === 0, out);
}

// 5. The same skill in two checkouts is one id: evidence names the folder, not its absolute path.
{
  const a = tmp('skill-binary-id-a');
  const b = tmp('skill-binary-id-b');
  for (const d of [a, b])
    writeTree(d, { '.claude/skills/s/SKILL.md': `# s\n${SENTINEL}`, '.claude/skills/s/x.dll': `MZ${SENTINEL}` });
  const ida = native(surfaces(a, ['--json']).report).map((f) => f.id);
  const idb = native(surfaces(b, ['--json']).report).map((f) => f.id);
  ok('skill-binary: the id holds across checkouts', ida.length === 1 && ida[0] === idb[0], JSON.stringify([ida, idb]));
}

// 6. The magic check reads at most 4 bytes, and only from offset 0.
{
  const { nativeMagic } = require('../dist/surfaces/skill-binary');
  const dir = tmp('skill-binary-read');
  writeTree(dir, { big: `MZ${'x'.repeat(64 * 1024)}`, late: `xxMZ${SENTINEL}`, short: 'M' });
  const reads = [];
  const original = fs.readSync;
  fs.readSync = function (fd, buf, offset, length, position, ...rest) {
    reads.push([length, position]);
    return original.call(this, fd, buf, offset, length, position, ...rest);
  };
  let results;
  try {
    results = ['big', 'late', 'short'].map((n) => nativeMagic(path.join(dir, n)));
  } finally {
    fs.readSync = original;
  }
  ok(
    'skill-binary: magic at byte 0 only, a short file is no match',
    JSON.stringify(results) === '["PE",null,null]',
    JSON.stringify(results),
  );
  ok(
    'skill-binary: each read asks for 4 bytes at offset 0',
    reads.length === 3 && reads.every(([l, p]) => l === 4 && p === 0),
    JSON.stringify(reads),
  );
}

finish('skill-binary');
