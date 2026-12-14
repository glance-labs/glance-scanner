# A gate blocks regressions, a benchmark measures false positives and recall, and both read one set of labels

A gate run compares the scanner with two references, and they fail it differently:

- **A difference from the recorded result** (the previous accepted run) always fails the gate. It may be a regression or an improvement; either way a person looks at it and re-records with `update`.
- **A mismatch with the labels** fails the gate only when it got worse, which is a **broken label**: a true positive gone or changed, a downgrade lost, a count over its cap. A mismatch that was already there, such as a false positive still reported or a finding no label covers, can be severe, but the gate only prints it with the score. It is the scanner's known distance from ground truth, and it fails nothing until it worsens.

A **benchmark** measures the scanner against labels, its false-positive rate and its recall, and never blocks a change. Labels live once, next to the gate (`tests/<gate>-gate/labels/`), and the false-positive benchmark copies them and fails `check` when its own labels disagree.

So labelling a gate repo only adds checks. A repo moves from unlabelled, to partly labelled, to fully labelled without the gate failing on anything it passed before; only the score gets more accurate.

## Considered Options

- **Gate on the recorded result alone, with labels in a separate file.** We did this for ECC (`tests/external/ecc.expected.json`). The recorded result became the ground truth by default, the labels went unread, and one `update` could record a regression as the new normal.
- **Fail the gate on every mismatch.** It would block every change until the scanner is perfect on the repo, and the only way through would be to pin a known false positive as expected, which ADR 0016 forbids.
- **Keep the labels in the benchmark.** A benchmark run is started by hand, so a broken label would surface long after the change that broke it.
