# State charts

How each command moves from its flags to its exit code. A red state is a path
where the scanner breaks one of its own rules today. An orange state is a
report that a red path can reach, so that report is wrong only in some runs.

Both commands follow the exit-code contract in the README's
[Exit codes](../README.md#exit-codes) section. A rejected command line exits 2
like a bad option value such as `--fail-on banana` or `--policy off`: an unknown
option (the removed `surfaces --root`), an option with no value, a missing
required option or argument, an unknown command, no command, `detector` with no
subcommand or a bad one, extra arguments, and `help bogus`. These used to exit 1,
which a script read as a finding.

Each chart is drawn from a TLA+ model of the code, checked with TLC, the TLA+
model checker, which visits every reachable state and tests each rule there.
The models and the views that name the states are in
[`statecharts/`](statecharts/). Each rule in a legend is an invariant in its
model:

- `OneMeansFinding`: exit 1 means a finding at or above `--fail-on`.
- `UnreadSurfacesAreNamed`: every surface the scan found and did not read is
  named in the report. An unreadable instruction, auto-run or settings file, an MCP
  entry whose scan fails, or a directory the walk cannot list, is named and
  makes the scan incomplete. This rule holds.
- `FailedToolsAreNamed`: every opt-in tool that was asked for and did not run
  is named in the report. This rule holds.

A third rule holds in both: exit 0 or 1 means the scan was complete, unless
`--allow-incomplete` was given.

## `surfaces`

`surfaces` reads an `--inventory`, or walks `--dir` (the current directory by
default) and, with `--scan-global-common-paths`, the named home and global
locations. Then it runs the MCP, instruction-file, auto-run and settings rules over what it collected.

An MCP config, a `tasks.json`, or a devcontainer file that will not read or
parse is reported as `scan incomplete` and exits 2, or exits on findings
alone with `--allow-incomplete`. So is an MCP-only file that parses but
holds no server map the scanner reads (`unrecognized_configs`), a file
it found and then could not scan (`unscanned_files`): an unreadable instruction or
auto-run file, an MCP entry whose scan throws, or a settings file recorded on
`config_files` that will not read. So is a directory the walk could not list
(`unscanned_dirs`). JSON configs parse as JSONC, so a
`.mcp.json` with a `//` comment is checked like any other.

When the walk finds nothing, the report exits 0. The human report says nothing
was checked; `--json` has only `"total_scanned": 0`; `--sarif` adds a
`glance/nothing-scanned` note that says it is not a clean result.

`--sarif` changes only the output, never the path to an exit code, except
that a log cut at GitHub's 25,000-result limit is an incomplete scan. A
`--sarif-category` without `--sarif`, or a category outside
`[A-Za-z0-9._/-]{1,255}`, is a bad value and exits 2 with nothing on stdout,
in both commands. A scan that throws writes no SARIF report either, so an upload
step has nothing to read rather than an empty report that would close every alert.

No state is red now. A directory that will not list
used to hide what it held and report clean; it is now named and makes the
scan incomplete.

```mermaid
---
title: "glance-scanner surfaces: flags to exit code"
---
stateDiagram-v2
  s0: Reading the flags
  s1: Surfaces collected
  s2: Stopped with an error (exit 2)
  s3: Category list printed (exit 0)
  s4: Every surface read and checked
  s5: A found file or directory went unread, said so
  s6: A config did not parse, said so
  s7: Nothing found to scan
  s8: Report: nothing at or above --fail-on (exit 0)
  s9: Report: scan incomplete (exit 2)
  s10: Report: a finding at or above --fail-on (exit 1)
  s11: Report: nothing found to scan (exit 0)
  [*] --> s0
  s0 --> s1: read --inventory, or walk --dir (default: the current directory)
  s0 --> s2: an unknown option, an option with no value, a missing required option or argument, an unknown command, no command, detector with no subcommand or a bad one, extra arguments, help bogus, a bad --policy or --fail-on value, an empty path, --inventory with --dir, an --inventory that will not read or is not schema 1, a --dir that is not a directory, or --sarif with --json, --evidence or --list-categories
  s0 --> s3: --list-categories
  s1 --> s4: every surface reads and parses
  s1 --> s5: an instruction, auto-run or settings file will not read, an MCP entry fails to scan, or a directory will not list
  s1 --> s6: an MCP, tasks.json or devcontainer config will not read or parse
  s1 --> s7: the walk finds nothing
  s4 --> s8: nothing at or above --fail-on [complete, or --allow-incomplete]
  s5 --> s9: a config did not parse, or a file or directory went unread [without --allow-incomplete]
  s4 --> s10: a finding at or above --fail-on [complete, or --allow-incomplete]
  s5 --> s8: nothing at or above --fail-on [complete, or --allow-incomplete]
  s5 --> s10: a finding at or above --fail-on [complete, or --allow-incomplete]
  s6 --> s9: a config did not parse, or a file or directory went unread [without --allow-incomplete]
  s6 --> s8: nothing at or above --fail-on [complete, or --allow-incomplete]
  s6 --> s10: a finding at or above --fail-on [complete, or --allow-incomplete]
  s7 --> s11: nothing at or above --fail-on [complete, or --allow-incomplete]
```

## `analyze`

`analyze` runs its engines once over the collected files: semgrep, npm audit
and the malicious-package denylist. Then it runs any `--with-*` tools file by
file, and only then picks the exit code. The files come from `--file`, `--path`,
a cloned `--repo`, or an `--inventory`'s `code_files`. No file to scan is a
complete scan of nothing, as in `surfaces`: it exits 0, the report says nothing
was checked, and `--sarif` adds a `glance/nothing-scanned` note. The scan is
incomplete when an engine did not run, skipped files, or timed out on a file,
or when a requested `--with-*` tool did not run. `--allow-incomplete` still
prints each `scan incomplete` line.

A requested `--with-*` tool that crashes, times out, is missing, or prints
output the scanner cannot parse is named in the report and in `--json`
`engines`, and makes the scan incomplete.

```mermaid
---
title: "glance-scanner analyze: flags to exit code"
---
stateDiagram-v2
  s0: Reading the flags
  s1: Stopped with an error (exit 2)
  s2: Target read
  s3: Engines done
  s4: Opt-in tools done
  s5: Opt-in tool did not run, said so
  s6: Report: nothing at or above --fail-on (exit 0)
  s7: Report: a finding at or above --fail-on (exit 1)
  s8: Report: scan incomplete (exit 2)
  [*] --> s0
  s0 --> s1: an unknown option, an option with no value, a missing required option or argument, an unknown command, no command, detector with no subcommand or a bad one, extra arguments, help bogus, an empty --file or --path, a bad --fail-on value, --sarif with --json, --keep-clone without --repo, --exclude before Node 22.5, an --inventory that will not read, is not schema 1 or comes with --file, --path or --repo, or the --repo clone fails
  s0 --> s2: the --file, --path (. with no target), cloned --repo or --inventory's code_files are read
  s2 --> s1: a --denylist that will not read or parse, or an engine throws
  s2 --> s3: semgrep, npm audit and the denylist run
  s3 --> s4: the opt-in tools finish, or none was asked for
  s3 --> s5: an opt-in tool crashes, times out, prints output it cannot parse, or is not installed
  s4 --> s6: nothing at or above --fail-on [complete, or --allow-incomplete]
  s4 --> s7: a finding at or above --fail-on [complete, or --allow-incomplete]
  s5 --> s8: an engine or requested opt-in tool did not run, skipped files, or timed out on a file [without --allow-incomplete]
  s4 --> s8: an engine or requested opt-in tool did not run, skipped files, or timed out on a file [without --allow-incomplete]
  s5 --> s6: nothing at or above --fail-on [complete, or --allow-incomplete]
  s5 --> s7: a finding at or above --fail-on [complete, or --allow-incomplete]
```

## What the models leave out

- Which finding is at or above `--fail-on`. The models choose it freely.
- The order of the opt-in tools. One failure is enough to make the scan incomplete.
- The charts hide each end state's step back to itself.

## Drawing them again

With the pstack `statechart` skill, from `docs/statecharts/`:

```sh
statechart Surfaces.tla --config Surfaces.cfg --view surfaces-view.ts --out /tmp/surfaces
statechart Analyze.tla --config Analyze.cfg --view analyze-view.ts --out /tmp/analyze
```

The charts above are each `chart.mmd` without its bug-path highlight.

TLC 1.7.4 passes on both models after the usage errors moved to exit 2:
`Analyze` visits 68 distinct states and `Surfaces` 44, and
`UnreadSurfacesAreNamed`, `FailedToolsAreNamed`, `ZeroOrOneMeansComplete` and
`OneMeansFinding` hold (run by P. Architect). The unreadable-directory fix
removed the one path that broke `UnreadSurfacesAreNamed`, a directory that will
not list. The `surfaces` chart was drawn by hand for it, and every arrow matches
the model's state graph through `surfaces-view.ts`.
Every path was replayed against the CLI except two, which come from reading
the code: `--exclude` on Node before 22.5, and an engine that throws. The
unscanned-file and unlisted-directory paths are replayed by
`tests/exit-codes.test.js` and `tests/sarif.test.js`.
