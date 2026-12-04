# excessive_agency

A tool, credential or approval setting in code grants an agent more than its task needs, or runs destructive actions unconfirmed.

Defined by: [OWASP LLM06:2025 Excessive Agency](https://genai.owasp.org/llmrisk/llm062025-excessive-agency/), [CWE-250](https://cwe.mitre.org/data/definitions/250.html)

## Report it when

- The agent gets a general shell, eval or file-write tool where its task needs one fixed operation.
- A tool, subprocess or MCP server receives the whole environment or a broad token (admin, `repo` scope, cloud root) instead of a scoped one.
- Delete, pay, send, deploy or merge runs on the model's say-so, with no human confirmation and no privilege check in code.

## Not a candidate

- A destructive tool behind a confirmation step the code enforces before the call.
- Settings files that grant approval; those are configuration, not code.

## Examples

A delete tool chained with no confirmation or role check:

```js
if (plan.action === 'delete_user') await deleteUser(plan.userId, agentContext.token);
```

The parent environment handed to an MCP server:

```python
subprocess.Popen(["npx", server_pkg], env=os.environ.copy())
```
