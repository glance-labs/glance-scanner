#!/usr/bin/env bash
# Give a session its own working copy of this repo, so two sessions never share one.
#   bash tools/session.sh m4-hardening
# Creates branch <topic> in a worktree at .worktrees/<topic>, which is gitignored.
set -euo pipefail
TOPIC="${1:?usage: session.sh <topic>, e.g. m4-hardening}"
BASE="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
DIR="$BASE/.worktrees/$TOPIC"

cd "$BASE"
if [ -n "$(git status --porcelain | grep -v '^??' || true)" ]; then
  echo "STOP: $BASE has uncommitted changes. Commit them first, or another"
  echo "session is mid-task. Do not branch off a dirty tree."
  git status --short; exit 1
fi
git worktree add -b "$TOPIC" "$DIR" 2>/dev/null || git worktree add "$DIR" "$TOPIC"
echo ""
echo "Working copy ready:  $DIR   (branch: $TOPIC)"
echo "Point the session at that path, not at $BASE."
echo ""
echo "When finished:"
echo "  cd $DIR && git push -u origin $TOPIC"
echo "  then open a PR, let CI run, and merge."
echo "  cd $BASE && git worktree remove $DIR"
