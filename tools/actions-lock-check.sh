#!/usr/bin/env bash
# Offline coverage only: every `uses:` has a lockfile entry. Skips without gh or
# the extension, so it is not the gate: the Actions Lockfile workflow is.
if ! command -v gh > /dev/null 2>&1; then
  echo "actions-lock: skipped, gh is not installed." >&2
  exit 0
fi
if ! gh actions-lock --version > /dev/null 2>&1; then
  echo "actions-lock: skipped, the extension is not installed (see CONTRIBUTING.md#workflows-and-the-actions-lockfile)." >&2
  exit 0
fi
pinned=$(sed -n 's/^ *EXTENSION_VERSION: //p' "$(git rev-parse --show-toplevel)/.github/workflows/actions-lock.yml")
installed=$(gh actions-lock --version 2> /dev/null | awk '{print $NF}')
if [ -n "$pinned" ] && [ "$installed" != "$pinned" ]; then
  echo "actions-lock: warning, extension $installed installed but CI pins $pinned." >&2
fi
if ! gh actions-lock --verify-local; then
  echo "Run \`gh actions-lock\` and commit .github/workflows/actions.lock." >&2
  exit 1
fi
