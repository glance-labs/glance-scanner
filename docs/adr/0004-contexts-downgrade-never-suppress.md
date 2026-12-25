# A context downgrades a finding and never suppresses it

Some signals suggest a match is benign:
- it sits in a quoted negation
- it's in a list of attack patterns
- it's in a test fixture

Every one of these is attacker-controllable. A payload can wrap itself in a prohibition, sit under a heading that reads "Attack patterns", or be planted at `fixtures/evil.md`. So a context only lowers a finding's severity. The finding stays in the report and in the machine-readable output.

An obviously fake value is not a context. The `not_placeholder_word` filter drops it, rather than lowering its severity.

There is one implementation, in `src/detectors/contexts.ts`, which both detector paths use, so they can't answer "is this quoted" differently. A rule that names a context with no implementation is refused at load time, rather than loaded and left to silently never downgrade.

No rule names `in_code` or `archived`. The fence policy sets `in_code` for a match in a fenced block, a code span or an indented block, on both detector paths, and the scan sets `archived` from the path of the file. A finding lists its contexts in `contexts`, in the order the scanner applied them, because a match in code can also be quoted.
