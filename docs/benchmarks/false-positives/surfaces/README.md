# Benchmark `surfaces` false positives

`surfaces` reads agent files: MCP configs, skills, prompt and instruction
files, hooks and settings. It gets a full baseline on every repo in the
corpus, and a person confirms every new label.

## The corpus

[corpus.json](../corpus.json) is the `surfaces` corpus, chosen for agent
files. It lists each repo, its URL, branch and pinned commit, and `gate`:
whether it counts for the beta gate.

A pin changes only between runs, with `version` raised; a run records the
version it used. A repo added later carries `since`, the version it joined,
so `check` does not ask an older run for it.

## Steps

The [Benchmark workflow](../README.md#the-workflow), with
`benchmark=false-positive`, does steps 1 and 2 on a runner; with it, start
from step 3 on the downloaded run, reading `<run>/raw/<owner>__<name>.json`.

1. **Set up** as in [Setting up a run](../README.md#setting-up-a-run), with
   every repo in corpus.json in the order listed.
   `<run>` is `docs/benchmarks/false-positives/surfaces/<name>`.
2. **Scan each repo** and record it:

   ```bash
   glance-scanner scan --dir <work>/<owner>__<name> --policy balanced --json > <work>/<owner>__<name>.surfaces.json
   node tools/fp-benchmark.js add --run <run> --repo <owner>/<name> --report <work>/<owner>__<name>.surfaces.json --root <work>/<owner>__<name>
   ```

   `surfaces` exits 1 whenever it reports a finding; that is a result. Exit 2
   means the scan was incomplete, and `add` records it so. If a report is
   empty or not JSON, stop and say which repo. Done when `add` has printed a
   line for every repo in corpus.json.
3. **First pass:** do the [first pass](../README.md#first-pass) on each
   repo's `<work>/<owner>__<name>.surfaces.json`.
4. **A person confirms every new label.** Show them, per repo, each finding
   whose `by` is `agent` or whose `label` is `null`: its id, `path:line`,
   rule, severity, contexts, proposed label and note, and `ceiling`, `triage`
   and `triage_intent` if set. Record their answer as the `label` and set `by`
   to `human`, keeping the other fields. Done when no finding's `by` is `agent`.
5. **Finish** as in [Finishing a run](../README.md#finishing-a-run). The
   description gives the gate line from `results.md` and each false
   positive's rule.
