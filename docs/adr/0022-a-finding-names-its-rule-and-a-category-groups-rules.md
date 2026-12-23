# A finding names its rule, and a category groups rules

A rule is one named detection. It reports into one category and may combine any
number of patterns, guards and contexts. A category is the risk that a group of
rules reports.

A user suppresses, baselines and documents one detection at a time, so a finding
has to say which rule fired. A reader also wants the risk the finding belongs
to, and that grouping has to be free to change. So the rule is a finding's
identity, and the category is a label on it.

## Decisions

- **The rule is identity.** Every `surfaces` finding names its rule. The SARIF
  rule id is `surfaces/<rule>`, for example `surfaces/hooks_disabled`. The
  fingerprint (ADR 0005) and baseline entries (ADR 0010) use the rule.
- **A category groups rules by risk and is not identity.** A finding carries its
  category in JSON `category`, and in SARIF as a rule tag and
  `properties.glance/category`. Moving a rule to another category changes no
  rule id and no finding id. A category may hold rules of several surface kinds.
- **Rule ids are flat and global.** A rule id contains neither its category nor
  the publisher of the detector that ships it, and no two rules share one. A
  retired SARIF rule id is never reused as a rule id.
- **A rule id that is taken is refused.** A detector does not load when one of
  its rules has the id of a rule in another detector, or of a first-party rule
  when the detector is not first-party. The refusal names both. First-party
  rules load first, so another publisher's detector can never take or replace
  one. A rule id holds only lower-case letters, digits and `_`, which leaves a
  separator free if a publisher ever has to be part of the id.
- **Ids are spelled out.** A rule id and a category id use whole words in
  snake_case. A short form is used only for an acronym, such as `mcp`, `url`,
  `html` or `ci`, and for the scanned thing's own name: `config`, never
  `configuration`, and `autorun`. A risk or an action is spelled out, so
  `execution` and `exfiltration`, never `exec` or `exfil`. A rule id does not
  repeat its category's name, unless it is the category's only rule. An id is
  singular unless the plural reads better, as in `hooks_disabled`.
- **A YAML rule is one file.** A rule is split only when it covers two separate
  concerns, never to fit the format.
- **External taxonomies are metadata on a rule, never categories.** A rule maps
  to OWASP LLM, OWASP Agentic, MITRE ATLAS and CWE entries, and SARIF carries
  them as tags.
- **`fenced_directive` is a rule, for now.** Under `balanced`, a match quoted in
  a code fence is reported as the rule `fenced_directive`, not as the rule that
  matched. This holds for every rule in `prompt_injection`,
  `concealed_instruction` and `data_exfiltration` except `obfuscated_text`.
  glance-labs/glance-scanner#226 decides whether it becomes a context on the
  rule that matched instead.
- **An `ai_analyze` category is its own rule.** An `ai_analyze` finding has no
  rule of its own, so its rule id is `ai_analyze/<category>`.

## Considered options

- **Report only the category.** No scanner surveyed does this: CodeQL, Semgrep,
  Trivy, Checkov, Gitleaks, Bandit, ESLint, KICS and Snyk Code all report the
  specific rule. One alert type per category cannot be suppressed or documented
  per rule.
- **Nest the category in the rule id**, as in
  `surfaces/prompt_injection/bypass_safety_controls`. It is valid SARIF and
  close to CodeQL's ids, but regrouping a rule would then be an identity change,
  and the spec reads extra `/` parts as narrowing one rule, not as a group of
  rules.
- **Carry the publisher in a rule id that is not first-party**, as in
  `surfaces/<publisher>/<rule>`. Two publishers could then ship the same rule
  name. Only first-party detectors load, so it would add a second id shape that
  nothing uses. Refusing keeps one shape, and a qualified id can be added later
  without changing any id already issued.
- **Report only rules, with no categories.** Checkov and Gitleaks do. A user
  then loses the risk-level view, and the richer scanners all keep one.
- **Carry the category in a SARIF taxonomy only.** The spec prefers it, but
  GitHub documents filtering on tags and says nothing about taxonomies, so the
  category is a tag.
- **Use an external taxonomy as the categories.** No scanner surveyed does, and
  each list is too coarse for it, at about 10 entries.
- **Allow clipped words such as `exec` in an id.** CWE and MITRE ATT&CK spell
  these words out, and `exec` names no scanned thing the way `config` does.
- **Keep a finding's id when its rule is renamed or split.** The finding would
  then hash a name that is not its rule's, in every later release.

## Consequences

- Renaming or splitting a rule gives its findings new ids. Their GitHub alerts
  close and lose their dismissals (ADR 0013), and their baseline entries go
  stale, so the scan exits 2 until they are written again (ADR 0010). So a
  rename or a split ships only in a major release.
- JSON `category` is not a contract. Its value changes when a rule is
  regrouped, so a consumer that maps findings keys on `rule`.
- Every built-in rule has an id, as every detector rule does.
- A new first-party rule can take an id that another publisher's detector
  already uses. That detector stops loading on upgrade until its rule is
  renamed, and the refusal says a first-party rule holds the id.
- `--list-rules` prints what a finding is keyed on, by category.
