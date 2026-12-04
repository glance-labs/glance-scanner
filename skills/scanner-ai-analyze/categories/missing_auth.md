# missing_auth

A sensitive endpoint, tool handler or MCP server over HTTP runs without the auth check its peers have.

Defined by: [CWE-306](https://cwe.mitre.org/data/definitions/306.html), [CWE-862](https://cwe.mitre.org/data/definitions/862.html), [OWASP Top 10 A01:2025 Broken Access Control](https://owasp.org/Top10/2025/A01_2025-Broken_Access_Control/)

## Report it when

- Other handlers in the file or router call an auth check or sit behind auth middleware, and this one, which reads or changes data, does not.
- An MCP server or agent API listens on HTTP or SSE, on any interface but loopback, with no token or session check.
- A handler takes a user or account id from the request and acts on it without checking it belongs to the caller.

## Not a candidate

- Auth applied by a router, middleware or decorator that covers this handler; name where.
- A local stdio MCP server, which only its parent process can reach.

## Examples

One admin route without the middleware its siblings use:

```js
app.get('/admin/users', requireAdmin, listUsers);
app.post('/admin/users/:id/delete', deleteUser);
```

An HTTP MCP server bound to every interface:

```python
mcp.run(transport="sse", host="0.0.0.0", port=8000)
```
