# Claims

Each row is a factual claim in the README and the test or command that proves it.
An empty cell is a failure. A proof that names a missing test is a failure.
`tests/readme-claims.test.js` checks both, and checks the flag names against
`node dist/cli.js --help`.

The network row is about what this program starts. It does not record a
packet.

| Claim | Proof |
| --- | --- |
| The scanner in this repository is licensed under the Apache License 2.0 | `tests/readme-claims.test.js` reads `LICENSE` and `NOTICE`, and checks that the package ships both |
| Glance guard is not in this package or this tree | `tests/readme-claims.test.js` checks `git ls-files` and `package.json` `files`. `bash hooks/pre-push` refuses a tracked guard path |
| The CLI version is the version in `package.json` | `tests/readme-claims.test.js` runs `node dist/cli.js --version` |
| `scan` starts no external tool and never uses the network, whatever the scanned directory holds, except `git clone` under `--repo` | `tests/no-external-tools.test.js` runs it under `node --permission`, which refuses child processes, with `tests/helpers/net-tripwire.js`. `tests/surfaces-repo.test.js` covers `--repo` |
| An inventory's `code_files` are never read, and a `note:` on stderr says so | `tests/no-external-tools.test.js` |
| `scan` takes the directory as an argument or with `--dir`, and naming it both ways exits 2. `surfaces` is the old name and runs the same scan. `analyze` and `install-tools` are unknown commands. `glance-scanner` with no command prints help and exits 2 | `tests/cli-commands.test.js` |
| A plugin the directory walk finds, by an agent's manifest or hook file, gives the same findings as the same files installed or in the agent's own folder, and a `.mcp.json`, `commands/` folder or Laravel Voyager `hooks/hooks.json` does not make one | `tests/plugin-parity.test.js` |
| Every text file in OpenCode's plugin folders and Pi's extension folders is read; in code, the prompt rules read comments and prompt strings, such as a tool's `description`, and skip the rest | `tests/agent-plugin-code.test.js` |
| `scan --repo` makes a shallow clone (`git clone --depth 1`) in a new temporary folder | `tests/surfaces-repo.test.js` and `tests/allowed-repo-url.test.js` |
| A new-repository scan reports instruction files (skills and hooks included), MCP configs, and editor tasks that run when a folder opens | `tests/discovery.test.js` (G1) and `tests/autorun.test.js` |
| Hermes `skills/.hub/` is not read at home or in a profile. An instruction-file finding found only in a Hermes `skills/.archive/`, at home, in a profile or under `$HERMES_HOME`, is `info` with `archived`. If the same text is also in a live skill, the finding keeps its severity and names the live copy | `tests/discovery.test.js` (HA3, HA4, HA5, HA6 and HA7) |
| An instruction-file finding found only in a script or code file under a skill's test folder is `info` with `test_fixture`; markdown and files the agent loads by name or location keep their severity, and so does `--policy strict` | `tests/test-fixture-context.test.js` |
| A finding in an instruction file is rated by, and reported at, the most exposed path that reaches its text: a live link the walk follows to an archived skill or a skill's test script, or a live copy, keeps the finding's severity, and so does a script run by a command the [auto-run check](../README.md#auto-run-surfaces) reads. Text found only in archived and test copies is `info` under `balanced`. Identical files are each read as their own file type | `tests/symlinked-instructions.test.js`, `tests/link-order.test.js`, `tests/copied-skills.test.js` |
| `scan` fails on `high` by default: a `medium` finding exits 0, a `high` one exits 1, and `--fail-on medium` makes a `medium` one exit 1 | `tests/exit-codes.test.js` |
| A clean scan exits 0 with `nothing to report.` | `tests/exit-codes.test.js` |
| The text report names a finding by file and line, withholds the matched text, and `--evidence` adds it | `tests/discovery.test.js` (C16b) |
| An unpinned `npx -y` fetch is flagged (`unpinned_remote_exec`, medium), and so is a remote script piped into a shell (`piped_remote_shell`, high) | `tests/surfaces.test.js` |
| A skill file that cannot be read exits 2 with `scan incomplete:` | `tests/exit-codes.test.js` |
| A directory that does not exist, as after a failed clone, exits 2 with `error: Directory does not exist` | `tests/exit-codes.test.js` and `tests/discovery.test.js` |
| A folder with no skill or agent file prints `scanned 0` and `Nothing found to scan`, says nothing was checked, and exits 0 | `tests/discovery.test.js` (C16) |
| A script in an agent's hooks folder is read, and scripts in a cloned skill folder are not | `tests/discovery.test.js` (G1 and G10) |
| A task set to run when a folder opens in an editor is a known auto-run surface (`autorun_on_open`) | `tests/autorun.test.js` |
| `scan` with no flag says home and global paths were not checked | `tests/discovery.test.js` |
| The sample report under Try it in one line is the CLI's output on `tests/fixtures/readme-demo/`, with an empty home directory, and that run exits 1 | `tests/readme-demo.test.js` |
| `scan --json` withholds matched text unless `--evidence` is passed | `tests/discovery.test.js` |
| A planted config in the scanned tree is ignored and named, and there is no `off` policy | `tests/surfaces.test.js` |
| `--json` then carries `global_common_paths.checked: false`, and with the flag `checked: true` | `tests/discovery.test.js` |
| The default global scan says the locations were checked and prints each one it found, and `--json` lists the same found locations | `tests/discovery.test.js` (C24a and C24b) |
| `scan` and `scan --dir .` are the same scan | `tests/discovery.test.js` and `tests/cli-commands.test.js` |
| `--inventory` cannot be combined with a directory or `--scan-global-common-paths` | `tests/discovery.test.js` |
| The coverage matrix folder and MCP cells match `discover.ts`, and the README and `docs/coverage.md` copies are the same. Instruction cells, and red versus dash, are taken from each agent's documentation and are not checked against the code | `tests/discovery.test.js` |
| Of a Claude Desktop extension's files, only `manifest.json` is scanned: its MCP server, and its descriptions and prompts as instructions. Its bundled code is not read, its settings file is parsed for `isEnabled` only, an extension switched off there is skipped, and the keys in its settings never reach a report | `tests/claude-desktop-extensions.test.js` (DX1, DX3, DX4, DX5, DX6, DX8, DX9, DX10 and DX12) |
| The path examples under What it reads, in `docs/coverage.md`, are files the walk reads | `tests/discovery.test.js` |
| The walk skips binaries, `.git`, `node_modules` and credential files, and stops at depth 6 | `tests/discovery.test.js`, `tests/walk-depth.test.js` |
| The walk follows a project symlink an agent loads, to an instruction file, MCP config or agent folder. One that leaves the scan or names a credential file is not opened and exits 2, and a dangling one is skipped. A file also read by its own path is reported again only for what the link adds. Past 20,000 entries behind such links, a linked folder is reported | `tests/symlinked-instructions.test.js` |
| The walk reads a linked file or folder inside an agent folder, a skill or a plugin folder as a plain one. A link there that leaves the scan or names a credential or session file is never opened and exits 2, and so is a script an auto-run config runs through such a link. A home or global folder may link out of itself, never to such a file | `tests/link-table.test.js`, `tests/linked-agent-folders.test.js` |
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
| `--repo` accepts only `https://` and `git@host:path` URLs, allows a username, rejects a password, and clones with `git` argv rather than a shell | `tests/allowed-repo-url.test.js` |
| `scan --repo` walks the clone, sets `dir` to the clone and `repo` to the URL, and deletes the clone unless `--keep-clone`. A failed clone exits 2. Combining `--repo` with `--dir` or `--inventory` exits 2 before anything is cloned | `tests/surfaces-repo.test.js` |
| A SIGINT or SIGTERM while git is cloning, from Ctrl-C or sent to the scanner alone, stops git, deletes the partial clone even with `--keep-clone`, and exits 130 or 143. A signal to git alone is a failed clone, exit 2. A signal during the scan ends the run as without `--repo`, and leaves the clone in the temp folder | `tests/surfaces-repo.test.js` |
| `--ignore-tree-config` leaves the scanned tree's `.glance/baseline.yml` and `.glance/allow.yml` unread, with `--dir` or `--repo`; a `--baseline` file still applies. Without it, a `--repo` clone that holds either file gets a warning naming the flag. `--json` lists the files under `tree_config` | `tests/surfaces-repo.test.js` |
| `--sarif` is SARIF 2.1.0, omits matched text, keeps one result per location, and is byte-identical for the same tree | `tests/sarif.test.js` |
| A SARIF log cut at 25,000 results is an incomplete scan, exit 2 | `tests/sarif.test.js` and `tests/ai-analyze-check.test.js` |
| A baselined finding prints a `baselined:` line with its reason | `tests/baseline.test.js` |
| A baselined finding is not a SARIF result | `tests/baseline.test.js` |
| Rule ids are pinned, and a replaced id is listed in `deprecatedIds` | `tests/sarif.test.js` and `tests/fixtures/sarif/rule-ids.txt` |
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
| The Benchmarks section links a surfaces run under `docs/benchmarks/false-positives/surfaces/` and quotes a scanner commit from that run | `tests/readme-claims.test.js` |
| CONTRIBUTING.md, `docs/`, `tests/` and fixtures are not in the npm tarball | `tests/contributing-not-packed.test.js` |
| No README workflow or hook example runs the scanner with `npx`, and a block that runs `npx glance-scanner scan .` says to run it only from a trusted folder: `npx` would run a copy that the scanned folder ships | `tests/readme-claims.test.js` |
| `npx skills add glance-labs/glance-scanner --skill triage-findings` installs a skill named `triage-findings` from `skills/` | `tests/readme-claims.test.js` checks the skill's `name` matches its folder |
| `npx skills add glance-labs/glance-scanner --skill scanner-ai-analyze` installs a skill named `scanner-ai-analyze` from `skills/` | `tests/readme-claims.test.js` checks the skill's `name` matches its folder |
| `ai-analyze-check` refuses a report that differs from the `scanner-ai-analyze` report schema, a path outside the directory, and a line past the end of the file | `tests/ai-analyze-check.test.js` |
| `ai-analyze-check --sarif` uses rule ids `ai_analyze/<category>` and meets GitHub's ingestion rules | `tests/ai-analyze-check.test.js` |
| `ai-analyze-check` itself starts no tool and uses no network | `tests/ai-analyze-check.test.js` runs it under `node --permission`, which refuses child processes, with `tests/helpers/net-tripwire.js`, which exits on any connect or DNS lookup |
| The `triage-findings` skill lets the agent search the web and tells it to build queries from the report's category, rule id, advisory id and package name, never from the text of a scanned file, and never to fetch a URL from a scanned file or the report. It is given no tool that fetches a URL. `scanner-ai-analyze` is given no web tool | `tests/readme-claims.test.js` reads each skill's `allowed-tools` and the instruction in `skills/triage-findings/SKILL.md` |
| "Models for the agent skills" is a recommendation only, not a requirement, and each model in its table reads "or newer" | `tests/readme-claims.test.js` |
