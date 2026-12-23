# A finding names its rule, and a category groups rules

A rule is one named detection: it reports into one category and may combine any
number of patterns, guards and contexts. The scan used to report only the
category. The SARIF rule id was `surfaces/<category>`, so the seven
`prompt_injection` rules showed as one alert type, and a finding could not say
which rule fired. At the same time `hooks_disabled` and each `autorun_*` check
was a category of its own, so one risk was spread over several categories.

## Decisions

- **The rule is identity.** Every finding names its rule. The SARIF rule id is
  `<report>/<rule>`, for example `surfaces/hooks_disabled`. The fingerprint
  inputs (ADR 0005, ADR 0013) and baseline entries (ADR 0010) use the rule
  where they used the category.
- **A category groups rules by risk and is not identity.** A finding carries its
  category in JSON `category`, and in SARIF as a rule tag and
  `properties.glance/category`. Moving a rule to another category changes no
  rule id and no finding id. A category may hold rules of several surface kinds.
- **Rule ids are flat and global.** A rule id does not contain its category, and
  no two rules share an id. A retired rule or category id is never reused.
- **Migration keeps what it can.** A category that becomes one rule keeps its
  name as the rule id, so its SARIF rule id and its finding ids are unchanged.
  A category split into several rules retires its id, and each successor lists
  it in `deprecatedIds`. A baseline entry that names a former category still
  matches the rule that replaced it.

## Considered options

- **Report only the category, as before.** No scanner surveyed does this:
  CodeQL, Semgrep, Trivy, Checkov, Gitleaks, Bandit, ESLint, KICS and Snyk Code
  all report the specific rule. One alert type per category cannot be
  suppressed or documented per rule.
- **Nest the category in the rule id**, as in
  `surfaces/prompt_injection/bypass_safety_controls`. It is valid SARIF and
  close to CodeQL's ids, but regrouping a rule would then be an identity change,
  and the spec reads extra `/` parts as narrowing one rule, not as a group of
  rules.
- **Report only rules, with no categories.** Checkov and Gitleaks do. A user
  then loses the risk-level view for filtering and for `--list-rules`, and the
  richer scanners all keep one.
- **Carry the category in a SARIF taxonomy only.** The spec prefers it, but
  GitHub documents filtering on tags and says nothing about taxonomies, so the
  category is a tag as well.

## Consequences

- A category split into several rules closes its open GitHub alerts once and
  loses their dismissals (ADR 0013). That is a major release, done once.
- Every built-in rule needs an id. Detector rules already have one.
- `--list-categories` no longer lists what a finding is keyed on: `--list-rules`
  does.
