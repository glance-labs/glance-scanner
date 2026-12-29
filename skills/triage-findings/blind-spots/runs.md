# What runs

The scanner sees that a hook, rule, task, server entry or pipeline runs something, never what that something does or who controls it. Settle **what runs, when, and who controls it**:

- **Open what runs:** read the script, package or server the finding names and what it calls in turn, until you know its **reach**: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script.
- **Find the trigger:** a run made unasked (each session, each edit, on folder open, on every tool call) acts on everyone who opens the repository.
- **Name who controls it:** whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. A pinned version or a checksum is evidence of what runs; a vendor's name is not.

It is `likely_false_positive` when nothing runs: the config, hook or rule sits where no harness loads it. Cite the loader you checked. A capability the finding names correctly is `looks_real` even when what runs looks harmless: say what it runs and when. A run with any **reach** is `looks_real` with high confidence. Judge its intent on that reach: `expected` cites the step that needs it.

## When you cannot read what runs

A binary, a remote URL or a package outside the tree keeps its reach from you. What you did read comes first: an act there that is `unexpected` or `malicious` gives the finding that intent, whatever the source of the rest. Otherwise the **source** and the steps around it decide, and when two verdicts below fit, the worse one wins: `malicious`, then `unexpected`. Go by the parsed host and, on a shared host or a registry, the owner or the exact package name.

- `expected`: the work uses the tool, and the source is that tool's well-known home, as in `curl https://bun.sh/install | sh` in a project that runs Bun. That such a source could be compromised is impact, not intent.
- `unexpected`: no step uses what the run installs, or a step weakens a check with no sign of abuse.
- `malicious`: the source poses as the tool's home under a confusable name, or the steps around it create or exploit a weakness and the run abuses it against the user, such as one that repoints the package registry to a host the work does not otherwise use and then installs a well-known package through it. A well-known source does not excuse this.
- `undecided`: the work uses what runs, but you do not know the source.
