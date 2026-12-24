# Claims

The README's main promises, and the test or command that proves each. This is
not a copy of the README: rewording or adding README prose needs no row here.

Add a row only on purpose, when a pull request makes a new promise a user
relies on to trust the scanner, and say so in the pull request. Behavior the
README merely describes is proved by its own tests, not by a row here.

`tests/readme-claims.test.js` checks that each proof names a test that exists,
or `bash tools/boundary-check.sh`.
It also checks the flag tables against `node dist/cli.js --help`.

| Claim | Proof |
| --- | --- |
| `scan` starts no external tool and never uses the network, whatever the scanned directory holds, except `git clone` under `--repo`. `ai-analyze-check` starts no tool and uses no network | `tests/no-external-tools.test.js` and `tests/ai-analyze-check.test.js` run them under `node --permission`, which refuses child processes, with `tests/helpers/net-tripwire.js`. `tests/surfaces-repo.test.js` covers `--repo` |
| `--repo` accepts only `https://` and `git@host:path` URLs, rejects a password, clones with `git` argv rather than a shell, and deletes the clone unless `--keep-clone` | `tests/allowed-repo-url.test.js` and `tests/surfaces-repo.test.js` |
| A new-repository scan reports instruction files (skills and hooks included), MCP configs, and editor tasks that run when a folder opens | `tests/discovery.test.js` (G1) and `tests/autorun.test.js` |
| A script that a hook or another auto-run config runs is read too, wherever it sits in the scanned directory | `tests/hook-config-scripts.test.js` |
| An unpinned `npx -y` fetch is flagged (`unpinned_remote_exec`, medium), and so is a remote script piped into a shell (`piped_remote_shell`, high) | `tests/surfaces.test.js` |
| An instruction to send data anywhere other than the user is `exfiltration_instruction`: critical for a secret, high for the user's logs, code, files or conversation, medium for errors, feedback, usage, telemetry, facts about the user or machine, or data it doesn't name | `tests/exfil-report.test.js` |
| The text report and `--sarif` withhold matched text unless `--evidence` is passed | `tests/discovery.test.js` and `tests/sarif.test.js` |
| `scan --json` withholds matched text unless `--evidence` is passed | `tests/discovery.test.js` |
| A planted config in the scanned tree is ignored and named, and there is no `off` policy | `tests/surfaces.test.js` |
| `.env` is never loaded, so a scanned repository's `.env` cannot move the allowlist | `tests/autorun-allowlist.test.js` |
| `scan` fails on `high` by default: a `medium` finding exits 0, a `high` one exits 1, and `--fail-on medium` makes a `medium` one exit 1 | `tests/exit-codes.test.js` |
| A clean scan exits 0 with `nothing to report.` | `tests/exit-codes.test.js` |
| A folder with no skill or agent file prints `scanned 0` and `Nothing found to scan`, says nothing was checked, and exits 0 | `tests/discovery.test.js` (C16) |
| Exit 0, 1 and 2 match the exit-code table | `tests/exit-codes.test.js` |
| The default global scan says the locations were checked and prints each one it found, and `--json` lists the same found locations | `tests/discovery.test.js` (C24a and C24b) |
| Rule ids are pinned, and a replaced id is listed in `deprecatedIds` | `tests/sarif.test.js` and `tests/fixtures/sarif/rule-ids.txt` |
| `--verbose` stays on stderr and does not echo scanned values | `tests/verbose.test.js` |
| A value from a scanned tree is escaped for the renderer it reaches | `tests/render-safe.test.js`. `npm test` runs `tools/render-safety.js` |
| `triage-findings` may search the web but is given no tool that fetches a URL, and `scanner-ai-analyze` is given no web tool | `tests/readme-claims.test.js` reads each skill's `allowed-tools` |
| The flag tables match `--help` | `tests/readme-claims.test.js` |
| The sample report under Try it in one line is the CLI's output on `tests/fixtures/readme-demo/`, with an empty home directory, and that run exits 1 | `tests/readme-demo.test.js` |
| No README workflow or hook example runs the scanner with `npx`: in a compromised directory, `npx` would run the copy that directory ships | `tests/readme-claims.test.js` |
| The Benchmarks section links a surfaces run under `docs/benchmarks/false-positives/surfaces/` and quotes a scanner commit from that run | `tests/readme-claims.test.js` |
| "Models for the agent skills" is a recommendation only, not a requirement, and each model in its table reads "or newer" | `tests/readme-claims.test.js` |
| The scanner is licensed under the Apache License 2.0, and the package ships `NOTICE` | `tests/readme-claims.test.js` |
| Glance guard is not in this tree | `bash tools/boundary-check.sh`, which CI and `hooks/pre-push` run |
