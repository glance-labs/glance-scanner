# State chart

How `scan` moves from its flags to its exit code. A red state is a path
where the scanner breaks one of its own rules today. An orange state is a
report that a red path can reach, so that report is wrong only in some runs.

`scan` follows the exit-code contract in the README's
[Exit codes](../../README.md#exit-codes) section. A rejected command line exits 2 like a
bad option value such as `--fail-on banana` or `--policy off`. The chart's arrow
"a rejected command line or flag value" stands for all of these: an unknown
option (the removed `--root`), an option with no value, a missing required
option or argument, an unknown command, no command, `detector` with no
subcommand or a bad one, extra arguments, and `help bogus`. So do an empty path,
`--inventory` with `--dir`, `--repo` with `--dir` or `--inventory`, a clone that
fails, an `--inventory` that will not read or is not schema 1, a `--dir` that is
not a directory, a bad baseline, and `--sarif` with `--json`, `--evidence` or
`--list-categories`. These used to exit 1, which a script read as a finding.
`--sarif` with `--list-rules` takes the same arrow.

The chart is drawn from a TLA+ model of the code, checked with TLC, the TLA+
model checker, which visits every reachable state and tests each rule there.
The model is [`Surfaces.tla`](Surfaces.tla), and
[`surfaces-view.ts`](surfaces-view.ts) names its states. Each rule is an invariant in the model:

- `OneMeansFinding`: exit 1 means a finding at or above `--fail-on`.
- `UnreadSurfacesAreNamed`: every surface the scan found and did not read is
  named in the report. An unreadable instruction, auto-run or settings file, an MCP
  entry whose scan fails, or a directory the walk cannot list, is named and
  makes the scan incomplete. This rule holds.
- `ZeroOrOneMeansComplete`: exit 0 or 1 means the scan was complete, unless
  `--allow-incomplete` was given.

## `scan`

`scan` reads an `--inventory`, or walks its directory (the current directory by
default) or a shallow clone of `--repo`, and, with `--scan-global-common-paths`,
the named home and global locations. Then it runs the MCP, instruction-file, auto-run and settings rules over what it collected.

An MCP config, a `tasks.json`, or a devcontainer file that will not read or
parse is reported as `scan incomplete` and exits 2, or exits on findings
alone with `--allow-incomplete`. So is an MCP-only file that parses but
holds no server map the scanner reads (`unrecognized_configs`), a file
it found and then could not scan (`unscanned_files`): an unreadable instruction or
auto-run file, a link to one that leaves the scanned directory or points at a credential file, an MCP entry whose scan throws, or a settings file recorded on
`config_files` that will not read. So is a directory the walk could not list
(`unscanned_dirs`). JSON configs parse as JSONC, so a
`.mcp.json` with a `//` comment is checked like any other.

When the walk finds nothing, the report exits 0. The human report says nothing
was checked; `--json` has only `"total_scanned": 0`; `--sarif` adds a
`glance/nothing-scanned` note that says it is not a clean result.

`--sarif` changes only the output, never the path to an exit code, except
that a log cut at GitHub's 25,000-result limit is an incomplete scan, drawn as
its own state. A
`--sarif-category` without `--sarif`, or a category outside
`[A-Za-z0-9._/-]{1,255}`, is a bad value and exits 2 with nothing on stdout. A scan that throws writes no SARIF report either, so an upload
step has nothing to read rather than an empty report that would close every alert.

No state is red now. A directory that will not list
used to hide what it held and report clean; it is now named and makes the
scan incomplete.

```mermaid
---
title: "glance-scanner scan: flags to exit code"
---
stateDiagram-v2
  s0: Reading the flags
  s1: Surfaces collected
  s2: Stopped with an error (exit 2)
  s3: Category or rule list printed (exit 0)
  s4: Every surface read and checked
  s5: A found file or directory went unread, said so
  s6: SARIF log cut at 25,000 results, said so
  s7: A config did not parse, said so
  s8: Nothing found to scan
  s9: Report: nothing at or above --fail-on (exit 0)
  s10: Report: scan incomplete (exit 2)
  s11: Report: a finding at or above --fail-on (exit 1)
  s12: Report: nothing found to scan (exit 0)
  [*] --> s0
  s0 --> s1: walk the directory or the --repo clone, or read --inventory
  s0 --> s2: a rejected command line or flag value
  s0 --> s3: --list-categories or --list-rules
  s1 --> s4: every surface reads and parses
  s1 --> s5: a file will not read or links out, or a directory will not list
  s1 --> s6: more than 25,000 results [with --sarif]
  s1 --> s7: a config will not parse
  s1 --> s8: the walk finds nothing
  s4 --> s9: nothing at or above --fail-on
  s5 --> s10: part of the scan did not happen [without --allow-incomplete]
  s4 --> s11: a finding at or above --fail-on
  s6 --> s10: part of the scan did not happen [without --allow-incomplete]
  s5 --> s9: nothing at or above --fail-on [with --allow-incomplete]
  s6 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s5 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s7 --> s10: part of the scan did not happen [without --allow-incomplete]
  s7 --> s9: nothing at or above --fail-on [with --allow-incomplete]
  s7 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s8 --> s12: the report says nothing was checked
```

## What the model leaves out

- Which finding is at or above `--fail-on`. The model chooses it freely.
- The chart hides each end state's step back to itself.

## Drawing it again

With the pstack `statechart` skill, from a copy of this folder:

```sh
statechart Surfaces.tla --config Surfaces.cfg --view surfaces-view.ts --out /tmp/surfaces
```

The chart above is `chart.mmd`, and
[CONTRIBUTING.md](../../CONTRIBUTING.md#how-a-scan-reaches-its-exit-code) holds the
same copy. Update both, and the model, in the same pull request as a
change to how `scan` picks its exit code.

TLC visits 60 distinct states, and `UnreadSurfacesAreNamed`,
`ZeroOrOneMeansComplete` and `OneMeansFinding` hold. The unscanned-file,
unlisted-directory and cut-log paths are replayed by `tests/exit-codes.test.js`
and `tests/sarif.test.js`, and the `--repo` clone by
`tests/surfaces-repo.test.js`.
