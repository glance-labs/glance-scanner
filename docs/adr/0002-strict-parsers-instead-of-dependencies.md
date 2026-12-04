# Strict, hand-written YAML and JSON Schema subsets instead of dependencies

The scanner parses detector manifests and rule files with its own YAML subset parser (`src/detectors/yaml.ts`), and validates them with its own JSON Schema subset validator (`src/detectors/jsonschema.ts`). It doesn't use the usual libraries, for two reasons.

- **Every runtime dependency is more code to audit.** The tool claims to run locally and upload nothing, and each dependency is more code a reader has to check before believing that. Each subset is small enough to read in one sitting.
- **Rule files are attacker-adjacent input.** A parser that *refuses* anything outside a closed subset is safer than a permissive one. The parser refuses anchors, aliases, tags, merge keys, tabs used for indentation, and multiple documents, each with a line number.

## Scope

The rule covers detector manifests and rule files. It doesn't cover the scanner's config files, `.glance/allow.yml` and the baseline configuration (ADR 0010). Those are read with `js-yaml`, the one YAML package the scanner depends on: the lockfile reader and the Hermes and goose MCP configs already use it, and the `yaml` package was about 100 times slower on a large `pnpm-lock.yaml` (14 s against 0.16 s for 3.3 MB), so it could not replace js-yaml there. `src/parsers/config-yaml.ts` reads the text once with js-yaml's `parseEvents`, which throws syntax errors with their line. One pass over those events records where each key and list item starts, so errors about the content name a line too, and refuses anchors, aliases, tags, empty or non-scalar keys and a second document. `constructFromEvents` builds the values from the same events and throws constructor errors such as a duplicate key. It doesn't cover formats other tools own either. Lockfiles belong to npm, Yarn, pnpm and Bun, and they change whenever those tools do, so `src/package-denylist.ts` reads them with each format's own parser. Gemini and Pi MCP configs are JSONC those tools own, so `parseMcpConfig` uses the same `jsonc-parser` as `bun.lock` instead of a second stripper. Codex and Grok keep MCP servers in TOML, and Hermes and goose in YAML, so `parseMcpConfig` reads those with `smol-toml` and `js-yaml`. For a lockfile, refusing what a reader doesn't understand means skipping packages, not keeping a bad rule out. A hand-written lockfile reader also falls behind without anyone noticing: pnpm 10 writes two YAML documents into one `pnpm-lock.yaml`, which the strict parser refuses by design.

## Consequences

The rule format is limited to what these parsers accept. Supporting a new YAML or JSON Schema feature means changing the parser or validator, not bumping a version. Single-quoted scalars are how rule files carry regexes through unchanged.
