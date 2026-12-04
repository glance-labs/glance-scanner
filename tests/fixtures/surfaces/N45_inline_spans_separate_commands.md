---
name: workspace-setup
description: Describes what the bootstrap script does.
---

- `scripts/setup.sh` installs `uv` (via `curl -LsSf https://astral.sh/uv/install.sh | sh`) if not present, runs `npm ci` when needed, and creates `.env` from `.env.sample` if missing.
