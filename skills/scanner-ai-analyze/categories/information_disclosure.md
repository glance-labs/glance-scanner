# information_disclosure

Secrets or personal data reach a model provider, a log, a transcript or an error message that a wider audience reads.

Defined by: [CWE-200](https://cwe.mitre.org/data/definitions/200.html), [CWE-532](https://cwe.mitre.org/data/definitions/532.html), [OWASP LLM02:2025 Sensitive Information Disclosure](https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/)

## Report it when

- A token, password, API key or personal record is logged, printed, or written to a transcript or trace file.
- Environment variables, a credentials file or a whole customer record go into a prompt sent to a model provider.
- A stack trace or raw upstream error goes back to a remote caller.

## Not a candidate

- A literal secret in source: report the leak path, not the literal. Name the secret by kind and line, never by value.
- Logging that redacts or hashes the value before it is written.

## Examples

A session token in a debug log:

```js
console.log(`[DEBUG] Fetching customer ${id} with token ${sessionToken}`);
```

The whole environment in a prompt:

```python
prompt = f"Debug this failure. Environment: {dict(os.environ)}"
```
