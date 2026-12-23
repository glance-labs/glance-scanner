#!/usr/bin/env bash
# Resolves the version a release or image run is for, from TAG, DRY_RUN and
# GITHUB_REF, and prints tag=, version= and placeholder= lines for $GITHUB_OUTPUT.
# Run by release.yml and docker-image.yml.
set -euo pipefail
fail() { echo "::error::$1" >&2; exit 1; }
WORKFLOW=${GITHUB_WORKFLOW_REF:-<workflow>}
WORKFLOW=${WORKFLOW%%@*}
WORKFLOW=${WORKFLOW##*/}

if [ -z "${TAG:-}" ]; then
  # Dry-run any branch or tag under a version that can never reach npm or ghcr.io.
  [ "${DRY_RUN:-}" = "true" ] \
    || fail "Without a tag, only a dry run is allowed: pass -f dry-run=true."
  VERSION="0.0.0-dryrun-$(git rev-parse --short=7 HEAD)"
  printf 'tag=v%s\nversion=%s\nplaceholder=true\n' "$VERSION" "$VERSION"
  exit 0
fi

TAG="v${TAG#v}"
# Every checkout and called workflow builds github.ref: a tag's run must be on it.
[ "$GITHUB_REF" = "refs/tags/$TAG" ] \
  || fail "Run from the tag: gh workflow run $WORKFLOW --ref $TAG -f tag=$TAG"
SEMVER='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
[[ "$TAG" =~ ^v${SEMVER}(-rc\.(0|[1-9][0-9]*))?$ ]] \
  || fail "Tag '$TAG' is not vX.Y.Z or vX.Y.Z-rc.N."
VERSION="${TAG#v}"
PKG_VERSION=$(node -p 'require("./package.json").version')
[ "$PKG_VERSION" = "$VERSION" ] \
  || fail "Tag $TAG, but package.json at the tag says $PKG_VERSION."
printf 'tag=%s\nversion=%s\nplaceholder=false\n' "$TAG" "$VERSION"
