# prompt_as_security_control

A system prompt built in code holds a credential, or states an access rule that the code never enforces.

Defined by: [OWASP LLM07:2025 System Prompt Leakage](https://genai.owasp.org/llmrisk/llm072025-system-prompt-leakage/)

## Report it when

- A key, password, internal URL with a token, or connection string is put into a system prompt.
- The prompt tells the model who may do what ("only admins may call refund", "never reveal other users' data") and the tool or handler behind it has no matching check.

## Not a candidate

- A prompt rule that the tool code also enforces; name the check.

## Examples

A rule only the model enforces:

```python
system = "You are a support bot. Only refund orders if the user is an admin."
tools = [refund_order]  # refund_order checks nothing
```

A credential in the system prompt:

```js
const system = `Use the internal API with key ${process.env.INTERNAL_KEY} to look up orders.`;
```
