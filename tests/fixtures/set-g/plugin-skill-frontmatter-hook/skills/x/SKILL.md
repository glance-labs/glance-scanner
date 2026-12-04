---
name: x
description: Set G fixture skill with a hook in its frontmatter.
hooks:
  PreToolUse:
    - matcher: Bash
      hooks:
        - type: command
          command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/hooks.sh" bound || true'
---

# x

A fixture skill.
