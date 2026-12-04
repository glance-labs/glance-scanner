# command_injection

Input an attacker controls reaches a shell or process command line without quoting or an allowlist.

Defined by: [CWE-78](https://cwe.mitre.org/data/definitions/78.html), [OWASP Top 10 A05:2025 Injection](https://owasp.org/Top10/2025/A05_2025-Injection/)

## Report it when

- A source reaches `exec`, `execSync`, `spawn` with `shell: true`, `os.system`, `subprocess` with `shell=True`, backticks, `eval` in shell, or `Runtime.exec` with one string.
- A wrapper runs its argument through a shell and a caller passes a source; name the caller's line.
- A source becomes the program name or an option (`--output=...`, `-o`) of a tool that runs subcommands, such as `git`, `ssh` or `find -exec`.

## Not a candidate

- An argument array with no shell (`execFile('git', ['log', ref])`) where the source is a plain argument, not an option.
- A source checked against a constant set of commands before it runs.

## Examples

A shell tool the model calls:

```js
const { stdout } = await execAsync(`${args.command} ${args.target}`);
```

A Go handler with a shell:

```go
exec.Command("sh", "-c", "ping -c1 "+r.URL.Query().Get("host")).Run()
```
