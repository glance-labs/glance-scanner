# Tool contracts

How `analyze` starts each wrapped tool, which of the tool's own behaviours that
relies on, and the upstream code each claim was checked against. When a tool
changes major version, its claims are re-checked from here: see
[Re-check on upgrade](#re-check-on-upgrade).

The decision behind all of it, that a tool keeps its config and suppressions
and only settings that run code or send data are gated, is
[ADR 0014](adr/0014-tools-keep-their-contract-with-the-user.md). This page
records the mechanics. The code is in `src/tools-orchestrator.ts`; where this
page and the code disagree, the code is right and this page is stale.

## How every tool starts

- **Operands are absolute** (`asOperand`). A file in the scanned tree named
  `--init-hook=...` would otherwise be parsed as an option, and pylint's
  `--init-hook` runs code. `restorePath` maps each reported path back to the
  caller's spelling, resolving it against the tool's own working directory.
- **Working directory:** the process's own, except pip-audit
  (the scanned directory), detect-secrets (see
  [detect-secrets](#detect-secrets)) and pip resolution (an empty directory of
  ours, `toolCwd`).
- **Installed command first, `python -m` second** (`toolInvocation`). A
  console script puts its own `bin` directory on `sys.path`, not the working
  directory. `python -m <module>` puts the working directory first on
  `sys.path` ([`-m`](https://docs.python.org/3/using/cmdline.html#cmdoption-m)),
  so a planted `<module>.py` in the tree would be imported in place of the
  tool. The fallback therefore runs with
  [`-P`](https://docs.python.org/3/using/cmdline.html#cmdoption-P)
  (Python 3.11+). On an older Python it is refused, with a reason naming
  `pipx install <tool>`.
- **Import probes** (`python -c "import <module>"`) run in `toolCwd`, so the
  probe cannot import a planted module either.
- **Environment:** `process.env`, unchanged. Nothing is added or removed.
- **Process groups:** `runToolCmd` and `runCmd` (npm and pip resolution) both
  start their tool through `runToolProcess`, which spawns it with
  `detached: true`, so a timeout can `SIGKILL` the whole group, including a
  shim's children holding the pipe. After the kill it waits up to 5 s for every
  process holding the tool's output to exit before it returns, so a `--repo`
  clone is not deleted under them. A process that left the group and outlives
  the 5 s can still be running, and writing, when the run returns. A detached
  group no longer receives the terminal's `SIGINT`, so
  `installToolSignalHandlers` kills every live group on `SIGINT`/`SIGTERM`/exit
  and exits `128 + signal`. On Windows, which has no process groups, no tool is
  detached and a timeout kills the direct child only (untested).
- **"Ran" means parseable JSON** (`readToolJson`), never an exit code. bandit
  and pip-audit exit 1 on findings, npm audit exits non-zero on findings, and
  detect-secrets exits 0 with findings. JSON that parses to `null` or a scalar
  counts as not run.

| Tool | Runner | Timeout |
|---|---|---|
| semgrep | `runToolCmd` | 300 s per chunk of 400 files |
| bandit, pylint, detect-secrets | `runToolCmd` | 30 s |
| pip-audit | `runToolCmd` | 120 s |
| pip resolution | `runCmd` | 180 s per attempt, at most 8 attempts |
| npm audit | `runCmd` | 60 s; lockfile generation 180 s |

## semgrep

```
semgrep [--config=p/default] --config=<pkg>/rules [--disable-version-check] --metrics=off --json --quiet <absolute files>
```

`p/default` is dropped and `--disable-version-check` added under `--offline`.
`<pkg>/rules` is `LOCAL_RULES_DIR`, one level above `dist/` or `src/`; when it
is missing online, semgrep runs with `p/default` alone, and offline it does not
run.

- **Explicit files, never a directory.** Given a directory, semgrep applies its
  built-in `.semgrepignore` (test directories excluded) and git tracking, and
  reported a clean zero on `tests/`. Named regular files are selected
  "regardless of filters (gitignore, semgrepignore, --include, --exclude, ...)"
  (semgrep `src/targeting/Find_targets.ml`, `force_select_scanning_roots`). A
  project `.semgrepignore` still applies as semgrep applies it.
- **`paths.scanned` is checked, not trusted.** A named file missing from it is
  skipped and makes the scan incomplete (ADR 0007), so a version that starts
  dropping named files shows up as skipped files, not as a clean result. A file
  with a `Timeout`, `OutOfMemory` or `StackOverflow` error still appears in
  `paths.scanned` and is counted as not scanned.
- **`--x-ignore-semgrepignore-files` is not passed:** semgrep marks it
  internal, and an unknown flag stops semgrep on every version without it.
- **`*.min.js` files are not passed.** A file whose name ends `.min.js` is
  left out, as semgrep's default `.semgrepignore` leaves it out of a folder
  scan ([docs](https://docs.semgrep.dev/ignoring-files-folders-code)). A file
  named on the command line bypasses that list (see "Explicit files" above),
  so the scanner applies the pattern itself. Each one is named on the engine
  line and on stderr, counted in the verdict, and listed in `--json` under
  `engines[].left_out` (`{ file, reason }`). The scan is incomplete unless
  `--allow-skip-minified` (ADR 0007). Other engines, such as detect-secrets,
  still read those files.
  - **Why:** semgrep's per-rule timeout fires on some minified files on a slow
    machine and not on a fast one (jQuery's minified build on a GitHub runner),
    so the result depended on the machine. semgrep's knowledge base says
    "minified JavaScript files can cause significant performance issues"
    ([rule and file performance](https://docs.semgrep.dev/kb/rules/rule-file-perf-principles)).
  - **Exactly semgrep's pattern:** case-sensitive `*.min.js`, nothing more.
    `raphael-min.js` and `.min.mjs` still go to semgrep, because semgrep's
    folder scan scans them too.
  - **Rejected: a content check** (a line of 5,000 characters or more). semgrep
    has no such rule, so the scanner's coverage would differ from semgrep's own
    folder scan. A readable file named `*.min.js` is skipped by name, as semgrep
    skips it; the report names it, and the scan exits 2 without the flag.
  - **Rejected: a longer timeout,** which only moves the threshold.
  - **semgrep's other options:** the CLI reference documents
    `--exclude-minified-files` (off by default), but semgrep 1.186.0 rejects it
    as an unknown option. `--max-target-bytes` defaults to 1,000,000 bytes.
- **`--metrics=off`** is on every invocation; the README's "uploads nothing"
  depends on it.
- **`nosemgrep`** is honoured (ADR 0014).
- **Failure reason:** blocked from semgrep.dev, semgrep under `--quiet --json`
  can exit with nothing on either stream. The reason is its last stderr line or
  its exit status, plus a hint naming `p/default` as its network dependency.

## npm audit

```
npm audit --json                                                        # cwd: scanned directory
npm install --package-lock-only --ignore-scripts --no-audit --no-fund   # --repo clone only
```

- **Runs in the scanned directory**, so npm reads that directory's `.npmrc`,
  and the user's own `~/.npmrc`, as it always does.
- **Registry gate:** `npmrcRegistries` reads the project `.npmrc` as npm does:
  ini, `;` and `#` start a comment line
  ([npmrc docs](https://docs.npmjs.com/cli/configuring-npm/npmrc), "Comments";
  the `ini` package), `${VAR}` expanded from the environment, keys before the
  first `[section]`. A `registry` or `@scope:registry` there is where the
  dependency list goes, so npm audit is skipped unless `--allow-npmrc-registry`
  is given, and the network line then names that host. `~/.npmrc` is the user's
  choice and is not read.
- **No lockfile is skipped, not repaired**, so the user's tree is never
  written to. Only under `--repo`, in the clone this process made, is a
  lockfile generated; `--ignore-scripts` keeps the clone's lifecycle scripts
  from running.
- **`--offline`** skips npm audit before the lockfile check: generating one
  resolves the tree against the registry. `npm audit --offline` is not used;
  it cannot check advisories and would read as clean.

## pip and pip-audit

pip-audit's input comes from the top of the scanned directory
(`pipAuditTargets`): `requirements*.txt` files win; else `pyproject.toml`,
passed as a project path; `setup.py` or `setup.cfg` alone is skipped, because
pip-audit 2.10 takes a project path only with a `pyproject.toml`, and with no
input it audits its own environment.

**Requirements files, by default.** Without `--disable-pip`, pip-audit runs
`pip install -r` into a temporary virtualenv
(`pip_audit/_dependency_source/requirement.py`); pip then honours the file's
own options (`--index-url`, `-e .`) and builds every sdist it names, running
its code. So the scanner resolves the requirements itself:

```
python -I -m pip install --isolated --disable-pip-version-check --dry-run --ignore-installed \
  --report <tmp> --only-binary=:all: --index-url https://pypi.org/simple/ --no-input --quiet -r <tmp copy>
pip-audit -f json --progress-spinner off --disable-pip --no-deps -r <tmp pins>   # cwd: scanned directory
```

- **The file is split as pip reads it** (`splitRequirements`): pip's
  `str.splitlines()` line breaks (`req_file.get_file_content`), and
  `join_lines`/`COMMENT_RE` for continuations and comments
  (`pip/_internal/req/req_file.py`). Only name, extras, version clauses and a
  marker reach pip, rewritten from their parts; option lines, `--hash` and
  local paths are not passed and are listed as not audited.
- **`--only-binary=:all:`** keeps index sdists out
  (`pip/_internal/models/format_control.py`, `get_allowed_formats`;
  `pip/_internal/index/package_finder.py`, "No sources permitted"). A wheel's
  metadata is read without running code (`pip/_internal/distributions/wheel.py`).
- **A direct URL fails the scan before pip starts** (`isDirectUrl`; a URL,
  `name @ url`, or `-e`/`--editable` with a URL, any unambiguous `--ed...`
  prefix). Format control does not apply to a direct URL: pip fetches and
  builds it, during `--dry-run` too. This is the maintainer's decision.
- **`-I`, `--isolated`, `toolCwd`:** no planted `pip.py` is imported, and no
  pip config file or `PIP_*` variable moves the index or allows sources.
- **`--index-url`** is PyPI unless `GLANCE_TEST_PIP_INDEX` is set. A shipped
  build honours it too, so the network line names that index, without userinfo
  or query, and a warning says it was overridden.
- **Failure attribution** (`attributeFailure`) reads pip's own error lines:
  `No matching distribution found for X (from P)`
  (`resolution/resolvelib/factory.py`, `_report_single_requirement_conflict`),
  `Cannot install A and B because these package versions have conflicting
  dependencies` (`get_installation_error`, with `-r <copy> (line N)`), and
  `(required by P)` for Requires-Python. The named requirements are dropped and
  the rest retried. pip older than 22.2 (no `--dry-run`/`--report`), a missing
  pip, or an unattributed error falls back to auditing only the `==` pins.
- **Pins written to pip-audit** must be well-formed names and versions; pip's
  report comes from package metadata.

**Accepted risk:** a direct URL inside a wheel's `Requires-Dist` is not
guarded. PyPI refuses direct dependencies at upload
(`warehouse/forklift/metadata.py`), but an older wheel could carry one, and
pip would build it during the dry run. A wheels-only resolver that audits
transitive dependencies without installing anything is not built yet.

**`--unsafe-enable-pip`** passes the requirements files to pip-audit as they
are, with absolute `-r` operands and without `--disable-pip`: the opt-in to
everything above.

**`pyproject.toml`** is passed as a project path without `--disable-pip`.
pip-audit writes `[project].dependencies` to a temporary requirements file and
runs `pip install -r` on it in a fresh virtualenv
(`PyProjectSource.collect`, `pip_audit/_dependency_source/pyproject.py`), so pip
builds any sdist among them, running its code. This is an open gap.

pip-audit has no offline mode; `--offline` skips it before any resolution.

## pylint

```
pylint <absolute operand> --output-format=json --exit-zero   # cwd: process's own
```

- **Hook gate:** `init-hook` runs with `exec()` before linting, and
  `load-plugins` imports modules from the tree
  (`pylint/config/config_initialization.py`). Every config file pylint 4 might
  load from the working directory is checked, not only the one it would pick
  (`pylintConfigCandidates`, after `pylint/config/find_default_config_files.py`):
  the rc names (`pylintrc`, `pylintrc.toml`, `.pylintrc`, `.pylintrc.toml`),
  then `pyproject.toml`, `setup.cfg` and `tox.ini`; rc files in each parent
  package directory; the nearest `pyproject.toml` up to a `.git` or `.hg`.
  `PYLINTRC` and `~/.pylintrc` are the user's own and are not checked. A hit
  skips pylint unless `--unsafe-enable-pylint-hooks` is given.
- **Matched line by line, failing closed** (the maintainer's decision), so
  the gate needs no Python and works wherever pylint does. It can block pylint
  where pylint would not run the hook; that is accepted.
  - ini and cfg: the key in any case, `-` or `_`, any section, with a value or
    an indented continuation. As configparser: an empty value carries across
    blank and comment lines to an indented line; whitespace is Python's
    (`str.isspace`, so `\x1c`-`\x1f`, `\x85` and Unicode spaces); keys are
    lowercased as `optionxform` does, which folds the Kelvin sign to `k`; lines
    split on `\r\n`, `\r` or `\n`.
  - TOML: the key anywhere (dotted, quoted, inline table) with a non-empty
    value, and any `\u`, `\U` or `\x` escape, which could spell a key.
- **`--exit-zero`:** pylint's exit code is a bitfield. A `fatal` message, such
  as a syntax error, is a finding, not a failed run.
- `# pylint: disable=` and the project config apply (ADR 0014).

## bandit

```
bandit -r <absolute operand> -f json   # cwd: process's own
```

`.bandit` and `# nosec` apply (ADR 0014). bandit lists files it could not parse
in `errors[]` and still exits 0; those are skipped files, and with no findings
the run counts as not run.

## detect-secrets

```
detect-secrets scan --no-verify ./<name> | .   # cwd: the scanned file's directory, or the scanned directory
```

- **Starts in the scanned directory:** `get_files_to_scan`
  (`detect_secrets/core/scan.py`) makes each target relative to `os.getcwd()`
  and drops one it cannot, so from our own directory it would scan nothing.
  `./<name>` keeps a name starting with `-` an operand.
- **`--no-verify`** unless `--verify-secrets`, which sends each verifiable
  secret to its provider and is refused with `--offline`. Its run is in its
  own process group, so Ctrl-C reaches it through the `SIGINT` handler above.
- `pragma: allowlist secret` applies (ADR 0014). There is no project config
  file; a baseline is read only when one is passed.

## Re-check on upgrade

- **semgrep:** named files still bypass `.semgrepignore` (`Find_targets.ml`,
  `force_select_scanning_roots`); `paths.scanned` and `errors[].type` keep
  their shape; `--metrics=off` and `--disable-version-check` still exist;
  `results[].extra.severity` still holds each result's own severity, which
  `sources` reports.
- **npm:** `.npmrc` comment and `${VAR}` syntax and registry keys (npmrc docs);
  `audit --json` shape;
  `--package-lock-only --ignore-scripts` still runs no scripts.
- **pip:** `req_file.py` line splitting, `join_lines` and `COMMENT_RE`;
  `--only-binary=:all:` still refuses index sdists (`format_control.py`,
  `package_finder.py`); wheel metadata still read without code (`wheel.py`);
  direct URLs still outside format control; `--dry-run --report` JSON shape
  (`install[].metadata`); the three error lines `attributeFailure` reads
  (`factory.py`); `--isolated` still ignores config and `PIP_*`.
- **pip-audit (2.10):** a project path still needs `pyproject.toml`;
  `--disable-pip --no-deps` still skips the pip install
  (`_dependency_source/requirement.py`); JSON shape (`dependencies[].vulns`);
  what the `pyproject.toml` path installs.
- **PyPI:** direct dependencies still refused at upload
  (`warehouse/forklift/metadata.py`).
- **pylint (4):** the config search order (`find_default_config_files.py`);
  which keys run code (`config_initialization.py`); `--exit-zero` and the JSON
  fields `type`, `path`, `line`, `message`, `symbol`.
- **bandit:** `errors[]` and `results[]` fields, including `results[]`
  `issue_severity`, `test_id`, `filename`, `line_number`, `issue_text`;
  `.bandit` and `# nosec`.
- **detect-secrets:** targets still made relative to `os.getcwd()`
  (`core/scan.py`); `--no-verify` still exists; `results` shape.
- **Python:** `-P` still 3.11+; `-m` still prepends the working directory;
  `-I` still keeps it off `sys.path`.
