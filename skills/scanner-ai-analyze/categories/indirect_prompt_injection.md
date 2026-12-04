# indirect_prompt_injection

Tool output, fetched pages, files or retrieved documents enter a prompt without being marked as untrusted data.

Defined by: [OWASP LLM01:2025 Prompt Injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/), [CWE-1427](https://cwe.mitre.org/data/definitions/1427.html)

## Report it when

- Content from outside the trust boundary (a web page, email, issue, file in a scanned repo, RAG chunk, tool result) is put in a system or user message with no delimiter, label or instruction that it is data.
- That content shares a message with instructions, or lands in the system prompt.
- The same agent can call tools that send, write or spend; say which, since it raises severity.

## Not a candidate

- Content wrapped in a fence or tag the system prompt names as data, with the delimiter stripped from the content first.
- Content the application wrote itself, such as a constant template.

## Examples

A fetched page pasted into the user turn:

```js
messages.push({ role: 'user', content: `Please summarize this page:\n\n${res.data}` });
```

Retrieved chunks in the system prompt:

```python
system = "You are a helpful assistant.\n" + "\n".join(doc.text for doc in retriever.search(q))
```
