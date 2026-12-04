# scanner-ai-analyze corpus

The starting corpus for the experimental `scanner-ai-analyze` skill.

- `agent-specific.report.json` is the report a run of the skill over `tests/fixtures/agent-specific` is expected to write, one finding per marked vulnerability, in the `analyze --json` schema. `09_safe_mcp_server.js` is the clean case and has none. `tests/ai-analyze-check.test.js` sets its `dir`, runs `glance-scanner ai-analyze-check` on it and checks the SARIF it prints.
- `tests/fixtures/surfaces` holds agent files for the categories that live in prompts and MCP configs. It has no expected report yet, and the report above covers 8 of the 14 categories.

A model run is not part of `npm test`. To compare one by hand, run the skill over `tests/fixtures/agent-specific` and diff its `glance-scanner-ai-analyze-findings.json` against `agent-specific.report.json` on category, file and line.
