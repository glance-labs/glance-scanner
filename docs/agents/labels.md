# Labels

Apply these when you create an issue, open a pull request, or take one over.
`gh label list --repo glance-labs/glance-scanner` is the tracker.
Update this file when you add or remove a label.

Triage names are in `docs/agents/triage-labels.md`. Status and milestone live
on the board, not in labels: see `docs/agents/issue-tracker.md`.

## How to apply

1. Add each label that matches. `gh issue edit <n> --add-label` on an issue,
   `gh pr edit <n> --add-label` on a pull request, both with
   `--repo glance-labs/glance-scanner`.
2. Copy the issue's type and area labels to the pull request that closes it.
   Add any label the diff matches that the issue lacks.
3. A pull request takes type and area labels only.
4. Use a name from this file. A skill may still use a name it documents, such
   as `wayfinder:map`. Create a label only when the user asks, and add its row
   here.

Done when every matching label is on the item.

## Issues only

Triage: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`,
`wontfix`.

| Label | When |
|---|---|
| `question` | A decision or answer is needed before work. May sit with `needs-info`. |
| `suggestion` | A proposal, not yet a decision. |
| `good first issue` | A newcomer can take the issue. |
| `help wanted` | The issue needs extra attention. |
| `umbrella` | The issue links its child issues or pull requests. |
| `main-bypass` | Set by `.github/workflows/main-guard.yml` on a commit that reached `main` without a pull request. Leave it to the workflow. |

## Issues and pull requests

Type: one per item.

| Label | When |
|---|---|
| `bug` | A `fix`. Shipped behavior misbehaves. |
| `enhancement` | A `feat`. A new capability. |
| `documentation` | Documentation, including comment-only changes. |
| `testing` | The change is tests or verification scenarios. Tests inside a behavior change take that behavior's label. |
| `maintenance` | Dependency or tooling upkeep. Includes a `build` or `ci` change of that kind, and a dependency bump. |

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
| `surfaces` | The `surfaces` command: its rules, categories and findings, in `src/surfaces/`. A skill in a scanned tree is a `surfaces` matter, not `skills`. |
| `analyze` | The `analyze` command: the semgrep, `npm audit` and package denylist runs it wraps, `rules/`, and its categories and findings. |
| `skills` | A skill this repo ships in `skills/`, or `ai-analyze-check`. Add `surfaces` or `analyze` when the change follows that command's report. |
| `comments-only` | A pull request whose diff changes only code comments, such as trimming existing ones (`docs/agents/comments.md`). Add it beside `documentation`. |

Closing:

| Label | When |
|---|---|
| `duplicate` | Close it. Name the surviving item in the close comment. |
| `invalid` | Close it. It is not a real defect or change. |

Dependabot sets `dependencies`, `github_actions` and `javascript` on its own
pull requests. Add `maintenance` beside them.
