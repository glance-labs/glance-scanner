#!/usr/bin/env node
/**
 * Vendor-shape reachability and truncation-marker gating.
 *
 * Every declared shape has a runtime-generated witness that `secretShape`
 * labels with exactly that shape, and every witnessed name is declared, so a
 * shape shadowed into dead code fails (as `openai`'s body once swallowed
 * `sk-ant-...`). A `...` marker means "not a real key" and must not fire.
 *
 * Witnesses come from a fixed seed, none committed, so a release run
 * cannot be rerolled into a pass.
 */
const { secretShape, findSecretsInText, SECRET_SHAPE_NAMES } = require('../dist/surfaces/secrets');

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
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const B64U = `${B62}-_`;
const HEXU = '0123456789ABCDEF';
// Mulberry32. The seed is the whole source of randomness in this file.
const SEED = 0x85;
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}
function makeRand(seed) {
  const next = mulberry32(seed);
  return function rand(alpha, n) {
    let s = '';
    const limit = 0x100000000 - (0x100000000 % alpha.length);
    for (let i = 0; i < n; i++) {
      let r = next();
      while (r >= limit) r = next();
      s += alpha[r % alpha.length];
    }
    return s;
  };
}
function ed25519Pem(rand) {
  // PKCS#8 Ed25519 is a fixed prefix plus a 32-byte seed. The body is built
  // here, not committed, and the same seed is the same key.
  const hex = rand('0123456789abcdef', 64);
  const seed = Buffer.from(hex, 'hex');
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  const body = Buffer.concat([prefix, seed]).toString('base64');
  const lines = body.match(/.{1,64}/g).join('\n');
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`;
}

// One canonical, full-length, real-shaped witness per declared shape. A witness
// must be long enough that its own vendor pattern matches (no truncation), so
// this doubles as the "full-length keys still fire, each with its own vendor"
// negative control.
function witnesses(seed) {
  const rand = makeRand(seed);
  return {
    openai: `sk-proj-${rand(B62, 48)}`,
    anthropic: `sk-ant-api03-${rand(B62, 48)}`,
    github_pat: `ghp_${rand(B62, 36)}`,
    github_fine: `github_pat_${rand(`${B62}_`, 60)}`,
    aws_akid: `AKIA${rand(HEXU, 16)}`,
    google: `AIza${rand(B64U, 35)}`,
    slack: `xoxb-${rand(`${B62}-`, 20)}`,
    stripe: `sk_live_${rand(B62, 28)}`,
    gitlab: `glpat-${rand(B64U, 24)}`,
    npm: `npm_${rand(B62, 36)}`,
    hf: `hf_${rand(B62, 34)}`,
    jwt: `eyJ${rand(B64U, 16)}.eyJ${rand(B64U, 24)}.${rand(B64U, 40)}`,
    private_key: ed25519Pem(rand),
  };
}
const WITNESS = witnesses(SEED);

console.log('\nvendor-shape reachability + truncation gate\n');

// ── reachability: every declared shape has a witness, both directions ────────
console.log('every declared shape is reachable (both directions):');
const declared = SECRET_SHAPE_NAMES.slice().sort();
const witnessed = Object.keys(WITNESS).sort();
ok(
  'WITNESS covers exactly the declared shapes',
  declared.length === witnessed.length && declared.every((n, i) => n === witnessed[i]),
  `declared=[${declared}] witnessed=[${witnessed}]`,
);
// The release gate must not pass or fail because a witness was redrawn.
{
  const again = witnesses(SEED);
  const drifted = Object.keys(WITNESS).filter((name) => again[name] !== WITNESS[name]);
  ok(
    'one seed draws the same witnesses on every call',
    drifted.length === 0,
    drifted.length ? `drifted ${drifted.join(', ')}` : '',
  );
}
for (const name of SECRET_SHAPE_NAMES) {
  const w = WITNESS[name] ? WITNESS[name] : null;
  const got = w == null ? '(no witness)' : secretShape(w);
  ok(
    `${name} is reachable (a witness labels ${name})`,
    got === name,
    `got ${got}${name === 'private_key' ? '' : ` for ${JSON.stringify(w)}`}`,
  );
}

// ── A key may end in '-' or '_' when its charset allows one ──────────────────
// A seeded witness ends in one fixed character and misses this edge, so each
// shape whose body allows '-' or '_' gets a fixed key at its shortest length
// (google is fixed at 35) ending in each, leaving no boundary to backtrack to.
console.log("\nkeys ending in '-' or '_' keep their vendor label:");
// Shuffled, not B62 in order: a body that counts up (`ABCDEF…`) is refused as a format example.
const SHUFFLED = 'w0EZLj56b83JpFVTDk2C9ovXqNQePGzntfYKuHyWxMUsBl4I1cRiAShamrO7dg';
const pinnedBody = (n, last) => SHUFFLED.slice(0, n - 1) + last;
const EDGE = {
  openai: { ends: '-_', key: (c) => `sk-${pinnedBody(20, c)}` },
  anthropic: { ends: '-_', key: (c) => `sk-ant-${pinnedBody(20, c)}` },
  github_fine: { ends: '_', key: (c) => `github_pat_${pinnedBody(50, c)}` },
  google: { ends: '-_', key: (c) => `AIza${pinnedBody(35, c)}` },
  slack: { ends: '-', key: (c) => `xoxb-${pinnedBody(10, c)}` },
  gitlab: { ends: '-_', key: (c) => `glpat-${pinnedBody(20, c)}` },
  jwt: { ends: '-_', key: (c) => `eyJ${pinnedBody(10, 'x')}.eyJ${pinnedBody(10, 'y')}.${pinnedBody(10, c)}` },
};
for (const [name, { ends, key }] of Object.entries(EDGE)) {
  for (const c of ends) {
    const k = key(c);
    const got = secretShape(k);
    ok(`a ${name} key ending in '${c}' labels ${name}`, got === name, `got ${got} for ${JSON.stringify(k)}`);
    const hits = findSecretsInText(`token = ${k} here`);
    ok(
      `a ${name} key ending in '${c}' is found whole in free text`,
      hits.some((h) => h.shape === name && h.match === k),
      JSON.stringify(hits),
    );
  }
}
{
  // A google key is exactly 35 characters, so a '-' after them is not part of
  // the key: the key is still found (main found it too).
  const k = `AIza${pinnedBody(35, 'a')}`;
  ok(
    "a google key followed by '-prod' labels google",
    secretShape(`${k}-prod`) === 'google',
    `got ${secretShape(`${k}-prod`)}`,
  );
  const hits = findSecretsInText(`key: ${k}-prod`);
  ok(
    "a google key followed by '-prod' is found in free text",
    hits.some((h) => h.shape === 'google' && h.match === k),
    JSON.stringify(hits),
  );
}
{
  // A word character straight after the 35 is a longer token, not a key.
  const k = `AIza${pinnedBody(35, 'a')}_x`;
  ok("a google body followed by '_x' is not google", secretShape(k) !== 'google', `got ${secretShape(k)}`);
}
{
  // A slack token followed by '-<word>_<word>' still matches up to the last '-'
  // (main matched it; the match stops before the '_' run).
  const t = 'xoxb-1234567890-1234567890-AbCdEfGh_old';
  const hits = findSecretsInText(`token: ${t}`);
  ok(
    "a slack token with a '-…_old' tail is found in free text, up to the last '-'",
    hits.some((h) => h.shape === 'slack' && h.match === 'xoxb-1234567890-1234567890'),
    JSON.stringify(hits),
  );
}
{
  // A word character straight after a slack body is a longer token, not slack.
  const t = 'xoxb-1234567890_x';
  ok("a slack body followed by '_x' is not slack", secretShape(t) !== 'slack', `got ${secretShape(t)}`);
  const hits = findSecretsInText(`token: ${t}`);
  ok(
    "a slack body followed by '_x' is not found as slack in free text",
    !hits.some((h) => h.shape === 'slack'),
    JSON.stringify(hits),
  );
}

// ── near misses: one character off a vendor shape is not that vendor ─────────
console.log('\nnear misses do not take the vendor label:');
const NEAR_MISS = [
  ['aws_akid', 'a 15-character body', `AKIA${B62.slice(0, 15)}`],
  ['aws_akid', 'a lowercase body', `AKIA${B62.slice(26, 42)}`],
  ['stripe', 'a 19-character body', `sk_live_${pinnedBody(19, 'a')}`],
  ['stripe', "a body followed by '_x'", `sk_live_${pinnedBody(20, 'a')}_x`],
  ['gitlab', 'a 19-character body', `glpat-${pinnedBody(19, 'a')}`],
  ['npm', 'a 35-character body', `npm_${pinnedBody(35, 'a')}`],
  ['npm', 'a 37-character body', `npm_${pinnedBody(37, 'a')}`],
  ['hf', 'a 29-character body', `hf_${pinnedBody(29, 'a')}`],
  ['jwt', 'only two segments', `eyJ${pinnedBody(10, 'x')}.eyJ${pinnedBody(10, 'y')}`],
  ['jwt', 'a 9-character signature', `eyJ${pinnedBody(10, 'x')}.eyJ${pinnedBody(10, 'y')}.${pinnedBody(9, 'z')}`],
];
for (const [name, why, k] of NEAR_MISS) {
  const got = secretShape(k);
  const hits = findSecretsInText(`token: ${k}`);
  ok(
    `${name} with ${why} is not ${name}`,
    got !== name && !hits.some((h) => h.shape === name),
    `got ${got} for ${JSON.stringify(k)}; ${JSON.stringify(hits)}`,
  );
}

// ── Positive: sk-ant labels anthropic, sk-proj still labels openai ───────────
console.log('\nvendor labels are correct:');
ok('a canonical sk-ant-api03- key labels anthropic, not openai', secretShape(WITNESS.anthropic) === 'anthropic');
ok('a canonical sk-proj- key still labels openai', secretShape(WITNESS.openai) === 'openai');

// ── Positive: a value truncated with ... must not fire (both entry points)
console.log('\ntruncated illustrative values do not fire:');
const repro = '│   ├── API Key: sk-ant-api03-prod-batch-...';
ok(
  'the repro ASCII-tree line produces no credential_leak',
  findSecretsInText(repro).length === 0,
  JSON.stringify(findSecretsInText(repro)),
);
ok(
  'an sk-proj- prefix truncated with ... in text does not fire',
  findSecretsInText('key: sk-proj-abcd1234efgh5678ijkl-...').length === 0,
  JSON.stringify(findSecretsInText('key: sk-proj-abcd1234efgh5678ijkl-...')),
);
ok(
  'a truncated value in a config field is not a secret_in_config',
  secretShape('sk-ant-api03-prod-batch-...') === null,
  `got ${secretShape('sk-ant-api03-prod-batch-...')}`,
);
ok(
  'a unicode-ellipsis truncation is also filler',
  secretShape('sk-proj-abcd1234efgh5678ijklmnop…') === null,
  `got ${secretShape('sk-proj-abcd1234efgh5678ijklmnop…')}`,
);

// ── Negative: full-length real keys still fire (via text), own vendor ────────
console.log('\nfull-length real keys still fire with the right vendor (in text):');
for (const name of ['openai', 'anthropic', 'stripe', 'github_pat']) {
  const w = WITNESS[name];
  const hits = findSecretsInText(`token = ${w}`);
  ok(
    `${name} full-length key fires as ${name} in free text`,
    hits.some((h) => h.shape === name),
    JSON.stringify(hits),
  );
}
{
  // A real Anthropic key must not ALSO surface as an openai finding: openai is
  // anchored, so it is the correct, single label (no shadow duplicate).
  const hits = findSecretsInText(`token = ${WITNESS.anthropic}`);
  ok(
    'an anthropic key does not also emit an openai finding',
    hits.some((h) => h.shape === 'anthropic') && !hits.some((h) => h.shape === 'openai'),
    JSON.stringify(hits),
  );
}

console.log(`\n  secret-shapes-reachability: ${pass}/${pass + fail} passed`);
if (fail) {
  console.log(`  failed: ${failures.join(', ')}`);
  process.exit(1);
}
