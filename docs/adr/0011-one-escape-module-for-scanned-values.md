# Every value from a scanned tree goes through one escaping module

Any value derived from a scanned tree is escaped for the renderer it will reach, and a value with no known renderer is escaped for all of them. That includes:
- paths
- matched text
- category strings
- MCP server names

A filename is written by whoever wrote the file, and for every finding this tool exists to report, that's the attacker.

The escaping lives in one module, `src/render-safe.ts`, and isn't copied inline anywhere. `tools/render-safety.js` enforces that in `npm test`. One implementation means one place to fix, and a renderer added later inherits the escape instead of reinventing it.

`docs/agents/rendering.md` lists every output that displays scanned values, and says what the escape doesn't cover.
