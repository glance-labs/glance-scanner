#!/usr/bin/env bash
# Refuses private material in the public repo. Run by hooks/pre-push and CI.
# Usage: tools/boundary-check.sh [repo-dir]
BAD=$(git -C "${1:-.}" ls-files | grep -iE '^(src|dist|tests)/guard/|^guard/|GLANCE-GUARD-SPEC\.md|GUARDIAN-MVP\.md|BRAND_SPEC\.md|HANDOFF-TO-CLAUDE-CODE\.md|^golem-.*\.md|mvp-technical-architecture\.md|glance-market-read\.md|glance-blue-ocean\.md|^public/|^api/|^data/|^partials/|^vercel\.json$|^dist/')
if [ -n "$BAD" ]; then
  [ -n "$GITHUB_ACTIONS" ] && echo "::error::This is the PUBLIC Apache 2.0 repo. Private material must not be committed here."
  echo ""
  echo "  PUSH BLOCKED. This is the PUBLIC repo. These files must not be in it:"
  echo ""
  echo "$BAD" | sed 's/^/    /'
  echo ""
  echo "  Guard  -> the glance-guard-private repo   Site -> the glance-site repo"
  echo "  Specs  -> _private/ in this clone  (gitignored)"
  echo "  See docs/agents/boundary.md. If you believe this is wrong, ask the maintainer, do not bypass."
  echo ""
  exit 1
fi
exit 0
