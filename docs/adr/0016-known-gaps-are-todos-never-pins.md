# Known gaps are todos, never pins

For a scanner, benchmarking and testing are paramount, and recall and the false-positive rate are the most important metrics. A test that pins a known false positive or miss as expected creates a blind spot: it hides regressions and blocks improvement on exactly those metrics.

A **known gap** is a case where the scanner is wrong today and the correct result is agreed. It is held as:

- **A `todo` that asserts the correct result**, never a pin of the wrong one. For a false positive it asserts no finding; for a miss, that the finding fires. A `todo` can sit in any test; today's examples include `tests/known-gaps.test.js`, `expect: 'todo'` cases in `tests/validate.test.js`, and `todo` entries in `tests/fixtures/known-fp/entries.json`. A passing `todo` fails the run (`tools/todo-guard.js`).
- **A false-positive label in the fp-benchmark**, instead of a `todo`. A miss may not be recorded this way: `check` fails when a human-labelled true positive in `tests/fixtures/exfil-report/labels.jsonl` is no longer found, because that is a real regression on the corpus. When a labelled false positive stops firing, `check` stays green, and the fix drops the label by hand.
- **A true-positive gate label with a `floor`**, for a real finding a gate repo reports too low. The label holds the right severity and `floor` the one reported today, as a lower bound. The gate prints the gap, breaks below the floor, and breaks once the gap closes, until the fix drops `floor` (docs/gates/README.md#labels).
- **A severity floor test beside the `todo`**, when the case fires today at too low a severity. A `todo` that asserts critical cannot tell high from silent, and a failing `todo` never fails the suite. The severity floor is a lower bound, never an equality. An existing test that already requires that severity is the severity floor; no duplicate is added.

No test asserts that a miss stays silent. An out-of-scope shape may be filed as a known-gap `todo`; a sensitive miss is kept out of this repo (ADR 0017). If support for the shape comes later, that change adds the positive test.

A detector fix changes the detector, and in tests it only drops `.todo` or the label from the cases it fixes.

## Consequences

A gap that fires at too low a severity costs two tests until it is fixed. A false positive moved to the benchmark is counted against the benchmark's gate instead of the unit tests.
