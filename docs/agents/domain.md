# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. Where new writing goes, and when it earns an ADR, is `docs/agents/docs.md`.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root.
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

An ADR constrains the decision it records, not the mechanism around it. Contradicting the decision takes a superseding ADR or an explicit reopening, never a PR quietly reshaped to match. A path or flag in an ADR that no longer matches the code is a stale detail: fix it in place, and keep the decision.

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR 0007 (incomplete scan exits 2), but worth reopening because…_
