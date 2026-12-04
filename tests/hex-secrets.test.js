#!/usr/bin/env node
// A hex secret is told from a hex hash by the name it is assigned to.
// Entropy cannot do it: hex tops out at 4 bits a character, below the generic
// gate from about 44 characters. Values are generated at run time.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { tmpDir } = require('./helpers/tmp-dir');
const { secretShape } = require('../dist/surfaces/secrets');
const { scanSurfaces, discoverSurfaces } = require('../dist/surfaces');

let fail = 0;
function ok(label, cond, detail) {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${cond || !detail ? '' : `  ${detail}`}`);
  if (!cond) fail++;
}
const hex = (chars) => crypto.randomBytes(chars / 2).toString('hex');

console.log('\nhex secrets\n');

for (const len of [32, 40, 64]) {
  for (const name of ['API_KEY', 'GITHUB_TOKEN', 'clientSecret', 'DB_PASSWORD', 'x-api-key', 'SECRET_KEY_BASE']) {
    let misses = 0;
    for (let i = 0; i < 200; i++) if (secretShape(hex(len), name) !== 'high_entropy') misses++;
    ok(`${len}-hex assigned to ${name} fires every time`, misses === 0, `${misses}/200 missed`);
  }
}
ok('an uppercase hex key fires', secretShape(hex(64).toUpperCase(), 'API_KEY') === 'high_entropy');
ok('a 0x-prefixed wallet key fires', secretShape(`0x${hex(64)}`, 'WALLET_PRIVATE_KEY') === 'high_entropy');
ok('a bearer hex token in Authorization fires', secretShape(`Bearer ${hex(64)}`, 'Authorization') === 'high_entropy');

// The last word of the name decides; `public`, `pub` and `cache` veto only a key.
for (const name of [
  'WEBHOOK_REQUEST_SECRET',
  'CACHE_ENCRYPTION_KEY',
  'HMAC_HASH_KEY',
  'apitoken',
  'APIToken',
  'accesskey',
  'GH_PAT',
  'DB_PASS',
  'API_KEY_HEX',
]) {
  const got = secretShape(hex(64), name);
  ok(`64-hex under ${name} fires`, got === 'high_entropy', `got ${got}`);
}
for (const name of ['PUBKEY', 'SSH_PUBKEY', 'publicKey', 'MONKEY', 'BYPASS', 'API_KEY_VERSION', 'SECRET_SHA256']) {
  const got = secretShape(hex(64), name);
  ok(`64-hex under ${name} does not fire`, got === null, `got ${got}`);
}

const sha1 = hex(40);
const sha256 = hex(64);
for (const [label, value, name] of [
  ['a git SHA-1 with no name', sha1, undefined],
  ['a sha256 with no name', sha256, undefined],
  ['a git SHA-1 under GIT_COMMIT', sha1, 'GIT_COMMIT'],
  ['a sha256 under sha', sha256, 'sha'],
  ['a sha256 under digest', sha256, 'digest'],
  ['a sha256 under integrity', sha256, 'integrity'],
  ['a sha256 under commit', sha256, 'commit'],
  ['a 32-hex id under id', hex(32), 'id'],
  ['a 32-hex request id under X-Request-Id', hex(32), 'X-Request-Id'],
  ['a key id under API_KEY_ID', hex(32), 'API_KEY_ID'],
  ['a public key under PUBLIC_KEY', sha256, 'PUBLIC_KEY'],
  ['a cache key under CACHE_KEY', sha256, 'CACHE_KEY'],
  ['a sha256 of a token under TOKEN_SHA256', sha256, 'TOKEN_SHA256'],
  ['a repeated deadbeef under API_KEY', 'deadbeef'.repeat(8), 'API_KEY'],
  ['a repeated 0-f run under API_KEY', '0123456789abcdef'.repeat(4), 'API_KEY'],
  ['a 0x wallet address under WALLET_ADDRESS', `0x${hex(40)}`, 'WALLET_ADDRESS'],
  ['a 31-hex value under API_KEY', hex(32).slice(1), 'API_KEY'],
]) {
  const got = secretShape(value, name);
  ok(`${label} does not fire`, got === null, `got ${got}`);
}
for (const [label, gen] of [
  ['a 32-hex md5 with no name', () => hex(32)],
  ['a uuid with no name', () => crypto.randomUUID()],
  ['a 40-hex SHA-1 with no name', () => hex(40)],
]) {
  let fired = 0;
  for (let i = 0; i < 500; i++) if (secretShape(gen())) fired++;
  ok(`${label} never fires`, fired === 0, `${fired}/500 fired`);
}

const envKey = hex(64),
  headerKey = hex(64),
  flagKey = hex(40),
  eqKey = hex(32),
  commit = hex(40);
const dir = tmpDir('hex-secrets');
fs.writeFileSync(
  path.join(dir, '.mcp.json'),
  JSON.stringify({
    mcpServers: {
      env: { command: 'node', args: ['s.js'], env: { SERVICE_API_KEY: envKey, GIT_SHA: commit } },
      head: { url: 'https://mcp.example.test/sse', headers: { 'X-Api-Key': headerKey, 'X-Request-Id': hex(32) } },
      flag: { command: 'node', args: ['s.js', '--token', flagKey, `--secret=${eqKey}`, '--commit', commit] },
    },
  }),
);

(async () => {
  const { inventory } = discoverSurfaces({ dir, home: tmpDir('hex-secrets-home') });
  const report = await scanSurfaces(inventory, { now: '2026-11-19T00:00:00Z', engineVersion: 'test', evidence: true });
  const ev = report.findings.filter((f) => f.category === 'secret_in_config').map((f) => f.evidence);
  const want = [
    'env env SERVICE_API_KEY = <high_entropy>',
    'flag args[2] = <high_entropy>',
    'flag args[3] = <high_entropy>',
    'head header X-Api-Key = <high_entropy>',
  ];
  ok(
    'hex secrets in env, header and both flag forms fire, hashes do not',
    JSON.stringify(ev.sort()) === JSON.stringify(want),
    JSON.stringify(ev),
  );
  const out = JSON.stringify(report);
  ok('no hex value reaches the report', ![envKey, headerKey, flagKey, eqKey, commit].some((t) => out.includes(t)));
  if (fail) process.exit(1);
  console.log('\nhex-secrets: all passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
