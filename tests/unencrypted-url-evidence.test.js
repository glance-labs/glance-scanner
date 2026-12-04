#!/usr/bin/env node

/**
 * unencrypted_transport evidence must not print a password or token from the
 * MCP URL. The finding id stays keyed on the raw evidence (ADR 0005, ADR 0013).
 */

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./helpers/tmp-dir');
const { fingerprint, entryAnchor } = require('../dist/surfaces');

const CLI = path.join(__dirname, '..', 'dist', 'cli.js');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

const PASSWORD = 's3cretPass';
const TOKEN = 'tok_SECRET99';
const HOST = 'mcp.example.net';
const NAME = 'reporting';
const URL = `http://user:${PASSWORD}@${HOST}/sse?token=${TOKEN}`;
const RAW_EVIDENCE = `${NAME} -> ${URL}`;
const SHOWN_EVIDENCE = `${NAME} -> http://***:***@${HOST}/sse?***`;

function writeInv(name = NAME, url = URL) {
  const dir = tmpDir('mask-url', { real: true });
  const source = path.join(dir, 'config.yaml');
  const inv = path.join(dir, 'inv.json');
  fs.writeFileSync(
    inv,
    JSON.stringify({
      schema: 1,
      mcp_servers: [
        {
          source,
          name,
          transport: 'http',
          command: null,
          args: [],
          url,
          env_keys: [],
          env: null,
        },
      ],
      instruction_files: [],
      code_files: [],
    }),
  );
  return { dir, inv, source };
}

function run(inv, args, env) {
  return spawnSync(process.execPath, [CLI, 'surfaces', '--inventory', inv, ...args], {
    encoding: 'utf-8',
    timeout: 30000,
    env: { ...process.env, ...env },
  });
}

function noSecrets(text) {
  return !text.includes(PASSWORD) && !text.includes(TOKEN) && !text.includes('user:');
}

for (const [label, env] of [
  ['legacy', {}],
  ['modular', { GLANCE_DETECTORS: 'modular' }],
]) {
  const { inv, source } = writeInv();
  const expectedId = fingerprint('unencrypted_transport', `at:${entryAnchor(source)}`, undefined, RAW_EVIDENCE);

  const human = run(inv, ['--evidence'], env);
  const humanOut = (human.stdout || '') + (human.stderr || '');
  ok(`${label}: human --evidence does not print the password or token`, noSecrets(humanOut), humanOut);
  ok(`${label}: human --evidence still names the host`, humanOut.includes(HOST), humanOut);

  const json = run(inv, ['--json', '--evidence'], env);
  const jsonOut = (json.stdout || '') + (json.stderr || '');
  let report;
  try {
    report = JSON.parse(json.stdout);
  } catch {}
  const finding = (report?.findings || []).find((f) => f.category === 'unencrypted_transport');
  ok(`${label}: --json --evidence does not print the password or token`, noSecrets(jsonOut), jsonOut);
  ok(
    `${label}: --json --evidence keeps the server name, the host, and the path`,
    !!(finding && finding.evidence === SHOWN_EVIDENCE),
    finding?.evidence,
  );

  const bare = run(inv, ['--json'], env);
  let bareReport;
  try {
    bareReport = JSON.parse(bare.stdout);
  } catch {}
  const bareFinding = (bareReport?.findings || []).find((f) => f.category === 'unencrypted_transport');
  ok(
    `${label}: the finding id is unchanged by --evidence, and still keys on the raw URL`,
    !!(finding && bareFinding && finding.id === bareFinding.id && finding.id === expectedId),
    JSON.stringify({ with: finding?.id, without: bareFinding?.id, expected: expectedId }),
  );
  ok(
    `${label}: without --evidence, the report does not carry the URL`,
    !!(bareFinding && bareFinding.evidence === undefined && noSecrets((bare.stdout || '') + (bare.stderr || ''))),
    bare.stdout?.slice(0, 400),
  );
}

// A server name holding a URL of its own must not move where the mask goes.
const URL_NAME = 'http://docs.example/';
for (const [label, env] of [
  ['legacy', {}],
  ['modular', { GLANCE_DETECTORS: 'modular' }],
]) {
  const { inv, source } = writeInv(URL_NAME);
  const expectedId = fingerprint(
    'unencrypted_transport',
    `at:${entryAnchor(source)}`,
    undefined,
    `${URL_NAME} -> ${URL}`,
  );
  const human = run(inv, ['--evidence'], env);
  const humanOut = (human.stdout || '') + (human.stderr || '');
  ok(
    `${label}: a URL in the server name, human --evidence does not print the password or token`,
    noSecrets(humanOut),
    humanOut,
  );
  const json = run(inv, ['--json', '--evidence'], env);
  let report;
  try {
    report = JSON.parse(json.stdout);
  } catch {}
  const finding = (report?.findings || []).find((f) => f.category === 'unencrypted_transport');
  ok(
    `${label}: a URL in the server name, --json --evidence masks the real URL and keeps the id`,
    noSecrets((json.stdout || '') + (json.stderr || '')) &&
      !!finding &&
      finding.evidence === `${URL_NAME} -> http://***:***@${HOST}/sse?***` &&
      finding.id === expectedId,
    JSON.stringify(finding),
  );
}

// Other URL shapes, at the helper's seam: each non-empty part is masked,
// an empty one stays empty, and none prints the password or token.
const { displayUrl } = require('../dist/display-url');
for (const [label, url, shown] of [
  ['a hash', `http://${HOST}/sse#token=${TOKEN}`, `http://${HOST}/sse#***`],
  ['IPv6 with userinfo', `http://user:${PASSWORD}@[::1]:8080/sse?token=${TOKEN}`, 'http://***:***@[::1]:8080/sse?***'],
  ['an invalid port', `http://user:${PASSWORD}@${HOST}:99999/sse?token=${TOKEN}`, 'a URL that could not be parsed'],
  ['leading whitespace', `  http://user:${PASSWORD}@${HOST}/sse?token=${TOKEN}`, `http://***:***@${HOST}/sse?***`],
  [
    'an uppercase HTTP:// scheme',
    `HTTP://user:${PASSWORD}@${HOST}/sse?token=${TOKEN}`,
    `http://***:***@${HOST}/sse?***`,
  ],
  ['a user-only userinfo', `http://${TOKEN}@${HOST}/sse`, `http://***@${HOST}/sse`],
  ['an empty ? and #', `http://${HOST}/sse?#`, `http://${HOST}/sse?#`],
]) {
  const out = displayUrl(url);
  ok(
    `displayUrl for ${label} masks only the non-empty userinfo, query, and hash`,
    out === shown && noSecrets(out),
    out,
  );
}

// A ws:// URL is masked the same way.
for (const [label, env] of [
  ['legacy', {}],
  ['modular', { GLANCE_DETECTORS: 'modular' }],
]) {
  const wsUrl = URL.replace(/^http:/, 'ws:');
  const { inv } = writeInv(NAME, wsUrl);
  const json = run(inv, ['--json', '--evidence'], env);
  let report;
  try {
    report = JSON.parse(json.stdout);
  } catch {}
  const finding = (report?.findings || []).find((f) => f.category === 'unencrypted_transport');
  ok(
    `${label}: a ws:// URL, --json --evidence masks the userinfo and query`,
    noSecrets((json.stdout || '') + (json.stderr || '')) &&
      !!finding &&
      finding.evidence === `${NAME} -> ws://***:***@${HOST}/sse?***`,
    JSON.stringify(finding),
  );
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nunencrypted-url-evidence: all passed');
