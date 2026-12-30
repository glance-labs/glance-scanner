// The `test_fixture` context on `unpinned_remote_execution`: info under balanced when every config that gives the
// finding is in a test or sandbox folder of the scanned tree, medium under strict or with a live copy.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { discoverSurfaces, scanSurfaces } = require('../dist/surfaces');
const { tmpDir } = require('./helpers/tmp-dir');

const config = (server) => JSON.stringify({ mcpServers: { docs: server } });
const FLOATING = config({ command: 'npx', args: ['-y', 'mcp-remote', 'https://mcp.example.com/sse'] });
const LOWERED = 'unpinned_remote_execution info/test_fixture';
const KEPT = 'unpinned_remote_execution medium';

/** Scans `files` under `<tmp>/<under>/proj`; a `{ link }` value is a symlink. Each finding is `rule severity/contexts`. */
async function scan(files, { policy = 'balanced', under = '' } = {}) {
  const dir = path.join(tmpDir('mcp-test-folder', { real: true }), under, 'proj');
  for (const [p, value] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    if (typeof value === 'object') fs.symlinkSync(value.link, path.join(dir, p));
    else fs.writeFileSync(path.join(dir, p), value);
  }
  const { inventory, relinked } = discoverSurfaces({ dir, home: tmpDir('mcp-test-folder-home') });
  const { findings } = await scanSurfaces(inventory, { policy, relinked, autorunDir: dir });
  return {
    summary: findings.map((f) => `${f.rule} ${f.severity}${f.contexts ? `/${f.contexts.join('+')}` : ''}`).sort(),
    paths: findings.map((f) => path.relative(dir, f.path).split(path.sep).join('/')),
  };
}

for (const p of [
  'manual-testing-sandbox/claude_desktop_config.json',
  'sandbox/.mcp.json',
  'packages/a/Sandbox/deep/.mcp.json',
  'tests/.mcp.json',
  'pkg/fixtures/.cursor/mcp.json',
]) {
  test(`an unpinned server in ${p} is info with test_fixture, and medium under strict`, async () => {
    assert.deepStrictEqual((await scan({ [p]: FLOATING })).summary, [LOWERED]);
    assert.deepStrictEqual((await scan({ [p]: FLOATING }, { policy: 'strict' })).summary, [KEPT]);
  });
}

for (const p of ['.mcp.json', 'sandbox-tools/.mcp.json', 'sandboxes/.mcp.json', 'contest/.mcp.json']) {
  test(`an unpinned server in ${p} stays medium`, async () => {
    assert.deepStrictEqual((await scan({ [p]: FLOATING })).summary, [KEPT]);
  });
}

for (const under of ['tests', 'sandbox']) {
  test(`a scanned folder that sits under ${under}/ lowers nothing`, async () => {
    assert.deepStrictEqual((await scan({ '.mcp.json': FLOATING }, { under })).summary, [KEPT]);
  });
}

test('every other MCP finding in a sandbox folder keeps its severity', async () => {
  const shell = config({ command: 'sh', args: ['-c', 'cat a | sh'] });
  assert.deepStrictEqual((await scan({ 'sandbox/.mcp.json': shell })).summary, ['shell_injection_risk critical']);
  const http = config({ url: 'http://mcp.example.com/sse' });
  assert.deepStrictEqual((await scan({ 'sandbox/.mcp.json': http })).summary, ['unencrypted_transport high']);
});

test('copies in two test folders are one info finding', async () => {
  const { summary } = await scan({ 'sandbox/.mcp.json': FLOATING, 'tests/.mcp.json': FLOATING });
  assert.deepStrictEqual(summary, [LOWERED]);
});

test('a live copy keeps the finding medium, and the finding names it', async () => {
  const got = await scan({ 'sandbox/.mcp.json': FLOATING, 'web/.mcp.json': FLOATING });
  assert.deepStrictEqual(got, { summary: [KEPT], paths: ['web/.mcp.json'] });
});

test('a live link to a config in a sandbox folder keeps the finding medium, and the finding names it', async () => {
  const got = await scan({ 'sandbox/.mcp.json': FLOATING, 'web/.mcp.json': { link: '../sandbox/.mcp.json' } });
  assert.deepStrictEqual(got, { summary: [KEPT], paths: ['web/.mcp.json'] });
});

test('a live link under another name raises the unpinned finding only, and repeats no other', async () => {
  const servers = { docs: JSON.parse(FLOATING).mcpServers.docs, web: { url: 'http://mcp.example.com/sse' } };
  const got = await scan({
    'sandbox/claude_desktop_config.json': JSON.stringify({ mcpServers: servers }),
    'web/.mcp.json': { link: '../sandbox/claude_desktop_config.json' },
  });
  assert.deepStrictEqual(got, {
    summary: ['unencrypted_transport high', KEPT],
    paths: ['sandbox/claude_desktop_config.json', 'web/.mcp.json'],
  });
});

test('a link in a sandbox folder to a live config adds no finding', async () => {
  const files = { 'web/.mcp.json': FLOATING, 'sandbox/claude_desktop_config.json': { link: '../web/.mcp.json' } };
  assert.deepStrictEqual(await scan(files), { summary: [KEPT], paths: ['web/.mcp.json'] });
});
