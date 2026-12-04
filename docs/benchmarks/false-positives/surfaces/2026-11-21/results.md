# surfaces false positives: 2026-11-21

- **Scanner:** glance-scanner 2.0.1 at `47a66b8`.
- **Command:** `glance-scanner surfaces --dir <clone> --policy balanced --json`, at each pin in [corpus.json](../../corpus.json) version 1.
- **Labels:** 28 set by a person, 0 by the agent, 0 carried from earlier runs; 2 of the agent's labels overturned by a person.
- **Previous run:** none.

## Beta gate: at most 1 false positive per scan

14 of 16 repos pass.

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 2 | 1 | `unreferenced_ci_script` ×1 | yes |
| continuedev/continue | `5522c6f` | 1 | 1 | 1 | `unpinned_remote_exec` ×1 | yes |
| aaif-goose/goose | `0417a6d` | 2 | 2 | 1 | `fenced_directive` ×1 | yes |
| OpenHands/OpenHands | `f6cf44d` | 3 | 3 | 2 | `fenced_directive` ×1, `hidden_instruction` ×1 | no |
| browser-use/browser-use | `ccbdb80` | 2 | 2 | 1 | `fenced_directive` ×1 | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 1 | 1 | 0 |  | yes |
| cursor/plugins | `35a9094` | 4 | 4 | 0 |  | yes |
| mattpocock/skills | `5863806` | 0 | 0 | 0 |  | yes |
| obra/superpowers | `22f0b46` | 0 | 0 | 0 |  | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 4 | 4 | 2 | `autorun_agent_rule` ×1, `fenced_directive` ×1 | no |
| mksglu/context-mode | `54683cb` | 0 | 0 | 0 |  | yes |
| openai/codex | `daa59eb` | 0 | 0 | 0 |  | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 6 | 0 |  | yes |

Outside the gate:

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| trailofbits/skills | `149d7b2` | 3 | 3 | 1 | `piped_remote_shell` ×1 | yes |

## False positives by rule

Repos in the gate only.

| Rule | False positives |
|---|---:|
| `fenced_directive` | 4 |
| `autorun_agent_rule` | 1 |
| `hidden_instruction` | 1 |
| `unpinned_remote_exec` | 1 |
| `unreferenced_ci_script` | 1 |

## Notes

- Incomplete scans: none. Every report lists nothing it could not scan.
- `Aider-AI/aider` scanned 0 files, so its 0 findings mean nothing was found to scan, not a clean result.
- All 28 labels are confirmed by a person. The first 4 were the findings the agent left as `needs_human`. The remaining 24 were confirmed in a comment.
- 1 agent label overturned: `cline/cline` c66d6d1b (`unreferenced_ci_script`) is a false positive; the agent had called it a true positive. The file is invoked via `python -m coverage_check`.
- `OpenHands/OpenHands` fails the gate with 2 false positives, both confirmed: c46ae327 (`hidden_instruction`) and 45850040 (`fenced_directive`).

`5ce33624` (wshobson/agents `000-project-conventions.mdc` line 19) was a true positive; @omesser overturned it on 2026-11-25: the line names `make generate-all` as how a plugin PR regenerates files, not a step for the agent to run.
