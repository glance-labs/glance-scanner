# Glance scanner

A local scanner that reports security problems in what an agent reads as
instruction or configuration. It sees and reports; it never blocks.

## Language

**Agent surface**:
What an agent reads as instruction or configuration rather than as code: an
MCP server entry, an instruction file, a settings file or an auto-run file. Source
code is not an agent surface.

**Instruction file**:
An agent surface that is a file of text the agent reads and follows: a file
the harness loads on every run, any text file in a skill, a rule, a custom
agent, a slash-command template, a memory file or a plugin manifest. Hook
definitions and hook scripts are listed here too, because the instruction-file
rules are the ones that read them. Credential files are not instruction files
and are never opened. `instruction_files` in an inventory lists them; an older
inventory's `prompt_files` is read as the same list.
_Avoid_: prompt file, prompt (alone)

**Always-loaded instruction file**:
An instruction file a harness loads on every run, such as `CLAUDE.md`,
`AGENTS.md` or `.goosehints`. A skill is an instruction file but not an
always-loaded one, because the agent loads it on demand.

**Scanner**:
The `glance-scanner` CLI in this repo, which scans agent surfaces for
vulnerabilities and risk. A tool that runs it, such as Glance guard or a CI job,
treats it as an engine, and `engine_version` in the surfaces report is the
scanner's version.

**Scan**:
The command, `glance-scanner scan`, that reads agent surfaces and reports
findings. What it runs and writes keeps the name `surfaces`: the surfaces
engine, a surfaces finding, the surfaces report, `surfaces` rules and
their `surfaces/<rule>` ids in SARIF. `surfaces` is also a hidden name for the
command, and runs the scan.
_Avoid_: `surfaces` (for the command), surfaces scan

**Engine**:
What an engine is depends on where you stand. To a tool that runs the scanner,
the scanner is the engine. Inside the scanner, the engines are the TypeScript
rules and the rule engine, and `surfaces` names the two together. When the
context doesn't make the meaning clear, name the engine.

**TypeScript rules**:
The detection logic written as code in `src/surfaces/instruction-rules.ts` and
`mcp-rules.ts`. It is what ships today.
_Avoid_: legacy path (alone)

**Rule engine**:
The `surfaces` engine that evaluates YAML detector rules
(`src/detectors/engine.ts`). It is behind `GLANCE_DETECTORS=modular`, off by
default. `tests/detectors/diff.test.js` checks that it finds the same things,
with the same ids, as the TypeScript rules on the fixtures and the pinned corpus.
A detector names the rule-engine version it was built for (`engine` in its
manifest).
_Avoid_: modular path, pattern engine (pick one name; the code says "pattern
rule engine" and "modular path" today)

**Inventory**:
The MCP server entries and files on one host that an adapter hands the scanner.
`scan --inventory` checks its `mcp_servers`, `instruction_files` and
`config_files`. It accepts a legacy `code_files` entry, but never reads from it.

**Adapter**:
The code that maps one agent host's layout onto an inventory and shows that
host's agent the resulting findings. It holds no detection logic, and it lives
outside this repo.

**Finding**:
One problem the scanner reports, with a rule, a category, a severity, a
location and an id.
_Avoid_: issue, alert (GitHub's name for an uploaded SARIF result)

**Severity**:
How serious a finding is, from highest to lowest: critical, high, medium, low,
info. A surfaces finding is critical, high, medium or info. Each `surfaces`
rule has a highest severity it can report.

**Context**:
A reason the scanner lowered the severity of a finding, such as `in_code` for a
match in a fenced block, a code span or an indented block. A context lowers a
severity and never removes a finding (ADR 0004).

**Occurrence**:
One path at which a `surfaces` finding was reached. The same finding at several
paths, such as one skill copied into many profiles, is one finding with one id
and one occurrence per path. Several hooks in one file are entries of one
occurrence, not occurrences.

**Category**:
A risk, such as `prompt_injection`, and the group of rules that detect it.
It is not part of a surfaces finding's identity (ADR 0022), and may hold rules
of several surface kinds. `scan --list-rules` prints the rules by category. A
`scanner-ai-analyze` report has its own categories, such as `sql_injection`.
_Avoid_: check

**Surface kind**:
The group a `surfaces` rule belongs to, by what it reads: MCP server
entries, instruction files, auto-run surfaces, CI scripts, oversized files,
native binaries in skill folders or settings files.
_Avoid_: surface (alone), which names an agent surface

**Rule**:
One named detection that produces findings in a single category. It may combine
any number of patterns, filters and contexts. A rule is either built into the
scanner or shipped in a detector. Every `surfaces` finding carries the id of
its rule, which is the same in every output. SARIF `ruleId` puts the report
before it: `<report>/<rule>`. An `ai_analyze` category is its own rule
(ADR 0022).
_Avoid_: check, signature, detector

**Detector**:
A versioned package of rules from one publisher, written as data rather than as
scanner code, and loaded and trusted as a whole. A detector implements one
category, and a category's rules may come from several detectors, a
third-party one included. A finding never names its detector (ADR 0023).
Detectors are opt-in. By default every category's rules are built in, so a
default scan runs no detector.
_Avoid_: rule package, detector (for one rule)

**Policy**:
The scan's strictness setting, `balanced` (the default) or `strict`. A rule may
read it to decide how to report a finding. Under `balanced`, the scanner
reports a directive in code at medium with the context `in_code`, and one the
text forbids or lists as a pattern at info. `strict` reports both as found. A
finding has the same rule and id under both. No policy turns a category off.
It is never read from the scanned tree.
_Avoid_: level, which names a severity

**Baseline**:
Findings a project has reviewed and does not want reported, listed one by
`rule` and `id` in the baseline configuration (default
`.glance/baseline.yml`). A baselined finding is not counted and is not a SARIF
result, but it is still listed at every location. It matches a finding id, not
a script's bytes.
_Avoid_: suppress, suppression (a SARIF suppression is still an alert)

**Allowlist**:
The `.glance/allow.yml` entries that mark an auto-run item as the project's
own. An allowed item is not counted but stays visible, and an entry can pin
what the item runs with `sha256`. It covers auto-run items only; a baseline
can cover any finding.

**Glance guard**:
The separate product that watches a running agent and blocks its actions. It
is not part of this repo.
_Avoid_: guard (alone), which in this repo also means a check on the path
between a taint source and its sink

**Rendering invariant**:
The rule that any value read from a scanned tree is escaped for the place it
will be displayed before it reaches it. Also called sanitizing or output encoding.

**SARIF report**:
The `--sarif` output: one SARIF 2.1.0 file with one run, in the shape GitHub
code scanning ingests. Each location of a finding is one result. It never
carries matched text (ADR 0013). Also called the SARIF file; the spec's own
name for it is a log.

**SARIF category**:
The `automationDetails.id` of a SARIF report, set with `--sarif-category`. GitHub
replaces an earlier upload with the same tool and category, so two scans that
must not replace each other need different categories. It takes precedence over
upload-sarif's own `category:` input.

**Agent config file**:
A structured file, usually JSON, TOML, or YAML, that the harness reads and
applies. It sets permissions, hooks, the sandbox, and MCP servers. The harness
applies it whatever the model does. An **Instruction file** is different: the
model reads it and may not follow it. A project can have its own agent config
files. The ones in the user's home apply to every project.

**Auto-run surface**:
A file that makes an editor or agent run a command when a folder or session
opens, without anyone typing it. Its rules are `autorun_on_open`,
`autorun_hook`, `autorun_repo_script` and `autorun_agent_rule`.
`unreferenced_ci_script` and `oversized_file` are not auto-run rules.
_Avoid_: autorun (alone)

**Known gap**:
A case where the scanner is wrong today and the correct result is agreed, such
as an accepted false positive or a miss, held as a temporary compromise
(ADR 0016, and ADR 0020 in a gate label).
_Avoid_: expected behaviour, expected results

**Severity Floor**:
The lowest **Severity** a **Known gap** still reports at, so the finding cannot
drop to silence while the gap waits for its fix.
_Avoid_: baseline (which names reviewed findings)

**Severity Ceiling**:
The highest **Severity** a **Known gap** may still report at, for a real
finding the scanner reports too high.

## Measuring the scanner

A **gate** and a **benchmark** read the same **labels**. A surfaces gate repo
with labels, also pinned in the benchmark, is in both: the gate fails on a
**broken label** and prints its **mismatches**, which never fail it, and the
benchmark scores the same labels (ADR 0019).

**Labelled corpus**:
A fixed set of cases a person chose to measure the scanner, held to recorded
results, **labels** or both, such as the gate corpora, Set G or the known
false positives. Its scope changes only by human decision (ADR 0018).

**Label**:
A person's ruling on what the scanner should report on one case of a
**labelled corpus**: a finding is a true positive, a false positive or
downgraded-ok, or a count stays at or under a cap. A label is ground truth; a
**recorded result** is not.
_Avoid_: expected (alone)

**Recorded result**:
What the scanner reported on one gate repo when a person last accepted a run.
It says what the scanner did, not what it should do.
_Avoid_: baseline (which names reviewed findings), ground truth, snapshot

**Gate**:
A yes-or-no check that blocks a change on a **labelled corpus** when a run
has a **difference** from its **recorded result** or a **broken label**. A
repo gated on its labels alone has no recorded result. The surfaces gate is a
gate.
_Avoid_: benchmark

**Benchmark**:
A measurement of the scanner on a **labelled corpus**, scored against its
**labels**: its precision, its recall, or both. It never blocks a change.
The false-positive benchmark measures precision, and counts false positives
per scan.
_Avoid_: gate

**Beta gate**:
The false-positive **benchmark**'s target: at most 1 false positive per scan.
Despite its name it is not a **gate**, because missing it fails no check.

**Broken label**:
A **label** a run no longer satisfies: a true positive gone or changed, a
downgrade lost, a count over its cap, or a **known gap** below its
**severity floor**, above its **severity ceiling** or closed. It fails the
**gate** even when the **recorded result** matches.

**Difference**:
A place a gate run differs from its **recorded result**. It may be a
regression or an improvement, and either one fails the **gate** until the code
is fixed or a person re-records the result.
_Avoid_: mismatch, which is against **labels**

**Mismatch**:
A disagreement between a run and its **labels** that is not a **broken
label**: a false positive still reported, a **known gap** still below the
severity a person ruled, or, once a repo is fully labelled, a finding no label
covers. It may be severe, but a **gate** only prints it. If it gets worse,
the gate fails on it as a **difference**, where the repo has a **recorded
result**.
_Avoid_: difference, which is against the **recorded result**
