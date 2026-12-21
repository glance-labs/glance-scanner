# Strict, hand-written YAML and JSON Schema subsets instead of dependencies

The scanner parses detector manifests and rule files with its own YAML subset parser (`src/detectors/yaml.ts`), and validates them with its own JSON Schema subset validator (`src/detectors/jsonschema.ts`). It doesn't use the usual libraries, for two reasons.

- **Every runtime dependency is more code to audit.** The tool claims to run locally and upload nothing, and each dependency is more code a reader has to check before believing that. Each subset is small enough to read in one sitting.
- **Rule files are attacker-adjacent input.** A parser that *refuses* anything outside a closed subset is safer than a permissive one. The parser refuses anchors, aliases, tags, merge keys, tabs used for indentation, and multiple documents, each with a line number.

## Scope

The rule covers detector manifests and rule files. It doesn't cover the scanner's config files, `.glance/allow.yml` and the baseline configuration (ADR 0010). Those are read with `js-yaml`, the one YAML package the scanner depends on: the Hermes and goose MCP configs already use it. `src/parsers/config-yaml.ts` reads the text once with js-yaml's `parseEvents`, which throws syntax errors with their line. One pass over those events records where each key and list item starts, so errors about the content name a line too, and refuses anchors, aliases, tags, empty or non-scalar keys and a second document. `constructFromEvents` builds the values from the same events and throws constructor errors such as a duplicate key. It doesn't cover formats other tools own either. Gemini and Pi MCP configs are JSONC those tools own, so `parseMcpConfig` uses `jsonc-parser` instead of a stripper of our own. Codex and Grok keep MCP servers in TOML, and Hermes and goose in YAML, so `parseMcpConfig` reads those with `smol-toml` and `js-yaml`.

## Consequences

The rule format is limited to what these parsers accept. Supporting a new YAML or JSON Schema feature means changing the parser or validator, not bumping a version. Single-quoted scalars are how rule files carry regexes through unchanged.
