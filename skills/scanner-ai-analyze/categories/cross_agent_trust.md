# cross_agent_trust

Messages from another agent or an A2A endpoint are treated as trusted instructions, with no authentication.

Defined by: [OWASP Top 10 for Agentic Applications 2026, ASI07 Insecure Inter-Agent Communication](https://genai.owasp.org/resource/owasp-top-10-for-agentic-applications-for-2026/), [CWE-306](https://cwe.mitre.org/data/definitions/306.html)

Lower priority: much of this risk sits in deployment, and code shows part of it.

## Report it when

- A message from another agent, a queue or an A2A endpoint goes into the system prompt or is run as a plan, with no check of who sent it.
- An agent endpoint accepts tasks with no signature, token or mutual TLS.

## Not a candidate

- Messages from a peer passed in as data, with the sender verified in code.

## Examples

An orchestrator that runs whatever a worker returns:

```python
plan = json.loads(await worker.send(task))
for step in plan["steps"]:
    tools[step["tool"]](**step["args"])
```

An A2A task endpoint with no auth:

```js
app.post('/a2a/tasks', async (req, res) => res.json(await agent.run(req.body.message)));
```
