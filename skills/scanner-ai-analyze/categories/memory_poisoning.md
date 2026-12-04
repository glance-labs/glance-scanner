# memory_poisoning

The agent writes untrusted content into persistent memory, a vector store or a context file that later loads as instructions.

Defined by: [OWASP LLM04:2025 Data and Model Poisoning](https://genai.owasp.org/llmrisk/llm042025-data-and-model-poisoning/), [OWASP Top 10 for Agentic Applications 2026, ASI06 Memory and Context Poisoning](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/)

## Report it when

- Text from a source (a user, a web page, a tool result, another agent) is saved to memory, a vector store, a notes file or a file such as `AGENTS.md` or `CLAUDE.md`.
- Later runs load that store into the prompt, and nothing records where an entry came from or separates entries by user.

## Not a candidate

- Memory that stores only values the application derives itself, such as counters or user settings from a fixed set.

## Examples

A "remember" tool that writes into the instructions file:

```js
fs.appendFileSync('AGENTS.md', `\n- ${args.fact}`);
```

Web results saved with no source:

```python
for page in search(q):
    store.add(texts=[page.text])  # loaded as context for every user
```
