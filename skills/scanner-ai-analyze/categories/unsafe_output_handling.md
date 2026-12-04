# unsafe_output_handling

Model output reaches eval, a shell, SQL, a file path or rendered HTML or Markdown without a check.

Defined by: [OWASP LLM05:2025 Improper Output Handling](https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/), [CWE-1426](https://cwe.mitre.org/data/definitions/1426.html), [CWE-94](https://cwe.mitre.org/data/definitions/94.html)

## Report it when

- A completion, tool-call argument or parsed JSON from a model reaches `eval`, `exec`, `Function`, a shell, a query string or a path.
- Model text is rendered as HTML (`innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `|safe`) or as Markdown that loads images or links automatically.

## Not a candidate

- Output parsed against a strict schema and then used only as data, such as an enum value or a number.
- Output run in a sandbox the code sets up with no network and no host file access; name the sandbox.

## Examples

Generated code run directly:

```python
code = llm.complete(f"Write Python to {task}")
exec(code)
```

Model reply rendered as HTML:

```js
chat.innerHTML = marked.parse(reply);
```
