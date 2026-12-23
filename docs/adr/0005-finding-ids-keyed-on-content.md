# Finding ids are keyed on file content, not location

A surfaces finding's id is a fingerprint over its rule (ADR 0022), line, and normalised evidence, plus `'content:' + sha256(file)` in place of the file's path (`fingerprint()` in `src/surfaces/index.ts`). A file's identity is its bytes.

- **One copy, one finding.** The same skill copied into twenty-two profile directories, or the same repo cloned to two paths, is one finding carrying both addresses, not many.
- **Ids stay stable.** An id that moved with the directory couldn't be baselined or suppressed.
- **Edits don't re-alert.** Evidence is normalised with the same canonicalisation the detectors use, so a whitespace edit, a case change, or the same directive hidden a different way doesn't mint a new id.

## Consequences

Changing this keying invalidates every existing baseline, which is why it shipped as a minor version and not a patch. The code surface keyed on the raw path until the SARIF output was added. A code finding with a line now keys on its file's bytes too, so the same inventory in two checkouts gives the same ids. The code surface has since been removed: `surfaces` no longer scans source code.
