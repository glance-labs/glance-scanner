# A detector is a unit of distribution, not of detection

ADR 0022 makes the rule a finding's identity and the category a regroupable set
of rules. A detector packages rules. So a detector groups rules by who
publishes them and how they ship, and says nothing about a finding.

## Decisions

- **A detector is the unit of publishing.** One publisher, one version, one
  license, one distribution channel and one trust tier. The loader accepts or
  refuses a detector as a whole (ADR 0022).
- **A detector implements one category.** Each of its rules declares that
  category. A publisher with rules in two categories ships two detectors.
- **A category may span detectors.** Its rules may come from the built-in
  rules and from any number of detectors, first-party or third-party. A
  third-party detector may add rules to a first-party category such as
  `prompt_injection`, but never take a first-party rule id (ADR 0022).
- **A finding never names its detector.** A detector is not part of a rule id
  (ADR 0022), a finding id or any report field.
- **What describes a detection lives on the rule.** Severity, reason, remedy,
  documentation and external taxonomy entries are on the rule, and a finding
  takes them from its rule alone.
- **The manifest describes the package and bounds its rules.** It holds the
  publisher (`author`), version, license, distribution, capabilities and
  engine. Its declared categories, surface kinds and highest severity are
  limits: the loader refuses a rule that reaches past them. Its `taxonomy`,
  `reasons` and `display` fields describe the package, and no finding carries
  them.

## Considered options

- **A detector may implement several categories.** A publisher could then ship
  related rules of several risks together. It makes "detector" and "category"
  easy to confuse, and the cost of one detector per category is small. This
  may be revisited.
- **One detector per rule.** Every rule would repeat its publisher, license,
  capabilities and engine, and a publisher could not version related rules
  together.
- **Rules inherit taxonomy and remedy from the manifest.** A rule's metadata
  would then change when it moves to another package.

## Consequences

- Moving a rule to another category also moves it to a detector of that
  category.
- `glance/prompt-injection` implements `prompt_injection`, and also declares
  `fenced_directive` because its fence policy reports that category. It is the
  one exception until glance-labs/glance-scanner#236 decides whether
  `fenced_directive` stays a category.
- The manifest schema and the loader still accept a detector that declares
  several categories. A check that refuses a second one follows.
- The rule engine runs one detector per category today. That changes before a
  category's rules ship in two detectors.
