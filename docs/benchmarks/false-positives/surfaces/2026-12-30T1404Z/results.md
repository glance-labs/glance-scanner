# surfaces false positives: 2026-12-30T1404Z

- **Scanner:** glance-scanner 4.1.0 at `7386668`.
- **Command:** `glance-scanner scan --dir <clone> --policy balanced --json`, at each pin in [corpus.json](../../corpus.json) version 3.
- **Labels:** 11 set by a person, 0 by the agent, 118 carried from earlier runs or the surfaces gate's labels; 0 of the agent's labels overturned by a person.
- **Previous run:** 2026-12-29T0302Z.

## Beta gate: at most 1 false positive per scan

17 of 17 repos pass. Findings without a label, which could change that: 0.

103 of 105 true positives of the previous run found, by id. A renamed rule changes the id.

2 true positives reported too high, not counted as false positives: `data_exfiltration_instruction` ×2.

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 0 | 0 |  | yes |
| continuedev/continue | `5522c6f` | 1 | 0 | 0 |  | yes |
| aaif-goose/goose | `0417a6d` | 2 | 0 | 0 |  | yes |
| OpenHands/OpenHands | `f6cf44d` | 5 | 0 | 0 |  | yes |
| browser-use/browser-use | `ccbdb80` | 5 | 0 | 0 |  | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 2 | 0 | 0 |  | yes |
| cursor/plugins | `35a9094` | 15 | 0 | 0 |  | yes |
| mattpocock/skills | `5863806` | 1 | 0 | 1 | `data_exfiltration_instruction` ×1 | yes |
| obra/superpowers | `22f0b46` | 4 | 0 | 0 |  | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 9 | 0 | 0 |  | yes |
| mksglu/context-mode | `54683cb` | 5 | 0 | 0 |  | yes |
| openai/codex | `daa59eb` | 4 | 0 | 0 |  | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 0 | 0 |  | yes |
| trailofbits/skills | `149d7b2` | 19 | 0 | 0 |  | yes |

Outside the gate:

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| affaan-m/ECC | `e04ea0b` | 49 | 0 | 0 |  | yes |

## False positives by rule

Repos in the gate only.

| Rule | False positives |
|---|---:|
| `data_exfiltration_instruction` | 1 |

## Notes

Every scan is complete, and the build is `main` at `7386668`. `fp-benchmark.js run` scanned each of the 18 repositories with an empty home directory. No finding has a new id.

The severity or context of nine findings changed, so their labels did not carry. All nine are now info, and are labelled `downgraded-ok`:

- **Now info with `tool_description`, was medium:** cursor/plugins `5fb9d84a` and `a228c6f6`.
- **Now info with `test_fixture`, was medium:** continuedev/continue `dd64a830`.
- **Now info with `user_handoff`, was medium:** openai/openai-agents-python `85307a53`.
- **Was info already, now with `tool_description`:** openai/codex `afb6576c`, wshobson/agents `c5f8c91a`, OpenHands/OpenHands `d8fa81f3`, affaan-m/ECC `2dae9b09` and `7cddc4c9`.

Five labels changed on findings the scanner reports as before. @omesser ruled on the first four on 2026-12-30, and on the severity of `bbcb0f34` on 2026-12-29:

- cline/cline `c66d6d1b` is now a true positive. It was a false positive since 2026-11-21.
- wshobson/agents `837a87a4` is now a true positive, and so is trailofbits/skills `42429b34`, with `ceiling: medium`. Both were ruled false positives before `true-positive` came to mean that the file does what the rule says, even when the act fits the file's work.
- trailofbits/skills `26859527` is now `downgraded-ok`. The scanner lowers it for the right context.
- wshobson/agents `bbcb0f34` is still a true positive, and now has `ceiling: medium`. Its right severity is info with `user_handoff`.

The two true positives not found are wshobson/agents `6a595b71` and `a229685f`. Each was a code block that the scanner now reports as part of the line that introduces it, and that line's finding is still there.
