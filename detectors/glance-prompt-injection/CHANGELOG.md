# Changelog

## 1.1.0

Five rules hold the seven patterns, and find what the seven rules found before.
`replacement_instruction_header` is part of `override_prior_instructions`, and
`developer_mode_override_reversed` is part of `developer_mode_override`.
The detector declares the one category `prompt_injection`. A `fenced` block
sets a severity and no category, and a directive in code has the context
`in_code`.

## 1.0.0

First release. All seven `prompt_injection` rules migrated from
`OVERRIDE_RE` in `src/surfaces/prompt-rules.ts` with no change to what they
find, proven by `tests/detectors/diff.js`.
