# The rule is a finding's identity, and a category is a group of rules

A rule is one named detection. It belongs to one category and may combine any
number of patterns, filters and contexts. A category is a risk, and the group of
rules that detect it.

Users filter GitHub alerts, write baseline entries and read documentation one
detection at a time, so a finding must carry the rule that produced it. A reader
also wants the risk, and the grouping by risk must be free to change. So the
rule is a finding's identity, and the category is a property of the rule.

These decisions apply to the `surfaces` report. The last one covers
`ai_analyze`.

## Decisions

- **The rule is a finding's identity.** Every `surfaces` finding carries the id
  of the rule that produced it. A rule has one id, such as `hooks_disabled`, and
  it is the same in the JSON report, in SARIF, in the human report and in the
  code. SARIF `ruleId` puts the report before it: `surfaces/hooks_disabled`. The
  fingerprint (ADR 0005) and baseline entries (ADR 0010) use the rule id.
- **A category is a group of rules with one risk, and is not part of identity.**
  A finding's JSON `category` holds its rule's category. In SARIF the category
  is on the rule, as a tag and as `properties.glance/category`. Moving a rule to
  another category changes no rule id and no finding id. A category may hold
  rules of several surface kinds.
- **Rule ids are flat and global.** No two rules share an id. A rule id has no
  part for its category or for the publisher of its detector. A rule never takes
  a retired id.
- **The loader refuses a rule id that is taken.** A detector does not load when
  one of its rules has the id of a rule in another detector, or of a first-party
  rule when the detector is not first-party. The loader reports both rules. The
  loader takes only first-party detectors. If it ever takes others, it loads
  first-party rules first, so another publisher's detector can never take or
  replace one. A first-party detector may ship a rule under the id of a built-in
  rule. It is then that same rule, not a second one. A rule id holds only
  lower-case letters, digits and `_`, which leaves a separator free if a
  publisher ever has to be part of the id.
- **Ids are spelled out.** A rule id and a category id use whole words in
  snake_case. Only two kinds of word take a short form: an acronym, such as
  `mcp`, `url`, `html` or `ci`, and two words the scanned tools use themselves,
  `config` (never `configuration`) and `autorun`. A risk or an action is spelled
  out, so `execution` and `exfiltration`, never `exec` or `exfil`. A rule id
  does not repeat its category's name, unless it is the category's only rule. An
  id is singular unless the plural reads better, as in `hooks_disabled`.
- **A rule is written in YAML or in TypeScript, and a YAML rule is one file.**
  Split a rule only when it covers two separate concerns, never to fit the
  format.
- **External taxonomies are metadata on a rule, never categories.** A rule maps
  to OWASP LLM, OWASP Agentic, MITRE ATLAS and CWE entries, and SARIF carries
  them as tags.
- **In `ai_analyze`, a category is its own rule.** That report has no rules
  below its categories, so SARIF `ruleId` is `ai_analyze/<category>`.

## Considered options

- **Report only the category.** No scanner surveyed does this: CodeQL, Semgrep,
  Trivy, Checkov, Gitleaks, Bandit, ESLint, KICS and Snyk Code all report the
  specific rule. With one alert type per category, a user cannot filter alerts
  or read documentation per rule.
- **Put the category in the rule id**, as in
  `surfaces/prompt_injection/bypass_safety_controls`. It is valid SARIF and
  close to CodeQL's ids. But moving a rule to another category would then change
  its id, and the SARIF spec reads extra `/` parts as narrowing one rule, not as
  a group of rules.
- **Put the publisher in a rule id that is not first-party**, as in
  `surfaces/<publisher>/<rule>`. Two publishers could then ship the same rule
  name. The loader takes only first-party detectors, so this would add a second
  id shape that nothing uses. Refusing keeps one shape, and a qualified id can
  be added later without changing any id already issued.
- **Report only rules, with no categories.** Checkov and Gitleaks do. A user
  then cannot see findings by risk.
- **Carry the category in a SARIF taxonomy only.** The spec prefers it, but
  GitHub documents filtering on tags and says nothing about taxonomies, so the
  category is a tag.
- **Use an external taxonomy as the categories.** No scanner surveyed does, and
  the OWASP lists are too coarse for it, at about 10 entries each.
- **Allow clipped words such as `exec` in an id.** CWE and MITRE ATT&CK spell
  these words out. In an id, `exec` only shortens the risk, execution, while
  `config` is the scanned tools' own name for their files.
- **Keep a finding's id when its rule is renamed or split.** The fingerprint
  would then hash a name that its rule does not have, in every later release.

## Consequences

- Renaming or splitting a rule that already produces findings gives those
  findings new ids. Their GitHub alerts close and lose their dismissals (ADR
  0013), and their baseline entries go stale, so the scan exits 2 until the user
  writes them again (ADR 0010). Such a rename or split ships only in a major
  release.
- JSON `category` of a `surfaces` finding is not part of the public contract.
  Its value changes when a rule moves to another category, so a consumer that
  maps findings should key on `rule`.
- If the loader ever takes other publishers' detectors, a new first-party rule
  can take an id that one of them already uses. That detector stops loading on
  upgrade until its publisher renames the rule, and the loader reports that a
  first-party rule holds the id.
