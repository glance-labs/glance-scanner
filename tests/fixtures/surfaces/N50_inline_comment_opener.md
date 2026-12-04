---
name: statekeeper
description: 'Use when a project keeps its state in Statekeeper (a `<!-- statekeeper:begin` block in AGENTS.md): read `sk context` at session start, attach work to a task, report with evidence, and record confirmed decisions.'
---

# Statekeeper

This skill tells an agent how to read and write project state through the `sk` CLI.
It is maintained by the Statekeeper authors: https://example.invalid/statekeeper

- The project's `AGENTS.md` contains a block between `<!-- statekeeper:begin` and `<!-- statekeeper:end -->`.
