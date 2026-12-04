// An empty MCP config holds no servers,
// so it does not make the scan incomplete. A config with text that does not
// parse still does (docs/adr/0007-incomplete-scan-exits-2.md).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');

/** Run `surfaces` with HOME pointed at `home`, so nothing on this machine is read. */
function run(dir, home, extra = []) {
  const r = spawnSync('node', [CLI, 'surfaces', '--dir', dir, ...extra], {
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: '', LOCALAPPDATA: '' },
  });
  const incomplete = (r.stderr || '').split('\n').filter((l) => l.startsWith('scan incomplete'));
  return { status: r.status, incomplete, out: `${r.stdout}${r.stderr}` };
}

/** A project folder with `rel` holding `text`, scanned with an empty home. */
function scanWith(rel, text) {
  const dir = tmpDir('empty-mcp', { real: true });
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return run(dir, tmpDir('empty-mcp-home', { real: true }));
}

// Every MCP config name the directory walk reads (MCP_CONFIGS in
// src/surfaces/discover.ts), at a path where it is read as one, plus the
// paths the auto-run checks read (HOOK_FILES and MCP_FILES in
// src/surfaces/autorun.ts) and the TOML and YAML harness configs.
const LOCATIONS = [
  '.mcp.json',
  '.cursor/mcp.json',
  '.vscode/mcp.json',
  '.pi/mcp.json',
  'mcp_servers.json',
  'mcp_config.json',
  'claude_desktop_config.json',
  'settings.json',
  'settings.local.json',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.gemini/settings.json',
  '.claude.json',
  'opencode.json',
  'opencode.jsonc',
  'gemini-extension.json',
  '.codex/config.toml',
  '.hermes/config.yaml',
];

for (const rel of LOCATIONS) {
  test(`a 0-byte ${rel} gives exit 0 and no scan incomplete line`, () => {
    const r = scanWith(rel, '');
    assert.deepStrictEqual(r.incomplete, [], r.out);
    assert.strictEqual(r.status, 0, r.out);
  });
}

test('a whitespace-only mcp_config.json counts as empty: exit 0, no scan incomplete line', () => {
  const r = scanWith('mcp_config.json', ' \n\t\r\n');
  assert.deepStrictEqual(r.incomplete, [], r.out);
  assert.strictEqual(r.status, 0, r.out);
});

test('a whitespace-only .claude/settings.json counts as empty: exit 0, no scan incomplete line', () => {
  const r = scanWith('.claude/settings.json', '\n\n  \n');
  assert.deepStrictEqual(r.incomplete, [], r.out);
  assert.strictEqual(r.status, 0, r.out);
});

for (const rel of ['mcp_config.json', '.mcp.json', '.claude/settings.json', 'opencode.jsonc']) {
  test(`regression: ${rel} holding "{" still gives scan incomplete and exit 2`, () => {
    const r = scanWith(rel, '{');
    assert.ok(
      r.incomplete.some((l) => l.startsWith('scan incomplete: unparsed') && l.endsWith(rel)),
      r.out,
    );
    assert.strictEqual(r.status, 2, r.out);
  });
}

test('the reported path: a 0-byte ~/.gemini/config/mcp_config.json with --scan-global-common-paths', () => {
  const home = tmpDir('empty-mcp-global-home', { real: true });
  const file = path.join(home, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '');
  const r = run(tmpDir('empty-mcp-global', { real: true }), home, ['--scan-global-common-paths']);
  assert.deepStrictEqual(r.incomplete, [], r.out);
  assert.strictEqual(r.status, 0, r.out);
});

test('regression: ~/.gemini/config/mcp_config.json holding "{" still gives scan incomplete and exit 2', () => {
  const home = tmpDir('empty-mcp-global-home', { real: true });
  const file = path.join(home, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{');
  const r = run(tmpDir('empty-mcp-global', { real: true }), home, ['--scan-global-common-paths']);
  assert.deepStrictEqual(r.incomplete, [`scan incomplete: unparsed MCP config: ${file}`], r.out);
  assert.strictEqual(r.status, 2, r.out);
});
