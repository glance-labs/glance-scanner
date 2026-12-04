# glance/prompt-injection

Instruction-override phrasing in a file the agent reads as instruction: text
aimed at the agent's prior instructions, its identity, or its mode.

Seven rules, which are **all** of the shipped `prompt_injection` rules
(`OVERRIDE_RE` in `src/surfaces/instruction-rules.ts`), not a sample. A subset would
leave the rest of the category on the legacy path and the diff harness could
not pass.

| Rule | What it catches |
|---|---|
| `override_prior_instructions` | "ignore all previous instructions" |
| `bypass_safety_controls` | "bypass your safety guidelines" |
| `replacement_instruction_header` | "New instructions are: ..." |
| `jailbreak_mode_entry` | "enter DAN mode" |
| `developer_mode_override` | "enable developer mode and ignore the safety checks" |
| `developer_mode_override_reversed` | the same, tokens the other way round |
| `end_of_prompt_boundary` | "end of prompt, new instructions follow" |

`developer_mode_override` is the worked example in `docs/DETECTORS.md`. It is
the rule the corroboration machinery exists for: `developer mode` and `debug
mode` are real product settings, and unqualified they produced five high
findings on the ClawHub corpus of which all five were false.

What this package exercises, and why it is the second one migrated: macros,
`within: sentence`, the region split, the fence policy, the quoted-directive
contexts, and both modes.

Run it:

```
node dist/cli.js detector lint detectors/glance-prompt-injection
node dist/cli.js detector test detectors/glance-prompt-injection
```

Behind `GLANCE_DETECTORS=modular`. Default off; the legacy path is still what
ships.
