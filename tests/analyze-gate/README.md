# Regression gates

Each gate runs the scanner on real repositories, each pinned to a commit, and
fails when the result changes. A repo a person has labelled is also held to
its [labels](#labels), and the run reports how it scores against them.
`<gate>` below is `analyze` or `surfaces`.

- **`analyze`** runs with the live engines and checks what our code does
  around them: which engines ran, counts per engine, rule and severity, the
  severity mapping, and how findings were deduplicated and folded together. It
  measures nothing about the engines' own detectors. Run it after any change
  to how `analyze` starts engines, counts, deduplicates or groups findings, or
  maps engine severities to ours.
- **`surfaces`** checks counts per category, severity and context, and each
  finding's id, on the surfaces gate corpus. Run it after any
  change to what `surfaces` reports.

Run both before a release. They need the network and take minutes, so neither
is in `npm test`.

## Contents

- [Procedure](#procedure): build, run, classify, update, send
- [Labels](#labels)
  - [Labelling a repo](#labelling-a-repo)
- [Could not run](#could-not-run)
- [Files](#files)
- [The `analyze` gate](#the-analyze-gate)
  - [The `analyze` corpus](#the-analyze-corpus)
  - [Reading an `analyze` difference](#reading-an-analyze-difference)
  - [`analyze` shapes](#analyze-shapes)
- [The `surfaces` gate](#the-surfaces-gate)
  - [The `surfaces` corpus](#the-surfaces-corpus)
  - [Reading a `surfaces` difference](#reading-a-surfaces-difference)
  - [`surfaces` shapes](#surfaces-shapes)

## Procedure

1. **Build, and for `analyze` install the engines.**

   ```bash
   npm ci && npm run build
   node dist/cli.js install-tools   # analyze only
   ```

2. **Run the gate.**

   ```bash
   node tools/<gate>-gate.js run [--repo <owner/name>] [--work <dir>]
   ```

   Or start the Regression Gate workflow from the Actions tab with
   `mode: run`. Its `gate` input defaults to `both`, which runs each gate as
   its own parallel job; `--repo` needs `gate: analyze` or `gate: surfaces`.
   Another workflow can call it with the same inputs (`workflow_call`).
   The step is done when it exits:
   - **0:** every repo matches its recorded result. Stop here.
   - **1:** a difference, or a [label](#labels) broken. Go to step 3.
   - **2:** the gate could not run. Fix the cause it prints (see
     [Could not run](#could-not-run)) and run it again.

3. **Classify every difference line**, using
   [Reading an `analyze` difference](#reading-an-analyze-difference) or
   [Reading a `surfaces` difference](#reading-a-surfaces-difference). Each
   line is one of:
   - **Drift:** the `identity:` line shows an engine, Node or `p/default`
     change, or the line is an npm audit or pip-audit count (their advisory
     databases are read live and can move with no identity change). For
     `surfaces`, only a Node change is drift.
   - **Regression:** nothing in the identity explains it, so our code changed
     what the gate's command, `analyze` or `surfaces`, reports. Fix the code
     and go back to step 2.
   - **Intended:** your change meant to alter this result.

   A `label broken` line is always a regression: a person decided that
   finding's result, so only a person changes the label (ADR 0018).

   The step is done when every line is drift or intended. A regression is
   never recorded.

4. **Record the new result.** `update` only rewrites
   `tests/<gate>-gate/expected/`. It never commits, pushes or opens a pull
   request, and it records nothing for a repo with a label broken.
   - **Locally:** `node tools/<gate>-gate.js update [--repo <owner/name>]`.
   - **On a runner,** for the first record after a merge or after the
     workflow's Node or Python version changes: run the workflow with
     `mode: update`. `gh run download` refuses to overwrite a file, so
     download into an empty folder and copy over the old files:

     ```bash
     d="$(mktemp -d)"
     gh run download <run-id> --repo glance-labs/glance-scanner -n <gate>-gate-expected -D "$d"
     cp "$d"/*.json tests/<gate>-gate/expected/
     ```

   Then run `npm run lint:fix`. Biome formats `expected/` like any other JSON.

5. **Send it as a pull request.** Commit `expected/` on a branch. The body
   names each difference, says whether it is drift or intended, and pastes the
   `ran with:` line. The step is done when the pull request is open.
   A pull request that changes what a gate counts records the new `expected/`
   itself; its difference lines and `ran with:` line are the evidence.

Each flag also takes `--flag=value`, and any other argument exits 2. Every run
first prints a `ran with:` line: the scanner version and commit, Node's
version and, for `analyze`, each engine's version and the `p/default` hash and
rule count. `<work>` defaults to `<gate>-gate` in the system temp directory.
It keeps the clones (reused on the next run), each raw report
(`<owner>__<name>.report.json`) and each reduced result
(`<owner>__<name>.result.json`). The workflow uploads the reduced results as
`<gate>-gate-results`, never the raw reports.

## Labels

`expected/` is the last recorded result: it says what the scanner did, not
what it should do. A labels file, `tests/<gate>-gate/labels/<owner>__<name>.json`,
is what a person decided it should do on that pin. `update` never writes it,
and adding or changing a label is a scope change (ADR 0018).

A repo with labels is checked against them on both `run` and `update`, after
the diff with `expected/`. A label that no longer holds prints a
`label broken` line and fails the run, even when `expected/` matches, and
`update` refuses to record that repo. Every run then prints a `labels:` line,
the run scored against the labels. A repo without labels is gated on
`expected/` alone.

```
affaan-m/ECC: 1 difference, 1 label broken, 3 s
  finding changed    991c41ba: prompt_injection, severity info -> high, context quoted_negation -> none
  label broken       991c41ba: downgraded-ok negation-proximity, prompt_injection, severity info, context quoted_negation -> prompt_injection, severity high, context none
  labels: 12 of 12 true positives held, 10 of 11 downgraded-ok held, 0 of 0 false positives still reported, 0 unlabelled
```

The lines are made up to show each kind, and the diff's count lines are left out.

**`surfaces`** labels findings by id, with the labels of the
[false-positive benchmark](../../docs/benchmarks/false-positives/README.md#labels):

- **`true-positive`, `downgraded-ok`:** the id must still be reported with
  the labelled category, severity and context. A quoted directive is labelled
  `downgraded-ok` at `info` with its context, so suppressing it breaks the
  label as surely as raising it back to `high` (ADR 0004).
- **`false-positive`:** never broken. One still reported prints a
  `false positive` line: the scanner and the labels disagree, but nothing
  regressed.
- **Unlabelled:** a finding the labels do not name. With `complete: true`,
  each prints an `unlabelled` line, and `npm test` fails until the labels name
  every finding in `expected/`, so a new finding is labelled in the pull
  request that records it. With `complete: false`, they are only counted.

`false positive` and `unlabelled` lines are **mismatches**, the gap between
what the scanner does and what it should do, which the `labels:` line sums up.
A mismatch can be severe, but it never changes the exit code until it worsens
into a `label broken` line. A **difference** is against `expected/`, and always
fails the run; a mismatch is against the labels (GLOSSARY.md, ADR 0019).

`class` is optional: the reason within a label, such as `negation-proximity`,
named in a `label broken` line so a reader knows which check to look at.

The benchmark reads the same files: a benchmark run takes a finding's label
from them, as `by: carried` with `from: surfaces-gate`, and `check` fails on a
run label that disagrees with them.

### Labelling a repo

Labels only add checks, so a repo moves over in steps and the gate keeps
working throughout:

1. **Start partial.** Write `labels/<owner>__<name>.json` with the repo and
   pin from `corpus.json`, `complete: false`, and the findings decided so far.
   A finding's id, category, severity and context are in `expected/`; its path
   and line in `<work>/<owner>__<name>.report.json` after a run. The
   [benchmark](../../docs/benchmarks/false-positives/README.md#labels) already
   labels many of the corpus repos by id, and an id carries across pins, so
   start from its newest run.
2. **Run the gate on the repo.** A `label broken` line now means the label or
   the scanner is wrong: a person decides which before the labels land.
3. **Finish.** When every finding in `expected/` is labelled, set
   `complete: true`.

A labels file names the pin it was made for, and the gate refuses to run a
repo whose labels are for another pin. The pull request that moves a labelled
repo's pin also updates its labels' `commit` and re-checks each label: an id
keys on content, so most carry over unchanged.

**`analyze`** keeps no finding ids, so its labels cap counts: `at_most` maps
our severity to the most findings allowed. A count above its cap is broken.

**`labels_only`:** a corpus entry with `labels_only: true` is gated on its
labels alone. It has no `expected/` file: `run` and `update` scan, check the
labels and print `labels only`. Use it where the full result moves between
identical runs. ECC's `analyze` result does: semgrep's count for one
path-traversal rule moved by 2 between two runs of the same build, while the
critical count, which is what its label is about, held at 0.

| Repo | `surfaces` labels | `analyze` labels |
|---|---|---|
| `affaan-m/ECC` | complete, 23: 12 true positives, 11 `downgraded-ok` | no critical: its test-file secrets are synthetic |

Every other repo has no labels yet.

## Could not run

The gate exits 2 when:

- a clone in `<work>` is off its pin or has changes,
- `dist/` does not match `src/`, or was built from uncommitted source,
- the scan printed no JSON report,
- `expected/` has no file for the repo, on `run`,
- the command asks for `--evidence` or `--verbose`, which print the code
  around each finding.

`analyze` needs the network: github.com for the pins, semgrep.dev for
`p/default`, pypi.org for pip-audit and requirement resolution, and
registry.npmjs.org for npm audit. `surfaces` needs github.com only.

## Files

```
tests/analyze-gate/
  README.md                        this page
  corpus.json                      the pins
  expected/<owner>__<name>.json    one recorded result per repo, written by `update`
  labels/<owner>__<name>.json      a person's labels, for the repos that have them
tests/surfaces-gate/
  corpus.json                      the surfaces gate corpus: pins and groups
  expected/<owner>__<name>.json    one recorded `surfaces` result per repo
  labels/<owner>__<name>.json      a person's labels, for the repos that have them
tools/gate.js                      what both gates share: pins, run, update, exit codes
tools/analyze-gate.js              the analyze reduction and diff; no runtime dependency
tools/surfaces-gate.js             the surfaces reduction and diff
tests/analyze-gate.test.js         the analyze reduction and the diff, on small fixture reports
tests/surfaces-gate.test.js        the surfaces reduction, the diff, and both modes on a local repo
.github/workflows/gate.yml         workflow_dispatch or workflow_call; `gate` is both, analyze or surfaces
```

## The `analyze` gate

### The `analyze` corpus

`corpus.json` pins four repositories:

| Repo | Covers |
|---|---|
| `OWASP/NodeGoat` | an npm lockfile with known-vulnerable dependencies; semgrep on JavaScript |
| `pallets/flask` | Python with `pyproject.toml`, where pip-audit runs; bandit and pylint volume |
| `gitleaks/gitleaks` | fake secrets in test fixtures: detect-secrets volume and folding |
| `affaan-m/ECC` | synthetic secrets in test files, which the test-secret check keeps below critical; `labels_only`, about 8 minutes |

`analyze` reports every corpus scan as incomplete today: `analyze` itself
exits 2, not the gate. It runs bandit once per file, and bandit parses a file
named on its command line as Python, so the first YAML or shell file marks
bandit as not run for the whole scan. The gate records that reason in
`incomplete` like any other result, and still compares the rest.

The command passes `--allow-skip-minified`, so a `*.min.js` file `analyze`
leaves out of semgrep is listed but does not make the scan incomplete. A repo's
`extra_args` are added to the command for that repo alone. NodeGoat's excludes
`app/assets/vendor/chart`, which holds `raphael-min.js`: its name is outside
semgrep's `*.min.js` pattern, so semgrep scans it, and on a CI runner it times
out there while it finishes locally. The folder's only other file is
`morris-0.4.3.min.js`, which semgrep is not given anyway.

### Reading an `analyze` difference

A difference prints one line per change, per repo. Every number is labelled
`count` or `severity`. Severities in lower case are ours; upper case or the
engine's own words are the engine's. Each value reads recorded `->` this run.

```
pallets/flask: 4 differences, 112 s
  count changed      bandit B101, bandit severity LOW, our severity low, our category bandit: count 1048 -> 1046
  engine total       bandit, before dedup: count 1083 -> 1081
  severity changed   bandit B110, bandit severity LOW, our category bandit: our severity low -> medium, count 7
  rule added         bandit B113, bandit severity MEDIUM, our severity medium, our category bandit: count 2
identity: bandit bandit 1.9.4 -> bandit 1.9.5; semgrep p/default unchanged; read live: pip-audit advisories
```

The lines are made up to show each kind. Rows are paired by the first three
parts of the key: engine, rule and engine severity.

- **`severity changed`, `category changed`:** a pair whose only change is our
  severity or our category, with the whole count moved.
- **`count changed`:** a row whose full key is in both results with a
  different count. A pair where only part of the count moved to another
  severity or category prints as `count changed` for the old row and
  `rule added` for the new one.
- **`rule added`, `rule gone`:** a full key in only one of the two results.
- **Engine lines:** `engine ran`, `engine total` (the count before dedup),
  `engine reason`, `engine added` and `engine gone`.
- **The rest:** `severity total` for the summary, `fold changed`, `dedup in`,
  `dedup out`, `incomplete added`, `incomplete gone`, and `commit changed`
  when the pin moved without an `update`.

A folded finding gets its row from its first engine, but its severity and
category from the most severe one. So `severity changed` on such a row can come
from another engine changing, not only from our mapping.

### `analyze` shapes

```ts
type Sha = string; // 40 hex
type Severity = 'critical' | 'high' | 'medium' | 'low';

interface Corpus {
  version: number;
  command: string[]; // ["analyze", "--path", ".", "--with-all-checks", "--allow-skip-minified", "--json"]
  repos: {
    repo: string; url: string; branch: string; commit: Sha; license: string; covers: string[];
    extra_args?: string[]; // added to `command` for this repo alone
    labels_only?: boolean; // gated on labels/ alone, with no expected/ file
  }[];
}

/** expected/<owner>__<name>.json. Counts and rule names only. */
interface Expected {
  repo: string;
  commit: Sha;
  engines: Record<string, { ran: boolean; findings: number; reason?: string }>;
  severity: Record<Severity, number>;            // the report's summary
  rules: RuleRow[];                              // sorted by engine, rule, engineSeverity, category, severity
  folds: Record<string, number>;                 // "bandit+semgrep" -> findings folded from those engine findings
  dedup: { reported: number; unified: number };  // engine findings in, report findings out
  incomplete: string[];                          // the report's reasons, sorted
  identity: Identity;                            // never diffed
}

/** tests/analyze-gate/labels/<owner>__<name>.json. */
interface Labels {
  repo: string;
  commit: Sha;                                    // the corpus pin; another pin cannot run
  at_most: Partial<Record<Severity, number>>;     // the most findings of that severity
  note: string;                                   // why
}

/**
 * One row per engine rule, engine severity, and what our code made of them.
 * The row key is engine + rule + engineSeverity + category + severity.
 */
interface RuleRow {
  engine: string;
  rule: string;
  engineSeverity: string;   // "LOW", "ERROR", ...; "none" where the engine has none
  category: string;         // our category
  severity: Severity;       // our severity
  count: number;
}

/** Beside each result, never diffed: what ran, so a difference can be read. */
interface Identity {
  scanner: { version: string; commit: Sha };
  engines: Record<string, string>;               // `<tool> --version`, npm's, and node's
  rulesets: Record<string, { sha256: string; rules: number }>; // "semgrep p/default", fetched by the gate
  unpinned: string[];                            // "pip-audit advisories", "npm audit advisories"
}
```

`rule` and `engineSeverity` come from the finding's first entry in `sources`:
the engine's own rule id and severity. That is bandit's `B101`, a semgrep check
id, a detect-secrets type, an npm audit package name, or a pip-audit advisory
id.

`folds` keys on every entry in a finding's `sources`, sorted, repeats kept. Two
semgrep rules on one line count under `semgrep+semgrep`.

A result never holds finding ids, paths of findings, messages, `details`, or
matched text. detect-secrets' `hashed_secret` is an unsalted SHA-1 of the
secret, so it stays out with the rest of `details`. Paths in `engines.*.reason`
and `incomplete` have the clone's directory written as `.` and temp
directories as `<tmp>`.

The gate prints to a terminal and the Actions log. A rule id, a package name or
a reason can come from a scanned tree, so each line goes through
`escapeControls`.

## The `surfaces` gate

### The `surfaces` corpus

The surfaces gate corpus,
[tests/surfaces-gate/corpus.json](../surfaces-gate/corpus.json), is the gate's
own. It is a hard, varied set, not a false-positive set, and it is not
the false-positive benchmark's corpus: the two share repos but not pins, and
neither result says anything about the other. A pin changes only with
`version` raised and `update` run in the same pull request. The gate runs
`surfaces --dir . --policy balanced --json` from inside each clone. It sets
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

```
cline/cline: 3 differences, 2 s
  count changed      fenced_directive, severity medium, context none: count 4 -> 3
  rule added         fenced_directive, severity info, context printed_text: count 1
  finding changed    45850040: fenced_directive, severity medium -> info, context none -> printed_text
identity: unchanged
```

The lines are made up to show each kind. Each value reads recorded `->` this
run.

- **`count changed`, `rule added`, `rule gone`:** a row, keyed on category,
  severity and context, whose count moved, or that is in only one result.
- **`finding added`, `finding gone`:** an id in only one result.
- **`finding changed`:** the same id with another category, severity or
  context; a downgrade keeps its id.
- **The rest:** `severity total` for the report's `counts`,
  `incomplete added`, `incomplete gone`, and `commit changed`.

### `surfaces` shapes

`Sha` and `Identity` are as in [`analyze` shapes](#analyze-shapes).

```ts
type Severity = 'critical' | 'high' | 'medium' | 'info';

/** tests/surfaces-gate/corpus.json. */
interface SurfacesCorpus {
  version: number;
  pinned: string; // the day the pins were taken, YYYY-MM-DD
  repos: { repo: string; url: string; branch: string; commit: Sha; group: Group }[];
}
type Group = 'skill-collection' | 'security-docs' | 'agent-tool';

/** tests/surfaces-gate/expected/<owner>__<name>.json. */
interface SurfacesExpected {
  repo: string;
  commit: Sha;
  severity: Record<Severity, number>;  // the report's counts
  rules: { category: string; severity: Severity; context: string; count: number }[]; // context "none" when absent
  findings: { id: string; category: string; severity: Severity; context: string }[]; // sorted by id
  incomplete: string[];                // "<report list>: <path>", the clone written as `.`, sorted
  identity: Identity;                  // engines holds node only; no rulesets
}

/** tests/surfaces-gate/labels/<owner>__<name>.json. */
interface SurfacesLabels {
  repo: string;
  commit: Sha;                         // the corpus pin; another pin cannot run
  complete: boolean;                   // every finding in expected/ is labelled
  findings: {
    id: string; path: string; line?: number; category: string; severity: Severity;
    context?: string;                  // absent is "none"
    label: 'true-positive' | 'downgraded-ok' | 'false-positive';
    class?: string;                    // the reason within the label, such as "negation-proximity"
    note?: string;                     // why; required on a false-positive
  }[];                                 // sorted by id
}
```
