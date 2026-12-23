# The scanner reads agent surfaces and starts no other tool

The scanner has one scan, `glance-scanner scan`. It reads agent surfaces with its own rules: MCP server entries, skills and other instruction files, auto-run surfaces and settings. It doesn't scan source code or dependencies, it starts no third-party tool, and it uses the network only for `git clone` under `--repo`.

Until 4.0 a second command, `analyze`, ran semgrep, npm audit, pip-audit, bandit, pylint and detect-secrets over source code and folded their results into one report. That command, `install-tools` and the shipped semgrep rule are removed. The orchestration wasn't what set the scanner apart: each tool has its own runner, CI action and report format, and a user who wants one already runs it. It also cost more than it gave: a scanned tree could configure the tools the scanner started, so each tool needed its own gate on the settings that run code or send data.

Code findings still reach a report through the skills. `triage-findings` asks whether to include results from tools the user ran themselves, and `scanner-ai-analyze` hunts code with the agent's own model. `ai-analyze-check` keeps its report schema, which now belongs to that skill.

The scan was named `surfaces` while there were two commands. It is `scan` now, and `surfaces` stays as a hidden name that hands its arguments to `scan`. The report, the engine, the SARIF rule ids (`surfaces/<rule>`, ADR 0022) and the default SARIF category keep the name `surfaces`: they are a public contract (ADR 0013), and renaming them would close every open code scanning alert. Every `analyze/<category>` SARIF rule id is retired with no replacement.

## Considered options

- **Keep `analyze` beside `scan`.** Two commands with two report formats, two severity scales and two sets of flags, for a part that adds little over running the tools directly.
- **Make the bare command the scan.** A mistyped command would be read as a directory to scan, a directory named like a command couldn't be passed, and a first run could exit 1 on findings by surprise. The bare command prints help and exits 2.
- **Drop the `surfaces` command name outright.** Every existing caller, CI step and pre-commit hook would break for a rename.
- **Rename the report and its SARIF rule ids to `scan`.** It would break the finding identity contract for no gain to a user.

**Supersedes:** [ADR 0014](https://github.com/glance-labs/glance-scanner/blob/262d2e0732ef2090c72b7a0c63691fea20917f21/docs/adr/0014-tools-keep-their-contract-with-the-user.md) (removed).
