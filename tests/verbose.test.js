#!/usr/bin/env node
// --verbose, before the command: progress on stderr, the report on stdout untouched.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
const dir = tmpDir('verbose');
const surfaces = (...global) =>
  spawnSync(process.execPath, [CLI, ...global, 'surfaces', '--dir', dir, '--json'], {
    encoding: 'utf8',
    timeout: 30000,
  });

try {
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), 'Ordinary project instructions.\n');
  fs.writeFileSync(
    path.join(dir, '.mcp.json'),
    JSON.stringify({ mcpServers: { s: { command: 'node', env: { API_KEY: 'verbose-canary-value' } } } }),
  );

  const verbose = surfaces('--verbose');
  assert.doesNotThrow(() => JSON.parse(verbose.stdout), 'stdout stays one JSON document');
  assert.match(verbose.stderr, /\[verbose\] file discovered path=".*AGENTS\.md"/);
  assert.match(verbose.stderr, /\[verbose\] file scanned successfully path=".*AGENTS\.md".* duration_ms=/);
  assert.ok(!verbose.stderr.includes('verbose-canary-value'), 'verbose output never shows a scanned value');
  console.log('--verbose logs each file on stderr, keeps stdout parseable and shows no scanned value');

  assert.doesNotMatch(surfaces().stderr, /\[verbose\]/);
  console.log('without --verbose there are no progress lines');

  for (const [name, body] of [
    ['schema-2.json', '{"schema":2}'],
    ['malformed.json', '{not json'],
  ]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, body);
    const bad = spawnSync(process.execPath, [CLI, '--verbose', 'surfaces', '--inventory', file, '--json'], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(bad.status, 2, `${name}: ${bad.stderr}`);
    assert.equal(bad.stderr.match(/scan complete/g)?.length, 1, `${name}: scan complete once`);
  }
  console.log('a bad inventory still exits 2 and logs scan complete once');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

// A tool's output never reaches the log, only its size. The child builds the
// canary at runtime, so it appears in no logged argument either.
(async () => {
  const { ToolsOrchestrator } = require('../dist/tools-orchestrator');
  const logged = [];
  const tools = new ToolsOrchestrator((event, details) => logged.push(`${event} ${JSON.stringify(details)}`));
  const run = await tools.runCmd(process.execPath, ['-e', 'console.log("tool-" + "canary")']);
  assert.ok(run.output.includes('tool-canary'), 'the tool printed the canary');
  assert.ok(!logged.join('\n').includes('tool-canary'), 'verbose never echoes tool output');
  assert.match(logged.join('\n'), /exit .*"stdout_bytes":[1-9]/);
  console.log("verbose logs a tool's output size, never its output");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
