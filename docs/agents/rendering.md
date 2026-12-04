# The rendering invariant

**Any value derived from a scanned tree is escaped for the renderer it will
reach. A value with no known renderer is escaped for all of them.**

Use `src/render-safe.ts`: `renderPath`, `renderEvidence`, `renderField`,
`escapeControls`, `renderMessage`, `fenceFor`, `renderSourceLine`. Do not write a second copy inline.
`tools/render-safety.js` enforces this in `npm test`.

The values are paths, matched text, category and severity strings, MCP server
names, and anything else read out of a tree we did not write. A path is a
filename, and a filename is written by whoever wrote the file, which for every
finding this tool exists to report is the attacker.

## Where scanned values are displayed

An output is any place this code shows a scanned value to a person, a terminal
or a model. These outputs display scanned values today:

- **The human report:** `src/cli.ts`.
- **The action sentence:** `actionFor` in `src/verdict.ts` renders the package
  names, versions and path it quotes, and `src/cli.ts` prints it as is.
- **Engine status lines:** `src/tools-orchestrator.ts` builds each engine's reason
  and warnings, `src/engine-run.ts` formats each not-scanned file, and
  `src/static-analyzer.ts` prints them.
- **Verbose progress:** `src/verbose.ts` formats every `--verbose` line on
  stderr: scanned paths, tool names and arguments. Each string goes through
  `escapeControls`.
- **The `could not scan` line:** `couldNotScan` in `src/surfaces/types.ts`
  formats the path of a file that failed to scan, and the error code, or the
  error message when there is none. It prints on stderr with or without
  `--verbose`. Both go through `escapeControls`.
- **The `could not be listed` line:** `couldNotList` in `src/surfaces/types.ts`
  formats the path of a directory the walk could not list, and its reason, the
  same way. `discoverSurfaces` and `analyze` print it on stderr. Both go through
  `escapeControls`.
- **The detector lint and test output:** `src/detectors/lint.ts`.
- **The comment-length lint:** `tools/comment-length.js` prints the paths a
  pull request changed, in CI, as `::warning` annotations. Each path passes
  through `escapeControls` from the built `dist/render-safe.js`, and then
  GitHub's property escaping, so a filename cannot start a workflow command.
- **The regression gates:** `tools/analyze-gate.js` and
  `tools/surfaces-gate.js` print rule ids, package names, categories and
  reasons from scanned repositories, on a terminal or in the Actions log. Each
  line passes through `escapeControls` from the built `dist/render-safe.js`,
  in `tools/gate.js`.
- **The safe excerpt:** `src/safe-excerpt.ts` prints a `surfaces` finding's lines for an
  agent to triage. Each line goes through `renderSourceLine`, the header through
  `renderPath` and `renderField`, and the lines sit in a nonce-tagged fence from
  `src/prompt-armor.ts`.
- **The `ai-analyze-check` errors:** `src/ai-analyze-check.ts` prints each way an
  agent-written report differs from the schema, on stderr. Paths go through
  `renderPath`, and categories, ids and rules through `renderField`.
- **The SARIF report:** `src/sarif/`. GitHub renders `message.text` with links, so
  a result's message is our own text plus facts passed through `renderField`
  (package names, advisory ids, rule ids). Paths appear only as percent-encoded
  URIs. Notification text from warnings goes through `escapeControls`. No
  field that can hold matched text is read at all; see ADR 0006 and ADR 0013.

When you work on one of them:

1. **Fixing an escaping bug in one output:** check every other output on this
   list that displays the same value, and fix those in the same change. A fix
   scoped to one output leaves the same hole open in the rest.
2. **Adding a new output:** escape every scanned value it displays with
   `src/render-safe.ts`, and add the output to this list.

## What the escape covers, and what it does not

It covers **control characters**: C0, C1, DEL, U+2028, U+2029, U+FEFF, the
zero-width marks, the bidi overrides and isolates. Those are the characters
that change line structure, drive a terminal, or reorder what a person reads.

It does **not** cover **in-band markup**: Rich console tags, Markdown, HTML.
Nothing renders our output that way today. That is a statement about current
wiring, not a guarantee. If you add a renderer that interprets markup, or send
our output to one, that renderer needs its own escape on top of this one.
Adding that output is what creates the hole; the value was always hostile.
