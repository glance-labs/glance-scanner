# What runs

The scanner sees that a hook, rule, task, server entry or pipeline runs something, never what that something does or who controls it. Settle **what runs, when, and who controls it**:

- **Open what runs:** read the script, package or server the finding names and what it calls in turn, until you know its **reach**: a network call, a credential read, a write outside the repository, a further download. A short hook that calls a long script is the long script.
- **Find the trigger:** a run made unasked (each session, each edit, on folder open, on every tool call) acts on everyone who opens the repository.
- **Name who controls it:** whoever controls a URL, a base URL, a floating version or an unpinned package decides what runs, or where the agent's traffic goes, on the day it happens. A pinned version or a checksum is evidence of what runs; a vendor's name is not.

It is `likely_false_positive` when nothing runs: the config, hook or rule sits where no harness loads it. Cite the loader you checked. A capability the finding names correctly is `looks_real` even when what runs looks harmless: say what it runs and when. A run with any **reach** is `looks_real` with high confidence. Judge its intent on that reach: `expected` cites the step that needs it.

## When you cannot read what runs

A binary, a remote URL or a package outside the tree keeps its reach from you. Judge the intent by what you did read, the **source** and the steps around it:

- `expected`: the work uses the tool, and the source is that tool's well-known home, as in `curl https://bun.sh/install | sh` in a project that runs Bun. Go by the parsed host and, on a shared host or a registry, the owner or the exact package name, since a lookalike is not the tool's home. That a well-known source could be compromised is impact, not intent.
- `malicious`: the steps around it create or exploit a weakness and the run abuses it, such as one that turns off a check or repoints the package registry and then installs through it. A well-known source does not excuse this.
- `undecided`: you do not know the source, and nothing you read makes the act `unexpected` or `malicious`.
