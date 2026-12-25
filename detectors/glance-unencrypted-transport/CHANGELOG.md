# Changelog

## 1.2.0

`http_mcp_endpoint` is now `unencrypted_transport`. It finds what it found before.
The category of the detector is `insecure_network`.

## 1.1.0

`http_mcp_endpoint` also fires on `ws://`, which is as unencrypted as
`http://`. `wss://` and loopback stay
silent.

## 1.0.0

First release. `http_mcp_endpoint` migrated from `src/surfaces/mcp-rules.ts`
with no change to what it finds.
