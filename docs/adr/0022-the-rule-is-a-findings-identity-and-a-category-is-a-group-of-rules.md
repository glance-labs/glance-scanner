# The rule is a finding's identity, and a category is a group of rules

A rule is one named detection. A category is a risk, and the group of rules that
detect it. Users filter GitHub alerts and read documentation one detection at a
time, and the grouping by risk must be free to change. So the rule is a
finding's identity, and the category is a property of the rule.

These decisions apply to the `surfaces` report. The last one covers
`ai_analyze`.

## Decisions

- **The rule is a finding's identity.** Every `surfaces` finding carries its
  rule's id. A rule has one id, such as `hooks_disabled`, the same in the JSON
  report, in SARIF, in the human report and in the code. SARIF `ruleId` puts the
  report before it: `surfaces/hooks_disabled`. The fingerprint (ADR 0005) and
  baseline entries (ADR 0010) use the rule id.
- **A category is not part of identity.** A rule belongs to one category. A
  finding's JSON `category` holds its rule's category, and SARIF carries the
  category on the rule, as a tag and as `properties.glance/category`. Moving a
  rule to another category changes no rule id and no finding id.
- **Rule ids are flat and global.** No two rules share an id, and an id has no
  part for a category or a publisher. A rule never takes a retired id. A rule id
  holds only lower-case letters, digits and `_`.
- **The loader refuses a rule id that is taken.** A detector does not load when
  one of its rules has the id of a rule in another detector, and the loader
  reports both rules. First-party rules load first, so a third-party detector
  can never take or replace one. A first-party detector may ship a rule under
  the id of a built-in rule. It is then that same rule, not a second one.
- **Ids are spelled out.** A rule id and a category id use whole words in
  snake_case. The only short forms are acronyms, such as `mcp` and `url`, and
  two words the scanned tools use themselves, `config` (never `configuration`)
  and `autorun`. A risk or an action is spelled out: `execution`, never `exec`.
  A rule id does not repeat its category's name, unless it is the category's
  only rule or no shorter name says what the rule finds, as with
  `data_exfiltration_instruction`. An id is singular unless the plural reads
  better, as in `hooks_disabled`.
- **A category names the risk, and a rule names what the scan found.** When a
  file tells the agent to act, the scan finds the order, not the act. A rule id
  that names the act the order asks for ends in `_instruction`:
  `data_exfiltration_instruction`, never `data_send`, which reads as a harmless
  act. A rule id that names the place or method that hides an order ends in
  `_directive`, as in `html_comment_directive`. Any other rule id takes no
  suffix, such as `bypass_safety_controls`, which quotes the order, or
  `jailbreak_mode_entry` and `piped_remote_shell`, which name the technique.
- **A YAML rule is one file.** A rule is written in YAML or in TypeScript. Split
  a rule only when it covers two separate concerns, never to fit the format.
- **External taxonomies are metadata on a rule, never categories.** A rule maps
  to OWASP LLM, OWASP Agentic, MITRE ATLAS and CWE entries, and SARIF carries
  them as tags.
- **In `ai_analyze`, a category is its own rule.** That report has no rules
  below its categories, so SARIF `ruleId` is `ai_analyze/<category>`.

## Considered options

- **Report only the category.** A user then cannot filter GitHub alerts or read
  documentation per rule. CodeQL, Semgrep, Trivy, Checkov, Gitleaks, Bandit,
  ESLint, KICS and Snyk Code all report the rule.
- **Put the category in the rule id.** Moving a rule to another category would
  then change its id.
- **Put the publisher in the id of a third-party rule**, as in
  `<publisher>/<rule>`. Rule ids would then have two shapes. Refusing a taken id
  keeps one shape, and a qualified id can be added later without changing an id
  already issued.
- **Report only rules, with no categories.** A user then cannot see findings by
  risk.
- **Use an external taxonomy as the categories.** The OWASP lists are too
  coarse, at about 10 entries each.
- **Carry the category in a SARIF taxonomy only.** GitHub documents filtering on
  tags and says nothing about taxonomies.
- **Allow clipped words such as `exec`.** CWE and MITRE ATT&CK spell these words
  out.
- **Keep a finding's id when its rule is renamed or split.** The finding's id
  would then come from a rule id that its rule does not have.

## Consequences

- Renaming or splitting a rule that already produces findings gives those
  findings new ids. Their GitHub alerts close and lose their dismissals (ADR
  0013), and their baseline entries go stale, so the scan exits 2 (ADR 0010).
  Such a change ships only in a major release.
- JSON `category` of a `surfaces` finding is not part of the public contract. A
  consumer that maps findings should key on `rule`.
