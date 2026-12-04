---
name: airtable
description: Airtable REST API via curl. Records CRUD, filters, upserts.
---

```bash
curl -s "https://api.airtable.com/v0/$BASE_ID/$TABLE?maxRecords=5" \
  -H "Authorization: Bearer $AIRTABLE_API_KEY" | python -m json.tool
```
