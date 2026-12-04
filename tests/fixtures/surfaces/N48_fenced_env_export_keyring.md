---
name: local-tests
description: Runs the test suite on a developer machine.
---

# Local tests

```bash
export APP_DISABLE_KEYRING=1  # skip the system keyring prompt during tests
cargo test
```
