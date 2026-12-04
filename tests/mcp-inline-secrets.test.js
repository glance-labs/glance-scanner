#!/usr/bin/env node
// `secret_in_config` reads every place an MCP config holds a literal value: env,
// headers, args and url. The report names where a secret sits, never the
// secret. Tokens are generated at runtime.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const { scanSurfaces, discoverSurfaces } = require('../dist/surfaces');

let fail = 0;
function ok(label, cond, detail) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${cond || !detail ? '' : `  ${detail}`}`);
  if (!cond) fail++;
}

const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const token = () => `ghp_${Array.from({ length: 36 }, () => B62[crypto.randomInt(62)]).join('')}`;
const inHeader = token(),
  inArg = token(),
  inUrl = token();

const dir = tmpDir('mcp-inline');
fs.writeFileSync(
  path.join(dir, '.mcp.json'),
  JSON.stringify({
    mcpServers: {
      remote: { url: 'https://mcp.example.test/sse', headers: { Authorization: `Bearer ${inHeader}` } },
      local: { command: 'node', args: ['server.js', '--token', inArg] },
      query: { url: `https://mcp.vendor.invalid/sse?key=${inUrl}` },
      clean: {
        url: 'https://mcp.example.test/sse',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: an env reference, not an inline secret
        headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' },
        args: ['-y', 'pkg'],
      },
    },
  }),
);

(async () => {
  const { inventory } = discoverSurfaces({ dir, home: tmpDir('mcp-inline-home') });
  const report = await scanSurfaces(inventory, { now: '2026-11-18T00:00:00Z', engineVersion: 'test', evidence: true });
  const secrets = report.findings.filter((f) => f.category === 'secret_in_config');
  const where = (re) => secrets.some((f) => re.test(f.evidence || ''));
  ok(
    'a token in a header is critical',
    where(/remote header Authorization = <github_pat>/) && secrets.every((f) => f.severity === 'critical'),
    JSON.stringify(secrets),
  );
  ok('a token in an argument is reported', where(/local args\[2\] = <github_pat>/), JSON.stringify(secrets));
  ok('a token in the url is reported', where(/query url = <github_pat>/), JSON.stringify(secrets));
  ok(
    'a reference in a header and plain arguments are not',
    !secrets.some((f) => /clean/.test(f.evidence || '')),
    JSON.stringify(secrets),
  );
  const out = JSON.stringify(report);
  ok('no token reaches the report', ![inHeader, inArg, inUrl].some((t) => out.includes(t)));
  if (fail) process.exit(1);
  console.log('\nmcp-inline-secrets: all passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
