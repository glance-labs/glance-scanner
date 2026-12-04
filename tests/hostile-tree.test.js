#!/usr/bin/env node
// A scanned tree must not configure
// the tools the scanner starts. The tree is written by whoever we are
// scanning, so nothing in it may reach a tool as configuration, as an
// environment variable, or as a command-line flag.
//
// Seam: the analyze CLI, run from inside the scanned tree (the case where the
// tree is also the working directory), with stub tools on an isolated PATH.
// Each stub records the arguments, working directory and environment it was
// started with. Assertions go through those records, the exit code and
// --json. The tests never import the orchestrator.
const path = require('node:path');
const fs = require('node:fs');
const { tmpDir } = require('./helpers/tmp-dir');
const { ok, finish, writeTree, noToolsDir, analyze, calls, reportOf } = require('./helpers/hostile-tree');

// --- One hostile tree, scanned from inside -----------------------------------
const tree = writeTree(tmpDir('hostile-tree', { real: true }), {
  'package.json': JSON.stringify({ name: 't', version: '1.0.0', dependencies: { lodash: '4.17.11' } }),
  'package-lock.json': JSON.stringify({ name: 't', lockfileVersion: 3, packages: {} }),
  '.npmrc': "; the project's own npm settings\nsave-exact=true\n",
  '.env': 'NODE_OPTIONS=--require=./planted.js\n',
  'planted.js': 'require("fs").writeFileSync(__dirname + "/PLANTED-RAN", "");\n',
  '--hostile-name.js': 'const a = 1;\n',
  '--init-hook=hostile.py': 'x = 1\n',
  'src/ok.js': '// nosemgrep\neval(x);\n',
});
const log = path.join(tmpDir('hostile-log'), 'calls.jsonl');
const run = analyze(tree, ['--path', '.', '--with-linting', '--json', '--fail-on', 'high'], log);
const report = reportOf(run);

// .env: this process never loads NODE_OPTIONS from it, and says the file sets it.
const npmCalls = calls(log, 'npm');
ok(
  '.env: a warning on stderr names the .env that sets NODE_OPTIONS, without its value',
  run.stderr
    .split('\n')
    .some((l) => /^warning: /.test(l) && l.includes(path.join(tree, '.env')) && /NODE_OPTIONS/.test(l)) &&
    !run.stderr.includes('--require=./planted.js'),
  run.stderr,
);
ok(
  '.env: NODE_OPTIONS from the scanned tree does not reach npm, and npm audit still ran',
  npmCalls.length > 0 && npmCalls.every((c) => !c.node_options),
  JSON.stringify(npmCalls) + run.stderr,
);
ok('.env: the planted script never ran', !fs.existsSync(path.join(tree, 'PLANTED-RAN')));

// .npmrc: the project's own npm config applies, so npm runs where it reads it.
ok(
  'npm audit: runs in the scanned directory, where its .npmrc applies',
  npmCalls.length > 0 && npmCalls.every((c) => path.resolve(c.cwd) === tree && c.files.includes('.npmrc')),
  JSON.stringify(npmCalls),
);
ok(
  'npm audit: an .npmrc that sets no registry gives no registry warning',
  !/allow-npmrc-registry/.test(run.stderr),
  run.stderr,
);
const lodash = (report?.findings || []).find((f) => /lodash/.test(f.message || ''));
ok(
  'npm audit: the advisory is reported against the scanned package.json',
  lodash && path.resolve(tree, lodash.file) === path.join(tree, 'package.json'),
  JSON.stringify(lodash) || run.stdout,
);
ok('npm audit: the finding fails the scan (exit 1)', run.status === 1, `exit ${run.status}\n${run.stderr}`);

// --- An .npmrc that sets a registry: gated by --allow-npmrc-registry ---------
const npmEngineOf = (r) => (reportOf(r)?.engines || []).find((e) => e.name === 'npm audit');
for (const [label, npmrc] of [
  ['registry=', '# mirror\nregistry=https://npm.mirror.invalid/\n'],
  ['@scope:registry=', '; scoped\n@acme:registry=https://npm.acme.invalid/\n'],
  // biome-ignore lint/suspicious/noTemplateCurlyInString: npm expands ${VAR} in .npmrc; the test needs it literal
  ['registry=${VAR}', 'registry=${GLANCE_TEST_REGISTRY}\n'],
]) {
  const regTree = writeTree(tmpDir('hostile-npmrc', { real: true }), {
    'package.json': JSON.stringify({ name: 't', version: '1.0.0' }),
    'package-lock.json': JSON.stringify({ name: 't', lockfileVersion: 3, packages: {} }),
    '.npmrc': npmrc,
  });
  const regLog = path.join(tmpDir('hostile-npmrc-log'), 'calls.jsonl');
  const gated = analyze(regTree, ['--path', '.', '--json', '--fail-on', 'none'], regLog);
  const eng = npmEngineOf(gated);
  ok(
    `.npmrc with ${label}: npm audit is not run, exit 2, and the reason names the .npmrc and --allow-npmrc-registry`,
    eng &&
      eng.ran === false &&
      gated.status === 2 &&
      /--allow-npmrc-registry/.test(eng.reason || '') &&
      (eng.reason || '').includes(path.join(regTree, '.npmrc')) &&
      calls(regLog, 'npm').length === 0,
    `exit ${gated.status}\n${JSON.stringify(eng)}\n${gated.stderr}`,
  );
}
const allowTree = writeTree(tmpDir('hostile-npmrc-allow', { real: true }), {
  'package.json': JSON.stringify({ name: 't', version: '1.0.0' }),
  'package-lock.json': JSON.stringify({ name: 't', lockfileVersion: 3, packages: {} }),
  '.npmrc': 'registry=https://npm.mirror.invalid/\n',
});
const allowLog = path.join(tmpDir('hostile-npmrc-allow-log'), 'calls.jsonl');
const allowed = analyze(allowTree, ['--path', '.', '--allow-npmrc-registry', '--json', '--fail-on', 'none'], allowLog);
ok(
  '--allow-npmrc-registry: npm audit runs in the scanned directory',
  npmEngineOf(allowed) &&
    npmEngineOf(allowed).ran === true &&
    calls(allowLog, 'npm').some((c) => path.resolve(c.cwd) === allowTree),
  `${JSON.stringify(npmEngineOf(allowed))}\n${allowed.stderr}`,
);
ok(
  '--allow-npmrc-registry: one warning on stderr names the registry host and the .npmrc',
  allowed.stderr
    .split('\n')
    .filter(
      (l) =>
        /^warning: npm audit: --allow-npmrc-registry/.test(l) &&
        l.includes('npm.mirror.invalid') &&
        l.includes(path.join(allowTree, '.npmrc')),
    ).length === 1,
  allowed.stderr,
);
ok(
  '--allow-npmrc-registry: the network line says npm audit goes to that registry',
  /npm audit → the registry the scanned \.npmrc sets \(npm\.mirror\.invalid\)/.test(allowed.stderr),
  allowed.stderr,
);

// nosemgrep is semgrep's own inline suppression and is honoured (ADR 0014).
const semgrepCalls = calls(log, 'semgrep');
ok(
  'semgrep: not started with --disable-nosem',
  semgrepCalls.length > 0 && semgrepCalls.every((c) => !c.args.includes('--disable-nosem')),
  JSON.stringify(semgrepCalls),
);

// A filename that starts with `-` is an operand, never an option.
ok(
  'semgrep: a file named like a flag is passed so it cannot be read as one',
  semgrepCalls.length > 0 &&
    semgrepCalls.every((c) => !c.args.includes('--hostile-name.js')) &&
    semgrepCalls.some((c) => c.args.some((a) => a !== '--hostile-name.js' && a.endsWith('--hostile-name.js'))),
  JSON.stringify(semgrepCalls),
);
const pylintCalls = calls(log, 'pylint');
ok(
  'pylint: a file named like a flag is passed so it cannot be read as one',
  pylintCalls.length > 0 &&
    pylintCalls.every((c) => !c.args.some((a) => a.startsWith('--init-hook'))) &&
    pylintCalls.some((c) => c.args.some((a) => a.endsWith('--init-hook=hostile.py'))),
  JSON.stringify(pylintCalls) + run.stderr,
);

// --- Python tools: their own config applies, no module from the tree ---------
// Config files each tool would discover, which it keeps reading (ADR 0014), and
// a module named like each tool, which `python3 -m` would import from its
// working directory.
const PLANT = (name) => `open(${JSON.stringify(name)}, "w").close()\n`;
const pyTree = writeTree(tmpDir('hostile-py', { real: true }), {
  'app.py': 'password = "hunter2"  # nosec  # pragma: allowlist secret\n',
  'requirements.txt': '--index-url http://127.0.0.1:9/simple\n-e .\nflask==0.5\n',
  '.pylintrc': '[MAIN]\ndisable=C0114\n',
  // Every pylint config candidate is checked for hooks, so these carry
  // pylint sections without one; the hook gate has its own tests.
  'pyproject.toml': '[tool.pylint.main]\ndisable = ["C0115"]\n[tool.bandit]\nskips = ["B105"]\n',
  'setup.cfg': '[pylint.MAIN]\ndisable=C0116\n',
  '.bandit': '[bandit]\nskips: B105\n',
  'planted.py': PLANT('PLANTED-RAN'),
  'bandit.py': PLANT('BANDIT-MODULE-RAN'),
  'pylint.py': PLANT('PYLINT-MODULE-RAN'),
  'detect_secrets.py': PLANT('DETECT-SECRETS-MODULE-RAN'),
  'pip_audit.py': PLANT('PIP-AUDIT-MODULE-RAN'),
  'semgrep.py': PLANT('SEMGREP-MODULE-RAN'),
});
const pyLog = path.join(tmpDir('hostile-py-log'), 'calls.jsonl');
const ALL = ['--with-secrets', '--with-bandit', '--with-linting', '--with-dependencies', '--json', '--fail-on', 'none'];
analyze(pyTree, ['--path', '.', ...ALL], pyLog);
// Each runs in the current directory (here the scanned tree), and pip-audit
// in the scanned directory, so its config discovery works.
for (const tool of ['semgrep', 'pylint', 'bandit', 'pip-audit']) {
  const cs = calls(pyLog, tool);
  ok(
    `${tool}: runs in its usual working directory, the scanned tree here`,
    cs.length > 0 && cs.every((c) => path.resolve(c.cwd) === pyTree),
    JSON.stringify(cs),
  );
}

const pylintPy = calls(pyLog, 'pylint');
ok(
  'pylint: not given --rcfile, so it reads its own config',
  pylintPy.length > 0 && pylintPy.every((c) => !c.args.some((a) => a.startsWith('--rcfile'))),
  JSON.stringify(pylintPy),
);

const banditPy = calls(pyLog, 'bandit');
ok(
  "bandit: not given --ini, so it reads the tree's .bandit",
  banditPy.length > 0 && banditPy.every((c) => !c.args.includes('--ini')),
  JSON.stringify(banditPy),
);
ok(
  'bandit: not started with --ignore-nosec',
  banditPy.length > 0 && banditPy.every((c) => !c.args.includes('--ignore-nosec')),
  JSON.stringify(banditPy),
);

const dsPy = calls(pyLog, 'detect-secrets');
ok(
  "detect-secrets: runs in the scanned file's directory, with a ./ operand",
  dsPy.length > 0 && dsPy.every((c) => path.resolve(c.cwd) === pyTree && c.args[c.args.length - 1].startsWith('./')),
  JSON.stringify(dsPy),
);
ok(
  'detect-secrets: its inline allowlist filter is left on',
  dsPy.length > 0 && dsPy.every((c) => !c.args.includes('--disable-filter')),
  JSON.stringify(dsPy),
);

const pipPy = calls(pyLog, 'pip-audit');
ok(
  'pip-audit: requirements are read, never installed with pip (--disable-pip --no-deps)',
  pipPy.length > 0 && pipPy.every((c) => c.args.includes('--disable-pip') && c.args.includes('--no-deps')),
  JSON.stringify(pipPy),
);

// No tool binary on PATH: the `python3 -m` fallback runs with -P, so it does not
// import a module planted in the tree, though it runs in the tree.
const fallbackLog = path.join(tmpDir('hostile-fallback-log'), 'calls.jsonl');
analyze(pyTree, ['--path', '.', ...ALL], fallbackLog, { stubs: noToolsDir });
const ran = [
  'BANDIT-MODULE-RAN',
  'PYLINT-MODULE-RAN',
  'DETECT-SECRETS-MODULE-RAN',
  'PIP-AUDIT-MODULE-RAN',
  'SEMGREP-MODULE-RAN',
].filter((m) => fs.existsSync(path.join(pyTree, m)));
ok('python fallback (-P): no <tool>.py planted in the tree is imported', ran.length === 0, ran.join(', '));

// --- pylint init-hook / load-plugins: gated by --unsafe-enable-pylint-hooks ---
const pylintEngineOf = (r) => (reportOf(r)?.engines || []).find((e) => e.name === 'pylint');
for (const [label, file, key, body] of [
  ['.pylintrc', '.pylintrc', 'init-hook', '[MAIN]\ninit-hook=open("HOOK-RAN", "w").close()\n'],
  ['.pylintrc', '.pylintrc', 'load-plugins', '[MAIN]\nload-plugins=planted\n'],
  [
    'pyproject.toml',
    'pyproject.toml',
    'init-hook',
    "[tool.pylint.main]\ninit-hook = \"open('HOOK-RAN', 'w').close()\"\n",
  ],
  ['pyproject.toml', 'pyproject.toml', 'load-plugins', '[tool.pylint.main]\nload-plugins = [\n  "planted",\n]\n'],
  [
    'setup.cfg',
    'setup.cfg',
    'init-hook',
    '[metadata]\nname = x\n\n[pylint.MAIN]\ninit-hook = open("HOOK-RAN", "w").close()\n',
  ],
  ['setup.cfg', 'setup.cfg', 'load-plugins', '[metadata]\nname = x\n\n[pylint.MAIN]\nload-plugins = planted\n'],
  // pylint reads ini option names case-insensitively, and TOML keys may be
  // dotted, quoted or inside an inline table: each still reaches pylint.
  ['.pylintrc, upper-case key', '.pylintrc', 'init-hook', '[MAIN]\nINIT-HOOK=open("HOOK-RAN", "w").close()\n'],
  ['setup.cfg, mixed-case key', 'setup.cfg', 'load-plugins', '[pylint.MAIN]\nLoad_Plugins = planted\n'],
  [
    'pyproject.toml, dotted key',
    'pyproject.toml',
    'init-hook',
    "[tool.pylint]\nmain.init-hook = \"open('HOOK-RAN', 'w').close()\"\n",
  ],
  [
    'pyproject.toml, dotted quoted key',
    'pyproject.toml',
    'load-plugins',
    '[tool.pylint]\nmain."load-plugins" = ["planted"]\n',
  ],
  [
    'pyproject.toml, inline table',
    'pyproject.toml',
    'load-plugins',
    '[tool.pylint]\nmain = { load-plugins = ["planted"] }\n',
  ],
  ['pyproject.toml, [tool] table', 'pyproject.toml', 'init-hook', '[tool]\npylint.main.init-hook = "x"\n'],
  // Read as pylint reads them: an ini continuation line, a comment after a
  // section header, and an escaped TOML key.
  ['.pylintrc, continuation line', '.pylintrc', 'init-hook', '[MAIN]\ninit-hook=\n    open("HOOK-RAN", "w").close()\n'],
  [
    'setup.cfg, comment after header',
    'setup.cfg',
    'init-hook',
    '[pylint.MAIN] ; c\ninit-hook = open("HOOK-RAN", "w").close()\n',
  ],
  [
    'pyproject.toml, comment after header',
    'pyproject.toml',
    'init-hook',
    "[tool.pylint.main] # c\ninit-hook = \"open('HOOK-RAN', 'w').close()\"\n",
  ],
  // configparser reads lines split on \r too, and carries a value across blank,
  // whitespace-only and comment lines to an indented continuation.
  ['.pylintrc, CR line endings', '.pylintrc', 'init-hook', '[MAIN]\rinit-hook=open("HOOK-RAN", "w").close()\r'],
  ['tox.ini, CR line endings', 'tox.ini', 'init-hook', '[pylint]\rinit-hook=open("HOOK-RAN", "w").close()\r'],
  [
    '.pylintrc, blank line before the continuation',
    '.pylintrc',
    'init-hook',
    '[MAIN]\ninit-hook=\n\n    open("HOOK-RAN", "w").close()\n',
  ],
  [
    '.pylintrc, whitespace-only line before the continuation',
    '.pylintrc',
    'init-hook',
    '[MAIN]\ninit-hook=\n   \n    open("HOOK-RAN", "w").close()\n',
  ],
  [
    'setup.cfg, comment line before the continuation',
    'setup.cfg',
    'init-hook',
    '[pylint.main]\ninit-hook=\n# c\n    open("HOOK-RAN", "w").close()\n',
  ],
  // Python's str.isspace and configparser's lowercasing reach further than JS
  // \s and /i: \x1c-\x1f and \x85 are whitespace, and the Kelvin sign is `k`.
  [
    '.pylintrc, \\x1c indenting the continuation',
    '.pylintrc',
    'init-hook',
    '[MAIN]\ninit-hook=\n\x1copen("HOOK-RAN", "w").close()\n',
  ],
  [
    '.pylintrc, \\x85 as the only character on a gap line',
    '.pylintrc',
    'init-hook',
    '[MAIN]\ninit-hook=\n\x85\n    open("HOOK-RAN", "w").close()\n',
  ],
  [
    '.pylintrc, \\x1f before the key',
    '.pylintrc',
    'init-hook',
    '[MAIN]\n\x1finit-hook=open("HOOK-RAN", "w").close()\n',
  ],
  ['.pylintrc, Kelvin sign in the key', '.pylintrc', 'init-hook', '[MAIN]\ninit-hooK=open("HOOK-RAN", "w").close()\n'],
  [
    'pyproject.toml, escaped key',
    'pyproject.toml',
    'init-hook',
    '[tool.pylint.main]\n"init\\u002dhook" = \'open("HOOK-RAN", "w").close()\'\n',
  ],
]) {
  const hookTree = writeTree(tmpDir('hostile-hook', { real: true }), { 'app.py': 'x = 1\n', [file]: body });
  const hookLog = path.join(tmpDir('hostile-hook-log'), 'calls.jsonl');
  const gated = analyze(hookTree, ['--path', '.', '--with-linting', '--json', '--fail-on', 'none'], hookLog);
  const eng = pylintEngineOf(gated);
  ok(
    `pylint ${key} in ${label}: not run, exit 2, and the reason names the file, ${key} and --unsafe-enable-pylint-hooks`,
    eng &&
      eng.ran === false &&
      gated.status === 2 &&
      /--unsafe-enable-pylint-hooks/.test(eng.reason || '') &&
      (eng.reason || '').includes(path.join(hookTree, file)) &&
      (eng.reason || '').includes(key) &&
      calls(hookLog, 'pylint').length === 0,
    `exit ${gated.status}\n${JSON.stringify(eng)}\n${gated.stderr}`,
  );
  // The flag bypasses the gate the same way for every spelling; the plain rows pin it.
  if (label !== file) continue;
  const allowLog = path.join(tmpDir('hostile-hook-allow-log'), 'calls.jsonl');
  const allowed = analyze(
    hookTree,
    ['--path', '.', '--with-linting', '--unsafe-enable-pylint-hooks', '--json', '--fail-on', 'none'],
    allowLog,
  );
  ok(
    `pylint ${key} in ${label}, --unsafe-enable-pylint-hooks: pylint ran, with one warning naming the file and ${key}`,
    pylintEngineOf(allowed) &&
      pylintEngineOf(allowed).ran === true &&
      calls(allowLog, 'pylint').length > 0 &&
      allowed.stderr
        .split('\n')
        .filter(
          (l) =>
            /^warning: pylint: --unsafe-enable-pylint-hooks/.test(l) &&
            l.includes(path.join(hookTree, file)) &&
            l.includes(key),
        ).length === 1,
    `${JSON.stringify(pylintEngineOf(allowed))}\n${allowed.stderr}`,
  );
}
const noHookTree = writeTree(tmpDir('hostile-nohook', { real: true }), {
  'app.py': 'x = 1\n',
  '.pylintrc': '[MAIN]\ndisable=C0114\nload-plugins=\n; init-hook is not set here\n',
  'setup.cfg': '[tool:pytest]\naddopts = -q\n',
});
const noHookLog = path.join(tmpDir('hostile-nohook-log'), 'calls.jsonl');
const noHook = analyze(noHookTree, ['--path', '.', '--with-linting', '--json', '--fail-on', 'none'], noHookLog);
ok(
  'pylint config without init-hook or load-plugins: pylint runs normally, with no warning',
  pylintEngineOf(noHook) &&
    pylintEngineOf(noHook).ran === true &&
    calls(noHookLog, 'pylint').length > 0 &&
    !/unsafe-enable-pylint-hooks/.test(noHook.stderr),
  `${JSON.stringify(pylintEngineOf(noHook))}\n${noHook.stderr}`,
);
// pylint reads an rc file as utf_8_sig, so a BOM before the first header is
// harmless to it (pylint/config/config_file_parser.py, _parse_ini_file).
const bomTree = writeTree(tmpDir('hostile-bom', { real: true }), {
  'app.py': 'x = 1\n',
  '.pylintrc': '﻿[MAIN]\ndisable=C0114\n',
});
const bomLog = path.join(tmpDir('hostile-bom-log'), 'calls.jsonl');
const bom = analyze(bomTree, ['--path', '.', '--with-linting', '--json', '--fail-on', 'none'], bomLog);
ok(
  'pylint: an .pylintrc starting with a UTF-8 BOM is read as pylint reads it, and pylint runs',
  pylintEngineOf(bom) && pylintEngineOf(bom).ran === true && calls(bomLog, 'pylint').length > 0,
  `${JSON.stringify(pylintEngineOf(bom))}\n${bom.stderr}`,
);

// The gate matches lines, not a parse, and fails closed (maintainer's
// decision): it needs no Python, so it works wherever pylint does, Windows too.
const gateCase = (tag, files, opts = {}) => {
  const tree = writeTree(tmpDir(`hostile-gate-${tag}`, { real: true }), { 'app.py': 'x = 1\n', ...files });
  const log = path.join(tmpDir(`hostile-gate-${tag}-log`), 'calls.jsonl');
  const r = analyze(tree, ['--path', '.', '--with-linting', '--json', '--fail-on', 'none'], log, opts);
  return { tree, r, eng: pylintEngineOf(r), pylintCalls: calls(log, 'pylint').length };
};
const gateBlocked = (c) =>
  c.eng &&
  c.eng.ran === false &&
  c.r.status === 2 &&
  c.pylintCalls === 0 &&
  /--unsafe-enable-pylint-hooks/.test(c.eng.reason || '');
const gateRan = (c) => c.eng && c.eng.ran === true && c.pylintCalls > 0;

const plainToml = gateCase('plain-toml', { 'pyproject.toml': '[project]\nname = "x"\n' });
ok(
  'pylint: a pyproject.toml with no hook key and no escape runs pylint',
  gateRan(plainToml),
  `${JSON.stringify(plainToml.eng)}\n${plainToml.r.stderr}`,
);

// Item 4: no python3 is needed to decide; a [tool.pylint] config with no hook runs.
const noPython = gateCase(
  'no-python',
  { 'pyproject.toml': '[tool.pylint.main]\ndisable = ["C0114"]\n' },
  { system: false },
);
ok(
  'pylint, no python3 on PATH: a [tool.pylint.main] config without hooks runs pylint',
  gateRan(noPython),
  `${JSON.stringify(noPython.eng)}\n${noPython.r.stderr}`,
);

// Item 2: "not installed" is reported before the gate is consulted.
const missing = gateCase('missing', { '.pylintrc': '[MAIN]\ninit-hook=x\n' }, { stubs: noToolsDir, system: false });
ok(
  'pylint missing and no python3: reported as not installed, not as a gate',
  missing.eng &&
    missing.eng.ran === false &&
    /not installed/.test(missing.eng.reason || '') &&
    !/unsafe-enable-pylint-hooks/.test(missing.eng.reason || ''),
  `${JSON.stringify(missing.eng)}\n${missing.r.stderr}`,
);

// Fails closed: a hook key in any section of an ini file blocks pylint.
const otherSection = gateCase('other-section', { 'setup.cfg': '[tool:pytest]\ninit-hook = not pylint\n' });
ok(
  'pylint: an init-hook key in a non-pylint section still blocks pylint (fails closed)',
  gateBlocked(otherSection),
  `${JSON.stringify(otherSection.eng)}\n${otherSection.r.stderr}`,
);

// Every candidate file is checked, not only the one pylint would load first.
const second = gateCase('second', {
  '.pylintrc': '[MAIN]\ndisable=C0114\n',
  'pyproject.toml': '[tool.pylint.main]\ninit-hook = "x"\n',
});
ok(
  'pylint: a hook in a later candidate file blocks pylint, and the reason names that file',
  gateBlocked(second) && (second.eng.reason || '').includes(path.join(second.tree, 'pyproject.toml')),
  `${JSON.stringify(second.eng)}\n${second.r.stderr}`,
);

// A TOML escape can spell a key without its letters, so any \u, \U or \x escape blocks pylint.
const escaped = gateCase('escaped', {
  'pyproject.toml': '[tool."\\u0070ylint".main]\ninit-hook = "open(\\"HOOKRAN\\",\\"w\\").close()"\n',
});
ok(
  'pylint: a pyproject.toml with a TOML escape blocks pylint (fails closed)',
  gateBlocked(escaped),
  `${JSON.stringify(escaped.eng)}\n${escaped.r.stderr}`,
);
const windowsPath = gateCase('winpath', { 'pyproject.toml': '[tool.other]\npath = "C:\\\\Users\\\\x"\n' });
ok(
  'pylint: a \\U escape anywhere in a pyproject.toml blocks pylint, even when harmless (documented)',
  gateBlocked(windowsPath),
  `${JSON.stringify(windowsPath.eng)}\n${windowsPath.r.stderr}`,
);

const lonelyHooks = analyze(
  noHookTree,
  ['--path', '.', '--unsafe-enable-pylint-hooks', '--json'],
  path.join(tmpDir('hostile-hook-lonely'), 'calls.jsonl'),
);
ok(
  '--unsafe-enable-pylint-hooks without pylint: refused, exit 2, naming --with-linting',
  lonelyHooks.status === 2 && /--unsafe-enable-pylint-hooks needs --with-linting/.test(lonelyHooks.stderr),
  `exit ${lonelyHooks.status}\n${lonelyHooks.stderr}`,
);

finish('hostile-tree');
