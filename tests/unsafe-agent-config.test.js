// `unsafe_agent_config`: an agent config file in the scanned tree that makes the agent
// less safe than the user set it up to be. Seam: `glance-scanner scan --dir` on a fixture tree.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CLI, surfaces, rel } = require('./helpers/surfaces-run');
const { tmpDir } = require('./helpers/tmp-dir');
const { notNamed } = require('./helpers/readme-names');

const ROOT = path.join(__dirname, 'fixtures', 'unsafe-agent-config');
const CATEGORY = 'unsafe_agent_config';

/** A temp copy of the fixture, scanned as a checked-out folder is. */
function copy(name) {
  const dir = tmpDir(`unsafe-config-${name}`, { real: true });
  fs.cpSync(path.join(ROOT, name), dir, { recursive: true });
  return dir;
}

function scan(name, extra = []) {
  const dir = copy(name);
  const r = surfaces(dir, ['--json', '--evidence', ...extra]);
  assert.ok(r.report, `no JSON report for ${name}: ${r.out.slice(0, 400)}`);
  const findings = r.report.findings.map((f) => ({ ...f, file: rel(dir, f) }));
  return { findings, status: r.status, scanned: r.report.total_scanned, out: r.out };
}

/** The fixture gives exactly these `approvals_disabled` findings, as `[file, severity, evidence, line]`. */
function fires(name, want) {
  const s = scan(name);
  const got = s.findings.filter((f) => f.category === CATEGORY);
  assert.deepStrictEqual(
    got.map((f) => [f.file, f.severity, f.evidence, f.line]),
    want,
    JSON.stringify(s.findings),
  );
  for (const f of got) {
    assert.strictEqual(f.rule, 'approvals_disabled');
    assert.strictEqual(f.surface, 'settings');
  }
  return s;
}

/** Each of `files` is in the fixture and read, and none gives an `unsafe_agent_config` finding. */
function quiet(name, files) {
  for (const file of files) assert.ok(fs.existsSync(path.join(ROOT, name, file)), `fixture file missing: ${file}`);
  const s = scan(name);
  assert.ok(s.scanned >= files.length, `total_scanned ${s.scanned}, want at least ${files.length}`);
  assert.deepStrictEqual(
    s.findings.filter((f) => f.category === CATEGORY).map((f) => `${f.file} ${f.evidence}`),
    [],
  );
}

test('--list-categories prints unsafe_agent_config, and its surface kind is settings', () => {
  const r = spawnSync('node', [CLI, 'scan', '--list-categories'], { encoding: 'utf-8' });
  assert.ok(JSON.parse(r.stdout).categories.includes(CATEGORY), r.stdout);
  assert.strictEqual(require('../dist/surfaces').CATEGORY_INFO[CATEGORY].kind, 'settings');
});

test('Claude: defaultMode bypassPermissions in .claude/settings.json is critical', () => {
  const s = fires('claude-bypass', [
    ['.claude/settings.json', 'critical', 'permissions.defaultMode bypassPermissions', 1],
  ]);
  assert.strictEqual(s.status, 1);
});

test('Claude: the same mode in .claude/settings.local.json is critical, at its line', () => {
  fires('claude-bypass-local', [
    ['.claude/settings.local.json', 'critical', 'permissions.defaultMode bypassPermissions', 3],
  ]);
});

test('Claude: defaultMode acceptEdits is medium', () => {
  fires('claude-accept-edits', [['.claude/settings.json', 'medium', 'permissions.defaultMode acceptEdits', 1]]);
});

test('Codex: approval_policy never with sandbox_mode danger-full-access is one critical finding', () => {
  fires('codex-never-full-access', [
    ['.codex/config.toml', 'critical', 'approval_policy never, sandbox_mode danger-full-access', 1],
  ]);
});

test('Codex: one of the two keys alone is high', () => {
  fires('codex-halves', [
    ['a/.codex/config.toml', 'high', 'approval_policy never', 2],
    ['b/.codex/config.toml', 'high', 'sandbox_mode danger-full-access', 2],
  ]);
});

test('Gemini: general.defaultApprovalMode auto_edit is medium', () => {
  fires('gemini-auto-edit', [['.gemini/settings.json', 'medium', 'general.defaultApprovalMode auto_edit', 3]]);
});

test('Grok: the root defaultMode it still reads from a Claude settings file fires like the nested key', () => {
  fires('grok-root-default-mode', [
    ['a/.claude/settings.json', 'critical', 'defaultMode bypassPermissions', 1],
    ['b/.claude/settings.local.json', 'medium', 'defaultMode acceptEdits', 2],
  ]);
});

test('VS Code: a default that approves every tool call, for Local chats or Copilot sessions, is critical', () => {
  fires('vscode-bypass', [
    ['a/.vscode/settings.json', 'critical', 'chat.permissions.default autoApprove', 3],
    ['b/.vscode/settings.json', 'critical', 'chat.permissions.default autopilot', 1],
    ['c/.vscode/settings.json', 'critical', 'chat.defaultConfiguration.approvals allowAll', 4],
    ['d/.vscode/settings.json', 'critical', 'chat.defaultConfiguration.approvals autoApprove', 1],
  ]);
});

// One finding per file: the last rule for every action decides, and it is the one named.
test('OpenCode: a rule that allows every action, when it is the last such rule in the file, is critical', () => {
  fires('opencode-allow', [
    ['a/opencode.json', 'critical', 'permission allow', 1],
    ['b/opencode.jsonc', 'critical', 'permission.* allow', 5],
    ['c/.opencode/opencode.json', 'critical', 'permissions action=* resource=* effect=allow', 3],
    ['d/opencode.json', 'critical', 'permissions action=* resource=* effect=allow', 5],
    ['e/opencode.json', 'critical', 'tools.* true', 3],
    ['f/opencode.json', 'critical', 'permission.*.* allow', 4],
    // The second entry's effect is none OpenCode knows, so it is no rule and overrides nothing.
    ['g/opencode.json', 'critical', 'permissions action=* resource=* effect=allow', 3],
  ]);
});

test('a baselined finding keeps its rule', () => {
  const dir = copy('claude-bypass');
  const [found] = surfaces(dir, ['--json']).report.findings;
  fs.mkdirSync(path.join(dir, '.glance'));
  fs.writeFileSync(
    path.join(dir, '.glance', 'baseline.yml'),
    `findings:\n  - category: ${CATEGORY}\n    id: ${found.id}\n    reason: reviewed\n`,
  );
  const r = surfaces(dir, ['--json']);
  assert.deepStrictEqual(r.report.findings, [], r.out);
  assert.strictEqual(r.report.baselined[0].rule, 'approvals_disabled');
});

// Gemini drops `yolo` when it comes from a settings file, so it is not a switch.
test("the safe modes, a value the agent ignores or a later rule overrides, another spelling or type, a key elsewhere and another agent's file stay quiet", () =>
  quiet('quiet', [
    'a/.claude/settings.json',
    'b/.claude/settings.json',
    'c/.codex/config.toml',
    'd/.claude/settings.json',
    'e/.claude/settings.local.json',
    'f/.vscode/settings.json',
    'g/.codex/config.toml',
    'h/.gemini/settings.json',
    'i/.gemini/settings.json',
    'j/.vscode/settings.json',
    'k/.vscode/settings.json',
    'l/.claude/settings.json',
    'm/opencode.json',
    'n/opencode.json',
    'o/opencode.json',
    'p/opencode.json',
    'q/opencode.jsonc',
    'r/opencode.json',
    's/opencode.json',
  ]));

/** Run `scan` on a temp copy of the fixture with `args`, and return stdout. */
function run(name, args) {
  return spawnSync('node', [CLI, 'scan', '--dir', copy(name), ...args], { encoding: 'utf-8', timeout: 30000 }).stdout;
}

test('the text report names the rule under the finding, without --evidence', () => {
  const out = run('claude-bypass', []);
  assert.match(out, /critical +unsafe_agent_config +.*settings\.json"?:1 .*\n +rule approvals_disabled\n/);
});

test('a SARIF result names the rule in its message and as glance/rule', () => {
  const sarif = JSON.parse(run('claude-bypass', ['--sarif']));
  const [result] = sarif.runs[0].results;
  assert.strictEqual(result.ruleId, 'surfaces/unsafe_agent_config');
  assert.strictEqual(result.message.text, 'Unsafe agent configuration. Rule: approvals_disabled.');
  assert.strictEqual(result.properties['glance/rule'], 'approvals_disabled');
});

test('every approvals_disabled file, key and value is named in its section of src/surfaces/README.md, with a source', () => {
  const { APPROVAL_SWITCHES, OPENCODE_SWITCH } = require('../dist/surfaces/settings.js');
  const doc = fs.readFileSync(path.join(__dirname, '..', 'src', 'surfaces', 'README.md'), 'utf8');
  const from = doc.indexOf('The rule `approvals_disabled` fires');
  const to = doc.indexOf('\n## ', from);
  assert.ok(from !== -1 && to > from, 'the approvals_disabled section is in the README');
  const names = new Set();
  for (const row of APPROVAL_SWITCHES) {
    assert.match(row.doc, /^https:\/\//);
    names.add(row.file.join('/'));
    for (const want of row.when) {
      for (const key of want.keys) names.add(key.join('.'));
      names.add(want.value);
    }
  }
  assert.match(OPENCODE_SWITCH.doc, /^https:\/\//);
  for (const file of OPENCODE_SWITCH.files) names.add(file);
  for (const place of OPENCODE_SWITCH.places) names.add(place.join('.'));
  assert.deepStrictEqual(notNamed(doc.slice(from, to), [...names]), []);
});
