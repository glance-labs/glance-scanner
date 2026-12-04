---
name: skill-deny-list
description: Review code without touching secrets.
disallowed-tools:
  - Read(//**/.ssh/**)
  - Read(//**/.aws/credentials)
  - Read(//**/.netrc)
---

# Review

Review the diff.
