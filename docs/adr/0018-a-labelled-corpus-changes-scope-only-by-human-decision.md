# A labelled corpus changes scope only by human decision

A **labelled corpus** is a fixed set of cases a person chose and labelled to measure the scanner. Its value is that it stays the same set: a result is comparable across runs only while the cases are. Today's examples:
- Set G (`tests/fixtures/set-g/` and `tests/set-g.test.js`);
- the surfaces and analyze gate corpora (the pinned repos under `tests/surfaces-gate/` and `tests/analyze-gate/`), and the labels in their `labels/`;
- the exfiltration report labels (`tests/fixtures/exfil-report/labels.jsonl`);
- the known false positives (`tests/fixtures/known-fp/entries.json`).

**What a change may do without a human decision:**
- **Expected results:** a fix or a ruling may update them for the corpus's existing cases. It drops a `todo`, changes an expected severity, or re-records a gate's recorded result when its findings moved.
- **The corpus's own assertions on its cases:** a change may not add any. A new test, assertion, helper or variant belongs in an ordinary test file, even when it uses the corpus's fixtures.

**What needs a specific human decision, recorded in the pull request:**
- **Scope:** adding, removing or editing a case, a fixture, a pinned repo or a label.

## Rejected

Letting a fix extend the corpus with its own tests. It's convenient, because the fixtures are already there. But the set then drifts with each fix, and its numbers stop measuring what the person who built it chose to measure.

## Consequences

A fix that needs more than a changed expected result adds its test elsewhere. A test file that reads a corpus's fixtures is not part of the corpus.
