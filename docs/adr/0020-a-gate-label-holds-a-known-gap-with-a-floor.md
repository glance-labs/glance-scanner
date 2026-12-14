# A gate label holds a known gap with a floor

ADR 0016 holds a known gap as a `todo`, a false-positive label in the fp-benchmark, or a severity floor test. A surfaces gate repo needs one more form: a real finding the scanner reports too low. Labelled at the reported severity, the label would pin a wrong result. Labelled at the right one, it would break the gate the moment it lands.

So a `true-positive` gate label holds the right severity, and `floor` the severity reported today, as a lower bound. While the scanner reports from `floor` up to the right severity, the gate prints a `known gap` line and does not fail. Below `floor`, the label breaks. Once the scanner reaches the right severity, the label breaks until the fix drops `floor`, as a passing `todo` fails the run. The fix's pull request already re-records `expected/`, so it drops `floor` in the same change.

## Considered options

- **Keep the reported severity and add the right one beside it (`should_be`).** The label's severity is then the wrong result, which ADR 0016 forbids.
- **Let a closed gap hold silently.** `floor` would stay forever, and on a repo gated on labels alone a drop back to it would print only a mismatch.
