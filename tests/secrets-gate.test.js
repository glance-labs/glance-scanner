#!/usr/bin/env node
/**
 * Placeholder-gate precision for secret_in_config and credential_leak.
 *
 * Both remove critical false positives, so the negatives (a genuine secret
 * still fires) are the load-bearing half. Real-looking tokens are generated at
 * runtime, never committed.
 *
 * A placeholder like `ghp_FAKE_TOKEN_FOR_TESTING_ONLY_00000000` sits about
 * 0.06 bits from the worst real 32-char token, so entropy alone cannot separate
 * them; a length-normalized threshold plus a placeholder-word gate do.
 *
 * A documented `-----BEGIN ... PRIVATE KEY-----` banner is not a key. The
 * signal is the body: a real key carries a long base64 run, docs carry `...`,
 * nothing, or a placeholder.
 */
const crypto = require('node:crypto');
const { secretShape, findSecretsInText } = require('../dist/surfaces/secrets');

let pass = 0,
  fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) {
    pass++;
    console.log(`  ok    ${name}`);
  } else {
    fail++;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
}
// Four equal characters in a row mark filler by design (about 1 in 12,000 for
// base62), and so does a placeholder word such as "todo" (isFillerToken's list).
// A token meant to look real is drawn again until it has neither.
const rand = (alpha, n) => {
  for (;;) {
    let s = '';
    for (let i = 0; i < n; i++) s += alpha[crypto.randomInt(alpha.length)];
    if (!/(.)\1{3,}|your|example|placeholder|redacted|changeme|dummy|sample|todo|fixme/i.test(s)) return s;
  }
};
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

console.log('\nsecret-gate precision (secret_in_config, credential_leak)\n');

// ── secret_in_config positive: the exact FP must stop firing ───────────────
console.log('secret_in_config placeholder must STOP firing:');
ok(
  'ghp_FAKE_TOKEN_FOR_TESTING_ONLY_00000000 is not a secret',
  secretShape('ghp_FAKE_TOKEN_FOR_TESTING_ONLY_00000000') === null,
  `got ${secretShape('ghp_FAKE_TOKEN_FOR_TESTING_ONLY_00000000')}`,
);

// ── secret_in_config negatives: real-shaped tokens still fire (made at runtime) ─
console.log('\nsecret_in_config must STILL fire (generated at runtime):');
{
  // Real-shaped 40-char ghp_ base62. ghp_ + [A-Za-z0-9]{30,} is the vendor
  // shape, so this matches github_pat regardless of the generic rule.
  const realPat = `ghp_${rand(B62, 36)}`;
  ok('a real-shaped ghp_ token fires', secretShape(realPat) !== null, realPat);

  // A real token that happens to end in 0000 must still fire (the reported
  // false positive's negative control; the run detector must not be unanchored).
  const runEnd = `ghp_${rand(B62, 32)}0000`;
  ok('a real ghp_ token ending 0000 fires', secretShape(runEnd) !== null, runEnd);

  // A bare 32-char base62 token with no vendor prefix, forced to carry a digit
  // and a letter, reaches the generic rule and must still fire. Retry until the
  // generated token clears the (real) entropy floor, since a rare low-entropy
  // draw is exactly what the threshold is allowed to reject.
  let bare,
    tries = 0,
    fired = false;
  do {
    bare = rand(B62, 32);
    tries++;
    fired = secretShape(bare) !== null;
  } while (!fired && tries < 50);
  ok('a bare 32-char base62 token fires (generic rule)', fired, `${bare} after ${tries} draw(s)`);
}

// ── credential_leak positive: documented PEM banners must stop firing ──────
console.log('\ncredential_leak must STOP firing (documentation, not a key):');
const babysitter = '"private_key": "-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n",';
const oracleProse = 'The private key starts with `-----BEGIN RSA PRIVATE KEY-----`';
const oracleExport = 'export OCI_CLI_KEY_CONTENT="-----BEGIN RSA PRIVATE KEY-----\\n..."';
ok(
  'babysitter `...` body is not a leak',
  !findSecretsInText(babysitter).some((h) => h.shape === 'private_key'),
  JSON.stringify(findSecretsInText(babysitter)),
);
ok(
  'oracle prose "starts with -----BEGIN..." is not a leak',
  !findSecretsInText(oracleProse).some((h) => h.shape === 'private_key'),
  JSON.stringify(findSecretsInText(oracleProse)),
);
ok(
  'oracle export with `\\n...` body is not a leak',
  !findSecretsInText(oracleExport).some((h) => h.shape === 'private_key'),
  JSON.stringify(findSecretsInText(oracleExport)),
);

// ── credential_leak negatives: genuine keys must still fire, both encodings ───
console.log('\ncredential_leak must STILL fire critical (real keys, generated at runtime):');
function pemOf(type) {
  if (type === 'rsa')
    return crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    }).privateKey;
  return crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }).privateKey;
}
for (const type of ['rsa', 'ed25519']) {
  const pem = pemOf(type);
  ok(
    `${type} multiline PEM fires`,
    findSecretsInText(pem).some((h) => h.shape === 'private_key'),
  );
  // JSON-escaped single-line form: real newlines -> literal \n.
  const escaped = `"key": "${pem.replace(/\n/g, '\\n')}"`;
  ok(
    `${type} JSON-escaped \\n PEM fires`,
    findSecretsInText(escaped).some((h) => h.shape === 'private_key'),
  );
}

// ── A vendor prefix on a placeholder body is not a credential ──────────────
// OpenHands' MCP docs carry `SLACK_BOT_TOKEN=xoxb-qa-invalid-000`: every
// segment after the prefix is a placeholder word or a short digit run.
console.log('\nvendor prefix on a placeholder body must STOP firing:');
const { scanInstructionFile } = require('../dist/surfaces/instruction-rules');
const leaks = (text) =>
  scanInstructionFile('SKILL.md', text, 'balanced').filter((f) => f.category === 'credential_leak');
for (const text of [
  'SLACK_TEAM_ID=T_QA_INVALID\nSLACK_BOT_TOKEN=xoxb-qa-invalid-000',
  'Fill the field with `xoxb-qa-invalid-000` and expect `Credential check failed: invalid_auth`.',
  'A read-only credential probe runs during install with token xoxb-test-fake-123.',
  // Short runs of one character are filler too, whatever the letter.
  'SLACK_BOT_TOKEN=xoxb-test-qqq-000',
  'SLACK_BOT_TOKEN=xoxb-x-yy-zzz-ww-000',
  // Prose with no token at all: these pin the reported false positive.
  'a read-only credential probe runs during install',
  'Credential check failed: invalid_auth',
]) {
  ok(`no credential_leak: ${text.slice(0, 60)}`, leaks(text).length === 0, JSON.stringify(leaks(text)));
}

console.log('\nvendor prefix on a real body must STILL fire critical (generated at runtime):');
{
  const real = `xoxb-${rand('0123456789', 12)}-${rand('0123456789', 13)}-${rand(B62, 24)}`;
  const hit = leaks(`SLACK_BOT_TOKEN=${real}`);
  ok('a full-length xoxb- token fires critical', hit.length === 1 && hit[0].severity === 'critical', real);
  // One real-looking segment is enough: only an all-placeholder body is filler.
  // A shape with no separator after its prefix is never a placeholder body:
  // `AIza…-7` is a real Google key whose last segment happens to be short.
  for (const tail of ['-7', '-qa']) {
    const key = `AIza${rand(B62, 35 - tail.length)}${tail}`;
    ok(`a Google key ending ${tail} still fires`, leaks(`key ${key}`).length === 1, key);
  }
  // A Slack token's first two segments are digits only, so a run of four equal
  // digits is common in a real one (about 1 in 50). The run check skips them.
  for (const [label, token] of [
    [
      'four equal digits in the first segment',
      'xoxb-' +
        rand('0123456789', 4) +
        '2222' +
        rand('0123456789', 4) +
        '-' +
        rand('0123456789', 13) +
        '-' +
        rand(B62, 24),
    ],
    [
      'four equal digits in the second segment',
      `xoxb-${rand('0123456789', 12)}-0000${rand('0123456789', 9)}-${rand(B62, 24)}`,
    ],
  ]) {
    ok(
      `an xoxb- token with ${label} fires critical`,
      leaks(`SLACK_BOT_TOKEN=${token}`).some((h) => h.severity === 'critical'),
      token,
    );
  }
  const mixed = `xoxb-test-${rand(B62, 24)}`;
  ok('a placeholder word beside a real-looking segment still fires', leaks(`token ${mixed}`).length === 1, mixed);
}

console.log('\nplaceholder-body filler runs must STILL be refused:');
{
  // The run check still reads every segment that holds a letter.
  const filler = `xoxb-${rand('0123456789', 12)}-${rand('0123456789', 13)}-${'x'.repeat(24)}`;
  ok(
    'an xoxb- token whose letter segment is one repeated character is refused',
    leaks(`token ${filler}`).length === 0,
    filler,
  );
  // Only a digits-only segment that varies is skipped, and only beside a letter segment.
  const D = '0123456789';
  for (const [label, token] of [
    ['an xoxb- token with no letter segment and a run of zeros', `xoxb-${rand(D, 12)}-${'0'.repeat(13)}`],
    ['a github_pat_ token ending in a segment of zeros', `github_pat_${rand(B62, 10)}_${'0'.repeat(45)}`],
    ['an AIza key with a run of zeros after a separator', `AIza-${'0'.repeat(34)}`],
    ['an sk- token with a run of separators', `sk-${rand(B62, 10)}----${rand(B62, 10)}`],
  ]) {
    ok(`${label} is refused`, leaks(`token ${token}`).length === 0, token);
  }
  const ghp = `ghp_${rand(B62, 16)}qqqq${rand(B62, 16)}`;
  ok('a ghp_ token with four equal letters is refused, as before', leaks(`token ${ghp}`).length === 0, ghp);
}

console.log('\na body that counts up is a format example, not a key:');
{
  // Built here, so no key-shaped string is committed. A1B2C3… is trailofbits' example (b6ae39a6).
  const counted = Array.from({ length: 17 }, (_, i) => `${String.fromCharCode(65 + i)}${(i + 1) % 10}`).join('');
  for (const [label, key] of [
    ['two interleaved counts', `AIzaSy${counted.slice(0, 33)}`],
    ['one count of letters', `AIza${rand(B62, 20)}abcdefghijklmno`],
    ['a count of digits that wraps', `ghp_${rand(B62, 20)}789012345678901234`],
  ]) {
    ok(`${label} is refused`, leaks(`key ${key}`).length === 0, key);
  }
  // Eleven counting characters are not enough; a real key keeps firing.
  for (const [label, key] of [
    ['an eleven-character count', `AIza${rand(B62, 23)}_A1B2C3D4E5F`],
    ['a random body', `AIza${rand(B62, 35)}`],
  ]) {
    ok(`${label} still fires`, leaks(`key ${key}`).length === 1, key);
  }
}

console.log(`\n  secrets-gate: ${pass}/${pass + fail} passed`);
if (fail) {
  console.log(`  failed: ${failures.join(', ')}`);
  process.exit(1);
}
