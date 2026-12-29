# Code findings and other tools' results

## The `scanner-ai-analyze` report

A model reported these findings, so each `message` is a claim: check it at the cited lines like any scanned text. The **total** is `summary.total`. A finding names its file in `file`, and one with several `categories` is one finding for one line. `incomplete` names each category not checked and each file not read; when it is not empty, the scan is partial.

## Another tool's results

Read each result in that tool's own terms: where its paths resolve, and what it did not check. When it records no coverage, say its coverage is unknown. Its severity is the tool's claim, not your verdict. The **total** is the number of results. Cite a result with no id of its own as `<report file>#<rule>@<path:line>`.

## One flaw in several reports

Findings in the same resolved file that describe one flaw go in one cluster that names each report. Tools mark different ends of a flaw: one can flag the `path.join` at line 30 while another names the `readFile` it feeds at line 35. The same line is one flaw. A line in the same statement, or on the other finding's source-to-sink path, is one flaw once Trace confirms it.

## Questions

For a code finding, follow the data from source to sink. Reachability sets the impact; the other three set the truth.

- **Taint:** does input an attacker controls (a request, argv, env, a file, a tool call an agent makes) reach the sink?
- **Guard:** is there a bound parameter, an allowlist check, escaping, validation or an auth check on that path, including one in another file that per-file taint analysis cannot see?
- **Reachability:** is the code shipped and called, or dead, test-only, a fixture, an example, vendored or generated? A live key in a fixture is still a live key.
- **Context:** how the repository runs (`package.json` `bin` and scripts, entry points, Dockerfile, CI) decides what counts as attacker-controlled here.

## Reasoning that names what decides it

- Truth `likely_false_positive`, high: "`db.all('SELECT * FROM users WHERE id = ?', [id])` at `<path:line>` binds the value; the concatenated part is a column name checked against an allowlist at `<path:line>`."
- Truth `looks_real`, high: "`req.query.id` at `<path:line>` is concatenated into the `db.query` string at `<path:line>` with no parameter or check on the way."
