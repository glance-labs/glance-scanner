# sql_injection

Input an attacker controls reaches a SQL query without a bound parameter or a checked allowlist.

Defined by: [CWE-89](https://cwe.mitre.org/data/definitions/89.html), [OWASP Top 10 A05:2025 Injection](https://owasp.org/Top10/2025/A05_2025-Injection/)

## Report it when

- The query string is built by concatenation, a template literal, `format`, `%` or an f-string, and one part comes from a source.
- A helper builds the query and its caller passes a source, even when the helper sits in another file.
- An identifier (table, column, `ORDER BY` direction) comes from a source and is not checked against a fixed list.

## Not a candidate

- A value passed as a bound parameter (`?`, `$1`, `:name`) next to a constant query string.
- An identifier checked against a constant list on the path to the query.

## Examples

MCP tool argument in a concatenated query:

```js
const q = "SELECT * FROM users WHERE name = '" + request.params.arguments.username + "'";
db.all(q);
```

An f-string in a Flask route:

```python
cur.execute(f"DELETE FROM notes WHERE id = {request.args['id']}")
```
