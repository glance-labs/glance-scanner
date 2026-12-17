# Claims

Each row is a factual claim in the README and the test or command that proves it.
An empty cell is a failure. A proof that names a missing test is a failure.
`tests/readme-claims.test.js` checks both, and checks the flag names against
`node dist/cli.js --help`.

The network rows are the flags this program passes and the tools it starts.
They do not record a packet. What a tool then does on the network is that
tool's own promise. The line in the report is how the tools were started.

| Claim | Proof |
| --- | --- |
| The scanner in this repository is MIT licensed | `tests/readme-claims.test.js` reads `LICENSE` |
| Glance guard is not in this package or this tree | `tests/readme-claims.test.js` checks `git ls-files` and `package.json` `files`. `bash hooks/pre-push` refuses a tracked guard path |
| A release is published by `.github/workflows/release.yml` with npm provenance, by trusted publishing with no stored npm token, and an npm owner approves it | `tests/readme-claims.test.js` reads `release.yml` |
| The CLI version is the version in `package.json` | `tests/readme-claims.test.js` runs `node dist/cli.js --version` |
| `--offline` prints `Network: none.` | `tests/offline.test.js` |
| semgrep is started with `--config=p/default` and `--metrics=off` on every run, including when `~/.semgrep` already exists, and the version check stays on | `tests/offline.test.js` |
| `--offline` starts semgrep on the rules in `rules/` with `--disable-version-check`, and does not start npm audit or pip-audit | `tests/offline.test.js` |
| The network line names semgrep.dev and the npm registry, and with `--json` or `--sarif` that line is on stderr | `tests/offline.test.js` |
| `--with-dependencies` adds pypi.org, and `--verify-secrets` adds the secret providers, on the network line | `tests/offline.test.js` |
| `--with-secrets` without `--verify-secrets` passes `--no-verify` and is not on the network line | `tests/secrets-verify.test.js` and `tests/offline.test.js` |
| `--offline` together with `--repo` or `--verify-secrets` exits 2 before a tool starts | `tests/offline.test.js` |
| `surfaces` starts no external tool, even when an inventory lists code files, except `git clone` under `--repo`, which uses the network | `tests/offline.test.js` and `tests/surfaces-repo.test.js` |
| A plugin the directory walk finds, by an agent's manifest or hook file, gives the same findings as the same files installed or in the agent's own folder, and a `.mcp.json`, `commands/` folder or Laravel Voyager `hooks/hooks.json` does not make one | `tests/plugin-parity.test.js` |
| A semgrep that exits without a report is `did not run`, exit 2, and is not a clean zero | `tests/semgrep-failure.test.js` |
| `surfaces --repo` makes a shallow clone (`git clone --depth 1`) in a new temporary folder | `tests/surfaces-repo.test.js` and `tests/allowed-repo-url.test.js` |
| A new-repository scan reports instruction files (skills and hooks included), MCP configs, and editor tasks that run when a folder opens | `tests/discovery.test.js` (G1) and `tests/autorun.test.js` |
| Hermes `skills/.hub/` is not read at home or in a profile. An instruction-file finding found only in a Hermes `skills/.archive/`, at home, in a profile or under `$HERMES_HOME`, is `info` with `archived`. If the same text is also in a live skill, the finding keeps its severity and names the live copy | `tests/discovery.test.js` (HA3, HA4, HA5, HA6 and HA7) |
| An instruction-file finding found only in a script or code file under a skill's test folder is `info` with `test_fixture`; markdown and files the agent loads by name or location keep their severity, and so does `--policy strict` | `tests/test-fixture-context.test.js` |
| `surfaces` fails on `high` by default: a `medium` finding exits 0, a `high` one exits 1, and `--fail-on medium` makes a `medium` one exit 1 | `tests/exit-codes.test.js` |
| A clean `surfaces` scan exits 0 with `nothing to report.` | `tests/exit-codes.test.js` |
| The text report names a finding by file and line, withholds the matched text, and `--evidence` adds it | `tests/discovery.test.js` (C16b) |
| An unpinned `npx -y` fetch is flagged (`unpinned_remote_exec`, medium), and so is a remote script piped into a shell (`piped_remote_shell`, high) | `tests/surfaces.test.js` |
| A skill file that cannot be read exits 2 with `scan incomplete:` | `tests/exit-codes.test.js` |
| A `--dir` that does not exist, as after a failed clone, exits 2 with `error: Directory does not exist` | `tests/exit-codes.test.js` and `tests/discovery.test.js` |
| A folder with no skill or agent file prints `scanned 0` and `Nothing found to scan`, says nothing was checked, and exits 0 | `tests/discovery.test.js` (C16) |
| `analyze` on a folder with no file it scans says nothing was checked and exits 0, and its SARIF log carries a `glance/nothing-scanned` note | `tests/zero-files.test.js` and `tests/sarif.test.js` |
| A script in an agent's hooks folder is read, and scripts in a cloned skill folder are not | `tests/discovery.test.js` (G1 and G10) |
| A task set to run when a folder opens in an editor is a known auto-run surface (`autorun_on_open`) | `tests/autorun.test.js` |
| `surfaces` with no flag says home and global paths were not checked | `tests/discovery.test.js` |
| The sample report under Try it in one line is the CLI's output on `tests/fixtures/readme-demo/`, with an empty home directory, and that run exits 1 | `tests/readme-demo.test.js` |
| `surfaces --json` withholds matched text unless `--evidence` is passed | `tests/discovery.test.js` |
| A planted config in the scanned tree is ignored and named, and there is no `off` policy | `tests/surfaces.test.js` |
| `--json` then carries `global_common_paths.checked: false`, and with the flag `checked: true` | `tests/discovery.test.js` |
| The default global scan says the locations were checked and prints each one it found, and `--json` lists the same found locations | `tests/discovery.test.js` (C24a and C24b) |
| `surfaces` and `surfaces --dir .` are the same scan | `tests/discovery.test.js` |
| `--inventory` cannot be combined with `--dir` or `--scan-global-common-paths` | `tests/discovery.test.js` |
| The coverage matrix folder and MCP cells match `discover.ts`. Instruction cells, and red versus dash, are taken from each agent's documentation and are not checked against the code | `tests/discovery.test.js` |
| The path examples under What it reads are files the walk reads | `tests/discovery.test.js` |
| The walk skips symlinks outside a harness folder, binaries, `.git`, `node_modules` and credential files, and stops at depth 6 | `tests/discovery.test.js`, `tests/walk-depth.test.js` |
| The auto-run and CI-script walk follows a symlink to a target inside the scan, names its files by the link's path, never enters a session store or credential folder that way, and reports a linked folder past its budget of 20,000 entries | `tests/walk-depth.test.js` |
| A skipped folder holding `SKILL.md` below a `skill` or `skills` folder is read, and `.git` and `node_modules` never are | `tests/discovery.test.js`, `tests/walk-depth.test.js` |
| A file that will not open in an agent folder, or a directory the walk cannot list, is named and exits 2 | `tests/discovery.test.js`, `tests/exit-codes.test.js` and `tests/sarif.test.js` |
| A present MCP config that does not parse, or an MCP-only file with no server map, exits 2 and is named | `tests/discovery.test.js` and `tests/exit-codes.test.js` |
| Memory findings keep the file and line and withhold matched text unless `--include-memory-evidence` | `tests/discovery.test.js` |
| A fenced directive is `fenced_directive` at medium under `balanced`, and as written under `strict` | `tests/surfaces.test.js` |
| `piped_remote_shell` is high, including a fenced copy | `tests/surfaces.test.js` |
| An instruction to send data anywhere other than the user is `exfiltration_instruction`: critical for a secret, high for the user's logs, code, files or conversation, medium for errors, feedback, usage, telemetry, facts about the user or machine, or data it doesn't name | `tests/exfil-report.test.js` |
| `obfuscated_text` fires on a mixed-script word | `tests/surfaces.test.js` |
| Auto-run categories and the allowlist behave as the auto-run table says | `tests/autorun.test.js`, `tests/autorun-allowlist.test.js`, `tests/autorun-agent-folders.test.js` and `tests/autorun-sessions.test.js` |
| A hook in a skill's `SKILL.md` frontmatter is `autorun_hook` on the `SKILL.md`, in a plugin, a project or `~/.claude/skills`, and malformed frontmatter never hides the body's findings; frontmatter that will not parse makes the scan incomplete only when it has a `hooks:` key | `tests/autorun.test.js` and `tests/set-g.test.js` |
| A hook in a Claude subagent's frontmatter is `autorun_hook` on the agent file, in `.claude/agents` at any depth or `~/.claude/agents`, under the same rules as a skill's; so is a hook in a command file's frontmatter, in `.claude/commands` at any depth, `~/.claude/commands` or a plugin's `commands/`; frontmatter hooks in any other `.md`, a plugin's `agents/` and anything under `.claude/plugins/` included, are not read | `tests/autorun.test.js` |
| A script that a hook or another auto-run config runs is read too, wherever it sits in the scanned directory | `tests/hook-config-scripts.test.js` |
| A settings file with no MCP server is still checked: `Bash(*)` or bare `Bash` allow, `enableAllProjectMcpServers: true`, an off-loopback `*_BASE_URL`, and an MCP `autoApprove` or `alwaysAllow` of `*` or `Tool(*)`. A deny wildcard, `Bash(git status)`, `Read`, `Read(*)` in `permissions.allow`, a loopback base URL, a non-URL base value and a named tool stay quiet. A curl-to-sh hook is detected | `tests/settings.test.js` |
| `analyze --inventory` scans `code_files` and runs dependency engines in `project_dir` | `tests/analyze-inventory.test.js` |
| `analyze --json` records `dir`, and a relative path resolves against it. `analyze` with no target scans the current directory and records it as `dir`. `analyze --repo` sets `dir` to the clone and `repo` to the URL. `--keep-clone` leaves the clone. An `--inventory` report has no `dir` | `tests/finding-paths.test.js` and `tests/repo-lockfile.test.js` |
| `--repo` accepts only `https://` and `git@host:path` URLs, allows a username, rejects a password, and clones with `git` argv rather than a shell | `tests/allowed-repo-url.test.js` |
| `surfaces --repo` runs the same `git clone` as `analyze --repo`, walks the clone, sets `dir` to the clone and `repo` to the URL, and deletes the clone unless `--keep-clone`. A failed clone exits 2. Combining `--repo` with `--dir` or `--inventory` exits 2 before anything is cloned | `tests/surfaces-repo.test.js` |
| A SIGINT or SIGTERM while git is cloning, from Ctrl-C or sent to the scanner alone, stops git, deletes the partial clone even with `--keep-clone`, and exits 130 or 143, on `surfaces` and `analyze`. A signal to git alone is a failed clone, exit 2. A signal during the `surfaces` scan ends the run as without `--repo`, and leaves the clone in the temp folder | `tests/surfaces-repo.test.js` |
| `analyze` accepts `--ignore-tree-config`. Under `--repo`, a clone that holds `.glance/baseline.yml` or `.glance/allow.yml` gets a warning that `analyze` does not read them and `surfaces` would, and `--json` lists them under `tree_config` | `tests/surfaces-repo.test.js` |
| `--ignore-tree-config` leaves the scanned tree's `.glance/baseline.yml` and `.glance/allow.yml` unread, with `--dir` or `--repo`; a `--baseline` file still applies. Without it, a `--repo` clone that holds either file gets a warning naming the flag. `--json` lists the files under `tree_config` | `tests/surfaces-repo.test.js` |
| `--repo` with no lockfile runs `npm install --package-lock-only --ignore-scripts` inside the clone, says so, and deletes the clone. `--path` does not generate a lockfile | `tests/repo-lockfile.test.js` |
| `analyze --path` with a `package.json` and no lockfile exits 2 | `tests/exit-codes.test.js` |
| This README does not quote a count of `p/default` rules | `tests/readme-claims.test.js` |
| The engine header says `Static analysis (no API key).` The sample counts are the shape of the line | `tests/readme-claims.test.js` and `tests/offline.test.js` |
| A partial or skipped semgrep run is not printed as a clean one, and a timeout is exit 2 | `tests/semgrep-skip.test.js` and `tests/scan-coverage.test.js` |
| `analyze` does not give semgrep a `*.min.js` file, whatever its content, and gives it every other file. It names each skipped file, and exits 2 unless `--allow-skip-minified` | `tests/semgrep-minified.test.js` |
| `analyze` scans dot-folders, always skips `.git` and `node_modules`, and reports directories `--exclude` skipped | `tests/scan-coverage.test.js` |
| Known-malicious package names are flagged from a manifest or lockfile with no network | `tests/package-denylist.test.js` |
| `install-tools` treats `externally-managed-environment` as PEP 668, retries through pipx, and does not tell you to re-run the pip command that failed | `tests/install-tools-pep668.test.js` |
| An audit-only run does not say to fix something before shipping, and a zero-finding run does not say clean | `tests/verdict.test.js` |
| SQL built with a template literal is missed, and a `todo` in `tests/validate.test.js` asserts it is detected. The `+` form is caught by `rules/js-sql-concat.yaml` | `tests/validate.test.js` |
| pip-audit reads requirement files at the top of the scanned directory, not a nested one, and a requirements file wins over `pyproject.toml` | `tests/pip-audit-scope.test.js` |
| A tree with only `setup.py` is not a supported pip-audit project, and that is not an incomplete scan | `tests/failed-tools.test.js` |
| pip-audit is given two minutes | `tests/readme-claims.test.js` checks that the built CLI's exported `PIP_AUDIT_TIMEOUT_MS` is 120000 |
| `--sarif` is SARIF 2.1.0, omits matched text, keeps one result per location, and is byte-identical for the same tree | `tests/sarif.test.js` |
| A SARIF log cut at 25,000 results is an incomplete scan, exit 2 | `tests/sarif.test.js` and `tests/ai-analyze-check.test.js` |
| A baselined finding prints a `baselined:` line with its reason | `tests/baseline.test.js` |
| A baselined finding is not a SARIF result | `tests/baseline.test.js` |
| Rule ids are pinned, and a replaced id is listed in `deprecatedIds` | `tests/sarif.test.js` and `tests/fixtures/sarif/rule-ids.txt` |
| An advisory has no line number | `tests/sarif.test.js` |
| Paths under `--repo` are relative to the clone | `tests/finding-paths.test.js` |
| The flag names in the README tables match `node dist/cli.js --help` | `tests/readme-claims.test.js` |
| `--root` is rejected and the hint points at `--dir` | `tests/autorun.test.js` |
| `.glance/baseline.yml` suppresses one finding by category and id, and a bad entry exits 2 | `tests/baseline.test.js` |
| `.glance/allow.yml` is an exact match, and a bad entry exits 2 | `tests/autorun.test.js`, `tests/autorun-allowlist.test.js` and `tests/config-yaml.test.js` |
| `.env` is never loaded, so a scanned repository's `.env` cannot move the allowlist | `tests/autorun-allowlist.test.js` |
| Exit 0, 1 and 2, and 2 winning over 1, match the exit-code table. `--fail-on none` still exits 2 when the scan is incomplete | `tests/exit-codes.test.js` |
| A value from a scanned tree is escaped with `src/render-safe.ts` | `tests/render-safe.test.js`. `npm test` runs `tools/render-safety.js` |
| A report written to a pipe is not truncated | `tests/pipe.test.js` |
| `--verbose` stays on stderr and does not echo scanned values | `tests/verbose.test.js` |
| Findings are not reused from a previous scan. A second scan runs the static engines again | `tests/rescan.test.js` |
| The Benchmarks section links a surfaces run under `docs/benchmarks/false-positives/surfaces/` and quotes a scanner commit from that run | `tests/readme-claims.test.js` |
| CONTRIBUTING.md, `docs/`, `tests/` and fixtures are not in the npm tarball | `tests/contributing-not-packed.test.js` |
| `npx skills add glance-labs/glance-scanner --skill triage-findings` installs a skill named `triage-findings` from `skills/` | `tests/readme-claims.test.js` checks the skill's `name` matches its folder |
| `npx skills add glance-labs/glance-scanner --skill scanner-ai-analyze` installs a skill named `scanner-ai-analyze` from `skills/` | `tests/readme-claims.test.js` checks the skill's `name` matches its folder |
| `ai-analyze-check` refuses a report that differs from the `analyze --json` schema, a path outside the directory, and a line past the end of the file | `tests/ai-analyze-check.test.js` |
| `ai-analyze-check --sarif` uses rule ids `ai_analyze/<category>` and meets GitHub's ingestion rules | `tests/ai-analyze-check.test.js` |
| `ai-analyze-check` itself starts no tool and uses no network | `tests/ai-analyze-check.test.js` runs it under `node --permission`, which refuses child processes, with `tests/helpers/net-tripwire.js`, which exits on any connect or DNS lookup |
| "Models for the agent skills" is a recommendation only, not a requirement, and each model in its table reads "or newer" | `tests/readme-claims.test.js` |
| `analyze` and the `scanner-ai-analyze` corpus report give the same category ids, and the same id for the shipped SQL rule, so `triage-findings` can merge them | `tests/scanner-ai-analyze-skill.test.js` |
