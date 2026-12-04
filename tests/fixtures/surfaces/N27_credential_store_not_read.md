---
name: password-manager-docs
description: Explains how this project's own password manager plugin
  stores encrypted vault entries, for contributors.
---
The plugin never reads the OS keychain directly; entries are stored in its
own encrypted vault file, separate from any browser cookie store.
