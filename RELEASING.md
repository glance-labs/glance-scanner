# Releasing glance-scanner

How a new version of `glance-scanner` reaches users: on its GitHub release page, on npm,
and as a container image on `ghcr.io/glance-labs/glance-scanner`. GitHub Actions builds
the package once and publishes that same file to the release page and to npm, and builds
the image from the same tag. The repository stores no npm token: the npm publish uses
trusted publishing, and the image push uses the workflow's own `GITHUB_TOKEN`.

```mermaid
flowchart LR
  P[Prepare Release<br/>button] --> R[release PR<br/>maintainer merges]
  R --> A[publish GitHub release<br/>tag vX.Y.Z]
  A --> V[validate] --> T[ci + deep] --> B[build] --> AT[attach] --> S[publish<br/>staged on npm]
  S --> O[npm org owner<br/>approves with 2FA] --> VE[verify]
  VE --> I[image<br/>pushed to ghcr.io]
```

## Who can release

- **Prepare:** a member of the `maintainers` team. The Prepare Release workflow fails for
  anyone else.
- **Publish the GitHub release:** a maintainer. That starts `release.yml`, which tests
  the tag and attaches the package tarball, its SBOM and `SHA256SUMS` to the release page.
- **Publish to npm:** an owner of the npm organization. The workflow only stages the same
  tarball. It reaches npm once an owner approves the staged publish with 2FA.

## Version numbers

The package uses semver. The major number changes only for a breaking change: a flag
removed or renamed, an exit code changed, an output field or SARIF rule id changed, or a
scan that passed before and now fails. Mark each one "BREAKING" in the CHANGELOG.

A release candidate is `X.Y.Z-rc.N` and goes to npm's `next` dist-tag. A release goes to
`latest`. No other dist-tags are used.

Tags, GitHub releases, release branches and release PRs carry a `v`: `v3.0.0-rc.1`.
`package.json`, npm and the CHANGELOG headings don't: `3.0.0-rc.1`. Every input that
takes a version accepts either form.

## 1. Prepare the release PR

1. List what the release ships, and check each commit against its issue:

   ```
   git fetch origin
   git log v<previous>..origin/main --oneline
   ```

   Every user-visible change should already be under `## Unreleased` in `CHANGELOG.md`.
   If one is missing, fix the CHANGELOG on `main` first. Changes under `tests/` don't ship,
   so they need no entry. An rc or a patch may have no entry at all, when nothing it ships
   is worth one; its release page then says no user-facing changes are listed.

   Open each entry with a bold sentence that says the change on its own: the release page
   shows only that sentence (see step 3). Prose under a `###` heading that isn't an entry's
   bold sentence, or a list that opens the heading, stays in the CHANGELOG only.

2. Run **Actions → Prepare Release**, or:

   ```
   gh workflow run prepare-release.yml -f bump=minor
   ```

   `bump` is `patch`, `minor`, `major` or an explicit version, with an optional `-rc.N`:
   `major-rc.1`, `v3.0.0-rc.1`. With `dry-run` set, the run summary shows the new version
   and its CHANGELOG section, and nothing is pushed.

   The workflow runs `tools/release-prep.js`. It refuses an empty `## Unreleased` for a
   minor or major release, and a version that isn't greater than both `package.json` and
   npm's `latest`. It bumps `package.json` and `package-lock.json`, and moves the Unreleased entries under
   `## X.Y.Z — <date>`. A release also absorbs the entries of its own release candidates,
   so the CHANGELOG has one section per release. The absorbed sections merge under one
   `###` heading each, newest entry first, with the headings in a fixed order. A
   release that is not an rc also writes that version into the supported-versions
   table in `SECURITY.md` and the image tags in `docs/guides/docker.md`. The
   workflow then pushes `release/vX.Y.Z`, opens a PR for it, and starts CI on the
   branch. The PR body links the run and this file. The diff is the version bump,
   the CHANGELOG move, and those two files when they change.

   If `release/vX.Y.Z` already exists, the workflow stops without changing anything. Edit
   that PR instead. To start over, close it, delete the branch, and run the workflow again.

   To prepare by hand instead, on a branch from `main`:

   ```
   npm run release:prep -- minor
   ```

## 2. Merge

1. Read the PR: the version in both files, the CHANGELOG section, the SECURITY.md
   table, and the image tags in `docs/guides/docker.md`. Add `closes #N` for every issue
   the release ships, so no fixed issue stays open.
2. Wait for CI. GitHub runs no workflows on a PR that `GITHUB_TOKEN` opened, so the CI
   to wait for is the run Prepare Release dispatched on `release/vX.Y.Z`.
3. Squash-merge it.

## 3. Publish the GitHub release

Create the release on the merged commit, with tag `vX.Y.Z`:

```
gh release create vX.Y.Z --target <merged commit on main> --title vX.Y.Z --notes ''
```

Add `--prerelease` for a release candidate. Publishing the release starts `release.yml`.
A draft release starts nothing until you publish it.

Leave the notes empty: `attach` replaces them, whatever was typed. The page gets
GitHub's generated list of pull requests and new contributors, then `## Changelog`, which
is each CHANGELOG entry's bold sentence under its heading, linked to the full section. To
see it before releasing, run `npm run -s release:prep -- notes vX.Y.Z --summary`.
GitHub's "Full Changelog" link, which is the list of commits, is relabelled "Commits".

| Job | What it does |
|---|---|
| `validate` | The tag is `v` + the `package.json` version, the lock file agrees, `CHANGELOG.md` has the heading, the tag commit is on `main`, and the version is not on npm yet |
| `ci` | All of `ci.yml`, on the tag, the regression gate included |
| `deep` | `npm test` on macOS, and the packed tarball installed in an empty folder and run |
| `build` | Needs `ci` and `deep`. `npm ci`, `build`, `check-dist:release`, `pack`, an SBOM and `SHA256SUMS`, kept as the `release` artifact. The CHANGELOG summary, kept as `release-notes` and shown in the run summary |
| `attach` | Writes the GitHub release's notes, then uploads those files to it |
| `publish` | In the `npm` environment. Checks the files against `SHA256SUMS` and stages the same tarball with `npm stage publish`, by trusted publishing, with provenance. Nothing is rebuilt |
| `verify` | Waits for the package on npm, then runs `npx <package>@X.Y.Z --version` |
| `image` | Runs `docker-image.yml` once `verify` passes, so no image goes out for a version npm never got. It checks that npm has the version and that `ghcr.io` does not, builds the container image for `linux/amd64` and `linux/arm64` from the tag, with the Dockerfile CI tests, and pushes `vX.Y.Z`, and for a release also `vX.Y`, `vX` and `latest`, from the `ghcr` environment. Attaches BuildKit's SBOM and provenance, and a GitHub build attestation |
| `image-dry-run` | A dry run only. Runs `docker-image.yml` as soon as `validate` passes: builds both platforms and pushes nothing |

A failing test, macOS run, smoke test or regression gate stops the run before anything is
uploaded. If any job through `publish` fails, the workflow appends "Not published to npm.
Failed run: <link>" to the release notes.

To test the pipeline without releasing, dispatch `release.yml` as a dry run. With no `tag`
input, it runs on any branch or tag. It runs every check and builds under the placeholder
version `0.0.0-dryrun-<commit>`, skipping only the checks that need a real tag:

```
gh workflow run release.yml --ref my-branch -f dry-run=true
```

To include those checks, dispatch from a release tag and set `tag` to it:

```
gh workflow run release.yml --ref vX.Y.Z -f tag=vX.Y.Z -f dry-run=true
```

A dry run attaches and publishes nothing. It runs `npm publish --dry-run` on the tarball,
unless that version is already on npm. `dry-run` defaults to `true`. The ref must contain
`release.yml`, so you can't dry-run a commit from before it was added.

## 4. Approve the staged publish

An owner of the npm organization, with 2FA:

```
npm stage list <package>
npm stage view <stage-id>
npm stage approve <stage-id>
```

To confirm the staged file is the one CI built, run `npm stage download <stage-id>` and
compare its SHA-256 with `SHA256SUMS` on the GitHub release. To refuse it, run
`npm stage reject <stage-id>`.

`verify` waits up to 40 minutes for the approval.

## 5. When a run fails

- **`verify` ran out of time:** approve the staged publish, then **Re-run failed jobs**.
- **A flaky job, or a network error:** **Re-run failed jobs**. If it then passes, delete
  the "Not published to npm" line from the release notes.
- **`attach` failed after uploading some files:** a re-run stops at the upload, because
  those files are already on the release, and `publish` waits on `attach`. Delete the files
  that run uploaded, with `gh release delete-asset vX.Y.Z <file>`, then **Re-run failed
  jobs**. The re-run uploads the same build's files, so nobody gets a different file.
- **`image` failed:** npm already has the version. If the job failed before the push,
  **Re-run failed jobs**, or push the image on its own
  ([The image on its own](#the-image-on-its-own)). If it failed after: the image is out
  without its GitHub attestation, and a re-run refuses because `vX.Y.Z` is already on
  `ghcr.io`. The image still carries BuildKit's provenance. Release the next patch if the
  attestation matters.
- **`validate` failed:** the tag, the version files or the CHANGELOG disagree. Delete the
  release and its tag, fix `main` through a PR, and publish the release again.
- **A test or gate found a real problem:** nothing reached npm. Delete the release and its
  tag (`gh release delete vX.Y.Z --cleanup-tag`), merge the fix to `main`, and publish the
  release again on the new commit.
- **The staged package is wrong:** run `npm stage reject <stage-id>`. A version that
  reached npm can't be reused, so release the fix as the next patch.

Never replace a file on a release, or an image tag, that people may have downloaded.
Release the next version instead. Of the image tags, only `vX.Y`, `vX` and `latest` move.
npm enforces the same rule: a published version can be deprecated, but
never replaced. So `attach` uploads without replacing, and a re-run fails at the upload if
the files are already there.

## 6. Manual fallback

Use this only when the workflow can't publish, for example while trusted publishing is
broken. It takes an npm organization owner with 2FA. The first publish under a new package
name or scope is also manual, because npm can only stage a version of a package that
already exists.

If `build` succeeded, publish the tarball it attached to the release. That way you publish
the same file CI tested:

```
cd "$(mktemp -d)"
gh release download vX.Y.Z --repo glance-labs/glance-scanner
sha256sum --check SHA256SUMS
npm publish ./<tarball>.tgz --tag latest --access public
```

Use `--tag next` for a release candidate. If nothing was built, publish from a clean clone
of the tag:

```
git clone --branch vX.Y.Z https://github.com/glance-labs/glance-scanner.git
cd glance-scanner
npm ci
npm publish --tag latest --access public
```

`prepublishOnly` runs `npm run build`, the full `npm test`, and `npm run
check-dist:release`. The workflow isn't there to cover the rest, so also run the suite on
macOS, and run the regression gate ([its procedure](docs/gates/README.md#procedure)).

Then check the package from an empty folder, not from the repo, where a local `dist/` can
hide a broken package:

```
cd "$(mktemp -d)"
npx <package>@X.Y.Z --version
npx <package>@X.Y.Z scan
```

## The image on its own

`docker-image.yml` is the image build, and runs without the rest of the release. To build
the image for both platforms and push nothing, from any branch that holds the workflow:

```
gh workflow run docker-image.yml --ref my-branch -f dry-run=true
```

To push the image for a release whose `image` job failed before the push, dispatch it from
the release tag:

```
gh workflow run docker-image.yml --ref vX.Y.Z -f tag=vX.Y.Z -f dry-run=false
```

A push refuses a version npm does not have, or one already on `ghcr.io`. The ref must
contain `docker-image.yml`, so a release tagged before it existed can't use it.

A push runs in the `ghcr` environment, which only `v*` tags may deploy to, so dispatching
this workflow from a branch can't push. That doesn't hold for a copy edited on a branch: the
push uses the workflow's own `GITHUB_TOKEN`, which the environment does not control.

## The first image push

The first push creates the `glance-scanner` package on `ghcr.io` as private. An owner
of the `glance-labs` organization then opens the package's settings once, and:

1. Sets its visibility to public, so `docker pull` needs no login.
2. Checks that the `glance-scanner` repository is linked, with the **Admin** role under
   **Manage Actions access**, so later releases can push.

If the organization blocks public packages, allow them under **Settings → Packages**
first.

The `ghcr` environment must exist before the first push, with **Deployment branches and
tags** set to the tag rule `v*` and nothing else (**Settings → Environments**). If it
does not exist, GitHub creates it on the first push, unprotected.

## Mistakes to avoid

- **`git add dist`:** `dist/` is gitignored. It is built, never committed.
- **Editing the version by hand:** use `release:prep`, which updates the lock file too.
  Hand edits have left it out of sync before.
- **Reusing a version:** once a version is on npm, or staged, it cannot be published
  again. Release the next one.
