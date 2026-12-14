# A gate blocks regressions, a benchmark measures precision and recall, and both read one set of labels

A gate run compares the scanner with two references, and they fail it differently:

- **A difference from the recorded result** (the previous accepted run) always fails the gate. It may be a regression or an improvement: a regression is fixed, and an intended change is re-recorded with `update`.
- **A broken label** always fails the gate, even when the recorded result matches: a true positive gone or changed (a known gap: below its floor, or fixed with its floor still set), a downgrade lost, a count over its cap.
- **A mismatch with the labels**, such as a false positive still reported or a finding no label covers, never fails the gate by itself, however severe. It is the scanner's known distance from ground truth, printed with the score. If it gets worse, for example a false positive raised to `high`, the run fails on it as a difference. A repo gated on its labels alone has no recorded result, so there only a broken label fails.

A **benchmark** measures the scanner against labels, its precision and its recall, and never blocks a change. The surfaces gate's labels are the one place a label is set: a false-positive benchmark run carries them into its own labels, and its `check` fails where the two disagree.

## Considered options

- **Gate on the recorded result alone, with labels in a file of their own.** ECC's hand labels were kept this way. The recorded result became the ground truth by default, the labels went unread, and one `update` could record a regression as the new normal.
- **Fail the gate on every mismatch.** It would block every change until the scanner is perfect on the repo, and the only way through would be to record a known false positive in `expected/`, which ADR 0016 forbids.
- **Keep the labels in the benchmark.** A benchmark run is started by hand, so a broken label would surface long after the change that broke it.

## Consequences

Labelling a gate repo only adds checks. A repo moves from unlabelled, to partly labelled, to fully labelled without the gate failing on anything it passed before; only the score gets more accurate.
