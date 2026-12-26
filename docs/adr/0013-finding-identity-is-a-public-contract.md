# Finding identity is a public contract

GitHub code scanning matches an alert on the rule id, the file path, and `partialFingerprints.primaryLocationLineHash`. A change to any of those closes the old alert and loses its dismissal. `--json` baselines (ADR 0010) key on `rule` and `id`. This applies to the SARIF output and to `--json`.

## Decisions

- **Public contract.** A rule has one id in every output, and SARIF `ruleId` puts its report before it: `<report>/<rule>`, for example `surfaces/autorun_agent_rule`; a `surfaces` category is not part of identity (ADR 0022). The driver name `glance-scanner`, the default `--sarif-category` values, the JSON `rule` (for an `ai_analyze` finding, the JSON `category`), and the fingerprint inputs below are a public contract. Names, descriptions, message text, severity, and scores may change in any release.
- **Severity is not identity.** The rule's `security-severity` and default level are the highest severity among its results in that run, and a rule with only info results has no `security-severity`. Each result carries its own severity as `level` and as `glance/severity`. The score can change from one run to the next while the rule id stays the same, so an alert keeps its identity and is relabeled on the next upload.
- **No in-place renames.** A retired id is never reused. When a rename or split is unavoidable, each new descriptor lists the old id in `deprecatedIds`, and the CHANGELOG maps the old id to its successors. The retired-id list records the replacement, the ids of a split, or none when an id is removed.
- **Fingerprint inputs.** The inputs are the rule id, the path relative to the repo root (or to `~` for a file under the home directory), and the finding's content. Message text, severity, tool version, and the absolute home or checkout prefix are never inputs.
  - When a result points at a line in a repo file, `upload-sarif` fills `primaryLocationLineHash` from that line's text.
  - Otherwise we set it to `sha256(rule id, path, key)`. The key is the line for an `ai_analyze` finding that has one, and otherwise a content key: the finding's id.
  - The `glanceFindingId` fingerprint is the JSON `id` with its file part relative to the repo root (or `~`), so a SARIF result can be matched to a `--json` report. The key is `glanceFindingId/v2` for `scan` and `glanceFindingId/v1` for `ai_analyze`. GitHub ignores it.
- **Identity changes are major.** A CHANGELOG section titled "Finding identity" names each affected id. That includes a removed, renamed, or split rule id, and a change to the default SARIF category, the driver name, or the fingerprint inputs. Changing the JSON `id` inputs after a release bumps the `glanceFindingId` version. Adding a rule id is a minor change. A text or severity change is not an identity change.
- **Test gate.** A snapshot pins the rule-id list. Every id that ever appeared is still emitted or listed as retired, and every retired id is named in the CHANGELOG. Fingerprint tests assert that a different message, severity, tool version, or path prefix leaves the `ruleId` and every fingerprint unchanged.

## SARIF output

`--sarif` builds one SARIF 2.1.0 report from the finished scan (`src/sarif/`, pure, so the same scan gives the same bytes).

- **No evidence channel.** It never reads `evidence`, a tool's `message`, `details` blobs or AI prose. A message is our rule text plus facts passed through `renderField`, so `--evidence` is refused with `--sarif` (ADR 0006).
- **One result per location.** `also_in` copies are separate results with the same `glanceFindingId` fingerprint, because GitHub annotates only a result's first location.
- **Fail closed.** A scan that throws writes nothing, and the documented workflow uploads only after exit 0 or 1: an upload of an empty or partial report closes alerts. `executionSuccessful: false` marks an incomplete scan, but GitHub does not act on it.
- **Outside the source root, an absolute `file://` URI** with `glance/outsideSrcRoot`, rather than dropping the finding. A symlinked home, `--dir` or `--repo` clone is resolved first, so it is not "outside" its own root.
- **A run holds at most 25,000 results**, GitHub's limit. The rest are dropped with a warning and the run is marked unsuccessful, so `scan` and `ai-analyze-check` exit 2 (ADR 0007); `--allow-incomplete` lifts that for `scan` only.

## Consequences

- GitHub does not read `deprecatedIds`, so a rename closes existing alerts and loses their dismissals.
- SARIF gives a rule one score, so when a rule's results mix severities in one run, every result shows at the highest of them. Splitting rule ids by severity would change alert identity.
- A moved file or an edit to the matched line starts a new GitHub alert.
