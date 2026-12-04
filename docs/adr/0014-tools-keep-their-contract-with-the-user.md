# A tool keeps its contract with its user; a setting that runs code or sends data is gated

`analyze` starts third-party tools: semgrep, npm audit, pip-audit, bandit, pylint and detect-secrets. Each one has a contract with its user. It reads its config files where it always does (`.npmrc`, `.pylintrc`, the `pyproject.toml` and `setup.cfg` sections, `.bandit`, `.semgrepignore`), and it honours its own inline suppressions (`nosemgrep`, `# nosec`, `pragma: allowlist secret`, `# pylint: disable=`). The scanner always keeps that contract. Each tool starts in the scanner's own working directory. The scanner never passes a flag that hides a config file or turns a suppression off.

A few settings from the scanned tree either run code from the tree or send data somewhere the user didn't choose. Those are gated. The tool doesn't run, the scan is incomplete (exit 2, ADR 0007), and the reason names the file and an explicit flag that opts in: `--allow-*` for data, `--unsafe-enable-*` for code, as with `--unsafe-enable-pip`. With the flag, the tool runs as configured, and a warning on stderr names the file. The current gates:

| Setting | Why | Opt-in |
|---|---|---|
| `registry` or `@scope:registry` in the scanned directory's `.npmrc` | npm audit sends the dependency list to that registry | `--allow-npmrc-registry` |
| `init-hook` or `load-plugins` in any config file pylint might load, or a TOML escape in one (checked line by line, failing closed) | pylint runs the hook, and imports the plugins, as Python code from the tree | `--unsafe-enable-pylint-hooks` |
| A direct URL in a requirements file: a URL or VCS requirement, `name @ url`, or `-e`/`--editable` with a URL | pip fetches and builds it, running its code, even when resolving wheels only. pip isn't started, and pip-audit doesn't run | `--unsafe-enable-pip`, which also selects the install-based audit |

A `.env` in the scanned or current directory that sets `NODE_OPTIONS` gets a warning naming the file. The scanner never loads it (`src/dotenv-safe.ts`), so no tool receives it.

## Considered options

- **Hide the tree's config files from the tools.** An earlier version of the scanner did this: an empty `--rcfile` and `--ini` of ours, a working directory of ours, and npm run on a copy of the manifest. It was rejected. It changes how conventional tools behave, and the user isn't told. A project's own `.bandit` or `.pylintrc` stops applying, and the user is left with findings they had already configured away.
- **Ignore inline suppressions** (`--disable-nosem`, `--ignore-nosec`, …). This was rejected for the same reason: a user who suppressed a finding the way the tool documents gets it back, and has nothing to fix.

## Consequences

- An adopter scanning someone else's code with `--repo` gets that code's tool config and suppressions. That is the tools' own behaviour, and it is accepted.
- Adding or removing a gate means a change to this ADR.
- This covers third-party tools only. The scanner's own detectors follow ADR 0004 (a context downgrades and never suppresses) and ADR 0010 (suppression is a reviewed baseline entry).
