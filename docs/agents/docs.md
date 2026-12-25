# Where writing belongs

Each kind of writing has one home. Put it there, and link to it from anywhere
else rather than copying it.

| Home | Holds | Changes |
|---|---|---|
| `README.md` | What a user needs to install, run and trust the scanner | With the product |
| `docs/claims.md` | The README's main promises and the test that proves each | When a pull request adds, changes or drops a promise, on purpose |
| `docs/guides/` | One way to run the scanner, end to end, for a user the README sends there: a page each, such as `docker.md` | With the product |
| `CONTRIBUTING.md` | How to build, test and send a change | With the tooling |
| `docs/DETECTORS.md` | How to write a detector rule | With the rule format |
| `docs/detection-notes.md` | Why each surface rule is shaped as it is: the false positive a constraint prevents, rejected alternatives, measurements, and known misses | With the rules |
| `GLOSSARY.md` | What a term means, free of implementation | When a term is resolved |
| `docs/adr/` | One hard-to-reverse decision, why, and what it rejected | Decision: superseded, never edited. Wording: in place |
| `docs/agents/` | How an agent works in this repo | When the workflow does |
| `docs/gates/` | How the regression gates are run, read and labelled | With the gate tooling |
| `docs/benchmarks/` | How each benchmark is run, and one dated directory of results per run | The method with the scanner; a merged run never |
| `docs/statecharts/` | The TLA+ model of how `scan` reaches its exit code, and the chart `CONTRIBUTING.md` shows | With the exit codes |
| `skills/<name>/SKILL.md` | A skill a user's agent runs on the scanner's output, installed with `npx skills add` | With the report format |
| `CHANGELOG.md` | What a release changes for users. See [The changelog](#the-changelog) | `## Unreleased`: with each change a user notices. A released section: never |
| Issue | The problem, acceptance, and the investigation behind it | Yes |
| Pull request | Why, what changed, how to verify; the title is the `git log` line | Until merged |
| Code comment | The local why, beside the code it explains. See `docs/agents/comments.md` | With the code |

- **The README is public prose for users:** it never links an ADR or a
  `docs/agents/` page. Editing it needs no row in `docs/claims.md`; add one
  only for a new promise a user relies on to trust the scanner.
- **A README section that outgrows a screen becomes a guide:** move it to
  `docs/guides/` and leave the README a sentence and a link.
- **A detail that only explains code goes in a comment beside it:** not in an
  ADR, the glossary or the README. When the why outgrows 3 lines, the evidence
  and alternatives go in `docs/detection-notes.md`,
  and the comment points there.

## The changelog

`CHANGELOG.md` tells a user of the scanner what a release changes for them. It is
not a log of the work. Anyone may add to `## Unreleased`, and the maintainers
review each entry with the pull request.

**Add an entry in the same pull request** when a user of the scanner would notice
the change. When in doubt, leave it out.

| A user would notice | A user would not |
|---|---|
| A scan that reports a different finding, or exits with a different code | A refactor, a rename inside the code |
| A command, flag, config key or output field added, removed or changed | A test, a fixture, CI, a benchmark run |
| Different text in a report, in `--json` or in SARIF | A comment, an ADR, agent docs |
| A fix for a bug they could hit | A dependency bump with no effect on them |

- **Four groups, in this order:** `### Breaking`, `### Changed`, `### Added`,
  `### Fixed`. Add the heading when it is missing. `Breaking` is for a change
  that makes the user do something, a removal included.
- **`### Finding identity` is the one other group:** add it after
  `### Breaking` for an identity change, as
  `docs/adr/0013-finding-identity-is-a-public-contract.md` defines one: a SARIF
  rule id removed, renamed or split, or a change to the default category, the
  driver name or a fingerprint input, among others. Its entry names every
  affected id, so it may run past four lines of detail.
- **An entry is a paragraph that opens with a bold headline:** one sentence that
  stands alone, because the release page shows only the headlines. Then at most
  four lines of detail: what the user sees now, and what to do about it.
- **One entry for one change:** when a later pull request changes something
  that already has an entry under `## Unreleased`, edit that entry.
- **Say what changed for the user, not how:** no module names, and no issue or
  pull request refs (`owner/repo#N` or bare `#N`).
- **Leave the released sections and the version alone.** Releases are the
  maintainer's (`RELEASING.md`).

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
