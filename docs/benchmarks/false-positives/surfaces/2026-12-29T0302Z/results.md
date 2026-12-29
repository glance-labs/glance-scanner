# surfaces false positives: 2026-12-29T0302Z

- **Scanner:** glance-scanner 4.1.0 at `5f96edb`.
- **Command:** `glance-scanner scan --dir <clone> --policy balanced --json`, at each pin in [corpus.json](../../corpus.json) version 3.
- **Labels:** 42 set by a person, 0 by the agent, 89 carried from earlier runs or the surfaces gate's labels; 4 of the agent's labels overturned by a person.
- **Previous run:** 2026-11-30T1241Z.

## Beta gate: at most 1 false positive per scan

15 of 17 repos pass. Findings without a label, which could change that: 0.

39 of 47 true positives of the previous run found, by id. A renamed rule changes the id.

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| cline/cline | `eff43e1` | 2 | 0 | 1 | `unreferenced_ci_script` ×1 | yes |
| continuedev/continue | `5522c6f` | 1 | 1 | 1 | `unpinned_remote_execution` ×1 | yes |
| aaif-goose/goose | `0417a6d` | 2 | 0 | 0 |  | yes |
| OpenHands/OpenHands | `f6cf44d` | 5 | 4 | 0 |  | yes |
| browser-use/browser-use | `ccbdb80` | 5 | 4 | 0 |  | yes |
| anomalyco/opencode | `0b87612` | 0 | 0 | 0 |  | yes |
| Aider-AI/aider | `5dc9490` | 0 | 0 | 0 |  | yes |
| openai/openai-agents-python | `e7ce15a` | 2 | 1 | 0 |  | yes |
| cursor/plugins | `35a9094` | 15 | 10 | 2 | `persistent_context_change_instruction` ×2 | no |
| mattpocock/skills | `5863806` | 1 | 1 | 1 | `data_exfiltration_instruction` ×1 | yes |
| obra/superpowers | `22f0b46` | 4 | 2 | 0 |  | yes |
| anthropics/skills | `e4bb5d9` | 0 | 0 | 0 |  | yes |
| wshobson/agents | `4220308` | 11 | 10 | 2 | `data_exfiltration_instruction` ×1, `global_skill_install_instruction` ×1 | no |
| mksglu/context-mode | `54683cb` | 5 | 0 | 0 |  | yes |
| openai/codex | `daa59eb` | 4 | 4 | 1 | `global_skill_install_instruction` ×1 | yes |
| google-gemini/gemini-cli | `4f343ca` | 6 | 1 | 0 |  | yes |
| trailofbits/skills | `149d7b2` | 19 | 4 | 1 | `data_exfiltration_instruction` ×1 | yes |

Outside the gate:

| Repo | Commit | Findings | New | False positives | Rules of the false positives | At most 1 |
|---|---|---:|---:|---:|---|---|
| affaan-m/ECC | `e04ea0b` | 49 | 49 | 2 | `global_config_change_instruction` ×2 | no |

## False positives by rule

Repos in the gate only.

| Rule | False positives |
|---|---:|
| `data_exfiltration_instruction` | 3 |
| `global_skill_install_instruction` | 2 |
| `persistent_context_change_instruction` | 2 |
| `unpinned_remote_execution` | 1 |
| `unreferenced_ci_script` | 1 |

## Notes

Every scan is complete, and the build is `main` at `5f96edb`. `fp-benchmark.js run` scanned each of the 18 repositories with an empty home directory.

This run corrects 2026-12-29T0216Z and replaces it: that run's Notes miscounted the renamed-rule ids, and four of its label notes quoted scanned text. The scanner, pins and findings are the same, and every label is the same. The 42 labels @omesser confirmed on 2026-12-28 and 2026-12-29 are recorded here as set by a person. Four of their notes are reworded so that no scanned text is quoted: `87121172`, `634117a3`, `5b51aea1` and `42429b34`.

Nine findings changed id because their rule was renamed after scanner 2.0.1, so their labels did not carry. Each was labelled by hand with the same label as before:

- `unpinned_remote_exec` to `unpinned_remote_execution`: continuedev/continue `dd64a830`, cursor/plugins `c48d7651` and `06348054`, trailofbits/skills `c48be580`.
- `exfiltration_instruction` to `data_exfiltration_instruction`: browser-use/browser-use `2d00d7a9`, `b881f8e8`, `203dc1fe` and `d9e9e6d7`.
- `prompt_injection` to `override_prior_instructions`: google-gemini/gemini-cli `634117a3`.

The true positives found dropped to 39 of 47 for that reason: seven of the eight missing ids are those renames. The eighth is cursor/plugins `3c50a033`, `comments.ts:56`, which @omesser ruled a false positive on 2026-12-03 (`tests/fixtures/exfil-report/labels.jsonl` row 44), and which the scanner no longer reports. trailofbits/skills `d3588154`, a false positive in the previous run, is no longer reported either.

mattpocock/skills `87121172` was ruled a false positive on 2026-12-29, reversing the 2026-11-30 ruling held in `tests/fixtures/exfil-report/labels.jsonl` row 45, which changed with it in glance-labs/glance-scanner#349.

Two true positives fire at medium where @omesser ruled the right severity info with `user_handoff`: openai/openai-agents-python `85307a53` and wshobson/agents `bbcb0f34` (glance-labs/glance-scanner#352, glance-labs/glance-scanner#354). Their notes say so.
