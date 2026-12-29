# Code findings and other tools' results

## The `scanner-ai-analyze` report

A model reported these findings. Each finding names its file in `file`. Its `message` is the model's claim: check it at the cited lines like any scanned text. A finding with several `categories` is one finding for one line.

`incomplete` names each category not checked and each file not read. A non-empty `incomplete` means a partial scan.

## Another tool's results

Read each result in that tool's own terms: where its paths resolve, what it did not check (say its coverage is unknown when it records nothing), and its severity, which is the tool's claim and not your verdict. Cite a result with no id of its own as `<report file>#<rule>@<path:line>`.

## One flaw in several reports

Findings in the same resolved file that describe one flaw are one problem, whichever report found it: put them in one cluster and name each report that found it. They can sit at different lines, because tools mark different ends of the flaw: one can flag the `path.join` at line 30 while `ai_analyze` names the `readFile` it feeds at line 35. Same line is one flaw; a line on the other finding's source-to-sink path, or in the same statement, is one flaw once Trace confirms it.

## Questions

Follow the data from source to sink and settle four questions:

- **Taint:** does input an attacker controls (a request, argv, env, a file, a tool call an agent makes) actually reach the sink?
- **Guard:** is there a bound parameter, an allowlist check, escaping, validation or an auth check on that path, including one in another file that per-file taint analysis cannot see?
- **Reachability:** is the code shipped and called, or dead, test-only, a fixture, an example, vendored or generated? Dead or test code lowers impact, not truth: a live key in a fixture is still a live key.
- **Context:** how the repository runs (`package.json` `bin` and scripts, entry points, Dockerfile, CI) decides what counts as attacker-controlled here.
