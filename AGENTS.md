# glance-scanner

The `glance-scanner` CLI. Public and Apache 2.0 licensed.

## Which repository this is

This is `glance-labs/glance-scanner`. Before acting on an issue number,
resolve it here and check that its title matches the task. Name the repo and
branch in the first line of every report. See `docs/agents/issue-tracker.md`.

## The boundary

Three repos, separate on purpose: this one (public, Apache 2.0 scanner),
`glance-guard-private` and `glance-site`. Guard source, internal documents, the site,
diagnostic HTTP endpoints and build output must never be committed here.
Platform adapters are not in this repository; they were extracted. An adapter
holds no detection logic and no guard material. `hooks/pre-push` and
`.github/workflows/ci.yml` enforce it; if either fires, it is right. Read
`docs/agents/boundary.md` before committing.

## The rendering invariant

**Any value derived from a scanned tree is escaped for the renderer it will
reach. A value with no known renderer is escaped for all of them.** Use
`src/render-safe.ts`; never a second copy inline. Enforced by
`tools/render-safety.js` in `npm test`. See `docs/agents/rendering.md` for why,
and for what the escape does not cover.

## Detection changes

Detection is approximate and stays that way. Coming up with new attack shapes
and false positives is good. Before one changes detection code, weigh it
against what the change does to the code: a real case from an issue or a real
scan outweighs a synthetic one. When review cycles start going in circles, stop
inventing false positives. Read
`docs/adr/0024-detection-is-approximate-and-real-cases-outweigh-invented-ones.md`.

## Comments

A comment says why, in at most 3 lines; history goes in the pull request.
Applies to code you write or change. See `docs/agents/comments.md`.

## Lint and format

Biome is the only linter and formatter; CI runs `npm run lint`. Run
`npm run lint:fix` before committing. Fixtures are excluded and stay as they are.

## Git

Treat `main` as protected: changes reach it only through pull requests that
pass CI, merged by squash. Never force-push or rewrite pushed history unless
the user explicitly asks. One session per working copy, a branch per task. See
`docs/agents/git.md`.

## Workflows

After adding a workflow or changing a `uses:`, run `gh actions-lock` and commit
`.github/workflows/actions.lock`. Never edit the lockfile by hand. See
`CONTRIBUTING.md#workflows-and-the-actions-lockfile`.

## Writing

Pull request descriptions, issues and comments, and how an agent signs what it
writes on GitHub. See `docs/agents/writing.md`.

## Reviewing a pull request

Post the verdict as `## CLEARED` or `## Blocked`. Agents never merge. See
`docs/agents/code-review.md`.

## Changing any of this

Ask the maintainer. Do not settle it in a commit message.

## Agent skills

### Issue tracker

GitHub Issues on `glance-labs/glance-scanner`, always with `--repo` set. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Labels

Every tracker label, and which go on an issue or a pull request. See `docs/agents/labels.md`.

### Benchmarks

Benchmark false positives: follow
`docs/benchmarks/false-positives/surfaces/README.md`.

Run or update the regression gate: follow
`docs/gates/README.md#procedure`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

Before adding to the README, `GLOSSARY.md`, an ADR or `docs/`, check where that
writing belongs, and whether it earns an ADR. A change a user would notice gets
a `CHANGELOG.md` entry in the same pull request. See `docs/agents/docs.md`.
