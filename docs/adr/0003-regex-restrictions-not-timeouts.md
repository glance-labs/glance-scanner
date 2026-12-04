# Rule regexes are restricted at load time; the timeout is only a backstop

A catastrophic regex match happens inside one synchronous `RegExp.exec`. Nothing in a single-threaded process can interrupt it once it has started, so a time budget checked between matches can't save a file from a pattern that hangs on its first match. The defence is therefore at load time, before a pattern ever runs. The loader refuses:

- open-ended quantifiers
- backreferences
- nested unbounded quantifiers
- variable-width lookbehind
- patterns over 500 characters
- quantifier bounds over 200

The per-rule, per-file budget of 50 ms is kept only as a backstop. With these restrictions, a bad rule's worst case is a false positive, not a hang. The full limits table is in `docs/DETECTORS.md`.
