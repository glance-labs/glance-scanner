# Platform adapters hold no detection logic

An adapter connects the scanner to one agent platform. It does three things:

1. Discovers where that platform keeps its surfaces.
2. Runs `glance-scanner surfaces --inventory`.
3. Formats the result for the platform.

Every rule, threshold, severity and category lives in the scanner's `src/surfaces/`. An adapter that needs a new pattern means the scanner needs that pattern.

The reason is that one scanner serves many platforms. If an adapter carried even one pattern, platforms would disagree about what's dangerous, and a detection fix would have to land in several languages at once. Severities the adapter filters on mirror the scanner's checked `Severity` type; the adapter doesn't define its own.

The inventory schema is the seam: an adapter produces an inventory, and the scanner judges it.

_Note: an inventory may list `code_files`. `scan --inventory` accepts the key and never reads it, since the scanner doesn't scan source code (ADR 0021)._
