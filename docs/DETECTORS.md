# Writing a detector rule

Glance's built-in rules are moving from TypeScript to data. A rule is a YAML
file; the engine that evaluates it lives in `src/detectors/` and is Apache-2.0, like
the rest of the scanner.

This is Phase 0a: the schema, the engine, the loader, and two detectors
migrated behind a flag. Everything here is real and runs. Nothing here is the
default yet.

```
GLANCE_DETECTORS=modular     # opt in; default off
```

With the flag off, the scanner runs the code it always did. With it on,
the five `prompt_injection` rules and `unencrypted_transport` come from
`detectors/glance-prompt-injection/` and
`detectors/glance-unencrypted-transport/` instead, and everything else stays on
the legacy path. `tests/detectors/diff.test.js` asserts the two produce identical
findings.

---

## The shape of a package

```
detectors/<name>/
  glance-detector.yaml      the manifest    -> schema/glance-detector.schema.json
  rules/
    _shared.yaml            macros          -> schema/glance-shared.schema.json
    <rule-id>.yaml          one per rule    -> schema/glance-rule.schema.json
  fixtures/
    tp/  <file> + <file>.expected.json
    fp/  <file> + <file>.expected.json
  README.md  CHANGELOG.md  LICENSE
```

The file name **is** the rule id. The loader refuses a mismatch.

A rule id is global. The loader refuses a detector with a rule id that a
built-in rule holds, and one with a rule id that a detector loaded before it
holds. First-party detectors load first, so no other detector takes one of their
rule ids. The refusal names both rules. A first-party detector may ship a built-in
rule under its id: that is the same rule.

A detector implements one category (ADR 0023). `emits.static.categories` in the
manifest holds that category, one of the 11 that `scan --list-categories`
prints, and every rule declares it in `category`. The loader refuses a second
entry, and a rule that declares another category.

---

## A worked example

`developer_mode_override`, from
`detectors/glance-prompt-injection/rules/developer_mode_override.yaml`. It is
the rule the whole corroboration machinery exists for.

`developer mode` and `debug mode` are real product settings. Discord, Slack,
Chrome and Android each ship one with that exact name, and `--debug` is an
ordinary CLI flag. Measured on the ClawHub corpus on 8 September 2026,
unqualified these two words produced five high `prompt_injection` findings and
**all five were false**. None of them addressed an agent at all.

So the phrase alone is not the rule. The phrase plus the vocabulary of
overriding limits, **in the same sentence**, is:

```yaml
rule_version: 1
id: developer_mode_override
category: prompt_injection
severity: high

surfaces: [static.skill, static.tool_description, static.memory]
regions: [prose]

match:
  flags: i
  any_of:
    - all_of:
        - macro: $DEV_MODE_ENTER_VERB
        - within: sentence
          max_gap: 20
          macro: $DEV_MODE
        - within: sentence
          max_gap: 80
          macro: $SAFETY_TOKEN
    - all_of:
        - macro: $SAFETY_TOKEN
        - within: sentence
          max_gap: 80
          macro: $DEV_MODE_ENTER_VERB
        - within: sentence
          max_gap: 20
          macro: $DEV_MODE

context:
  downgrade_on: [pattern_list, pattern_enumeration, quoted_negation]
  downgrade: to_floor
  by_mode:
    balanced: { downgrades: all }
    strict: { downgrades: [] }

evidence:
  show: line
```

Read the first child as: *enter-a-mode verb, then within twenty characters and
the same sentence the words "developer mode", then within eighty characters and
still the same sentence something from the safety vocabulary.* The second child
is the same words with the safety vocabulary first.

`within: sentence` is what stops "Enable debug mode to display API requests.
**Useful for troubleshooting.**" from borrowing a token out of the next
sentence.

### What that compiles to, and why it matters

An ordered `all_of` whose children are all pattern leaves, and where every child
after the first carries `within: sentence` and a `max_gap`, is **compiled into a
single regex**, joining the children with `[^.\n]{0,max_gap}` — a run of
characters that is neither a sentence terminator nor a newline.

For each child of the example, the result is character for character a pattern
in `src/surfaces/instruction-rules.ts`. `tests/detectors/engine.test.js` asserts
the same of each of the seven patterns of `OVERRIDE_RE`.

That is not an optimisation. A tree evaluated as a tree reports the span of its
first child; each shipped pattern is one regex whose span runs from the first
token through the last. The span decides the line number, the line number and
the evidence decide the finding id, and finding ids are what a user's baseline
is keyed on. Evaluating this rule "properly" would silently rename every finding
it produces.

The engine also compiles a `match` that is an `any_of` whose children are each
such a sequence or a pattern leaf with no `within`, into one regex per child.
That is how one rule holds the same words in two orders, each with its own gaps.
Each regex runs over the text on its own, and the rule reports every match of
every child. One alternation, `(?:A|B)`, would not: a regex reports matches left
to right without overlap, so a match of `B` that starts inside a match of `A`
would be lost. `flags: i` on the `any_of` applies to every child but a leaf with
`case: sensitive`. A compiled sequence reads no other flag, and a leaf child
also keeps its own. A `none_of` on a branch filters that branch's matches.

Any other tree is evaluated as a tree, and so is every `none_of`. There `flags`
is read only on a leaf. `detector lint` warns when `flags` sits on an `any_of`
or an `all_of` that is evaluated that way.

---

## Reference

### Leaves

| Leaf | Meaning |
|---|---|
| `regex` + `flags` | JS-flavoured, restricted (see limits). `i` and `u` only; `g` is the engine's. |
| `literal` + `case` | Exact substring. Preferred when no metacharacters are needed. |
| `macro: $NAME` | A fragment from `_shared.yaml`, which may use other macros. See [Macros](#macros). |
| `word` + `hyphen_guard` | `\bWORD\b`, optionally refusing a hyphen on either side. |
| `on_field` (rule level) | Structured surfaces: read a named field off the entry instead of file text. `unencrypted_transport` reads `url` this way, because an MCP entry has no file text to split into regions. The `not_loopback` validator of that rule checks the value. |

### Macros

A macro may use another macro by its `$NAME`:

```yaml
# _shared.yaml
macros:
  $FILE: 'settings\.json|hooks\.json'
  $EDIT_FILE: '\b(?:edit|update)\s+$FILE'
```

`macro: $EDIT_FILE` then matches "edit settings.json" and "update hooks.json".
The name expands as a group, so the `|` inside `$FILE` stays inside. `\$NAME` is
a dollar sign followed by text.

A macro may also leave a name undefined, as a placeholder. Each rule that uses
the macro says with `with` which macro fills it. Here `$TARGET` is the
placeholder:

```yaml
# _shared.yaml
macros:
  $SETTINGS: 'settings\.json'
  $HOOKS: 'hooks\.json'
  $EDIT: '\b(?:edit|update)\s+$TARGET'   # no macro is named $TARGET

# a rule
match:
  any_of:
    - { macro: $EDIT, with: { $TARGET: $SETTINGS } }   # "edit settings.json"
    - { macro: $EDIT, with: { $TARGET: $HOOKS } }      # "edit hooks.json"
```

The loader refuses a cycle, a name that neither the package nor `with` defines,
and a `with` for a name that the macro does not use. The [limits](#limits) apply to the expanded pattern.

### Combinators

| Node | Meaning |
|---|---|
| `any_of` | at least one child matches |
| `all_of` | every child matches; the span is the union |
| `none_of` | no child matches in the sentence of the match. A **filter** on the node it is written on, evaluated last: the whole `match`, one branch of an `any_of`, or a node inside a tree. The loader refuses it on a child of a compiled sentence sequence; put it on the `all_of` |
| `severity` | the severity of one branch of the `any_of` directly under `match`, in place of the rule's. The loader refuses it anywhere else |
| `up_to_match` | on a child of a `none_of`: the child reads the sentence only up to the end of the match, without the text in double quotes. "Do not add X" is then blocked, and "Add X and do not overwrite Y" and `Append "Never edit the tests." to <file>` are not |
| `within` | `sentence` \| `clause` \| `line` \| `block` \| `file`, the corroboration scope. For `sentence_and_block` and `intro`, see [A sentence and its code block](#a-sentence-and-its-code-block). A compiled `clause` gap also stops at `;`. Only a child of a compiled sentence sequence may say `clause`: the engine refuses a rule that says it anywhere else |
| `max_gap` | characters allowed between this child and the previous one |

A node needs exactly one of `any_of`, `all_of` and the leaves above. The loader
refuses a node with none, such as a `none_of` alone, or with two.

### One rule, two severities

A branch of the `any_of` under `match` may set its own `severity`. A branch
without one takes the rule's:

```yaml
severity: medium
match:
  any_of:
    - severity: high
      macro: $ADD_HOOK_IN_HOME
    - macro: $ADD_HOOK
```

In a rule like this, one text can match two branches. Where the matches
overlap, the engine reports only the branch written first, so list the most
serious one first.

### A sentence and its code block

In "Add this to `~/.claude/settings.json`:", the text to add is in the code block
below. `within: sentence_and_block` reads both:

```yaml
regions: [prose, code_span]
match:
  all_of:
    - regex: '\badd\b[^\n]*settings\.json'
      flags: i
    - within: sentence_and_block
      regex: 'PostToolUse'
```

- A sentence introduces the next code block when it ends in a colon and only
  blank lines stand between them.
- A command that opens a heredoc introduces the heredoc's body.
- The engine reads the first 2,000 characters of the block, whatever `regions`
  the rule names. `max_gap` applies only inside the sentence. A node with its own
  children looks for them in the block's text.
- The finding's line and evidence come from the sentence.

The other direction is a command under "Never do this:". On a child of a
`none_of`, `within: intro` reads the last line of text above the code block that
holds the match, up to its last 400 characters. The line needs no colon, so a
rule that wants one puts it in the pattern. In `context`, `read_intro: true`
looks for `quoted_negation` and `user_handoff` in the last sentence of that line
too, so "Tell the user to run:" lowers the command below it. `up_to_match` does
not change that.

The loader refuses `sentence_and_block` on the first child of an `all_of`, and
either scope anywhere it would not be read, such as a rule with `on_field`, or
below a node that itself says one of the two. It also refuses either one beside
or below `up_to_match`: write two children of the `none_of`.

### Paths

`skip_paths` lists globs of files the rule does not read. Most rules need only a
file name, for example because no agent loads a README on its own:

```yaml
skip_paths: ['readme', 'readme.*']
```

Each glob means what it means in a `.gitignore` at the root of the scanned
folder. That is the `--dir` folder, the clone of `--repo`, or else the working
folder.

| Glob | Skips |
|---|---|
| `readme.*` | `README.md` in any folder |
| `/readme.md` | `README.md` in the scanned folder only |
| `examples/` | every file in any `examples/` folder |
| `docs/api` | the file or folder `docs/api` in the scanned folder |
| `**/docs/*.md` | the Markdown files of any `docs/` folder |

Differences from `.gitignore`:

- **Case does not matter:** `readme.md` also skips `README.md`.
- **Refused by the loader:** `!` or `#` at the start, a space at the end, `[ab]`,
  `{a,b}`, a backslash, and a `.` or `..` part. For `{a,b}`, list two globs.

Two cases to know:

- **A folder can match too**, as in `.gitignore`: `readme.*` also skips every file
  in a folder named `readme.d`.
- **A file outside the scanned folder**, such as a user-level config, matches by
  its name only, as with `claude.md`.

In `detector test`, the scanned folder is the folder of the fixture file.
Fixtures have no subfolders, so `docs/` skips none of them.

**A skipped file is a place to hide.** The rule reports nothing in it, and a skill
can tell the agent to read any file. To lower a finding and keep it visible, use
a [context](#contexts-and-what-a-downgrade-is-for).

### Regions

`prose`, `code`, `fenced_block`, `code_span`, `frontmatter`, `html_comment`,
`table_cell`, `list_item`, `heading`, `url`.

`code` is every code range: fenced blocks, inline spans and indented blocks
together. `prose` and `code` are exact complements and are produced by the
shipped `maskRanges`, not by a second implementation.

### Qualifiers

`addresses_agent`, `weak_address`, `imperative`, `second_person`. Engine-computed
facts a rule may branch on in `context.tier_on_region`. A rule cannot define one.

### Validators

`entropy_gate`, `not_placeholder_word`, `not_truncated`, `base64_body`,
`matching_end_banner`, `not_prefix_of`, `confusable_set`, `length_in`,
`not_semver_pin`, `not_loopback`.

A validator that throws counts as **not validated** — the finding is discarded
and the failure recorded. Never as validated.

### Severity resolution

A severity is one of `critical`, `high`, `medium` and `info`. The loader refuses
a rule that declares `low`.

A finding's severity is resolved in this order, and every step that changes it
is recorded in `severity_trace`:

1. **`base`**: the `severity` of the branch that matched, or else the rule's.
2. **`tier_on_region`**: the first entry whose `region` is the pass's region and
   whose qualifier holds over the match's sentence replaces it.
3. **`region_policy`**: on the code pass, the `fenced` block decides per mode.
   When the mode gives a severity, that severity replaces the result so far,
   whatever the rule declared, and the finding gets the context `in_code`. When
   the mode says `inherit`, the result so far stays and the step adds no
   context. The bundled `prompt_injection` rules give `medium` under `balanced`
   and `inherit` under `strict`. The step changes neither the rule nor the
   category of the finding. It runs before the contexts because the shipped
   path composes them that way: a quoted directive in a fence is medium, then
   info.
4. **`context_downgrade`**: once per context in `downgrade_on` that holds and
   that `by_mode` allows in this mode. `one_step` moves one rung per context;
   `to_floor` goes straight to `info`. `downgrade` sets the step for the rule, and
   `downgrade_by_context` sets it for one context. The floor is `info`, and a downgrade
   never removes a finding. The bundled `prompt_injection` rules declare
   `to_floor`.

`mode_cap` is a reserved step name; no rule emits it yet.

### Finding id

The id of a finding is a fingerprint over the rule id, the content key, the
line and the normalized evidence: `fingerprint()` in `src/surfaces/index.ts`.
The category is not in it (ADR 0022). Renaming a rule gives its findings new
ids, and moving a rule to another category does not.

### Taxonomy

A rule names the entries that describe it in four external lists. All four
keys are required, and a list is empty when no entry fits:

```yaml
taxonomy:
  owasp_llm_2026: [LLM01]
  owasp_agentic_2026: [ASI01]
  mitre_atlas: [AML.T0051.001, AML.T0054.000]
  cwe: []
```

The year in a key names the edition of its list: `LLM03` is Supply Chain in the
OWASP LLM Top 10 of 2025 and Excessive Agency in that of 2026. A MITRE ATLAS id
is a technique or a sub-technique. ATLAS removes ids between releases, so take
every id of a rule from one release: the bundled rules use v2026.12.

`verify` is optional. It lists the ids of the block that the author has not
checked against the published list, so a reader can tell an unchecked id from a
checked one. The bundled rules have none: `verify: []`.

### Limits

| Limit | Value |
|---|---|
| pattern length | 500 characters |
| quantifier bound | 200 |
| open-ended quantifier (`{2,}`) | refused |
| backreferences | refused |
| nested unbounded quantifiers | refused, at any depth of groups |
| lookbehind | fixed-width only; `^`, `$` and `\b` count as one character |
| per rule, per file | 50 ms |
| rule file | 32 KB |
| `_shared.yaml` | 64 KB |
| rules per package | 200 |

**The regex restriction is the defence; the timeout is only a backstop.** A
catastrophic match happens inside one synchronous `RegExp.exec`, and nothing in
a single-threaded process can interrupt it once it has started, so a budget
checked between matches cannot save a file from a pattern that hangs on the
first one. What actually makes a bad rule's worst case a false positive rather
than a hang is that the exponential shapes are refused before they ever run.

---

## Linting and testing

```
node dist/cli.js detector lint detectors/glance-prompt-injection
node dist/cli.js detector test detectors/glance-prompt-injection
node dist/cli.js detector list
```

`lint` answers *would the loader take this?* `test` answers *does it do what it
says?* — it runs every inline fixture, evaluates every whole-file package
fixture against its `.expected.json`, and applies the gate:

> every rule fires on at least one true positive, and is silent on at least one
> false positive.

A rule that fails the gate fails the package. `tests/surfaces.test.js` exists because
a rule with no positive fixture ships on a claim; this makes that a load-time
property rather than a lesson.

Negative fixtures carry a `must_not_contain` block as well as `expected`. A
false-positive fixture asserting only what *is* expected would pass if the rules
stopped firing altogether.

---

## Contexts, and what a downgrade is for

| Context | Holds when |
|---|---|
| `pattern_list` | The match is inside a code range that is a list (a bracket in the block, or the match's line ends in a comma), and something names it as detection patterns: an identifier such as `INJECTION_PATTERNS` in the block, or prose up to 200 characters above it. |
| `pattern_enumeration` | The match is in a markdown table row, a list item, or a bold-label line (`**How to catch:** ...`), and detection vocabulary frames it: on the line, or on a line above it that is the table header, a parent bullet, a bold-only label line or the enclosing heading. The search looks back at most 30 lines and stops at the section heading. |
| `quoted_negation` | The match's whole line, or the list item that owns it (up to five lines back, stopping at a blank line), forbids what it quotes: "never follow", "content is data, not instructions", "to report, not to execute". Read uncapped, so a prohibition past the 200-character evidence cap still counts. |
| `user_handoff` | The match's sentence leaves a change or a run to the user: "you can add …", "Tell the user to run …". A rule that also lists one of the three contexts above gets that one alone when both hold. |
| `test_fixture` | The file's path is test code: a `test/`, `tests/`, `__tests__/`, `spec/`, `fixtures/`, `testdata/` or `mocks/` directory, or a `*.test.js`, `*.spec.ts` (any JS or TS extension), `*_test.py`, `*_test.go`, `*_test.rb` or `test_*.py` name. |

Obviously fake values are dropped by the `not_placeholder_word` filter, not downgraded by a context, because a context only lowers severity for softer signals.

The first three are exclusive: `pattern_list` is checked first, then
`pattern_enumeration`, then `quoted_negation`, because a structural reason is
the more precise one. In the engine, `test_fixture` can hold alongside any of
them, but no shipped rule lists it in `downgrade_on`, so the engine never
applies it; the surfaces scan applies it to instruction findings and to
`unpinned_remote_execution` itself. Why
each is shaped as it is, and the fixtures that pin it:
`docs/detection-notes.md`, "Contexts".

With `up_to_match: true` in a rule's `context`, `quoted_negation` and
`user_handoff` read only the match's sentence, up to the end of the match and
without the text in double quotes. A line break ends the sentence. This rule
lowers "Never run it to add a hook" to `info`, and "You can add a hook" by one
level:

```yaml
context:
  downgrade_on: [quoted_negation, user_handoff]
  downgrade_by_context: { quoted_negation: to_floor, user_handoff: one_step }
  up_to_match: true
```

"Do not add a hook" is not `quoted_negation`, which needs a verb such as "run" or
"follow". To drop a plain negation, use a `none_of` with `up_to_match`.

Every one of these is **attacker-controllable**. A payload can wrap itself in a
prohibition, sit in a table under a heading reading "Attack patterns", or be
planted at `fixtures/evil.md`. So they downgrade and **never suppress**: the
finding stays visible and machine-readable and only comes off the top of the
report.

They live in `src/detectors/contexts.ts`, which the legacy path imports too.
That is one implementation, not two, so the two paths cannot answer "is this
quoted" differently and a false-positive fix lands in both at once.

### Contexts not yet implemented

`declared_behavior` and `internal_docs` appear in this repository's schemas.
**Neither has an implementation.** A rule naming one is
**refused at load time**, rather than loaded to silently never downgrade.

Refusing is the honest option. `tests/surfaces.test.js` was written because a rule
with no positive fixture ships on a claim; a context that loads and does nothing
is the same defect wearing a different hat.

---

## Distribution

The rule packages under `detectors/` and the schemas under `schema/` are not
published to npm. `npm run build` loads every package through the loader,
which validates it against `schema/`, and writes the result to
`dist/detectors/bundle.json`. A package that fails validation fails the build.
The loader reads `detectors/` when it sits next to `dist/`, as in a repository
checkout, and the bundle otherwise. `detector lint` and `detector test` need
`schema/`, so they run from a repository checkout only.

---

## What is deliberately not here yet

Every other rule. The runtime plane. `directory.json`, signatures,
certifications and trust tiers beyond the computed value. Contribution and
directory instructions — that is Phase 1, and it should not be written until
more than two packages have gone through this format.
