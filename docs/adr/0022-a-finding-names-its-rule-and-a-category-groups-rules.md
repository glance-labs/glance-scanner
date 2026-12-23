# A finding names its rule, and a category groups rules

A rule is one named detection. It reports into one category and may combine any
number of patterns, guards and contexts. The `surfaces` report used to name only
the category. Its SARIF rule id was `surfaces/<category>`, so the seven
`prompt_injection` rules showed as one alert type, and a finding could not say
which rule fired. At the same time `hooks_disabled` and each `autorun_*` rule
was a category of its own, so one risk was spread over several categories.

The steps in glance-labs/glance-scanner#226 implement this. Until the last of
them ships, in a major release, the scanner still reports and hashes the
category.

## Decisions

- **The rule is identity.** Every `surfaces` finding names its rule. The SARIF
  rule id is `surfaces/<rule>`, for example `surfaces/hooks_disabled`. The
  fingerprint (ADR 0005) and baseline entries (ADR 0010) use the rule where
  they used the category.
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
- **Migration changes an id only when a category is split or renamed.** A category that becomes one rule keeps its
  name as that rule's id, and a detector rule in that place is renamed to
  match. Its SARIF rule id and finding ids are unchanged, so its alerts and
  baseline entries still match. A category split into several rules retires its
  SARIF rule id with no single replacement: the retired-id list records it
  without one, and each successor lists it in `deprecatedIds`. Two categories
  become one rule under a new name, to fit the naming decision below:
  `unpinned_remote_exec` becomes `unpinned_remote_execution`, and
  `command_injection_risk` becomes `command_injection`. Each retires its SARIF
  rule id with the new id as its replacement.
- **Ids are spelled out.** A rule id and a category id use whole words in
  snake_case. A short form is used only for an acronym, such as `mcp`, `url`,
  `html` or `ci`, and for the scanned thing's own name: `config`, never
  `configuration`, and `autorun`. A risk or an action is spelled out, so
  `execution` and `exfiltration`, never `exec` or `exfil`. A rule id does not
  repeat its category's name, unless it is the category's only rule. An id is
  singular unless the plural reads better, as in `hooks_disabled`.
- **Identity changes in one release.** Every step before it only adds. No SARIF
  rule id, finding id, JSON `category` value or baseline changes until the
  major release that moves identity to the rule.
- **A YAML rule is one file.** A rule is split only when it covers two separate
  concerns, never to fit the format.
- **External taxonomies are metadata on a rule, never categories.** A rule maps
  to OWASP LLM, OWASP Agentic, MITRE ATLAS and CWE entries, and SARIF carries
  them as tags.
- **`fenced_directive` stays a rule, for now.** A `prompt_injection`,
  `hidden_instruction`, `exfiltration_instruction` or
  `credential_harvest_instruction` finding quoted in a code fence is reported,
  under `balanced`, as the rule `fenced_directive`, not as the rule that
  matched, so its ids don't change. glance-labs/glance-scanner#226 decides
  whether it becomes a context on the rule that matched instead.
- **`ai_analyze` is unchanged.** Its findings have no rules, so its category is
  its rule, and its rule id stays `ai_analyze/<category>`.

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
- **Carry the publisher in a rule id that is not first-party**, as in
  `surfaces/<publisher>/<rule>`. Two publishers could then ship the same rule
  name. Only first-party detectors load today, so it would add a second id
  shape that nothing uses. Refusing keeps one shape, and a qualified id can
  still be added later without changing any id already issued.
- **Report only rules, with no categories.** Checkov and Gitleaks do. A user
  then loses the risk-level view, and the richer scanners all keep one.
- **Carry the category in a SARIF taxonomy only.** The spec prefers it, but
  GitHub documents filtering on tags and says nothing about taxonomies, so the
  category is a tag.
- **Use an external taxonomy as the categories.** No scanner surveyed does, and
  each list is too coarse for it, at about 10 entries.
- **Keep `unpinned_remote_exec` and allow `exec` as a short form.** New ids
  would then use `exec` too, as in `untrusted_code_exec`. CWE and MITRE ATT&CK
  spell these words out, and one more renamed id costs little in a release that
  already changes ids.
- **Keep the old finding ids of a split category.** Its findings would have to
  hash a category they no longer belong to, in every later release. Splitting
  changes the ids once.

## Consequences

- A category that is split or renamed gives its findings new ids, once. Their
  GitHub alerts close and lose their dismissals (ADR 0013), and their baseline
  entries go stale, so the scan exits 2 until they are written again
  (ADR 0010). That is a major release.
- A regrouped finding's JSON `category` changes value, for example from
  `hooks_disabled` to `unsafe_agent_config`. `category` is no longer a
  contract, so a consumer that maps findings keys on `rule` instead.
- Every built-in rule needs an id. Detector rules already have one.
- A new first-party rule can take an id that another publisher's detector
  already uses. That detector stops loading on upgrade until its rule is
  renamed, and the refusal says a first-party rule holds the id.
- `--list-categories` no longer lists what a finding is keyed on. `--list-rules`
  does.
