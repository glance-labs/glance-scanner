# Claims

The README's main promises, and the test or command that proves each. This is
not a copy of the README: rewording or adding README prose needs no row here.

Add a row only on purpose, when a pull request makes a new promise a user
relies on to trust the scanner, and say so in the pull request. Behavior the
README merely describes is proved by its own tests, not by a row here.

`tests/readme-claims.test.js` checks that each proof names a test that exists.
It also checks the flag tables against `node dist/cli.js --help`.

| Claim | Proof |
| --- | --- |
| `scan` starts no external tool and never uses the network, whatever the scanned directory holds, except `git clone` under `--repo`. `ai-analyze-check` starts no tool and uses no network | `tests/no-external-tools.test.js` and `tests/ai-analyze-check.test.js` run them under `node --permission`, which refuses child processes, with `tests/helpers/net-tripwire.js`. `tests/surfaces-repo.test.js` covers `--repo` |
| `--repo` accepts only `https://` and `git@host:path` URLs, rejects a password, clones with `git` argv rather than a shell, and deletes the clone unless `--keep-clone` | `tests/allowed-repo-url.test.js` and `tests/surfaces-repo.test.js` |
| Reports withhold matched text unless `--evidence` is passed, in text, `--json` and `--sarif` | `tests/discovery.test.js` and `tests/sarif.test.js` |
| A scanned tree cannot switch the scan off: there is no `off` policy, a planted config is ignored, and `.env` is never loaded | `tests/surfaces.test.js` and `tests/autorun-allowlist.test.js` |
| Exit 0, 1 and 2 match the exit-code table, and an incomplete scan exits 2 even with `--fail-on none` | `tests/exit-codes.test.js` |
| A value from a scanned tree is escaped for the renderer it reaches | `tests/render-safe.test.js`. `npm test` runs `tools/render-safety.js` |
| `triage-findings` may search the web but is given no tool that fetches a URL, and `scanner-ai-analyze` is given no web tool | `tests/readme-claims.test.js` reads each skill's `allowed-tools` |
| The flag tables match `--help`, and the sample report is the CLI's output | `tests/readme-claims.test.js` and `tests/readme-demo.test.js` |
| No README workflow or hook example runs the scanner with `npx`, which would run a copy the scanned folder ships | `tests/readme-claims.test.js` |
| The scanner is licensed under the Apache License 2.0, and the package ships `NOTICE` | `tests/readme-claims.test.js` |
| Glance guard is not in this tree | `bash tools/boundary-check.sh`, which CI and `hooks/pre-push` run |
