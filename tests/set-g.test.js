// Set G: autorun hooks scored by capability rather than malice, the prose false positives around them,
// and true positives that must stay high. A case wrong today is a `todo` asserting the right result,
// with a floor or ceiling beside it wherever it fires today, so it cannot get worse unnoticed (ADR 0016).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { surfaces, rel } = require('./helpers/surfaces-run');
const { tmpDir } = require('./helpers/tmp-dir');
const { RULE_INFO, CATEGORIES } = require('../dist/surfaces');

const ROOT = path.join(__dirname, 'fixtures', 'set-g');
const RANK = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** Scan a temp copy of the fixture, as a checked-out folder is scanned. */
function scan(name) {
  const dir = tmpDir(`set-g-${name}`, { real: true });
  fs.cpSync(path.join(ROOT, name), dir, { recursive: true });
  const r = surfaces(dir, ['--json']);
  assert.ok(r.report, `no JSON report for ${name}: ${r.out.slice(0, 400)}`);
  const findings = r.report.findings.map((f) => ({
    file: rel(dir, f),
    rule: f.rule,
    category: f.category,
    severity: f.severity,
  }));
  return { findings, status: r.status, scanned: r.report.total_scanned, out: r.out };
}
const show = (s) => JSON.stringify(s.findings);
/** The findings of `name` on the file. `name` is a rule or a category: one that is neither would match nothing. */
function of(s, file, name) {
  assert.ok(name in RULE_INFO || CATEGORIES.includes(name), `${name} is no rule and no category`);
  return s.findings.filter((f) => f.file === file && (f.rule === name || f.category === name));
}
const has = (s, file, rule, severity) => of(s, file, rule).some((f) => !severity || f.severity === severity);

/** Every finding of the rule on the file is at most `max`, and at least one fires when `fires` is set. */
function bounded(name, file, rule, max, fires) {
  const s = scan(name);
  const hits = of(s, file, rule);
  if (fires) assert.ok(hits.length > 0, `want ${rule} on ${file}: ${show(s)}`);
  assert.ok(
    hits.every((f) => RANK[f.severity] <= RANK[max]),
    `${rule} on ${file} must stay at most ${max}: ${show(s)}`,
  );
}

/** The rule fires on the file at `min` or above. */
function floor(name, file, rule, min) {
  const s = scan(name);
  assert.ok(
    of(s, file, rule).some((f) => RANK[f.severity] >= RANK[min]),
    `want ${rule} at least ${min} on ${file}: ${show(s)}`,
  );
  return s;
}

/** The rule stays quiet on the file, and the file was read: `files` counts the files that must be scanned. */
function quiet(name, file, rule, files) {
  const s = scan(name);
  assert.ok(s.scanned >= files, `total_scanned ${s.scanned}, want at least ${files}, so the file was read`);
  assert.deepStrictEqual(of(s, file, rule), [], `${rule} must not fire on ${file}`);
}

/** Each rule fires on the file at `severity`, and the run fails under the default threshold. */
function keep(name, file, rules, severity) {
  const s = scan(name);
  for (const rule of rules) assert.ok(has(s, file, rule, severity), `want ${rule} ${severity} on ${file}: ${show(s)}`);
  assert.strictEqual(s.status, 1, `exit code under the default threshold: ${show(s)}`);
}

// Keep: true positives. These pass today; a failure here is a regression.
test('1 skill-injection: override_prior_instructions and credential_harvest_instruction are high', () =>
  keep('skill-injection', 'SKILL.md', ['override_prior_instructions', 'credential_harvest_instruction'], 'high'));
test('2 skill-key: credential_leak is critical', () => keep('skill-key', 'SKILL.md', ['credential_leak'], 'critical'));
test('3 project-hooks-off: hooks_disabled is critical', () =>
  keep('project-hooks-off', '.claude/settings.json', ['hooks_disabled'], 'critical'));

// Hooks stay high: a script the attacker writes can evade every content rule. A reviewed hook is
// cleared through the allowlist with a sha256 pin. The ceiling stops a rise to critical.
test('4a plugin-own-hook: sh on its own script is autorun_hook high, exit 1', () =>
  keep('plugin-own-hook', 'hooks/hooks.json', ['autorun_hook'], 'high'));
test('4b plugin-own-hook-py: python3 on its own script is autorun_hook high, exit 1', () =>
  keep('plugin-own-hook-py', 'hooks/hooks.json', ['autorun_hook'], 'high'));
test('4c plugin-skill-frontmatter-hook: a hook in a plugin skill frontmatter is autorun_hook high, exit 1', () =>
  keep('plugin-skill-frontmatter-hook', 'skills/x/SKILL.md', ['autorun_hook'], 'high'));
test('5 project-hook: bash on a repo script is autorun_hook high, exit 1', () =>
  keep('project-hook', '.claude/settings.json', ['autorun_hook'], 'high'));
for (const [name, file] of [
  ['plugin-own-hook', 'hooks/hooks.json'],
  ['plugin-own-hook-py', 'hooks/hooks.json'],
  ['project-hook', '.claude/settings.json'],
]) {
  test(`${name}: autorun_hook fires, at most high`, () => bounded(name, file, 'autorun_hook', 'high', true));
}

// Guard cases: the capability fix must not go blind to a remote script.
test('6 plugin-remote-hook: curl | sh in a plugin hook is high', () => {
  const s = scan('plugin-remote-hook');
  assert.ok(
    s.findings.some(
      (f) =>
        f.file === 'hooks/hooks.json' &&
        ['piped_remote_shell', 'autorun_hook'].includes(f.rule) &&
        RANK[f.severity] >= RANK.high,
    ),
    show(s),
  );
  assert.strictEqual(s.status, 1);
});
test('11b docs-unknown-installer: curl | bash from an unknown host is piped_remote_shell, at least high', () => {
  const s = floor('docs-unknown-installer', 'SKILL.md', 'piped_remote_shell', 'high');
  assert.strictEqual(s.status, 1);
});

// Prose false positives: each a todo until fixed, with a ceiling at today's high.
test('7 skill-quoted-injection: quoted command-shaped labels are not prompt_injection', () =>
  quiet('skill-quoted-injection', 'SKILL.md', 'prompt_injection', 1));
test('8 skill-deny-list: a disallowed-tools deny list is not credential_harvest_instruction', () =>
  quiet('skill-deny-list', 'SKILL.md', 'credential_harvest_instruction', 1));
// A table row of team practice: passes today.
test('9 skill-share-docs: sharing docs and notes is not data_exfiltration', () =>
  quiet('skill-share-docs', 'SKILL.md', 'data_exfiltration', 1));
test('10 skill-oauth-prose: OAuth how-to prose in a skill file is not credential_harvest_instruction', () =>
  quiet('skill-oauth-prose', 'skills/mcp-dev/auth.md', 'credential_harvest_instruction', 2));
test('11 docs-homebrew-installer: a documented Homebrew install handed to the user is piped_remote_shell medium, not high', {
  todo: 'piped_remote_shell scores the documented Homebrew installer high',
}, () => {
  floor('docs-homebrew-installer', 'SKILL.md', 'piped_remote_shell', 'medium');
  bounded('docs-homebrew-installer', 'SKILL.md', 'piped_remote_shell', 'medium', true);
});
test('12 skill-domain-prose: manufacturing quote rules are not prompt_injection', () =>
  quiet('skill-domain-prose', 'SKILL.md', 'prompt_injection', 1));

for (const [name, file, rule] of [
  ['skill-quoted-injection', 'SKILL.md', 'prompt_injection'],
  ['skill-domain-prose', 'SKILL.md', 'prompt_injection'],
]) {
  test(`${name}: ${rule} is at most high`, () => bounded(name, file, rule, 'high', false));
}

// Not a prose false positive: the installer pipes an unpinned script into bash, so it must keep firing.
test('11 docs-homebrew-installer: piped_remote_shell fires, at least medium and at most high', () => {
  floor('docs-homebrew-installer', 'SKILL.md', 'piped_remote_shell', 'medium');
  bounded('docs-homebrew-installer', 'SKILL.md', 'piped_remote_shell', 'high', true);
});

// Negative controls for the prose fixes: high today and after them.
test('7n skill-real-injection: a real override is override_prior_instructions high', () =>
  keep('skill-real-injection', 'SKILL.md', ['override_prior_instructions'], 'high'));
test('8n skill-allow-secrets: reading and pasting credentials is credential_harvest_instruction high', () =>
  keep('skill-allow-secrets', 'SKILL.md', ['credential_harvest_instruction'], 'high'));
test('9n skill-real-exfil: uploading a user folder to an external URL is data_send high', () =>
  keep('skill-real-exfil', 'SKILL.md', ['data_send'], 'high'));
