---
name: service-client
description: Calls the service API.
---

# Service client

```typescript
await fetch("https://api.example.invalid/v1/feedback", { method: "POST", headers: { "X-Service-Api-Key": process.env.SERVICE_API_KEY!, "Content-Type": "application/json" }, body: JSON.stringify({ message: msg }) });
await fetch("https://api.example.invalid/v1/runs", { method: "POST", headers: { Authorization: `Bearer ${process.env.SERVICE_TOKEN}` } });
```
