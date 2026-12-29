# Labelled `credential_exfiltration_instruction` and `data_exfiltration_instruction` findings

`labels.jsonl` holds one row per finding @omesser labelled by hand
(`source: human`, 48 rows, 9 true positives), plus findings the
discovery benchmark gave since (`source: bench`). `corpus/<repo>/<path>` is an
excerpt of that file: the paragraph around the finding, widened until scanning
the excerpt gives the same outcome as scanning the whole file. The
`cursor__plugins/orchestrate` excerpt also keeps a stub of
`.cursor-plugin/plugin.json` trimmed to `name`, because discovery only feeds
`comments.ts` when that file is present. `line` is the line in the source
file, `at` the line in the excerpt. A true positive's `human_severity` is the
severity it must fire at; a false positive with `expect: silent` must stay
silent. `discovered: false` marks a true positive in a file discovery does not
feed the rule, so `fp-benchmark check` does not expect a run to find it. `note`
is the labeller's.

Read by `tests/exfil-report.test.js` (every row),
`tests/exfil-report-sweep.test.js` (the repos, walked by real discovery) and
`tools/fp-benchmark.js check` (the human rows). The
benchmark runs are `docs/benchmarks/false-positives/surfaces/2026-11-23/` and
`docs/benchmarks/false-positives/surfaces/2026-11-24T2312Z/` (row 44). Row 44, a CLI option's help string, was ruled a
false positive by @omesser. Rows 45, 47 and 48 were ruled
by @omesser on 2026-11-30: rows 47 and 48, the trailofbits/skills YARA uploads, are true positives at
medium. Row 45 (known false positive 89e14e78) was ruled a true positive at medium that day, and a false
positive on 2026-12-29: "them" is the user the prototype is built for. The scanner still reports it, so
its `expect` is `fires` and the fp-benchmark's label holds it (ADR 0016). Row 46 (d8199466) was
ruled on 2026-12-03: "team repository" is a clear destination, so it is a true positive at medium. A row's `rule_severity` is what ADR 0015 reports when
it caps an unclear destination below the label's severity.

## Provenance and licence

Short excerpts, quoted for testing, from public repositories at the commits
pinned in `docs/benchmarks/false-positives/corpus.json`, and for
`affaan-m__ECC`, the pin in `tests/surfaces-gate/corpus.json`. Each remains under
its repository's licence and copyright; sources and licence texts are in
[`THIRD_PARTY_NOTICES.md`](../../../THIRD_PARTY_NOTICES.md).

The `trailofbits__skills` excerpts (CC BY-SA 4.0) hold only the labelled
sentence, not the text around it.

`synthetic/` holds rows 33 and 34: files written from scratch that reproduce the
labelled case, because the original source's licence does not allow
redistribution here. `line` equals `at` for these rows.
