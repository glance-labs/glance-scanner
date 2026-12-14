# Where writing belongs

Each kind of writing has one home. Put it there, and link to it from anywhere
else rather than copying it.

| Home | Holds | Changes |
|---|---|---|
| `README.md` | What a user needs to install, run and trust the scanner | With the product |
| `docs/claims.md` | Each factual README claim and the test that proves it | With the README |
| `CONTRIBUTING.md` | How to build, test and send a change | With the tooling |
| `docs/DETECTORS.md` | How to write a detector rule | With the rule format |
| `docs/detection-notes.md` | Why each surface rule is shaped as it is: the false positive a constraint prevents, rejected alternatives, measurements, and known misses | With the rules |
| `docs/tool-contracts.md` | How each wrapped tool is started, and which upstream code each claim was checked against | When a wrapped tool upgrades |
| `GLOSSARY.md` | What a term means, free of implementation | When a term is resolved |
| `docs/adr/` | One hard-to-reverse decision, why, and what it rejected | Decision: superseded, never edited. Wording: in place |
| `docs/agents/` | How an agent works in this repo | When the workflow does |
| `docs/gates/` | How the regression gates are run, read and labelled | With the gate tooling |
| `docs/benchmarks/` | How each benchmark is run, and one dated directory of results per run | The method with the scanner; a merged run never |
| `skills/<name>/SKILL.md` | A skill a user's agent runs on the scanner's output, installed with `npx skills add` | With the report format |
| `CHANGELOG.md` | What a release changed for users. No issue or PR refs (`owner/repo#N` or bare `#N`) | The maintainer's; leave it alone |
| Issue | The problem, acceptance, and the investigation behind it | Yes |
| Pull request | Why, what changed, how to verify; the title is the `git log` line | Until merged |
| Code comment | The local why, beside the code it explains. See `docs/agents/comments.md` | With the code |

- **The README is public prose for users:** it never links an ADR or a
  `docs/agents/` page. A claim added there gets its row in `docs/claims.md`.
- **A detail that only explains code goes in a comment beside it:** not in an
  ADR, the glossary or the README. When the why outgrows 3 lines, the evidence
  and alternatives go in `docs/detection-notes.md` or `docs/tool-contracts.md`,
  and the comment points there.

## ADR gates: all three, or skip it

1. **Hard to reverse:** once released, undoing it is costly. A public contract
   such as exit codes or finding identity is the typical case.
2. **Surprising without context:** a reader a year from now will ask why.
3. **Real trade-off:** an alternative was rejected for a reason that still
   matters.

An easy revert, an obvious choice, or no alternative considered means the
writing belongs elsewhere in the map. **Litmus:** if changing it next month
leaves the scanner's architecture and its public contracts the same, it is not
an ADR.

An ADR records the decision. A path, flag or issue number may anchor it.
Keep everything else in its own home:

- how to run, test or reproduce: `CONTRIBUTING.md`
- the investigation, verification runs and blow-by-blow: the issue or PR
- signatures, constant names and output formatting: the code

## Editing an ADR

- **A compaction or a moved path:** edit in place. The decision is unchanged.
- **A changed decision:** a new ADR supersedes it, and the old one is
  deleted. An ADR is complete and current on its own, so nobody spends time
  reading an overturned decision or its obsolete arguments. The successor
  briefs what changed and why, and carries one line:
  `**Supersedes:** [ADR NNNN](<link pinned to a commit>) (removed).`
