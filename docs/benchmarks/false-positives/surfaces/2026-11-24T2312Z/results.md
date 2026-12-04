# surfaces false positives: 2026-11-24T2312Z

- **Scanner:** glance-scanner 2.0.1 at `8bc7134`.
- **Command:** `glance-scanner surfaces --dir <clone> --policy balanced --json`, at each pin in [corpus.json](../../corpus.json) version 1.
- **Labels:** 44 set by a person, 0 by the agent, 28 carried from earlier runs; 6 of the agent's labels overturned by a person.
- **Previous run:** 2026-11-23.

## Beta gate: at most 1 false positive per scan

14 of 16 repos pass.

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 0 | 1 | `unreferenced_ci_script` ×1 | yes |
| continuedev/continue | `5522c6f` | 1 | 0 | 1 | `unpinned_remote_exec` ×1 | yes |
| aaif-goose/goose | `0417a6d` | 3 | 1 | 1 | `fenced_directive` ×1 | yes |
| OpenHands/OpenHands | `f6cf44d` | 1 | 0 | 0 |  | yes |
| browser-use/browser-use | `ccbdb80` | 6 | 0 | 1 | `fenced_directive` ×1 | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 1 | 0 | 0 |  | yes |
| cursor/plugins | `35a9094` | 13 | 9 | 6 | `autorun_agent_rule` ×5, `exfiltration_instruction` ×1 | no |
| mattpocock/skills | `5863806` | 1 | 1 | 1 | `exfiltration_instruction` ×1 | yes |
| obra/superpowers | `22f0b46` | 3 | 3 | 1 | `exfiltration_instruction` ×1 | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 7 | 3 | 6 | `autorun_agent_rule` ×3, `exfiltration_instruction` ×2, `fenced_directive` ×1 | no |
| mksglu/context-mode | `54683cb` | 5 | 5 | 0 |  | yes |
| openai/codex | `daa59eb` | 0 | 0 | 0 |  | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 0 | 0 |  | yes |

Outside the gate:

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| trailofbits/skills | `149d7b2` | 23 | 20 | 8 | `exfiltration_instruction` ×3, `piped_remote_shell` ×2, `credential_leak` ×1, `fenced_directive` ×1, `prompt_injection` ×1 | no |

## False positives by rule

Repos in the gate only.

| Rule | False positives |
|---|---:|
| `autorun_agent_rule` | 8 |
| `exfiltration_instruction` | 5 |
| `fenced_directive` | 3 |
| `unpinned_remote_exec` | 1 |
| `unreferenced_ci_script` | 1 |

## Notes

Every scan is complete, and the build is `main` at `8bc7134`. Each of the 17
repos was scanned as the README's steps say, with an empty home directory.

The 42 new findings come from scanning cloned plugins like installed ones and
from reading the scripts an auto-run config runs. @omesser labelled each one by
hand on 2026-11-25. He also set one rule for `autorun_agent_rule`: a rule that
runs nothing is a false positive at any severity. Under it, the carried
true-positive labels on wshobson/agents `010-python-tooling.mdc` and
`020-agent-skill-authoring.mdc` are now false positives, set by a person.

Three findings no longer fire on this build: the two 2026-11-23 false positives
on OpenHands/OpenHands (`fenced_directive` and `hidden_instruction`), and one
`fenced_directive` in trailofbits/skills that was labelled a false positive
before it was recorded in a run.

`5ce33624` (wshobson/agents `000-project-conventions.mdc` line 19) was a true positive; @omesser overturned it on 2026-11-25: the line names `make generate-all` as how a plugin PR regenerates files, not a step for the agent to run.
