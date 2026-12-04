# An incomplete scan exits 2, and that wins over findings

`analyze` and `surfaces` share one exit-code contract (`src/exit-code.ts`):

| Code | Meaning |
|---|---|
| 0 | clean |
| 1 | findings at or above `--fail-on` |
| 2 | the scan was incomplete, or a tool failed |

Code 2 takes precedence over code 1.

A clean report from a scanner that checked nothing looks exactly like a clean machine. CI reads only the exit code, so "could not check" must never look like "checked, fine". A scan is incomplete when the scanner found something it should scan and did not scan it:

- an engine that should have run did not
- an engine skipped or timed out on some files

An engine with nothing to do counts as not applicable, not failed. An example is `npm audit` with no `package.json`.

Finding nothing to scan is not incomplete: the detection rules ran and matched no file. That run exits 0, in both `surfaces` and `analyze`, whether a walk (`--dir`, `--path`, `--repo`) found no file or an `--inventory` listed none. The report says nothing was checked, and `--sarif` adds a `glance/nothing-scanned` note, so CI can still catch a run pointed at the wrong path.

An engine the user turned off with `--offline` also counts as not applicable. The user chose that coverage, and the report names each such engine as `did not run — skipped by --offline`. This covers `npm audit` and pip-audit. semgrep still runs offline, on the rules shipped here. A file none of those rules covers is also coverage the user chose: the report counts such files, or says semgrep did not run when the rules cover no file, and the scan stays complete. `--offline` does not excuse a failure. Three things still make an `--offline` scan incomplete, because the user did not choose either:

- **The `rules/` directory is missing from the installed package.** Offline, those are the only rules semgrep has, so a broken install leaves it with none and no code is checked.
- **semgrep began scanning a file and did not finish it.** It hit a timeout, ran out of memory or overflowed its stack on that file, the same as on a run with the network.
- **semgrep failed on a batch of files.** It produced no report for them, so they were never looked at. That is a failure, not a file the shipped rules don't cover.

A file the scanner leaves out of an engine on purpose is coverage the user did not choose, so it makes the scan incomplete too. The case today is a minified bundle semgrep is not given. `analyze --allow-skip-minified` is the user choosing it: the files are still named, and the scan is complete.

`analyze --allow-incomplete` brings back exit codes based on findings alone, for callers that accept partial coverage. The same rule applies to output: the scanner reports where it looked, and what it couldn't read, before it reports what it found.
