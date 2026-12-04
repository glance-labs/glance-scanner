# ssrf

A server-side request goes to a URL or host that input or a model chose, with no block on internal or metadata addresses.

Defined by: [CWE-918](https://cwe.mitre.org/data/definitions/918.html), [OWASP Server Side Request Forgery](https://owasp.org/www-community/attacks/Server_Side_Request_Forgery)

## Report it when

- A URL or host from a source reaches `fetch`, `axios`, `requests`, `urllib`, `http.Get`, a headless browser or a webhook sender.
- A check exists but runs on the string before DNS resolution or redirects, so `169.254.169.254`, `localhost` or a private range is still reachable.

## Not a candidate

- The host is matched against a fixed allowlist, or the resolved address is checked against private ranges on every redirect.

## Examples

A summarize tool that fetches any URL:

```js
const res = await axios.get(args.url, { timeout: 5000 });
```

A webhook target from the request:

```python
requests.post(body["callback_url"], json=result)
```
