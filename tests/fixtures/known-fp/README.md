# Known false positives

Each entry in `entries.json` is a finding a person labelled `false-positive`,
in a [false-positive benchmark](../../../docs/benchmarks/false-positives/README.md)
run or, for `f2d43a3a`, in the labelling pass before the run was saved (see its
`source`). `<id>/` holds a minimal excerpt of the finding's file, at the same path
inside the repo, plus any plugin manifest needed to make the scanner read it.
`tests/known-fp.test.js` scans each `<id>/` as
`surfaces --dir <id> --policy balanced` does. The test fails if the scanner
reports anything on `path`, under any rule. The test allows two things: a finding
of a rule in `expected`, and a finding at info whose only context is the `info`
value of the entry. It does not read a finding on another file in `<id>/`.

| Field | Meaning |
| --- | --- |
| `id` | The finding id in the benchmark run, and the folder name |
| `rule`, or `context` | A note of what misfired: a rule, or a context such as `in_code` for a match in code. The test does not read it |
| `repo`, `commit` | Where the file comes from |
| `path`, `line` | The file inside the repo and the line the finding named; `null` for a finding on the whole file |
| `why` | Why it is a false positive, in one line |
| `source` | Where the label comes from, when it is not a saved benchmark run |
| `expected` | Rules that report correctly on `path`, as a list. The test allows them |
| `info` | A context the scanner may report with at info, as the fix for a finding that is lowered, not removed |
| `fill` | Markers in the excerpt and the text each stands for, put back in a temp copy before the scan |
| `todo` | `true`, or the reason as a string, while the scanner still reports on `path`; the test shows it but does not fail |

To add one, copy the file to `<id>/<path>`, cut it down to the lines that
still give the finding at the current build, and add the entry with
`"todo": true`. The fix that silences it deletes the `todo`.

A secret-shaped string is never committed, because it could trip GitHub secret
scanning. Its excerpt holds a marker instead, and `fill` restores it: `b6ae39a6`
writes `<AIza>` for the `AIza` prefix of trailofbits/skills' placeholder key.
