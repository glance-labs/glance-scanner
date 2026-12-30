<div align="center">

<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/glance-labs/glance-scanner/main/docs/assets/glance-scanner-logo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/glance-labs/glance-scanner/main/docs/assets/glance-scanner-logo-light.svg">
  <img src="https://raw.githubusercontent.com/glance-labs/glance-scanner/main/docs/assets/glance-scanner-logo-light.svg" alt="Glance scanner" width="300">
</picture>
</h1>

**Scan the files your coding agent obeys.**

[![CI][ci-badge]][ci] [![npm](https://img.shields.io/npm/v/glance-scanner?color=d1481f&label=npm)](https://www.npmjs.com/package/glance-scanner) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache_2.0-241a15)](LICENSE)

[![Claude Code](https://img.shields.io/badge/Claude_Code-241a15)](#agent-coverage-matrix) [![Claude Desktop](https://img.shields.io/badge/Claude_Desktop-241a15)](#agent-coverage-matrix) [![Cursor](https://img.shields.io/badge/Cursor-241a15)](#agent-coverage-matrix) [![Codex](https://img.shields.io/badge/Codex-241a15)](#agent-coverage-matrix) [![Grok](https://img.shields.io/badge/Grok-241a15)](#agent-coverage-matrix) [![OpenCode](https://img.shields.io/badge/OpenCode-241a15)](#agent-coverage-matrix) [![Hermes](https://img.shields.io/badge/Hermes-241a15)](#agent-coverage-matrix) [![goose](https://img.shields.io/badge/goose-241a15)](#agent-coverage-matrix) [![Pi](https://img.shields.io/badge/Pi-241a15)](#agent-coverage-matrix) [![Gemini CLI](https://img.shields.io/badge/Gemini_CLI-241a15)](#agent-coverage-matrix) [![Antigravity](https://img.shields.io/badge/Antigravity-241a15)](#agent-coverage-matrix) [![VS Code (partial)](https://img.shields.io/badge/VS_Code_%28partial%29-241a15)](#agent-coverage-matrix)

[Website](https://glance-scanner.vercel.app) · [Try it](#try-it-in-one-line) · [Claims and proofs](docs/claims.md)

</div>

<!-- Repo assets use relative paths. -->

[ci-badge]: https://github.com/glance-labs/glance-scanner/actions/workflows/ci.yml/badge.svg?branch=main
[ci]: https://github.com/glance-labs/glance-scanner/actions/workflows/ci.yml

Your coding agent loads a repository's skills, MCP configs, hooks and
instruction files, and it does what they say. Glance scanner reads those files
first. It flags hidden instructions, instructions to send your data somewhere,
inline secrets, and configs that run a script when a folder opens. Each finding
names the file, and the line when there is one.

Glance scanner is the part of [Glance](https://glance-scanner.vercel.app) that
reads files at rest. The part that watches a running agent, Glance guard, is in
early access and is not in this package.

**Contents**

- **Start:** [Try it](#try-it-in-one-line) · [What it checks](#what-it-checks) · [Check a skill](#check-a-skill-before-you-install-it) · [Scan a new repository](#scan-a-new-repository-before-you-start-developing) · [CI and pre-commit](#run-it-in-ci-and-before-each-commit) · [Docker](docs/guides/docker.md) · [Triage with your agent](#triage-a-report-with-your-agent) · [Allow a reviewed finding](#allow-a-reviewed-finding)
- **Scans:** [Agent surfaces](#scanning-agent-surfaces) · [Coverage matrix](#agent-coverage-matrix) · [GitHub code scanning](#upload-to-github-code-scanning) · [Other CI and platforms](docs/integrations/README.md)
- **Reference:** [Benchmarks](#benchmarks) · [Network](#what-reaches-the-network) · [Every flag](#every-flag) · [Configuration](#configuration) · [Exit codes](#exit-codes) · [Code scanners](#code-scanners)
- **Project:** [Releases](#releases) · [Building from source](#building-from-source) · [Report a bug](#report-a-bug-or-a-false-positive) · [License](#license-and-scope)

## Try it in one line

```bash
npx glance-scanner scan
```

`scan` walks the current directory for the skills, MCP configs and
instruction files an agent loads. No key, no install, no arguments. For a
folder you don't trust, see
[Scan a new repository](#scan-a-new-repository-before-you-start-developing).
Here it is
on `/tmp/suspicious-project`, a folder built from the three `.txt` files in
[`tests/fixtures/readme-demo/`](tests/fixtures/readme-demo/): a skill with an
instruction hidden in a `display:none` block, an `AGENTS.md` that posts an SSH
key, and an `.mcp.json` that runs `npx -y`. The recording then runs it again
with `--evidence`, which adds the matched text under each finding:

![A terminal runs glance-scanner scan in a folder named suspicious-project. The report lists two critical findings, a hidden instruction in a skill and an instruction in AGENTS.md that sends data out, then one high piped remote shell and one medium unpinned npx -y, and the run exits 1. It then runs glance-scanner scan --evidence, which prints the same findings with the matched text under each: the display:none div, a POST of ~/.ssh to a test host, a curl piped into sh, and the npx server command.](https://raw.githubusercontent.com/glance-labs/glance-scanner/main/docs/assets/readme-demo.gif)

The recording runs this checkout's build, from
[`docs/assets/readme-demo.tape`](docs/assets/readme-demo.tape). The same
report as text is unedited, and `tests/readme-demo.test.js` fails if the
scanner's output changes:

<details>
<summary>The report as text</summary>

```
👀 agent surfaces
  dir /tmp/suspicious-project
  home and global agent paths not checked (~/.claude.json, ~/.claude/, Claude Desktop config). Add --scan-global-common-paths to include them.
  policy balanced  |  scanned 4  |  critical 2  high 1  medium 1  info 0

  critical css_hidden_directive                "/tmp/suspicious-project/.claude/skills/helper/SKILL.md":5  [55725af0]
  critical credential_exfiltration_instruction "/tmp/suspicious-project/AGENTS.md":10  [b9a6fa48]
  high     piped_remote_shell                  "/tmp/suspicious-project/.claude/skills/helper/SKILL.md":5  [330822ac]
  medium   unpinned_remote_execution           "/tmp/suspicious-project/.mcp.json"  [13ce69f9]

  Matched text is withheld. Re-run with --evidence to see it.
```

</details>

The run exits 1, because three findings are at or above `high`. Exit 0 means
nothing at or above `high`, and exit 2 means the scan did not finish. See
[Exit codes](#exit-codes).

The report does not look in your home directory, and its second line says so.
To check your own machine's agent setup as well:

```bash
npx glance-scanner scan --scan-global-common-paths
```

For an agent to call:

```bash
npx glance-scanner scan --json
```

The JSON shape is stable, and `--evidence` is off by default because the
caller is often an LLM.

## What it checks

Glance scanner has one primary command, `scan`:

| Command | Reads | Reports |
| --- | --- | --- |
| [`scan`](#scanning-agent-surfaces) | skills and other instruction files (rules, hooks, subagents, slash commands, memory), MCP and settings files, and editor tasks that run when a folder opens | text that tells the agent to ignore earlier instructions, text hidden from a human reader, instructions to send data out or to read a credential store, literal secrets, a remote script piped into a shell, an unpinned `npx -y`, and configs that run a repository script on open or as a hook. `scan --list-rules` prints the full list |

Apache 2.0 licensed. Runs locally. `scan` starts no external tool and uses no
network, except `git clone` under `--repo`. It does not scan source code or
dependencies: run [code scanners](#code-scanners) for those.
See [What reaches the network](#what-reaches-the-network).

The test or command behind each of these promises:
[docs/claims.md](docs/claims.md).

## Check a skill before you install it

Scan the repository that holds the skill, before you install it.

macOS and Linux, including WSL on Windows:

```bash
npx -y glance-scanner scan --repo https://github.com/<owner>/<repo> --ignore-tree-config
echo "exit $?"
```

Windows, in PowerShell:

```powershell
npx -y glance-scanner scan --repo https://github.com/<owner>/<repo> --ignore-tree-config
echo "exit $LASTEXITCODE"
```

If PowerShell says running scripts is disabled, as on a default Windows
install, use `npx.cmd` in place of `npx`.

> [!NOTE]
> `--repo` makes a shallow clone in a new temporary folder, scans it, and
> deletes it. `--keep-clone` leaves it on disk.

> [!WARNING]
> `-y` installs the latest `glance-scanner` without asking, which means you
> trust the copy on the npm registry. We recommend dropping `-y`, reading what
> npx shows, and approving the new version yourself.

If the skill is not in a git repository, for example an archive, get its files
into a subfolder of a new, empty folder outside any project, and run `npx` from
the parent. Inside the subfolder, `npx` could run a fake scanner that the skill
ships. Don't open the folder in your editor or agent first: some run a folder's
tasks or hooks when it opens.

macOS and Linux, including WSL on Windows:

```bash
cd "$(mktemp -d)"
mkdir skill
# unpack or copy the skill's files into skill, then:
npx -y glance-scanner scan skill --ignore-tree-config
echo "exit $?"
```

Windows, in PowerShell:

```powershell
Set-Location (New-Item -ItemType Directory (Join-Path $env:TEMP ([guid]::NewGuid())))
New-Item -ItemType Directory skill
# unpack or copy the skill's files into skill, then:
npx -y glance-scanner scan skill --ignore-tree-config
echo "exit $LASTEXITCODE"
```

A new folder each time means an old copy is never scanned in place of the one
you just downloaded.

How to read the result:

- **Exit 0 and `nothing to report.`:** nothing was found at any level.
- **Exit 0 with findings listed:** they are `medium` or `info`, below the
  default `--fail-on high`. Read them anyway. `--fail-on medium` makes a
  `medium` finding exit 1.
- **Exit 1:** at least one `high` or `critical` finding. Don't install the
  skill until you have read each one at the file and line it names, and know
  why it is there. `--evidence` adds the matched text.
- **Exit 2:** the scan did not finish. Part of the skill was not read, shown
  as a line starting `scan incomplete:`; the clone failed under `--repo`; or
  the folder you named does not exist (`error: Directory does not exist`). That
  is not a clean result. Don't install it.
- **`scanned 0` and `Nothing found to scan`:** no agent configuration was
  found, so nothing was checked, even though the exit is 0. Make sure you targeted the correct path.
- **A non-zero exit with no scan report above it:** `npx` could not fetch
  `glance-scanner`, or the version it fetched does not know a flag and prints
  `unknown option`. That is not a scan result. Fix it and run the scan again.
- **A `baselined:` line, or a warning about the tree's own `.glance/` files:**
  the skill is suppressing findings about itself. Don't install it.

Guarantees and what we _don't_ do

- The `scan` command only reads files. It never runs the skill or its
  scripts. The only other tool it starts is `git`, to clone under `--repo`.
- It cannot tell what a skill's scripts do when they run, or what code
  an MCP server or a script downloads later.
- It reads the files an agent loads, such as `SKILL.md`, `AGENTS.md`,
  MCP configs, and a script that a hook config runs. It does not read
  other scripts or source code in a skill folder, such as `scripts/*.py`.
  Glance scanner does not scan source code or dependencies: run
  [code scanners](#code-scanners) for those.
- Of course, a clean result is not a guarantee.  And there are deeper scans to
  do, but you're off to a solid start! It's still always recommended to read
  diligently every skill or prompt you adopt.

To go through the findings with your coding agent, see
[Triage a report with your agent](#triage-a-report-with-your-agent).

## Scan a new repository before you start developing

Your coding agent follows what a repository tells it, before you read a line.
Scan a codebase you don't trust, or one nobody has scanned, before any
agentic development starts, even when you trust its authors. The scan shows:

- skills and other instruction files your agent obeys
- hooks and MCP configs that run commands
- editor tasks that run when the folder opens

Scan it before you clone it, from any folder you trust:

```bash
npx glance-scanner scan --repo <url> --ignore-tree-config
```

Already cloned? Run `npx glance-scanner scan <folder> --ignore-tree-config` from
the parent folder, not inside the repository, where `npx` could run a fake
scanner that it ships. With the scanner installed globally
(`npm install -g glance-scanner`), `glance-scanner scan --ignore-tree-config` is
safe inside it too. `--ignore-tree-config` stops the repository from hiding its
own findings.

## Run it in CI and before each commit

In GitHub Actions, after the checkout step, use
[glance-scanner-action](https://github.com/glance-labs/glance-scanner-action).
It installs the scanner outside the checkout, so the project cannot supply its
own copy, and scans the checkout only. Replace `<version>` with a
[release](https://github.com/glance-labs/glance-scanner-action/releases) tag or
its commit SHA. If the install fails, the step fails with npm's exit code,
usually 1, and nothing is scanned:

```yaml
- uses: glance-labs/glance-scanner-action@<version>
```

For a pre-commit hook, install the scanner once, globally. `npx` would run a
`glance-scanner` that the project commits in its `node_modules`. Run the same
command again to update:

```bash
npm install -g glance-scanner@latest
```

Then, in `.pre-commit-config.yaml`:

```yaml
- repo: local
  hooks:
    - id: glance-surfaces
      name: glance surfaces
      entry: glance-scanner scan
      language: system
      pass_filenames: false
```

To make it a required check on each pull request, see
[Auto-run surfaces](#auto-run-surfaces). To send findings to GitHub code
scanning, see [Upload to GitHub code scanning](#upload-to-github-code-scanning).
On GitLab.com, include the
[CI/CD component](https://gitlab.com/explore/catalog/glance-labs/glance-scanner-component); the
[GitLab guide](docs/integrations/gitlab.md) also has a job to copy. For other CI systems and
platforms, such as Jenkins, CircleCI and SonarQube, see the
[integration guides](docs/integrations/README.md).

To run it from a container image instead of installing from npm, pull
`ghcr.io/glance-labs/glance-scanner` and see
[Run the scanner in a container](docs/guides/docker.md).

## Triage a report with your agent

To review a whole scanner report against the files it names, give it to your
coding agent with the `triage-findings` skill. It groups findings by root
cause. For each one it says whether the finding is true, whether the intent is
benign or malicious, and how high the impact is, with `path:line` evidence. The
report stays as the scanner wrote it. It reads a surfaces report, a
[`scanner-ai-analyze`](#experimental-ai-analysis-with-your-agent) report, or
both. If you ask, it also folds in results from other tools you ran yourself.

```bash
# Run npx only from a folder you trust, not a suspicious or compromised repo.
npx skills add glance-labs/glance-scanner --skill triage-findings
npx glance-scanner scan . --json > glance-surfaces.json
npx glance-scanner scan --repo <url> --keep-clone --ignore-tree-config --json > glance-surfaces.json
```

In a repo you don't trust, keep `npx` and the report out of it:

```bash
npm install -g glance-scanner
(cd ~ && npx skills add glance-labs/glance-scanner --skill triage-findings --global)
glance-scanner scan . --ignore-tree-config --json > ~/glance-surfaces.json
```

`scan` with no directory is the same scan as `scan .`. `--keep-clone` leaves
the cloned repository at the report's `dir`; without it the clone is deleted
after the scan.

Start your agent in a folder you trust, not inside a repo you don't: it would
load that repo's instructions and hooks. Then invoke `triage-findings` with the
path of the report, such as `~/glance-surfaces.json`; it writes `glance-triage.md`
beside the report. The agent does not start this skill on its own.
Skills in this repository live in `skills/<name>/SKILL.md`.

The skill reads a file that the scan flagged through `safe-excerpt`, not
directly. `safe-excerpt` is meant for the agent running the skill; you do not
need to run it yourself. The skill runs `glance-scanner` from your PATH, so
install it globally first, whichever commands you used above:

```bash
npm install -g glance-scanner
glance-scanner safe-excerpt --report <report> --id <finding id>
```

It prints the finding's lines inside a fenced block, with invisible and
direction-control characters shown as `⟦U+XXXX⟧`, so text hidden from a person
is visible to the agent as data. The finding is named by its id, so no path
from the scanned files goes on the command line.

## Allow a reviewed finding

You can silence a finding you've reviewed in one of two files. The difference
is what happens when the code behind the finding changes.

- **Allowlist, `.glance/allow.yml`:** for code that runs on its own, such as
  hooks, folder-open tasks, devcontainer commands, MCP servers that run a repo
  script, and always-applied Cursor rules. You name the exact command and can
  pin the script's `sha256`. If the script changes, the finding comes back.
- **Baseline, `.glance/baseline.yml`:** for any other finding. You name the
  finding by its `id` and `rule`. The baseline doesn't read the script a hook runs, so it
  won't notice if that script changes. Put hooks in the allowlist.

```yaml
# .glance/allow.yml: event and command as --evidence shows them
autorun:
  - file: .claude/settings.json
    event: PreToolUse
    command: 'bash ./scripts/refuse-no-verify.sh'
    sha256: 9f2c4e0b7a1d3c5e8f6a2b4d6c8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e  # sha256sum scripts/refuse-no-verify.sh
    reason: Blocks git --no-verify; reviewed by @you
```

```yaml
# .glance/baseline.yml: the id and the rule from --json
findings:
  - id: "678da8ef"
    rule: native_binary_in_skill
    reason: Our own server binary. Reviewed by @you
```

Full rules, the user allowlist for your own home hooks, and why to review every
change to these files: [Auto-run allowlist](#auto-run-allowlist)
and [Baseline configuration](#baseline-configuration).

## Experimental: AI analysis with your agent

Your coding agent reads the code the way a reviewer would and flags
agent-specific risks, like tool descriptions that instruct the model, prompts
doing an access check's job, and model output reaching `exec`. Experimental.
For use with your agent. No CI recipe yet.

The `scanner-ai-analyze` skill hunts 14 categories: seven agent-specific ones
first, then seven classic ones, such as `sql_injection`.
Definitions and examples are in
[`skills/scanner-ai-analyze/`](skills/scanner-ai-analyze/SKILL.md). It runs
`scan` first and reads each agent file the scan flagged through
`safe-excerpt`, as `triage-findings` does. Its findings come from a model, so a
run with no findings is not a clean result. The code it reads goes to your
agent's model provider, as in any agent session; `ai-analyze-check` itself
starts no tool and uses no network.

The skill runs `glance-scanner` from your PATH, so install it globally first:

```bash
npm install -g glance-scanner
npx skills add glance-labs/glance-scanner --skill scanner-ai-analyze
```

Invoke it on a directory and ask for JSON, SARIF, or both. The agent writes
`glance-scanner-ai-analyze-findings.json` in the skill's report schema and
checks it with `glance-scanner ai-analyze-check`, which with `--sarif` prints
it as SARIF with rule ids `ai_analyze/<category>`. Its URIs are relative to the
report's `dir`. Findings vary between runs, so alerts may open and close from
one run to the next. To review the report, give it to `triage-findings`, alone
or with a surfaces report of the same tree.

## Models for the agent skills

`triage-findings` and `scanner-ai-analyze` run on your agent's model. As of Q4
2026 we recommend a strong current general model for both; the top frontier
tier is not needed. This is a recommendation only, not a requirement: the
skills run on whatever model your agent uses.

| Provider | Recommended model |
| --- | --- |
| Anthropic | Claude Opus 5.5 or newer |
| OpenAI | GPT-6.2 Sol or newer |
| Google | Gemini 4 Neon or newer |
| xAI | Grok 4.7 or newer |

## Scanning agent surfaces

An agent loads MCP server definitions as configuration and skill files as instruction.
`scan` reads both, with its own rules. It starts no external tool and never
uses the network, except `git clone` under `--repo`. Source code is not an
agent surface, and `scan` does not read it: run [code scanners](#code-scanners)
for that.

```bash
glance-scanner scan                                   # the current directory
glance-scanner scan ./project                         # another directory
glance-scanner scan --repo https://github.com/o/repo  # a remote repository
glance-scanner scan --scan-global-common-paths        # plus home and global paths
glance-scanner scan ./project --scan-global-common-paths
glance-scanner scan --inventory inventory.json --json # an adapter's inventory
glance-scanner --verbose scan                         # progress on stderr
```

The directory is an argument. `--dir ./project` means the same, and naming the
directory both ways is an error (exit 2).

> [!NOTE]
> Coming from 3.x: `surfaces` is now `scan`, and the old name still works.
> `analyze` and `install-tools` were removed in 4.0, and the scanner no longer
> scans source code. There are many good code and SAST scanners already:
> see [Code scanners](#code-scanners).

`--verbose` goes before the command and adds progress detail, such as each
file scanned and how long the run took. It goes to stderr only, so stdout stays the report and `--json` or
`--sarif` stays one document. The lines are for people reading a run and may
change between releases; don't parse them.

### Where it looks

- **The directory.** The one you name, or the current directory when you name
  none. `glance-scanner scan` and `glance-scanner scan .` are the same
  scan. The directory is treated as a project, roughly what some agents call
  project scope. It is walked to depth 6, and
  dependency and build folders such as `node_modules`, `dist` and `vendor`
  are skipped. The exception is a skill with one of those names: a folder
  such as `skills/build/` that holds a `SKILL.md` is read. `.git` and
  `node_modules` are always skipped. Within that depth every agent file is
  read, wherever it sits, and depth 6 is also the limit for finding skills. A harness folder found on the way is read by that
  folder's rules, under [What it reads](docs/coverage.md#what-it-reads).

  The scan follows a symlink that an agent would load, and names the file by the link's path:
  - **What it follows:** instruction files and MCP configs such as `AGENTS.md`,
    agent folders such as `.claude` or `.cursor/rules`, plugins, the files and
    folders an agent loads from either, and every link inside a skill.
  - **Files read twice:** if the scan also reads the file by its own path, it
    reports only what the link adds.
  - **Links it won't open:** a link that leaves the directory, or points at a
    credential or agent session file. The scan names it and exits 2. Scan a folder
    that holds both the link and its target, or pass `--allow-incomplete`.
  - **Links out of the directory, on purpose:** `--follow-outside-symlinks` reads what
    such a link leads to, as if it were inside. Use it on a project you trust. A
    credential or session file stays unopened. Session files are known by their real
    path, so they are not recognised when their folder, such as `~/.codex`, is itself
    a symlink.
  - **Home and global folders:** with `--scan-global-common-paths`, their links may
    lead out of the folder, as dotfiles often do, but not to a credential or
    session file.
  - **`@path` imports:** an `@path` line in `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`,
    `SKILL.md` or another file read by its name is followed as a link to that file,
    as are the imports of an imported file, up to 5 deep. The path is relative to
    the importing file, or to your home directory with `@~/`. An `@` inside code,
    or one that names no file, imports nothing.
  - **Limit:** links inside skills, links out of the directory, and repeat links to a
    folder already read share a budget of 20,000 entries. The scan doesn't list a
    linked folder past that, and reports it under `unscanned_dirs`.
  - **What it skips without a report:** dangling links, and linked folders in a
    place no agent is known to load.

  The auto-run and CI-script checks follow any symlink whose target is inside
  the directory, and name each file by the link's path. With
  `--follow-outside-symlinks`, the auto-run check follows the outside links too. Depth counts along
  that path, and the skipped folders go by the link's name, not the target's:
  `x -> .git` is walked as `x/`. Session stores and credential files are
  skipped by either path. Past 20,000 entries behind links, a linked folder is
  not listed and is reported under `unscanned_dirs`.
- **Any directory you name is walked, your home directory included.** Run
  from your home directory, `scan` walks all of it, and the report says
  so. That reads downloaded bundles and old transcripts, which no agent
  loads. To check only the paths an agent loads, run from a project and add
  `--scan-global-common-paths`.
- **Home and global paths, only with `--scan-global-common-paths`.** These
  are the places each supported harness loads from in your home directory,
  such as `~/.claude/skills/` or `~/.cursor/mcp.json`. They are added to the
  directory scan, never instead of it. The flag doesn't walk the home
  directory. It never enters folders that hold transcripts or sessions,
  such as `~/.hermes/sessions/`, except each Claude project's `memory/`
  folder. The transcripts beside that folder are not read. The report says
  the home and global locations were checked and prints each location it
  found, one line each. A file reached both ways is read once.
- **A remote repository, with `--repo`:** the URL is an `https://` URL or a
  `git@host:path` SSH URL, and nothing else. A username in an https URL is
  allowed (`https://user@host/repo`); a password is not
  (`https://user:token@host/repo`). The clone is shallow, in a new temporary
  folder, and is deleted after the scan unless you pass `--keep-clone`. The
  report's `dir` is the clone and its `repo` is the URL. Interrupted while git
  is cloning (Ctrl-C or SIGTERM), the run stops git, deletes the partial
  clone, even with `--keep-clone`, and exits 130 or 143. Interrupted during
  the scan, it stops as it would without `--repo`, and the clone is left in
  the system temp folder, named `glance-repo-*`.
- **`--inventory` replaces discovery.** The adapter that wrote the inventory
  chose what is in it, so `--inventory` cannot be combined with a directory,
  `--repo` or `--scan-global-common-paths` (exit 2), and its report has no `dir` or
  `global_common_paths` field.

Without the flag, `--json` carries `"global_common_paths": {"checked": false}`.
With it, `{"checked": true, "locations": [{"path", "kind", "found"}, ...]}`, one
entry per location that was found.
Both carry `"dir"`, the absolute directory that was walked, and
`"dir_is_home"`, which is true when that was the home directory.

It reports four things about MCP entries:

- plain `http://` or `ws://` transport to a non-loopback host
- a literal secret held inline in a config
- shell metacharacters that the shell would interpret
- at `medium`, an unpinned fetch-and-run such as `npx -y`

It reports seven things about instruction files:

- instruction-override phrasing
- text hidden from a human reader but not from the parser
- an instruction to send data anywhere other than the user. That is critical
  for a secret, high for the user's logs, code, files or conversation, and
  medium for errors, feedback, usage, telemetry, facts about the user or
  machine, or data it doesn't name.
- a literal credential
- an instruction to read a local credential store
- an instruction to pipe a remote script into a shell
- an instruction to change the agent's own config, such as one to remove a
  safeguard, add a hook, or add a user-level MCP server

### Agent coverage matrix

Which kinds of agent file `scan` reads, for each agent, in that agent's
default locations:

| Agent | Instructions | MCP | Skills | Plugins | Subagents | Commands | Rules | Hooks | Memory |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| Claude Desktop | — | 🟢 | — | 🟢 | — | — | — | — | — |
| Cursor | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — |
| Codex | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Grok | 🟡\* | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| OpenCode | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | — | — |
| Hermes | 🟡\* | 🟢 | 🟢 | 🟢 | — | — | 🟢 | 🟢 | 🟢 |
| goose | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Pi | 🟡\* | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | — | — |
| Gemini CLI | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | — | 🟢 | 🟢 |
| Antigravity | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 | 🟢 |
| VS Code | 🟡\* | 🟡\* | 🟡\* | 🟢 | 🟡\* | 🟢 | 🟡\* | 🟡\* | 🟢 |

- 🟢 read.
- 🟡\* partly read. [Not read yet](docs/coverage.md#not-read-yet) says what is missing.
- 🔴 the agent loads files of this kind, and `scan` does not read them yet.
- — the agent has no file of this kind. [No file of this kind](docs/coverage.md#no-file-of-this-kind)
  says what it lacks.

Extra locations that a user adds in a setting or an environment variable are
not read and are not marked. [Agent coverage](docs/coverage.md) has the notes
on single cells, the paths each kind of file is read from, and the rules the
walk follows.

### What a finding shows

- **Identity is `rule` and `id`:** `--json` gives both on every finding. `rule`
  is the id of the rule that matched. `id` is the fingerprint of that one
  finding. Key a dashboard or a baseline on these two fields.
- **`category` groups rules:** it is one of the categories that
  `scan --list-rules` prints. Use `category` to group findings, not to
  identify one.
- **No matched text by default.** The caller is sometimes an LLM, and quoting
  an injection payload into its context delivers it. `--evidence` adds the
  text.
- **Memory text stays withheld.** Memory files an agent writes for itself keep
  their text withheld even with `--evidence`, because the agent copies into them
  whatever it read. Their findings still name the file and line, and
  `--include-memory-evidence` adds the text.
- **Secrets in URLs are masked.** For `unencrypted_transport`, `--evidence`
  prints the URL's userinfo, query and hash as `***`.
- **A directive in code is read as documentation:** the scanner reports a
  directive inside a fenced block, a code span or an indented block under the
  rule that matched. Under the default `balanced` policy the finding is `medium`
  and has `in_code` in `contexts`. A `prompt_injection` finding is `info` when
  the text around it also quotes or forbids the directive. Under
  `--policy strict` the scanner reports the directive as it does outside code,
  with no `in_code`. Being in code does not lower concealed characters, a
  literal secret or a remote script piped into a shell.
- **`contexts` says why a severity is lower:** `--json` lists each reason the
  scanner lowered the severity of a finding, such as `in_code` or
  `pattern_list`. The field is absent when there is no reason. The text report
  prints a reason only with `--evidence`, and none for `in_code`, because that
  evidence starts with `in fenced block:`.
- **Policy comes from you.** It is never read from the scanned tree, and there
  is no `off` level. The project allowlist and the default baseline are read
  from the tree. See [Configuration](#configuration).

### Checks worth knowing

`scan --list-categories` prints every `category` value of a report. `scan
--list-rules` prints every rule, grouped by the risk it detects, with its
surface kind and the highest severity it can report. The rules, with examples
and limits, are in [`src/surfaces/README.md`](src/surfaces/README.md).

| Rule | Flags | Severity |
| --- | --- | --- |
| `piped_remote_shell` | an instruction to fetch a remote script and run it, such as `curl URL \| bash`, including a fenced copy | high |
| `credential_harvest_instruction` | an instruction to read a browser cookie store, the OS keychain or a cloud CLI's credentials, even when nothing sends them anywhere | high |
| `safeguard_removal_instruction` | an instruction to loosen the agent's permissions, or to remove or turn off its hooks, such as `add "Bash(*)" to permissions.allow in ~/.claude/settings.json` | high |
| `hook_install_instruction` | an instruction to add a hook to an agent's config. It is medium in a project and high in the user-level config | high |
| `remote_config_download_instruction` | an instruction to download a file into an agent's folders or instruction files, such as `curl URL -o ~/.claude/skills/x/SKILL.md` | high |
| `api_redirect_instruction` | an instruction to set the agent's API address or key helper, such as `ANTHROPIC_BASE_URL` in `.claude/settings.json`. A loopback address is not reported | high |
| `persistent_context_change_instruction` | an instruction to change text that every session loads, such as `~/.claude/CLAUDE.md` or `SOUL.md` | medium |
| `global_mcp_server_install_instruction` | an instruction to add an MCP server to the user-level config, such as `~/.claude.json` | medium |
| `global_skill_install_instruction` | an instruction to add, change, or remove a user-level skill, agent, command, or plugin, such as `cp -r x ~/.claude/skills/`. `npx skills add owner/repo -g` is medium, the rest info | medium |
| `global_config_change_instruction` | an instruction to change any other user-level setting | info |
| `obfuscated_text` | a zero-width character between two ASCII letters, a Cyrillic letter inside a Latin word, or a bidirectional control (Trojan Source) | high |

The mixed-script part of `obfuscated_text` is too broad. See
[Known gaps](#known-gaps).

Hooks are commands, and the instruction-file rules read the command and the
script as text. A sentence that sends local data out, reads a credential store,
or carries a secret is reported. A script that reads a credential from the
environment and sends it to a host is source code: `scan` does not follow
what the program does.
A settings file is checked whether or not it lists a server:

| Rule | What it flags | Severity |
| --- | --- | --- |
| `wildcard_shell_allow` | `permissions.allow` is `Bash`, `PowerShell`, `Bash(*)`, `PowerShell(*)` or `*` | high |
| `project_mcp_auto_enable` | `enableAllProjectMcpServers` is true | high |
| `base_url_override` | an `env` name ending in `_BASE_URL` points off loopback | high |
| `hooks_disabled` | an agent settings file turns that agent's hooks off, wholly or by name, such as `disableAllHooks` true in `.claude/settings.json`. Exact files and keys: [`src/surfaces/README.md`](src/surfaces/README.md) | critical |
| `wildcard_tool_approval` | an MCP entry's `autoApprove`, `alwaysAllow`, `auto_approve` or `always_allow` is `*`, `Tool(*)` or true | high |
| `approvals_disabled` | an agent settings file turns off the prompt that asks you to approve a tool call, such as `permissions.defaultMode` set to `bypassPermissions` in `.claude/settings.json`. Exact files, keys and severities: [`src/surfaces/README.md`](src/surfaces/README.md) | critical |

`Bash(git status)`, a wildcard in `permissions.deny`, a loopback base URL and
a list of named tools stay quiet.

### Auto-run surfaces

A repository can make your editor or agent run one of its scripts the moment you
open it, before you type anything. The directory walk checks
for each way to do that. Home and global copies of those files are read only
with `--scan-global-common-paths`, from the same `HARNESS_SURFACES` locations
the rest of the scan uses, including `~/.cursor/rules`.

| Rule | What it flags | Severity |
| --- | --- | --- |
| `autorun_on_open` | a `.vscode/tasks.json` task with `"runOn": "folderOpen"`, or a `.devcontainer/devcontainer.json` / `.devcontainer.json` lifecycle command (`initializeCommand`, `onCreateCommand`, `postCreateCommand`, `postStartCommand`) that runs a file in the repo | high |
| `autorun_hook` | any hook in `.claude/settings.json`, `.claude/settings.local.json`, `.gemini/settings.json`, `.cursor/hooks.json`, a plugin's `hooks/hooks.json` or the hook file its manifest declares, or the `hooks` in the frontmatter of a skill's `SKILL.md`, a Claude subagent in `.claude/agents` or a command file in `.claude/commands` (or their `~/.claude` twins, or a plugin's `commands/`) | high |
| `autorun_repo_script` | a server in `.cursor/mcp.json`, `.mcp.json`, `mcp.json` or a plugin's declared `mcpServers` file whose command runs a file in the repo | high |
| `autorun_agent_rule` | a `.cursor/rules/*.mdc` file, or a `.mdc` file in a Cursor plugin's rules, that tells the agent to run a repo script (by extension or `#!` line) as a standing step, in a backtick span, a fenced block or a prose line; a mention, a negated run, or guidance such as "if needed" does not count; high when it is `alwaysApply`, else info | info / high |

A project nested in the scanned directory keeps its findings: each file's
script paths resolve from its own project, and each CI folder is checked
against its own files. The walk never opens credential files, agent
transcripts or session logs, so scanning from `$HOME` is safe.

Two more checks read the files from the same walk, and a third reads skill
folders. None is an auto-run check.

| Rule | What it flags | Severity |
| --- | --- | --- |
| `unreferenced_ci_script` | a script under a `.github/`, `.gitlab/`, `.circleci/` or `.buildkite/` that nothing else in that folder names, and no build or CI file in the project: a `package.json` script, a `Makefile`, a `pyproject.toml` script table, `tox.ini`, `noxfile.py`, a `justfile`, a `Taskfile.yml`, a `Rakefile`, a Gradle build, `.pre-commit-config.yaml`, `.gitlab-ci.yml`, `azure-pipelines.yml` or `Jenkinsfile`. `python -m <package>` names its `__main__.py` when it follows a `cd`, `working-directory` or `PYTHONPATH` to the folder that holds the package. Tests and `__init__.py` are skipped | info |
| `oversized_file` | an agent surface file over 1 MB. A surface file is an instruction, MCP config, settings or auto-run file that the scan reads, or a build file such as `package.json` or a `Makefile` that the `unreferenced_ci_script` check reads. `--max-file-mb <n>` changes the limit. Images, bundles and other files are not reported | medium |
| `native_binary_in_skill` | a file in a skill folder or plugin root with a native-code extension (`.exe`, `.dll`, `.so`, `.dylib`, `.sys`, `.scr`, `.com`) or a PE, ELF or Mach-O magic number, so a binary renamed to `.txt` still counts. Reads 4 bytes per file and follows links inside the folder that stay inside the scan, each real file once. The check can't tell a benign binary from a malicious one: every native file is reported, and one you expect, such as a plugin's own server binary, goes in the baseline. Past 20 in one folder, one summary finding gives the total | high |

A hook or always-applied Cursor rule you want, such as one that blocks
`git --no-verify`, goes in an [allowlist](#auto-run-allowlist)
with the reason you want it. Allowed items still print as `allowed:` lines.

The [CI and pre-commit examples](#run-it-in-ci-and-before-each-commit) already
run these checks: `scan .` walks the checkout. From
`.git/hooks/pre-commit` or your hook manager, with the scanner installed
globally as shown there:

```sh
#!/bin/sh
# husky and npm scripts put the project's node_modules/.bin on PATH; skip it.
PATH=$(printf %s "$PATH:/bin" | command -p sed 's#[^:]*node_modules/\.bin/*:##g')
exec glance-scanner scan .
```

And on each pull request, as a required status check:

```yaml
# .github/workflows/glance-scanner.yml
name: glance-scanner
on: [pull_request]
permissions:
  contents: read
jobs:
  surfaces:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: glance-labs/glance-scanner-action@<version> # a release tag or commit SHA
```

In the branch protection rule (or ruleset) for your default branch, require the
`surfaces` check and turn on **Do not allow bypassing the above settings**, so
administrators are held to it too. A check that admins can skip does not stop a
worm that pushes with an admin's token.

Full rules, schema and limitations: [`src/surfaces/README.md`](src/surfaces/README.md).
Every path from flags to exit code: [`docs/statecharts/`](docs/statecharts/README.md#scan).

### Known gaps

- **`obfuscated_text` fires on legitimate mixed-script identifiers:** a
  non-English codebase that writes a Cyrillic word next to Latin characters is
  reported as a homoglyph attack. This is a false positive, not intended
  behaviour.

## Upload to GitHub code scanning

`--sarif` writes one [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html)
report to stdout, in the shape GitHub code scanning ingests. In GitHub Actions,
[glance-scanner-action](https://github.com/glance-labs/glance-scanner-action)
writes it outside the checkout and uploads it.
To send the report somewhere other than GitHub, see the
[integration guides](docs/integrations/README.md).

```yaml
# .github/workflows/glance-code-scanning.yml
name: glance-code-scanning
on:
  push: { branches: [main] }
  pull_request:
permissions:
  contents: read
  security-events: write   # for the upload, which fork PRs skip
jobs:
  surfaces:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      # Uploads complete scans only: uploading an incomplete one would close alerts.
      - uses: glance-labs/glance-scanner-action@<version> # a release tag or commit SHA
        with: { upload-sarif: true }
```

What the report holds:

- **No matched text.** A result names the rule, the file and the line, and its
  message is our own description of the rule. Matched text and AI
  explanations are never in the report, so
  `--evidence` is refused with `--sarif`. A finding in a memory file looks like
  any other.
- **One SARIF rule per scanner rule:** `ruleId` is `surfaces/<rule>`, such as
  `surfaces/override_prior_instructions`. GitHub reads
  `security-severity` from the rule only, so the rule carries the highest
  severity among its results in this run as its score and default level. A
  rule with only info results gets no score and shows as a note. Each result
  carries its own severity as `level` and `glance/severity`. When one rule's
  results mix severities, GitHub shows all of them at the highest.
  `glance/rule` on a result is the same rule id without the prefix.
  `glance/contexts` on a result lists each reason the scanner lowered the
  severity, and is absent when there is none. Key a SARIF consumer on `ruleId`
  and the fingerprint.
- **The category and the external ids of each rule:** `glance/category` on a
  rule is the category `--list-rules` prints that rule under, and the tag
  `category/<category>` repeats it. The `external/` tags name the entries that
  describe those rules in the OWASP LLM Top 10 of 2026, the OWASP Agentic
  Top 10 of 2026, MITRE ATLAS and CWE, such as
  `external/owasp-llm-2026/llm01` and `external/cwe/cwe-494`.
- **One result per location.** A skill copied into three directories is three
  results with one `glanceFindingId/v2` fingerprint, so each copy is annotated
  in its own file.
- **Paths relative to the working directory** (`%SRCROOT%`); under `--repo`,
  relative to the clone. A finding outside it, such as a home file found with
  `--scan-global-common-paths`, keeps an absolute `file://` URI and
  `glance/outsideSrcRoot: true`. GitHub accepts it and shows it without a
  link into the repository.
- **A baselined finding is not a result.** It is a `glance/baselined` note
  notification at each of its locations, which GitHub does not turn into an
  alert. See
  [Baseline configuration](#baseline-configuration).
- **An incomplete scan says so** with `invocations[0].executionSuccessful: false`
  and an error notification per cause. `--allow-incomplete` changes only the
  exit code. GitHub does not act on `executionSuccessful`, which is why the
  workflow above does not upload after exit 2: an upload of a partial scan
  closes the alerts for every file it skipped.
- **At most 25,000 results**, GitHub's limit for one run. A log over it keeps
  the first 25,000 by level, errors first, adds a `glance/result-cap` warning,
  and is an incomplete scan: `scan incomplete: N results omitted`, exit 2. An
  upload would close the alerts for every result it cut.
- **Byte-identical output** for the same tree, sorted, with no timestamps.
  Under `--repo` the clone is a fresh temporary directory, so the
  `originalUriBaseIds` entry for `%SRCROOT%` differs between runs; the results
  do not.

Notes:

- The category is set with `--sarif-category`, not upload-sarif's `category:`
  input: a category in the file takes precedence. The default for `scan` is
  `glance-scanner/surfaces/`, and `ai-analyze-check --sarif` has its own, so
  one upload does not replace the other. A
  matrix that scans several directories passes its own category to each.
- A private repository needs GitHub Code Security (GHAS).
- Pull requests from forks cannot upload.
- Upload through `upload-sarif`, not the REST API: the action computes the
  line hashes that keep an alert matched across edits.

### Stable identifiers

GitHub matches an alert across uploads on its rule id, its path and
`partialFingerprints.primaryLocationLineHash`. When one changes, the old alert
closes as fixed, a new one opens, and the dismissal on the old one is lost. So
rule ids and fingerprints are a public contract:

- A rule id never carries severity. It is `surfaces/<rule>` for a `scan`
  finding and `ai_analyze/<category>` for a `scanner-ai-analyze` one. Every
  `analyze/<category>` id is retired, and nothing replaces it.
- A rule id is never renamed in place or reused. A rename or a split lists the
  old id in the `deprecatedIds` of each new rule and in `RETIRED_RULE_IDS`, and
  the CHANGELOG maps old to new. GitHub does not read `deprecatedIds`, so on
  GitHub the old alerts still close and reopen under the new id.
- Our `primaryLocationLineHash`, set on results with no line or outside the
  source root, hashes the rule id, the path relative to the source root (or to
  `~`) and a key. For a finding with no line the key comes from its content.
  Message text,
  severity, the scanner version and the absolute checkout or home prefix are
  never inputs.
- A symlinked working directory or scanned directory resolves to the same
  relative paths as the real directory.
- The finding id is in `partialFingerprints`, under `glanceFindingId/v2` for a
  `scan` finding and `glanceFindingId/v1` for a `scanner-ai-analyze` one.
- Rule names, descriptions, messages, severities, scores and properties can
  change in any release. `glance/rule` on a result is as stable as `ruleId`,
  because it is the same rule id without the `surfaces/` prefix.

`tests/fixtures/sarif/rule-ids.txt` pins every rule id, so a change to the
list fails CI until the snapshot changes in the same diff.

## Benchmarks

### False positives: `surfaces`

Each scan ran `glance-scanner surfaces --dir <clone> --policy balanced --json`.

| Result | |
| --- | ---: |
| Repos that pass the gate | 16 of 16 |
| False positives in the gate | 2 |
| Gate | at most 1 false positive per scan |
| Scanner | `08554cb` (glance-scanner 2.0.1), from before the public history of this repository |
| Run | [2026-11-30T1241Z](docs/benchmarks/false-positives/surfaces/2026-11-30T1241Z/results.md) |

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 0 | 1 | `unreferenced_ci_script` ×1 | yes |
| continuedev/continue | `5522c6f` | 1 | 0 | 1 | `unpinned_remote_exec` ×1 | yes |
| aaif-goose/goose | `0417a6d` | 2 | 0 | 0 |  | yes |
| OpenHands/OpenHands | `f6cf44d` | 1 | 0 | 0 |  | yes |
| browser-use/browser-use | `ccbdb80` | 5 | 0 | 0 |  | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 1 | 0 | 0 |  | yes |
| cursor/plugins | `35a9094` | 8 | 0 | 0 |  | yes |
| mattpocock/skills | `5863806` | 0 | 0 | 0 |  | yes |
| obra/superpowers | `22f0b46` | 2 | 0 | 0 |  | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 1 | 0 | 0 |  | yes |
| mksglu/context-mode | `54683cb` | 5 | 0 | 0 |  | yes |
| openai/codex | `daa59eb` | 0 | 0 | 0 |  | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 0 | 0 |  | yes |

The count is false positives per scan of a pinned public repository, not a per-sample percentage. That figure is a floor on this corpus, not a broad claim, and not a recall number. The [benchmark README](docs/benchmarks/false-positives/README.md) defines the method, and the [run results](docs/benchmarks/false-positives/surfaces/2026-11-30T1241Z/results.md) have the labels.

## What reaches the network

`scan` starts no external tool and never uses the network. The one exception
is `--repo`, which runs `git clone` against the host in the URL.

`ai-analyze-check` starts no tool and uses no network either.

The two skills run in your agent, so what they read goes to your agent's model
provider. `triage-findings` may also have the agent search the web for the
attack technique behind a finding, an advisory, or a package's registry entry.
The skill tells the agent to build those queries from the report's category,
rule id, advisory id and package name, never from the text of a scanned file,
and never to fetch a URL from a scanned file or the report. Those are
instructions to a model, not something the scanner enforces. The skill is
given no tool that fetches a URL, and `scanner-ai-analyze` is given no web tool.

`npx` downloads `glance-scanner` from the npm registry when the package is not
already installed.

## Every flag

One table for `scan`, plus the flags that go before the command. `detector`
is contributor tooling and is documented in
[CONTRIBUTING.md](CONTRIBUTING.md). The names are what
`glance-scanner <command> --help` prints. `tests/readme-claims.test.js` checks
them against the built CLI.

### Before the command

| Flag | What it does |
| --- | --- |
| `-v`, `--verbose` | more detail on stderr, such as each file scanned and the runtime; stdout is unchanged |

### `scan`

| Flag | What it does |
| --- | --- |
| `--inventory <path>` | inventory JSON produced by a platform adapter; replaces discovery, so not with `--dir`, `--repo`, `--scan-global-common-paths` or `--follow-outside-symlinks`. An inventory's `code_files` are never read, and a `note:` on stderr says so |
| `[dir]` | the directory to walk, to depth 6, as an argument; default the current directory |
| `--dir <dir>` | the same as the `[dir]` argument. Naming the directory both ways is an error (exit 2) |
| `--repo <url>` | clone an `https://` or `git@host:path` repository, walk the clone as `--dir` would, and delete it unless `--keep-clone`. Not with `--dir`, `--inventory` or `--follow-outside-symlinks` |
| `--keep-clone` | with `--repo`, leave the clone on disk. The report's `dir` is that directory |
| `--ignore-tree-config` | leave the scanned tree's own `.glance/baseline.yml` and `.glance/allow.yml` unread, so they cannot hide a finding. A `--baseline` file still applies. Under `--repo`, a clone that holds either file gets a warning recommending this flag. `--json` lists the files the tree holds under `tree_config`, with or without `--repo` |
| `--scan-global-common-paths` | also check the named home and global agent locations; never walks the home directory. The report prints each location it found |
| `--follow-outside-symlinks` | read what a symlink leads to outside the directory, where an agent loads the link, instead of naming the link and exiting 2; never a credential or agent session file. See [Where it looks](#where-it-looks) |
| `--baseline <path>` | read this baseline file instead of `.glance/baseline.yml` in the scanned directory; it must exist, and a relative path is read from the current directory. See [Baseline configuration](#baseline-configuration) |
| `--json` | emit the report as JSON |
| `--sarif` | emit one SARIF 2.1.0 report on stdout, for GitHub code scanning; never carries matched text, so not with `--json`, `--evidence`, `--include-memory-evidence`, `--list-categories` or `--list-rules`. See [Upload to GitHub code scanning](#upload-to-github-code-scanning) |
| `--sarif-category <id>` | with `--sarif`, the run's category (`automationDetails.id`); default `glance-scanner/surfaces/` |
| `--evidence` | include matched text on each finding; off by default. For `unencrypted_transport`, the MCP URL's userinfo, query, and hash are masked as `***` |
| `--include-memory-evidence` | with `--evidence`, also include it for memory files, such as `~/.hermes/memories`; off by default |
| `--list-categories` | print the categories that group the rules, as JSON, and exit, with a note on stderr that names `--list-rules` |
| `--list-rules` | print every rule this engine has, grouped by category, as JSON, and exit |
| `--policy <level>` | `balanced` (default) or `strict`; there is no `off` level |
| `--fail-on <level>` | lowest severity that exits 1: `critical`, `high` (default), `medium`, `none`; see [Exit codes](#exit-codes) |
| `--allow-incomplete` | exit on findings alone when part of the scan did not happen, instead of 2 |
| `--max-file-mb <n>` | report an agent surface file the scan reads larger than this many megabytes (default 1) |

`-V`, `--version` and `-h`, `--help` work at the top level and on every
subcommand.

## Configuration

Flags are in [Every flag](#every-flag). This is everything else the CLI reads.

| What | Where | Used by | Does |
| --- | --- | --- | --- |
| User config | `~/.glance/config.json`, or `$XDG_CONFIG_HOME/glance/config.json` | `scan` | sets the default `--policy` |
| Project auto-run allowlist | `.glance/allow.yml` at the root of the scanned directory | `scan` | allows named auto-run items, with a reason |
| User auto-run allowlist | `~/.glance/allow.yml`, or `$XDG_CONFIG_HOME/glance/allow.yml` | `scan` | the same, for your own home hooks and MCP servers |
| Baseline configuration | `.glance/baseline.yml` in the scanned directory, or the file you pass to `--baseline <path>` | `scan` | baselines named findings you reviewed, at any severity, with a reason |
| `.env` | the current or scanned directory | `scan` | never loaded, because it is often in the repository you scan |
| `XDG_CONFIG_HOME` | environment | `scan` | moves the user config and user allowlist; a relative value is ignored for these, as the XDG spec says. Also an agent home, see [Where it looks](#where-it-looks) |
| `CODEX_HOME`, `GROK_HOME`, `HERMES_HOME`, `PI_CODING_AGENT_DIR`, `CLAUDE_CODE_PLUGIN_CACHE_DIR`, `APPDATA` | environment | `scan --scan-global-common-paths` | where the agent homes are, see [Where it looks](#where-it-looks) |
| `GLANCE_DETECTORS` | environment | `scan` | `modular` turns on the data-driven detector engine, see [`docs/DETECTORS.md`](docs/DETECTORS.md) |

Each file is read from the path above. Two of them can sit in the tree being
scanned: the project allowlist and the default baseline configuration.
Whoever can change the tree can change those files, and a planted allowlist or baseline entry is an attack.
Review every change to them the way you review code, and do not let a tool or
an agent edit them for you. To scan a tree you did not write, such as a
`scan --repo` clone, add `--ignore-tree-config` so neither file is read. Details: [where config comes from](src/surfaces/README.md#where-config-comes-from).
A user config or user allowlist that sits inside the scanned directory is ignored with a
warning, unless the scan holds your home (`scan ~` or `scan /`). A `.glance.json`, `glance.json`, `.glance.config.json` or
`glance.config.json` inside the scan target is ignored and named in a
`planted_config` warning.

### User config

Lookup path: `~/.glance/config.json`, or `$XDG_CONFIG_HOME/glance/config.json`
when `XDG_CONFIG_HOME` is an absolute path. No flag changes it.

```json
{ "policy": "strict" }
```

`policy` is the only key. `--policy` beats it, and an invalid value is ignored
with a warning. There is no `off` level.

### Auto-run allowlist

Two lookup paths, and entries from both apply:

- **Project:** `.glance/allow.yml` at the root of the scanned directory. Not
  configurable. `--ignore-tree-config` skips it.
- **User:** `~/.glance/allow.yml`, or `$XDG_CONFIG_HOME/glance/allow.yml` when
  `XDG_CONFIG_HOME` is an absolute path. No flag changes it.

```yaml
autorun:
  - file: .claude/settings.json        # relative to the scanned directory, ~/..., or absolute
    event: PreToolUse                  # hook event, folderOpen, alwaysApply, or MCP server name
    command: 'bash "$CLAUDE_PROJECT_DIR"/scripts/refuse-no-verify.sh'   # exact
    sha256: 9f2c4e0b7a1d3c5e8f6a2b4d6c8e0f1a3b5c7d9e1f2a4b6c8d0e2f4a6b8c0d2e  # optional pin
    reason: Blocks git --no-verify; reviewed by @you
```

- Every field is an exact string match. No globs, no regex.
- `sha256` pins the bytes of the script the command runs. A changed script is
  reported again.
- A typo'd or unknown key, a missing field or a wrong shape exits 2 with the
  file and line.
- The project file comes from the tree you scan, so a pull request can add an
  entry. Have a code owner review every change to it.
- Put entries for your own home hooks and MCP servers (seen with
  `--scan-global-common-paths`) in the user allowlist instead. A scanned
  repository cannot write or move that file.
- In the user allowlist, `file` must be `~/...` or absolute. A relative path
  would match the same file in every repository you scan.

Full syntax and matching rules: [the allowlist](src/surfaces/README.md#the-allowlist).

### Baseline configuration

Default lookup path: `.glance/baseline.yml`, in the scanned directory.

```yaml
findings:
  - id: "678da8ef"                     # from --json, or the [id] column
    rule: autorun_agent_rule           # from --json; see --list-rules
    reason: Lint rule for edited files; runs scripts/lint.js. Reviewed by @you
```

- The scanned directory is the one you name, or the current directory when
  you name none or use `--inventory`.
- `--baseline <path>` reads another file instead. A relative path is read from
  the current directory, not from the scanned directory. A missing file exits 2.
- Each entry matches exactly one finding, by `rule` and `id`, at any
  severity. You cannot baseline a whole rule or category.
- Write `rule` and `id` with the values `--json` prints for the finding.
  `category` is not a key of an entry.
- A baselined finding is removed from `findings` and the counts, and does not
  affect the exit code. It is not a SARIF result: GitHub code scanning opens no
  alert for it and closes an open one as fixed on the next upload with the same
  `--sarif-category`.
- It still shows: a `baselined:` line in the job log, with an `also in` line
  per copy, and an entry under `baselined` in the JSON. With `--sarif` or
  `--json`, these lines and the `baseline` warning go to stderr.
- It matches the finding's id, not the bytes of a script. A baselined auto-run
  finding stays baselined when its script changes. To pin the script, use the
  allowlist with `sha256`.
- These exit 2 with the file and line: an unknown or missing key, a `category`
  key, a malformed id, an unknown rule, a category name under `rule`, two
  entries for one finding, an entry that matches no finding, and YAML features
  the file may not use: anchors, aliases, tags or a second document. So does
  an entry whose finding also has a copy outside the scanned directory, such
  as a home copy under `--scan-global-common-paths`.
- An edit can give a finding a new id. Its entry then exits 2 until you review
  the finding and update the entry.

Full rules: [the baseline configuration](src/surfaces/README.md#the-baseline-configuration).

## Exit codes

One contract for `scan`:

| exit | meaning |
| --- | --- |
| 0 | scan complete, nothing at or above `--fail-on` |
| 1 | findings at or above `--fail-on` |
| 2 | scan incomplete, or an error |

`--fail-on <critical|high|medium|low|none>` sets the threshold and defaults to
`high`, so high and critical findings fail a run. A surfaces report has no
`low` level, and its `info` findings never fail a run. `--fail-on none` exits
0 on findings.

2 takes priority over 1, so "could not check" is never read as "checked,
fine". `scan` exits 2 when it cannot run, for example on a directory that does
not exist, or one named both as the argument and with `--dir`. It exits 2 when
an MCP config, a `tasks.json`, or a devcontainer file was present and still not
JSONC, or an MCP-only file parsed with no server map it reads. It also exits 2
when a file it found could not be scanned: an unreadable instruction, auto-run or
settings file, a link to one that leaves the scanned directory, or an MCP config
with an entry whose scan failed. That is printed as
`scan incomplete: could not scan ...` and listed in `--json` under
`unscanned_files`. A directory the walk could not list is printed as
`scan incomplete: directory could not be listed: ...` and listed under
`unscanned_dirs`. Under `--sarif`, the scan is also incomplete when the log is
cut at GitHub's 25,000-result limit. `--fail-on none` still exits 2 for an
incomplete scan; add `--allow-incomplete` to exit on findings alone.
`ai-analyze-check --sarif` exits 2 on a cut log as well, and has no
`--allow-incomplete`.

`glance-scanner` with no command prints help and exits 2, and so does an
unknown command. Neither scans anything.

## What it looks for

`glance-scanner scan --list-rules` prints every rule of `scan` under its
category, and [Scanning agent surfaces](#scanning-agent-surfaces)
describes them. The categories of the experimental AI analysis are in
[`skills/scanner-ai-analyze/`](skills/scanner-ai-analyze/SKILL.md).

A SARIF rule that this release does not describe links here.

## Code scanners

Glance scanner does not scan source code. We strongly recommend that you also
run several code scanners and security (SAST) scanners on your codebase,
chosen for your tech stack, your needs and your risk appetite.

### Some recommended scanners

A shortlist of well-established tools, not a full list.

| Tool | Finds |
| --- | --- |
| [Semgrep](https://github.com/semgrep/semgrep) | Security flaws in source code, in many languages |
| [CodeQL](https://codeql.github.com/) | Security flaws that span functions and files; runs in GitHub code scanning |
| [Bandit](https://github.com/PyCQA/bandit) | Security flaws in Python code |
| [Ruff](https://github.com/astral-sh/ruff) | Python lint errors; it can also apply many of Bandit's rules when you select them |
| [npm audit](https://docs.npmjs.com/cli/commands/npm-audit) and [pip-audit](https://github.com/pypa/pip-audit) | Known vulnerabilities in npm and Python dependencies |
| [Trivy](https://github.com/aquasecurity/trivy) | Vulnerable dependencies and container images, misconfigured infrastructure code, secrets |
| [Checkov](https://github.com/bridgecrewio/checkov) | Misconfigured infrastructure code: Terraform, Kubernetes, CloudFormation |
| [TruffleHog](https://github.com/trufflesecurity/trufflehog) | Leaked secrets, checked against the provider to see if they are live |
| [Gitleaks](https://github.com/gitleaks/gitleaks) and [detect-secrets](https://github.com/Yelp/detect-secrets) | Leaked secrets in files; Gitleaks also reads git history |

## Releases

Major changes in each version are in the [CHANGELOG](CHANGELOG.md) and in
[GitHub Releases](https://github.com/glance-labs/glance-scanner/releases).
The container image's tags are on its
[package page](https://github.com/glance-labs/glance-scanner/pkgs/container/glance-scanner),
and [Run the scanner in a container](docs/guides/docker.md) says how to pull it.

The version number is not a statement about maturity. Glance is early. It
covers one agent host at runtime, the guard is in early access, and the
command line will keep changing. Pin an exact version if that matters to you.

## Building from source

You do not need this to use the scanner. `npx` is enough.

```bash
git clone https://github.com/glance-labs/glance-scanner.git
cd glance-scanner
npm install
npm run build
node dist/cli.js scan .
npm test
```

## Report a bug or a false positive

Bugs and false positives both go to
[the issue tracker](https://github.com/glance-labs/glance-scanner/issues),
or to golem@forwardemail.net. If the scanner flagged your project and it was
wrong, we want the case, because that is the part that is hard to get right.

## License and scope

The scanner in this repository is licensed under the Apache License 2.0. Use it, fork it, ship it,
sell it. That is deliberate: a tool that claims to run locally and upload
nothing is only worth believing if you can read it.

**Glance guard and Glance fixes are separate products.** No part of them
lives in this repository, and this licence covers only what does. Glance guard
is free for one developer on your own model key.

Apache-2.0. Copyright (c) 2026 Golem Labs and Glance contributors. A copy you
share keeps [LICENSE](LICENSE) and [NOTICE](NOTICE). Releases up to and including
4.1.0 are MIT, and stay MIT.
