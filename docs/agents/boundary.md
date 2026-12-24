# The repo boundary

What must never be committed here, and why. The `pre-push` hook
(`hooks/pre-push`) and the CI workflow (`.github/workflows/ci.yml`)
enforce most of it, both by running `tools/boundary-check.sh`. If either fires,
it is right. Enable the hook in each clone
with `git config core.hooksPath hooks`.

**This repo is PUBLIC and Apache 2.0 licensed.** Everything committed here is world
readable, permanently, including anything later deleted, because the history is
public too. Private material has reached this repo before.

## The three-repo structure

| Repo | Visibility / licence | Holds |
|---|---|---|
| `glance-scanner` | **public**, Apache 2.0 | the `glance-scanner` CLI |
| `glance-guard-private` | separate product | Glance guard: detectors, judge, hook adapter |
| `glance-site` | private | marketing site, build system, `api/` endpoints |

They are separate repos on purpose. Do not recombine them.

## What must never be committed here

- **Guard source:** `src/guard/`, `dist/guard/`, `tests/guard/`, `guard/`. It
  belongs in `glance-guard-private`. If you find it in a working copy of this repo, it
  is a leftover, not the source of truth. The `glance-guard-private` repo is.
- **Internal documents:** specs, handoffs and strategy notes. One of them
  carries the guard's full adversarial corpus, which doubles as a list of attack
  shapes. Keeping that corpus out of this repo is a security decision. Their
  names are not listed here, because an
  enumerated list of private filenames is itself a map.
- **The site:** marketing pages, its build system and its HTTP endpoints all
  live in `glance-site`.
- **Diagnostic HTTP endpoints:** never ship one to a deployed site, in any repo.
  CI refuses tracked paths that look like one (`debug-env`, `debug-test`,
  `/debug-`), except under `tests/fixtures/`: test data quoted from other
  repositories keeps its source path there, and is never served.
- **Build output:** `dist/` is gitignored.

## Adapters

Platform adapters are not in this repository; they were extracted. An adapter
maps one host's layout onto the scanner's inventory: where that host keeps its
MCP configs and skill files, and how it shows a finding to its own agent. The
rules below still apply to any consumer of the scanner.

- **No detection logic:** an adapter discovers paths, runs
  `glance-scanner scan`, and formats the result. Every rule, threshold and
  severity stays in `src/surfaces/`, which is already public and Apache 2.0.
- **No guard material:** no detector, judge, sanitizer or corpus case, whether
  imported, vendored or copied. Blocking is the guard's job. An adapter that
  needs to block belongs in `glance-guard-private`.
- **Fixtures are written fresh:** reaching for an existing attack case to test
  an adapter is how the corpus leaks.

## `docs/agents/`

These pages name this repo and generic workflow only. They never name, link or
summarise private material.

## The licence

The scanner is open source because "runs locally, uploads nothing" is
unverifiable if nobody can read the code. It is Apache 2.0, for the patent grant
and because `NOTICE` keeps the attribution in every copy. `LICENSE` holds the
Apache 2.0 text alone, so tools that detect a licence read it as Apache-2.0.
`NOTICE` holds the copyright line. Releases up to and including 4.1.0 are MIT.
