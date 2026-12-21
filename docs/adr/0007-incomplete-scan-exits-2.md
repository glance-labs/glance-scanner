# An incomplete scan exits 2, and that wins over findings

The exit-code contract of `scan` (`src/exit-code.ts`):

| Code | Meaning |
|---|---|
| 0 | clean |
| 1 | findings at or above `--fail-on` |
| 2 | the scan was incomplete, or the command failed |

Code 2 takes precedence over code 1.

A clean report from a scanner that checked nothing looks exactly like a clean machine. CI reads only the exit code, so "could not check" must never look like "checked, fine". A scan is incomplete when the scanner found something it should scan and did not scan it:

- a config that was present did not parse, or holds no server map the scanner reads
- a file it found could not be read or scanned
- a directory the walk could not list
- a SARIF log cut at GitHub's result limit

Finding nothing to scan is not incomplete: the detection rules ran and matched no file. That run exits 0, whether a walk (a directory or `--repo`) found no file or an `--inventory` listed none. The report says nothing was checked, and `--sarif` adds a `glance/nothing-scanned` note, so CI can still catch a run pointed at the wrong path.

`--allow-incomplete` brings back exit codes based on findings alone, for callers that accept partial coverage. The same rule applies to output: the scanner reports where it looked, and what it couldn't read, before it reports what it found.
