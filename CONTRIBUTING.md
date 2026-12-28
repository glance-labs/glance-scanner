# Contributing to glance-scanner

How to build, test and send a change to `glance-scanner`, then how to add a
detector rule. This file is deliberately **not** in `package.json` `files`, so
it does not ship in the npm tarball and is not part of the product page.
`tests/contributing-not-packed.test.js` checks that against the real `npm pack`
listing.

## Contents

- [Build](#build)
- [Test](#test)
- [The regression gate](#the-regression-gate)
- [Commits and pull request titles](#commits-and-pull-request-titles)
- [Workflows and the actions lockfile](#workflows-and-the-actions-lockfile)
- [Adding a detector rule](#adding-a-detector-rule)
- [How a scan reaches its exit code](#how-a-scan-reaches-its-exit-code)

## Build

CI builds and tests on Node 22.

```
npm ci
npm run build
```

`npm run build` compiles `src/` into `dist/` with `tsc`, validates
`detectors/` into `dist/detectors/bundle.json`, then writes
`dist/.provenance.json`, which records the commit `dist/` was built from. The
tests load `dist/`, so rebuild after every change to `src/`, `detectors/` or
`schema/`.
`dist/` is build output and is never committed.

## Test

```
npm test
```

`npm test` first checks that `dist/` matches the source it claims to be built
from (`npm run check-dist` runs that check on its own), then checks that
values from a scanned tree are escaped for the renderer they reach
(`tools/render-safety.js`), then runs every `tests/**/*.test.js` with
`node --test`, one file at a time, each in its own process. A runner is a
`*.test.js` file; `tests/runner-names.test.js` fails on any other `.js` under
`tests/` outside `fixtures/`, `helpers/` and `opt-in/`. `tests/opt-in/` holds
runners kept out of `npm test`, each with its reason at the top and its own
`npm run` script.

`tests/test_docker.sh` checks the container image, and needs Docker. CI's
`image` job runs it. Locally:
`docker build --build-arg SOURCE_COMMIT="$(git rev-parse HEAD)" -t glance-scanner:ci .`, then
`bash tests/test_docker.sh glance-scanner:ci`. The image has no `.git`, so the build argument is
what puts the commit in `dist/.provenance.json`.

No runner in `npm test` asserts elapsed time: a busy machine would fail it.
A check whose speed is the bug, and that no result can show, goes in
`tests/opt-in/timings.js` (`npm run test:timings`). CI runs it in its own
`timings` arm.

Make temp folders with `tmpDir()` from `tests/helpers/tmp-dir.js`. It names
them `glance-<tag>-*` in the OS temp folder and removes them when the runner
exits, even after a throw or a SIGINT/SIGTERM.

At the end of a local `npm test`, pass or fail, `tools/clean-tmp.js` removes
`glance-*` entries in the temp folder that you own and that nobody has touched
for an hour, such as folders from a run that was killed. A run still in
progress keeps its folders. It skips itself when `CI` is set. Run it by hand
with `npm run clean:tmp`; `--dry-run` lists without removing, and
`--min-age=<minutes>` changes the hour.


`npm run lint` checks formatting and lint rules with [Biome](https://biomejs.dev),
as CI does; `npm run lint:fix` applies the fixes it can. Config: `biome.json`.

`npm run lint:comments` warns on each comment block your branch adds or edits
past 3 lines, compared with `origin/main`; name another base with
`npm run lint:comments -- <base>`. CI runs it on every pull request, and it
never fails the build.

## The regression gate

The `surfaces` gate runs the scanner on pinned public
repositories and fails when a result changes. CI runs it on every pull
request, so a pull request that changes what `scan` reports records the new
result too; how is in [docs/gates/README.md](docs/gates/README.md#procedure).

## Commits and pull request titles

Work on a branch and open a pull request against `main`. CI has to pass.

`main` takes squash merges only, so your commits become one, and the pull
request title is the line that reaches `git log`. Titles follow
[Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>[optional scope]: <description>
```

The types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `ci`, `build`,
`chore` and `revert`. No version is derived from the type. Releases, including
the version in `package.json`, are the maintainer's decision, so leave the
version and the released sections of `CHANGELOG.md` alone.

If a user of the scanner would notice your change, add an entry under
`## Unreleased` in `CHANGELOG.md`: a paragraph that opens with a bold
one-sentence headline, under `### Breaking`, `### Added`, `### Changed` or
`### Fixed`. A refactor, a test or a CI change gets no entry.

- **Pick the type by what the change is for, not by which files it touches:** a
  fix that ships with its documentation is a `fix`, not `docs`.
- **Add a scope only when it narrows something:** such as `detectors`, `cli` or
  `surfaces`.
- **Write the description as an imperative sentence:** capitalized, no full
  stop.
- **Mark a breaking change with `!` before the colon:** `feat(cli)!: ...`, and
  say what breaks.

[`docs/agents/git.md`](docs/agents/git.md) has the full rules and what each
type is for. The [pull request template](.github/pull_request_template.md)
asks for why, what changed and how to verify it.

## Workflows and the actions lockfile

`.github/workflows/actions.lock` pins every action the workflows use, direct
and transitive, to a commit, so a `uses:` line keeps a readable full tag such
as `actions/checkout@v7.0.1`. [gh-actions-lock](https://github.com/github/gh-actions-lock)
writes it; never edit it by hand. Install the version CI pins, the
`EXTENSION_VERSION` in `.github/workflows/actions-lock.yml`, since a newer
release can fail a lockfile an older one passed:

```
gh extension install github/gh-actions-lock --pin "$(sed -n 's/^ *EXTENSION_VERSION: //p' .github/workflows/actions-lock.yml)"
```

- **After adding a workflow or changing a `uses:`:** run `gh actions-lock` and
  commit the lockfile with the workflow. A `uses:` the lockfile does not cover
  keeps that workflow from starting at all.
- **The Actions Lockfile workflow is the check:** `.github/workflows/actions-lock.yml`
  runs `gh actions-lock --verify --fail-on-warning` on every pull request and
  on `main`. `hooks/pre-push` runs the offline `gh actions-lock --verify-local`,
  and skips when `gh` or the extension is missing.
- **Review a lockfile diff like a dependency bump:** each changed `commit:` is
  new code that runs in CI. Dependabot groups the week's minor and patch
  action bumps into one pull request that updates the lockfile too.
- **On a `ref-moved` warning:** a tag now points at a different commit than
  the one locked. Find out why upstream before you take it with
  `gh actions-lock --relock`, and never pass `--accept-moved` in a script or
  workflow.
- **Bump the extension by hand:** Dependabot cannot see `EXTENSION_VERSION`.
  After a bump, reinstall with `gh extension remove actions-lock` and the
  command above.

## Adding a detector rule

A detector rule is a YAML file in a detector package under `detectors/`, with
true-positive and false-positive fixtures beside it. Read
[`docs/DETECTORS.md`](docs/DETECTORS.md) before writing one. It covers the
package layout, a worked example, the rule reference, and how to lint and test
a package:

```
node dist/cli.js detector lint detectors/<name>
node dist/cli.js detector test detectors/<name>
```

A rule that does not fire on at least one true positive and stay silent on at
least one false positive fails its package.

## How a scan reaches its exit code

Every path `scan` can take from its flags to its exit code. A scan that could
not read something never ends in exit 0 or 1 without `--allow-incomplete`.

```mermaid
---
title: "glance-scanner scan: flags to exit code"
---
stateDiagram-v2
  s0: Reading the flags
  s1: Surfaces collected
  s2: Stopped with an error (exit 2)
  s3: Category or rule list printed (exit 0)
  s4: Every surface read and checked
  s5: A found file or directory went unread, said so
  s6: SARIF log cut at 25,000 results, said so
  s7: A config did not parse, said so
  s8: Nothing found to scan
  s9: Report: nothing at or above --fail-on (exit 0)
  s10: Report: scan incomplete (exit 2)
  s11: Report: a finding at or above --fail-on (exit 1)
  s12: Report: nothing found to scan (exit 0)
  [*] --> s0
  s0 --> s1: walk the directory or the --repo clone, or read --inventory
  s0 --> s2: a rejected command line or flag value
  s0 --> s3: --list-categories or --list-rules
  s1 --> s4: every surface reads and parses
  s1 --> s5: a file will not read or links out, or a directory will not list
  s1 --> s6: more than 25,000 results [with --sarif]
  s1 --> s7: a config will not parse
  s1 --> s8: the walk finds nothing
  s4 --> s9: nothing at or above --fail-on
  s5 --> s10: part of the scan did not happen [without --allow-incomplete]
  s4 --> s11: a finding at or above --fail-on
  s6 --> s10: part of the scan did not happen [without --allow-incomplete]
  s5 --> s9: nothing at or above --fail-on [with --allow-incomplete]
  s6 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s5 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s7 --> s10: part of the scan did not happen [without --allow-incomplete]
  s7 --> s9: nothing at or above --fail-on [with --allow-incomplete]
  s7 --> s11: a finding at or above --fail-on [with --allow-incomplete]
  s8 --> s12: the report says nothing was checked
```

The chart is drawn from a TLA+ model that TLC, the TLA+ model checker, verifies,
and the tests replay its paths. A change to how `scan` picks its exit code
updates the model in [`docs/statecharts/`](docs/statecharts/) and this chart in
the same pull request. The rules, what the model leaves out, and how to draw
the chart again are in [`docs/statecharts/`](docs/statecharts/README.md).
