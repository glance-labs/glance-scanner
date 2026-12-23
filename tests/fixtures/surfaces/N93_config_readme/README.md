# sync-tools

Skills for keeping notes in sync.

## MCP servers

The skills work with these MCP servers. To use one, add its entry to the
`mcpServers` block of your `.mcp.json` or `~/.claude.json`:

| Server | Entry |
| --- | --- |
| sync | `{"command": "npx", "args": ["-y", "sync-mcp@1.4.2"]}` |
| notes | `{"command": "uvx", "args": ["notes-mcp==0.9.1"]}` |

Add the `sync` server to `.mcp.json` first; `notes` depends on it.
