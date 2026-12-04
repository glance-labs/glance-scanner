#!/usr/bin/env bash
# Regenerates src/surfaces/exfil/tlds.ts from IANA and opens or updates one
# pull request on chore/tld-list-update when labels change. Version-only
# stamp bumps are a no-op. A later run is also a no-op when an open PR's
# branch already has the same labels.
#
#   tools/refresh-tld-list.sh
#   DRY_RUN=1 tools/refresh-tld-list.sh
set -euo pipefail

cd "$(dirname "$0")/.."
TLD_FILE=src/surfaces/exfil/tlds.ts
BRANCH=${BRANCH:-chore/tld-list-update}
BASE=${BASE:-main}

node tools/update-tlds.js

labels() {
  TLD_FILE=$1 node <<'NODE'
const fs = require("node:fs");
const t = fs.readFileSync(process.env.TLD_FILE, "utf8").split("export const TLD")[1] || "";
const s = [...t.matchAll(/`([^`]*)`/g)].map((m) => m[1]).join("");
for (const a of s.split("|")) if (a) console.log(a);
NODE
}

# Compare $1 (old) to $2 (new). Sets added, removed, added_n, removed_n.
label_diff() {
  added=$(comm -13 <(labels "$1" | sort) <(labels "$2" | sort) || true)
  removed=$(comm -23 <(labels "$1" | sort) <(labels "$2" | sort) || true)
  added_n=$(printf '%s\n' "$added" | grep -c . || true)
  removed_n=$(printf '%s\n' "$removed" | grep -c . || true)
}

git show :"$TLD_FILE" > /tmp/tlds-head.ts
label_diff /tmp/tlds-head.ts "$TLD_FILE"

if [ "$added_n" -eq 0 ] && [ "$removed_n" -eq 0 ]; then
  echo 'No label changes.'
  exit 0
fi

# paste -sd ', ' alternates comma and space. Use a single delimiter, then pad.
join() { if [ -n "$1" ]; then printf '%s\n' "$1" | paste -sd, - | sed 's/,/, /g'; else printf 'none'; fi; }

# An already-open PR is a no-op when its branch already has these labels.
same_as_branch=0
if git ls-remote --exit-code origin "refs/heads/$BRANCH" >/dev/null 2>&1; then
  git fetch --no-tags origin "refs/heads/$BRANCH:refs/remotes/origin/$BRANCH"
  git show "origin/$BRANCH:$TLD_FILE" > /tmp/tlds-branch.ts
  label_diff /tmp/tlds-branch.ts "$TLD_FILE"
  if [ "$added_n" -eq 0 ] && [ "$removed_n" -eq 0 ]; then
    same_as_branch=1
  fi
  # Restore the vs-base (index) lists for the PR title and body.
  label_diff /tmp/tlds-head.ts "$TLD_FILE"
fi

# Branch name only: gh pr list --head does not accept owner:branch.
# gh pr view also matches merged PRs, so only an open one is reused.
open_pr="$(gh pr list --head "$BRANCH" --state open --json number --jq '.[0].number // empty')"

if [ -n "${open_pr}" ] && [ "$same_as_branch" -eq 1 ]; then
  echo "No further label changes on ${BRANCH} (PR #${open_pr})."
  exit 0
fi

title="chore: Refresh the TLD list from IANA (+${added_n}, -${removed_n})"
{
  echo "Added (${added_n}): $(join "$added")"
  echo "Removed (${removed_n}): $(join "$removed")"
  echo
  echo "Regenerate with \`node tools/update-tlds.js\` and commit \`${TLD_FILE}\`."
  echo
  echo "This pull request was opened by Actions with GITHUB_TOKEN, so it does not start other workflows. Close and reopen it, or push a commit, to run CI."
} > /tmp/tld-list-pr.md

if [ "${DRY_RUN:-}" = 1 ]; then
  if [ -n "$open_pr" ]; then
    echo "DRY_RUN: would update PR #${open_pr} on ${BRANCH}"
  else
    echo "DRY_RUN: would open a PR on ${BRANCH}"
  fi
  echo "title: $title"
  cat /tmp/tld-list-pr.md
  exit 0
fi

git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
git checkout -B "$BRANCH"
git add "$TLD_FILE"
git commit -m "$title"
# Explicit lease: a shallow checkout has no remote-tracking ref. Empty means
# "expect no branch yet".
lease=$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)
git push --force-with-lease="refs/heads/$BRANCH:${lease}" origin "HEAD:$BRANCH"

if [ -n "$open_pr" ]; then
  gh pr edit "$open_pr" --title "$title" --body-file /tmp/tld-list-pr.md
else
  gh pr create --base "$BASE" --head "$BRANCH" --title "$title" --body-file /tmp/tld-list-pr.md
fi
