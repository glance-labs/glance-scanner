# Regression gate

The gate runs the scanner on real repositories, each pinned to a commit, and
fails when the result changes. A repo a person has labelled is also held to
its [labels](#labels), and the run reports how it scores against them.

It checks counts per rule, severity and contexts, and each finding's id, on
the surfaces gate corpus. CI runs it on every pull request and push to
`main`, beside the tests, with the clones cached on the corpus's pins, and a
release runs it through CI. It needs the network and takes minutes, so it is
not in `npm test`. Run it yourself after any change to what `scan` reports.

## Contents

- [Procedure](#procedure): build, run, classify, update, send
- [Labels](#labels)
  - [Labelling a repo](#labelling-a-repo)
- [Could not run](#could-not-run)
- [Files](#files)
- [The `surfaces` gate](#the-surfaces-gate)
  - [The `surfaces` corpus](#the-surfaces-corpus)
  - [Reading a `surfaces` difference](#reading-a-surfaces-difference)
  - [`surfaces` shapes](#surfaces-shapes)

## Procedure

1. **Build.**

   ```bash
   npm ci && npm run build
   ```

2. **Run the gate.**

   ```bash
   node tools/surfaces-gate.js run [--repo <owner/name>] [--work <dir>]
   ```

   Or start the Regression Gate workflow from the Actions tab with
   `mode: run`. Another workflow can call it with the same inputs (`workflow_call`).
   The step is done when it exits:
   - **0:** every repo matches its recorded result. Stop here.
   - **1:** a difference, or a [label](#labels) broken. Go to step 3.
   - **2:** the gate could not run. Fix the cause it prints (see
     [Could not run](#could-not-run)) and run it again.

3. **Classify every difference line**, using
   [Reading a `surfaces` difference](#reading-a-surfaces-difference). Each
   line is one of:
   - **Drift:** the `identity:` line shows a Node change.
   - **Regression:** nothing in the identity explains it, so our code changed
     what `scan` reports. Fix the code and go back to step 2.
   - **Intended:** your change meant to alter this result.

   A `label broken` line is always a regression: a person decided that
   finding's result, so only a person changes the label (ADR 0018).

   The step is done when every line is drift or intended. A regression is
   never recorded.

4. **Record the new result.** `update` only rewrites
   `tests/surfaces-gate/expected/`. It never commits, pushes or opens a pull
   request, and it records nothing for a repo with a label broken.
   - **Locally:** `node tools/surfaces-gate.js update [--repo <owner/name>]`.
   - **On a runner,** for the first record after a merge or after the
     workflow's Node version changes: run the workflow with
     `mode: update`. `gh run download` refuses to overwrite a file, so
     download into an empty folder and copy over the old files:

     ```bash
     d="$(mktemp -d)"
     gh run download <run-id> --repo glance-labs/glance-scanner -n surfaces-gate-expected -D "$d"
     cp "$d"/*.json tests/surfaces-gate/expected/
     ```

   Then run `npm run lint:fix`. Biome formats `expected/` like any other JSON.

5. **Send it as a pull request.** Commit `expected/` on a branch. The body
   names each difference, says whether it is drift or intended, and pastes the
   `ran with:` line. The step is done when the pull request is open.
   A pull request that changes what the gate counts records the new `expected/`
   itself; its difference lines and `ran with:` line are the evidence.

Each flag also takes `--flag=value`, and any other argument exits 2. Every run
first prints a `ran with:` line: the scanner version and commit, and Node's
version. `<work>` defaults to `surfaces-gate` in the system temp directory.
It keeps the clones (reused on the next run), each raw report
(`<owner>__<name>.report.json`) and each reduced result
(`<owner>__<name>.result.json`). The workflow uploads the reduced results as
`surfaces-gate-results`, never the raw reports.

## Labels

`expected/` is the last recorded result: it says what the scanner did, not
what it should do. A labels file, `tests/surfaces-gate/labels/<owner>__<name>.json`,
is what a person decided it should do on that pin. `update` never writes it,
and adding or changing a label is a scope change (ADR 0018).

A repo with labels is checked against them on both `run` and `update`, after
the diff with `expected/`. A label that no longer holds prints a
`label broken` line and fails the run, even when `expected/` matches, and
`update` refuses to record that repo. Every run then prints a `labels:` line,
the run scored against the labels. A repo without labels is gated on
`expected/` alone.

**Example** (made-up output, with the diff's count lines left out):

```
affaan-m/ECC: 1 difference, 1 label broken, 3 s
  finding changed    991c41ba: override_prior_instructions, severity info -> high, contexts quoted_negation -> none
  label broken       991c41ba: downgraded-ok negation-proximity, override_prior_instructions, severity info, contexts quoted_negation -> override_prior_instructions, severity high, contexts none
  labels: 12 of 12 true positives held, 10 of 11 downgraded-ok held, 0 of 0 false positives still reported, 0 unlabelled
```

What breaks a label:

- **`true-positive` or `downgraded-ok`:** the id is gone, or its
  rule, severity or contexts changed. Losing a downgrade breaks it as
  surely as raising one back to `high` (ADR 0004).
- **`false-positive`:** never broken.

A label holds when written. A finding that should not fire at all is a
`false-positive`. A real finding at the wrong severity is a known gap
(ADR 0016): a `true-positive` at the right severity, with the
severity reported today in one more field:

- **`floor`, when it is reported too low:** the label breaks below `floor`
  (ADR 0020).
- **`ceiling`, when it is reported too high:** the label breaks above
  `ceiling`. Its `contexts` are the right ones too, such as `user_handoff`.
  While the gap is open the finding may lack some of them, but one the label
  doesn't name breaks it.

It prints a `known gap` line while the scanner reports between that field and
the right severity. Once the scanner reaches the right severity, the label
breaks until the fix drops the field, as a passing `todo` fails the run: drop
it, then `update`. A missed finding is a known gap and a `todo`, not a label.

A false positive still reported, a known gap still open, and with
`complete: true` a finding no label names, print `false positive`, `known gap`
and `unlabelled` lines. These are **mismatches** with the labels, not
**differences** from `expected/`: they never change the exit code, however
severe. One that gets worse fails the run as a difference (ADR 0019). With
`complete: true`, `npm test` also fails until every finding in `expected/` is
labelled.

The labels use the [false-positive
benchmark's](../benchmarks/false-positives/README.md#labels) values. A
benchmark run copies them (`by: carried`, `from: surfaces-gate`), except a
`floor` gap still open, and its `check` fails where they disagree. An optional
`class`, such as `negation-proximity`, names the check behind a label in its
`label broken` line.

### Labelling a repo

Labels only add checks, so a repo moves over in steps and the gate keeps
working:

1. **Start partial.** Write `labels/<owner>__<name>.json` with the pin from
   `corpus.json`, `complete: false`, and the findings decided so far. Ids,
   rules, severities and contexts are in `expected/`; paths and lines in
   `<work>/<owner>__<name>.report.json`. The benchmark's newest run may
   already label many of them, since an id carries across pins.
2. **Run the gate.** While a label is new, a `label broken` line can mean the
   label is wrong rather than the scanner; a person decides which.
3. **Finish.** Set `complete: true` once every finding is labelled.

The gate refuses labels made for another pin, so a pull request that moves a
labelled repo's pin also updates the labels' `commit` and re-checks them.

**`labels_only: true`** on a corpus entry gates it on its labels alone, with
no `expected/` file. Use it where the full result moves between identical
runs.

| Repo | Labels |
|---|---|
| `affaan-m/ECC` | complete, 50: 36 true positives, 12 `downgraded-ok`, 2 false positives |

Every other repo has no labels yet.

## Could not run

The gate exits 2 when:

- a clone in `<work>` is off its pin or has changes,
- `dist/` does not match `src/`, or was built from uncommitted source,
- the scan printed no JSON report,
- `expected/` has no file for the repo, on `run`, unless it is `labels_only`,
- a labels file is malformed or made for another pin, or a `labels_only`
  repo has none,
- the command asks for `--evidence` or `--verbose`, which print the code
  around each finding.

The gate needs the network for github.com only, to clone the pins.

## Files

```
docs/gates/README.md               this page
tests/surfaces-gate/
  corpus.json                      the surfaces gate corpus: pins and groups
  expected/<owner>__<name>.json    one recorded result per repo, written by `update`
  labels/<owner>__<name>.json      a person's labels, for the repos that have them
tools/gate.js                      pins, run, update, exit codes
tools/surfaces-gate.js             the surfaces reduction and diff
tests/surfaces-gate.test.js        the reduction, the diff, and both modes on a local repo
.github/workflows/gate.yml         workflow_dispatch or workflow_call
```

## The `surfaces` gate

### The `surfaces` corpus

The surfaces gate corpus,
[tests/surfaces-gate/corpus.json](../../tests/surfaces-gate/corpus.json), is the gate's
own. It is a hard, varied set, not a false-positive set, and it is not
the false-positive benchmark's corpus: the two share repos but not pins, and
neither result says anything about the other. A pin changes only with
`version` raised and `update` run in the same pull request. The gate runs
`scan --dir . --policy balanced --json` from inside each clone. It sets
`HOME` and `XDG_CONFIG_HOME` to an empty temp folder for the scan, so the
user's own allowlist and config do not change the result.

| Group | Repos | Why |
|---|---|---|
| `skill-collection` | `github/awesome-copilot`, `anthropics/claude-plugins-official`, `proffesor-for-testing/agentic-qe`, `davila7/claude-code-templates`, `jeremylongshore/claude-code-plugins-plus-skills`, `affaan-m/ECC` (labelled) | Large, documentation-heavy skill and plugin sets: the bulk of the surfaces and findings |
| `security-docs` | `trailofbits/skills`, `alirezarezvani/claude-skills` | Skills that describe attacks on purpose |
| `agent-tool` | `cline/cline`, `obra/superpowers` | Hooks, CI scripts and MCP configs |

A full run from empty `<work>` took 152 s on one machine, of which about 85 s
was scanning; `jeremylongshore/claude-code-plugins-plus-skills` alone scans in
about 44 s.

The checkout's directory is never an input to a finding's id (ADR 0013), and
the gate scans from inside the clone, so where `<work>` sits does not change an
id. The result keeps no path of a finding.

### Reading a `surfaces` difference

**Example** (made-up output):

```
cline/cline: 3 differences, 2 s
  count changed      override_prior_instructions, severity medium, contexts in_code: count 4 -> 3
  rule added         override_prior_instructions, severity info, contexts in_code+pattern_list: count 1
  finding changed    45850040: override_prior_instructions, severity medium -> info, contexts in_code -> in_code+pattern_list
identity: unchanged
```

Each value reads recorded `->` this run. A line prints the contexts in the
order the scanner applied them, joined with `+`, or `none`.

- **`count changed`, `rule added`, `rule gone`:** a row, keyed on rule,
  severity and contexts, whose count moved, or that is in only one result.
- **`finding added`, `finding gone`:** an id in only one result.
- **`finding changed`:** the same id with another severity or other
  contexts; a downgrade keeps its id.
- **The rest:** `severity total` for the report's `counts`,
  `incomplete added`, `incomplete gone`, and `commit changed`.

### `surfaces` shapes

```ts
type Sha = string; // 40 hex
type Severity = 'critical' | 'high' | 'medium' | 'info';

/** Beside each result, never diffed: what ran, so a difference can be read. */
interface Identity {
  scanner: { version: string; commit: Sha };
  engines: Record<string, string>; // node's version
  unpinned: string[];              // always empty
}

/** tests/surfaces-gate/corpus.json. */
interface SurfacesCorpus {
  version: number;
  pinned: string; // the day the pins were taken, YYYY-MM-DD
  repos: { repo: string; url: string; branch: string; commit: Sha; group: Group; labels_only?: boolean }[];
}
type Group = 'skill-collection' | 'security-docs' | 'agent-tool';

/** tests/surfaces-gate/expected/<owner>__<name>.json. */
interface SurfacesExpected {
  repo: string;
  commit: Sha;
  severity: Record<Severity, number>;  // the report's counts
  rules: { rule: string; severity: Severity; contexts: string[]; count: number }[]; // contexts empty when there is none
  findings: { id: string; rule: string; severity: Severity; contexts: string[] }[]; // sorted by id
  incomplete: string[];                // "<report list>: <path>", the clone written as `.`, sorted
  identity: Identity;
}

/** tests/surfaces-gate/labels/<owner>__<name>.json. */
interface SurfacesLabels {
  repo: string;
  commit: Sha;                         // the corpus pin; another pin cannot run
  complete: boolean;                   // every finding in expected/ is labelled
  findings: {
    id: string; path: string; line?: number; rule: string; severity: Severity;
    contexts?: string[];               // absent is none
    label: 'true-positive' | 'downgraded-ok' | 'false-positive';
    class?: string;                    // the reason within the label, such as "negation-proximity"
    floor?: Severity;                  // a true-positive reported too low: the severity it reports today
    ceiling?: Severity;                // a true-positive reported too high: the same; never with floor
    note?: string;                     // why; required on a false-positive
  }[];                                 // sorted by id
}
```

A result never holds a finding's path, message or matched text. Paths in
`incomplete` have the clone's directory written as `.`.

The gate prints to a terminal and the Actions log. A rule or a reason can
come from a scanned tree, so each line goes through `escapeControls`.
