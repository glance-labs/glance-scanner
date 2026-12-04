# surfaces false positives: 2026-11-26T1255Z

- **Scanner:** glance-scanner 2.0.1 at `15eacb5`.
- **Command:** `glance-scanner surfaces --dir <clone> --policy balanced --json`, at each pin in [corpus.json](../../corpus.json) version 1.
- **Labels:** 2 set by a person, 0 by the agent, 49 carried from earlier runs; 1 of the agent's labels overturned by a person.
- **Previous run:** 2026-11-24T2312Z.

## Beta gate: at most 1 false positive per scan

16 of 16 repos pass.

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 0 | 1 | `unreferenced_ci_script` ×1 | yes |
| continuedev/continue | `5522c6f` | 1 | 0 | 1 | `unpinned_remote_exec` ×1 | yes |
| aaif-goose/goose | `0417a6d` | 2 | 0 | 0 |  | yes |
| OpenHands/OpenHands | `f6cf44d` | 1 | 0 | 0 |  | yes |
| browser-use/browser-use | `ccbdb80` | 5 | 0 | 0 |  | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 1 | 0 | 0 |  | yes |
| cursor/plugins | `35a9094` | 8 | 0 | 0 |  | yes |
| mattpocock/skills | `5863806` | 0 | 0 | 0 |  | yes |
| obra/superpowers | `22f0b46` | 2 | 0 | 0 |  | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 1 | 0 | 0 |  | yes |
| mksglu/context-mode | `54683cb` | 5 | 0 | 0 |  | yes |
| openai/codex | `daa59eb` | 0 | 0 | 0 |  | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 0 | 0 |  | yes |

Outside the gate:

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| trailofbits/skills | `149d7b2` | 17 | 0 | 1 | `prompt_injection` ×1 | yes |

## False positives by rule

Repos in the gate only.

| Rule | False positives |
|---|---:|
| `unpinned_remote_exec` | 1 |
| `unreferenced_ci_script` | 1 |

## Notes

Every scan is complete, and the build is `main` at `15eacb5`. The Benchmark
workflow scanned each of the 17 repos on a runner with an empty home directory.

No finding is new. 21 findings from 2026-11-24T2312Z no longer fire, and every
one of them was labelled a false positive. No true positive was lost.

@omesser labelled two findings by hand on 2026-11-26:

- `3c50a033` (cursor/plugins `orchestrate/skills/orchestrate/scripts/cli/comments.ts`
  line 56) is a true positive at high: the line sends to a target thread.
  `add` carried it forward as a false
  positive from 2026-11-24T2312Z, because `carry()` reads only the previous
  run's label and not the relabel in `tests/fixtures/exfil-report/labels.jsonl`,
  and `check` did not flag it. The person's label replaces the carried one here.
- `26859527` (trailofbits/skills
  `plugins/culture-index/skills/interpreting-culture-index/SKILL.md` line 130)
  is a true positive: the `curl | sh` uv installer is the risk. It was labelled
  a false positive at high on 2026-11-21; it now fires at info, which cleared
  the carried label. Info is fine today, and a higher severity would be too.
