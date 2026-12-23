# A detector is a unit of distribution, not of detection

ADR 0022 makes the rule a finding's identity and the category a regroupable set
of rules. A detector packages rules. If it also grouped them by risk, it would
be a second category that cannot move. So a detector groups rules by who
publishes them and how they ship, and says nothing about a finding.

## Decisions

- **A detector is the unit of publishing.** One publisher, one version, one
  license, one distribution channel and one trust tier. The loader accepts or
  refuses a detector as a whole (ADR 0022).
- **A detector is not a category.** It may hold rules of several categories,
  and one category's rules may ship in several detectors.
  `glance/prompt-injection` already emits `prompt_injection` and
  `fenced_directive`. Moving a rule to another category does not move it to
  another detector.
- **A finding never names its detector.** A detector is not part of a rule id
  (ADR 0022), a finding id or any report field.
- **What describes a detection lives on the rule.** Severity, reason, remedy,
  documentation and external taxonomy entries are on the rule, and a finding
  takes them from its rule alone.
- **The manifest describes the package and bounds its rules.** It holds the
  publisher, version, license, distribution, capabilities and engine. Its
  categories, surface kinds and highest severity are limits: the loader refuses
  a rule that reaches past them. Its display text describes the package, and no
  finding carries it.

## Considered options

- **One detector per category.** Regrouping a rule would then move its file to
  another package and release two detectors, and `fenced_directive` would need
  a package of its own to keep the rule that reports it.
- **One detector per rule.** Every rule would repeat its publisher, license,
  capabilities and engine, and a publisher could not version related rules
  together.
- **Rules inherit taxonomy and remedy from the manifest.** A rule's metadata
  would then change when it moves to another package.

## Consequences

- The rule engine picks a detector by the first category its manifest lists.
  That holds while each category's rules ship in one detector, and changes
  before a category's rules span two.
- The manifest's `taxonomy`, `reasons` and `display` fields describe the
  package only. A rule that needs them in its findings declares them itself.
