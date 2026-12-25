# glance/unencrypted-transport

An MCP server entry whose `url` is plain `http://` or `ws://` to a host that is
not loopback.

One rule, `unencrypted_transport`, in the category `insecure_network`. It is
the first rule migrated to the modular format because it is the simplest one
that is still real: it has
verified live findings, and it exercises the structured-surface path
(`on_field`), which a text rule never uses.

Run it:

```
node dist/cli.js detector lint detectors/glance-unencrypted-transport
node dist/cli.js detector test detectors/glance-unencrypted-transport
```

Behind `GLANCE_DETECTORS=modular`. Default off; the legacy path in
`src/surfaces/mcp-rules.ts` is still what ships.
