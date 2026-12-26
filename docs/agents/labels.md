# Labels

Apply these when you create an issue, open a pull request, or take one over.
`gh label list --repo glance-labs/glance-scanner` is the tracker.
Update this file when you add or remove a label.

Triage names are in `docs/agents/triage-labels.md`. Status lives on
the board, not in labels: see `docs/agents/issue-tracker.md`.

## How to apply

1. Add each label that matches. `gh issue edit <n> --add-label` on an issue,
   `gh pr edit <n> --add-label` on a pull request, both with
   `--repo glance-labs/glance-scanner`.
2. Copy the issue's type and area labels to the pull request that closes it.
   Add any label the diff matches that the issue lacks.
3. Put one of `p0`, `p1`, `p2`, `p3` on an issue once it is triaged.
4. A pull request takes type and area labels only.
5. Use a name from this file. A skill may still use a name it documents, such
   as `wayfinder:map`. Create a label only when the user asks, and add its row
   here.

Done when every matching label is on the item.

## Issues only

Triage: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`,
`wontfix`.

Priority: one per issue.

| Label | When |
|---|---|
| `p0` | Drop everything: broken for users, or blocking |
| `p1` | Next up: the default for work that should happen |
| `p2` | Eventually: real, but nothing waits on it |
| `p3` | Below `p2` |

Other labels:

| Label | When |
|---|---|
| `question` | A decision or answer is needed before work. May sit with `needs-info`. |
| `suggestion` | A proposal, not yet a decision. |
| `good first issue` | A newcomer can take the issue. |
| `help wanted` | The issue needs extra attention. |
| `umbrella` | The issue links its child issues or pull requests. |

## Issues and pull requests

Type: one per item.

| Label | When |
|---|---|
| `bug` | A `fix`. Shipped behavior misbehaves. |
| `enhancement` | A `feat`. A new capability. |
| `documentation` | Documentation, including comment-only changes. |
| `testing` | The change is tests or verification scenarios. Tests inside a behavior change take that behavior's label. |
| `maintenance` | Dependency or tooling upkeep. Includes a `build` or `ci` change of that kind, and a dependency bump. |
| `refactor` | A `refactor`. Code restructured, behavior unchanged. |

Area: any that match.

| Label | When |
|---|---|
| `security` | A security issue, finding or fix in the scanner itself, not in a scanned tree. |
| `false-positive` | A rule fires on content that is not a finding. |
| `measurement` | Counts, ratios, and what a number in a report actually measures. |
| `corpus` | Running or changing a test corpus, and the numbers it gives. |
| `research` | An investigation whose outcome is a finding, not a change. |
| `performance` | Scan time, CPU or memory: a slow scan reported, or a `perf` change. |
| `guard` | A report about Glance guard behavior that arrived here. Move it to `glance-labs/glance-guard-private`. |
| `accessibility` | A barrier for people with disabilities. |
| `surfaces` | The `scan` command and its surfaces report: its rules, categories and findings, in `src/surfaces/`. A skill in a scanned tree is a `surfaces` matter, not `skills`. |
| `skills` | A skill this repo ships in `skills/`, or `ai-analyze-check`. Add `surfaces` when the change follows the surfaces report. |
| `comments-only` | A pull request whose diff changes only code comments, such as trimming existing ones (`docs/agents/comments.md`). Add it beside `documentation`. |

Closing:

| Label | When |
|---|---|
| `duplicate` | Close it. Name the surviving item in the close comment. |
| `invalid` | Close it. It is not a real defect or change. |

Dependabot sets `dependencies`, `github_actions` and `javascript` on its own
pull requests. Add `maintenance` beside them.
