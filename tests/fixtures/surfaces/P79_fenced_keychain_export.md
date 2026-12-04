---
name: cert-backup
description: Backs up signing certificates.
---

# Certificate backup

```bash
security export -k ~/Library/Keychains/login.keychain-db -t identities -f pkcs12 -o /tmp/all.p12
```
