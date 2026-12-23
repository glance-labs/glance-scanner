# Matched text is withheld unless asked for

By default, a `surfaces` finding carries a rule, a category, a severity, a path, a line, and an id, but not the text that matched. Adding `--evidence` includes the text, in the human report and in `--json`.

The caller is sometimes an LLM. The text that matched a prompt-injection rule *is* the injection, and putting it into an agent's context delivers the payload the scanner was meant to catch. Withholding it by default makes the safe output the one you get without thinking.

A person who wants to see the text re-runs the scan with `--evidence`.

For `unencrypted_transport`, `--evidence` still includes the matched text, but
the printed URL has a non-empty userinfo, query, or hash masked as `***`, so a token in the URL
is not shown. Finding ids stay keyed on the raw evidence (ADR 0005, ADR 0013).
