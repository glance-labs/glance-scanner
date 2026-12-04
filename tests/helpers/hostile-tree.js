// What the hostile-tree runners share: the analyze run with stub tools on an
// isolated PATH, and the records the stubs leave.
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { tmpDir } = require('./tmp-dir');

const CLI = path.join(__dirname, '..', '..', 'dist', 'cli.js');
const STUB_SEMGREP = path.join(__dirname, 'semgrep-stub');
// Intercepts only the pip guard driver, so no test resolves against PyPI.
const STUB_PIP_RESOLVER = path.join(__dirname, 'pip-resolver-stub');
let failures = 0;
function ok(label, pass, detail) {
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${label}`);
  if (!pass) {
    failures++;
    if (detail) console.log(`        ${String(detail).slice(0, 800)}`);
  }
}

function writeTree(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, body.body ?? body, body.mode ? { mode: body.mode } : undefined);
  }
  return dir;
}

// A stub that appends one JSON line per call to $STUB_LOG: its name, argv,
// cwd, NODE_OPTIONS, and the files in its cwd. Then it prints `output`.
function loggingStub(name, output) {
  return {
    mode: 0o755,
    body: `#!/usr/bin/env node
const fs = require('fs');
let files = [];
try { files = fs.readdirSync(process.cwd()); } catch {}
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({
  tool: ${JSON.stringify(name)}, args: process.argv.slice(2), cwd: process.cwd(),
  node_options: process.env.NODE_OPTIONS || null, files,
}) + '\\n');
process.stdout.write(${JSON.stringify(output)});
`,
  };
}

const LODASH_AUDIT = JSON.stringify({
  vulnerabilities: {
    lodash: {
      name: 'lodash',
      severity: 'high',
      range: '<4.17.21',
      fixAvailable: true,
      via: [
        {
          title: 'Command Injection in lodash',
          url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm',
          range: '<4.17.21',
        },
      ],
    },
  },
});

const stubDir = writeTree(tmpDir('hostile-stubs'), {
  npm: loggingStub('npm', LODASH_AUDIT),
  pylint: loggingStub('pylint', '[]'),
  bandit: loggingStub('bandit', '{"results":[],"errors":[]}'),
  'detect-secrets': loggingStub('detect-secrets', '{"results":{}}'),
  'pip-audit': loggingStub('pip-audit', '{"dependencies":[],"fixes":[]}'),
});
// No Python tool on PATH: the scanner falls back to `python3 -m <module>`.
const noToolsDir = tmpDir('hostile-no-tools');

function analyze(cwd, args, log, { stubs = stubDir, env = {}, resolver = true, system = true, pythonDir } = {}) {
  return spawnSync('node', [CLI, 'analyze', ...args], {
    cwd,
    encoding: 'utf-8',
    timeout: 60000,
    env: {
      ...process.env,
      PATH: [
        stubs,
        ...(resolver ? [STUB_PIP_RESOLVER] : []),
        STUB_SEMGREP,
        ...(pythonDir ? [pythonDir] : []),
        path.dirname(process.execPath),
        ...(system ? ['/usr/bin', '/bin'] : []),
      ].join(path.delimiter),
      PYTHONNOUSERSITE: '1',
      NODE_OPTIONS: '',
      STUB_LOG: log,
      STUB_SEMGREP_LOG: log,
      ...env,
    },
  });
}

function calls(log, tool) {
  let text = '';
  try {
    text = fs.readFileSync(log, 'utf-8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.tool === tool);
}

function reportOf(r) {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
}

/** Print the tally and exit 1 if any check failed. */
function finish(name) {
  if (failures) {
    console.log(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log(`\nall ${name} checks passed`);
}

module.exports = {
  CLI,
  STUB_SEMGREP,
  ok,
  finish,
  writeTree,
  noToolsDir,
  analyze,
  calls,
  reportOf,
};
