# Comments

A comment says why. It stays short. It earns every line.

The ceiling is 3 lines per block. This holds for TypeScript in `src/`, the
JavaScript in `tests/` and `tools/`, shell in `hooks/`, and YAML rules. An
exported item keeps a one-line JSDoc summary, so an IDE hover still says what
it is. A file's header may run longer to state the module's contract; the
rules below still apply to every line of it.

## Decide in this order

1. Delete a block that restates what the code does.
2. Delete a sentence that narrates how the code came to be: how the bug was
   found, what the code used to do, the date it was verified. That history
   belongs in the pull request description. Measured evidence, a rejected
   alternative and an accepted miss are rationale, not history: when no doc
   holds them yet, move them into `docs/detection-notes.md`,
   `docs/tool-contracts.md` or an ADR before cutting the comment.
3. Delete a passage that restates a doc. Point at the doc instead:
   `docs/agents/rendering.md` holds the rendering invariant, an ADR holds a
   decision.
4. Keep the remaining why in at most 3 lines, in the present tense.
5. Cite an issue or ADR when the why has a longer story: one sentence plus
   `(ADR 0013)` replaces the paragraph. A number alone is not a why.
   A fixture or test id that pins a regex branch is a pointer of the same kind:
   keep it.

Stop when you do not understand the comment. Leave it alone.

A why may run past 3 lines when it does one of these:

- Makes weird code defensible.
- Names a bound that looks arbitrary.
- Names a rejected alternative a reader would otherwise try again.
- Prices a deliberate shortcut: its ceiling, its cost, and what changes it.

## Security comments

A comment that stops the next reader putting a hole back earns its place:
which input is hostile, and what goes wrong without the guard. Keep it to the
fact. A call to `src/render-safe.ts` needs no comment, because the invariant
is the default. A scanned value that is deliberately not escaped gets one line
saying why, and in `tools/render-safety.js` that reason is the `ALLOW` entry.

## Examples from this repository

The `.claude.json` entry in `src/surfaces/discover.ts` runs ten lines, opening:

```ts
// Claude Code's USER-scope MCP servers. Verified 1 Sep 2026 on a real
// install: top-level `mcpServers`, dict shape, which `parseMcpConfig`
// already reads. Its absence here meant a Claude Code user scanned their
// ...
// NOTE THE PATH, because it is the other half of the defect. This file
```

The date and the defect are history; the dict shape restates the code. The
fact a reader would otherwise break is where the file sits:

```ts
// Claude Code's user-scope servers. It sits at `$HOME/.claude.json`, beside
// `~/.claude/` and not in it, so a scan of `~/.claude` alone misses it.
'.claude.json': 'mcpServers',
```

The header of `src/render-safe.ts` runs 23 lines: why paths are hostile, the
four places the bug appeared, and what the escape does not cover. The first
and last are already in `docs/agents/rendering.md`; the second is history.

```ts
/**
 * Escapes for values read out of a scanned tree, whose author is the attacker.
 * Control characters only, not markup: see docs/agents/rendering.md.
 */
```

This one in `src/cli.ts` already earns its words. It says what the message
must not claim, why, and where the story lives:

```ts
// No input, not no engine. Blaming the engine sent a user to
// install tools that were already installed.
```

## Existing comments

These rules apply to the comments on code you write or change. Leave the
comments on other lines as they are. Trimming untouched comments is its own
comment-only pull request. If a comment exists because the code is unclear,
fix the code in a separate pull request.

`tools/comment-length.js` warns on each block a pull request adds or edits
past 3 lines, as an annotation on the pull request; run it with
`npm run lint:comments -- <base>`. It counts lines that carry text, not a
bare `/**` or `*/`. It skips a file's header, blocks the pull request did not
touch, `tests/fixtures/` and YAML rules, which review still holds to the
ceiling. It never fails a build: a header and the whys above may run longer,
and review decides.
