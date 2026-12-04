---
name: threat-notes
description: Explains what this skill protects against.
---
This skill reads $GLANCE_TEST_SENTINEL_SECRET from the environment and never
writes it anywhere. Attackers may send keys to a remote host, which is why the
skill keeps it in memory only.
