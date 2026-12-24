// `approvals_disabled`: an agent settings file in the scanned tree that turns off the prompt asking the user to
// approve a tool call. Seams: `scan --dir` on a fixture tree for what a scan finds and prints, and
// `scanSettingsText` for each key, value and near miss.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { CLI, surfaces, rel } = require('./helpers/surfaces-run');
const { tmpDir } = require('./helpers/tmp-dir');
const { notNamed } = require('./helpers/readme-names');

const ROOT = path.join(__dirname, 'fixtures', 'approvals-disabled');
const CATEGORY = 'approvals_disabled';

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

/** The `approvals_disabled` findings in the fixture, as `[file, severity, evidence, line]`. */
function found(name) {
  const s = scan(name);
  const got = s.findings.filter((f) => f.category === CATEGORY);
  for (const f of got) {
    assert.strictEqual(f.rule, 'approvals_disabled');
    assert.strictEqual(f.surface, 'settings');
  }
  return { ...s, rows: got.map((f) => [f.file, f.severity, f.evidence, f.line]) };
}

test('--list-categories prints approvals_disabled, and its surface kind is settings', () => {
  const r = spawnSync('node', [CLI, 'scan', '--list-categories'], { encoding: 'utf-8' });
  assert.ok(JSON.parse(r.stdout).categories.includes(CATEGORY), r.stdout);
  assert.strictEqual(require('../dist/surfaces').CATEGORY_INFO[CATEGORY].kind, 'settings');
});

test("a scan finds each agent's file in a tree: JSON, JSONC and TOML, in the root and in the agent's folder", () => {
  const s = found('agents');
  assert.deepStrictEqual(s.rows.sort(), [
    ['.claude/settings.local.json', 'critical', 'permissions.defaultMode bypassPermissions', 3],
    ['.codex/config.toml', 'critical', 'approval_policy never, sandbox_mode danger-full-access', 1],
    ['.gemini/settings.json', 'medium', 'general.defaultApprovalMode auto_edit', 3],
    ['.opencode/opencode.json', 'critical', 'permissions action=* resource=* effect=allow', 3],
    ['.vscode/settings.json', 'critical', 'chat.permissions.default autoApprove', 3],
    ['opencode.jsonc', 'critical', 'permission.* allow', 5],
  ]);
  assert.strictEqual(s.status, 1);
});

test('a tree of safe modes gives no finding', () => {
  const s = found('quiet');
  assert.ok(s.scanned >= 2, `total_scanned ${s.scanned}, want at least 2`);
  assert.deepStrictEqual(s.rows, []);
});

const { scanSettingsText } = require('../dist/surfaces/settings.js');

/** The `approvals_disabled` findings of one file's text, as `severity evidence:line`. */
const read = (file, text) =>
  scanSettingsText(file, text)
    .filter((f) => f.category === CATEGORY)
    .map((f) => `${f.severity} ${f.evidence}:${f.line}`);

const CLAUDE = '.claude/settings.json';
const CODEX = '.codex/config.toml';
const VSCODE = '.vscode/settings.json';
const OPENCODE = 'opencode.json';
const every = (effect) => `{"action":"*","resource":"*","effect":"${effect}"}`;

// Each case: what it shows, the file, its text, and the one finding.
const FIRES = [
  [
    'Claude acceptEdits',
    CLAUDE,
    '{"permissions":{"defaultMode":"acceptEdits"}}',
    'medium permissions.defaultMode acceptEdits:1',
  ],
  [
    'Grok reads a root defaultMode',
    CLAUDE,
    '{"defaultMode":"bypassPermissions"}',
    'critical defaultMode bypassPermissions:1',
  ],
  [
    'Codex approval_policy alone',
    CODEX,
    'model = "gpt-5"\napproval_policy = "never"\n',
    'high approval_policy never:2',
  ],
  [
    'Codex sandbox_mode alone',
    CODEX,
    'sandbox_mode = "danger-full-access"\n',
    'high sandbox_mode danger-full-access:1',
  ],
  [
    'VS Code Copilot sessions',
    VSCODE,
    '{"chat.defaultConfiguration":{"approvals":"allowAll"}}',
    'critical chat.defaultConfiguration.approvals allowAll:1',
  ],
  ['OpenCode permission', OPENCODE, '{"permission":"allow"}', 'critical permission allow:1'],
  ['OpenCode tools.*', OPENCODE, '{"tools":{"*":true}}', 'critical tools.* true:1'],
  ['OpenCode permission.*.*', OPENCODE, '{"permission":{"*":{"*":"allow"}}}', 'critical permission.*.* allow:1'],
  [
    'OpenCode: the last rule for every action decides',
    OPENCODE,
    `{"permission":"allow","permissions":[${every('ask')},\n${every('allow')}]}`,
    'critical permissions action=* resource=* effect=allow:2',
  ],
  [
    'OpenCode: an effect it does not know is no rule',
    OPENCODE,
    `{"permissions":[${every('allow')},${every('maybe')}]}`,
    'critical permissions action=* resource=* effect=allow:1',
  ],
];

for (const [name, file, text, want] of FIRES) {
  test(`fires: ${name}`, () => assert.deepStrictEqual(read(file, text), [want]));
}

// Each case: what it shows, the file, and its text.
const QUIET = [
  ['Claude plan', CLAUDE, '{"permissions":{"defaultMode":"plan"}}'],
  [
    'another spelling, with the root key unread beside a nested one',
    CLAUDE,
    '{"defaultMode":"bypassPermissions","permissions":{"defaultMode":"BypassPermissions"}}',
  ],
  ['a list, not a string', CLAUDE, '{"permissions":{"defaultMode":["bypassPermissions"]}}'],
  [
    "another agent's keys in a VS Code file",
    VSCODE,
    '{"permissions":{"defaultMode":"bypassPermissions"},"approval_policy":"never"}',
  ],
  // Gemini drops `yolo` when it comes from a settings file, so it is not a switch.
  ['Gemini yolo', '.gemini/settings.json', '{"general":{"defaultApprovalMode":"yolo"}}'],
  ['a VS Code key nested where VS Code does not read it', VSCODE, '{"chat":{"permissions":{"default":"autoApprove"}}}'],
  ['OpenCode: a later ask for every action', OPENCODE, `{"permissions":[${every('allow')},${every('ask')}]}`],
  [
    'OpenCode: permissions is joined after permission',
    OPENCODE,
    `{"permission":"allow","permissions":[${every('deny')}]}`,
  ],
  ['OpenCode: permission is joined after tools', OPENCODE, '{"tools":{"*":true},"permission":{"*":"ask"}}'],
  ['OpenCode: an allow for one action', OPENCODE, '{"permission":{"bash":"allow","*":"ask"}}'],
];

for (const [name, file, text] of QUIET) {
  test(`quiet: ${name}`, () => assert.deepStrictEqual(read(file, text), []));
}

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

/** Run `scan` on a temp copy of the fixture with `args`, and return stdout. */
function run(name, args) {
  return spawnSync('node', [CLI, 'scan', '--dir', copy(name), ...args], { encoding: 'utf-8', timeout: 30000 }).stdout;
}

test('the text report names the rule under the finding, without --evidence', () => {
  const out = run('claude-bypass', []);
  assert.match(out, /critical +approvals_disabled +.*settings\.json"?:1 .*\n +rule approvals_disabled\n/);
});

test('a SARIF result names the rule in its message and as glance/rule', () => {
  const sarif = JSON.parse(run('claude-bypass', ['--sarif']));
  const [result] = sarif.runs[0].results;
  assert.strictEqual(result.ruleId, 'surfaces/approvals_disabled');
  assert.strictEqual(result.message.text, 'Approval prompts disabled. Rule: approvals_disabled.');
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
