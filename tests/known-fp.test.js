// Scans each known false positive (tests/fixtures/known-fp/README.md) as `surfaces --dir` does. On the file an
// entry names, the scan may report only a rule in `expected`, or at info with the `info` context. On a `todo`
// entry it still reports. A `fill` entry is completed in a temp copy, so no key-shaped string is committed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { discoverSurfaces, scanSurfaces, resolvePolicy } = require('../dist/surfaces');
const { tmpDir } = require('./helpers/tmp-dir');

const ROOT = path.join(__dirname, 'fixtures', 'known-fp');
const entries = JSON.parse(fs.readFileSync(path.join(ROOT, 'entries.json'), 'utf8'));

function filled(e) {
  const dir = tmpDir(`known-fp-${e.id}`, { real: true });
  fs.cpSync(path.join(ROOT, e.id), dir, { recursive: true });
  const file = path.join(dir, e.path);
  let text = fs.readFileSync(file, 'utf8');
  for (const [marker, value] of Object.entries(e.fill)) text = text.split(marker).join(value);
  fs.writeFileSync(file, text);
  return dir;
}

async function scan(dir) {
  const discovery = discoverSurfaces({ dir });
  return scanSurfaces(discovery.inventory, {
    policy: resolvePolicy('balanced', {}).policy,
    configScanRoots: [discovery.dir],
    autorunDir: discovery.dir,
    autorunPlugins: discovery.plugin_configs,
  });
}

for (const e of entries) {
  const where = `${e.repo}@${e.commit.slice(0, 12)} ${e.path}${e.line ? `:${e.line}` : ''}`;
  test(`${e.id}: the scanner reports no false positive on ${where}`, { todo: e.todo }, async () => {
    const dir = e.fill ? filled(e) : path.join(ROOT, e.id);
    const file = path.join(dir, e.path);
    assert.ok(fs.existsSync(file), `missing excerpt ${e.id}/${e.path}`);
    const report = await scan(dir);
    assert.ok(!(report.unscanned_files || []).includes(file), `${e.path} was not scanned`);
    const fired = report.findings.filter(
      (f) =>
        path.resolve(f.path) === file &&
        !e.expected?.includes(f.rule) &&
        !(e.info && f.severity === 'info' && f.contexts?.join() === e.info),
    );
    assert.deepStrictEqual(
      fired.map((f) => `${f.severity} ${f.rule}${f.line ? ` line ${f.line}` : ''}`),
      [],
      e.why,
    );
  });
}
